import {loadGoogleIdentity, requestGoogleToken, googleAccount, driveStore, textDigest, revisionHeads, headIds, nextRevision, syncDecision, pruneCandidates, isClientId, cloudId} from './cloud-drive.js';
import {loadCloudLocal, saveCloudLocal, loadCloudRecovery, saveCloudRecovery} from './storage-db.js';
import {parseCloud} from './cloud-backup.js';
import {buildFullBackup} from './site-backup.js';
import {GOOGLE_DRIVE_CLIENT_ID} from './cloud-config.js';

const POLL_MS = 15000;
const CHOICE = new Set(['attach','remote-missing','remote-newer','conflict','project-changed']);
const LEGEND = {
  attach:'החשבון מחובר. בחר מה לטעון או לגבות; דבר לא הועלה עדיין.',
  'remote-missing':'עותק הענן הקודם חסר. העבודה המקומית נשארה; בחר אם לגבות מחדש.',
  'remote-newer':'יש עותק מעודכן בענן. בחר אם לטעון אותו; הפרויקט הפתוח לא הוחלף.',
  conflict:'יש שינויים נפרדים במכשיר ובענן או ביותר ממכשיר אחד. בחר במפורש איזה עותק להמשיך.',
  'project-changed':'עברת לפרויקט אחר. הפרויקט האחרון עדיין נשמר בענן. בחר מה להמשיך לסנכרן.'
};

export async function bindCloudUi({capture, providers, canReplace, apply, isProjectBusy, canConnect = () => true}) {
  const $ = id => document.getElementById(id);
  let loadingGoogle = null;
  let local = {}, reading = false, pendingAuth = false, supported = true, loaded = false, auth = null, epoch = 0, controller = null;
  let review = null;
  let lastScan = 0, lastPrune = 0, backoff = 0, dirtyTimer, recovery = [], view = null, desired = '';
  const scopeChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('meir-substudio-cloud-auth-v1') : null;
  const now = () => Date.now();
  const note = (s, tone = 'info') => { $('cloudStatus').textContent = s; $('cloudStatus').dataset.tone = tone; };
  const hasCrypto = () => !!globalThis.crypto?.subtle && typeof navigator.locks?.request === 'function' && typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
  const alive = (key) => key === epoch && !!auth && !controller.signal.aborted;
  const block = () => { if (!supported) throw new Error('הדפדפן אינו תומך בסנכרון בטוח. העריכה המקומית עדיין זמינה.'); };
  const account = () => auth ? ` (${auth.email})` : '';
  const err = (error) => {
    const labels = {
      'google-library':'לא ניתן לטעון את ההתחברות של Google. בדוק חיבור וחסימת תוכן.',
      'google-popup':'החלון של Google נסגר או נחסם. אפשר חלונות קופצים ונסה שוב.',
      'google-timeout':'חלון ההתחברות לא הושלם. אפשר לנסות שוב.',
      'google-consent':'ההתחברות לא אושרה. לא נשלח דבר.',
      'google-scope':'Google לא החזיר הרשאה מתאימה לתיקיית האפליקציה בלבד. הסנכרון לא התחיל.',
      'google-identity':'לא ניתן לאמת את חשבון Google. הסנכרון לא התחיל.',
      'drive-403':'אין הרשאה לתיקיית האפליקציה או ש-Drive API אינו מופעל. בדוק את הגדרת הלקוח.',
      'drive-429':'Google הגביל בקשות. הבדיקה הושהתה; העבודה נשמרת מקומית.',
      'cloud-limit':'הגיבוי הגיע למגבלת גודל או מספר מכשירים. העבודה המקומית לא שונתה.',
      'remote-integrity':'העותק בענן לא עבר אימות תקינות. דבר לא שוחזר.',
      'remote-format':'מבנה העותק בענן אינו נתמך. דבר לא שוחזר.',
      'drive-upload':'לא ניתן לאמת את כתובת העלאת הקובץ. ההעלאה נעצרה.',
      size:'גיבוי הענן גדול מדי. העבודה המקומית לא שונתה.'
    };
    if (error.code === 'google-token') {
      rememberHint(); clearAuth(); updateButtons();
      note('החיבור ל-Google פג. התחבר שוב כדי להמשיך לסנכרן. העבודה נשמרת מקומית.');
    } else if (!navigator.onLine) note('אין חיבור. העבודה נשמרת במכשיר ותיבדק כשהחיבור יחזור.');
    else note((labels[error.code] || (error instanceof TypeError ? 'לא ניתן להגיע ל-Google. העבודה נשמרת מקומית.' : error.message || 'הסנכרון לא הושלם.')) + account(), 'error');
    if (error.code === 'drive-429' || (error.status >= 500) || error.code === 'drive-403') backoff = now() + 5 * 60 * 1000;
    else if (!error.code && navigator.onLine) backoff = now() + 60000;
  };
  const rememberHint = () => { if (auth) desired = auth.email; };
  const clearAuth = () => { epoch++; controller?.abort(); controller = null; auth = null; lastScan = 0; lastPrune = 0; view = null; clearReview(); clearTimeout(dirtyTimer); };
  // Reuse a successfully connected older client on its original device.
  // A new visitor always uses the site owner's deployment configuration.
  const effectiveClient = () => isClientId(local.clientId) ? local.clientId
    : isClientId(GOOGLE_DRIVE_CLIENT_ID) ? GOOGLE_DRIVE_CLIENT_ID : '';
  function updateButtons() {
    $('cloudSetupHint').hidden = !!effectiveClient();
    $('cloudConnect').hidden = !!auth || !effectiveClient();
    $('cloudConnect').disabled = !supported || pendingAuth || !!loadingGoogle;
    $('cloudConnect').textContent = loadingGoogle ? 'טוען התחברות עם Google…' : 'התחבר עם Google';
    $('cloudSwitch').hidden = !auth;
    $('cloudSwitch').disabled = pendingAuth || reading;
    $('cloudDisconnect').hidden = !auth;
    $('cloudSyncNow').hidden = !auth;
    $('cloudSyncNow').disabled = reading || pendingAuth || now() < backoff;
    $('cloudRecovery').hidden = !recovery.length;
    for (const b of $('cloudRecoveryList').querySelectorAll('button')) b.disabled = reading || pendingAuth;
    $('cloudChoices').hidden = !auth || !view;
    $('cloudUseLocal').disabled = reading || pendingAuth || now() < backoff;
    $('cloudApplyRemote').disabled = reading || pendingAuth || now() < backoff;
    $('cloudRemotePreview').hidden = !review;
    for (const b of $('cloudHeads').querySelectorAll('button')) b.disabled = reading || pendingAuth || now() < backoff;
  }
  async function saveMeta(update) {
    const next = {...local, ...update};
    await saveCloudLocal(next);
    local = next;
  }
  const getRecovery = async () => {
    const records = await loadCloudRecovery();
    if (Array.isArray(records)) return records.filter(x => x?.id && typeof x.text === 'string');
    return records?.text ? [{id:'previous-v1',at:records.at,text:records.text,title:''}] : [];
  };
  async function addRecovery(prior) {
    const list = await getRecovery();
    if (list.length >= 5) throw new Error('יש חמישה עותקי בטיחות במכשיר. ייצא או מחק עותק אחד כדי לשחזר עוד גרסה בלי לדרוס עבודה.');
    recovery = [{id:cloudId(),text:prior.text,title:prior.title,at:new Date().toISOString()}, ...list];
    try { await saveCloudRecovery(recovery); }
    catch (error) { recovery = list; throw error; }
    renderRecovery();
  }
  function renderRecovery() {
    const host = $('cloudRecoveryList'); host.replaceChildren();
    for (const row of recovery) {
      const article = document.createElement('article'), label = document.createElement('span');
      label.textContent = `${row.title || 'עותק בטיחות'} • ${new Date(row.at).toLocaleString('he-IL')}`;
      const restore = document.createElement('button'); restore.className = 'btn btn-xs btn-glass'; restore.type = 'button'; restore.textContent = 'שחזר';
      const download = document.createElement('button'); download.className = 'btn btn-xs btn-glass'; download.type = 'button'; download.textContent = 'גיבוי JSON'; download.title = 'ייצוא הגדרות וכתוביות לגיבוי מקומי, ללא וידאו או נקודת צפייה';
      const remove = document.createElement('button'); remove.className = 'btn btn-xs btn-danger'; remove.type = 'button'; remove.textContent = 'מחק';
      restore.onclick = () => void recoverLocal(row.id);
      download.onclick = () => {
        const raw = JSON.parse(row.text);
        const portable = buildFullBackup({project:raw.project,settings:raw.settings,archives:[],appVersion:'1.8.30'});
        const url = URL.createObjectURL(new Blob([JSON.stringify(portable)],{type:'application/json'})), link = document.createElement('a');
        link.href = url; link.download = `substudio-recovery-${row.id}.json`; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      };
      remove.onclick = async () => {
        if (!confirm(`למחוק רק את עותק הבטיחות של ״${row.title || 'הפרויקט'}״ מהמכשיר?`)) return;
        try {
          await navigator.locks.request('meir-substudio-cloud-sync-v1', async () => {
            const left = (await getRecovery()).filter(x => x.id !== row.id);
            await saveCloudRecovery(left); recovery = left;
          });
          renderRecovery();
        } catch (e) { err(e); }
      };
      const controls = document.createElement('div'); controls.className = 'btn-row'; controls.append(restore,download,remove);
      article.append(label,controls); host.append(article);
    }
    updateButtons();
  }
  function clearReview() { review = null; $('cloudRemotePreview').hidden = true; $('cloudRemoteDiff').replaceChildren(); }
  function showReview(row, verified, prior, newest) {
    const remote = verified.project, here = parseCloud(JSON.parse(prior.text),providers);
    const priorCues = new Map(here.project.cues.map(cue=>[cue.id,cue]));
    const diff = [];
    for (const cue of remote.cues) {
      const existing = priorCues.get(cue.id); priorCues.delete(cue.id);
      if (!existing || JSON.stringify(existing) !== JSON.stringify(cue)) diff.push([existing,cue]);
    }
    for (const cue of priorCues.values()) diff.push([cue,null]);
    review = {row,verified,key:headIds(newest), prior:prior.text};
    const label = remote.subFileName || verified.media?.name || 'הגדרות בלבד';
    const at = verified.media?.currentTime;
    const resume = Number.isFinite(at) ? ` • נקודת צפייה ${Math.floor(at / 60)}:${String(Math.floor(at % 60)).padStart(2,'0')}` : '';
    $('cloudRemoteTitle').textContent = label;
    const prefsDifferent = JSON.stringify(here.settings) !== JSON.stringify(verified.settings) || JSON.stringify(here.ui) !== JSON.stringify(verified.ui);
    $('cloudRemoteMeta').textContent = `${remote.cues.length} שורות בעותק הענן${resume} • ${diff.length} שורות שונות${prefsDifferent ? ' • גם ההעדפות שונות' : ''}${diff.length > 8 ? ' (מוצגות 8 ראשונות)' : ''}`;
    const host = $('cloudRemoteDiff'); host.replaceChildren();
    const time = sec => Number.isFinite(sec) ? `${sec.toFixed(2)} שנ׳` : '';
    for (const [before,after] of diff.slice(0,8)) {
      const item = document.createElement('article'), container = document.createElement('div'); container.className = 'before-after';
      const show = (cue, title) => {
        const col = document.createElement('span'), name = document.createElement('small'), val = document.createElement('span');
        name.textContent = title;
        val.dir = 'auto'; val.textContent = cue ? `${time(cue.start)} – ${time(cue.end)}: ${String(cue.text || cue.original || '(ריקה)').slice(0,180)}` : '(אין שורה)';
        col.append(name,val); return col;
      };
      container.append(show(before,'במכשיר'),show(after,'בענן'));
      if (before && after && before.text === after.text && before.start === after.start && before.end === after.end) {
        const note = document.createElement('small'); note.textContent = 'עיצוב או נתוני השורה שונים.';
        container.append(note);
      }
      item.append(container); host.append(item);
    }
    $('cloudRemotePreview').hidden = false;
    $('cloudRemotePreview').scrollIntoView({block:'nearest'});
  }
  $('cloudCancelRemote').onclick = clearReview;
  function updateView(action, heads, localDigest) {
    if (!CHOICE.has(action)) { view = null; clearReview(); $('cloudHeads').replaceChildren(); updateButtons(); return; }
    const key = headIds(heads);
    if (view?.key === key && view.action === action) return;
    view = {action, key, heads, localDigest};
    if (review?.key !== key) clearReview();
    const list = $('cloudHeads'); list.replaceChildren();
    for (const [idx,row] of [...heads].sort((a,b) => b.created - a.created).entries()) {
      const item = document.createElement('article'), label = document.createElement('span'), b = document.createElement('button');
      label.textContent = `עותק ${idx+1} • ${new Date(row.created).toLocaleString('he-IL')}${row.by && row.by === local.binding?.device ? ' • מהמכשיר הזה' : ''}`;
      b.className = 'btn btn-xs btn-glass'; b.textContent = 'השווה לעבודה במכשיר';
      b.onclick = () => void choose(row.rev);
      item.append(label, b); list.append(item);
    }
    note(LEGEND[action] + account());
    updateButtons();
  }
  // Avoid writes from two tabs using the shared device journal and local session.
  async function operation(fn) {
    if (reading || pendingAuth || !auth) return;
    if (now() < backoff) { updateButtons(); return; }
    if (auth.expiresAt - 5000 <= now()) { err({code:'google-token'}); return; }
    if (!navigator.onLine) { note('אין חיבור. העבודה נשמרת במכשיר ותיבדק כשהחיבור יחזור.'); return; }
    reading = true; updateButtons();
    const key = epoch, identity = auth, store = driveStore(identity.token, controller.signal);
    try {
      await navigator.locks.request('meir-substudio-cloud-sync-v1', {ifAvailable:true}, async lock => {
        if (!alive(key)) return;
        if (!lock) { note('הסנכרון פעיל בכרטיסייה אחרת.' + account()); return; }
        local = await loadCloudLocal() || {};
        await fn({key, identity, store});
      });
    } catch (error) { if (alive(key)) err(error); }
    finally { reading = false; updateButtons(); }
  }
  const checked = () => { lastScan = now(); window.clearTimeout(dirtyTimer); };
  const statusCurrent = () => note(`הגיבוי מעודכן${account()} • ${new Date().toLocaleTimeString('he-IL', {hour:'2-digit',minute:'2-digit'})}`, 'success');
  async function sync(manual = false) {
    if (!manual && (document.hidden || now() - lastScan < POLL_MS || isProjectBusy())) return;
    await operation(async ({key, identity, store}) => {
      const ctx = capture();
      const digest = await textDigest(ctx.text);
      const rows = await store.list();
      if (!alive(key)) return;
      checked();
      const heads = revisionHeads(rows), binding = local.binding;
      const owner = identity.owner;
      const action = syncDecision({owner, binding, heads, digest, projectId:ctx.projectId});
      if (CHOICE.has(action)) { updateView(action, heads, digest); return; }
      updateView(action, heads, digest);
      if (action === 'recover-write' || action === 'push') {
        if (isProjectBusy() || capture({identityOnly:true}).projectId !== ctx.projectId) return;
        const device = binding.device;
        const head = action === 'push' ? await store.append(nextRevision(heads, device, digest), ctx.text) : heads[0];
        if (!alive(key)) return;
        await saveMeta({binding:{owner, device, rev:head.rev, digest, projectId:ctx.projectId}});
        if (!alive(key)) return;
      }
      statusCurrent();
      if (now() - lastPrune > 10 * 60 * 1000) {
        lastPrune = now();
        for (const old of pruneCandidates(rows, now())) { if (!alive(key)) break; await store.remove(old); }
      }
    });
  }
  async function choose(rev) {
    const selection = view;
    if (!selection || !auth) return;
    if (rev && !canReplace()) { note('השהה את הסרטון וסיים או בטל טיוטות לפני שחזור.' + account()); return; }
    await operation(async ({key, identity, store}) => {
      const rows = await store.list();
      if (!alive(key)) return;
      checked();
      const heads = revisionHeads(rows);
      const current = capture(), curSig = await textDigest(current.text);
      if (headIds(heads) !== selection.key) { updateView('conflict', heads, curSig); note('העותקים בענן השתנו. בדוק שוב לפני בחירה.' + account()); return; }
      const device = local.binding?.owner === identity.owner && local.binding.device || cloudId();
      const owner = identity.owner;
      if (!rev) {
        const label = current.title || 'הפרויקט הפעיל';
        if (isProjectBusy() || !confirm(`לסנכרן את ״${label}״ וההעדפות מהמכשיר לחשבון ${identity.email}? ${heads.length ? 'העותק הזה יהיה הגרסה הפעילה בענן; שאר העותקים יישארו זמינים בהיסטוריה הקצרה.' : 'לא נמצא עדיין עותק אחר בענן.'}`)) return;
        const head = await store.append(nextRevision(heads, device, curSig), current.text);
        if (!alive(key)) return;
        await saveMeta({binding:{owner,device,rev:head.rev,digest:curSig,projectId:current.projectId}});
      } else {
        const row = heads.find(x => x.rev === rev); if (!row) return;
        const raw = await store.fetch(row);
        const verified = parseCloud(raw, providers);
        if (!alive(key) || !canReplace()) return;
        const newest = revisionHeads(await store.list());
        if (!alive(key)) return;
        if (headIds(newest) !== selection.key) { updateView('conflict', newest, curSig); note('העותקים בענן השתנו בזמן הקריאה. בדוק שוב לפני שחזור.' + account()); return; }
        showReview(row, verified, capture(), newest);
        return;
      }
      if (!alive(key)) return;
      statusCurrent(); updateView('current', [], '');
    });
  }
  $('cloudApplyRemote').onclick = () => void operation(async ({key, identity, store}) => {
    const selected = review;
    if (!selected || !canReplace()) { note('השהה את הסרטון וסיים או בטל טיוטות לפני שחזור.'); return; }
    const newest = revisionHeads(await store.list());
    if (!alive(key)) return;
    checked();
    const prior = capture();
    if (headIds(newest) !== selected.key) { clearReview(); updateView('conflict', newest, await textDigest(prior.text)); note('העותקים בענן השתנו בזמן הבדיקה. השווה שוב.' + account()); return; }
    if (selected.prior !== prior.text || !canReplace()) { clearReview(); note('העבודה במכשיר השתנתה מאז ההשוואה. השווה שוב.' + account()); return; }
    if (!confirm(`לשחזר את העותק שבדקת מהחשבון ${identity.email}? העבודה וההעדפות מהמכשיר יישמרו תחילה בעותק בטיחות מקומי.`)) return;
    await addRecovery(prior);
    if (!alive(key) || !canReplace() || prior.text !== capture().text) { if (alive(key)) note('העבודה השתנתה בזמן הכנת עותק הבטיחות. דבר לא שוחזר.'); return; }
    await apply(selected.verified, () => alive(key));
    if (!alive(key)) return;
    const restored = capture(), digest = await textDigest(restored.text);
    const owner = identity.owner, device = local.binding?.owner === owner && local.binding.device || cloudId();
    const head = newest.length > 1 ? await store.append(nextRevision(newest, device, digest), restored.text) : selected.row;
    if (!alive(key)) return;
    await saveMeta({binding:{owner,device,rev:head.rev,digest,projectId:restored.projectId}});
    if (!alive(key)) return;
    statusCurrent(); updateView('current', [], '');
  });
  function prepareGoogle() {
    if (!supported || !effectiveClient() || loaded) return Promise.resolve();
    if (!loadingGoogle) {
      loadingGoogle = loadGoogleIdentity().then(() => { loaded = true; })
        .finally(() => { loadingGoogle = null; updateButtons(); });
      updateButtons();
    }
    return loadingGoogle;
  }
  async function connect(switchAccount) {
    if (!canConnect()) { note("כבה תחילה את גיבוי Firebase כדי להתחבר ל-Google Drive."); return; }
    if (pendingAuth) return;
    block();
    const clientId = effectiveClient();
    if (!clientId) { note('גיבוי Drive עדיין לא הופעל על ידי בעל האתר.'); return; }
    if (!loaded) {
      note('טוען את חלון ההתחברות של Google…');
      await prepareGoogle();
      note('חלון ההתחברות מוכן. לחץ שוב על התחבר.');
      return;
    }
    if (switchAccount) {
      if (!confirm('להחליף חשבון Google? שום עבודה מהמכשיר לא תועלה לחשבון אחר בלי בחירה מפורשת.')) return;
      // Clear the local automatic-send grant before allowing another identity to connect.
      // Use the native OAuth click immediately; journal clearing is joined before enabling it.
      scopeChannel?.postMessage('stop');
      clearAuth(); desired = '';
    }
    pendingAuth = true; backoff = 0; updateButtons();
    const key = ++epoch;
    controller = new AbortController();
    const tokenTask = requestGoogleToken(clientId, {hint:desired, switchAccount});
    try {
      if (switchAccount) await saveMeta({binding:null});
      const access = await tokenTask;
      const who = await googleAccount(access.token, controller.signal);
      if (key !== epoch) return;
      await saveMeta({clientId, hint:who.email});
      if (key !== epoch) return;
      auth = {...access, ...who, owner:`${clientId}:${who.sub}`};
      desired = who.email;
      note('בודק עותקים בחשבון Google…' + account());
    } catch (error) { void tokenTask.catch(() => {}); if (key === epoch) { clearAuth(); err(error); } }
    finally { pendingAuth = false; updateButtons(); }
    if (auth) void sync(true);
  }
  if (scopeChannel) scopeChannel.onmessage = () => {
    if (!auth && !pendingAuth) return;
    clearAuth(); desired = ''; updateButtons();
    note('החיבור נעצר בכרטיסייה הזאת בעקבות שינוי חשבון בכרטיסייה אחרת. העבודה לא נמחקה.');
  };
  $('cloudConnect').onclick = () => void connect(false).catch(err);
  $('cloudSwitch').onclick = () => void connect(true).catch(err);
  $('cloudDisconnect').onclick = async () => {
    scopeChannel?.postMessage('stop');
    clearAuth(); desired = '';
    updateButtons();
    try {
      await navigator.locks.request('meir-substudio-cloud-sync-v1', async () => { local = await loadCloudLocal() || {}; await saveMeta({binding:null, hint:''}); });
      note('הסנכרון נעצר. העותק בענן והעבודה במכשיר לא נמחקו.');
    } catch { note('החיבור נעצר, אך לא ניתן לעדכן את העדפת הסנכרון בדפדפן.', 'error'); }
  };
  $('cloudSyncNow').onclick = () => void sync(true);
  $('cloudUseLocal').onclick = () => void choose();
  async function recoverLocal(id) {
    if (!canReplace()) return note('השהה את הסרטון וסיים או בטל טיוטות לפני שחזור.');
    if (!confirm('לשחזר את עותק הבטיחות המקומי? הגרסה הפתוחה תישמר בעותק נפרד, והסנכרון ייעצר עד לבחירה מחדש.')) return;
    scopeChannel?.postMessage('stop'); clearAuth(); desired = '';
    try {
      await navigator.locks.request('meir-substudio-cloud-sync-v1', async () => {
        const row = (await getRecovery()).find(x => x.id === id);
        if (!row) return;
        if (!canReplace()) return note('הפרויקט לא הוחלף. השהה את הנגן ונסה שוב.');
        const parsed = parseCloud(JSON.parse(row.text), providers);
        const prior = capture();
        await addRecovery(prior);
        if (!canReplace() || prior.text !== capture().text) return note('העבודה השתנתה בזמן הכנת עותק הבטיחות. דבר לא שוחזר.');
        local = await loadCloudLocal() || {};
        await saveMeta({binding:null,hint:''});
        if (!canReplace() || prior.text !== capture().text) return note('העבודה השתנתה. דבר לא שוחזר.');
        await apply(parsed, () => !auth);
        note('עותק הבטיחות המקומי שוחזר. הסנכרון כבוי.', 'success');
      });
    } catch (e) { err(e); } finally { updateButtons(); }
  }
  supported = hasCrypto();
  try { local = await loadCloudLocal() || {}; recovery = await getRecovery(); }
  catch { supported = false; }
  if (!supported) note('הדפדפן אינו תומך בסנכרון בטוח, או אינו מאפשר אחסון מקומי. עריכה מקומית נשארת זמינה.');
  else if (!effectiveClient()) note('גיבוי Drive עדיין לא הופעל על ידי בעל האתר. העבודה נשמרת במכשיר.');
  else if (local.binding) note('יש גיבוי משויך. התחבר שוב ל-Google כדי להמשיך; עד אז עובדים מקומית.');
  else note('גיבוי Drive כבוי עד להתחברות ובחירה להפעיל אותו.');
  const opening = () => { if ($('cloudBox').open) void prepareGoogle().catch(err); };
  $('cloudBox').addEventListener('toggle', opening);
  opening();
  desired = local.hint || '';
  renderRecovery();
  window.addEventListener('online', () => { if (auth) void sync(true); });
  window.addEventListener('offline', () => { if (auth) note('אין חיבור. השינויים נשמרים במכשיר.'); });
  document.addEventListener('visibilitychange', () => { if (auth && !document.hidden) void sync(); });
  setInterval(() => { if (auth) { updateButtons(); void sync(); } }, POLL_MS);
  return { active: () => Boolean(auth || pendingAuth), dirty() {
    if (!auth || document.hidden) return;
    // At most one normal scan per interval; while actively editing, drafts remain local.
    if (dirtyTimer) clearTimeout(dirtyTimer);
    dirtyTimer = setTimeout(() => void sync(), Math.max(2500, POLL_MS - (now() - lastScan)));
  }};
}
