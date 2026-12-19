import {fileURLToPath} from 'node:url';
import {AI_MODELS} from '../translator-engine.js';
import {catalogs as mockCatalogs, urls} from './fixtures.mjs';
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
import assert from 'node:assert/strict'; import fs from 'node:fs/promises'; import http from 'node:http'; import path from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
const out = process.env.PROOF || '';
if (out) await fs.mkdir(out, {recursive:true});
const mime={'.js':'text/javascript','.html':'text/html','.css':'text/css','.wasm':'application/wasm','.json':'application/json','.svg':'image/svg+xml'};
const server=http.createServer(async(req,res)=>{try{const p=path.resolve(root,'.'+new URL(req.url,'http://local').pathname.replace(/^\/$/,'/index.html'));if(!p.startsWith(root+'/'))throw 1;res.writeHead(200,{'content-type':mime[path.extname(p)]||'application/octet-stream'}).end(await fs.readFile(p));}catch{res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const host=`http://127.0.0.1:${server.address().port}`;
const br=await chromium.launch({executablePath:process.env.CHROME || '/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
const pref='meir_substudio_settings_free_v1', ovh='oai.endpoints.kepler.ai.cloud.ovh.net', klass='text.pollinations.ai', ms='api-inference.modelscope.cn';
const M='Mistral-Small-3.2-24B-Instruct-2506', D='DeepSeek-V4.1-Flash-1017', Q='Qwen3.5-397B-A17B', C='openai-fast';
const order=(...ids)=>ids.map(model=>({provider:model===C?'classic':model.includes('/')?'modelscope':'ovh',model}));
const reply=rows=>({choices:[{message:{content:JSON.stringify(rows.map(({i})=>({i,he:'מירה חיכתה לרכבת.'})))}}]});
const bad={error:{message:'Invalid model or alias: upstream'}};
const catalog = mockCatalogs(AI_MODELS);
catalog[urls.classicCat][0].aliases = ['gpt-oss', 'openai'];
const catalogs = {'ovh-models':catalog[urls.ovhModels], 'ovh-meta':catalog[urls.ovhCat], 'classic-models':catalog[urls.classicCat], 'ms-models':catalog[urls.modelScopeCat]};
async function scenario(name, settings, act, result, shot=false){
 const c=await br.newContext({viewport:{width:1500,height:1000},serviceWorkers:'block'}); const calls=[], dialogs=[], errors=[];
 await c.addInitScript(({pref,settings})=>{if(!localStorage.getItem(pref))localStorage.setItem(pref,JSON.stringify(settings));},{pref,settings});
 await c.route('**/*', async r=>{
  const req=r.request(), u=new URL(req.url()); if(u.origin===host)return r.continue();
  let json,status=200,headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-expose-headers':'Retry-After, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset'};
  if(u.hostname===ovh&&u.pathname==='/v1/models')json=catalogs['ovh-models'];
  else if(u.hostname==='catalog.endpoints.ai.ovh.net')json=catalogs['ovh-meta'];
  else if(u.hostname===klass&&u.pathname==='/models')json=catalogs['classic-models'];
  else if(u.hostname===ms&&u.pathname==='/v1/models')json=catalogs['ms-models'];
  else if([ovh,klass,ms].includes(u.hostname)&&req.method()==='POST'){
   const b=req.postDataJSON(), payload=JSON.parse(b.messages[1].content), rows=payload.translate_these_lines;
   const call={model:b.model,provider:u.hostname,rows,payload};calls.push(call);
   const x=await act(call,calls); if(x==='abort')return r.abort('failed');
   status=x?.status||200; json=x?.json||reply(rows); Object.assign(headers,x?.headers);
  } else return r.abort();
  return r.fulfill({json,status,headers});
 });
 const p=await c.newPage();p.setDefaultTimeout(8500);p.on('pageerror',e=>errors.push(e.message));
 const click=id=>p.locator('#'+id).click();
 p.on('dialog', d=>{dialogs.push(d.message()); return d.accept();});
 try{
 await p.goto(host);await p.waitForFunction(()=>document.querySelector('#btnOpenAiModal').onclick);
 const count = name==='stop-checkpoint' ? 26 : 6;
 const sec = n => String(n).padStart(2,'0');
 const text=Array.from({length:count},(_,i)=>`${i+1}\n00:00:${sec(i+1)},000 --> 00:00:${sec(i+2)},000\n${i===0?'מירה הגיעה.':`Mira waited for the train ${i}.`}\n`).join('\n');
 await p.locator('#fileInputSubs').setInputFiles({name:'QA-synthetic.srt',mimeType:'text/plain',buffer:Buffer.from(text)});
 await p.waitForFunction(n=>+document.querySelector('#cueCountBadge').textContent===n,count);
 await click('btnOpenAiModal');
 if(name==='stop-checkpoint') await p.locator('#aiBatchSize').evaluate(el=>{el.value='20';el.dispatchEvent(new Event('change'));});
 if(name==='denied') await p.locator('[data-approval-provider="ovh"]').uncheck();
 await click('btnAiResumeRun');
 if(name==='stop-checkpoint') {
  await p.waitForFunction(()=>document.querySelector('#aiProgressLog').textContent.includes('השהיה בין בקשות'));
  await click('btnAiCancelRun');
 }
 const log=()=>p.locator('#aiProgressLog').innerText();
 const wait=()=>p.waitForFunction(()=>!document.querySelector('#btnAiResumeRun').disabled&&document.querySelector('#aiProgressLog').textContent.length>0,null,{timeout:60000});
 await wait();
 if(shot&&out){await p.locator('#aiProgressBox').scrollIntoViewIfNeeded(); if(name==='classic-fallback')await p.locator('#aiFallbackDetails').evaluate(el=>{el.open=true;}); await p.screenshot({path:path.join(out,`SubStudio-${name}.png`)});}
 await result({p,c,calls,dialogs,click,wait,log});
 assert.deepEqual(errors,[]); console.log('PASS',name,calls.map(c=>c.model).join(', '));
 }finally{await c.close();}
}
try{const tested=[
 ()=>scenario('classic-fallback',{provider:'classic',crossCloudV182:true, modelOrder:order(C,M)},({provider})=>provider===klass?{status:400,json:bad}:null,async({p,calls,dialogs,log})=>{
  assert.deepEqual(calls.map(x=>x.model),[M]);assert(calls.every(x=>x.rows.length===5));assert.match(await log(),/תורגמו 5 שורות/);assert.equal(await p.locator('#aiStopActions').isVisible(),false);assert.equal(dialogs.length,0);
  assert.equal(await p.locator('[data-approval-provider="ovh"]').isChecked(),true);
  assert.equal(await p.locator('[data-approval-provider="classic"]').isDisabled(),true);
  await p.reload();await p.waitForFunction(()=>+document.querySelector('#cueCountBadge').textContent===6);assert.deepEqual(await p.evaluate(async()=>(await (await import('/storage-db.js')).loadActiveSession()).cues.map(c=>c.text)),['מירה הגיעה.',...Array(5).fill('מירה חיכתה לרכבת.')]);
 },true),
 ()=>scenario('denied',{provider:'classic',crossCloudV182:true, modelOrder:order(C,M)},()=>({status:400,json:bad}),async({p,calls,log})=>{
  assert.deepEqual(calls,[]); assert.match(await p.locator('#aiBatchNotice').innerText(),/HTTP 400.*לא אישרת.*לא נשלחו כתוביות/);
  const resume=p.locator('[data-stop-action=resume]'); assert.match(await resume.innerText(),/אין מסלול מוכן להמשך/);
  assert.equal(await resume.isDisabled(),true);
  assert.match(await p.locator('#aiApprovalList').innerText(),/OVHcloud[\s\S]*נדרש אישור/);
  assert.match(await p.locator('#aiFallbackDetails').innerText(),/לא נוסה.*Pollinations Classic/);
  await p.getByRole('button',{name:'בחר ספק מאושר'}).click();
  assert.equal(await p.locator('[data-approval-provider="ovh"]').evaluate(e=>e===document.activeElement),true);
  assert.match(await p.locator('#aiOrderList > li').first().textContent(),/Pollinations Classic/);
 },true),
 ()=>scenario('manual-classic',{provider:'classic',rankedMode:false,modelOrder:order(C,M)},()=>({status:400,json:bad}),async({p,calls,wait,click})=>{
  assert.equal(calls.length,0);
  assert.match(await p.locator('#aiBatchNotice').innerText(),/HTTP 400.*לא נשלחו כתוביות/);
  await p.locator('#btnQuickAiTest').click();
  await p.waitForFunction(()=>document.querySelector('#aiQuickResult').dataset.state==='failed');
  assert.deepEqual(calls.map(x=>x.model),[C,'openai']);
  assert.ok(calls.every(x=>x.rows.length===1 && !JSON.stringify(x.payload).includes('Mira')));
  assert.match(await p.locator('#aiQuickResult').innerText(),/HTTP 400/);
  await p.locator('#btnQuickAiTest').click();
  await p.waitForFunction(()=>document.querySelector('#aiQuickResult').dataset.state==='failed');
  assert.equal(calls.length,2, 'cached failure avoids repeated Classic requests');
  assert.match(await p.locator('#aiQuickResult').innerText(),/הכינוי הרשמי/);
 }),
 ()=>scenario('quota',{provider:'ovh', modelOrder:order(M,D)},()=>({status:429,json:{error:{message:'rate limit'}},headers:{'Retry-After':'3600'}}),async({p,calls,log})=>{
  assert.deepEqual(calls.map(x=>x.model),[M]);assert.match(await log(),/HTTP 429/);assert.match(await p.locator('#aiQuotaInfo').innerText(),/Retry-After/);
 },true),
 ()=>scenario('annual-quota',{provider:'ovh', modelOrder:order(M,D)},()=>({status:429,json:{error:{message:'rate limit'}},headers:{'Retry-After':'1235755','RateLimit-Limit':'1','RateLimit-Remaining':'0','RateLimit-Reset':'1235755'}}),async({p,calls,log})=>{
  // Per-model quota: one other approved OVH model is tried; after two OVH
  // models report the annual anonymous quota the OVH route is marked
  // exhausted for the run instead of cycling every OVH model.
  assert.deepEqual(calls.map(x=>x.model),[M,D]);
  assert.match(await log(),/מכסת המודל האנונימית נוצלה.*HTTP 429.*לכל המוקדם.*לא תחכה ברקע/);
  assert.equal(await p.locator('[data-stop-action=resume]').isDisabled(),true);
  assert.match(await p.locator('#aiStopActions').innerText(),/אין כרגע מסלול מאושר מוכן/);
  assert.equal(await p.locator('[data-stop-add-key="gemini"]').count(),1);
 },true),
 ()=>scenario('pinned',{provider:'classic',modelOrder:order(C,D,Q)},({provider,model})=>provider===klass?{status:400,json:bad}:model===D?{status:404,json:{error:{message:'model not found'}}}:null,async({p,calls,wait,log,dialogs})=>{
  // Classic first and nothing approved yet: no dead end, no request. One
  // approval then runs D, auto-switches to Q on its 404, missing lines only.
  assert.deepEqual(calls,[]);
  const resume=p.locator('[data-stop-action=resume]');
  assert.equal(await resume.isDisabled(),true);
  await p.locator('[data-approval-provider="ovh"]').check();
  assert.equal(await resume.isDisabled(),false);
  await resume.click();await wait();assert.deepEqual(calls.map(x=>x.model),[D,Q]);
  assert.match(await log(),/תורגמו 5 שורות/);
  const before=await p.evaluate(async()=>(await (await import('/storage-db.js')).loadActiveSession()).cues);
  await p.locator('#aiExtrasSection').evaluate(el=>{el.open=true;});
  await p.locator('#btnAiRestartCopy').click();for(let i=0;i<100&&calls.length<3;i++)await p.waitForTimeout(100);await wait();assert.deepEqual(calls.map(x=>x.model),[D,Q,Q]);assert.equal(calls.at(-1).rows.length,5);assert(!JSON.stringify(calls.at(-1).payload.reference_dialogue).includes('מירה הגיעה'));
  const archived=await p.evaluate(async()=>(await (await import('/storage-db.js')).listProjectArchives()).map(x=>x.snapshot.cues));assert.deepEqual(archived.at(0),before);
 }),
 ()=>scenario('stock',{provider:'ovh'},()=>null,async({p,calls,dialogs,log})=>{assert.deepEqual(calls.map(x=>x.model),['Qwen3.5-397B-A17B']);assert.match(await log(),/תורגמו 5 שורות/);assert.equal(dialogs.length,0);}),
 ()=>scenario('stop-checkpoint',{provider:'ovh',modelOrder:order(M)},()=>null,async({p,calls,log})=>{
  assert.equal(calls.length,1);assert.equal(calls[0].rows.length,20);assert.match(await log(),/נשמרו 20 שורות/);
  await p.reload();await p.waitForFunction(()=>+document.querySelector('#cueCountBadge').textContent===26);
  const saved=await p.evaluate(async()=>(await (await import('/storage-db.js')).loadActiveSession()).cues);
  assert.equal(saved.filter(x=>x.text==='מירה חיכתה לרכבת.').length,20);
  assert.equal(saved.filter(x=>x.text.startsWith('Mira')).length,5);
 }),
 ()=>scenario('billing-no-timer',{provider:'ovh',modelOrder:order(M)},()=>({status:402,json:{error:{message:'payment required'}}}),async({p,calls,log})=>{
  assert.equal(calls.length,1);assert.match(await log(),/לא הופעל מסלול בתשלום/);
  assert.match(await p.locator('#aiQuotaInfo').innerText(),/לא ידוע/);assert.doesNotMatch(await p.locator('#aiQuotaInfo').innerText(),/\d:\d/);
 }),
 ()=>scenario('network',{provider:'ovh', modelOrder:order(M)},()=> 'abort',async({calls,log})=>{assert.equal(calls.length,1);assert.match(await log(),/הדפדפן לא הצליח להתחבר.*VPN/);}),
 ()=>scenario('auth',{provider:'modelscope',modelscopeKey:'fixture-key', modelOrder:order('Qwen/Qwen3.8-27B')},()=>({status:403,json:{error:{message:'Forbidden'}}}),async({calls,log})=>{assert.equal(calls.length,1);assert.match(await log(),/403.*ModelScope.*Access Token/);}),
 ]; for(const test of tested) await test(); }finally{await br.close();server.close();}
