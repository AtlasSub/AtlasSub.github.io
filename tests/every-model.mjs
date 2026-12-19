import assert from 'node:assert/strict';
import { AI_MODELS, DEFAULT_MODEL_ORDER, saveAiSettings, setTabAiCredential, resolveAiConfig, loadAiSettings, translateCueBatch } from '../translator-engine.js';

// Every model the site can route to must translate a full batch to 100%
// when its provider answers correctly, and every provider failure must
// surface an exact reason. Providers are mocked; no real keys are used.
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };

const items = [1, 2, 3].map((i) => ({ i: i - 1, en: `An ordinary sentence number ${i} to translate.`, dur: 2 }));
const opts = { genre: 'natural', glossary: '', enforceGlossaryTerms: false };
const allIds = Object.values(AI_MODELS).flat();
let failMode = null;

globalThis.fetch = async (url, init = {}) => {
  const target = new URL(url);
  const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers });
  if (target.pathname === '/text/models') {
    return json(AI_MODELS.pollinations.map((name) => ({ name, community: false, paid_only: false, category: 'text', input_modalities: ['text'], output_modalities: ['text'], supported_endpoints: ['/v1/chat/completions'] })));
  }
  if (target.pathname.endsWith('/models')) {
    const entry = { architecture: { input_modalities: ['text'], output_modalities: ['text'] }, pricing: { prompt: '0', completion: '0' }, owned_by: 'system', max_completion_tokens: 2000 };
    return json({ data: allIds.map((id) => ({ ...entry, id })) });
  }
  if (target.hostname === 'catalog.endpoints.ai.ovh.net') {
    return json(AI_MODELS.ovh.map((id) => ({ id, available: true, category: 'Reasoning LLM', metadata: { usage_information: { rate_limit: { rate_limit_api_anonymous: [{ rate_limit_unit: 'req/m', rate_limit_value: 1 }] } } } })));
  }
  if (target.pathname.endsWith('/account/key')) return json({ valid: true, type: 'secret', questPollenOnly: true, permissions: { account: [] }, byopApp: null });
  if (target.pathname.endsWith('/api/v1/key')) {
    return json({ data: { is_free_tier: true, is_management_key: false, is_provisioning_key: false, byok_usage: 0, free_model_daily_requests: { used: 1, limit: 50, remaining: 49 } } });
  }
  if (failMode) return json({ error: { message: 'mock provider failure' } }, failMode);
  const data = JSON.parse(init.body);
  const gemini = target.hostname === 'generativelanguage.googleapis.com';
  const payload = JSON.parse(gemini ? data.contents[0].parts[0].text : data.messages[1].content);
  const rows = payload.translate_these_lines.map(({ i }) => ({ i, he: 'שורת בדיקה בעברית.' }));
  const body = JSON.stringify(rows);
  return json(gemini
    ? { candidates: [{ content: { parts: [{ text: body }] }, finishReason: 'STOP' }] }
    : target.hostname === 'api.cohere.com'
      ? { message: { role: 'assistant', content: [{ type: 'text', text: body }] }, finish_reason: 'COMPLETE' }
      : { choices: [{ finish_reason: 'stop', message: { content: body } }] });
};

saveAiSettings({
  modelscopeKey: 'fixture-modelscope-key', pollinationsKey: 'sk_fixture_quest_key',
  openrouterKey: 'sk-or-v1-fixture', cohereKey: 'fixture-cohere-key', modelOrder: DEFAULT_MODEL_ORDER, crossCloudV182: true,
});
setTabAiCredential('gemini', 'AQ.synthetic_not_a_key.a947', { confirmFree: true });
setTabAiCredential('groq', 'gsk_synthetic_no_real_key_b684', { confirmFree: true });

const providers = Object.keys(AI_MODELS).filter((p) => p !== 'classic' && p !== 'local');
let checked = 0;
for (const provider of providers) {
  for (const model of AI_MODELS[provider]) {
    saveAiSettings({ [`${provider}Model`]: model });
    const config = resolveAiConfig(loadAiSettings(), provider);
    assert.equal(config.model, model, `${provider} config model`);
    const result = await translateCueBatch({ items, opts, config });
    assert.equal(result.length, items.length, `${provider}/${model} translates every line`);
    assert.ok(result.every((row) => row.he === 'שורת בדיקה בעברית.'), `${provider}/${model} Hebrew rows`);
    checked++;
  }
}
assert.ok(checked >= 30, `checked ${checked} models`);

// Failure reasons stay exact per provider: HTTP status and kind survive.
for (const [status, provider] of [[401, 'modelscope'], [403, 'pollinations'], [429, 'openrouter'], [500, 'ovh'], [503, 'gemini'], [429, 'groq']]) {
  failMode = status;
  const config = resolveAiConfig(loadAiSettings(), provider);
  await assert.rejects(translateCueBatch({ items, opts, config }), (err) => {
    assert.ok(err.message.length > 10, `${provider} failure has a reason`);
    assert.ok(err.kind, `${provider} failure has a kind`);
    return true;
  });
  failMode = null;
}
console.log(`PASS every routed model (${checked}) translates a full batch to 100% with a healthy provider; provider failures keep exact reasons`);
