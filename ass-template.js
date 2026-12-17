// ASS-only typography. Model output stays plain, logical Hebrew.
const STANDARD = /^(?:default|main|dialogue|speech|spoken|normal|standard|italic|italics|alt|top|bottom|dialog|english|hebrew|substudio_added_7d39)(?:[ _-]*(?:dialogue|alt|top|bottom|2|3))?$/i;
export const isSpokenAssStyle = (value = '') => !String(value).trim() || STANDARD.test(String(value).trim());
const DEFAULT_ASS = ['Default','Narkisim','66','&H00FFFFFF','&H000000FF','&H00000000','&H00000000','-1','0','0','0','100','100','0','0','1','3','0','2','60','60','69','1'];
const APRIL_KEYS = 'name,fontname,fontsize,primarycolour,secondarycolour,outlinecolour,backcolour,bold,italic,underline,strikeout,scalex,scaley,spacing,angle,borderstyle,outline,shadow,alignment,marginl,marginr,marginv,encoding'.split(',');
export const assTemplateMode = (mode) => ['april','may','source','custom'].includes(mode) ? mode : 'source';
export function applyAssTypography(header, mode, defaultColumns, { originalStyles = new Set(), sharedStyles = new Set(), aliases = new Map(), preservePalette = false } = {}) {
  if (mode === 'source' || mode === 'custom') return header;
  return header.replace(/^\[V4\+? Styles\][\s\S]*?(?=^\[|(?![\s\S]))/gim, (block) => {
    let columns = defaultColumns.map(k => k.toLowerCase());
    const names = new Set();
    const originalAliases = [];
    const updated = block.replace(/^(Format:|Style:)([^\r\n]*)/gim, (line, type, rest) => {
      if (/^format/i.test(type)) {
        columns = rest.split(',').map(s => s.trim().toLowerCase());
        return line;
      }
      const cells = rest.split(',');
      if (cells.length !== columns.length || !['name','fontname','fontsize'].every(k => columns.includes(k))) return line;
      const name = cells[columns.indexOf('name')].trim();
      const key = name.toLowerCase();
      names.add(key);
      if (originalStyles.has(key)) {
        if (!sharedStyles.has(key)) return line;
        const alias = `SubStudioOriginal_${name}`;
        const original = cells.slice();
        original[columns.indexOf("name")] = ` ${alias}`;
        aliases.set(key, alias);
        originalAliases.push(`${type}${original.join(",")}`);
      }
      const recolor = (k, v) => {
        const at = columns.indexOf(k);
        if (at >= 0) cells[at] = cells[at].replace(/\S(?:.*?\S)?(?=\s*$)/, () => v).replace(/^\s*$/, v);
      };
      if (mode === 'april' && ['default','main'].includes(key)) {
        const values = aprilStyle(name, key === 'main');
        for (const k of Object.keys(values)) if (k !== 'name' && (!preservePalette || !/colou?r|alpha/i.test(k))) recolor(k, values[k]);
      }
      recolor('fontname','Narkisim');
      if (mode === 'may') recolor('fontsize', isSpokenAssStyle(name) ? '66' : '75');
      if (mode === 'april') { recolor('bold','-1'); recolor('outline','3'); }
      return `${type}${cells.join(',')}`;
    });
    const withOriginals = originalAliases.length ? `${updated.trimEnd()}\n${originalAliases.join("\n")}\n\n` : updated;
    if (mode !== 'april' || !columns.includes('fontsize')) return withOriginals;
    const missing = ['Default','Main'].filter(name => !names.has(name.toLowerCase())).map(name => {
      const style = aprilStyle(name, name === 'Main');
      return `Style: ${columns.map(k => style[k] ?? '0').join(',')}`;
    });
    return missing.length ? `${withOriginals.trimEnd()}\n${missing.join('\n')}\n\n` : withOriginals;
  });
}
function aprilStyle(name, main) {
  const style = Object.fromEntries(APRIL_KEYS.map((key, i) => [key, DEFAULT_ASS[i]]));
  return { ...style, name, fontsize: main ? '75' : '66', marginv: main ? '45' : '69', tertiarycolour: style.outlinecolour, alphalevel: '0' };
}

const DIRECTION_MARKS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const HEBREW = /[\u05D0-\u05EA]/;
// Explicit export for old LTR renderers only. The editor and regular ASS never use this.
export function legacyVisualAssText(text) {
  return String(text).replace(DIRECTION_MARKS,'').split(/(\\[Nn])/g).map((line, j) => {
    if (j % 2 || !HEBREW.test(line.replace(/\{[^}]*\}/g,''))) return line;
    const lead = line.match(/^(?:\{[^}]*\})+/)?.[0] || '';
    const core = line.slice(lead.length).replace(/\{[^}]*\}/g,'').trim().replace(/^[-–]\s*/, '');
    const m = core.match(/(?:([.!?…,:;]+)(["״»”]+)|(["״»”]+)([.!?…,:;]+)|([.!?…,:;]+))$/u);
    const body = m ? core.slice(0,m.index).trimEnd() : core;
    // Keep Latin words/phrases intact, plus decimal, clock and grouped thousands tokens.
    // Only an actual Latin token triggers reordering; numbers alone never do.
    const ascii = /[A-Za-z][A-Za-z0-9]*(?:[._:/+-][A-Za-z0-9]+)*(?:\s+[A-Za-z][A-Za-z0-9]*(?:[._:/+-][A-Za-z0-9]+)*)*/g;
    const parts = [];
    let from = 0;
    for (const hit of body.matchAll(ascii)) {
      const before = body.slice(from, hit.index);
      const attached = /[\u05D0-\u05EA]-$/.test(before);
      parts.push(attached ? `-${before.slice(0,-1)}` : before);
      parts.push(hit[0]);
      from = hit.index + hit[0].length;
    }
    parts.push(body.slice(from));
    const reordered = parts.reverse().reduce((acc, v) => {
      v = v.trim();
      return !acc ? v : !v ? acc : v.startsWith('-') ? `${acc}${v}` : `${acc} ${v}`;
    }, '');
    const punctuation = m ? (m[1] ? (m[1] === '.' || m[1] === ',' ? m[1] + m[2] : m[2] + rotateTerminal(m[1])) : m[4] ? rotateTerminal(m[4]) + m[3] : rotateTerminal(m[5])) : '';
    return `${lead}${punctuation}${reordered}`;
  }).join('').replace(/[ \t]*(\\[Nn])[ \t]*/g, (_, sep) => ` ${sep} `);
}
const rotateTerminal = (s) => /^[!?]{2,}$/.test(s) ? [...s].reverse().join('') : s;
