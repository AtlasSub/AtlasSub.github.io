// User-provided project files are data. Build an allowlisted snapshot before touching the active project.
export const MAX_PROJECT_SIZE = 64 * 1024 * 1024;
const MAX_FONT_BYTES = 24 * 1024 * 1024;
const MAX_TIME = 7 * 86400;
const CUE_MAX = 50000;
const isRecord = (x) => x != null && typeof x === "object" && !Array.isArray(x);
const reject = (part) => { throw new Error(`גיבוי לא תקין: ${part}. הפרויקט הפתוח לא שונה.`); };
const text = (value, n, field, fallback = "") => {
  if (value === undefined || value === null) return fallback;
  return typeof value === "string" && value.length <= n && !value.includes("\0") ? value : reject(field);
};
const number = (v, lo, hi, field) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : reject(field);
const bool = (v, fallback = false) => typeof v === "boolean" ? v : fallback;
const hex = (v, fallback = "") => typeof v === "string" && /^#[a-f0-9]{6}$/i.test(v) ? v : fallback;
const idPattern = /^[a-z0-9_-]{1,96}$/i;
const fieldPattern = /^[a-z][a-z0-9]{0,31}$/i;
const SUB_TYPES = new Set(["ass", "ssa", "srt", "vtt", "sbv", "sub"]);
const GENRES = new Set(["natural", "comedy", "drama", "scifi", "doc", "kids"]);

function style(v) {
  if (v != null && !isRecord(v)) reject("עיצוב כתובית");
  const s = v || {};
  const out = { bold: bool(s.bold), italic: bool(s.italic), underline: bool(s.underline), color: hex(s.color),
    rotate: Number.isFinite(s.rotate) ? s.rotate : 0,
    align: Number.isInteger(s.align) && s.align >= 1 && s.align <= 9 ? s.align : 2 };
  if (typeof s.fontFamily === "string") out.fontFamily = text(s.fontFamily, 128, "שם גופן");
  if (typeof s.outlineColor === "string") out.outlineColor = hex(s.outlineColor);
  for (const k of ["fontSize", "outline", "marginL", "marginR", "marginV"]) if (Number.isFinite(s[k])) out[k] = s[k];
  return out;
}

function assColumns(cols) {
  if (!Array.isArray(cols) || cols.length < 3 || cols.length > 32 || cols.some((v) => typeof v !== "string" || !fieldPattern.test(v))) reject("עמודות ASS");
  const lower = cols.map((v) => v.toLowerCase());
  if (new Set(lower).size !== lower.length || !lower.includes("start") || !lower.includes("end") || lower.at(-1) !== "text") reject("עמודות ASS");
  return [...cols];
}

function assEvent(v) {
  if (!isRecord(v)) reject("אירוע ASS");
  const columns = assColumns(v.columns);
  if (!Array.isArray(v.fields) || v.fields.length !== columns.length) reject("שדות ASS");
  const singleLine = (x) => {
    const v = text(x, 32768, "שדה ASS");
    if (/[\r\n]/.test(v)) reject("שדה ASS");
    return v;
  };
  return { columns, fields: v.fields.map(singleLine), ...(v.prefix != null ? { prefix: singleLine(v.prefix) } : {}), raw: singleLine(v.raw), plain: text(v.plain, 32768, "טקסט ASS"),
    order: number(v.order, 0, CUE_MAX * 2, "סדר ASS"), layer: Number.isFinite(v.layer) ? v.layer : 0, style: style(v.style) };
}

function fontMagic(font) {
  if (!(font instanceof Uint8Array) || font.byteLength < 12) return false;
  const tag = String.fromCharCode(...font.subarray(0, 4));
  return ["OTTO", "ttcf", "true", "typ1", "wOFF", "wOF2"].includes(tag) || font[0] === 0 && font[1] === 1 && font[2] === 0 && font[3] === 0;
}

function decodeFonts(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 512) reject("רשימת גופנים");
  let total = 0;
  return value.map((v) => {
    if (typeof v !== "string" || !v.length || v.length % 4 !== 0 || (total += v.length) > Math.ceil(MAX_FONT_BYTES / 3) * 4 + 2048) reject("גודל גופנים");
    let binary;
    try { binary = atob(v); } catch { reject("קידוד גופן"); }
    const font = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    if (!fontMagic(font)) reject("פורמט גופן");
    return font;
  });
}

export function encodeBackupFonts(fonts) {
  const parts = [];
  let total = 0;
  for (const font of fonts) {
    if (!fontMagic(font) || (total += font.byteLength) > MAX_FONT_BYTES || parts.length >= 512) {
      return { data: [], omitted: true };
    }
    let binary = "";
    for (let i = 0; i < font.length; i += 16384) binary += String.fromCharCode(...font.subarray(i, i + 16384));
    parts.push(btoa(binary));
  }
  return { data: parts, omitted: false };
}

// Per-cue QA restore marks: optional, strictly typed, dropped silently if malformed.
function qaRestoreMarks(raw) {
  if (!isRecord(raw)) return null;
  const plain = v => typeof v === "string" && v.length <= 32768;
  const aiOk = (v) => v === null || (isRecord(v) && plain(v.before) && plain(v.applied));
  const prevOk = (v) => v === null || (Array.isArray(v) && v.length <= 6 && v.every((x) => typeof x === "string" && x.length <= 32768));
  const textOk = (a) => Array.isArray(a) && a.length === 3 && typeof a[0] === "string" && a[0].length <= 32768 && aiOk(a[1]) && prevOk(a[2]);
  const timeOk = (a) => Array.isArray(a) && a.length === 1 && Number.isFinite(a[0]) && a[0] >= 0 && a[0] <= MAX_TIME;
  const marks = {};
  for (const [group, ok] of [["text", textOk], ["time", timeOk]]) {
    const m = raw[group];
    if (isRecord(m) && ok(m.before) && ok(m.applied)) {
      const clean = a => group === 'time' ? [a[0]] : [a[0], a[1] && {before:a[1].before,applied:a[1].applied}, a[2]?.slice() ?? null];
      marks[group] = { before: clean(m.before), applied: clean(m.applied),
        kinds: Array.isArray(m.kinds) ? m.kinds.filter((k) => typeof k === "string").slice(0, 4).map((k) => k.slice(0, 40)) : [] };
    }
  }
  return Object.keys(marks).length ? marks : null;
}

// Translation bible (names/spellings/genders) rides inside aiContext so it
// persists locally, in project backups and in cloud sync with the project.
function cleanBible(raw) {
  const entries = [], seen = new Set();
  for (const row of Array.isArray(raw?.entries) ? raw.entries.slice(0, 120) : []) {
    if (!isRecord(row)) continue;
    const source = text(row.source, 80, "שם בתנ\"ך התרגום"), hebrew = text(row.hebrew, 80, "כתיב בתנ\"ך התרגום");
    if (!source || !/[א-ת]/.test(hebrew) || seen.has(source.toLowerCase())) continue;
    seen.add(source.toLowerCase());
    entries.push({ source, hebrew,
      gender: ["masculine", "feminine"].includes(row.gender) ? row.gender : "unknown",
      kind: ["place", "term"].includes(row.kind) ? row.kind : "person",
      origin: ["glossary", "derived"].includes(row.origin) ? row.origin : "saved" });
  }
  return { entries };
}
export function readProjectBackup(p) {
  // גרסה 2 היא פורמט הגיבוי של האפליקציה המקורית: אותם שדות מאומתים, ללא assDoc וללא גופנים.
  // האימות לא הולך ונחלש: כל שדה עובר את אותן בדיקות בדיוק, ורק השדות שלא היו קיימים אז מקבלים ברירת מחדל.
  if (!isRecord(p) || p.app !== "Meir SubStudio" || ![2, 3, 4].includes(p.version)) reject("סוג או גרסת קובץ");
  if (!Array.isArray(p.cues) || p.cues.length > CUE_MAX) reject("רשימת כתוביות");
  const ids = new Set();
  const cues = p.cues.map((c) => {
    if (!isRecord(c) || typeof c.id !== "string" || !idPattern.test(c.id) || ids.has(c.id)) reject("מזהה שורה חסר, כפול או לא תקין");
    ids.add(c.id);
    const start = number(c.start, 0, MAX_TIME, "זמן התחלה"), end = number(c.end, 0, MAX_TIME, "זמן סיום");
    if (end <= start) reject("סדר הזמנים");
    const out = { id: c.id, start, end, original: text(c.original, 32768, "טקסט מקור"), text: text(c.text, 32768, "טקסט כתובית"), style: style(c.style) };
    if (c.ass != null) out.ass = assEvent(c.ass);
    if (isRecord(c.position) && [c.position.x, c.position.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1) && Number.isInteger(c.position.align) && c.position.align >= 1 && c.position.align <= 9) {
      out.position = { x: c.position.x, y: c.position.y, align: c.position.align };
    }
    if (isRecord(c.background) && (c.background.mode === 'off' || c.background.mode === 'box' && hex(c.background.color))) {
      out.background = c.background.mode === 'box' ? { mode: 'box', color: hex(c.background.color) } : { mode: 'off' };
    }
    if (isRecord(c.aiTranslation) && typeof c.aiTranslation.before === "string" && c.aiTranslation.applied === out.text) {
      out.aiTranslation = { before: text(c.aiTranslation.before, 32768, "טקסט לפני תרגום AI"), applied: out.text,
        ...(typeof c.aiTranslation.translator === "string" && c.aiTranslation.translator ? { translator: text(c.aiTranslation.translator, 160, "מודל מתרגם") } : {}),
        ...(typeof c.aiTranslation.qaFixer === "string" && c.aiTranslation.qaFixer ? { qaFixer: text(c.aiTranslation.qaFixer, 160, "מודל מתקן QA") } : {}),
        ...(Number.isInteger(c.aiTranslation.translatorTier) ? { translatorTier: Math.max(1, Math.min(3, c.aiTranslation.translatorTier)) } : {}) };
    }
    if (Array.isArray(c.aiPrevious) && c.aiPrevious.length <= 6 && c.aiPrevious.every(x => typeof x === "string" && x.length <= 32768 && !x.includes("\0"))) out.aiPrevious = [...c.aiPrevious];
    if (isRecord(c.qaReview) && ["pending", "checked", "fixed", "uncertain"].includes(c.qaReview.status)) {
      out.qaReview = { status: c.qaReview.status,
        ...(typeof c.qaReview.translator === "string" && c.qaReview.translator ? { translator: text(c.qaReview.translator, 160, "מודל מתרגם") } : {}),
        ...(typeof c.qaReview.reviewer === "string" && c.qaReview.reviewer ? { reviewer: text(c.qaReview.reviewer, 160, "מודל בודק") } : {}),
        ...(Number.isInteger(c.qaReview.translatorTier) ? { translatorTier: Math.max(1, Math.min(3, c.qaReview.translatorTier)) } : {}),
        ...(Number.isInteger(c.qaReview.qaTier) ? { qaTier: Math.max(1, Math.min(3, c.qaReview.qaTier)) } : {}),
        ...(typeof c.qaReview.bibleVersion === "string" && c.qaReview.bibleVersion ? { bibleVersion: text(c.qaReview.bibleVersion, 120, "גרסת תנ\"ך תרגום") } : {}),
        ...(typeof c.qaReview.at === "string" && c.qaReview.at ? { at: text(c.qaReview.at, 64, "מועד בדיקת איכות") } : {}),
        fixes: Array.isArray(c.qaReview.fixes) ? c.qaReview.fixes.filter((x) => typeof x === "string").slice(0, 12) : [],
        uncertain: Array.isArray(c.qaReview.uncertain) ? c.qaReview.uncertain.filter((x) => typeof x === "string").slice(0, 12).map((x) => x.slice(0, 300)) : [] };
    }
    const marks = qaRestoreMarks(c.qaRestore);
    if (marks) out.qaRestore = marks;
    return out;
  });
  let assDoc = null;
  if (p.assDoc != null) {
    if (!isRecord(p.assDoc) || typeof p.assDoc.header !== "string" || !p.assDoc.header) reject("כותרת ASS");
    assDoc = { header: text(p.assDoc.header, 16 * 1024 * 1024, "כותרת ASS"), eventCols: assColumns(p.assDoc.eventCols),
      playResY: number(p.assDoc.playResY ?? 288, 1, 32768, "רזולוציית ASS") };
  }
  if (cues.some((c) => c.ass) && !assDoc) reject("חסרה כותרת ASS");
  const global = isRecord(p.globalStyle) ? p.globalStyle : {};
  const ai = isRecord(p.aiContext) ? p.aiContext : {};
  const extraIds = new Set(["new_he", "orig_en"]);
  if (p.extraSubTracks !== undefined && (!Array.isArray(p.extraSubTracks) || p.extraSubTracks.length > 100)) reject("רשימת רצועות נוספות");
  const extraSubTracks = (p.extraSubTracks || []).map((tr) => {
    if (!isRecord(tr) || typeof tr.id !== "string" || !idPattern.test(tr.id) || extraIds.has(tr.id)) reject("מזהה רצועה נוספת");
    extraIds.add(tr.id);
    const lang = text(tr.lang, 20, "שפת רצועה", "und");
    return { id: tr.id, lang: /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(lang) ? lang : "und", ext: SUB_TYPES.has(tr.ext) ? tr.ext : "srt",
      title: text(tr.title, 255, "כותרת רצועה"), name: text(tr.name, 255, "שם רצועה"), content: text(tr.content, 16 * 1024 * 1024, "תוכן רצועה") };
  });
  const globalStyle = { fontFamily: text(global.fontFamily, 128, "שם גופן", "Heebo"), fontSize: Number.isFinite(global.fontSize) ? Math.max(10, Math.min(120, global.fontSize)) : 28,
    color: hex(global.color, "#ffffff"), outlineColor: hex(global.outlineColor, "#000000"), bgBox: bool(global.bgBox, true),
    bold: bool(global.bold), italic: bool(global.italic), underline: bool(global.underline) };
  const numField = (v, lo, hi) => Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : undefined;
  for (const [key, lo, hi] of [["outline", 0, 10], ["shadow", 0, 10], ["marginL", 0, 500], ["marginR", 0, 500], ["marginV", 0, 500]]) {
    const v = numField(global[key], lo, hi);
    if (v !== undefined) globalStyle[key] = v;
  }
  if (["Heebo", "Narkisim", "David", "FrankRuehl", "Rubik", "Assistant", "Arial"].includes(global.previewFontFamily)) globalStyle.previewFontFamily = global.previewFontFamily;
  if (Number.isInteger(global.align) && global.align >= 1 && global.align <= 9) globalStyle.align = global.align;
  return {
    version: p.version,
    projectId: typeof p.projectId === "string" && /^[a-z0-9_-]{1,96}$/i.test(p.projectId) ? p.projectId : undefined,
    cues, assDoc, assFonts: p.version === 4 ? decodeFonts(p.assFontsBase64) : [], extraSubTracks,
    subFileName: text(p.subFileName, 512, "שם כתוביות"), expBaseName: text(p.expBaseName, 255, "שם ייצוא", "subtitles_he"),
    globalStyle,
    aiContext: { bible: cleanBible(ai.bible), title: text(ai.title, 2000, "שם סרט"), glossary: text(ai.glossary, 100000, "מילון תרגום"), customInstructions: text(ai.customInstructions, 20000, "הוראות תרגום"), customInstructionsPresent: typeof ai.customInstructions === "string", genre: GENRES.has(ai.genre) ? ai.genre : "natural",
      criticPass: bool(ai.criticPass, true), nikud: bool(ai.nikud), onlyUntranslated: bool(ai.onlyUntranslated, true), autoRtl: bool(ai.autoRtl, true),
      romajiSkip: ["top", "all", "off"].includes(ai.romajiSkip) ? ai.romajiSkip : "top",
      batchSize: ["20", "35", "50"].includes(String(ai.batchSize)) ? String(ai.batchSize) : "35" }
  };
}
