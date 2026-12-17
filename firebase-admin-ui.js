import {ASS_PRESETS, BUILTIN_DEFAULTS, firebaseAdminStore, readPublicSubstudioDefaults} from './firebase-store.js';

const details = p => `${ASS_PRESETS[p.assPreset]} · ${p.batchSize} שורות לקבוצה · מעקב כתוביות ${p.autoFollow?'פעיל':'כבוי'}`;
const uidOk = /^[a-zA-Z0-9_-]{1,128}$/;

export function bindFirebaseAdminUi({$,config,available,current,credentials,applyShared,notify}) {
  let authorized = false, busy = false, policy, defaults, target, epoch = 0, editorLoaded = false;
  const note = (text,tone='info') => { $('fbAdminStatus').textContent = text; $('fbAdminStatus').dataset.tone = tone; };
  const targetNote = text => { $('fbAdminAccessStatus').textContent = text; };
  const hideEditor = () => { editorLoaded = false; policy = undefined; defaults = undefined; target = undefined; };
  const acct = () => current()?.account;
  const manager = () => authorized && !!acct();
  const knownUid = () => $('fbAdminUid').value.trim();
  function render() {
    $('fbAdminBox').hidden = !manager();
    $('fbAdminBadge').hidden = !manager();
    $('fbAdminRefresh').disabled = busy;
    $('fbAdminControls').hidden = !manager();
    const locked = busy || !manager();
    $('fbAdminLookup').disabled = locked;
    $('fbAdminUid').disabled = locked;
    const selected = !!target && target.uid === knownUid();
    $('fbAdminSelectedUidRow').hidden = !selected;
    $('fbAdminSelectedUid').textContent = selected ? target.uid : '';
    $('fbAdminApprove').disabled = locked || !selected || target?.entry?.value === 'approved';
    $('fbAdminSuspend').disabled = locked || !selected || target?.entry?.value === 'suspended';
    for (const id of ['fbAdminRequire','fbAdminSavePolicy','fbAdminPreset','fbAdminBatch','fbAdminFollow','fbAdminSaveDefaults']) $(id).disabled = locked || !editorLoaded;
  }
  function reset() {
    ++epoch; authorized = false; busy = false; hideEditor();
    $('fbAdminBox').open = false;
    $('fbAdminUid').value = '';
    targetNote(''); note(''); render();
  }
  function reportError(error) {
    const conflict = [400,409,412].includes(error.status);
    if ([401,403].includes(error.status)) {
      authorized = false; hideEditor(); $('fbAdminBox').open = false;
      notify('Firebase לא אישר את הרשאת הניהול. בדוק שנכנסת עם חשבון Google מורשה ובדוק שוב.');
    } else if (conflict) {
      hideEditor();
      note('השמירה נדחתה. ייתכן שהנתונים השתנו מאז הטעינה. רענן ובדוק את הערכים לפני ניסיון נוסף.','error');
    } else {
      hideEditor();
      note('לא התקבל אישור מפורש מ־Firebase. רענן הרשאה ובדוק את הערכים לפני ניסיון נוסף.','error');
    }
  }
  async function run(action,{force=false,requireAdmin=true,quiet=false} = {}) {
    if (busy || !acct() || (requireAdmin && !manager())) return;
    const generation = epoch, start = current(), still = () => epoch === generation && !start.signal.aborted && acct()?.uid === start.account.uid;
    busy = true; render();
    try {
      const ctx = await credentials(force);
      if (!still()) return;
      const service = firebaseAdminStore(config,ctx.account,ctx.signal);
      await action(service,ctx,still);
    } catch (error) {
      if (still() && !quiet) reportError(error);
    } finally {
      if (still()) { busy = false; render(); }
    }
  }
  async function loadEditor(service, still) {
    const [nextPolicy,nextDefaults] = await Promise.all([service.policy(),service.defaults()]);
    if (!still()) return;
    policy = nextPolicy; defaults = nextDefaults; editorLoaded = true;
    const value = defaults?.value || BUILTIN_DEFAULTS;
    $('fbAdminRequire').checked = policy?.value === true;
    $('fbAdminPreset').value = value.assPreset;
    $('fbAdminBatch').value = String(value.batchSize);
    $('fbAdminFollow').checked = value.autoFollow;
    note('הרשאת הניהול נבדקה.');
  }
  function probe(force = false) {
    return run(async (service,_ctx,still) => {
      const allowed = await service.admin();
      if (!still()) return;
      authorized = allowed;
      if (!allowed) {
        $('fbAdminBox').open = false; hideEditor();
        if (force) notify('הרשאת הניהול אינה פעילה בחשבון הזה.');
      } else if ($('fbAdminBox').open) {
        hideEditor(); await loadEditor(service,still);
      }
    },{force,requireAdmin:false,quiet:!force});
  }
  $('fbAdminRefresh').onclick = () => void probe(true);
  $('fbAdminBox').ontoggle = () => {
    if ($('fbAdminBox').open && !editorLoaded) void run((service,_ctx,still) => loadEditor(service,still));
  };
  function showTarget(uid,entry) {
    target = {uid,entry};
    targetNote(entry?.value === 'approved' ? 'נמצא אישור מפורש לחשבון הזה.' : entry?.value === 'suspended'
      ? 'הגישה לגיבוי בענן מושעית בחשבון הזה.' : 'לא מוגדר חריג לחשבון הזה. הגישה תלויה במדיניות הכללית.');
  }
  $('fbAdminUid').oninput = () => { target = undefined; targetNote(''); render(); };
  $('fbAdminUid').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('fbAdminLookup').click(); } };
  $('fbAdminLookup').onclick = () => {
    const uid = knownUid();
    if (!uidOk.test(uid)) return targetNote('הדבק UID תקין מתוך החשבון. לא כתובת דוא״ל.');
    void run(async (service,_ctx,still) => { const entry = await service.access(uid); if (still()) showTarget(uid,entry); });
  };
  function changeAccess(status) {
    if (!target || target.uid !== knownUid()) return;
    const {uid,entry} = target;
    if (!confirm(`${status === 'approved'?'לאשר גישה':'להשעות גישה'} לגיבוי בענן לחשבון ${uid}? גיבויים קיימים לא יימחקו.`)) return;
    void run(async (service,_ctx,still) => {
      await service.setAccess(uid,entry,status);
      if (!still()) return;
      const next = await service.access(uid);
      if (!still()) return;
      showTarget(uid,next);
      note(next?.value === status ? 'Firebase אישר את שינוי ההרשאה.' : 'ההרשאה השתנתה שוב. המצב העדכני מוצג.',next?.value === status ? 'success':'info');
    });
  }
  $('fbAdminApprove').onclick = () => changeAccess('approved');
  $('fbAdminSuspend').onclick = () => changeAccess('suspended');
  $('fbAdminSavePolicy').onclick = () => {
    const value = $('fbAdminRequire').checked;
    if (!confirm(value ? 'לדרוש אישור מראש? חשבונות שלא אושרו לא יוכלו לקרוא או לשמור גיבוי בענן. דבר לא יימחק.' : 'לבטל את דרישת האישור מראש? חשבונות מושעים יישארו חסומים.')) return;
    void run(async (service,_ctx,still) => {
      await service.setPolicy(policy,value);
      if (!still()) return;
      const next = await service.policy();
      if (!still()) return;
      policy = next; $('fbAdminRequire').checked = next?.value === true;
      note(next?.value === value ? 'Firebase אישר את המדיניות.' : 'המדיניות השתנתה שוב. המצב העדכני מוצג.',next?.value === value ? 'success':'info');
    });
  };
  $('fbAdminSaveDefaults').onclick = () => {
    const value = {assPreset:$('fbAdminPreset').value,batchSize:Number($('fbAdminBatch').value),autoFollow:$('fbAdminFollow').checked};
    if (!confirm(`לפרסם תבנית גלויה לכולם? ${details(value)}. היא לא תחול על איש בלי בחירה שלו.`)) return;
    void run(async (service,_ctx,still) => {
      await service.setDefaults(defaults,value);
      if (!still()) return;
      const next = await service.defaults();
      if (!still()) return;
      defaults = next;
      const match = next && Object.keys(value).every(k => next.value[k] === value[k]);
      if (!match) { hideEditor(); note('התבנית השתנתה שוב. רענן את מסך הניהול.'); return; }
      note('Firebase אישר את פרסום התבנית.','success');
    });
  };

  let shared = null;
  const sharedStatus = (msg) => { $('fbSharedStatus').textContent = msg; };
  $('fbSharedBox').hidden = !available;
  $('fbSharedCheck').onclick = async () => {
    shared = null; $('fbSharedApply').hidden = true; $('fbSharedCheck').disabled = true;
    sharedStatus('בודק מה פורסם…');
    try {
      shared = await readPublicSubstudioDefaults(config);
      if (!shared) return sharedStatus('עוד לא פורסמה תבנית מוצעת. ההגדרות שלך לא השתנו.');
      sharedStatus(details(shared.value)); $('fbSharedApply').hidden = false;
    } catch { sharedStatus('לא ניתן לטעון תבנית כרגע. ההגדרות שלך לא השתנו.'); }
    finally { $('fbSharedCheck').disabled = false; }
  };
  $('fbSharedApply').onclick = () => {
    if (!shared || !confirm(`להחיל על ההגדרות במכשיר הזה? ${details(shared.value)}. הכתוביות והפרויקטים לא יוחלפו.`)) return;
    if (applyShared(shared.value) === false) return sharedStatus('השהה את הסרטון וסיים את הפעולה או את הטיוטה הפתוחה לפני החלת התבנית.');
    sharedStatus(`התבנית הוחלה במכשיר: ${details(shared.value)}.`);
  };
  reset();
  return {probe,reset};
}
