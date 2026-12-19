import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AI_MODELS, DEFAULT_MODEL_ORDER, saveAiSettings, setTabAiCredential, resolveAiConfig,
  loadAiSettings, translateCueBatch, buildTranslationBible, bibleEstablishedNames,
  validateTranslationQuality, GROQ_LOCAL_KEY } from '../translator-engine.js';
import { serializeCloud, parseCloud } from '../cloud-backup.js';
import { captureFirebase, parseFirebase } from '../firebase-backup.js';
import { readProjectBackup } from '../project-backup.js';
import { parseAssDocument } from '../subtitle-engine.js';

// Mocked providers only; synthetic keys. No real keys, no live calls.
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };

// --- Real-file shape: signs/karaoke preserved, dialogue is the target ---
const doc = parseAssDocument(fs.readFileSync(new URL('./fixtures/quality-dialogue.ass', import.meta.url), 'utf8'));
assert.equal(doc.cues.length, 6);
assert(doc.cues.some((c) => c.text.includes('TENBI')), 'sign cue parsed');
assert(doc.cues.some((c) => /Nya/.test(c.text)), 'Nya line present like the real file');

// --- Bible: glossary wins, gender evidenced, identical for every model ---
const pairs = [
  { en: 'Takeru waited. He guarded the Dawn Gate.', he: 'טאקרו חיכה. הוא שמר על שער השחר.' },
  { en: 'Mira smiled. She is my sister.', he: 'מירה חייכה. היא אחותי.' },
];
const bible = buildTranslationBible({ pairs, glossary: 'Takeru = טאקרו (זכר)\nMira = מירה (נקבה)\nDawn Gate = שער השחר' });
const byName = Object.fromEntries(bible.entries.map((e) => [e.source.toLowerCase(), e]));
assert.equal(byName.takeru.hebrew, 'טאקרו');
assert.equal(byName.takeru.gender, 'masculine');
assert.equal(byName.mira.gender, 'feminine');
assert.equal(byName['dawn gate'].hebrew, 'שער השחר');
assert.equal(bibleEstablishedNames(bible).get('takeru').spellings[0], 'טאקרו');

// --- Quality validation units ---
assert(validateTranslationQuality([{ i: 0, en: 'Are you coming?' }], [{ i: 0, he: 'אתה בא.' }], {})
  .some((p) => p.kind === 'punctuation'), 'question force checked');
assert(validateTranslationQuality([{ i: 0, en: 'You should go.' }], [{ i: 0, he: 'את/ה צריך ללכת.' }], {})
  .some((p) => p.kind === 'gender_slash'), 'slash gender checked');
assert.deepEqual(validateTranslationQuality([{ i: 0, en: 'Are you coming?' }], [{ i: 0, he: 'אתה בא?' }], {}), []);

// --- Every routed model receives rules + bible + reference context ---
saveAiSettings({ modelscopeKey: 'fixture-modelscope-key', pollinationsKey: 'sk_fixture_quest_key',
  openrouterKey: 'sk-or-v1-fixture-not-a-real-key', cohereKey: 'fixture-cohere-key', modelOrder: DEFAULT_MODEL_ORDER, crossCloudV182: true });
setTabAiCredential('gemini', 'AQ.synthetic_not_a_key.a947', { confirmFree: true });
setTabAiCredential('groq', 'gsk_synthetic_no_real_key_b684', { confirmFree: true });
const allIds = Object.values(AI_MODELS).flat();
const payloads = [];
let responder = null;
globalThis.fetch = async (url, init = {}) => {
  const target = new URL(url);
  const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers });
  if (target.pathname === '/text/models')
    return json(AI_MODELS.pollinations.map((name) => ({ name, community: false, paid_only: false, category: 'text', input_modalities: ['text'], output_modalities: ['text'], supported_endpoints: ['/v1/chat/completions'] })));
  if (target.pathname.endsWith('/models')) {
    const entry = { architecture: { input_modalities: ['text'], output_modalities: ['text'] }, pricing: { prompt: '0', completion: '0' }, owned_by: 'system', max_completion_tokens: 2000 };
    return json({ data: allIds.map((id) => ({ ...entry, id })) });
  }
  if (target.hostname === 'catalog.endpoints.ai.ovh.net')
    return json(AI_MODELS.ovh.map((id) => ({ id, available: true, category: 'Reasoning LLM', metadata: { usage_information: { rate_limit: { rate_limit_api_anonymous: [{ rate_limit_unit: 'req/m', rate_limit_value: 1 }] } } } })));
  if (target.pathname.endsWith('/account/key')) return json({ valid: true, type: 'secret', questPollenOnly: true, permissions: { account: [] }, byopApp: null });
  if (target.pathname.endsWith('/api/v1/key'))
    return json({ data: { is_free_tier: true, is_management_key: false, is_provisioning_key: false, byok_usage: 0, free_model_daily_requests: { used: 1, limit: 50, remaining: 49 } } });
  const data = JSON.parse(init.body);
  const gemini = target.hostname === 'generativelanguage.googleapis.com';
  const system = gemini ? data.systemInstruction.parts[0].text : data.messages[0].content;
  const payload = JSON.parse(gemini ? data.contents[0].parts[0].text : data.messages[1].content);
  payloads.push({ host: target.hostname, system, payload });
  const reply = responder ? responder(payload, target.hostname) : null;
  if (reply?.status) return json({ error: { message: reply.message || 'mock failure' } }, reply.status);
  const rows = reply?.rows || payload.translate_these_lines.map(({ i }) => ({ i, he: i === 0 ? 'טאקרו, באמת חיכית לי בשער השחר?' : 'ברור שכן, מירה!' }));
  const body = JSON.stringify(rows);
  return json(gemini
    ? { candidates: [{ content: { parts: [{ text: body }] }, finishReason: 'STOP' }] }
    : target.hostname === 'api.cohere.com'
      ? { message: { role: 'assistant', content: [{ type: 'text', text: body }] }, finish_reason: 'COMPLETE' }
      : { choices: [{ finish_reason: 'stop', message: { content: body } }] });
};
const items = [
  { i: 0, en: 'Takeru, did you really wait for me at the Dawn Gate?', dur: 2 },
  { i: 1, en: 'Of course I did, Mira!', dur: 2 },
];
const context = [{ rel: -1, en: 'Mira smiled. She is my sister.', he: 'מירה חייכה. היא אחותי.' }];
const opts = { genre: 'natural', glossary: 'Takeru = טאקרו (זכר)\nMira = מירה (נקבה)',
  translationBible: bible, establishedNames: bibleEstablishedNames(bible), criticPass: true };
let checked = 0;
for (const provider of Object.keys(AI_MODELS).filter((p) => p !== 'classic' && p !== 'local')) {
  for (const model of AI_MODELS[provider]) {
    saveAiSettings({ [`${provider}Model`]: model });
    const before = payloads.length;
    const result = await translateCueBatch({ items, context, opts, config: resolveAiConfig(loadAiSettings(), provider) });
    assert.equal(result.length, 2, `${provider}/${model} 100%`);
    const sent = payloads.slice(before);
    assert(sent.length >= 1);
    for (const { system, payload } of sent) {
      assert.match(system, /GENDER IS CRITICAL/);
      assert.match(system, /PUNCTUATION IS CRITICAL/);
      assert.match(system, /FAITHFULNESS IS CRITICAL/);
      assert.match(system, /NAMES ARE CRITICAL/);
      assert(payload.translation_bible?.some((e) => e.source.toLowerCase() === 'takeru' && e.hebrew === 'טאקרו' && e.gender === 'masculine'),
        `${provider}/${model} bible sent`);
      assert(payload.reference_dialogue?.length, `${provider}/${model} reference context sent`);
    }
    checked++;
  }
}
assert.equal(checked, 36, 'all 36 routed models checked with bible+rules');

// --- His exact failure sequence, then Groq healthy: run reaches 100% ---
const sequence = [
  ['gemini', { status: 503, message: 'timeout-ish unavailable' }],
  ['ovh', { status: 429, message: 'anonymous quota' }],
  ['openrouter', { status: 503, message: 'unavailable' }],
  ['pollinations', { rows: [{ i: 0, he: 'no hebrew here' }, { i: 1, he: 'ברור שכן, מירה!' }] }],
  ['modelscope', { status: 403, message: 'access denied' }],
];
const savedLines = new Map();
for (const [provider, failure] of sequence) {
  responder = () => failure;
  try {
    const rows = await translateCueBatch({ items, context, opts, config: resolveAiConfig(loadAiSettings(), provider) });
    for (const row of rows) savedLines.set(row.i, row.he);
  } catch (err) {
    for (const row of err.partialRows || []) savedLines.set(row.i, row.he);
    assert(err.kind, `${provider} failure classified`);
  }
}
assert(savedLines.size >= 1, 'partial progress saved through the failure chain');
responder = (payload) => ({ rows: payload.translate_these_lines.map(({ i }) =>
  ({ i, he: i === 0 ? 'טאקרו, באמת חיכית לי בשער השחר?' : 'ברור שכן, מירה!' })) });
const remaining = items.filter((item) => !savedLines.has(item.i));
const groqRows = await translateCueBatch({ items: remaining.length ? remaining : items, context, opts,
  config: resolveAiConfig(loadAiSettings(), 'groq') });
for (const row of groqRows) savedLines.set(row.i, row.he);
assert.equal(savedLines.size, 2, 'later approved model completes to 100%');
assert(payloads.at(-1).payload.translation_bible.some((e) => e.hebrew === 'טאקרו'), 'same bible after model switch');

// --- Nya: one name problem never discards the batch ---
let nyaCalls = 0;
responder = (payload) => ({ rows: payload.translate_these_lines.map(({ i }) =>
  ({ i, he: ++nyaCalls === 1 ? 'מיאו, מיאו.' : 'ניה, ניה.' })) });
const nya = await translateCueBatch({ items: [{ i: 0, en: 'Nya, nya.', dur: 2 }], opts:
  { ...opts, glossary: 'Nya = ניה', translationBible: buildTranslationBible({ glossary: 'Nya = ניה' }) },
  config: resolveAiConfig(loadAiSettings(), 'groq') });
assert.equal(nya[0].he, 'ניה, ניה.', 'corrective subset retry fixes the name line');

// --- Persistence: Groq key survives reload; cloud keys default on/off ---
assert(store.has(GROQ_LOCAL_KEY), 'groq key persisted locally');
const reloaded = await import('../translator-engine.js?quality-reload');
assert.equal(reloaded.loadAiSettings().groqKey, 'gsk_synthetic_no_real_key_b684', 'groq key restored after reload');
const snap = { projectId: 'project_quality_a', subFileName: 'ep.ass', expBaseName: 'ep',
  globalStyle: {}, cues: [], assDoc: null, assFonts: [], extraSubTracks: [],
  aiContext: { glossary: 'Takeru = טאקרו', bible }, videoMeta: null, ui: {} };
const settings = { ai: { ...loadAiSettings() }, ass: {}, player: {}, playbackRate: 1 };
const cloudText = serializeCloud(snap, settings, ['groq'], [settings.ai.groqKey]);
const parsedCloud = parseCloud(JSON.parse(cloudText), ['groq']);
assert.equal(parsedCloud.keys.groq[0], settings.ai.groqKey, 'cloud payload carries keys by default');
assert.equal(parsedCloud.project.aiContext.bible.entries.length, bible.entries.length, 'bible syncs with project');
const noKeysText = serializeCloud(snap, { ...settings, ai: { ...settings.ai, syncKeysToCloud: false } }, ['groq'], [settings.ai.groqKey]);
assert(!noKeysText.includes(settings.ai.groqKey), 'toggle off excludes keys from cloud');
const fbText = captureFirebase(snap, settings, ['groq'], [], [], [settings.ai.groqKey]);
assert.equal(parseFirebase(fbText, ['groq']).active.keys.groq[0], settings.ai.groqKey, 'firebase payload carries keys');
const fbNoKeys = captureFirebase(snap, { ...settings, ai: { ...settings.ai, syncKeysToCloud: false } }, ['groq'], [], [], [settings.ai.groqKey]);
assert(!fbNoKeys.includes(settings.ai.groqKey), 'toggle off excludes keys from firebase');
const projectRound = readProjectBackup({ app: 'Meir SubStudio', version: 4, projectId: 'project_quality_a',
  cues: [], aiContext: { bible } });
assert.equal(projectRound.aiContext.bible.entries.length, bible.entries.length, 'bible in project backup');

console.log(`PASS translation quality: bible+gender+punctuation+faithfulness rules to all ${checked} models, failure-sequence partial save then 100%, Nya repair, groq/cloud/firebase key persistence with toggle`);
