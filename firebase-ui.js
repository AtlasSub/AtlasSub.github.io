import {FIREBASE_CONFIG} from './firebase-config.js';
import {configuredFirebase, firebaseAdminStore, firebaseStore, signInFirebase, refreshFirebase, validAccount, FirebaseError} from './firebase-store.js';
import {packFirebase, parseFirebase} from './firebase-backup.js';
import {loadFirebaseRecovery} from './storage-db.js';
import {bindFirebaseAdminUi} from './firebase-admin-ui.js';

const SESSION_KEY = 'meir-substudio-firebase-session-v1';
const OWNER_KEY = 'meir-substudio-firebase-owner-v1';
const NOW = 400, NORMAL = 2500; // 1.8.54 real-time: seconds, not manual
const PENDING_KEY = 'meir-substudio-firebase-pending-v1';
const localeTime = (iso) => new Date(iso).toLocaleString('he-IL', {dateStyle:'short',timeStyle:'medium'});
const unavailable = {
  INVALID_BACKUP:'עותק הענן לא עבר בדיקת תקינות. דבר לא שוחזר.',
  PERMISSION_DENIED:'אין הרשאה ל-Firestore. בדוק את החשבון, את מסד הנתונים (default) ואת החוקים.',
  RESOURCE_EXHAUSTED:'Firebase הגביל את הבקשות או המכסה. הגיבוי המקומי ממשיך.',
  GOOGLE_POPUP_CLOSED:'החלון של Google נסגר. אפשר לבחור להתחבר שוב.',
  GOOGLE_POPUP_BLOCKED:'הדפדפן חסם את ההתחברות. אפשר חלונות קופצים לאתר ונסה שוב, או פתח בדפדפן רגיל במקום דפדפן בתוך אפליקציה.',
  GOOGLE_DOMAIN:'כתובת האתר אינה מורשית ב־Firebase Authentication. בעל האתר צריך להוסיף את הדומיין תחת Authorized domains.',
  GOOGLE_DISABLED:'בעל האתר צריך להפעיל את Google תחת Firebase Authentication → Sign-in method.',
  GOOGLE_ACCOUNT_LINK_REQUIRED:'הכתובת משויכת לחשבון Firebase עם שיטת כניסה אחרת. התחבר בדרך הקודמת כדי לפתוח את הגיבוי הקיים.',
  GOOGLE_ACCOUNT_UNVERIFIED:'Firebase לא אישר זהות Google עם כתובת דוא״ל מאומתת.',
  GOOGLE_NETWORK:'לא ניתן להגיע ל־Google כרגע. נסה שוב כשהרשת זמינה.',
  GOOGLE_SIGNIN_FAILED:'התחברות עם Google לא הושלמה. בדוק את הגדרת Firebase ואת כתובת האתר.',
  INVALID_LOGIN_CREDENTIALS:'ההתחברות נכשלה. בדוק את כתובת הדוא״ל והסיסמה.',
  INVALID_PASSWORD:'ההתחברות נכשלה. בדוק את כתובת הדוא״ל והסיסמה.',
  EMAIL_NOT_FOUND:'ההתחברות נכשלה. בדוק שחשבון Firebase נוצר בפרויקט הנכון.',
  USER_DISABLED:'החשבון מושבת ב-Firebase.',
  OPERATION_NOT_ALLOWED:'הפעל Email/Password ב-Firebase Authentication.',
  INVALID_ARGUMENT:'Firebase דחה את הבקשה. בדוק את הגדרת האתר ואת גרסת החוקים.'
};

export function bindFirebaseUi({providers, capture, canConnect, canReplace, apply, downloadRecovery, applySharedDefaults, localInfo}) {
  const $ = id => document.getElementById(id);
  const config = FIREBASE_CONFIG;
  const configured = configuredFirebase(config);
  const supported = window.isSecureContext && !!crypto.subtle && !!navigator.locks?.request
    && typeof CompressionStream === 'function' && typeof DecompressionStream === 'function' && !!AbortSignal.any;
  let account = null, provider = '', head = null, enabled = false, inspected = false, attempted = '', status = '', tone = 'info';
  let busy = false, online = navigator.onLine, controller, lockRelease, timer, scheduledAt = 0, backoff = 0, rev = 0, pending = false, priorityPending = false;
  const namespace = () => `${config.projectId}:${account?.uid}`;
  const canUse = () => configured && supported;
  let googleLogin = null, googleLoading = null, googleLoadFailed = false, lastAuthError = '';
  const manager = bindFirebaseAdminUi({$,config,available:configured,
    current:() => account && controller ? {account,signal:controller.signal} : null,
    credentials,applyShared:applySharedDefaults,notify:message => note(message)});
  function readSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
      const s = JSON.parse(raw);
      return s?.project === config.projectId && validAccount(s.account) ? s : null;
    } catch { return null; }
  }
  function saveSession() {
    try {
      if (!account) {
        localStorage.removeItem(SESSION_KEY);
        sessionStorage.removeItem(SESSION_KEY);
      } else {
        const data = JSON.stringify({project:config.projectId,account,
          continue:enabled, base:head?.digest || '', attempted, provider});
        localStorage.setItem(SESSION_KEY, data);
        sessionStorage.removeItem(SESSION_KEY);
      }
    } catch { /* Backup works while the page is open even if browser persistence is disabled. */ }
  }
  const markPending = () => { try { localStorage.setItem(PENDING_KEY, JSON.stringify({ns:namespace(), at:Date.now()})); } catch {} };
  const clearPending = () => { try { localStorage.removeItem(PENDING_KEY); } catch {} };
  const hasPending = () => { try { return JSON.parse(localStorage.getItem(PENDING_KEY))?.ns === namespace(); } catch { return false; } };
  const dialog = $('accountDialog'), headerAccount = $('btnOpenAccount');
  function render() {
    headerAccount.dataset.connected = String(!!account);
    headerAccount.setAttribute('aria-label', account ? 'חשבון, מחובר' : 'חשבון');
    headerAccount.querySelector('.account-dot').hidden = !account;
    const av = $('accountAvatar'), nm = $('accountName');
    if (av && nm) {
      const display = account ? (account.name || (account.email || '').split('@')[0]) : '';
      nm.textContent = account ? display : 'חשבון';
      av.hidden = !account;
      if (account) {
        const initials = display.trim().split(/\s+/).slice(0,2).map(w=>w[0]).join('').toUpperCase() || '?';
        if (account.photo && /^https:\/\/[a-z0-9.-]+\.googleusercontent\.com\//.test(account.photo)) {
          if (av.dataset.src !== account.photo) {
            av.dataset.src = account.photo;
            const img = Object.assign(document.createElement('img'), {src:account.photo, alt:'', referrerPolicy:'no-referrer'});
            img.onerror = () => { // retry once with default referrer, then initials
              if (!img.dataset.retried) { img.dataset.retried = '1'; img.removeAttribute('referrerpolicy'); img.src = account.photo; }
              else { av.dataset.src=''; av.textContent = initials; }
            };
            av.replaceChildren(img);
          }
        } else { av.dataset.src=''; av.textContent = initials; }
        headerAccount.title = `${account.email} · ${status}`;
      }
    }
    $('fbLoginChoices').hidden = !!account;
    $('fbPasswordOptions').hidden = !canUse();
    $('fbSignIn').hidden = !!account || !canUse();
    $('fbGoogleSignIn').disabled = !canUse() || busy || (!googleLogin && !googleLoadFailed);
    $('fbGoogleLabel').textContent = busy && !account ? 'מתחבר…' : googleLoadFailed ? 'נסה שוב עם Google' : googleLoading ? 'טוען כניסה עם Google…' : 'התחבר עם Google';
    $('fbSignedLabel').textContent = provider === 'google' ? 'מחובר עם Google' : 'מחובר ל־Firebase';
    $('fbActions').hidden = !account;
    $('fbSignInButton').disabled = busy;
    $('fbSave').disabled = busy || !inspected;
    $('fbSave').hidden = enabled; // auto backup only while connected
    $('fbRestore').disabled = busy || !head || !inspected;
    $('fbCheck').disabled = busy;
    $('fbSignOut').disabled = busy;
    $('fbAccount').textContent = account?.email || '';
    $('fbUid').textContent = account?.uid || '';
    $('fbLast').textContent = head ? `עותק אחרון שאומת ב-Firebase: ${localeTime(head.savedAt)}` : '';
    for (const id of ['fbStatus','fbAiStatus']) {
      const el = $(id); el.textContent = status; el.dataset.tone = tone;
    }
    const fixBox = $('fbAuthFix');
    if (fixBox) {
      fixBox.hidden = !['GOOGLE_DOMAIN','GOOGLE_DISABLED','PERMISSION_DENIED'].includes(lastAuthError) || !!account;
      $('fbAuthDomain').textContent = location.hostname;
      $('fbConsoleLink').href = `https://console.firebase.google.com/project/${config.projectId}/authentication/settings`;
    }
    $('fbAiStatus').hidden = !configured;
    const ind = $('syncIndicator');
    if (ind) {
      const show = !!account;
      ind.hidden = !show;
      if (show) {
        const time = head?.savedAt ? new Date(head.savedAt).toLocaleTimeString('he-IL') : '';
        ind.textContent = !online ? '☁️ ממתין לחיבור' : busy && enabled ? '☁️ מסנכרן…' : tone === 'error' ? '☁️ שגיאת סנכרון' : pending ? '☁️ ממתין לסנכרון' : enabled ? `☁️ סונכרן ${time}` : '☁️ מחובר';
        ind.dataset.tone = tone;
        ind.title = status;
      }
    }
  }
  function note(text, kind = 'info') { status = text; tone = kind; render(); }
  function failure(error) {
    if ((error.status === 401 && account) || error.code === 'TOKEN_EXPIRED') {
      end('החיבור ל-Firebase פג. התחבר שוב. השינויים האחרונים עשויים להישמר רק במכשיר.'); return;
    }
    lastAuthError = error?.code || '';
    const exact = {
      GOOGLE_DOMAIN: `הדומיין ${location.hostname} אינו מורשה בפרויקט Firebase שהאתר מחובר אליו (${config.projectId}). הוסף בדיוק את ${location.hostname} תחת Authentication → Settings → Authorized domains באותו פרויקט, ואז לחץ "בדוק שוב".`,
      GOOGLE_DISABLED: `ספק Google כבוי בפרויקט ${config.projectId}. הפעל אותו תחת Authentication → Sign-in method → Google, ואז לחץ "בדוק שוב".`,
      GOOGLE_POPUP_BLOCKED: unavailable.GOOGLE_POPUP_BLOCKED,
      PERMISSION_DENIED: `הכניסה הצליחה אבל Firestore דחה את הגישה בפרויקט ${config.projectId}: בדוק שהחוקים מאפשרים למשתמש המחובר גישה למסמכים שלו (request.auth.uid), ואז לחץ "בדוק שוב".`
    }[lastAuthError];
    const message = exact || unavailable[error?.code] || (error instanceof FirebaseError
      ? 'לא ניתן לאשר את הפעולה ב-Firebase.' : !navigator.onLine || error instanceof TypeError || error?.name === 'TimeoutError'
        ? 'לא ניתן להגיע ל-Firebase כרגע.' : error?.message || 'פעולת Firebase לא הושלמה.');
    note(`${message} השינויים האחרונים עשויים להישמר רק במכשיר.`, 'error');
  }
  function end(text) {
    controller?.abort(); controller = null; lockRelease?.(); lockRelease = null;
    clearTimeout(timer); scheduledAt = 0; pending = false; priorityPending = false; backoff = 0;
    account = null; provider = ''; head = null; enabled = false; inspected = false; attempted = '';
    manager.reset(); saveSession(); note(text);
  }
  function takeLock() {
    return new Promise((resolve,reject) => {
      navigator.locks.request('meir-substudio-firebase-exclusive-v1',{ifAvailable:true}, lock => {
        if (!lock) { reject(new Error('גיבוי Firebase פעיל בכרטיסייה אחרת. השתמש בה או סגור אותה.')); return; }
        return new Promise(release => { lockRelease = release; resolve(); });
      }).catch(reject);
    });
  }
  let refreshing = null;
  async function credentials(force = false) {
    const here = account, sig = controller.signal;
    if (force || here.expires - Date.now() < 60000) {
      if (refreshing?.signal !== sig) {
        const task = {signal:sig,promise:refreshFirebase(config,here,sig)};
        refreshing = task;
        void task.promise.finally(() => { if (refreshing === task) refreshing = null; }).catch(() => {});
      }
      const next = await refreshing.promise;
      if (sig.aborted) throw sig.reason;
      account = next; saveSession();
    }
    return {account,signal:sig};
  }
  async function store() {
    const ctx = await credentials();
    return firebaseStore(config,ctx.account.uid,ctx.account.token,ctx.signal);
  }
  async function explainFailure(error) {
    if (error.status !== 403 || !account || !controller) { failure(error); return; }
    const here = account, sig = controller.signal;
    enabled = false; inspected = false; head = null; pending = false; priorityPending = false; attempted = '';
    clearTimeout(timer); scheduledAt = 0; saveSession();
    try {
      const meta = firebaseAdminStore(config,here,sig), access = await meta.access();
      if (sig.aborted) return;
      if (access?.value === 'suspended') {
        note('הגישה לגיבוי Firebase מושעית לחשבון הזה. העותק בענן לא נמחק והעריכה המקומית נמשכת.','error'); return;
      }
      if (!access && (await meta.policy())?.value === true) {
        if (sig.aborted) return;
        note('נדרש אישור מנהל לגיבוי בענן. העתק את ה־UID כדי לבקש אישור. לאחר אישור לחץ ״בדוק את העותק בענן״.','error'); return;
      }
    } catch { /* Older or unavailable rules. Show the original permission failure. */ }
    if (!sig.aborted) failure(error);
  }
  function inspectStatus() {
    lastAuthError = '';
    if (enabled) note('גיבוי אוטומטי פעיל · נשמר מעצמו כל עוד חשבון Google מחובר, אין צורך ללחוץ על דבר.');
    else if (head) note('יש עותק בענן. בחר לשחזר אותו או לגבות במקומו את העבודה שבמכשיר. לא בוצעה העלאה.');
    else note('אין עותק בחשבון הזה. לחץ ״הפעל גיבוי אוטומטי״ כדי לגבות את העבודה שבמכשיר.');
    $('fbSave').hidden = enabled;
    $('fbSave').textContent = head ? 'השתמש בעבודה שבמכשיר' : 'הפעל גיבוי אוטומטי';
  }
  function prepareGoogle() {
    if (!canUse() || googleLogin || googleLoading) return;
    googleLoadFailed = false;
    googleLoading = import('./firebase-google.js').then(({createFirebaseGoogleSignin}) => {
      googleLogin = createFirebaseGoogleSignin(config);
      if (status === 'טוען את אפשרות הכניסה עם Google…') note('מוכן. לחץ ״התחבר עם Google״.');
    }).catch(() => {
      googleLoadFailed = true;
      if (!account) note('אפשרות הכניסה לא נטענה. בדוק שהקבצים עלו לאתר ושיש חיבור, ונסה שוב.','error');
    }).finally(() => { googleLoading = null; render(); });
    render();
  }
  async function open(resume, credential) {
    lastAuthError = '';
    if (busy || account || !canUse()) return;
    if (!canConnect()) return note('כבה תחילה את גיבוי Google Drive כדי להתחבר ל-Firebase.');
    busy = true; note('מתחבר ל-Firebase…');
    let held = false;
    try {
      await takeLock(); held = true;
      controller = new AbortController();
      account = resume?.account || (credential.google ? await googleLogin(controller.signal) : await signInFirebase(config,credential.email,credential.password,controller.signal));
      provider = resume ? (resume.provider === 'google' ? 'google' : '') : (credential.google ? 'google' : '');
      let owner;
      try { owner = localStorage.getItem(OWNER_KEY); } catch { throw new Error('לא ניתן לוודא את שיוך החשבון במכשיר. הגיבוי לא הופעל.'); }
      if (owner && owner !== namespace()) throw new Error('המכשיר משויך לחשבון Firebase אחר. כדי שלא לערבב פרויקטים, פתח פרופיל דפדפן נפרד.');
      if (!resume) saveSession();
      void manager.probe();
      const remote = await (await store()).head();
      const digest = remote?.digest || '';
      head = remote; inspected = true;
      const bound = owner === namespace();
      const local = localInfo?.() || {cues:0};
      const remoteChanged = bound && resume && digest && digest !== resume.base && digest !== resume.attempted;
      attempted = '';
      if (bound && remoteChanged && !hasPending()) {
        // Another device saved newer work and this device has no unsynced
        // edits: restore it automatically (local recovery copy is kept).
        enabled = false; saveSession(); inspectStatus();
        busy = false; render();
        await restoreRemote(true);
        return;
      }
      if (bound && remoteChanged && hasPending()) {
        enabled = false; saveSession();
        note('יש עותק חדש יותר בענן וגם שינויים שלא סונכרנו במכשיר. בחר בחשבון: שחזר מהענן או גבה את המכשיר. דבר לא נדרס.', 'error');
        return;
      }
      // 1.8.54: automatic background backup. A bound device, a first
      // sign-in with no cloud copy, or a fresh device with no local work
      // needs no manual activation click.
      if (bound || !head) { if (!bound) bindOwner(); enabled = true; }
      else if (head && !local.cues) {
        bindOwner(); enabled = false; saveSession(); inspectStatus();
        busy = false; render();
        await restoreRemote(true);
        return;
      } else enabled = false;
      saveSession(); inspectStatus();
      if (enabled) schedule(NOW);
    } catch (error) {
      // Keep a legitimate account after a transient initial read failure so it can be retried without sign-in.
      if (!account || !(error instanceof TypeError || error instanceof FirebaseError || error.name === 'TimeoutError') || [400,401].includes(error.status)) {
        if (held) end('גיבוי Firebase לא מחובר.');
      }
      await explainFailure(error);
    } finally { busy = false; render(); if (enabled && account) schedule(NOW); }
  }
  function schedule(delay) {
    if (!enabled || !account || controller.signal.aborted) return;
    pending = true;
    if (delay <= NOW) priorityPending = true;
    if (!online) return;
    const at = Math.max(Date.now() + (priorityPending ? NOW : delay), backoff);
    if (scheduledAt && scheduledAt <= at) return;
    clearTimeout(timer); scheduledAt = at;
    timer = setTimeout(() => { scheduledAt = 0; if (busy) { schedule(priorityPending ? NOW : NORMAL); return; } void flush(); }, Math.max(0,at-Date.now()));
  }
  async function reconcile(service) {
    const current = await service.head();
    const remote = current?.digest || '';
    if (remote === (head?.digest || '') || (remote && remote === attempted)) {
      head = current; attempted = ''; saveSession(); return true;
    }
    head = current; enabled = false; attempted = ''; pending = false; priorityPending = false;
    saveSession(); inspectStatus(); return false;
  }
  async function flush() {
    if (!enabled || busy || !account || !online) return;
    clearTimeout(timer); scheduledAt = 0;
    busy = true; pending = false; priorityPending = false;
    const sig = controller.signal;
    note('מכין גיבוי Firebase. השמירה בענן עדיין לא אושרה.');
    try {
      const service = await store();
      if (attempted && !await reconcile(service)) return;
      const packed = await packFirebase(await capture());
      if (sig.aborted) return;
      if (head?.digest === packed.digest) { clearPending(); note('אין שינויים מאז הגיבוי האחרון ב-Firebase.', 'success'); return; }
      attempted = packed.digest; saveSession();
      head = await service.put(head, packed);
      if (sig.aborted) return;
      attempted = ''; saveSession(); backoff = 0; clearPending();
      note(`Firebase אישר את שמירת הגיבוי · ${new Date().toLocaleTimeString('he-IL')}`, 'success');
    } catch (error) {
      if (!sig.aborted) {
        if (attempted && [409,412].includes(error.status)) {
          try {
            if (!await reconcile(await store())) return;
            note('Firebase אישר את הגיבוי הקודם. בודק אם נשארו שינויים.', 'success');
            pending = true;
          } catch (e) { await explainFailure(e); pending = e.status !== 403; }
        } else { await explainFailure(error); pending = error.status !== 403; if (pending) markPending(); }
        backoff = Date.now() + (error.status === 429 ? 120000 : 45000);
      }
    } finally {
      busy = false; render();
      if (pending) schedule(NORMAL);
    }
  }
  function bindOwner() {
    const previous = localStorage.getItem(OWNER_KEY);
    if (previous && previous !== namespace()) throw new Error('התגלה חשבון Firebase אחר במכשיר. דבר לא הועלה.');
    localStorage.setItem(OWNER_KEY, namespace());
  }
  function showAccount() {
    // Never show a stale auth error: revalidate on every modal open.
    if (!account && lastAuthError) { lastAuthError = ''; note('מוכן. לחץ "התחבר עם Google" כדי לבדוק שוב.'); }
    if (dialog.open) return;
    dialog.showModal();
    dialog.querySelector('.modal-body').scrollTop = 0;
    if (!account) prepareGoogle();
    else void manager.probe();
  }
  headerAccount.onclick = showAccount;
  $('btnSettingsAccount').onclick = () => {
    $('settingsModal').classList.add('hidden');
    headerAccount.focus({preventScroll:true});
    showAccount();
  };
  $('btnCloseAccount').onclick = () => dialog.close();
  $('fbGoogleSignIn').onclick = () => {
    if (!googleLogin) { note('טוען את אפשרות הכניסה עם Google…'); prepareGoogle(); return; }
    void open(null,{google:true});
  };
  $('fbSignIn').onsubmit = (e) => {
    e.preventDefault();
    const email = $('fbEmail').value.trim(), password = $('fbPassword').value;
    $('fbPassword').value = '';
    void open(null,{email,password});
  };
  $('fbSignOut').onclick = () => end('גיבוי Firebase נעצר. עותק הענן והעבודה במכשיר לא נמחקו.');
  $('fbRetrySignIn').onclick = () => { lastAuthError = ''; render(); $('fbGoogleSignIn').click(); };
  $('fbCopyDomain').onclick = async () => {
    try { await navigator.clipboard.writeText(location.hostname); note(`הדומיין ${location.hostname} הועתק.`); }
    catch { note(`העתק ידנית את הדומיין: ${location.hostname}`); }
  };
  window.addEventListener('beforeunload', () => { if (enabled && account && pending) void flush(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && enabled && account && pending) void flush(); });
  $('fbCopyUid').onclick = async () => {
    const uid = account?.uid;
    if (!uid) return;
    const button = $('fbCopyUid');
    try { await navigator.clipboard.writeText(uid); if (account?.uid === uid) button.textContent = 'UID הועתק'; }
    catch { if (account?.uid === uid) button.textContent = 'העתק ידנית מהשורה'; }
    setTimeout(() => { button.textContent = 'העתק UID'; },3000);
  };
  $('fbCheck').onclick = async () => {
    if (!account || busy) return;
    const sig = controller.signal;
    void manager.probe();
    busy = true; render();
    try {
      const service = await store();
      if (enabled) await reconcile(service);
      else head = await service.head();
      if (sig.aborted) return;
      inspected = true; inspectStatus();
    } catch (error) { if (!sig.aborted) await explainFailure(error); }
    finally { busy = false; render(); if (pending) schedule(NORMAL); }
  };
  $('fbSave').onclick = async () => {
    if (!account || busy || !inspected) return;
    try {
      if (!enabled) {
        const question = head ? `להחליף את העותק שנבדק (${localeTime(head.savedAt)}) בעבודה ובארכיון שבמכשיר ולהפעיל גיבוי אוטומטי עבור ${account.email}?`
          : `להעלות את הפרויקט, ההגדרות והארכיון שבמכשיר אל ${account.email} ולהמשיך לגבות אוטומטית?`;
        if (!confirm(question)) return;
        bindOwner(); enabled = true; saveSession(); inspectStatus();
      }
      if (!online) { schedule(NOW); note('אין חיבור. הגיבוי עדיין לא אושר ב-Firebase.'); return; }
      backoff = 0; await flush();
    } catch (error) { failure(error); }
  };
  async function restoreRemote(auto = false) {
    if (!account || busy || !head) return;
    if (!canReplace()) return note('השהה את הסרטון וסיים פעולות וטיוטות פתוחות לפני שחזור.');
    const sig = controller.signal, startRev = rev;
    busy = true; note('קורא ובודק את עותק Firebase…');
    try {
      const service = await store(), selected = head;
      const data = parseFirebase(await service.get(selected),providers);
      if (sig.aborted) return;
      const checked = await service.head();
      if (sig.aborted) return;
      if (checked?.updateTime !== selected.updateTime) { head = checked; enabled = false; saveSession(); return inspectStatus(); }
      if (!canReplace() || startRev !== rev) return note('העבודה השתנתה בזמן הבדיקה. דבר לא שוחזר; נסה שוב לאחר השהיה.');
      const {project} = data.active;
      if (!auto && !confirm(`לשחזר את העותק מ-${localeTime(selected.savedAt)}? ${project.subFileName || 'פרויקט כתוביות'} · ${project.cues.length} כתוביות · ${data.archives.length} פריטי ארכיון. הפרויקט הפתוח וההגדרות יוחלפו, הארכיון ימוזג ויישמר עותק בטיחות מקומי של המצב הקודם. גיבוי אוטומטי יופעל מחדש ויכלול את הארכיון הממוזג.`)) return inspectStatus();
      bindOwner();
      await apply(data, () => !sig.aborted && startRev === rev);
      if (sig.aborted) return;
      head = selected; enabled = true; attempted = ''; clearPending(); saveSession();
      $('fbRecovery').hidden = false;
      inspectStatus(); note('העותק שוחזר. גיבוי אוטומטי פעיל. אפשר להוריד את העותק המקומי מלפני השחזור.', 'success');
    } catch (error) { if (!sig.aborted) await explainFailure(error); }
    finally { busy = false; render(); if (pending) schedule(NORMAL); }
  }
  $('fbRestore').onclick = () => void restoreRemote(false);
  $('fbRecovery').onclick = async () => {
    try { const saved = await loadFirebaseRecovery(); if (saved) downloadRecovery(saved); }
    catch { note('לא ניתן לקרוא את עותק הבטיחות המקומי.', 'error'); }
  };
  void loadFirebaseRecovery().then(saved => { $('fbRecovery').hidden = !saved; }).catch(() => {});
  window.addEventListener('online', () => { online = true; if (enabled) { backoff = 0; schedule(NOW); } });
  window.addEventListener('offline', () => { online = false; if (enabled) note('אין חיבור. גיבוי Firebase יחכה; העריכה ממשיכה מקומית.'); });
  $('fbSetup').hidden = configured;
  note(canUse() ? 'גיבוי Firebase כבוי עד להתחברות והפעלה.' : configured ? 'הדפדפן אינו תומך בגיבוי Firebase. העריכה המקומית זמינה.' : 'Firebase עדיין לא הוגדר באתר. עריכה וגיבוי מקומי ממשיכים כרגיל.');
  const resume = canUse() && readSession();
  if (resume) void open(resume);
  return {
    dirty(priority = false) { rev++; markPending(); if (!enabled) return; schedule(priority ? NOW : NORMAL); },
    active: () => !!account || busy
  };
}
