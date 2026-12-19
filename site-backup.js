// Full-site backup: project, saved projects, settings, loaded preview fonts and, only on request,
// API keys sealed with a password. Everything here runs locally. Nothing is sent anywhere.
import { readProjectBackup, MAX_PROJECT_SIZE } from "./project-backup.js";

export const FULL_BACKUP_KIND = "full-backup";
export const MAX_FULL_BACKUP_SIZE = 192 * 1024 * 1024;
export const MIN_BACKUP_PASSWORD = 8;
const KDF_ITERATIONS = 600000;
const KDF_MIN = 100000, KDF_MAX = 2000000;
const MAX_ARCHIVES = 60;
const isRecord = (x) => x != null && typeof x === "object" && !Array.isArray(x);
export class BackupError extends Error {}
const fail = (message) => { throw new BackupError(message); };

const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 16384) s += String.fromCharCode(...bytes.subarray(i, i + 16384)); return btoa(s); };
const unb64 = (text, max) => {
  if (typeof text !== "string" || text.length > max || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) fail("קובץ הגיבוי פגום (קידוד).");
  return Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
};

async function deriveKey(password, salt, iterations, usage) {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, material, { name: "AES-GCM", length: 256 }, false, usage);
}
const aad = (iter) => new TextEncoder().encode(`Meir SubStudio keys v1|PBKDF2-SHA256|${iter}|AES-256-GCM`);

// keys: { provider: [secret, ...] } with the active credential first.
export async function sealKeys(keys, password) {
  if (typeof password !== "string" || password.length < MIN_BACKUP_PASSWORD) fail(`הסיסמה חייבת להכיל לפחות ${MIN_BACKUP_PASSWORD} תווים.`);
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, KDF_ITERATIONS, ["encrypt"]);
  const plain = new TextEncoder().encode(JSON.stringify({ keys }));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(KDF_ITERATIONS) }, key, plain));
  return { v: 1, kdf: "PBKDF2-SHA256", iter: KDF_ITERATIONS, cipher: "AES-256-GCM", salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}

export async function openKeys(envelope, password) {
  if (!isRecord(envelope) || envelope.v !== 1 || envelope.kdf !== "PBKDF2-SHA256" || envelope.cipher !== "AES-256-GCM"
      || !Number.isInteger(envelope.iter) || envelope.iter < KDF_MIN || envelope.iter > KDF_MAX) fail("מבנה המפתחות המוצפנים אינו נתמך.");
  const salt = unb64(envelope.salt, 64), iv = unb64(envelope.iv, 32), ct = unb64(envelope.ct, 1024 * 1024);
  if (salt.length !== 16 || iv.length !== 12 || ct.length < 17) fail("קובץ הגיבוי פגום (מפתחות מוצפנים).");
  let plain;
  try {
    const key = await deriveKey(typeof password === "string" ? password : "", salt, envelope.iter, ["decrypt"]);
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: aad(envelope.iter) }, key, ct);
  } catch { fail("הסיסמה שגויה או שהקובץ שונה. דבר לא שוחזר."); }
  let parsed;
  try { parsed = JSON.parse(new TextDecoder().decode(plain)); } catch { fail("קובץ הגיבוי פגום (מפתחות)."); }
  if (!isRecord(parsed?.keys)) fail("קובץ הגיבוי פגום (מפתחות).");
  const out = {};
  for (const [provider, list] of Object.entries(parsed.keys)) {
    if (!/^[a-z]{2,20}$/.test(provider) || !Array.isArray(list) || list.length > 200) continue;
    const clean = list.filter((k) => typeof k === "string" && /^[!-~]{1,512}$/.test(k));
    if (clean.length) out[provider] = clean;
  }
  return out;
}

const ASS_TYPOGRAPHY = new Set(["may", "april", "source", "custom"]);
export function cleanBackupSettings(raw, providers) {
  const s = isRecord(raw) ? raw : {};
  const ai = isRecord(s.ai) ? s.ai : {};
  const str = (v, n = 200) => typeof v === "string" && v.length <= n && !v.includes("\0") ? v : undefined;
  const out = { ai: {}, ass: {}, player: {} };
  if (str(ai.provider, 20)) out.ai.provider = ai.provider;
  for (const p of providers) if (str(ai[`${p}Model`], 200) !== undefined) out.ai[`${p}Model`] = ai[`${p}Model`];
  for (const flag of ["autoFallback", "rankedMode", "crossCloudV182", "localLast", "syncKeysToCloud", "qaAutoReview"]) if (typeof ai[flag] === "boolean") out.ai[flag] = ai[flag];
  // Provider availability/quota status (1.8.51): allowlisted fields only,
  // never key values. Numbers and capped strings; unknown fields dropped.
  if (isRecord(ai.providerStatus)) {
    const num = (v) => Number.isFinite(v) && v >= 0 ? v : 0;
    const entry = (e) => isRecord(e) ? {
      state: ["available","unavailable","waiting","key","approval","unknown"].includes(e.state) ? e.state : "unknown",
      reason: str(e.reason, 600) || "", kind: str(e.kind, 40) || "", httpStatus: num(e.httpStatus),
      model: str(e.model, 200) || "", at: num(e.at), resetAtMs: num(e.resetAtMs),
      resetExact: e.resetExact === true, nextRecheckAt: num(e.nextRecheckAt), checkedAt: num(e.checkedAt),
      quotas: (Array.isArray(e.quotas) ? e.quotas : []).slice(0, 6).flatMap((q) => isRecord(q) && str(q.label, 80) ? [{
        label: q.label, unit: str(q.unit, 30) || "", window: str(q.window, 30) || "",
        source: ["measured","header","endpoint"].includes(q.source) ? q.source : "measured",
        used: Number.isFinite(q.used) ? q.used : null, limit: Number.isFinite(q.limit) ? q.limit : null,
        remaining: Number.isFinite(q.remaining) ? q.remaining : null,
        resetAtMs: num(q.resetAtMs), at: num(q.at) }] : []),
    } : null;
    const status = { providers: {}, models: {} };
    for (const [id, e] of Object.entries(isRecord(ai.providerStatus.providers) ? ai.providerStatus.providers : {})) {
      const c = providers.includes(id) || id === "local" ? entry(e) : null; if (c) status.providers[id] = c;
    }
    for (const [id, e] of Object.entries(isRecord(ai.providerStatus.models) ? ai.providerStatus.models : {})) {
      const c = id.length <= 240 && (providers.includes(id.split(":")[0]) || id.startsWith("local:")) ? entry(e) : null;
      if (c) status.models[id] = c;
    }
    out.ai.providerStatus = status;
  }
  if (Array.isArray(ai.modelOrder)) out.ai.modelOrder = ai.modelOrder.slice(0, 40).flatMap((r) => isRecord(r) && str(r.provider, 20) !== undefined && str(r.model, 200) !== undefined ? [{ provider: r.provider, model: r.model }] : []);
  const a = isRecord(s.ass) ? s.ass : {};
  if (ASS_TYPOGRAPHY.has(a.typography)) out.ass.typography = a.typography;
  if (typeof a.legacyRtl === "boolean") out.ass.legacyRtl = a.legacyRtl;
  const pl = isRecord(s.player) ? s.player : {};
  if (Number.isFinite(pl.volume) && pl.volume >= 0 && pl.volume <= 1) out.player.volume = pl.volume;
  if (Number.isFinite(pl.restoreVolume) && pl.restoreVolume > 0 && pl.restoreVolume <= 1) out.player.restoreVolume = pl.restoreVolume;
  if (typeof pl.muted === "boolean") out.player.muted = pl.muted;
  return out;
}

// parts: { project, settings, archives, previewFontsBase64, sealedKeys? }
export function buildFullBackup({ project, settings, archives, previewFontsBase64, sealedKeys, appVersion }) {
  return { app: "Meir SubStudio", kind: FULL_BACKUP_KIND, backupVersion: 1, appVersion, createdAt: new Date().toISOString(),
    project, settings, archives, previewFonts: previewFontsBase64 || [], keys: sealedKeys || null };
}

export function isFullBackup(json) { return isRecord(json) && json.app === "Meir SubStudio" && json.kind === FULL_BACKUP_KIND; }

// Validates everything before any state is touched. Throws BackupError with a user-facing message.
export function parseFullBackup(json, providers) {
  if (!isFullBackup(json) || json.backupVersion !== 1) fail("זה אינו קובץ גיבוי מלא של Meir SubStudio.");
  if (!isRecord(json.project)) fail("בקובץ חסר פרויקט.");
  let project;
  try { project = readProjectBackup(json.project); } catch (err) { fail(err.message); }
  const archives = [];
  if (json.archives !== undefined) {
    if (!Array.isArray(json.archives) || json.archives.length > MAX_ARCHIVES) fail("רשימת הארכיון בקובץ אינה תקינה.");
    for (const row of json.archives) {
      if (!isRecord(row) || typeof row.id !== "string" || !/^[a-z0-9_-]{1,96}$/i.test(row.id)) fail("פריט ארכיון בקובץ אינו תקין.");
      let snapshot;
      try { snapshot = readProjectBackup(row.snapshot); } catch (err) { fail(`פריט ארכיון: ${err.message}`); }
      const name = typeof row.name === "string" ? row.name.slice(0, 255) : "";
      archives.push({ id: row.id, ...(row.kind === "named-version" && snapshot.projectId ? {kind: "named-version"} : {}), name, cueCount: snapshot.cues.length, updatedAt: typeof row.updatedAt === "string" ? row.updatedAt.slice(0, 40) : "", snapshot });
    }
  }
  let previewFonts = [];
  if (Array.isArray(json.previewFonts) && json.previewFonts.length) {
    try { previewFonts = readProjectBackup({ app: "Meir SubStudio", version: 4, cues: [], assFontsBase64: json.previewFonts }).assFonts; } catch (err) { fail(`גופנים: ${err.message}`); }
  }
  const settings = cleanBackupSettings(json.settings, providers);
  if (isRecord(json.settings?.export)) {
    const ex = json.settings.export;
    settings.export = {cleanRomaji:ex.cleanRomaji === true,fixRtl:ex.fixRtl !== false,
      muxFormat:ex.muxFormat === 'srt' ? 'srt' : 'ass',includeOrigEn:ex.includeOrigEn !== false};
  }
  if ([.5,.75,1,1.25,1.5,2].includes(json.settings?.playbackRate)) settings.playbackRate = json.settings.playbackRate;
  const keys = json.keys == null ? null : json.keys;
  if (keys !== null && !isRecord(keys)) fail("מבנה המפתחות בקובץ אינו תקין.");
  return { project, archives, previewFonts, settings, sealedKeys: keys, appVersion: typeof json.appVersion === "string" ? json.appVersion.slice(0, 20) : "" };
}

// Safety net before download: no saved secret may appear in the output as plain text.
export function assertNoPlainSecrets(text, secrets) {
  for (const secret of secrets) if (secret && text.includes(secret)) fail("בדיקת בטיחות: מפתח API נמצא בקובץ בטקסט גלוי. ההורדה בוטלה.");
}
export const SITE_BACKUP_LIMIT = MAX_FULL_BACKUP_SIZE;
export { MAX_PROJECT_SIZE };
