import { canEditCueAppearance, isPreservedRomaji } from './subtitle-engine.js';
import { isSpokenAssStyle } from './ass-template.js';

const ms = (n) => Math.round(n * 1000) / 1000;
const field = (c, k) => c.ass?.fields?.[c.ass?.columns?.findIndex((name) => name.trim().toLowerCase() === k)] || '';
export function protectedCue(c, kind, scriptHeight) {
  const raw = c.ass?.raw || '';
  if (c.position || c.background || Number(c.style?.align || 2) > 3 || c.style?.rotate) return true;
  if (c.ass && (!isSpokenAssStyle(field(c, 'style') || 'Default') || field(c, 'effect').trim() || isPreservedRomaji(c, {scriptHeight}) ||
    /\\(?:k[oft]?\s*\d|p[1-9]|(?:pos|move|org|i?clip|t|fad|fade)\s*\(|an[7-9]|r[^\\}]*|(?:alpha|[1-4]a)\s*&H)/i.test(raw))) return true;
  if (kind === 'text') return /[{}<>]/.test(c.text || '') || /[{}]/.test(raw);
  if (kind === 'style') return !canEditCueAppearance(c) || /[{}]/.test(raw);
  return false;
}

export function timingTransform(a, b) {
  if (!a || ![a.from, a.to].every(Number.isFinite) || a.from < 0 || a.to < 0) throw new Error('נקודת הסנכרון הראשונה אינה תקינה.');
  if (!b) return (sec) => sec + a.to - a.from;
  if (![b.from, b.to].every(Number.isFinite) || b.from - a.from < .001 || b.to - a.to < .001) throw new Error('הנקודה השנייה צריכה להיות מאוחרת מהראשונה גם בכתוביות וגם בווידאו.');
  const scale = (b.to - a.to) / (b.from - a.from);
  return (sec) => a.to + (sec - a.from) * scale;
}

export function timingPatch(cue, start, end) {
  start = ms(start); end = ms(end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end - start < (cue.ass ? .01 - 1e-8 : .001 - 1e-8) || end > 359999.999) {
    throw new Error('התזמון החדש מחוץ לטווח או שזמן הסיום אינו אחרי ההתחלה. לא הוחל שינוי.');
  }
  return {start, end};
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function textReplacement(find, replacement, insensitive) {
  if (!find) throw new Error('הקלד טקסט לחיפוש.');
  const re = new RegExp(escapeRe(find), insensitive ? 'giu' : 'gu');
  return (c) => String(c.text || '').replace(re, () => replacement);
}

export function copyStyle(c) {
  // Copy the editable style, not authored ASS, placement, background geometry or timing.
  const {bold = false, italic = false, underline = false, color = '', rotate = 0, align = 2} = c.style || {};
  return {bold, italic, underline, color, rotate, align};
}
