// =========================================================================
// ⏱️ טיימרים עמידי-רקע (Background-resistant timers)
// דפדפנים מצמצמים טיימרים של כרטיסייה מוסתרת (עד דקה בין הקצות במצב חיסכון
// אגרסיבי), ולכן המתנות setTimeout רגילות עלולות "להיתקע" כשעוזבים את
// הכרטיסייה. Worker ייעודי אינו כפוף לצמצום הזה, וההודעה שלו ממתינה לדף גם
// אם הדפדפן הקפיא את הכרטיסייה לזמן מה: ההמתנה מסתיימת כשהדף חוזר לפעולה,
// והריצה ממשיכה מאותה נקודה בלי לשלוח בקשה כפולה. אם Worker אינו זמין,
// נופלים לטיימר הרגיל של הדף (התנהגות כמו קודם).
// =========================================================================
const WORKER_SOURCE = "self.onmessage=function(e){var d=e.data||{};setTimeout(function(){self.postMessage({id:d.id});},Math.max(0,+d.ms||0));};";

let worker = null;
let workerFailed = false;
let nextId = 1;
const pending = new Map();

// Worker שקרס לא משאיר המתנות תלויות: משלימים אותן מיד (פעולה בטוחה — המתנה
// שמסתיימת מוקדם רק מקדמת את הבדיקה הבאה, ואינה יוצרת בקשות כפולות).
function flushPending() {
  const entries = [...pending.values()];
  pending.clear();
  entries.forEach((fire) => fire());
}

function ensureWorker() {
  if (worker || workerFailed) return worker;
  try {
    const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }));
    const created = new Worker(url);
    URL.revokeObjectURL(url);
    created.onmessage = (event) => {
      const id = event?.data?.id;
      const fire = pending.get(id);
      if (!fire) return;
      pending.delete(id);
      fire();
    };
    created.onerror = () => {
      workerFailed = true;
      try { created.terminate(); } catch {}
      if (worker === created) worker = null;
      flushPending();
    };
    worker = created;
  } catch {
    workerFailed = true;
    worker = null;
  }
  return worker;
}

// כמו setTimeout, אבל נשאר מדויק גם כשהכרטיסייה ברקע. מחזיר פונקציית ביטול.
export function bgSetTimeout(callback, ms) {
  const delay = Math.max(0, Number(ms) || 0);
  if (!ensureWorker()) {
    const timer = setTimeout(callback, delay);
    return () => clearTimeout(timer);
  }
  let done = false;
  let fallbackTimer = 0;
  const fire = () => {
    if (done) return;
    done = true;
    clearTimeout(fallbackTimer);
    callback();
  };
  const id = nextId++;
  pending.set(id, fire);
  // רשת ביטחון בטיימר הדף: אם ה-Worker לא השיב בזמן מסיבה כלשהי, הירייה
  // מתבצעת באיחור קטן במקום ללכת לאיבוד. הירייה הראשונה מנצחת; אין כפילות.
  fallbackTimer = setTimeout(() => { pending.delete(id); fire(); }, delay + 2000);
  try { worker.postMessage({ id, ms: delay }); }
  catch { pending.delete(id); }
  return () => {
    if (done) return;
    done = true;
    clearTimeout(fallbackTimer);
    pending.delete(id);
  };
}

// המתנה עם ביטול דרך AbortSignal; מחליפה את setTimeout בהמתנות ריצת התרגום.
export function bgWait(ms, signal) {
  if (signal?.aborted || !(Number(ms) > 0)) return Promise.resolve();
  return new Promise((resolve) => {
    const cancel = bgSetTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { cancel(); resolve(); }, { once: true });
  });
}
