import assert from 'node:assert/strict';
import { LEGACY_DEFAULT_MODEL_ORDER, DEFAULT_MODEL_ORDER, buildRankedTranslationPlan, loadAiSettings, saveAiSettings, nextPlanStepIndex, sanitizeModelOrder } from '../translator-engine.js';
import { exportAssDocument, parseAssDocument, exportToAss } from '../subtitle-engine.js';
import { legacyVisualAssText } from '../ass-template.js';
import { readProjectBackup } from '../project-backup.js';
const disk = new Map();
globalThis.localStorage = { getItem: (k) => disk.get(k), setItem: (k,v) => disk.set(k,v) };
assert.deepEqual(DEFAULT_MODEL_ORDER.slice(0,3).map(x=>[x.provider,x.model]), [['ovh','Mistral-Small-3.2-24B-Instruct-2506'],['ovh','DeepSeek-V4.1-Flash-1017'],['ovh','Qwen3.5-397B-A17B']]);
assert.equal(DEFAULT_MODEL_ORDER.some(x=>x.provider==='classic'),false);
const settingsKey = 'meir_substudio_settings_free_v1';
disk.set(settingsKey, JSON.stringify({modelOrder:LEGACY_DEFAULT_MODEL_ORDER, crossCloudV182:false, modelscopeKey:'fixture'}));
assert.deepEqual(loadAiSettings().modelOrder,DEFAULT_MODEL_ORDER);
assert.equal(loadAiSettings().crossCloudV182,false);
assert.equal(loadAiSettings().modelscopeKey,'fixture');
const entries = [1,2,6,7,0].map((i) => LEGACY_DEFAULT_MODEL_ORDER[i]);
const custom = [entries[4], entries[0]];
disk.set(settingsKey, JSON.stringify({modelOrder:custom,crossCloudV182:true}));
assert.deepEqual(loadAiSettings().modelOrder,custom);
assert.equal(loadAiSettings().crossCloudV182,true);
assert.equal(entries[0].provider,'ovh');
const row = (provider,model) => ({provider,model});
const local = row('local','');
const ranked = [entries[0],entries[2],entries[1],local,entries[3],entries[4]];
assert.deepEqual(sanitizeModelOrder([...ranked,entries[0],row('modelscope',`${entries[2].model}:DashScope`), row('groq','foo')]),ranked);
assert.deepEqual(sanitizeModelOrder([]),[]);
let s = saveAiSettings({modelOrder:ranked,modelscopeKey:'fake',crossCloudV182:true, localLast:true});
assert.deepEqual(loadAiSettings().modelOrder,ranked);
const flags = {crossCloud:true,localAllowed:true};
const approved = buildRankedTranslationPlan(s,flags);
assert.deepEqual(approved.map(({provider,model}) => ({provider,model})),ranked);
assert(approved.every(x => !x.skipped));
const denied = buildRankedTranslationPlan(s,{...flags,crossCloud:false});
assert.deepEqual(denied.filter(x => !x.skipped).map(x => x.provider),['ovh','ovh','local']);
assert.equal(buildRankedTranslationPlan(s,{...flags,localAllowed:false})[3].skipped,'גיבוי מקומי לא הופעל');
assert.equal(buildRankedTranslationPlan({...s,autoFallback:false},flags).length,1);
assert.deepEqual(buildRankedTranslationPlan({...s,modelOrder:[]},flags),[]);
let blocked = new Set();
assert.equal(nextPlanStepIndex(approved,0,'billing',()=>true,blocked),1);
assert(blocked.has('ovh'));
assert.equal(nextPlanStepIndex(approved,1,'model_gone',()=>true,blocked),3,'OVH remains blocked across nonconsecutive rows');
assert.equal(nextPlanStepIndex(approved,0,'model_gone',x=>x.provider==='ovh'),2,'skip unapproved routes and continue with authorized nonadjacent model');
assert.equal(nextPlanStepIndex(approved,0,'billing',x=>x.provider==='ovh'),approved.length);
assert.equal(buildRankedTranslationPlan({...s,modelOrder:[local,entries[0]]})[1].skipped,'נדרש אישור שיתוף בענן');
const input=String.raw`[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial, 32 ,&H12345678,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,20,21,22,1
Style: Main,Arial, 32 ,&H12345678,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,20,21,22,1
Style: OP,Arial, 38 ,&H12345678,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,8,20,21,22,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 07, 0:00:01.012,0:00:03.23,Main, Actor,0,0,0,,{\move(20,30,40,50)\i1}Look!
Not at the light.
Dialogue: 1,0:00:03.50,0:00:04.00,OP,,0,0,0,,{\pos(540,420)\k60}Original {\k32}lyric.
Dialogue: 3,0:00:04.00,0:00:05.00,Default,,0,0,0,,`;
const doc = parseAssDocument(input);
assert.equal(doc.cues.length,3);
assert.equal(doc.cues[0].original,'Look!\nNot at the light.');
const exactPrefix=doc.cues[0].ass.prefix;
assert.match(exactPrefix,/Dialogue: 07, 0:00:01\.012/);
assert.equal(doc.cues[2].text,'');
doc.cues[0].text='תסתכל!\nלא על האור.';
doc.cues[1].text='עוד אור בחלון.';
const may=exportAssDocument(doc,doc.cues,{}, {typography:'may',fixRtlMarks:false});
assert(may.includes(exactPrefix));
assert.match(may,/Style: Main,Narkisim, 66 ,&H12345678/);
assert.match(may,/Style: OP,Narkisim, 75 ,&H12345678/);
assert.match(may,/\{\\pos\(540,420\)\}עוד אור בחלון\./);
assert(!may.includes('\\k60'));
assert(may.includes(String.raw`{\move(20,30,40,50)\i1}תסתכל! \N לא על האור.`));
const april=exportAssDocument(doc,doc.cues,{}, {typography:'april',legacyRtl:true});
assert.match(april,/Style: Default,Narkisim, 66 ,&H00FFFFFF,.*,-1,.*?,1,3,0,2,60,60,69,1/);
assert.match(april,/Style: Main,Narkisim, 75 ,&H00FFFFFF,.*?,60,60,45,1/);
assert.match(april,/0:00:01\.012,0:00:03\.23,Default,Actor,0,0,0,,!תסתכל \\N \.לא על האור/);
assert.match(april,/0:00:03\.50,0:00:04\.00,OP,,0,0,0,,\.עוד אור בחלון/);
assert.equal((april.match(/^Dialogue:/gm)||[]).length,3);
assert.equal((may.match(/^Dialogue:/gm)||[]).length,3);
assert.equal(legacyVisualAssText('זה נותן לכם 1,500 סיבובים!'),'!זה נותן לכם 1,500 סיבובים');
assert.equal(legacyVisualAssText('תשחזר את ה-MP שלך קודם!'),'!שלך קודם MP-תשחזר את ה');
assert.equal(legacyVisualAssText('פורטה, תני לי שיקוי MP!'),'!MP פורטה, תני לי שיקוי');
assert.equal(legacyVisualAssText('הוא אמר "עלובה."'),'."הוא אמר "עלובה');
assert.equal(legacyVisualAssText('היא צעקה "הצילו!"'),'"!היא צעקה "הצילו');
assert.match(exportToAss(doc.cues,{}, {typography:'may'}),/Style: Default,Narkisim,66,/);
const backup = readProjectBackup({ app:'Meir SubStudio', version:4, cues:doc.cues, assDoc:doc, aiContext:{customInstructions:''} });
assert.equal(backup.cues[0].ass.prefix,exactPrefix);
assert(backup.aiContext.customInstructionsPresent);
assert(!readProjectBackup({app:'Meir SubStudio',version:4,cues:[]}).aiContext.customInstructionsPresent);
console.log('PASS: editable rank persistence, planned order, approval/blocked-provider rules, ASS profile style fields, timing and cue counts, old RTL text, blank text, and project backup.');
