// Source-name fidelity and Hebrew gender guidance: node tests/source-fidelity.mjs
// No real network requests. Synthetic responses only. No credentials or real inference.
// Mocked-model limitation: these checks prove what the app sends, rejects, retries
// and saves given fixed model replies. They cannot prove a live model will choose
// the right Hebrew; they prove the wrong patterns in the report are now blocked
// before saving, and that the prompts carry the strengthened rules.
import assert from 'node:assert/strict';
import { parseAssDocument } from '../subtitle-engine.js';
import {
  translateCueBatch, prepareTranslationScene,
  DEFAULT_AI_CUSTOM_INSTRUCTIONS, LEGACY_AI_INSTRUCTIONS, migrateAiInstructions,
  sourceNameCandidates, glossaryNameMap, latinSkeleton, hebrewTokenSkeleton, skeletonSimilarity, validateNameFidelity
} from '../translator-engine.js';
import { catalogs, urls, safeKey } from './fixtures.mjs';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k), setItem: (k, v) => mem.set(k, v) };

// --- Transliteration skeletons: טאקרו matches Takeru, מאסאטו does not ---
assert.equal(latinSkeleton('Takeru'), 'TKR');
assert.equal(hebrewTokenSkeleton('טאקרו'), 'TKR');
assert.equal(hebrewTokenSkeleton('מאסאטו'), 'MST');
assert(skeletonSimilarity('TKR', 'TKR') >= 0.6);
assert(skeletonSimilarity('TKR', 'MST') < 0.6);
assert.equal(latinSkeleton('Maken'), 'MKN');
assert.equal(hebrewTokenSkeleton('מאקו'), 'MK');
assert(skeletonSimilarity('MKN', 'MK') >= 0.6);
assert.equal(latinSkeleton('Wise'), 'PS');
assert.equal(hebrewTokenSkeleton('ווייז'), 'PS');

// --- Source name candidates ---
const shotLine = 'Takeru-sama, you have to be patient until your Maken is found.';
assert.deepEqual(sourceNameCandidates(shotLine), [{ name: 'Takeru', honorific: 'sama' }, { name: 'Maken', honorific: '' }]);
assert.deepEqual(sourceNameCandidates('Captain Aster left the Lantern Gate.').map((c) => c.name), ['Captain Aster', 'Lantern Gate']);
assert.deepEqual(sourceNameCandidates('He left. Maybe he did.'), [], 'sentence-initial capitals are not names');
assert.deepEqual(sourceNameCandidates('my Mom said the RPG party left'), [], 'kinship terms and acronyms are not names');
assert.deepEqual(sourceNameCandidates('A separate ordinary sentence number 0 is ending.'), []);

// --- Glossary / instructions mapping parse ---
const map = glossaryNameMap("Mom/Mother = אמא, Masato = מאסאטו; Wise = ווייז (נקבה)\nChoom = צ'ום / אחי (סלנג)\nDawn Gate = שער עלות השחר\nskill = יכולת and buff = באף");
assert(map.get('mom').spellings.includes('אמא'));
assert(map.get('mother').spellings.includes('אמא'));
assert(map.get('masato').spellings.includes('מאסאטו'));
assert(map.get('wise').spellings.includes('ווייז'));
assert.deepEqual(map.get('choom').spellings, ["צ'ום", 'אחי']);
assert(map.get('dawn gate').spellings.includes('שער עלות השחר'));
assert(map.get('skill').spellings.includes('יכולת'));
assert(map.get('buff').spellings.includes('באף'));

// --- Validation: the screenshot case and its neighbors ---
const items = [{ i: 0, en: shotLine }];
const badRow = { i: 0, he: 'מאסאטו-סאמה, צריך להתאזר בסבלנות עד שהמאקו שלך יימצא.' };
const goodRow = { i: 0, he: 'טאקרו-סאמה, צריך להתאזר בסבלנות עד שהמאקו שלך יימצא.' };
assert.deepEqual(validateNameFidelity(items, [badRow], {}).map((p) => [p.kind, p.source]), [['dropped_name', 'Takeru']]);
assert.deepEqual(validateNameFidelity(items, [goodRow], {}), []);
assert.deepEqual(validateNameFidelity(items, [{ i: 0, he: 'טאקרו, צריך להתאזר בסבלנות עד שהמאקו שלך יימצא.' }], {}).map((p) => p.kind), ['dropped_honorific']);
assert.equal(validateNameFidelity(items, [{ i: 0, he: 'טקרו-סאמה, צריך להתאזר בסבלנות עד שהמאקו שלך יימצא.' }], { glossary: 'Takeru = טאקרו' })[0].kind, 'dropped_name', 'glossary spelling wins over another transliteration');
assert.deepEqual(validateNameFidelity(items, [badRow], { glossary: 'Masato = מאסאטו' }).map((p) => p.kind), ['foreign_name', 'dropped_name'], 'a stale glossary name must not override the explicit source');
assert.deepEqual(validateNameFidelity(items, [goodRow], { glossary: 'Masato = מאסאטו' }), [], 'a stale glossary entry alone does not block a faithful row');
assert.deepEqual(validateNameFidelity([{ i: 0, en: 'My brother is waiting.' }], [{ i: 0, he: 'אחי מחכה.' }], { glossary: "Choom = צ'ום / אחי (סלנג)" }), [], 'a short common Hebrew word is never treated as a foreign name');

// --- Default guidance: no other project's cast, generic rules instead ---
assert(!/Masato|Mamako|Medhi|Wise|מאסאטו|מאמאקו|מדהי|ווייז|Shirase/.test(DEFAULT_AI_CUSTOM_INSTRUCTIONS));
assert.match(DEFAULT_AI_CUSTOM_INSTRUCTIONS, /Never replace a name that appears in the source line/);
assert.match(DEFAULT_AI_CUSTOM_INSTRUCTIONS, /prefer natural Hebrew wording that avoids asserting it over guessing/);
assert.match(DEFAULT_AI_CUSTOM_INSTRUCTIONS, /a name or honorific alone is not evidence of gender or number/);
assert.match(DEFAULT_AI_CUSTOM_INSTRUCTIONS, /preserve Japanese honorifics with a hyphen/);
// Legacy defaults migrate; user-edited text is preserved untouched.
assert.equal(LEGACY_AI_INSTRUCTIONS.length, 4);
assert(LEGACY_AI_INSTRUCTIONS.every((v) => migrateAiInstructions(v) === DEFAULT_AI_CUSTOM_INSTRUCTIONS));
assert(LEGACY_AI_INSTRUCTIONS.some((v) => /Masato/.test(v)), 'the shipped 1.8.13 default is one of the migrated values');
assert.equal(migrateAiInstructions(undefined), DEFAULT_AI_CUSTOM_INSTRUCTIONS);
const custom = 'Keep my own wording, with Masato = מאסאטו for my other project.';
assert.equal(migrateAiInstructions(custom), custom);

// --- Mocked provider routes (ModelScope + Classic), no live calls ---
const primary = 'Qwen/Qwen3.8-27B';
const catalogData = catalogs({ modelscope: [primary], pollinations: [], ovh: [], classic: ['openai-fast'] });
const posts = [];
let chatReply = () => ({ choices: [{ message: { content: '[{"i":0,"he":"שורה קצרה."}]' } }] });
globalThis.fetch = async (url, init) => {
  if (catalogData[url]) return Response.json(catalogData[url]);
  if (url === urls.pollKey) return Response.json(safeKey);
  assert([urls.modelScopeChat, urls.classicChat].includes(url), `unexpected URL ${url}`);
  posts.push({ url, body: JSON.parse(init.body) });
  return Response.json(chatReply());
};
const shotItems = [{ i: 0, en: shotLine, dur: 3 }];
const msConfig = { provider: 'modelscope', model: primary, key: 'fixture-credential' };

// Contaminated first reply, faithful corrective retry: the fixed row is what returns.
let round = 0;
chatReply = () => ({ choices: [{ message: { content: JSON.stringify([++round === 1 ? badRow : goodRow]) } }] });
posts.length = 0;
const fixed = await translateCueBatch({ items: shotItems, config: msConfig });
assert.equal(fixed[0].he, goodRow.he);
assert.equal(posts.length, 2, 'one corrective retry on the same model');
assert.match(posts[1].body.messages[0].content, /broke translation quality rules/);
assert.match(posts[1].body.messages[0].content, /Takeru/);

// Persistent name problem: after one bounded corrective retry of only that
// line, the batch is accepted best-effort with a warning instead of being
// wholly discarded (the 1.8.47 "Nya" failure discarded 35 lines for one name).
round = 0;
chatReply = () => ({ choices: [{ message: { content: JSON.stringify([badRow]) } }] });
posts.length = 0;
const nameWarnings = [];
const bestEffort = await translateCueBatch({ items: shotItems, config: msConfig,
  opts: { onQualityWarning: (problems) => nameWarnings.push(...problems) } });
assert.equal(bestEffort.length, 1);
assert(nameWarnings.some((prob) => prob.kind === 'dropped_name'), 'problem reported, not hidden');
assert.equal(posts.length, 2, 'initial attempt plus one bounded corrective retry');

// Classic without a paced retry callback reports the violation without a second send.
const classicConfig = { provider: 'classic', model: 'openai-fast', key: '' };
posts.length = 0;
const classicBest = await translateCueBatch({ items: shotItems, config: classicConfig });
assert.equal(classicBest.length, 1, 'Classic accepts best-effort instead of discarding');
assert.equal(posts.length, 1, 'the anonymous Classic window is never doubled');
// With the paced callback the corrective retry runs after it.
let paced = 0;
chatReply = () => ({ choices: [{ message: { content: JSON.stringify([++round === 2 ? badRow : goodRow]) } }] });
round = 1;
posts.length = 0;
const pacedFix = await translateCueBatch({ items: shotItems, config: classicConfig, opts: { beforeCorrectiveRetry: async () => { paced++; } } });
assert.equal(pacedFix[0].he, goodRow.he);
assert.equal(paced, 1);
assert.equal(posts.length, 2);

// The escape hatch keeps the raw model reply when a caller opts out explicitly.
chatReply = () => ({ choices: [{ message: { content: JSON.stringify([badRow]) } }] });
const raw = await translateCueBatch({ items: shotItems, config: msConfig, opts: { validateSource: false } });
assert.equal(raw[0].he, badRow.he);

// --- The shipped prompts carry the strengthened rules (batch and one-shot share the builder) ---
chatReply = () => ({ choices: [{ message: { content: '[{"i":0,"he":"שורה קצרה."}]' } }] });
posts.length = 0;
await translateCueBatch({ items: [{ i: 0, en: 'A short line.', dur: 2 }], config: msConfig });
const sys = posts.at(-1).body.messages[0].content;
assert.match(sys, /never use it in a line whose source does not contain it/);
assert.match(sys, /never drop or replace a name the source line contains/);
assert.match(sys, /prefer natural Hebrew that does not assert an unknown gender or number whenever the Hebrew stays natural, rather than guessing/);
assert.match(sys, /explicit glossary first/);

// --- Gender evidence: clear speaker vs addressee, ambiguous lines carry no guesses ---
const header = `[Script Info]
ScriptType: v4.00+
PlayResY: 720
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,44,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,0,2,20,20,20,1
[Events]
Format: Layer,Start,End,Style,Actor,MarginL,MarginR,MarginV,Effect,Text
`;
// Distant evidence (beyond the nearby-context window) reaches character_context.
const genderAss = String.raw`Dialogue: 0,0:00:01.00,0:00:03.00,Default,Mira,0,0,0,,I saw Captain Arlen. He guarded the Dawn Gate.
Dialogue: 0,0:00:04.00,0:00:06.00,Default,Mira,0,0,0,,I am the older sister in this family.
Dialogue: 0,0:00:07.00,0:00:09.00,Default,Mira,0,0,0,,Aster hugged his aunt yesterday.
Dialogue: 0,0:01:00.00,0:01:02.00,Default,Mira,0,0,0,,You should wait here, Aster.`;
const genderDoc = parseAssDocument(header + genderAss);
const gscene = prepareTranslationScene(genderDoc.cues, [3], { genre: 'natural', scriptHeight: 720 });
// Clear first-person relationship evidence for the speaker, and third-person
// pronoun evidence for the addressed character, reach the model as raw source.
assert(gscene.characters.some((row) => row.speaker === 'Mira' && /older sister/.test(row.en)), 'speaker self-description is evidence');
assert(gscene.characters.some((row) => /Aster hugged his aunt/.test(row.en)), 'the wider kinship lexicon (aunt) counts as evidence');
assert(gscene.characters.every((row) => row.en && typeof row.en === 'string'), 'evidence stays raw source, never an inferred label');
// An ambiguous target line with no gender evidence gets no character context.
const ambAss = String.raw`Dialogue: 0,0:00:01.00,0:00:03.00,Default,Mira,0,0,0,,It is raining again.
Dialogue: 0,0:00:04.00,0:00:06.00,Default,Sora,0,0,0,,Yes, quite a day.
Dialogue: 0,0:01:00.00,0:01:02.00,Default,Mira,0,0,0,,You should wait here.`;
const ambDoc = parseAssDocument(header + ambAss);
const ambScene = prepareTranslationScene(ambDoc.cues, [2], { genre: 'natural', scriptHeight: 720 });
assert.deepEqual(ambScene.characters, [], 'no evidence in source means no gender context is invented');

console.log('PASS source-name fidelity, corrective retry, guidance migration and gender evidence');
