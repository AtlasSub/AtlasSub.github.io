// =========================================================================
// 💾 מנוע זיכרון מקומי קבוע (IndexedDB + Persistent Storage + Video Handle)
// אחסון בדפדפן, לפי מכסה והרשאות.
// =========================================================================

const DB_NAME = "MeirSubStudioDB";
const DB_VERSION = 1;
const STORE_KV = "kv";
const STORE_PROJECTS = "projects";

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KV)) db.createObjectStore(STORE_KV);
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function kvGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_KV, "readonly");
    const req = tx.objectStore(STORE_KV).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function kvSet(key, val) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_KV, "readwrite");
    tx.objectStore(STORE_KV).put(val, key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = tx.onabort = () => reject(tx.error || new Error("Local storage transaction aborted"));
  });
}

async function kvDelete(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_KV, "readwrite");
    tx.objectStore(STORE_KV).delete(key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = tx.onabort = () => reject(tx.error || new Error("Local storage transaction aborted"));
  });
}

export async function requestPersistentStorage() {
  try {
    if (navigator.storage?.persisted) {
      const already = await navigator.storage.persisted();
      if (already) return true;
    }
    if (navigator.storage?.persist) {
      return await navigator.storage.persist();
    }
  } catch {}
  return false;
}

export async function saveActiveSession(payload) {
  return kvSet("active_session", { ...payload, savedAt: new Date().toISOString() });
}

export async function loadActiveSession() {
  return kvGet("active_session");
}

export async function saveVideoHandle(handle) {
  if (!handle) return kvDelete("video_handle");
  return kvSet("video_handle", handle);
}

export async function loadVideoHandle() {
  return kvGet("video_handle");
}

export async function clearVideoHandle() {
  return kvDelete("video_handle");
}

export async function saveProjectArchive(projectObj) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, "readwrite");
    tx.objectStore(STORE_PROJECTS).put({
      ...projectObj,
      updatedAt: new Date().toISOString()
    });
    tx.oncomplete = () => { globalThis.dispatchEvent?.(new Event("substudio:archives")); resolve(true); };
    tx.onerror = tx.onabort = () => reject(tx.error || new Error("Local storage transaction aborted"));
  });
}

export async function listProjectArchives() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, "readonly");
    const req = tx.objectStore(STORE_PROJECTS).getAll();
    req.onsuccess = () => {
      const rows = (req.result || []).sort((a, b) =>
        String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))
      );
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteProjectArchive(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, "readwrite");
    tx.objectStore(STORE_PROJECTS).delete(id);
    tx.oncomplete = () => { globalThis.dispatchEvent?.(new Event("substudio:archives")); resolve(true); };
    tx.onerror = tx.onabort = () => reject(tx.error || new Error("Local storage transaction aborted"));
  });
}

// Local source of preview-only fonts. The opt-in Firebase backup may include them;
// they never get added to exported subtitle files.
export async function savePreviewFonts(fonts) {
  if (!fonts?.length) return kvDelete("preview_fonts");
  return kvSet("preview_fonts", fonts);
}

export async function loadPreviewFonts() {
  const fonts = await kvGet("preview_fonts");
  return Array.isArray(fonts) && fonts.length ? fonts.filter((font) => font instanceof Uint8Array) : null;
}

export async function clearPreviewFonts() {
  return kvDelete("preview_fonts");
}

export async function saveVideoSource(handle, file) {
  if (!handle && !file) return kvDelete("video_source");
  return kvSet("video_source", { handle, file });
}

export async function loadVideoSource() {
  const source = await kvGet("video_source");
  if (source) return source;
  const handle = await kvGet("video_handle");
  return handle ? { handle } : null;
}

// רשומת ריצת תרגום: ספירות בלבד (בלי תוכן כתוביות), מקומית במכשיר בלבד.
// מאפשרת להציע השלמה של ריצה שהופסקה אחרי רענון, הקפאה או סגירה.
export const loadTranslationRun = () => kvGet('translation_run_v1');
export const saveTranslationRun = (payload) => kvSet('translation_run_v1', { ...payload, savedAt: new Date().toISOString() });
export const clearTranslationRun = () => kvDelete('translation_run_v1');

// Sync metadata and recovery stay device-local; no OAuth tokens are persisted.
export const loadCloudLocal = () => kvGet('cloud_sync_v1');
export const saveCloudLocal = (payload) => kvSet('cloud_sync_v1', payload);
export const loadCloudRecovery = () => kvGet('cloud_recovery_v1');
export const saveCloudRecovery = (payload) => kvSet('cloud_recovery_v1', payload);

// One IndexedDB transaction for Firebase restore. Never sends local recovery material upstream.
export async function saveFirebaseRestore({session, archives, previewFonts, recovery}) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_KV, STORE_PROJECTS], 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('Firebase restore storage failed'));
    const kv = tx.objectStore(STORE_KV), projects = tx.objectStore(STORE_PROJECTS);
    kv.put(recovery, 'firebase_recovery_v1');
    kv.put({...session,savedAt:new Date().toISOString()}, 'active_session');
    if (previewFonts.length) kv.put(previewFonts, 'preview_fonts'); else kv.delete('preview_fonts');
    for (const row of archives) projects.put(row);
  });
}
export const loadFirebaseRecovery = () => kvGet('firebase_recovery_v1');
