import {readProjectBackup, encodeBackupFonts, MAX_PROJECT_SIZE} from './project-backup.js';
import {cleanBackupSettings, assertNoPlainSecrets} from './site-backup.js';

const rateChoices = new Set([.5,.75,1,1.25,1.5,2]);
const text = (s, max) => typeof s === 'string' ? s.slice(0,max) : '';
const cleanTrack = (t) => t === 'original' ? t : Number.isInteger(t?.number) && t.number >= 0 ? {number:t.number, lang:text(t.lang,40),name:text(t.name,255)} : null;
const record = (x) => x && typeof x === 'object' && !Array.isArray(x);
const PROVIDER_IDS = ['modelscope','pollinations','ovh','openrouter','gemini','groq','cohere','requesty','zai','gonka','aion','huggingface','axforge','custom','local'];
export function cleanCloudUi(ui) {
  const approvals = {};
  if (record(ui?.approvals)) for (const id of PROVIDER_IDS)
    if (typeof ui.approvals[id] === 'boolean') approvals[id] = ui.approvals[id];
  const batchSizes = {};
  if (record(ui?.batchSizes)) for (const [route, size] of Object.entries(ui.batchSizes).slice(0, 80))
    if (/^[a-z]+:[^\s]{1,120}$/.test(route) && [30,20,15,10,7,5,3,2,1].includes(size)) batchSizes[route] = size;
  return {autoFollow:ui?.autoFollow !== false, subVisible:ui?.subVisible !== false,
    approvals, batchSizes,
    editingCueId: typeof ui?.editingCueId === 'string' ? ui.editingCueId.slice(0,128) : ''};
}
const err = () => { throw new Error('גיבוי הסנכרון אינו תקין. דבר לא שוחזר.'); };
function mediaMeta(m) {
  if (m == null) return null;
  if (!record(m) || !m.name || !Number.isSafeInteger(m.size) || m.size < 0 || !Number.isSafeInteger(m.lastModified) || m.lastModified < 0 || !Number.isFinite(m.currentTime) || m.currentTime < 0 || m.currentTime > 7 * 86400) err();
  return {name:text(m.name,512),size:m.size,lastModified:m.lastModified,currentTime:Math.round(m.currentTime*100)/100,
    playbackRate:rateChoices.has(m.playbackRate) ? m.playbackRate : 1,
    preferences:{audio:cleanTrack(m.preferences?.audio),subtitle:cleanTrack(m.preferences?.subtitle)}};
}
function allowPrefs(settings, providers) {
  const prefs = cleanBackupSettings(settings, providers);
  // Consent to send text to additional translation providers stays on the originating device.
  delete prefs.ai.crossCloudV182;
  return {...prefs, playbackRate:rateChoices.has(settings?.playbackRate) ? settings.playbackRate : 1};
}
const KEY_PROVIDERS = ["modelscope", "pollinations", "openrouter", "gemini", "groq", "ovh", "cohere", "alibaba", "requesty", "zai"];
export function cleanCloudKeys(raw) {
  const out = {};
  if (!record(raw)) return out;
  for (const provider of KEY_PROVIDERS) {
    const list = (Array.isArray(raw[provider]) ? raw[provider] : [])
      .filter((k) => typeof k === "string" && /^[!-~]{1,512}$/.test(k)).slice(0, 50);
    if (list.length) out[provider] = [...new Set(list)];
  }
  return out;
}
export function serializeCloud(snap, settings, providers, knownSecrets = []) {
  const assDoc = snap.assDoc ? {header:snap.assDoc.header,eventCols:snap.assDoc.eventCols,playResY:snap.assDoc.playResY} : null;
  const fonts = encodeBackupFonts(snap.assFonts || []);
  if (fonts.omitted) throw new Error('גופני ה-ASS חורגים מהמגבלה; דבר לא הועלה. הגיבוי המקומי לא השתנה.');
  // No spread from storage: project, file metadata and settings are distinct allowlists.
  const project = {app:'Meir SubStudio',version:4,projectId:snap.projectId,subFileName:snap.subFileName,expBaseName:snap.expBaseName,
    globalStyle:snap.globalStyle, cues:snap.cues, assDoc, assFontsBase64:fonts.data, extraSubTracks:snap.extraSubTracks, aiContext:snap.aiContext};
  const validated = readProjectBackup(project);
  // Preserve strictly typed cue fields and validated ASS instead of carrying arbitrary object keys.
  project.cues = validated.cues;
  project.assDoc = validated.assDoc;
  project.globalStyle = validated.globalStyle;
  project.extraSubTracks = validated.extraSubTracks;
  delete validated.aiContext.customInstructionsPresent;
  project.aiContext = validated.aiContext;
  const payload = {format:'meir-substudio-drive-v1', project, settings:allowPrefs(settings, providers), media:mediaMeta(snap.videoMeta),
    ui:cleanCloudUi(snap.ui)};
  if (!validated.projectId) err();
  // API keys sync only into the user's own private cloud account payload,
  // and only while his syncKeysToCloud toggle is on (default on, his
  // explicit request). With the toggle off, no key may appear anywhere.
  const includeKeys = settings?.ai?.syncKeysToCloud !== false;
  if (includeKeys) {
    const keys = cleanCloudKeys(Object.fromEntries(KEY_PROVIDERS.map((p) => [p, settings?.ai?.[`${p}Keys`]])));
    if (Object.keys(keys).length) payload.keys = keys;
  }
  const output = JSON.stringify(payload);
  const { keys: _keys, ...withoutKeys } = payload;
  assertNoPlainSecrets(JSON.stringify(withoutKeys), knownSecrets);
  if (new Blob([output]).size > MAX_PROJECT_SIZE) throw new Error('גיבוי הענן גדול מ-64 MB. הפרויקט נשאר שמור מקומית.');
  return output;
}
export function parseCloud(raw, providers) {
  if (raw?.format !== 'meir-substudio-drive-v1' || !record(raw.project) || !record(raw.settings) || !record(raw.ui) || (raw.media != null && !record(raw.media))) err();
  const project = readProjectBackup(raw.project);
  if (!project.projectId) err();
  return {project, settings:allowPrefs(raw.settings,providers), media:mediaMeta(raw.media), keys:cleanCloudKeys(raw.keys), ui:cleanCloudUi(raw.ui)};
}
