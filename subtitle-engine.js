import { glossaryNameMap } from "./glossary.js";
import { applyAssTypography, assTemplateMode, isSpokenAssStyle, legacyVisualAssText } from "./ass-template.js";

// =========================================================================
// 📝 מנוע כתוביות מלא: SRT / ASS / SSA / VTT / SBV + RTL + QA + EBML MKV Reader
// =========================================================================

export function uid(prefix = "cue") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

// המרת זמן לשניות ולהיפך
export function parseTimeToSec(raw = "") {
  const s = String(raw || "").trim().replace(",", ".");
  const parts = s.split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return Number(parts[0]) || 0;
}

export function formatSrtTime(sec) {
  const totalMs = Math.max(0, Math.round((Number(sec) || 0) * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

export function formatVttTime(sec) {
  return formatSrtTime(sec).replace(",", ".");
}

export function formatAssTime(sec) {
  const totalCs = Math.max(0, Math.round((Number(sec) || 0) * 100));
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

export function formatShortClock(sec) {
  const safe = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// המרת צבעי HTML (#RRGGBB) <-> ASS (&H00BBGGRR&)
export function hexToAssColor(hex = "#ffffff", alphaHex = "00") {
  const clean = String(hex || "#ffffff").replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return `&H${alphaHex}FFFFFF`;
  const r = clean.slice(0, 2).toUpperCase();
  const g = clean.slice(2, 4).toUpperCase();
  const b = clean.slice(4, 6).toUpperCase();
  return `&H${alphaHex}${b}${g}${r}`;
}

export function assColorToHex(assColor = "") {
  const m = String(assColor || "").match(/&H([0-9A-Fa-f]{1,8})&?/i);
  if (!m) return "";
  const hex = m[1].padStart(6, "0").slice(-6);
  const b = hex.slice(0, 2);
  const g = hex.slice(2, 4);
  const r = hex.slice(4, 6);
  return `#${r}${g}${b}`.toLowerCase();
}

// זיהוי קידוד אוטומטי (UTF-8, UTF-16, Windows-1255 עברית ישנה)
export async function readSubtitleFileSmart(file) {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    return new TextDecoder("utf-16le").decode(buf);
  }
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
    return new TextDecoder("utf-16be").decode(buf);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder("windows-1255").decode(buf);
  }
}

export function createEmptyCue(start = 0, end = 3, text = "", original = "") {
  return {
    id: uid("cue"),
    start: Math.max(0, Number(start) || 0),
    end: Math.max((Number(start) || 0) + 0.5, Number(end) || (Number(start) || 0) + 3),
    original: String(original || ""),
    text: String(text || ""),
    style: {
      bold: false,
      italic: false,
      underline: false,
      color: "",
      rotate: 0,
      align: 2
    }
  };
}

function isHebrewText(str = "") {
  return /[\u0590-\u05FF]/.test(str);
}

// פענוח SRT / VTT / SBV / ASS / SSA
export function parseSubtitleText(rawText, filename = "") {
  const text = String(rawText || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const ext = (filename.split(".").pop() || "").toLowerCase();

  if (ext === "ass" || ext === "ssa" || /\[Events\]/i.test(text)) {
    return parseAss(text);
  }
  if (ext === "sbv" || /^\d+:\d{2}:\d{2}\.\d{3},\d+:\d{2}:\d{2}\.\d{3}/m.test(text)) {
    return parseSbv(text);
  }
  return parseSrtOrVtt(text);
}

function parseSrtOrVtt(text) {
  const clean = text.replace(/^WEBVTT[^\n]*\n+/i, "");
  const blocks = clean.split(/\n[ \t]*\n+/);
  const cues = [];

  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trimEnd()).filter((l) => l !== "");
    if (!lines.length || /^NOTE\b|^STYLE\b/i.test(lines[0])) continue;
    const timeIdx = lines.findIndex((l) => /-->/.test(l));
    if (timeIdx === -1) continue;

    const tm = lines[timeIdx].match(/([\d:.,]+)\s*-->\s*([\d:.,]+)/);
    if (!tm) continue;
    const start = parseTimeToSec(tm[1]);
    const end = Math.max(start + 0.2, parseTimeToSec(tm[2]));
    const rawBody = lines.slice(timeIdx + 1).join("\n");

    const style = { bold: false, italic: false, underline: false, color: "", rotate: 0, align: 2 };
    if (/<i>|\{\\i1\}/i.test(rawBody)) style.italic = true;
    if (/<b>|\{\\b1\}/i.test(rawBody)) style.bold = true;
    if (/<u>|\{\\u1\}/i.test(rawBody)) style.underline = true;
    const colM = rawBody.match(/color=["']?(#[0-9a-fA-F]{6})["']?/i);
    const assColM = rawBody.match(/\\(?:1?c)(&H[0-9A-Fa-f]{6,8}&?)/);
    if (colM) style.color = colM[1].toLowerCase();
    else if (assColM) style.color = assColorToHex(assColM[1]);
    const anM = rawBody.match(/\{\\an([1-9])\}/i);
    if (anM) style.align = Number(anM[1]);
    const rotM = rawBody.match(/\{\\frz(-?\d+(?:\.\d+)?)\}/i);
    if (rotM) style.rotate = Math.round(Number(rotM[1]));

    const stripped = rawBody
      .replace(/\{\\[^}]+\}/g, "")
      .replace(/<\/?(?:i|b|u|font|c)[^>]*>/gi, "")
      .replace(RTL_FORMATTING, "")
      .trim();

    if (!stripped) continue;
    const isHe = isHebrewText(stripped);
    cues.push({
      id: uid("cue"),
      start,
      end,
      original: isHe ? "" : stripped,
      text: stripped,
      style
    });
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

function parseSbv(text) {
  const blocks = text.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n").filter(Boolean);
    if (lines.length < 2) continue;
    const tm = lines[0].match(/([\d:.]+),([\d:.]+)/);
    if (!tm) continue;
    const start = parseTimeToSec(tm[1]);
    const end = Math.max(start + 0.2, parseTimeToSec(tm[2]));
    const body = lines.slice(1).join("\n").replace(RTL_FORMATTING, "").trim();
    if (!body) continue;
    cues.push(createEmptyCue(start, end, body, isHebrewText(body) ? "" : body));
  }
  return cues.sort((a, b) => a.start - b.start);
}

function splitAssFields(body, size) {
  const fields = [];
  let start = 0;
  for (let i = 1; i < size; i++) {
    const comma = body.indexOf(",", start);
    if (comma < 0) return null;
    fields.push(body.slice(start, comma).trim());
    start = comma + 1;
  }
  fields.push(body.slice(start));
  return fields;
}

export function isAssSource(text, filename = "") {
  return /\.(ass|ssa)$/i.test(filename) || /^\s*\[Events\]/im.test(text);
}

const ASS_EVENT_COLUMNS = ["Layer", "Start", "End", "Style", "Name", "MarginL", "MarginR", "MarginV", "Effect", "Text"];
const ASS_STYLE_COLUMNS = ["Name", "Fontname", "Fontsize", "PrimaryColour", "SecondaryColour", "OutlineColour", "BackColour", "Bold", "Italic", "Underline", "StrikeOut", "ScaleX", "ScaleY", "Spacing", "Angle", "BorderStyle", "Outline", "Shadow", "Alignment", "MarginL", "MarginR", "MarginV", "Encoding"];
const SSA_STYLE_COLUMNS = ["Name", "Fontname", "Fontsize", "PrimaryColour", "SecondaryColour", "TertiaryColour", "BackColour", "Bold", "Italic", "BorderStyle", "Outline", "Shadow", "Alignment", "MarginL", "MarginR", "MarginV", "AlphaLevel", "Encoding"];
const SSA_ALIGN = { 1: 1, 2: 2, 3: 3, 5: 7, 6: 8, 7: 9, 9: 4, 10: 5, 11: 6 };

function mergeAssContinuations(text) {
  const lines = [], source = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  let inEvents = false, prior = -1, count = ASS_EVENT_COLUMNS.length;
  for (const raw of source) {
    const line = raw.trim();
    if (/^\[.+\]$/.test(line)) { inEvents = /^\[events\]$/i.test(line); prior = -1; }
    if (inEvents && /^Format:/i.test(line)) { count = line.split(",").length; prior = -1; }
    if (inEvents && /^Dialogue:/i.test(line)) {
      prior = splitAssFields(line.slice(9).trimStart(), count) ? lines.length : -1;
    } else if (inEvents && prior >= 0 && line && !/^\[|^;|^(?:format|comment|picture|sound|movie|command):/i.test(line)) {
      lines[prior] += ` \\N ${line}`;
      continue;
    } else if (!line || /^;|^(?:comment|picture|sound|movie|command):/i.test(line)) prior = -1;
    lines.push(raw);
  }
  return lines;
}

export function parseAssDocument(text) {
  const cues = [], styles = new Map(), header = [];
  let section = "", eventCols = ASS_EVENT_COLUMNS, styleCols = ASS_STYLE_COLUMNS;
  const cols = (line) => line.replace(/^Format:\s*/i, "").split(",").map((item) => item.trim());
  for (const raw of mergeAssContinuations(text)) {
    const line = raw.trim();
    if (/^\[.+\]$/.test(line)) {
      section = line.toLowerCase();
      if (section === "[v4 styles]") styleCols = SSA_STYLE_COLUMNS;
      else if (section === "[v4+ styles]") styleCols = ASS_STYLE_COLUMNS;
    }
    if (section !== "[events]") {
      header.push(raw);
      if (section === "[v4+ styles]" || section === "[v4 styles]") {
        if (/^Format:/i.test(line)) styleCols = cols(line);
        if (/^Style:/i.test(line)) {
          const parts = splitAssFields(line.replace(/^Style:\s*/i, ""), styleCols.length);
          if (parts) {
            const row = Object.fromEntries(styleCols.map((c, i) => [c.toLowerCase(), parts[i]]));
            const align = Number(row.alignment);
            const intColor = Number(row.primarycolour);
            const assColor = /^-?\d+$/.test(row.primarycolour || "") && Number.isFinite(intColor)
              ? `&H${(intColor >>> 0).toString(16).padStart(8, "0")}` : row.primarycolour;
            styles.set(row.name?.toLowerCase(), {
              bold: Boolean(Number(row.bold)), italic: Boolean(Number(row.italic)), underline: Boolean(Number(row.underline)),
              color: assColorToHex(assColor), align: (section === "[v4 styles]" ? SSA_ALIGN[align] : align) || 2,
              rotate: Number(row.angle) || 0, fontFamily: row.fontname, fontSize: Number(row.fontsize),
              outlineColor: assColorToHex(row.outlinecolour || row.tertiarycolour), outline: Number(row.outline),
              marginL: Number(row.marginl), marginR: Number(row.marginr), marginV: Number(row.marginv)
            });
          }
        }
      }
      continue;
    }
    if (/^Format:/i.test(line)) { eventCols = cols(line); continue; }
    if (!/^Dialogue:/i.test(line) || eventCols.at(-1)?.toLowerCase() !== "text") continue;
    const fields = splitAssFields(raw.trimStart().replace(/^Dialogue:\s*/i, ""), eventCols.length);
    if (!fields) continue;
    const row = Object.fromEntries(eventCols.map((c, i) => [c.toLowerCase(), fields[i]]));
    if (!/^\d+:\d\d:\d\d[.\,]\d{1,3}$/.test(row.start || "") || !/^\d+:\d\d:\d\d[.\,]\d{1,3}$/.test(row.end || "")) continue;
    const start = parseTimeToSec(row.start), end = parseTimeToSec(row.end);
    if (end <= start) continue;
    const base = styles.get(row.style?.toLowerCase()) || styles.get("default") || {};
    const style = { bold: false, italic: false, underline: false, color: "", rotate: 0, align: 2, ...base };
    const rawBody = row.text || "";
    const tagBlocks = [...rawBody.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]).join("");
    const align = tagBlocks.match(/\\an([1-9])(?!\d)/);
    const ssaAlign = tagBlocks.match(/\\a(\d+)(?!\d)/);
    const color = tagBlocks.match(/\\(?:1?c)\s*(&H[0-9a-f]{1,8}&?)/i);
    const rotation = tagBlocks.match(/\\frz?(-?\d+(?:\.\d+)?)/i);
    if (align) style.align = Number(align[1]);
    else if (ssaAlign && SSA_ALIGN[Number(ssaAlign[1])]) style.align = SSA_ALIGN[Number(ssaAlign[1])];
    if (color) style.color = assColorToHex(color[1]) || style.color;
    if (rotation) style.rotate = Number(rotation[1]);
    for (const [tag, key] of [["b", "bold"], ["i", "italic"], ["u", "underline"]]) {
      const m = tagBlocks.match(new RegExp(`\\\\${tag}(-?\\d+)(?![a-z])`, "i"));
      if (m) style[key] = Number(m[1]) !== 0;
    }
    for (const m of ["L", "R", "V"]) {
      const x = Number(row[`margin${m.toLowerCase()}`]);
      if (x > 0) style[`margin${m}`] = x;
    }
    let drawing = false;
    const stripped = rawBody.split(/(\{[^}]*\})/).map((part) => {
      if (part.startsWith("{") && part.endsWith("}")) {
        const mode = [...part.matchAll(/\\p(\d+)/gi)].at(-1);
        if (mode) drawing = Number(mode[1]) > 0;
        return "";
      }
      return drawing ? "" : part;
    }).join("").replace(/[ \t]*\\[Nn][ \t]*/g, "\n").replace(/\\h/g, " ").replace(RTL_FORMATTING, "").trim();
    cues.push({
      id: uid("cue"), start, end, original: isHebrewText(stripped) ? "" : stripped, text: stripped, style,
      ass: { raw: rawBody, plain: stripped, style: { ...style }, columns: [...eventCols], fields, prefix: raw.slice(0, raw.length - rawBody.length), order: cues.length,
        layer: Number(row.layer ?? String(row.marked || "").replace(/Marked=/i, "")) || 0 }
    });
  }
  return { header: header.join("\n").trimEnd(), eventCols,
    playResY: Number(String(text || "").match(/^PlayResY:\s*(\d+)/im)?.[1]) || 288,
    cues: cues.sort((a, b) => a.start - b.start || a.ass.order - b.ass.order) };
}

// Compare source dialogue only. Never replace the text, timing or style of an existing project row.
export function findMissingAssDialogue(doc, current) {
  if (!doc?.cues?.length || !current.length) return { missing: [], matched: 0, total: 0 };
  const protectedLyrics = findPreservedRomaji(doc.cues, { scriptHeight: doc.playResY });
  const sourceKey = (text) => String(text || "").normalize("NFKC").replace(RTL_FORMATTING, "").replace(/\s+/g, " ").trim();
  const indexByText = new Map();
  for (const cue of current) {
    for (const key of new Set([cue.ass?.plain, cue.original, cue.text].map(sourceKey).filter(Boolean))) {
      if (!indexByText.has(key)) indexByText.set(key, []);
      indexByText.get(key).push(cue);
    }
  }
  const dialogue = doc.cues.filter((cue) => !protectedLyrics.has(cue) && looksUntranslatedEnglish(cue.original));
  // Require lots of exact source-and-time matches, even if some rows were retimed or edited.
  const isNear = (a, b, tolerance) => Math.abs(a.start - b.start) <= tolerance && Math.abs(a.end - b.end) <= tolerance;
  const actor = (cue) => cue.ass?.fields[cue.ass.columns.findIndex((col) => /^(?:actor|name)$/i.test(col))] || "";
  const sameLane = (a, b) => !b.ass || a.ass.layer === b.ass.layer && actor(a) === actor(b) &&
    subtitlePositionGroup(a) === subtitlePositionGroup({ style: b.ass.style || b.style });
  const matched = dialogue.filter((cue) => indexByText.get(sourceKey(cue.original))?.some((other) => isNear(cue, other, .06))).length;
  const missing = dialogue.filter((cue) => !(indexByText.get(sourceKey(cue.original)) || []).some((other) =>
    (isNear(cue, other, .25) && sameLane(cue, other)) || (cue.ass?.order === other.ass?.order && cue.ass?.raw === other.ass?.raw)));
  return { missing, matched, total: dialogue.length };
}

function parseAss(text) { return parseAssDocument(text).cues; }

function assPlainText(text, spaced = false) {
  return String(text ?? "").replace(/[{}]/g, (char) => char === "{" ? "｛" : "｝")
    .replace(/\\([Nnh])/g, "＼$1").replace(/\r\n?|\n/g, spaced ? " \\N " : "\\N");
}

// Resolve only strong upper-lyric collisions with bounded, predictable geometry.
// Source rows are untouched. Translated English of the song and signs are not moved.
const isSyllableFragment = text => String(text).trim().split(/\s+/).length <= 1 && String(text).trim().length <= 5;
function layoutUpperRomaji(doc, romaji, typography) {
  const result = new Map();
  const height = Number(doc.playResY) || 288;
  const width = Number(doc.header.match(/^PlayResX:\s*(\d+)/im)?.[1]) || height * 16 / 9;
  const seen = new Set(), zones = new Map();
  const n = "-?\\d+(?:\\.\\d+)?";
  const position = new RegExp(`\\\\pos\\(\\s*(${n})\\s*,\\s*(${n})\\s*\\)`, "i");
  for (const cue of [...romaji].sort((a,b) => a.start - b.start || a.ass?.order - b.ass?.order)) {
    if (!cue.ass || (cue.text ?? cue.original) !== cue.ass.plain) continue;
    const raw = cue.ass.raw;
    const evidence = assRomajiEvidence(cue, height);
    if (!evidence.top || evidence.fx || evidence.karaoke || isSyllableFragment(cue.ass.plain) || /\\(?:move\s*\(|t\s*\(|org\s*\(|i?clip\s*\(|fr[xyz]?\s*[-\d]|p[1-9])/i.test(raw)) continue;
    const sig = JSON.stringify([cue.start, cue.end, cue.ass.fields.map((value, i) => /^(?:start|end)$/i.test(cue.ass.columns[i]) ? "" : value), cue.style]);
    if (seen.has(sig)) { result.set(cue, { duplicate: true }); continue; }
    seen.add(sig);
    // Standard top-aligned rows without explicit coordinates already get libass collision placement.
    const p = raw.match(position);
    const align = Number(cue.style?.align) || 2;
    if (!p || align < 7 || Math.abs(Number(p[1]) - width / 2) > width * 0.18 || Number(p[2]) > height * 0.43) continue;
    const inlineSize = Math.max(0, ...[...raw.matchAll(/\\fs(\d+(?:\.\d+)?)(?![a-z])/gi)].map((m) => Number(m[1])));
    const estimate = (Math.max(inlineSize, typography === "may" ? 75 : Number(cue.style?.fontSize) || 52) * 1.20 + 6) *
      (1 + (cue.ass.plain.match(/\n/g)?.length || 0));
    const y = Number(p[2]);
    const zone = zones.get(align) || [];
    let placed = y;
    for (const prev of zone.filter((entry) => entry.end > cue.start).sort((a,b) => a.y - b.y)) {
      if (placed < prev.y + prev.height && placed + estimate > prev.y) placed = prev.y + prev.height;
    }
    if (placed + estimate > height * 0.58) placed = y; // Do not push into dialogue/safe area; leave complex collisions for manual review.
    if (placed !== y) result.set(cue, { body: raw.replace(p[0], `\\pos(${p[1]},${Math.round(placed)})`) });
    zones.set(align, [...zone.filter((entry) => entry.end > cue.start), { end: cue.end, y: placed, height: estimate }]);
  }
  return result;
}

// A font override belongs only to the renderer. Respect ASS reset tags and
// inline changes without touching position, sizing, colour, or animation.
function applyPreviewFont(body, font) {
  if (!/^[a-z ]{1,32}$/i.test(font || "")) return body;
  const tag = `\\fn${font}`;
  const restyled = body.replace(/\{([^}]*)\}/g, (_, tags) => `{${tags
    .replace(/\\fn[^\\{}(),]*/gi, () => tag)
    .replace(/\\r[^\\{}(),]*/gi, (reset) => `${reset}${tag}`)}}`);
  return `{${tag}}${restyled}`;
}

export const REQUESTED_SUBTITLE_FONT = 'Narkisim';
export const DEFAULT_SUBTITLE_SIZE = 37;
export function defaultLyricAssSize(height) {
  return customSubtitleStyle({fontSize:DEFAULT_SUBTITLE_SIZE},height).size;
}
// In the derived render/export only: all style variants and inline font resets
// use the same family. Lower song dialogue takes the built-in, not saved, size.
function useRequestedTypography(body, size, family = REQUESTED_SUBTITLE_FONT) {
  const font = `\\fn${family}`, sizing = size == null ? '' : `\\fs${size}`;
  const patched = body.replace(/\{([^}]*)\}/g, (_, block) => {
    let next = block.replace(/\\fn[^\\{}(),]*/gi, () => font);
    if (sizing) next = next.replace(/\\fs(?:\s*[+-]?(?:\d*\.)?\d+)?(?=[\\{}),\s]|$)/gi,() => sizing);
    return `{${next.replace(/\\r[^\\{}(),]*/gi,reset => reset + font + sizing)}}`;
  });
  // The style already carries the requested font; an inline override is
  // only needed when the source line itself overrides or resets the font.
  const needsFont = /\\(?:fn|r)/.test(body);
  return needsFont || sizing ? `{${needsFont ? font : ""}${sizing}}${patched}` : patched;
}

// The controls use a common 1080-line reference, even in existing ASS/SSA files
// with a different script resolution. No subtitle text or imported cue is mutated.
export function customSubtitleStyle(raw = {}, height = 1080, width = height * 16 / 9) {
  const limit = (value, lo, hi, fallback) => value == null || value === "" || !Number.isFinite(Number(value)) ? fallback : Math.max(lo, Math.min(hi, Number(value)));
  const col = (v, fallback) => /^#[\da-f]{6}$/i.test(v || "") ? v : fallback;
  const font = ["Heebo", "Narkisim", "David", "FrankRuehl", "Rubik", "Assistant", "Arial"].includes(raw.previewFontFamily) ? raw.previewFontFamily : "Heebo";
  const scale = (v, n = height) => Number((v * n / 1080).toFixed(2));
  const boxed = raw.bgBox === true;
  return {
    font, size: scale(limit(raw.fontSize, 16, 54, 28) * 2.15), color: col(raw.color, "#ffffff"), outlineColor: col(raw.outlineColor, "#000000"),
    boxed, outline: scale(limit(raw.outline, 0, 10, boxed ? 8 : 2.8)), shadow: scale(limit(raw.shadow, 0, 10, boxed ? 0 : 1.5)),
    bold: raw.bold === true, italic: raw.italic === true, underline: raw.underline === true,
    align: Math.round(limit(raw.align, 1, 9, 2)), marginL: Math.round(scale(limit(raw.marginL, 0, 500, 60), width * 9 / 16)),
    marginR: Math.round(scale(limit(raw.marginR, 0, 500, 60), width * 9 / 16)), marginV: Math.round(scale(limit(raw.marginV, 0, 500, 55)))
  };
}

export function usesCustomSubtitleStyle(cue, scriptHeight, preserved) {
  if (!cue?.ass) return true;
  const evidence = assRomajiEvidence(cue, scriptHeight);
  // Keep the authored ASS palette and layout for songs, karaoke, and upper lanes.
  if (evidence.fx || evidence.top || preserved || evidence.song || evidence.karaoke) return false;
  const raw = cue.ass.raw || "";
  return !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(cue.text ?? cue.original ?? "") &&
    !/\{[^}]*\\(?:p[1-9]|pos\s*\(|move\s*\(|org\s*\(|i?clip\s*\(|t\s*\(|fad(?:e)?\s*\(|(?:alpha|[1-4]a)\s*&H)/i.test(raw);
}

// The manual controls support static dialogue and positioned static captions.
// Motion, karaoke, animated/clip effects and vector drawings stay untouched.
export function canEditCueAppearance(cue) {
  const raw = cue?.ass?.raw || '';
  if (!String(cue?.text ?? cue?.original ?? '').trim()) return false;
  if (!cue.ass) return true;
  const effect = cue.ass.fields[cue.ass.columns.findIndex((key) => key.toLowerCase() === 'effect')];
  const tags = [...raw.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]).join('\\');
  return !String(effect ?? '').trim() && !isPreservedRomaji(cue, { scriptHeight: cue?.ass?.playResY }) &&
    !/\\(?:k[oft]?\s*\d|p[1-9]|move\s*\(|org\s*\(|i?clip\s*\(|t\s*\(|fad(?:e)?\s*\(|r[^\\]*|(?:alpha|[1-4]a)\s*&H)/i.test(tags);
}
export function manualCuePosition(cue) {
  const p = cue?.position;
  return p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1
    && Number.isInteger(p.align) && p.align >= 1 && p.align <= 9 ? p : null;
}
export function originalCuePosition(cue, {width, height}) {
  const raw = cue?.ass?.raw || '';
  const first = raw.match(/^\s*(?:\{[^}]*\})+/)?.[0];
  const pos = first?.match(/\\pos\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/i);
  if (!pos) return null;
  return { x: Number(pos[1]) / width, y: Number(pos[2]) / height, align: cue.style?.align || 2 };
}
export function assPositionResolution(doc) {
  const height = Number(doc?.playResY) || 1080;
  const width = Number(doc?.header.match(/^PlayResX:\s*(\d+)/im)?.[1]) || (doc ? height * 4 / 3 : 1920);
  return { width, height };
}
function withCuePosition(body, cue, doc, legacy = false) {
  const p = manualCuePosition(cue);
  if (!p || !canEditCueAppearance(cue)) return body;
  const { width, height } = assPositionResolution(doc);
  const align = legacy ? `\\a${Object.keys(SSA_ALIGN).find((a) => SSA_ALIGN[a] === p.align) || 2}` : `\\an${p.align}`;
  const clean = body.replace(/\{([^}]*)\}/g, (_, block) => {
    const tags = block.replace(/\\pos\s*\([^)]*\)|\\(?:an[1-9]|a\d{1,2})(?=[\\\s]|$)/gi, "");
    return tags.trim() ? `{${tags}}` : "";
  });
  return `{${align}\\pos(${Math.round(p.x * width * 100) / 100},${Math.round(p.y * height * 100) / 100})}${clean}`;
}

export function manualCueBackground(cue) {
  const bg = cue?.background;
  return bg && (bg.mode === 'off' || bg.mode === 'box' && /^#[\da-f]{6}$/i.test(bg.color || '')) ? bg : null;
}

// Duplicate the effective ASS style, rather than recreating font settings or
// mutating the source style shared by other captions.
function cueBackgroundStyles(header, legacy) {
  const defaults = legacy ? SSA_STYLE_COLUMNS : ASS_STYLE_COLUMNS;
  const section = /^\[V4\+? Styles\][\s\S]*?(?=^\[|(?![\s\S]))/im;
  const block = header.match(section)?.[0] || '';
  const formats = [], styles = new Map(), variants = new Map(), extra = [];
  let cols = defaults;
  for (const line of block.split(/\r?\n/)) {
    if (/^Format:/i.test(line)) { cols = line.slice(7).trim().split(',').map((k) => k.trim()); formats.push(cols); }
    if (!/^Style:/i.test(line)) continue;
    const values = line.slice(6).trim().split(',');
    const style = Object.fromEntries(cols.map((k,i) => [k.toLowerCase(), values[i]?.trim()]));
    if (style.name) styles.set(style.name.toLowerCase(), style);
  }
  return {
    variant(base, cue, body) {
      const bg = manualCueBackground(cue);
      if (!bg || !canEditCueAppearance(cue) || !block) return { style: base, body };
      const style = styles.get(String(base || '').toLowerCase()) || styles.get('default') || styles.values().next().value;
      if (!style) return { style: base, body };
      const key = `${style.name}:${bg.mode}:${bg.color || ''}`;
      if (!variants.has(key)) {
        let name = `SubStudio_Box_${variants.size + 1}`;
        while (styles.has(name.toLowerCase())) name += '_';
        const raw = bg.mode === 'box' ? hexToAssColor(bg.color, '66') : style.outlinecolour || style.tertiarycolour || '&H00000000';
        const color = legacy && raw.startsWith('&H') ? String(parseInt(raw.slice(-6),16)) : raw;
        const fixed = { ...style, name, borderstyle: bg.mode === 'box' ? 3 : 1, outline: bg.mode === 'box' ? Math.max(Number(style.outline) || 0, 1.5) : style.outline,
          outlinecolour: color, tertiarycolour: color };
        const format = formats.at(-1) || defaults;
        extra.push(`Style: ${format.map((k) => fixed[k.toLowerCase()] ?? 0).join(',')}`);
        variants.set(key, name);
      }
      // The cue-level box color takes priority over inline outline color.
      const clean = bg.mode === 'box' ? body.replace(/\{([^}]*)\}/g, (_, b) => {
        const tags = b.replace(/\\3c(?:\s*&H[\da-f]+&?)?(?=[\\\s]|$)/gi, '');
        return tags.trim() ? `{${tags}}` : '';
      }) : body;
      return { style: variants.get(key), body: clean };
    },
    apply: (value) => extra.length ? value.replace(section, (current) => `${current.trimEnd()}\n${extra.join('\n')}\n\n`) : value
  };
}

function insertCustomAssStyle(header, name, custom, legacy, palette) {
  const defaults = legacy ? SSA_STYLE_COLUMNS : ASS_STYLE_COLUMNS;
  const color = (v, alpha) => hexToAssColor(v, alpha);
  const legacyColor = (v) => String(parseInt(v.slice(2), 16) & 0xffffff);
  const caption = color(custom.color, "00"), outline = color(custom.outlineColor, custom.boxed ? "66" : "00");
  const values = {
    name, fontname: custom.font, fontsize: custom.size, primarycolour: legacy ? legacyColor(caption) : caption,
    secondarycolour: legacy ? legacyColor(caption) : caption, outlinecolour: outline, tertiarycolour: legacyColor(outline),
    backcolour: legacy ? legacyColor(outline) : "&H80000000", bold: custom.bold ? -1 : 0, italic: custom.italic ? -1 : 0,
    underline: custom.underline ? -1 : 0, scalex: 100, scaley: 100, borderstyle: custom.boxed ? 3 : 1, outline: custom.outline, shadow: custom.shadow,
    alignment: legacy ? Object.keys(SSA_ALIGN).find((a) => SSA_ALIGN[a] === custom.align) : custom.align,
    marginl: custom.marginL, marginr: custom.marginR, marginv: custom.marginV, encoding: 1, ...palette
  };
  const section = /^\[V4\+? Styles\][\s\S]*?(?=^\[|(?![\s\S]))/im;
  const line = (cols) => `Style: ${cols.map((c) => values[c.trim().toLowerCase()] ?? 0).join(",")}`;
  if (!section.test(header)) return `${header.trimEnd()}\n\n[V4+ Styles]\nFormat: ${defaults.join(", ")}\n${line(defaults)}\n`;
  return header.replace(section, (block) => {
    const format = [...block.matchAll(/^Format:\s*(.+)$/gim)].at(-1)?.[1];
    return `${block.trimEnd()}\n${line(format ? format.split(",") : defaults)}\n\n`;
  });
}

function removeSourceAppearance(body, preservePalette = false) {
  return body.replace(/\{([^}]*)\}/g, (_, block) => {
    const tags = (preservePalette ? block.replace(/\\fn[^\\{}(),]*/gi, "") : block.replace(/\\(?:fn|r)[^\\{}]*/gi, ""))
      .replace(/\\(?:an[1-9]|a(?:10|11|[1-9]))(?=[\\\s]|$)/gi, "")
      .replace(/\\(?:fs|fscx|fscy|fsp|[xy]?bord|[xy]?shad|b|i|u)\s*[+-]?(?:\d*\.)?\d*/gi,
        (tag, offset, src) => /[A-Za-z]/.test(src[offset + tag.length] || "") ? tag : "")
      .replace(/\\(?:[1-4]?c|[1-4]a|alpha)(?:\s*&H[\da-f]+&?)?(?=[\\\s]|$)/gi, tag => preservePalette ? tag : "");
    return tags.includes("\\") ? `{${tags}}` : "";
  });
}

function sourceStylePalettes(header, legacy) {
  let cols = legacy ? SSA_STYLE_COLUMNS : ASS_STYLE_COLUMNS;
  const palettes = new Map();
  const block = header.match(/^\[V4\+? Styles\][\s\S]*?(?=^\[|(?![\s\S]))/im)?.[0] || '';
  for (const line of block.split(/\r?\n/)) {
    if (/^Format:/i.test(line)) cols = line.slice(7).split(',').map(k=>k.trim().toLowerCase());
    if (!/^Style:/i.test(line)) continue;
    const values = line.slice(6).split(',').map(v=>v.trim());
    const fields = Object.fromEntries(cols.map((k,i)=>[k.toLowerCase(),values[i]]));
    if (fields.name) palettes.set(fields.name.toLowerCase(),Object.fromEntries(
      Object.entries(fields).filter(([k,v])=>/colou?r|alphalevel/i.test(k) && v !== undefined)));
  }
  return palettes;
}

const requestedFontOf = (globalStyle = {}) =>
  ["Heebo", "Narkisim", "David", "FrankRuehl", "Rubik", "Assistant", "Arial"].includes(globalStyle.previewFontFamily)
    ? globalStyle.previewFontFamily : REQUESTED_SUBTITLE_FONT;

export function exportAssDocument(doc, cues, globalStyle = {}, { fixRtlMarks = false, typography = "source", legacyRtl = false, cleanRomaji = false, previewIds, previewFont, requestedTypography = false } = {}) {
  if (!doc?.header || !Array.isArray(doc.eventCols)) return exportToAss(cues, globalStyle, { fixRtlMarks, typography, legacyRtl, previewIds, previewFont, requestedTypography });
  const mode = assTemplateMode(typography);
  if (legacyRtl) fixRtlMarks = false;
  // Name/Actor is inert libass metadata. Use a private index for playback only; preserve source names on export.
  const columns = previewIds && !doc.eventCols.some((key) => /^(?:actor|name)$/i.test(key))
    ? [...doc.eventCols.slice(0, -1), "Name", doc.eventCols.at(-1)] : doc.eventCols;
  const generated = exportToAss([], globalStyle, { fixRtlMarks: false });
  const generatedStyle = (generated.match(/^Style: Default,(.*)$/m)?.[1] || "").trimEnd()
    .replace(/^[^,]+,[^,]+,/, `${String(globalStyle.fontFamily || "Liberation Sans").replace(/[,\r\n]/g, " ")},${Math.round((Number(globalStyle.fontSize) || 28) * (Number(doc.playResY) || 288) / 500)},`);
  let header = doc.header;
  // Some extracts omit the style section. Add a valid base style before applying a template.
  if (mode !== "source" && !/^\[V4\+? Styles\]/im.test(header)) {
    const styles = generated.match(/^\[V4\+ Styles\][\s\S]*?(?=^\[Events\])/m)?.[0];
    if (styles) header = `${header.trimEnd()}\n\n${styles.trimEnd()}`;
  }
  const legacy = /^\[V4 Styles\]/im.test(header);
  const appStyle = !legacy && /^\[V4\+ Styles\]/im.test(header) ? "SubStudio_Added_7D39" : "Default";
  if (appStyle !== "Default" && cues.some((c) => !c.ass)) {
    header = header.replace(/(^\[V4\+ Styles\][\s\S]*?)(?=^\[|(?![\s\S]))/im, (section) => {
      const m = section.match(/^Format:\s*(.+)$/im);
      if (!m || !generatedStyle) return section;
      const values = [appStyle, ...generatedStyle.split(",")];
      const lookup = Object.fromEntries(ASS_STYLE_COLUMNS.map((key, i) => [key.toLowerCase(), values[i]]));
      const line = m[1].split(",").map((key) => lookup[key.trim().toLowerCase()] || "").join(",");
      return `${section.trimEnd()}\nStyle: ${line}\n\n`;
    });
  }
  const preserved = mode !== "source" || cleanRomaji || legacyRtl || previewFont || requestedTypography ? findPreservedRomaji(cues, { scriptHeight: doc.playResY }) : new Set();
  // The karaoke generator precomputes pixel positions using the original font dimensions.
  // Use profile typography for translated text, not for those original rendered fragments.
  const originalStyles = new Set([...preserved].flatMap((cue) => {
    const e = assRomajiEvidence(cue, doc.playResY);
    return (e.fx && (e.motion || e.karaoke)) ? [e.styleName.toLowerCase()] : [];
  }));
  // A rare shared style still needs the profile for its translated rows; add an alias only for original FX events.
  const sharedStyles = new Set(cues.filter((cue) => !preserved.has(cue)).map((cue) => assRomajiEvidence(cue, doc.playResY).styleName.toLowerCase()));
  const aliases = new Map();
  const palettes = requestedTypography ? sourceStylePalettes(doc.header,legacy) : new Map();
  const lowerLyrics = requestedTypography ? findLowerAssLyrics(cues,doc.playResY) : new Set();
  header = applyAssTypography(header, mode, legacy ? SSA_STYLE_COLUMNS : ASS_STYLE_COLUMNS, { originalStyles, sharedStyles, aliases, preservePalette:requestedTypography });
  let customName = "SubStudio_Custom";
  while (header.toLowerCase().includes(customName.toLowerCase())) customName += "_";
  const custom = mode === "custom" ? customSubtitleStyle(globalStyle, doc.playResY || 288, Math.max(1, Math.min(16384, Number(doc.header.match(/^PlayResX:\s*(\d+)/im)?.[1]) || doc.playResY * 4 / 3 || 384))) : null;
  const variantByPalette = new Map(), customStyles = new Map();
  if (custom) for (const cue of cues) {
    if (lowerLyrics.has(cue) || !usesCustomSubtitleStyle(cue, doc.playResY, preserved.has(cue))) continue;
    const styleName = assRomajiEvidence(cue, doc.playResY).styleName.toLowerCase();
    // Custom mode means the user's own style controls win for normal
    // dialogue; authored palettes stay on preserved/song/positioned rows,
    // which never reach this custom-style path.
    const palette = null;
    const key = palette || null;
    if (!variantByPalette.has(key)) {
      const name = variantByPalette.size ? `${customName}_${variantByPalette.size}` : customName;
      variantByPalette.set(key,name);
      header = insertCustomAssStyle(header,name,requestedTypography ? {...custom,font:requestedFontOf(globalStyle)} : custom,legacy,palette);
    }
    customStyles.set(cue,variantByPalette.get(key));
  }
  if (requestedTypography) {
    let cols = legacy ? SSA_STYLE_COLUMNS : ASS_STYLE_COLUMNS;
    header = header.replace(/^\[V4\+? Styles\][\s\S]*?(?=^\[|(?![\s\S]))/gim, block => block.replace(/^(Format:|Style:)([^\r\n]*)/gim,(record,kind,tail) => {
      const cells = tail.split(',');
      if (/^format/i.test(kind)) { cols = cells.map(c=>c.trim()); return record; }
      const at = cols.findIndex(k=>k.toLowerCase() === 'fontname');
      if (at < 0 || at >= cells.length) return record;
      cells[at] = cells[at].replace(/\S(?:.*?\S)?(?=\s*$)/,requestedFontOf(globalStyle)).replace(/^\s*$/,requestedFontOf(globalStyle));
      return kind + cells.join(',');
    }));
  }
  const layout = cleanRomaji ? layoutUpperRomaji(doc, preserved, mode) : new Map();
  const backgrounds = cueBackgroundStyles(header, legacy);
  const events = cues.slice().sort((a, b) => (a.ass?.order ?? 1e9) - (b.ass?.order ?? 1e9) || a.start - b.start).map((cue) => {
    const st = cue.style || {}, base = cue.ass?.style || {};
    const currentText = String(cue.text ?? cue.original ?? "");
    const edited = !cue.ass || currentText !== cue.ass.plain;
    const customCue = customStyles.get(cue);
    const tags = [];
    if (customCue ? st.align !== base.align && Number(st.align) !== 2 : !cue.ass || st.align !== base.align) tags.push(`\\an${Math.max(1, Math.min(9, Number(st.align) || 2))}`);
    for (const [tag, key] of [["b", "bold"], ["i", "italic"], ["u", "underline"]]) {
      if (Boolean(st[key]) !== Boolean(base[key])) tags.push(`\\${tag}${st[key] ? 1 : 0}`);
    }
    const color = /^#[\da-f]{6}$/i.test(st.color || "") ? st.color : globalStyle.color;
    if ((st.color !== base.color || !cue.ass && !customCue) && /^#[\da-f]{6}$/i.test(color || "")) tags.push(`\\c${hexToAssColor(color, "")}&`);
    if ((Number(st.rotate) || 0) !== (Number(base.rotate) || 0)) tags.push(`\\frz${Number(st.rotate) || 0}`);
    const layoutCue = layout.get(cue);
    let body = layoutCue?.body || cue.ass?.raw || "";
    if (edited) {
      // Keep safe timing-independent presentation. Syllable-level karaoke or a
      // style reset partway through the source cannot be aligned to new words.
      const lead = body.match(/^(?:\{[^}]*\})+/)?.[0] || "";
      let stable = lead.replace(/\\(?:kf|ko|kt|k)\s*\d+/gi, "").replace(/\\p\d+/gi, "");
      if (mode === "may" && isHebrewDialogue(currentText)) {
        // Source inline font/size (including in transforms) would override the selected profile.
        stable = stable.replace(/\\fn[^\\{}(),]*|\\fs[+-]?\d+(?:\.\d+)?(?=[\\{}),]|\s|$)/gi, "");
      }
      stable = stable.replace(/\{\s*\}/g, "");
      // Keep trailing static emphasis resets on a word-for-word reflow.
      const wrappedOnly = cue.ass && currentText.replace(/\n/g, ' ') === cue.ass.plain.replace(/\n/g, ' ');
      const tail = wrappedOnly ? body.match(/(?:\{(?:\\[bius]0)+\})+\s*$/i)?.[0] || '' : '';
      body = (mode === "april" && !requestedTypography ? "" : stable) + assPlainText(fixRtlMarks ? applyRtlBidiMarks(currentText) : currentText, mode === "may") + (mode === "april" && !requestedTypography ? '' : tail);
    } else if (fixRtlMarks && !preserved.has(cue)) {
      body = markAssDialogue(body);
    }
    if (customCue) body = removeSourceAppearance(body, false);
    if (tags.length) {
      const overrides = `{${tags.join("")}}`;
      const initialTags = body.match(/^(?:\{[^}]*\})+/)?.[0].length || 0;
      body = body.slice(0, initialTags) + overrides + body.slice(initialTags);
    }
    const original = Object.fromEntries((cue.ass?.columns || []).map((key, i) => [key.toLowerCase(), cue.ass.fields[i]]));
    if (!/\{[^}]*\\p[1-9]\d*[^}]*\}/i.test(body)) {
      if (mode === "april" && !requestedTypography && isHebrewDialogue(currentText)) body = body.replace(/\{[^}]*\}/g, "");
      if (legacyRtl && (edited || !preserved.has(cue))) body = legacyVisualAssText(body);
    }
    if (previewIds && previewFont && mode !== "custom") {
      const e = assRomajiEvidence(cue, doc.playResY);
      const keepFont = !edited && (preserved.has(cue) || e.karaoke || e.fx ||
        /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(currentText) || /\{[^}]*\\p[1-9]\d*[^}]*\}/i.test(body));
      if (!keepFont) body = applyPreviewFont(body, previewFont);
    }
    body = withCuePosition(body, cue, doc, legacy);
    // Preserved romaji/karaoke fragments stay byte-identical: their timing
    // and positions were computed for the original font.
    if (requestedTypography && !preserved.has(cue) && /\S/u.test(currentText)) body = useRequestedTypography(body,lowerLyrics.has(cue) ? defaultLyricAssSize(doc.playResY || 288) : null, requestedFontOf(globalStyle));
    const preserveStart = original.start && parseTimeToSec(original.start) === cue.start;
    const preserveEnd = original.end && parseTimeToSec(original.end) === cue.end;
    const row = { ...original, start: preserveStart ? original.start : formatAssTime(cue.start), end: preserveEnd ? original.end : formatAssTime(cue.end), text: body };
    const sourceFx = !edited && preserved.has(cue) && aliases.get(String(row.style || "").toLowerCase());
    const alias = mode === "april" && !requestedTypography && isSpokenAssStyle(row.style) && row.style !== "Default";
    if (sourceFx) row.style = sourceFx;
    else if (alias) row.style = "Default";
    const prefix = cue.ass?.prefix;
    const matchingCols = cue.ass?.columns?.length === columns.length && cue.ass.columns.every((k, i) => k.toLowerCase() === columns[i].toLowerCase());
    if (!previewIds && !customCue && !manualCueBackground(cue) && !sourceFx && !alias && preserveStart && preserveEnd && matchingCols && typeof prefix === "string" && /^\s*Dialogue:/i.test(prefix)
        && !/[\r\n]/.test(prefix) && prefix.endsWith(",")) {
      const fields = splitAssFields(prefix.trimStart().replace(/^Dialogue:\s*/i, ""), columns.length);
      if (fields && fields.slice(0,-1).every((v,i) => v === cue.ass.fields[i])) return `${layoutCue?.duplicate ? prefix.replace(/Dialogue:/i, "Comment:") : prefix}${body}`;
    }
    if (!cue.ass) Object.assign(row, { layer: "0", marked: "Marked=0", style: appStyle, marginl: "0", marginr: "0", marginv: "0" });
    if (customCue) {
      Object.assign(row, { style: customCue, marginl: "0", marginr: "0", marginv: "0" });
      if (legacy && custom.underline) row.text = `{\\u1}${row.text}`;
    }
    const decorated = backgrounds.variant(row.style, cue, row.text);
    row.style = decorated.style; row.text = decorated.body;
    if (previewIds) row.name = row.actor = /\S/u.test(currentText) ? previewIds.get(cue) || 0 : 0;
    return `${layoutCue?.duplicate ? "Comment" : "Dialogue"}: ${columns.map((key) => row[key.toLowerCase()] ?? "").join(",")}`;
  });
  return `${backgrounds.apply(header).trimEnd()}\n\n[Events]\nFormat: ${columns.join(", ")}\n${events.join("\n")}\n`;
}

export function isIntentionalOverlap(a, b) {
  if (!a?.ass || !b?.ass) return false;
  return a.ass.layer !== b.ass.layer || Number(a.style?.align || 2) !== Number(b.style?.align || 2)
    || /\\(?:pos|move|p[1-9]|k[oft]?\d)/i.test(`${a.ass.raw} ${b.ass.raw}`);
}

// קבוצת מיקום ויזואלית לזיהוי חפיפות אמיתיות: תחתון / אמצע / עליון לפי יישור ASS (1-9).
// כתוביות שמוצגות באזורים שונים של המסך (למשל שורה עליונה מול שורה תחתונה) אינן מתנגשות.
export function subtitlePositionGroup(cue) {
  const manual = manualCuePosition(cue);
  if (manual) return manual.y < .33 ? "top" : manual.y < .67 ? "middle" : "bottom";
  const align = Math.min(9, Math.max(1, Number(cue?.style?.align) || 2));
  return align <= 3 ? "bottom" : align <= 6 ? "middle" : "top";
}

const MUSIC_OR_SYMBOLS_ONLY = /^[\s♪♫#~*‿⁀.,:;!?\"'״׳\-–—()»«\d]+$/;
// Short replies and bracketed sound descriptions can carry meaning. Ignore only empty/symbolic
// cues, numeric/time-only text, and standalone acronyms that need no translation.
export function looksUntranslatedEnglish(text) {
  const t = String(text || "").replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "").trim();
  return !isHebrewDialogue(t) && !MUSIC_OR_SYMBOLS_ONLY.test(t) && /[A-Za-z]/.test(t)
    && !/^(?:FBI|CIA|NASA|NATO|UNESCO|NBA|NFL|GPS|USB|Wi-Fi|HDMI|DVD|TV|BBC|CNN|USA|UK)$/.test(t);
}

// Local language check; ASS metadata corroborates short/ambiguous lyrics, but never overrides evidence of English.
// Accept Hepburn, common Kunrei spellings, nasal n/n', doubled consonants and long-vowel diacritics.
const ROMAJI_TOKEN = /^(?:n'|n(?=$|[^aiueoy])|(?:(?:[kgsztdnhbpmr]y|sh|ch|ts|[kgsztdnhbpmrfvwyjc])?)[aiueo]|([kstphbgzdfjc])(?=\1|ch|sh|ts))+$/i;
const JP_STRONG = new Set("kimi anata boku watashi atashi ore dare nani naze doko kokoro sekai yume mirai hikari namida egao ashita kyou boku bokura bokutachi watashitachi mou mada motto zutto kitto soshite dakara arigatou gomen onegai daijoubu janai nai desu masu deshita mashita kudasai da yo ne ze zo kana koto sora hoshi kaze yoru tsuki taiyou itsumo itsuka omoi ai koi uta koe yoru kimi shinjite todoke mou tada hitotsu futari suki kirai chotto minna sore kore nara hontou towa tsunagu tsunagaru utau negai kanashii aisuru kagayaku issho mata".split(" "));
const JP_PARTICLES = new Set("wa ga wo ni no de mo e to ka yo ne na ze zo sae dake made kara yori demo tte ja nara".split(" "));
const JP_END = /(?:nakatta|arimashita|masen|mashita|deshita|kudasai|teshimau|rareru|tai|nai|masu|desu|teiru|teru|katta|tachi)$/;
const SHORT_JP = /^(?:arigatou?|daijoubu|gomen(?:nasai)?|sayonara|konnichiwa|konbanwa|ohayou|ganbatte|onegai|yamete|suki|daisuki|anata|kimi|kokoro|namida|shinjite|hontou|hikari|kagayaku|zutto|itsumo|[a-z]{2,}(?:masu|desu|mashita|nakatta|kudasai))$/;
const EN_STRONG = new Set("i me you he she we they us them our your yours his her their myself yourself the a an and or but if of with for from my is are was were will would shall should must can could might have has had been being does did dont doesnt didnt cant couldnt wont isnt arent wasnt werent ive ill im youre theyre gonna wanna gotta just only never ever not yes yeah okay hey oh hello goodbye thanks sorry please help love stay baby moon sunshine forever heart sky stars never shine dancing dance music together lonely dream sweet beautiful tonight save some time rain fire fly come keep enough light home night stop sing start hello alone".split(" "));
const EN_SHORT_AMBIGUOUS = new Set("no to made madein are in on it at so go am be do up as or can me we he she see sea tea toe tie die day way say may mayday tie fee foe due dew new now pow boo too zoo wow bye low row tow bow how who why care date dare mate hate late rate fate cave save gave pave wave safe face base case name tame same game came make take lake cake bake wake sake ride hide side wide mine fine line wine time tire fire hire sire wire site kite bite white write quite rite hope rope cope note vote tone bone cone lone done gone none some more tore bore sore core wore love dove move cove hee aha hey la na nana woah ooh ah oh woo".split(" "));
const LABEL_ROMAJI = /(?:^|[^a-z])(?:romaji|roumaji|romanji|romanized|romanised|hepburn|(?:jpn|japanese)[ _-]*(?:lyrics?|karaoke)|(?:lyrics?|karaoke)[ _-]*(?:jpn|japanese))(?:$|[^a-z])/i;
const ROMAJI_LANE_LABEL = /^(?:op|ed|opening|ending|echo|song|karaoke)[ _-]+(?:ro|rom|jp|jpn|karaoke(?:[ _-]+ro)?)(?:[ _-]*\d+)?$/i;
const ENGLISH_LANE_LABEL = /^(?:op|ed|opening|ending|echo|song|karaoke)[ _-]+(?:eng|en|english|translation)(?:[ _-]*\d+)?$/i;
const LABEL_ENGLISH = /(?:^|[^a-z])(?:english|eng|translation|translated)(?:$|[^a-z])/i;
const LABEL_SONG = /(?:^|[^a-z])(?:karaoke|lyrics?|songs?|ost|op\d*|ed\d*|opening|ending|kfx)(?:$|[^a-z])/i;
function assRomajiEvidence(cue, scriptHeight) {
  const ass = cue?.ass;
  const get = (name) => ass?.fields?.[ass.columns?.findIndex((col) => col.trim().toLowerCase() === name)] || "";
  const styleName = get("style").trim();
  const labels = [styleName, get("effect"), get("name"), get("actor")].join(" ");
  const words = labels.replace(/([a-z])([A-Z])/g, "$1 $2");
  const raw = ass?.raw || "";
  const tags = [...raw.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]).join(" ");
  const explicit = LABEL_ROMAJI.test(words);
  const labelledLane = ROMAJI_LANE_LABEL.test(styleName);
  const english = ENGLISH_LANE_LABEL.test(styleName) || (LABEL_ENGLISH.test(words) && !explicit);
  const karaoke = /\\(?:k[oft]?)\s*\d+/i.test(tags);
  const song = karaoke || LABEL_SONG.test(words);
  const y = Number(tags.match(/\\(?:pos|move)\(\s*-?\d+(?:\.\d+)?\s*,\s*(-?\d+(?:\.\d+)?)/i)?.[1]);
  const top = Number(ass?.style?.align || cue?.style?.align) >= 7 || (Number.isFinite(y) && scriptHeight > 0 && y >= 0 && y < scriptHeight * 0.43);
  const fx = /^(?:fx|karaoke)$/i.test(get("effect").trim());
  const motion = /\\(?:pos|move)\s*\(/i.test(tags) && /\\(?:t|fad|fade)\s*\(/i.test(tags);
  return { explicit, english, song, karaoke, top, fx, motion, labelledLane, styleName,
    lane: [styleName.toLowerCase(), ass?.layer || 0, top ? "top" : subtitlePositionGroup(cue)].join("|") };
}

export function findLowerAssLyrics(cues, scriptHeight) {
  const tagged = [], topTimes = new Set(), result = new Set();
  for (const cue of cues) {
    if (!cue.ass || !String(cue.text ?? cue.original ?? '').trim() || /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(cue.text ?? cue.original ?? '')) continue;
    const e = assRomajiEvidence(cue, scriptHeight);
    const at = `${cue.start}:${cue.end}`;
    const raw = cue.ass.raw || '';
    const y = Number(raw.match(/\\(?:pos|move)\(\s*-?\d+(?:\.\d+)?\s*,\s*(-?\d+(?:\.\d+)?)/i)?.[1]);
    const bottom = !e.top && (Number.isFinite(y) && scriptHeight > 0 ? y >= scriptHeight * .55 : subtitlePositionGroup(cue) === 'bottom');
    if (e.top && (e.song || e.explicit || e.labelledLane)) topTimes.add(at);
    if (!bottom || /\\p[1-9]\d*\b/i.test(raw)) continue;
    if (e.song || e.labelledLane) result.add(cue);
    else if (!e.fx && !/sign|credit|title|typeset/i.test(e.styleName)) tagged.push([cue,at]);
  }
  for (const [cue,at] of tagged) if (topTimes.has(at)) result.add(cue);
  return result;
}

export function looksLikeRomaji(text, evidence = {}) {
  const source = String(text || "").normalize("NFC");
  if (!source || /[\u0590-\u05ff\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(source)) return false;
  const signals = (line) => {
    const hasLongVowels = /[āēīōūâêîôû]/i.test(line);
    const normalized = line.toLowerCase().replace(/[’ʻ]/g, "'").normalize("NFD").replace(/\p{M}/gu, "");
    const tokens = normalized.match(/[a-z]+(?:'[a-z]+)*/g)?.map((w) => w.replace(/(?<!n)'/g, "")) || [];
    const core = tokens.filter((w) => JP_STRONG.has(w) && !EN_SHORT_AMBIGUOUS.has(w));
    const particles = tokens.filter((w) => JP_PARTICLES.has(w));
    const syllables = tokens.filter((w) => ROMAJI_TOKEN.test(w)).length;
    const englishWords = tokens.filter((w) => EN_STRONG.has(w));
    const englishLike = tokens.filter((w) => (EN_SHORT_AMBIGUOUS.has(w) || EN_STRONG.has(w)) && !JP_PARTICLES.has(w)).length;
    const morphology = tokens.some((w) => w.length >= 5 && JP_END.test(w) && ROMAJI_TOKEN.test(w));
    return { tokens, core, particles, syllables, englishWords, englishLike, morphology, hasLongVowels };
  };
  // Keep an explicitly bilingual cue eligible. A separate Japanese cue can be removed from the payload without changing English indices.
  if (source.split(/\r?\n/).some((line) => {
    const x = signals(line);
    return x.englishWords.length >= 2 || (x.englishWords.length >= 1 && x.syllables < x.tokens.length && !x.core.length && !x.morphology);
  })) return false;
  const { tokens, core, particles, syllables, englishWords, englishLike, morphology, hasLongVowels } = signals(source);
  const n = tokens.length;
  if (!n || englishWords.length > Math.floor(n / 7) || englishLike > n / 3 || syllables < Math.ceil(n * 0.8)) return false;
  if (evidence.english && !core.length && !morphology && !hasLongVowels) return false;
  if (n === 1) return !englishLike && (hasLongVowels || ((evidence.explicit || evidence.song || evidence.top) && SHORT_JP.test(tokens[0])));
  if (evidence.explicit && !englishLike && (core.length || particles.length || morphology || hasLongVowels || tokens.every((w) => w.length >= 4))) return true;
  if (n >= 3 && ((core.length >= 2) || (core.length >= 1 && (particles.length || morphology || hasLongVowels)) || (morphology && particles.length))) return true;
  if (n >= 2 && (evidence.song || evidence.top) && !englishLike) {
    return core.length >= 2 || (core.length >= 1 && (particles.length || morphology || hasLongVowels)) ||
      (n >= 3 && particles.length >= 2 && !tokens.every((w) => JP_PARTICLES.has(w))) || (hasLongVowels && (core.length || particles.length || morphology));
  }
  return n >= 4 && !englishLike && particles.length >= 2 && tokens.some((w) => w.length >= 4 && !JP_PARTICLES.has(w));
}

const romajiSource = (cue) => cue?.ass?.plain || cue?.original || cue?.text;

export function isPreservedRomaji(cue, { scriptHeight } = {}) {
  return looksLikeRomaji(romajiSource(cue), assRomajiEvidence(cue, scriptHeight));
}

// Only infer an ambiguous fragment from nearby, independently identified Japanese lines
// in the same ASS style, layer and screen zone. Repeated display effects on one cue do not count as multiple lines.
export function findPreservedRomaji(cues, { scriptHeight } = {}) {
  const data = cues.map((cue) => {
    const evidence = assRomajiEvidence(cue, scriptHeight);
    const source = romajiSource(cue);
    const authored = (evidence.explicit || evidence.labelledLane) && !evidence.english && (evidence.karaoke || evidence.fx && evidence.motion);
    return { cue, source, evidence, authored, direct: authored || looksLikeRomaji(source, evidence) };
  });
  const romaji = new Set(data.filter((entry) => entry.direct).map(({ cue }) => cue));
  const authored = data.filter((entry) => entry.authored);
  const byLane = new Map();
  for (const entry of data) {
    const { evidence, cue } = entry;
    // Karaoke generators sometimes emit a sibling style named e.g. "Echo".
    // Require an animated, syllable-timed companion at the same time as an explicitly identified lane.
    if (!entry.direct && !evidence.english && evidence.fx && evidence.karaoke && evidence.top &&
        /^(?:echo|effect|kfx)(?:[ _-]*\d+)?$/i.test(evidence.styleName) &&
        authored.some((a) => a.cue.ass.layer === cue.ass.layer && a.cue.start < cue.end && a.cue.end > cue.start)) {
      entry.direct = true;
      romaji.add(cue);
    }
    if (!entry.cue.ass || entry.evidence.english) continue;
    const lane = byLane.get(entry.evidence.lane) || [];
    lane.push(entry);
    byLane.set(entry.evidence.lane, lane);
  }
  for (const lane of byLane.values()) {
    lane.sort((a, b) => a.cue.start - b.cue.start);
    for (let i = 0; i < lane.length; i++) {
      const { cue, source, evidence, direct } = lane[i];
      if (direct || !(evidence.explicit || evidence.song || evidence.top)) continue;
      const fragment = String(source || "").trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z']/g, "");
      if (!fragment || fragment.length > 5 || !ROMAJI_TOKEN.test(fragment) || EN_STRONG.has(fragment) || EN_SHORT_AMBIGUOUS.has(fragment)) continue;
      if ((String(source).match(/[a-z]+/gi) || []).length !== 1) continue;
      const anchors = new Map();
      for (const delta of [-1, 1]) {
        for (let j = i + delta; j >= 0 && j < lane.length && Math.abs(lane[j].cue.start - cue.start) <= 14; j += delta) {
          const neighbor = lane[j];
          if (Math.max(0, neighbor.cue.start - cue.end, cue.start - neighbor.cue.end) > 9 || !neighbor.direct) continue;
          if (String(neighbor.source).trim().length < 6) continue;
          const key = String(neighbor.source).toLowerCase().replace(/[^a-z]/g, "");
          if (![...anchors.values()].some((time) => Math.abs(time - neighbor.cue.start) < 0.2)) anchors.set(key, neighbor.cue.start);
          if (anchors.size >= 2) break;
        }
        if (anchors.size >= 2) break;
      }
      if (anchors.size >= 2) romaji.add(cue);
    }
  }
  return romaji;
}

const normForCompare = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();

// שורה שה"תורגמה" אבל נשארה זהה למקור האנגלי — סימן שהתרגום לא הוחל בפועל.
export function isUnchangedTranslation(cue) {
  const orig = normForCompare(cue?.original);
  const curr = normForCompare(cue?.text);
  return Boolean(orig && curr && orig === curr && looksUntranslatedEnglish(cue?.text));
}

export const QA_LINE_LIMIT = 42, QA_LINE_COUNT = 2;
export const QA_MIN_DURATION = 0.7, QA_MAX_DURATION = 7.5;
export const QA_MAX_AUTO_OVERLAP = 0.12;

// Compare only simultaneously active cues. Keep every same-lane match, including
// non-adjacent ones, rather than assuming only the previous subtitle can overlap.
function qaOverlapScan(sorted) {
  const active = new Set();
  const position = sorted.map(subtitlePositionGroup);
  const incoming = sorted.map(() => []), outgoing = sorted.map(() => []);
  sorted.forEach((b, j) => {
    for (const i of active) {
      const a = sorted[i];
      if (a.end <= b.start + 0.01 + 1e-9) active.delete(i);
      else if (position[i] === position[j] && !isIntentionalOverlap(a, b)) {
        const pair = { earlier: i, later: j, seconds: a.end - b.start };
        incoming[j].push(pair);
        outgoing[i].push(pair);
      }
    }
    active.add(j);
  });
  return { incoming, outgoing };
}

// Skip authored inline formatting, animation, positioning, song styles and effects.
// Editing such text could flatten styling when exporting it back to ASS.
function qaProtected(cue) {
  const raw = cue.ass?.raw || '';
  const style = cue.ass?.columns?.findIndex((col) => String(col).toLowerCase() === 'style') ?? -1;
  const effect = cue.ass?.columns?.findIndex((col) => String(col).toLowerCase() === 'effect') ?? -1;
  return /[{}<>]|\\[Nnh]/u.test(cue.text || '') || /[{}]|\\h/u.test(raw)
    || Boolean(String(cue.ass?.fields?.[effect] || '').trim())
    || (cue.ass && !isSpokenAssStyle(cue.ass.fields?.[style] || 'Default'));
}

// Timing-only changes never touch text or styling, but they are still locked for
// positioned, moving, drawn, animated or effect-driven events and top captions.
function qaTimingLocked(cue) {
  const raw = cue.ass?.raw || '';
  const effectCol = cue.ass?.columns?.findIndex((col) => String(col).trim().toLowerCase() === 'effect') ?? -1;
  return Boolean(String(cue.ass?.fields?.[effectCol] || '').trim())
    || /\\(?:pos|move|org)\s*\(|\\i?clip\s*\(|\\p[1-9]|\\t\s*\(|\\fad(?:e)?\s*\(|\\an[7-9]/i.test(raw)
    || Number(cue.style?.align || 2) > 3 || Number(cue.style?.rotate || 0) !== 0;
}

// Only offer a cut if it resolves every outgoing collision and the resulting
// cue still meets the minimum time and reading rate. Never lengthen a cue.
export function planOverlapFixes(cues, { maxAutoOverlap = QA_MAX_AUTO_OVERLAP, genre = 'natural', scriptHeight, preservedRomaji } = {}) {
  const sorted = (Array.isArray(cues) ? cues : []).slice().sort((a, b) => a.start - b.start);
  const romaji = preservedRomaji || findPreservedRomaji(sorted, { scriptHeight });
  const { outgoing } = qaOverlapScan(sorted);
  return qaOverlapProposals(sorted, outgoing, romaji, { maxAutoOverlap, genre });
}

function qaOverlapProposals(sorted, outgoing, romaji, { maxAutoOverlap = QA_MAX_AUTO_OVERLAP, genre } = {}) {
  const fixes = [], preserved = [];
  outgoing.forEach((pairs, i) => {
    if (!pairs.length) return;
    const cue = sorted[i];
    const newEnd = Math.round((sorted[pairs[0].later].start - 0.04) * 1000) / 1000;
    const duration = newEnd - cue.start;
    const collisionLength = pairs[0].seconds;
    const unsafe = collisionLength > maxAutoOverlap + 1e-9 || romaji.has(cue) || qaProtected(cue)
      || !String(cue.text || '').trim() || duration + 1e-9 < QA_MIN_DURATION
      || cueReadingMetrics(cue.text, duration, genre).cps > subtitleReadingLimit(genre);
    if (unsafe) {
      for (const pair of pairs) preserved.push({ cueId: cue.id, withId: sorted[pair.later].id, overlap: Number(pair.seconds.toFixed(2)) });
      return;
    }
    fixes.push({ kind: 'overlap', cueId: cue.id, index: i, withId: sorted[pairs[0].later].id, withIndex: pairs[0].later,
      start: cue.start, oldEnd: cue.end, newEnd, text: String(cue.text || ''), peers: pairs.map(({ later }) => sorted[later].id) });
  });
  return { fixes, preserved };
}

// Store Hebrew in logical order. Presentation-only marks never go into edited text.
const RTL_FORMATTING = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const HEBREW_WORDS = /[\u05D0-\u05EA\u05EF-\u05F2\uFB1D-\uFB4F]+/g;
const firstLetter = (value) => value.match(/\p{L}/u)?.[0] || "";
const isHebrewLetter = (s) => /[\u05D0-\u05EA\u05EF-\u05F2\uFB1D-\uFB4F]/.test(s);
export function isHebrewDialogue(text) {
  const s = String(text || "");
  const words = s.normalize("NFC").replace(/[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/g, "").match(HEBREW_WORDS) || [];
  // Allow Hebrew dialogue to begin with a number or a short Latin name/acronym.
  // Do not force an English paragraph containing one Hebrew word into RTL.
  if (!words.length) return false;
  if (isHebrewLetter(firstLetter(s))) return true;
  const latin = s.match(/[A-Za-z]+/g) || [];
  if (words.length === 1 && latin.length === 1 && /^[A-Z]{2,8}$/.test(latin[0])) return true;
  return words.length >= 2 && latin.length <= words.length;
}

export function cueDisplayDirection(line, paragraph = line) {
  return isHebrewDialogue(line) || (!firstLetter(line) && isHebrewDialogue(paragraph)) ? "rtl" : "auto";
}

export function fixHebrewTypography(text = "") {
  return String(text || "").replace(/\r\n?/g, "\n").split("\n").map((line) => {
    if (!isHebrewDialogue(line) || /\{\\[^}]*\}|<\/?[a-z][^>]*>/i.test(line)) return line;
    let l = line.replace(RTL_FORMATTING, "").trim();
    // Maqaf U+05BE and exotic punctuation render as tofu in subtitle fonts:
    // normalize to safe equivalents (בעל־פה -> בעל-פה).
    l = l.replace(/\u05BE/g, "-").replace(/\u05F3/g, "'").replace(/\u05F4/g, '"').replace(/[\u2010-\u2015]/g, "-");
    // Tofu audit (1.8.55): strip chars subtitle fonts cannot render —
    // control, zero-width, replacement/box glyphs, private-use, exotic
    // spaces — so names never show □□□ in overlay or export.
    l = l.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\uFFFD\u25A1\uE000-\uF8FF]/g, "")
      .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, " ")
      .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\u2026/g, "...")
      // 1.9.13: Collapse repeated apostrophes/geresh/quotes (e.g. טאקרו''''-סאמה -> טאקרו-סאמה)
      // while preserving legitimate single geresh inside Hebrew words (e.g. ג'ורג', צ'יפס).
      .replace(/([\u05D0-\u05EA])'{2,}(?=-|\s|$)/g, "$1")
      .replace(/'{2,}(?=-)/g, "")
      .replace(/""+/g, '"')
      .replace(/[ \t]{2,}/g, " ");
    // Only fix an unambiguous leading sentence end placed before Hebrew text.
    // Leave leading ellipsis (interrupted speech), standalone symbols, and already punctuated lines alone.
    l = l.replace(/^(-\s+)?(\.(?!\.)|[!?]{1,3})[ \t]*([\u05D0-\u05EA][\s\S]*?)(["״'»”\])}]+)?$/u,
      (all, speaker = "", mark, body, closing = "") => /[.!?…]$/.test(body.trimEnd()) ? all : `${speaker}${body.trimEnd()}${mark}${closing}`);
    // Do not alter decimal points, timestamps, URLs, email addresses or Latin acronyms/versions.
    l = l.replace(/(?:https?:\/\/|www\.)[^\s<>]+|[^\s<>@]+@[^\s<>@]+|[ \t]+([,.;:?!])|([,.;:?!])(?=[\u05D0-\u05EA])/gi,
      (match, before, after) => before || (after ? `${after} ` : match));
    l = l.replace(/^-([^\s\d-])/, "- $1");
    return l;
  }).join("\n");
}

const applyDirection = (line, plain, paragraph) => {
  if (cueDisplayDirection(plain, paragraph) !== "rtl") return line;
  // libass may ignore an initial RLM when picking the base direction of Latin-first text.
  // Set an explicit RTL embedding, anchor neutral punctuation at each end, and close the embedding.
  // This is presentation only, with no visual reversal of Hebrew, numbers or Latin tokens.
  return `\u202B\u200F${line.replace(RTL_FORMATTING, "")}\u200F\u202C`;
};
export function applyRtlBidiMarks(text = "") {
  const source = String(text || "");
  return source.split(/\r?\n/).map((line) => line.trim() ? applyDirection(line, line, source) : line).join("\n");
}

function markAssDialogue(raw) {
  // Keep vector instructions out of the bidi transform. Some renderers treat even invisible
  // Unicode controls as drawing tokens, so leave uncommon mixed drawing/text events untouched.
  if (/\{[^}]*\\p[1-9]\d*[^}]*\}/i.test(raw)) return raw;
  const lines = raw.split(/(\\[Nn])/g);
  const visible = lines.map((line, i) => i % 2 ? "\n" : line.replace(/\{[^}]*\}/g, "").replace(/\\h/g, " "));
  const paragraph = visible.join("");
  let needsWholeLayout = false;
  const marked = lines.map((line, i) => {
    if (i % 2 || !visible[i].trim() || cueDisplayDirection(visible[i], paragraph) !== "rtl") return line;
    const lead = line.match(/^(?:\{[^}]*\})+/)?.[0] || "";
    const body = line.slice(lead.length);
    needsWholeLayout ||= /\{[^}]*\\[^}]+\}/.test(body);
    return lead + applyDirection(body, visible[i], paragraph);
  }).join("");
  if (!needsWholeLayout) return marked;
  // In libass, conventional encodings apply bidi separately at style boundaries.
  // -1 selects whole-text bidi so a styled Latin token doesn't detach from its Hebrew sentence.
  // Limit this override to styled RTL events; keep placement, timing and the original style tags.
  const encoding = "\\fe-1";
  const updated = marked.replace(/\{[^}]*\}/g, (block) => {
    if (!/\\(?:r|fe\s*-?\d+)/i.test(block) || /\\fe-1\s*\}$/.test(block)) return block;
    return block.slice(0, -1) + encoding + "}";
  });
  return updated.startsWith(`{${encoding}}`) ? updated : `{${encoding}}${updated}`;
}

export function subtitleReadingLimit(genre) { return genre === "kids" ? 13 : 17; }
export function countSubtitleChars(value) {
  return [...String(value || "").replace(/\{\\[^}]*\}|<\/?(?:i|b|u|font|c)[^>]*>/gi, "")
    .replace(RTL_FORMATTING, "").replace(/[\p{M}\r\n]/gu, "")].length;
}
export function cueReadingMetrics(text, duration, genre) {
  const lines = String(text || "").trim().split(/\r?\n/).map((line) => countSubtitleChars(line.trim()));
  const figures = lines.reduce((sum, n) => sum + n, 0);
  const cps = figures / Math.max(0.01, duration);
  return { cps, maxCps: subtitleReadingLimit(genre), lines: lines.length, maxLine: Math.max(...lines) };
}

// שבירת שורות חכמה ומאוזנת (עד ~42 תווים בשורה)
export function smartWrapHebrew(text = "", maxChars = 42) {
  const flat = String(text || "").replace(/\s*\n\s*/g, " ").replace(/\s{2,}/g, " ").trim();
  if (flat.length <= maxChars || flat.includes("- ")) return text;
  const words = flat.split(" ");
  if (words.length < 3) return flat;

  let bestIdx = Math.floor(words.length / 2);
  let bestDiff = Infinity;
  for (let i = 1; i < words.length; i++) {
    const leftLen = words.slice(0, i).join(" ").length;
    const rightLen = words.slice(i).join(" ").length;
    if (leftLen <= maxChars + 4 && rightLen <= maxChars + 4) {
      const diff = Math.abs(leftLen - rightLen);
      if (diff < bestDiff) { bestDiff = diff; bestIdx = i; }
    }
  }
  return `${words.slice(0, bestIdx).join(" ")}\n${words.slice(bestIdx).join(" ")}`;
}

// ייצוא ל-SRT
export function exportToSrt(cues, { useOriginal = false, fixRtlMarks = true } = {}) {
  return cues
    .slice()
    .sort((a, b) => a.start - b.start)
    .map((cue, idx) => {
      let body = useOriginal ? (cue.original || cue.text) : (cue.text || cue.original);
      if (!useOriginal && fixRtlMarks) body = applyRtlBidiMarks(body);
      const st = cue.style || {};
      if (!useOriginal) {
        if (st.bold) body = `<b>${body}</b>`;
        if (st.italic) body = `<i>${body}</i>`;
        if (st.underline) body = `<u>${body}</u>`;
        if (st.color && st.color.toLowerCase() !== "#ffffff") {
          body = `<font color="${st.color}">${body}</font>`;
        }
        if (st.align && Number(st.align) !== 2) {
          body = `{\\an${st.align}}${body}`;
        }
      }
      return `${idx + 1}\r\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\r\n${body}\r\n`;
    })
    .join("\r\n");
}

// ייצוא ל-VTT
export function exportToVtt(cues, { useOriginal = false, fixRtlMarks = true } = {}) {
  const body = cues
    .slice()
    .sort((a, b) => a.start - b.start)
    .map((cue) => {
      let text = useOriginal ? (cue.original || cue.text) : (cue.text || cue.original);
      if (!useOriginal && fixRtlMarks) text = applyRtlBidiMarks(text);
      if (!useOriginal && cue.style?.italic) text = `<i>${text}</i>`;
      if (!useOriginal && cue.style?.bold) text = `<b>${text}</b>`;
      return `${formatVttTime(cue.start)} --> ${formatVttTime(cue.end)}\n${text}\n`;
    })
    .join("\n");
  return `WEBVTT\n\n${body}`;
}

// ייצוא ל-ASS (משמר 100% צבעים, זוויות/הטיה, נטוי, מודגש, גופן ומיקום 9 נקודות)
export function exportToAss(cues, globalStyle = {}, { useOriginal = false, fixRtlMarks = true, typography = "source", legacyRtl = false, previewIds, previewFont, requestedTypography = false } = {}) {
  const mode = useOriginal ? "source" : assTemplateMode(typography);
  if (legacyRtl) fixRtlMarks = false;
  const custom = mode === "custom" ? customSubtitleStyle(globalStyle) : null;
  const font = requestedTypography ? requestedFontOf(globalStyle) : custom?.font || globalStyle.fontFamily || "Heebo";
  const fontSize = custom?.size ?? Math.round((Number(globalStyle.fontSize) || 28) * 2.15);
  const primaryCol = hexToAssColor(custom?.color ?? (globalStyle.color || "#ffffff"), "00");
  const hasBox = custom?.boxed ?? Boolean(globalStyle.bgBox);
  // ב-libass/VLC: ב-BorderStyle=3 (תיבת רקע) צבע התיבה נקבע מ-OutlineColour והריפוד מ-Outline
  const outlineCol = custom ? hexToAssColor(custom.outlineColor, hasBox ? "66" : "00") : hasBox ? "&H66000000" : hexToAssColor(globalStyle.outlineColor || "#000000", "00");
  const backCol = "&H80000000";
  const borderStyle = hasBox ? 3 : 1;
  const clampNum = (v, lo, hi, fallback) => Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Number(v))) : fallback;
  const outlineSize = custom?.outline ?? clampNum(globalStyle.outline, 0, 10, hasBox ? 8 : 2.8);
  const shadowSize = custom?.shadow ?? clampNum(globalStyle.shadow, 0, 10, hasBox ? 0 : 1.5);
  const gBold = globalStyle.bold ? 1 : 0;
  const gItalic = globalStyle.italic ? 1 : 0;
  const gUnderline = globalStyle.underline ? 1 : 0;
  const gAlign = custom?.align ?? Math.min(9, Math.max(1, Math.round(Number(globalStyle.align) || 2)));
  const marginL = custom?.marginL ?? clampNum(globalStyle.marginL, 0, 500, 60);
  const marginR = custom?.marginR ?? clampNum(globalStyle.marginR, 0, 500, 60);
  const marginV = custom?.marginV ?? clampNum(globalStyle.marginV, 0, 500, 55);

  const header = [
    "[Script Info]",
    "; Generated by Meir SubStudio",
    "ScriptType: v4.00+",
    "PlayResX: 1920",
    "PlayResY: 1080",
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,${font},${fontSize},${primaryCol},&H000000FF,${outlineCol},${backCol},${gBold},${gItalic},${gUnderline},0,100,100,0,0,${borderStyle},${outlineSize},${shadowSize},${gAlign},${marginL},${marginR},${marginV},177`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"
  ];

  const finalHeader = applyAssTypography(header.join("\n"), mode, ASS_STYLE_COLUMNS);
  const backgrounds = cueBackgroundStyles(finalHeader, false);
  const lines = cues
    .slice()
    .sort((a, b) => a.start - b.start)
    .map((cue) => {
      const raw = useOriginal ? (cue.original || cue.text) : (cue.text || cue.original);
      const st = cue.style || {};
      const tags = [];
      if (!useOriginal) {
        // יישור 2 הוא ברירת המחדל של האפליקציה, ולכן רק שורה שהועברה במפורש נועצת תג מיקום משלה
        if (st.align && Number(st.align) !== 2 && Number(st.align) !== gAlign) tags.push(`\\an${st.align}`);
        if (st.bold && !gBold) tags.push("\\b1");
        if (st.italic && !gItalic) tags.push("\\i1");
        if (st.underline && !gUnderline) tags.push("\\u1");
        if (st.color && st.color.toLowerCase() !== (globalStyle.color || "#ffffff").toLowerCase()) {
          tags.push(`\\c${hexToAssColor(st.color, "")}&`);
        }
        if (st.rotate && Number(st.rotate) !== 0) {
          tags.push(`\\frz${Number(st.rotate)}`);
        }
      }
      const prefix = tags.length ? `{${tags.join("")}}` : "";
      const bidiText = (!useOriginal && fixRtlMarks) ? applyRtlBidiMarks(raw || "") : String(raw || "");
      const plain = assPlainText(bidiText, mode === "may");
      const assText = !useOriginal && legacyRtl ? legacyVisualAssText(`${prefix}${plain}`) : `${prefix}${plain}`;
      const name = previewIds ? (/\S/u.test(raw || "") ? previewIds.get(cue) || 0 : 0) : "";
      const body = previewIds && previewFont && !custom && !isPreservedRomaji(cue) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(raw || "") ? applyPreviewFont(assText, previewFont) : assText;
      const final = useOriginal ? { style: "Default", body } : backgrounds.variant("Default", cue, withCuePosition(body, cue));
      return `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},${final.style},${name},0,0,0,,${final.body}`;
    });

  return "\uFEFF" + [backgrounds.apply(finalHeader), ...lines].join("\n").replace(/\n/g, "\r\n") + "\r\n";
}

// Inspect visible text, never mutate the subtitle or its ASS/HTML styling.
const qaVisible = (text) => String(text || "").normalize("NFKC")
  .replace(/\{\\[^}]*\}|<\/?(?:b|i|u|s|font|c|ruby|rt|v|lang)(?:[.\s][^>]*)?>/gi, "")
  .replace(/\\[Nnh]|&(?:nbsp|amp|lt|gt|quot|apos|lrm|rlm);|&#(?:\d+|x[\da-f]+);/gi, " ")
  .replace(RTL_FORMATTING, "").replace(/[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/g, "");
const qaWordBoundary = "[\\p{L}\\p{M}\\p{N}_]";
const qaEscape = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const qaSpelling = (str) => qaVisible(str).trim().replace(/[‘’׳`]/g, "'").replace(/[“”״]/g, '"')
  .replace(/[\s\-־–]+/g, " ");

function compileQaGlossary(glossary) {
  return [...glossaryNameMap(glossary)].map(([source, entry]) => ({
    source, spellings: entry.spellings,
    // Match complete terms, not substrings of a longer word or technical identifier.
    original: new RegExp(`(?<!${qaWordBoundary})${qaEscape(source).replace(/ +/g, "\\s+")}(?!${qaWordBoundary})`, "iu"),
    // Allow common Hebrew attached particles and an honorific separated by a hyphen.
    expected: entry.spellings.map((value) => new RegExp(`(?<!${qaWordBoundary})(?:ו?[בכלמשה]?ה?)${qaEscape(qaSpelling(value))}(?!${qaWordBoundary})`, "u"))
  }));
}

// Intentionally narrow exclusions: clear literals, not all uppercase text
// or everything in quotes (which would hide common translation leftovers).
function qaWithoutLiterals(value, keepAcronyms = false) {
  const text = value
    .replace(/(?:https?:\/\/|www\.)[^\s<>"“”]+|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\b(?:[a-z0-9-]+\.)+(?:com|org|net|edu|gov|io|co\.il|il)\b(?:\/[^\s<>"“”]*)?/gi, " ")
    .replace(/(?<![\p{L}\p{N}_])(?:[@#][a-z][a-z0-9_]*|[a-z0-9]+(?:_[a-z0-9]+)+|(?:[a-z]{1,8}[-_]?)\d+(?:[.-][a-z0-9]+)*)(?![\p{L}\p{N}_])/giu, " ");
  return keepAcronyms ? text : text.replace(/(?<![\p{L}\p{N}_])(?:FBI|CIA|NASA|NATO|UNESCO|NBA|NFL|GPS|USB|Wi-Fi|HDMI|DVD|TV|BBC|CNN|USA|UK|PDF|MKV|SRT|VTT|ASS|API|PC|CPU|GPU)(?![\p{L}\p{N}_])/gu, " ");
}

function qaMixedLatin(visible, withoutLiterals) {
  if (!isHebrewLetter(visible)) return [];
  const words = withoutLiterals.match(/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu) || [];
  const found = new Map();
  for (const word of words) {
    const latin = word.match(/\p{Script=Latin}/gu);
    if (latin && (latin.length >= 2 || isHebrewLetter(word))) found.set(word.toLowerCase(), word);
  }
  return [...found.values()];
}

// Replace only a single ordinary space, keeping all other characters and the
// cue's timing. Do not reflow existing line breaks or multi-speaker cues.
export function qaLineWrap(text) {
  if (/[\r\n\t]|(?:^|\s)[-–—](?:\s|$)/u.test(text) || /^[-–—]/u.test(text)
      || text.trim() !== text || countSubtitleChars(text) <= QA_LINE_LIMIT) return text;
  let best = text, score = Infinity;
  for (const match of text.matchAll(/(?<=\S) (?=\S)/gu)) {
    const left = text.slice(0, match.index), right = text.slice(match.index + 1);
    const a = countSubtitleChars(left), b = countSubtitleChars(right);
    // Keep common opening/closing punctuation attached to the adjacent word.
    if (a > QA_LINE_LIMIT || b > QA_LINE_LIMIT || /[(\[{«“]$/u.test(left) || /^[.,!?;:)\]»”]/u.test(right)) continue;
    // Prefer punctuation boundaries, then balance the two lines. Avoid
    // dangling short words and splitting a phrase at an internal dash.
    const natural = /[.!?…,:;]$/u.test(left) ? 8 : 0;
    const dangling = /(?:^| )(?:את|של|עם|על|אל|לא|אם|כי|בלי)$/u.test(left) ? 5 : 0;
    const value = Math.abs(a - b) + dangling + (Math.min(a, b) < 12 ? 9 : 0) - natural;
    if (value < score) { best = `${left}\n${right}`; score = value; }
  }
  return best;
}

function qaWidthReason(cue, visible, keptRomaji, scriptHeight) {
  const text = String(cue.text || '');
  if (keptRomaji) return 'זו שורת שיר או קריוקי. פיצול עלול לשנות את התצוגה המתוזמנת.';
  if (!isHebrewDialogue(visible)) return 'הפיצול המוצע מיועד לדיאלוג בעברית. השווה למקור וערוך ידנית במידת הצורך.';
  if (/[{}<>]|\\[Nnh]/u.test(text)) return 'הטקסט כולל תגי עיצוב או מעברי שורה מפורשים. פצל ידנית כדי לשמור עליהם.';
  if (cue.ass) {
    const { karaoke, fx, song, explicit, labelledLane, motion, styleName } = assRomajiEvidence(cue, scriptHeight);
    const raw = cue.ass.raw || '';
    const effect = cue.ass.columns?.findIndex((name) => String(name).trim().toLowerCase() === 'effect') ?? -1;
    const style = styleName.replace(/([a-z])([A-Z])/g, '$1 $2');
    // A translated song/karaoke line is rendered again from the stored plain text,
    // so its timed sweep is already gone and a word-safe wrap cannot disturb it.
    // An untouched line still carries its timed display and stays manual-only.
    const edited = String(cue.text ?? '') !== String(cue.ass.plain ?? '');
    if (fx) return 'זהו עיצוב של שיר או קריוקי. פיצול עלול לשנות את התצוגה המתוזמנת.';
    if ((karaoke || song || explicit || labelledLane) && !edited) return 'זהו עיצוב של שיר או קריוקי. פיצול עלול לשנות את התצוגה המתוזמנת.';
    if (motion || /\\(?:pos|move|org)\s*\(/i.test(raw) || /(?:^|[^a-z])(?:signs?|title|logo|drawing|overlay|art)(?:$|[^a-z])/i.test(style) ||
      String(cue.ass.fields?.[effect] || '').trim() || Number(cue.style?.align || 2) > 3 || Number(cue.style?.rotate || 0) || /\\an[7-9]/i.test(raw)) {
      return 'לכתובית יש מיקום, סיבוב, כותרת או אפקט של ASS. פיצול אוטומטי עלול לשבש את העיצוב.';
    }
    if (edited && (karaoke || song || explicit || labelledLane)) {
      if (qaTimingLocked(cue)) return 'לכתובית יש אפקט או מיקום מיוחד. פצל ידנית כדי לשמור עליהם.';
      if (/[\r\n\t]|(?:^|\s)[-–—](?:\s|$)/u.test(text) || /^[-–—]/u.test(text)) {
        return 'יש כבר חלוקה לשורות או לדוברים. פצל ידנית כדי לשמור על המבנה הקיים.';
      }
      return '';
    }
    const lead = raw.match(/^(?:\{[^}]*\})+/)?.[0] || '';
    // A named style or a static leading emphasis tag applies to the whole
    // dialogue and survives ASS regeneration; all other overrides stay locked.
    const rest = raw.slice(lead.length);
    const tail = rest.match(/(?:\{(?:\\[bius]0)+\})+\s*$/i)?.[0] || '';
    const simpleLead = lead.replace(/[{}\s]|\\(?:[bius][01]|fe-1)(?=\\|[}\s]|$)/gi, '');
    if (simpleLead || /[{}]|\\[nNh]/u.test(rest.slice(0, rest.length - tail.length))) {
      return 'בשורה המקורית יש עיצוב בתוך הטקסט או מעבר שורה. פצל ידנית כדי לא לשנות אותם.';
    }
  }
  if (/[\r\n\t]|(?:^|\s)[-–—](?:\s|$)/u.test(text) || /^[-–—]/u.test(text)) {
    return 'יש כבר חלוקה לשורות או לדוברים. פצל ידנית כדי לשמור על המבנה הקיים.';
  }
  return '';
}

function qaTextProposals(cue, index, visible, glyphs, keptRomaji, scriptHeight) {
  const text = String(cue.text || '');
  const possible = [];
  if (!keptRomaji && !qaProtected(cue) && isHebrewDialogue(visible) && !/[\p{Script=Latin}\p{N}]/u.test(visible)) {
    const proposed = fixHebrewTypography(text);
    if (proposed !== text && proposed.trim()) possible.push({ kind: 'punctuation', proposed });
  }
  let widthReason = '';
  if (glyphs.maxLine > QA_LINE_LIMIT) {
    widthReason = qaWidthReason(cue, visible, keptRomaji, scriptHeight);
    if (!widthReason) {
      const proposed = qaLineWrap(text);
      if (proposed !== text) possible.push({ kind: 'width', proposed });
      else widthReason = `לא נמצא רווח שאפשר לפצל בו לשתי שורות של עד ${QA_LINE_LIMIT} תווים בלי לשנות מילים.`;
    }
  }
  return { widthReason, proposals: possible.map((p) => ({ ...p, text, cueId: cue.id, index, start: cue.start, oldEnd: cue.end })) };
}

export function analyzeSubtitlesQa(cues, { genre = 'natural', scriptHeight, glossary = '' } = {}) {
  const issues = [];
  let maxCps = 0, maxCpsCue = null, untranslated = 0, overlaps = 0, mixedLanguage = 0, glossaryMismatch = 0;
  const terms = compileQaGlossary(glossary);
  const sorted = (Array.isArray(cues) ? cues : []).slice().sort((a, b) => a.start - b.start);
  const preservedRomaji = findPreservedRomaji(sorted, { scriptHeight });
  const positions = sorted.map(subtitlePositionGroup);
  const { incoming, outgoing } = qaOverlapScan(sorted);
  const overlapPlans = qaOverlapProposals(sorted, outgoing, preservedRomaji, { genre });
  const proposals = overlapPlans.fixes.slice();
  sorted.forEach((cue, i) => {
    const dur = Math.max(0, cue.end - cue.start);
    const txt = (cue.text || '').trim();
    const glyphs = cueReadingMetrics(txt, dur, genre);
    const { cps, maxCps: readingLimit, lines, maxLine } = glyphs;
    const keptRomaji = !isHebrewDialogue(txt) && preservedRomaji.has(cue);
    if (!keptRomaji && cps > maxCps) { maxCps = cps; maxCpsCue = cue.id; }
    const visible = qaVisible(txt), dialogue = qaWithoutLiterals(visible);
    const findings = [];
    const add = (kind, label, details = {}) => findings.push({ kind, label, ...details });
    if (!txt) {
      // Only a truly inert row may be deleted: no stored text, no source text at
      // all, no ASS override tags and no effect that could drive timing, karaoke,
      // drawings or FX. Anything else stays manual with the exact reason, so a
      // rendered drawing, a tag-only helper or a symbols row is never disposable
      // just because its text is empty.
      const originalVisible = String(cue.original || cue.ass?.plain || '').trim();
      const rawAss = cue.ass?.raw || '';
      const effectCol = cue.ass?.columns?.findIndex((col) => String(col).trim().toLowerCase() === 'effect') ?? -1;
      const hasEffect = Boolean(String(cue.ass?.fields?.[effectCol] || '').trim());
      if (!originalVisible && !rawAss.trim() && !hasEffect && !preservedRomaji.has(cue)) {
        proposals.push({ kind: 'empty', cueId: cue.id, index: i, start: cue.start, oldEnd: cue.end, text: '', delete: true });
        add('empty', 'שורה ריקה');
      } else if (!originalVisible) {
        add('empty', 'שורה ריקה', { manualReason: 'לשורה אין טקסט, אבל יש לה תגי עיצוב או אפקט של ASS שעשויים להשפיע על התצוגה או על התזמון. בדוק בעורך ומחק ידנית רק אם ברור שהיא מיותרת.' });
      } else {
        add('empty', 'שורה ריקה', { manualReason: 'בשורה נשמר טקסט מקור, ולכן אין מחיקה בטוחה. תרגם את השורה עם AI או מלא את התרגום ידנית. אם זו שורה עיצובית ריקה בכוונה, אין צורך לפעול.' });
      }
    }
    else if (!keptRomaji && !isHebrewLetter(visible) && looksUntranslatedEnglish(dialogue)) {
      untranslated++;
      add('untranslated', isUnchangedTranslation(cue) ? 'הטקסט עדיין זהה למקור האנגלי' : 'טרם תורגמה לעברית');
    }
    if (!preservedRomaji.has(cue) && !/\{[^}]*\\p[1-9]\d*[^}]*\}/i.test(cue.ass?.raw || txt)) {
      const residual = qaMixedLatin(visible, dialogue);
      if (residual.length) {
        mixedLanguage++;
        const examples = residual.slice(0, 4).map((word) => `\u2068${word.slice(0, 32)}\u2069`);
        add('mixed', `אותיות לטיניות לצד עברית: ${examples.join(', ')}${residual.length > 4 ? ' ועוד' : ''}`);
      }
      if (terms.length && isHebrewLetter(visible) && cue.original && cue.original.trim() !== txt) {
        const source = qaWithoutLiterals(qaVisible(cue.original), true), saved = qaSpelling(visible);
        const absent = terms.filter((term) => term.original.test(source) && !term.expected.some((re) => re.test(saved)));
        if (absent.length) {
          glossaryMismatch++;
          const examples = absent.slice(0, 3).map(({source, spellings}) => `\u2068${source}\u2069: ${spellings.slice(0, 3).map((value) => `\u2068${value.slice(0, 48)}\u2069`).join(' / ')}`);
          add('glossary', `לפי המילון כדאי לבדוק: ${examples.join('; ')}${absent.length > 3 ? ' ועוד' : ''}`);
        }
      }
    }
    if (!keptRomaji && cps > readingLimit) add('speed', `קריאה מהירה (${cps.toFixed(1)} תווים לשנייה; יעד ${readingLimit})`, {
      readingLimit, suggestedDuration: Math.ceil((cps * Math.max(.01, dur) / readingLimit) * 100 - 1e-9) / 100
    });
    if (!keptRomaji && dur < QA_MIN_DURATION - 1e-9) add('short', `משך קצר מדי (${dur.toFixed(2)} שנ׳)`);
    if (!keptRomaji && dur > QA_MAX_DURATION + 1e-9) add('long', `משך ארוך מדי (${dur.toFixed(1)} שנ׳)`);
    if (!keptRomaji && lines > QA_LINE_COUNT) add('lines', `יותר מ-${QA_LINE_COUNT} שורות (${lines})`);
    const textPlan = qaTextProposals(cue, i, visible, glyphs, keptRomaji, scriptHeight);
    if (!keptRomaji && maxLine > QA_LINE_LIMIT) add('width', `שורה ארוכה מ-${QA_LINE_LIMIT} תווים (${maxLine})`, { manualReason: textPlan.widthReason });
    if (!preservedRomaji.has(cue) && isHebrewDialogue(txt) && fixHebrewTypography(cue.text) !== cue.text) add('punctuation', 'כדאי לבדוק רווחים או מיקום פיסוק');
    if (incoming[i].length) overlaps++;
    for (const { earlier, seconds } of incoming[i]) {
      add('overlap', `חפיפת זמן באותו אזור עם שורה #${earlier + 1} (${seconds.toFixed(2)} שנ׳)`, {
        withId: sorted[earlier].id, withIndex: earlier, withEnd: sorted[earlier].end, seconds
      });
    }
    // Room for a safe extension: no same-region cue may start before the target
    // end (keeping the usual 0.04s safety gap), and the result stays under the
    // maximum duration. Otherwise the finding stays manual with the reason.
    const gapAfter = (target) => {
      if (!(target > cue.end + 1e-9) || target - cue.start > QA_MAX_DURATION + 1e-9) return false;
      for (let j = i + 1; j < sorted.length && sorted[j].start < target + 0.04 - 1e-9; j++) {
        if (positions[j] !== positions[i] || isIntentionalOverlap(cue, sorted[j])) continue;
        if (target > sorted[j].start - 0.04 + 1e-9) return false;
      }
      return true;
    };
    const fastFinding = findings.find((f) => f.kind === 'speed');
    const shortFinding = findings.find((f) => f.kind === 'short');
    if ((fastFinding || shortFinding) && !preservedRomaji.has(cue) && !qaTimingLocked(cue) && positions[i] !== 'top') {
      const speedEnd = fastFinding ? Math.round((cue.start + fastFinding.suggestedDuration) * 1000) / 1000 : 0;
      const shortEnd = shortFinding ? Math.round((cue.start + QA_MIN_DURATION) * 1000) / 1000 : 0;
      // One timing proposal per cue: the reading-target extension also covers the minimum.
      if (speedEnd && gapAfter(speedEnd)) proposals.push({ kind: 'speed', cueId: cue.id, index: i, start: cue.start, oldEnd: cue.end, newEnd: speedEnd, text: txt });
      else if (shortEnd && gapAfter(shortEnd)) {
        proposals.push({ kind: 'short', cueId: cue.id, index: i, start: cue.start, oldEnd: cue.end, newEnd: shortEnd, text: txt });
        if (fastFinding) fastFinding.manualReason = 'אין מספיק זמן פנוי להארכה מלאה ליעד הקריאה. אפשר לקצר את הניסוח או לערוך את התזמון ידנית.';
      } else {
        if (fastFinding) fastFinding.manualReason = 'אין מספיק זמן פנוי לפני הכתובית הבאה באותו אזור, או שההארכה חורגת מהמשך המרבי. אפשר לקצר את הניסוח או לערוך את התזמון ידנית.';
        if (shortFinding) shortFinding.manualReason = 'אין מספיק זמן פנוי לפני הכתובית הבאה באותו אזור. אפשר לערוך את התזמון ידנית.';
      }
    } else {
      const protectedReason = 'לכתובית יש מיקום, אפקט או אנימציה של ASS, או שהיא בחלק העליון של המסך. שינוי תזמון נעשה ידנית בלבד.';
      if (fastFinding) fastFinding.manualReason = protectedReason;
      else if (shortFinding && (preservedRomaji.has(cue) || qaTimingLocked(cue) || positions[i] === 'top')) shortFinding.manualReason = protectedReason;
    }
    proposals.push(...textPlan.proposals);
    if (findings.length) issues.push({ index: i, cueId: cue.id, start: cue.start, end: cue.end,
      duration: dur, text: txt, original: cue.original || '', cps: Number(cps.toFixed(1)), findings, reasons: findings.map((f) => f.label) });
  });
  return { total: sorted.length, untranslated, overlaps, mixedLanguage, glossaryMismatch, maxCps: Number(maxCps.toFixed(1)),
    maxCpsCue, issueCount: issues.length, issues, proposals, manualOverlapPairs: overlapPlans.preserved.length };
}

// =========================================================================
// 🔬 קורא מהיר לרצועות קבצי MKV בגודל בלתי מוגבל (EBML Binary Header Reader)
// קורא רק 2MB מהדיסק באמצעות file.slice() — עובד תוך <20ms גם על קבצי 50GB!
// =========================================================================
function readVint(u8, pos, keepMarker = false) {
  if (pos >= u8.length) return null;
  const first = u8[pos];
  if (first === 0) return null;
  let len = 1;
  let mask = 0x80;
  while (len <= 8 && (first & mask) === 0) { len++; mask >>= 1; }
  if (len > 8 || pos + len > u8.length) return null;
  let val = keepMarker ? first : (first & (mask - 1));
  for (let i = 1; i < len; i++) val = val * 256 + u8[pos + i];
  return { val, len };
}

function parseTrackEntries(u8, start, end) {
  const tracks = [];
  let p = start;
  const dec = new TextDecoder("utf-8");

  while (p < end) {
    const id = readVint(u8, p, true);
    if (!id) break;
    p += id.len;
    const sz = readVint(u8, p, false);
    if (!sz) break;
    p += sz.len;
    const entryEnd = Math.min(end, p + sz.val);

    if (id.val === 0xAE) { // TrackEntry
      const tr = { number: tracks.length + 1, type: 0, lang: "und", name: "", codec: "", isDefault: true, isForced: false };
      let ep = p;
      while (ep < entryEnd) {
        const cid = readVint(u8, ep, true);
        if (!cid) break;
        ep += cid.len;
        const csz = readVint(u8, ep, false);
        if (!csz) break;
        ep += csz.len;
        const cEnd = Math.min(entryEnd, ep + csz.val);

        const readUint = () => {
          let v = 0;
          for (let i = ep; i < cEnd; i++) v = v * 256 + u8[i];
          return v;
        };
        if (cid.val === 0xD7) tr.number = readUint();
        else if (cid.val === 0x83) tr.type = readUint(); // 1=video, 2=audio, 17=subtitle
        else if (cid.val === 0x88) tr.isDefault = readUint() !== 0;
        else if (cid.val === 0x55AA) tr.isForced = readUint() !== 0;
        else if (cid.val === 0x22B59C) tr.lang = dec.decode(u8.subarray(ep, cEnd)).replace(/\0/g, "").trim() || tr.lang;
        else if (cid.val === 0x22B59D) tr.langIetf = dec.decode(u8.subarray(ep, cEnd)).replace(/\0/g, "").trim();
        else if (cid.val === 0x536E) tr.name = dec.decode(u8.subarray(ep, cEnd)).replace(/\0/g, "").trim();
        else if (cid.val === 0x86) tr.codec = dec.decode(u8.subarray(ep, cEnd)).replace(/\0/g, "").trim();
        ep = cEnd;
      }
      if (tr.type === 1 || tr.type === 2 || tr.type === 17) tracks.push({ ...tr, lang: tr.langIetf || tr.lang });
    }
    p = entryEnd;
  }
  return tracks;
}

function findTracksInBuffer(u8) {
  for (let i = 0; i < u8.length - 12; i++) {
    if (u8[i] === 0x16 && u8[i + 1] === 0x54 && u8[i + 2] === 0xAE && u8[i + 3] === 0x6B) {
      const sz = readVint(u8, i + 4, false);
      if (!sz) continue;
      const bodyStart = i + 4 + sz.len;
      const bodyEnd = Math.min(u8.length, bodyStart + sz.val);
      const tracks = parseTrackEntries(u8, bodyStart, bodyEnd);
      if (tracks.length) return tracks;
    }
  }
  return [];
}

export async function inspectMkvTracks(file) {
  if (!file) return [];
  try {
    const headLen = Math.min(file.size, 2621440);
    const headBuf = new Uint8Array(await file.slice(0, headLen).arrayBuffer());
    // בדיקת חתימת EBML (MKV/WebM)
    if (headBuf[0] !== 0x1A || headBuf[1] !== 0x45 || headBuf[2] !== 0xDF || headBuf[3] !== 0xA3) return [];

    const headTracks = findTracksInBuffer(headBuf);
    if (headTracks.length) return headTracks;

    // אם קובץ ה-MKV שומר את טבלת הרצועות בסופו — סורק גם את 2MB האחרונים (ללא קריאת הווידאו ל-RAM)
    if (file.size > headLen) {
      const tailStart = Math.max(headLen, file.size - 2097152);
      const tailBuf = new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer());
      return findTracksInBuffer(tailBuf);
    }
    return [];
  } catch {
    return [];
  }
}
