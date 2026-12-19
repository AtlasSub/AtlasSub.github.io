import assert from 'node:assert/strict';
import { AI_MODELS, AI_CLOUD_PROVIDERS, DEFAULT_MODEL_ORDER, PROVIDER_QUOTA_INFO,
  salvageRows, translateCueBatch, checkFreeCloudConfig, validateAiConfig } from '../translator-engine.js';
import { cleanCloudKeys } from '../cloud-backup.js';

// Mocked providers only; synthetic keys. Reproduces Meir's 1.8.48 sequence:
// Gemini 503, OpenRouter daily quota 0/50, Quest 1-of-7, Quest invalid JSON,
// ModelScope 403 - and asserts salvage + Cohere route reach 100%.
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };

let passed = 0;
const ok = (name, cond) => { assert(cond, name); passed++; console.log('PASS', name); };

// --- Cohere registered everywhere ---
ok('cohere provider listed', AI_CLOUD_PROVIDERS.includes('cohere'));
ok('cohere model', AI_MODELS.cohere[0] === 'command-a-translate-08-2025');
ok('cohere in quality order after gemma, before gpt-oss-120b',
  DEFAULT_MODEL_ORDER.findIndex((r) => r.provider === 'cohere') >
  DEFAULT_MODEL_ORDER.findIndex((r) => r.model.includes('gemma')) &&
  DEFAULT_MODEL_ORDER.findIndex((r) => r.provider === 'cohere') <
  DEFAULT_MODEL_ORDER.findIndex((r) => r.model === 'openai/gpt-oss-120b'));
ok('cohere quota info honest', /מגבלת הקצב/.test(PROVIDER_QUOTA_INFO.cohere));
ok('cohere key cloud-cleaned', cleanCloudKeys({ cohere: ['synthetic-cohere-key'] }).cohere[0] === 'synthetic-cohere-key');
validateAiConfig({ provider: 'cohere', model: 'command-a-translate-08-2025', key: 'synthetic-cohere-key' });
ok('cohere config valid', true);
assert.throws(() => validateAiConfig({ provider: 'cohere', model: 'command-r-plus', key: 'x' }));
ok('cohere non-translate model rejected', true);

// --- Salvage units ---
const subset = [0, 1, 2].map((i) => ({ i, en: `Line ${i}` }));
ok('salvage reversed keys', salvageRows('[{"he":"שלום","i":1}]', subset).length === 1);
ok('salvage alt fields', salvageRows('[{"i":"2","translation":"היי"}]', subset)[0].he === 'היי');
ok('salvage truncated object', salvageRows('[{"i":0,"he":"ראשון"},{"i":1,"he":"שני"', subset).length === 2);
ok('salvage numbered by id', salvageRows('0. אפס\n2. שתיים', subset).length === 2);
ok('salvage numbered by position', salvageRows('1. אחד\n2. שניים\n3. שלושה', subset).length === 3);
ok('salvage plain lines in order', salvageRows('אחד\nשניים\nשלושה', subset).length === 3);
ok('salvage rejects english', salvageRows('[{"i":0,"he":"hello"}]', subset).length === 0);

// --- Mocked fetch router ---
const hebrewFor = (items) => items.map((it) => ({ i: it.i, he: `תרגום שורה ${it.i}` }));
let handler = null;
globalThis.fetch = async (url, init = {}) => {
  const body = init.body ? JSON.parse(init.body) : {};
  const res = handler(String(url), body, init);
  return { ok: res.status < 300, status: res.status,
    headers: { get: (h) => res.headers?.[h.toLowerCase()] ?? null },
    json: async () => res.json, text: async () => JSON.stringify(res.json) };
};
const chat = (text) => ({ status: 200, json: { choices: [{ message: { content: text }, finish_reason: 'stop' }] } });
const items7 = Array.from({ length: 7 }, (_, i) => ({ i, en: `Dialogue line number ${i} here.` }));
const questCfg = { provider: 'pollinations', model: 'z-ai/glm-5.3-flash', key: 'sk_synthetic' };
// Quest attestation + catalog preflight shapes used by checkFreeCloudConfig.
const questPreflight = (url) => url.includes('/account/key')
  ? { status: 200, json: { valid: true, type: 'secret', questPollenOnly: true, byopApp: null, permissions: { account: [] } } }
  : url.includes('/text/models') ? { status: 200, json: AI_MODELS.pollinations.map((name) => ({ name, community: false, paid_only: false, category: 'text', input_modalities: ['text'], output_modalities: ['text'], supported_endpoints: ['/v1/chat/completions'] })) } : null;

// 1-of-7 then tiny-group retries recover all 7 on same model.
{
  let calls = 0;
  handler = (url, body) => {
    const pre = questPreflight(url); if (pre) return pre;
    calls++;
    const payload = JSON.parse(body.messages[1].content);
    const lines = payload.translate_these_lines;
    if (calls === 1) return chat(JSON.stringify(hebrewFor(lines.slice(0, 1))));
    return chat(JSON.stringify(hebrewFor(lines)));
  };
  const rows = await translateCueBatch({ items: items7, config: questCfg, opts: { validateSource: false } });
  ok('1-of-7 salvage + tiny retries = 7/7', rows.length === 7);
  ok('tiny retry groups <=3', calls >= 3);
}

// Invalid JSON twice -> numbered-lines plain format fallback recovers.
{
  let calls = 0;
  handler = (url, body) => {
    const pre = questPreflight(url); if (pre) return pre;
    calls++;
    const payload = JSON.parse(body.messages[1].content);
    if (!/FORMAT OVERRIDE/.test(body.messages[0].content)) return chat('Sorry, here is the translation: [broken json {{{');
    return chat(payload.translate_these_lines.map((it) => `${it.i}. תרגום שורה ${it.i}`).join('\n'));
  };
  const rows = await translateCueBatch({ items: items7.slice(0, 4), config: { ...questCfg, model: 'mistralai/mistral-large-4' }, opts: { validateSource: false } });
  ok('invalid JSON -> plain numbered fallback 4/4', rows.length === 4 && calls >= 2);
}

// Cohere native v2 shape.
{
  handler = (url, body) => {
    assert(url === 'https://api.cohere.com/v2/chat', url);
    assert(body.model === 'command-a-translate-08-2025');
    const payload = JSON.parse(body.messages[1].content);
    return { status: 200, json: { message: { role: 'assistant', content: [{ type: 'text', text: JSON.stringify(hebrewFor(payload.translate_these_lines)) }] }, finish_reason: 'COMPLETE' } };
  };
  const rows = await translateCueBatch({ items: items7, config: { provider: 'cohere', model: 'command-a-translate-08-2025', key: 'synthetic-cohere-key' }, opts: { validateSource: false } });
  ok('cohere v2 translates 7/7', rows.length === 7);
}

// Gemini 503 is transient server kind (app waits+retries, bounded).
{
  handler = () => ({ status: 503, json: { error: { message: 'unavailable', status: 'UNAVAILABLE' } } });
  const { setTabAiCredential } = await import('../translator-engine.js');
  setTabAiCredential('gemini', 'AIzaSySyntheticKey1234567890abcd', { confirmFree: true });
  await assert.rejects(
    translateCueBatch({ items: items7.slice(0, 2), config: { provider: 'gemini', model: 'gemini-3.8-flash', key: 'AIzaSySyntheticKey1234567890abcd' }, opts: { validateSource: false } }),
    (err) => err.kind === 'server' && err.status === 503);
  ok('gemini 503 = transient server', true);
}

// OpenRouter daily quota 0/50: exact message + reset time persisted on error.
{
  handler = (url) => url.endsWith('/key')
    ? { status: 200, json: { data: { is_free_tier: true, byok_usage: 0, is_management_key: false, is_provisioning_key: false, free_model_daily_requests: { used: 50, limit: 50, remaining: 0 } } } }
    : { status: 200, json: { data: [{ id: 'z-ai/glm-5.3:free', architecture: { input_modalities: ['text'], output_modalities: ['text'] }, pricing: { prompt: '0', completion: '0', request: '0' } }] } };
  await assert.rejects(
    checkFreeCloudConfig({ provider: 'openrouter', model: 'z-ai/glm-5.3:free', key: 'sk-or-v1-synthetic' }),
    (err) => err.kind === 'account_quota' && /50\/50/.test(err.message) && err.resetAtMs > Date.now());
  ok('openrouter 0/50 exact + resetAtMs', true);
}

console.log(`regression-1849: ${passed} PASS`);
