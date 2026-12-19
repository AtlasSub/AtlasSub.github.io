import assert from 'node:assert/strict';
import {AI_MODELS, GEMINI_LOCAL_KEY, loadAiSettings, saveAiSettings, setTabAiCredential, resolveAiConfig, translateCueBatch,
  prepareLocalTranslator, fetchProviderModels, buildRankedTranslationPlan, buildTranslationPlan, fallbackFailureKind, nextPlanStepIndex} from '../translator-engine.js';
import {items, opts, renderResult} from './provider-live-synthetic.mjs';

const store = new Map(), settingsKey = 'meir_substudio_settings_free_v1';
globalThis.localStorage = {getItem:k=>store.get(k), setItem:(k,v)=>store.set(k,v), removeItem:k=>store.delete(k)};
const gemini = 'AQ.synthetic_not_a_key.a947', groq = 'gsk_synthetic_no_real_key_b684';
const geminiModel = AI_MODELS.gemini[0], groqModel = AI_MODELS.groq[0];
const rows = ['אם מאיה תתקשר,', 'תגיד לה שאנחנו בדרך. היעד: השער הכחול.', 'קלי קלות, נכון?',
  'כן, בטח. אנחנו עדיין חייבים לנועם 20 דולר.', 'מאיה: רגע! זה היה שער 7 או שער 11?'];
let effects = [], mode = 'normal';
globalThis.fetch = async (url, init) => {
  const target = new URL(url), gem = target.hostname === 'generativelanguage.googleapis.com';
  assert.equal(init.credentials,'omit'); assert.equal(init.redirect,'error'); assert.equal(init.referrerPolicy,'no-referrer');
  assert.equal(init.method,'POST'); assert(!target.search);
  const data = JSON.parse(init.body);
  if (gem) {
    assert.equal(target.pathname, `/v1beta/models/${geminiModel}:generateContent`);
    assert.equal(init.headers['x-goog-api-key'],gemini); assert(!init.headers.Authorization);
    assert.equal(data.generationConfig.responseMimeType,'application/json');
    assert.deepEqual(data.generationConfig.responseSchema.items.required, ['i','he']);
    assert.match(data.systemInstruction.parts[0].text, /Hebrew/);
  } else {
    assert.equal(target.href, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(init.headers.Authorization, `Bearer ${groq}`); assert(!init.headers['x-goog-api-key']);
    assert.equal(data.model, groqModel); assert.equal(data.messages[0].role,'system'); assert.equal(data.reasoning_effort,'low');
  }
  assert(!data.tools);
  const payload = JSON.parse(gem ? data.contents[0].parts[0].text : data.messages[1].content);
  assert.deepEqual(payload.translate_these_lines,items); assert.equal(payload.glossary,opts.glossary);
  effects.push(target.hostname);
  if (mode === 'quota') return Response.json({error:{message:`Rate limit ${groq} hidden`,code:'rate_limit_exceeded'}},{status:429});
  if (mode === 'truncated') return Response.json({candidates:[{finishReason:'MAX_TOKENS'}]});
  const body = JSON.stringify(rows.map((he,i)=>({i,he:mode==='misspell'&&i===0?'אם דנה תתקשר,':he})));
  return Response.json(gem ? {candidates:[{content:{parts:[{thought:true,text:'not translation'},{text:body.slice(0,31)},{text:body.slice(31)}]},finishReason:'STOP'}]}
    : {choices:[{finish_reason:'stop',message:{content:body}}]});
};
saveAiSettings({geminiKey:gemini,groqKeys:[groq],openrouterKey:'sk-or-v1-older-synthetic',modelOrder:[{provider:'gemini',model:geminiModel},{provider:'groq',model:groqModel}],crossCloudV182:true});
assert.equal(loadAiSettings().geminiKey,'');
assert.equal(loadAiSettings().openrouterKey,'sk-or-v1-older-synthetic');
assert.throws(()=>setTabAiCredential('gemini',gemini),e=>e.kind==='free_key');
await assert.rejects(translateCueBatch({items,opts,config:{provider:'gemini',model:geminiModel,key:gemini}}),e=>e.kind==='free_key');
await assert.rejects(translateCueBatch({items,opts,config:{provider:'gemini',model:'gemini-charged',key:gemini}}),e=>e.kind==='config');
assert.equal((await fetchProviderModels('gemini')).curated,true); assert.equal(effects.length,0);
setTabAiCredential('gemini',gemini,{confirmFree:true});
setTabAiCredential('groq',groq,{confirmFree:true});
saveAiSettings({geminiModel});
assert(!/"(?:gemini|groq)Keys?"/.test(store.get(settingsKey)));
assert.match(buildRankedTranslationPlan(loadAiSettings())[1].skipped,/אישור/);
assert.match(buildRankedTranslationPlan(loadAiSettings(),{crossCloud:true})[1].note,/אישור/);
assert(!buildTranslationPlan(loadAiSettings(),{provider:'gemini',crossCloud:false}).some(r=>r.provider==='groq'));
const run=(p, extra={})=>translateCueBatch({items,opts:{...opts,...extra},config:resolveAiConfig(loadAiSettings(),p)});
await assert.rejects(run('groq',{beforeCloudSend(){throw new Error('Consent check');}}),/Consent check/);
assert.equal(effects.length,0);
for (const p of ['gemini','groq']) {
  const result=await run(p);
  assert.match(renderResult(result),/00:00:10,000 --> 00:00:12,400/);
  assert.match(result[4].he,/7.*11/);
}
mode='misspell';
const warnings=[];
const misspelled = await run('gemini',{onQualityWarning:(problems)=>warnings.push(...problems)});
assert.equal(misspelled.length,5,'one bad name never discards the whole batch');
assert(misspelled[0].he.includes('מאיה') || warnings.length>=1,'name repaired or problem reported, not hidden');
assert(effects.length<=4,'at most one corrective retry of the offending line');
mode='truncated'; await assert.rejects(run('gemini'),e=>e.kind==='batch_size'&&/נקטעה/.test(e.message));
mode='quota';
await assert.rejects(run('groq'),e=>{
  assert(!e.message.includes(groq)); assert.equal(fallbackFailureKind(e),'direct_quota');
  const candidates=[{provider:'groq'},{provider:'groq'},{provider:'gemini'}];
  assert.equal(nextPlanStepIndex(candidates,0,fallbackFailureKind(e),()=>false),3);
  assert.equal(nextPlanStepIndex(candidates,0,fallbackFailureKind(e),()=>true),2);
  return true;
});
await assert.rejects(run('groq'),e=>e.status===429);
assert.throws(()=>setTabAiCredential('groq',[groq,'gsk_no_pool']),e=>e.kind==='config');
assert.throws(()=>setTabAiCredential('groq','gsk_replacement_without_consent'),e=>e.kind==='free_key');
const replacement = 'gsk_synthetic_replacement_6829';
setTabAiCredential('groq',replacement,{confirmFree:true});
assert.deepEqual(loadAiSettings().groqKeys,[replacement]);
await assert.rejects(translateCueBatch({items,opts,config:{provider:'groq',model:groqModel,key:groq}}),e=>e.kind==='free_key');
setTabAiCredential('groq', ''); await assert.rejects(run('groq'), e=>e.kind==='config');
assert.equal(loadAiSettings().geminiKey,gemini);
assert.equal(JSON.parse(store.get(GEMINI_LOCAL_KEY)).key, gemini);
const reloaded = await import('../translator-engine.js?fresh-tab');
assert.equal(reloaded.loadAiSettings().geminiKey,gemini);
assert.equal(reloaded.loadAiSettings().groqKey,'');
assert.throws(()=>setTabAiCredential('gemini','AQ.contains spaces.a947',{confirmFree:true}),e=>e.kind==='config');
assert.equal(reloaded.loadAiSettings().geminiKey,gemini);
setTabAiCredential('gemini','AQ.synthetic_replacement.12345',{confirmFree:true});
assert.equal(reloaded.loadAiSettings().geminiKey,'AQ.synthetic_replacement.12345');
await assert.rejects(translateCueBatch({items,opts,config:{provider:'gemini',model:geminiModel,key:gemini}}),e=>e.kind==='free_key');
setTabAiCredential('gemini','');
assert.equal(reloaded.loadAiSettings().geminiKey,'');
assert(!store.has(GEMINI_LOCAL_KEY));
const write = localStorage.setItem;
localStorage.setItem = () => { throw new Error('Storage denied'); };
assert.throws(()=>setTabAiCredential('gemini',gemini,{confirmFree:true}),/הדפדפן לא אפשר לשמור/);
assert.equal(loadAiSettings().geminiKey,'');
localStorage.setItem = write;
console.log('PASS direct-provider fixtures: fixed endpoints and correct auth, no network before confirmation, no cross-provider secret or caption disclosure, Gemini+Groq local persistence, storage denial and removal, timestamp/RTL export, name fidelity, truncation and quota');

let lateNative, destroyed = false;
globalThis.Translator = {availability:async()=> 'downloadable', create:()=>new Promise(resolve=>{lateNative=resolve;})};
const cancel = new AbortController();
const waiting = prepareLocalTranslator(cancel.signal, {allowDownload:true});
while (!lateNative) await Promise.resolve();
cancel.abort(); await assert.rejects(waiting, e=>e.name==='AbortError');
lateNative({destroy(){destroyed=true;}}); await Promise.resolve(); assert(destroyed);
console.log('PASS local Translator: cancellation returns immediately and releases a result arriving after cancellation');
