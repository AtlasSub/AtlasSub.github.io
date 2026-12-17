// Explicit "Source = עברית" mappings from the project glossary and instructions.
export function glossaryNameMap(...texts) {
  const map = new Map();
  const headRe = /([A-Za-z][A-Za-z0-9' .&/-]{0,60}?)\s*=/g;
  for (const text of texts) {
    const src = String(text || "");
    const heads = [...src.matchAll(headRe)];
    for (let k = 0; k < heads.length; k++) {
      const lhs = heads[k][1].replace(/^(?:(?:and|or|also|never|always)\s+)+/i, ""), from = heads[k].index + heads[k][0].length;
      const lineEnd = src.indexOf("\n", from);
      const to = Math.min(heads[k + 1]?.index ?? Infinity, lineEnd === -1 ? src.length : lineEnd);
      const spellings = src.slice(from, to)
        .replace(/\([^)]*\)|（[^）]*）/g, " ")
        .split(/\s+(?:or|and|או)\s+|\s*\/\s*|[,;]/i)
        .map((s) => s.trim().replace(/^[.\s]+|[.\s]+$/g, ""))
        .filter((s) => /[א-ת]{2}/.test(s) && !/[A-Za-z]/.test(s));
      if (!spellings.length) continue;
      const alts = lhs.split("/").map((s) => s.trim().toLowerCase()).filter((s) => /^[a-z][a-z0-9' .&-]{1,60}$/.test(s));
      for (const alt of alts) {
        const cur = map.get(alt);
        map.set(alt, { display: alt, spellings: [...new Set([...(cur?.spellings || []), ...spellings])] });
      }
    }
  }
  return map;
}
