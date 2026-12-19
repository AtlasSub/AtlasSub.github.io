// From the extracted release: node --experimental-default-type=module tests/smoke.mjs
// No real network requests. Synthetic responses only. No credentials or real inference.
import assert from 'node:assert/strict';
import { catalogs, safeKey, urls } from './fixtures.mjs';
import { applyAiTranslation, hasAiTranslation, removeAiTranslation, setManualCueText } from '../ai-cue-history.js';
import { exportAssDocument, parseAssDocument } from '../subtitle-engine.js';
import { readProjectBackup } from '../project-backup.js';
import { DEFAULT_MODEL_ORDER, AI_MODELS, buildTranslationPlan, buildRankedTranslationPlan, nextPlanStepIndex, fallbackFailureKind, loadAiSettings, resetRecommendedAiSettings, saveAiSettings, translateCueBatch, fetchProviderModels, testAiConnection, legacyAiSettingsPresent, resolveAiConfig, listAiCredentials, maskAiCredential, credentialRotationAllowed } from '../translator-engine.js';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k), setItem: (k, v) => mem.set(k, v) };
const oldKey = 'meir_substudio_settings_v1';
const newKey = 'meir_substudio_settings_free_v1';
const primary = AI_MODELS.modelscope[0], second = AI_MODELS.modelscope[1], third = AI_MODELS.modelscope[2];
const defaults = { provider: 'ovh', modelscopeKey: '', modelscopeKeys: [], pollinationsKey: '', pollinationsKeys: [], openrouterKey: '', openrouterKeys: [], geminiKey: '', geminiKeys: [], groqKey: '', groqKeys: [], ovhKey: '', ovhKeys: [], cohereKey: '', cohereKeys: [], ...Object.fromEntries(Object.entries(AI_MODELS).filter(([p])=>p!=='local').map(([p, list])=>[`${p}Model`,list[0]])), autoFallback: true, rankedMode: true, modelOrder: DEFAULT_MODEL_ORDER, crossCloudV182: false, syncKeysToCloud: true, localLast: false, orderVersion: 4 };
const savedLegacy = JSON.stringify({ provider: 'gemini', autoFallback: true, crossProvider: true, freeLast: true,
  fallbackApprovedV2: true, geminiKey: 'legacy-gemini', groqKey: 'legacy-groq', openRouterKey: 'legacy-or' });
mem.set(oldKey, savedLegacy);
assert(legacyAiSettingsPresent());
assert.deepEqual(loadAiSettings(), defaults);
const saved = saveAiSettings({ provider: 'modelscope', modelscopeKey: 'test-only', modelscopeModel: second, geminiKey: 'not-serialized' });
assert.deepEqual(buildTranslationPlan(saved).map(s => s.model), [second, third, primary]);
assert.equal(buildTranslationPlan(saved, { autoFallback: false }).length, 1);
assert.equal(buildTranslationPlan(saved, { localLast: true }).at(-1).provider, 'modelscope');
assert.equal(buildTranslationPlan(saveAiSettings({ localLast: true }), { localLast: true }).at(-1).provider, 'local');
assert.match(buildTranslationPlan(saved, { provider: 'gemini' })[0].skipped, /Google Gemini/);
assert(buildTranslationPlan(saved, { model: `${primary}:DashScope` })[0].skipped);
assert.equal(mem.get(oldKey), savedLegacy);
assert(!mem.get(newKey).includes('not-serialized'));
const reset = resetRecommendedAiSettings();
assert.deepEqual(reset, { ...defaults, provider:'gemini', geminiModel:'gemini-3.8-flash', crossCloudV182:true, localLast:true, modelscopeKey:'test-only', modelscopeKeys:['test-only'] });

// Multi-credential storage: unbounded list, deduped, active key is the first entry.
const creds = saveAiSettings({ modelscopeKeys: ['ms-two', 'ms-three'], modelscopeKey: 'ms-two' });
assert.deepEqual(creds.modelscopeKeys, ['ms-two', 'ms-three']);
assert.equal(creds.modelscopeKey, 'ms-two');
assert.deepEqual(listAiCredentials('modelscope', creds), ['ms-two', 'ms-three']);
assert.deepEqual(listAiCredentials('ovh', creds), []);
// Reordering so an existing saved key becomes active keeps it first without duplicating it.
const reordered = saveAiSettings({ modelscopeKeys: ['ms-two', 'ms-three'], modelscopeKey: 'ms-three' });
assert.deepEqual(reordered.modelscopeKeys, ['ms-three', 'ms-two']);
// A legacy single key migrates into the list on load.
mem.set(newKey, JSON.stringify({ modelscopeKey: 'legacy-solo' }));
assert.deepEqual(loadAiSettings().modelscopeKeys, ['legacy-solo']);
// Removing the active key promotes the next saved one.
const afterRemove = saveAiSettings({ modelscopeKeys: ['ms-three'], modelscopeKey: 'ms-three' });
assert.equal(afterRemove.modelscopeKey, 'ms-three');
// Masking never exposes more than the last four characters, and never short keys.
assert.equal(maskAiCredential('sk_1234567890'), '••••7890');
assert.equal(maskAiCredential('abc'), '••••');
assert(!maskAiCredential('sk_1234567890').includes('sk_123'));
// Rotation is allowed only for genuinely credential-specific failures.
assert.equal(credentialRotationAllowed({ kind: 'auth', status: 401, credentialSpecific: true }), true);
for (const err of [
  { kind: 'auth', status: 403 },                       // ambiguous provider denial
  { kind: 'auth', status: 401 },                       // generic 401: not proven key-specific
  { kind: 'free_key', credentialSpecific: true },      // attestation failures never rotate
  { kind: 'free_key' },                                // ambiguous/incomplete attestation
  { kind: 'quota', status: 429 }, { kind: 'account_quota', status: 429 },
  { kind: 'ratelimit', status: 429 }, { kind: 'billing', status: 402 },
  { kind: 'bad_response' }, { kind: 'provider_cooldown' }, { kind: 'server', status: 503 }
]) assert.equal(credentialRotationAllowed(err), false, JSON.stringify(err));
saveAiSettings({ modelscopeKeys: ['test-only'], modelscopeKey: 'test-only' });
mem.set(newKey, JSON.stringify({ provider: 'grok', modelscopeModel: `${primary}:DashScope`, crossProvider: true }));
assert.deepEqual(loadAiSettings(), defaults);
assert.equal(resolveAiConfig(loadAiSettings(), 'openrouter').key, '');

assert.equal(buildTranslationPlan(saved,{crossCloud:true}).every(s=>s.provider==='modelscope'),true);
const multi = saveAiSettings({provider:'modelscope',crossCloudV182:true,pollinationsKey:'sk_synthetic',modelscopeKey:'test-only'});
assert.equal(buildTranslationPlan(multi).every(s=>s.provider==='modelscope'),true);
assert.deepEqual(buildTranslationPlan(multi,{crossCloud:true}).slice(3).map(s=>s.provider),['pollinations','ovh','classic','cohere']);
assert.equal(resetRecommendedAiSettings().crossCloudV182,true);
assert.equal(loadAiSettings().pollinationsKey,'sk_synthetic');

const doc = parseAssDocument(String.raw`[Script Info]
ScriptType: v4.00+
PlayResX: 640
PlayResY: 360
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:03.00,Default,Actor,0,0,0,,{\an8\i1\k60}Original {\k40}line
Dialogue: 0,0:00:04.00,0:00:06.00,Default,Actor,0,0,0,,Old unmarked text
`);
const [cue, unmarked] = doc.cues;
assert.match(cue.ass.raw,/\\k60/);
const baseline = exportAssDocument(doc, doc.cues);
assert.equal(removeAiTranslation(unmarked),false);
applyAiTranslation(cue, 'שורת בדיקה.');
applyAiTranslation(cue, 'שורת בדיקה נוספת.');
assert(hasAiTranslation(cue));
const backup = readProjectBackup({app:'Meir SubStudio',version:4,cues:doc.cues,assDoc:doc, aiContext:{ crossProvider:true, customInstructions:'בדוק מגדר לפני תרגום' }});
assert(!('crossProvider' in backup.aiContext));
assert.equal(backup.aiContext.customInstructions,'בדוק מגדר לפני תרגום');
assert.equal(readProjectBackup({app:'Meir SubStudio',version:4,cues:doc.cues,assDoc:doc}).aiContext.customInstructions,'');
assert.throws(()=>readProjectBackup({app:'Meir SubStudio',version:4,cues:doc.cues,assDoc:doc, aiContext:{ customInstructions:'x'.repeat(20001) }}),/גיבוי לא תקין/);
assert(hasAiTranslation(backup.cues[0]));
assert(removeAiTranslation(cue));
assert.equal(exportAssDocument(doc,doc.cues),baseline, 'Restoring text also restores the original ASS dialogue tags');
applyAiTranslation(cue, 'שורת בדיקה.');
setManualCueText(cue, 'שורה שערכתי.');
assert.equal(removeAiTranslation(cue),false);
assert.equal(cue.text,'שורה שערכתי.');

const items=[{i:0,en:'A short line.',dur:2}], config={provider:'modelscope',model:primary,key:'test-only'};
const calls = [];
const cat = [primary, second, third, 'Community/Extra', 'Qwen/Qwen-Image-Edit', 'Community/Extra:External'];
const endpoint = 'https://api-inference.modelscope.cn/v1';
const success = {choices:[{message:{content:'[{"i":0,"he":"שורה קצרה."}]'}}]};
const respond = (body, status = 200, headers) => new Response(JSON.stringify(body),{status,headers});
let postReply = () => respond(success);
globalThis.fetch = async (url, init) => {
  calls.push({url,init});
  assert.equal(init.redirect,'error');
  assert.equal(init.credentials,'omit');
  if (url === `${endpoint}/models`) {
    assert(!init.body && !init.headers);
    return respond({data:[...cat.map(id => ({id,owned_by:'system'})),{id:'Unknown/OwnedRoute',owned_by:'third-party'}]});
  }
  assert.equal(url,`${endpoint}/chat/completions`);
  assert.equal(init.method,'POST');
  assert.equal(init.headers.Authorization,'Bearer test-only');
  const body=JSON.parse(init.body);
  assert.deepEqual(Object.keys(body).sort(), ['messages','model','stream']);
  assert(body.messages.every(m => typeof m.content === 'string'));
  assert.equal(body.stream,false);
  assert(!body.model.includes(':'));
  return postReply();
};
for (const provider of ['gemini','groq','openrouter','free','Z.ai','__proto__']) {
  await assert.rejects(translateCueBatch({items,config:{...config,provider}}), {kind:'config'});
  await assert.rejects(testAiConnection({...config, provider}), {kind:'config'});
}
for (const model of [primary+':DashScope', primary+':DeepSeek', primary+'%3ADashScope', primary+'/extra', 'https://site.example/owner/model', 'openrouter/free:free', 'Foo/Bar\n:X', '', ['owner/model']]) {
  await assert.rejects(translateCueBatch({items,config:{...config,model}}), {kind:'config'});
}
assert.equal(calls.length,0);
const catalog = await fetchProviderModels('modelscope');
assert.deepEqual(catalog.models.map(m => m.id), [primary,second,third,'Community/Extra']);
await assert.rejects(translateCueBatch({items,config:{...config,model:'Unknown/OwnedRoute'}}), {kind:'model_gone'});
assert.equal(calls.length,1);
assert.match((await translateCueBatch({items,config:{...config,model:'Community/Extra',url:'https://ignored.invalid'}}))[0].he,/שורה/);
postReply = () => respond({error:{message:'model daily quota exhausted'}},429);
await assert.rejects(translateCueBatch({items,config}), {kind:'quota',status:429});
postReply = () => respond({error:{message:'temporary outage'}},503);
await assert.rejects(translateCueBatch({items,config}), {kind:'server',status:503});
postReply = () => respond({error:{message:'insufficient Magicubes'}},429);
await assert.rejects(translateCueBatch({items,config}), {kind:'account_quota',status:429});
postReply = () => respond({error:{code:'payment_required', message:'private-secret'}},402);
await assert.rejects(translateCueBatch({items,config}), e => e.kind === 'billing' && !e.message.includes('private-secret'));
postReply = () => respond({choices:[{message:{content:'[{"i":0,"he":"This is not Hebrew"}]'}}]});
await assert.rejects(translateCueBatch({items,config}), {kind:'bad_response'});
postReply = () => respond({error:{code:'model_not_found',message:'test-only credential text never echoed'}},403);
let before403 = calls.length;
await assert.rejects(testAiConnection(config), e => e.kind === 'auth' && e.status === 403 && !e.retryable && /Access Token/.test(e.message) && /Alibaba Cloud/.test(e.message) && !e.message.includes('credential text'));
assert.equal(calls.length,before403+1,'single-model test has exactly one post, no fallback');
const denialOrder = [{provider:'modelscope',model:primary},{provider:'modelscope',model:second},{provider:'classic',model:'openai-fast'},{provider:'ovh',model:'DeepSeek-V4.1-Flash-1017'}];
const denialPlan = buildRankedTranslationPlan({...multi,autoFallback:true,modelOrder:denialOrder},{crossCloud:true});
const autoBlocked = new Set();
assert.equal(nextPlanStepIndex(denialPlan,0,'auth',s=>s.provider==='ovh',autoBlocked),3,'403 skips same provider plus unapproved cloud');
assert(autoBlocked.has('modelscope'));
assert.equal(fallbackFailureKind({kind:'ratelimit',status:429,retryAfterMs:1669459000}),'provider_cooldown');
assert.equal(fallbackFailureKind({kind:'ratelimit',status:429,retryAfterMs:2500}),'ratelimit');
assert.equal(nextPlanStepIndex(denialPlan,0,'provider_cooldown',s=>s.provider==='ovh'),3);
assert.equal(nextPlanStepIndex(denialPlan,0,'quota',()=>true),1,'per-model quota allows another model in same provider');
assert.equal(nextPlanStepIndex(denialPlan,0,'auth',()=>false),denialPlan.length,'403 with no approved alternative stops');
postReply = () => respond({error:{message:'access denied for this request'}},401);
await assert.rejects(translateCueBatch({items,config}), e => e.kind === 'auth' && e.status === 401 && !e.credentialSpecific && !credentialRotationAllowed(e));
postReply = () => respond({error:{code:'API_KEY_INVALID',message:'the api key is not valid'}},401);
await assert.rejects(translateCueBatch({items,config}), e => e.kind === 'auth' && e.status === 401 && e.credentialSpecific === true && credentialRotationAllowed(e));
for (const [status, message] of [[401,'invalid API key; account quota exhausted'],[401,'invalid API key; billing not enabled'],
  [402,'invalid API key; insufficient credits'],[429,'invalid API key; rate limit exceeded']]) {
  postReply = () => respond({error:{code:'API_KEY_INVALID',message}},status);
  await assert.rejects(translateCueBatch({items,config}), e=>e.status===status&&!credentialRotationAllowed(e));
}
postReply = () => respond(success);
assert.match(await testAiConnection(config),/שורה/);
assert.match(JSON.parse(calls.at(-1).init.body).messages[0].content,/Never return a bare caption/);
postReply = () => respond({choices:[{message:{content:'שורה קצרה.'}}]});
assert.match(await testAiConnection(config),/שורה קצרה/,'plain Hebrew single line is salvaged (1.8.49)');
postReply = () => respond(success);
const withoutCustom = calls.length;
await translateCueBatch({items,config,opts:{customInstructions:'CUSTOM_MARKER_ALWAYS_CHECK_GENDER'}});
assert(JSON.parse(calls.at(-1).init.body).messages[0].content.includes('CUSTOM_MARKER_ALWAYS_CHECK_GENDER'));
await translateCueBatch({items,config});
assert(!JSON.parse(calls.at(-1).init.body).messages[0].content.includes('CUSTOM_MARKER_ALWAYS_CHECK_GENDER'));
assert(calls.length === withoutCustom + 2);
// Mixed-script prevention rules ship in the actual prompt (batch + one-shot share the builder), while intentional literals survive untouched.
postReply = () => respond(success);
await translateCueBatch({items,config});
const promptNow = JSON.parse(calls.at(-1).init.body).messages[0].content;
assert.match(promptNow, /Hebrew script only/);
assert.match(promptNow, /Transliterate proper names/);
assert.match(promptNow, /never mix scripts within a word/i);
assert.match(promptNow, /URLs, codes, identifiers/);
assert(!promptNow.includes('leftover Latin-script fragments'));
await translateCueBatch({items,config,opts:{criticPass:true}});
assert.match(JSON.parse(calls.at(-1).init.body).messages[0].content, /silently re-check every line/);
postReply = () => respond({choices:[{message:{content:'[{"i":0,"he":"הקוד נשאר ABC-123 ותחנת TV5."}]'}}]});
const literal = await translateCueBatch({items,config});
assert.equal(literal[0].he, 'הקוד נשאר ABC-123 ותחנת TV5.');
postReply = () => respond(success);
const beforeCatalogFailure = calls.length;
const validFetch = globalThis.fetch;
globalThis.fetch = async (url) => { calls.push({url}); assert.equal(url,`${endpoint}/models`); return respond({error:{message:'unavailable'}},503); };
await assert.rejects(fetchProviderModels('modelscope',undefined,{force:true}),{kind:'catalog'});
await assert.rejects(translateCueBatch({items,config}),{kind:'catalog'});
assert.equal(calls.length,beforeCatalogFailure+2);
globalThis.fetch = validFetch;
const local = {provider:'local',model:'',key:''};
const noLocalCalls = calls.length;
let downloads = 0;
globalThis.Translator = { availability: async () => 'downloadable', create: async (opts) => {
  assert.deepEqual([opts.sourceLanguage,opts.targetLanguage],['en','he']); downloads++;
  return { translate: async () => 'תרגום מקומי.' };
}};
await assert.rejects(translateCueBatch({items,config:local}),{kind:'local'});
assert.equal(downloads,0);
assert.match(await testAiConnection(local),/מקומי/);
assert.match((await translateCueBatch({items,config:local}))[0].he,/מקומי/);
assert.equal(downloads,1);
assert.equal(calls.length,noLocalCalls);
const newCalls = [];
const live = catalogs(AI_MODELS);
let quest = safeKey;
let classic = () => respond(success);
let questStatus = 200;
globalThis.fetch = async (url,init) => {
  newCalls.push({url,init});
  assert.equal(init.credentials,'omit'); assert.equal(init.redirect,'error');
  assert.equal(init.referrerPolicy,'no-referrer');
  if (url in live) {assert(!init.headers && !init.body); return respond(live[url]);}
  if (url===urls.pollKey) { assert.equal(init.headers.Authorization,'Bearer sk_synthetic'); assert(!init.body); return respond(quest, questStatus); }
  const chat = JSON.parse(init.body);
  assert.equal(chat.messages[0].role,'system'); assert(chat.messages[1].content.includes('A short line') || chat.messages[1].content.includes('Piece of cake'));
  assert.deepEqual(Object.keys(init.headers).sort(),url===urls.pollChat?['Authorization','Content-Type']:['Content-Type']);
  if (url===urls.pollChat) assert.equal(init.headers.Authorization,'Bearer sk_synthetic');
  if (url===urls.classicChat) { assert.equal(chat.max_tokens,1500); return classic(); }
  assert([urls.ovhChat,urls.pollChat].includes(url)); return respond(success);
};
const cfg = (provider,key='')=>({provider,key,model:AI_MODELS[provider][0]});
const pconfig = cfg('pollinations','sk_synthetic');
for (const [invalid,expectedMessage] of [
  [null,/אימות מלא/], [{...safeKey,valid:false},/שהמפתח פעיל/],
  [{...safeKey,type:'publishable'},/Publishable/],
  [{...safeKey,questPollenOnly:false},/Quest balance only/],
  [{...safeKey,questPollenOnly:'true'},/אימות מלא/],
  [{...safeKey,byopApp:undefined},/אימות מלא/],
  [{...safeKey,byopApp:{name:'never show app name'}},/אפליקציה חיצונית/],
  [{...safeKey,permissions:{}},/אימות מלא/],
  [{...safeKey,permissions:{account:['never echo this scope']}},/הרשאות חשבון/]
]) {
  quest = invalid;
  await assert.rejects(translateCueBatch({items,config:pconfig}),e=>e.kind==='free_key' && expectedMessage.test(e.message) && /לא נשלחו כתוביות/.test(e.message) && !e.message.includes('never') && !credentialRotationAllowed(e));
}
questStatus = 401; quest = {error:{code:'API_KEY_INVALID',message:'invalid API key'}};
await assert.rejects(translateCueBatch({items,config:pconfig}),e=>e.status===401 && !credentialRotationAllowed(e) && /לא נשלחו כתוביות/.test(e.message));
assert(!newCalls.some(x=>x.url===urls.pollChat));
questStatus = 200; quest = safeKey;
assert.match(await testAiConnection(pconfig),/שורה/);
assert(newCalls.some(x=>x.url===urls.pollChat));
quest = {...safeKey,permissions:{...safeKey.permissions, account:[]}};
assert.match(await testAiConnection(pconfig),/שורה/);
quest={...safeKey,questPollenOnly:false};
await assert.rejects(translateCueBatch({items,config:pconfig}),{kind:'free_key'});
for (const [p,model] of [['pollinations','paid/Flash'],['pollinations','unknown/MissingFlag'],['pollinations','someone/community'],['ovh','PaidOnly']]) {
  await assert.rejects(translateCueBatch({items,config:{...cfg(p,p==='pollinations'?'sk_synthetic':''),model}}),{kind:'model_gone'});
}
await assert.rejects(translateCueBatch({items,config:cfg('classic','must-not-send')}),{kind:'config'});
// The engine paces this route; make its perf clock advance between calls in this offline test.
const now = performance.now.bind(performance);
let jump = 0;
Object.defineProperty(performance,'now',{configurable:true,value:()=>now()+jump});
assert.match((await translateCueBatch({items,config:cfg('ovh')}))[0].he,/שורה/);
jump = 32000;
const before = newCalls.filter(x=>x.url===urls.ovhChat).length;
await assert.rejects(translateCueBatch({items,config:cfg('ovh'),opts:{beforeCloudSend:()=>{throw Error('revoked');}}}),/revoked/);
assert.equal(newCalls.filter(x=>x.url===urls.ovhChat).length,before);
assert.match((await translateCueBatch({items,config:cfg('classic')}))[0].he,/שורה/);
classic = ()=>respond({error:{code:'payment_required'}},402,{'retry-after':'45','payment-required':'ignored'});
await assert.rejects(translateCueBatch({items,config:cfg('classic')}),{kind:'classic_wait',retryAfterMs:45000});
classic = ()=>respond({error:{code:'payment_required'}},402,{'retry-after':'3600'});
await assert.rejects(translateCueBatch({items,config:cfg('classic')}),{kind:'billing'});
await assert.rejects(translateCueBatch({items:[{i:0,en:'a'.repeat(20000)}],config:cfg('classic')}),{kind:'size'});
console.log('PASS: additional model catalogs, no-key/no-payment transports, strict fresh Quest attestation, explicit pre-send guard, classic pacing.');
console.log('PASS: legacy data isolation, settings/reset, free-only plan and catalog, blocked paid variants, API response handling, local no-network/no-auto-download, manual editing, ASS and backup.');
