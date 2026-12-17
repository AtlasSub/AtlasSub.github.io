import assert from 'node:assert/strict';
import { parseAssDocument, exportAssDocument, exportToAss } from '../subtitle-engine.js';
import { readFile } from 'node:fs/promises';
const base = await readFile(new URL('./fixtures/hits.ass', import.meta.url), 'utf8');
const source = base + '\nDialogue: 0,0:00:00.00,0:00:02.00,Default,Test,0,0,0,,{\\fnArial\\frz10}כיתוב{\\rDefault}שלום\n' +
  'Dialogue: 0,0:00:00.00,0:00:02.00,Default,Test,0,0,0,karaoke,{\\k200}kimi no kokoro\n';
const doc = parseAssDocument(source), ids = new Map(doc.cues.map((c, i) => [c, i + 1]));
const options = { typography: 'source', previewIds: ids, previewFont: 'Narkisim' };
const preview = exportAssDocument(doc, doc.cues, {}, options);
assert.ok(preview.includes('{\\fnNarkisim\\frz10}כיתוב{\\rDefault\\fnNarkisim}שלום'));
assert.ok(preview.includes('karaoke,{\\k200}kimi no kokoro'));
assert.match(preview, /Art|\\p1/);
assert.equal(exportAssDocument(doc, doc.cues, {}, { previewFont: 'Narkisim' }), exportAssDocument(doc, doc.cues));
const generated = [{ start: 0.2, end: 1, text: 'שלום' }];
assert.match(exportToAss(generated, {}, { typography: 'may', previewIds: new Map([[generated[0], 1]]), previewFont: 'Heebo' }), /\{\\fnHeebo\}/);
console.log('PASS preview font override, inline resets, karaoke and unchanged ASS export');
