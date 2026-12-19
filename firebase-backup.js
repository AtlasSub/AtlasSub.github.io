import {serializeCloud, parseCloud} from './cloud-backup.js';
import {readProjectBackup, encodeBackupFonts} from './project-backup.js';
import {assertNoPlainSecrets} from './site-backup.js';

const FORMAT = 'meir-substudio-firebase-v1';
const ARCHIVE_LIMIT = 60;
export const RAW_LIMIT = 64 * 1024 * 1024;
export const CHUNK_SIZE = 640000, MAX_CHUNKS = 7, ZIP_LIMIT = 4194304;
const rates = new Set([.5,.75,1,1.25,1.5,2]);
const id = /^[a-z0-9_-]{1,96}$/i;
const digestPattern = /^[a-f0-9]{64}$/;
const bad = () => new Error('עותק Firebase פגום או לא נתמך. דבר לא שוחזר.');
const limit = () => new Error('הגיבוי חורג ממגבלת Firebase לגרסה זו. העותק הקודם בענן נשמר; השתמש בגיבוי מקומי מלא.');
const fonts = (items) => {
  const packed = encodeBackupFonts(items || []);
  if (packed.omitted) throw limit();
  return packed.data;
};
const archiveMetadata = (row) => {
  if (!id.test(row?.id || '') || !row.snapshot || typeof row.snapshot !== 'object') throw bad();
  return {id: row.id, ...(row.kind === 'named-version' ? {kind: row.kind} : {}),
    name: typeof row.name === 'string' ? row.name.slice(0,255) : '',
    updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt.slice(0,40) : ''};
};
const exportOptions = (options) => ({cleanRomaji:options?.cleanRomaji === true, fixRtl:options?.fixRtl !== false,
  muxFormat:options?.muxFormat === 'srt' ? 'srt' : 'ass', includeOrigEn:options?.includeOrigEn !== false});
export function captureFirebase(snap, settings, providers, archives, previewFonts, knownSecrets) {
  if (archives.length > ARCHIVE_LIMIT) throw limit();
  // The Drive serializer already knows the allowlisted active project, settings and media metadata.
  const clean = JSON.parse(serializeCloud(snap, settings, providers));
  const saved = archives.map(row => {
    const meta = archiveMetadata(row);
    const {project} = JSON.parse(serializeCloud({...row.snapshot,
      projectId: row.snapshot.projectId || row.id, videoMeta: null}, {}, providers));
    return {...meta, snapshot: project};
  });
  const output = JSON.stringify({format:FORMAT, active:clean, drawerOpen:snap.ui?.drawerOpen === true,
    archives:saved, previewFonts:fonts(previewFonts), export:exportOptions(settings.export)});
  // Keys live only in active.keys of the user's own Firebase payload when
  // his toggle is on; everywhere else a plain secret is still a hard stop.
  const {keys: _keys, ...activeWithoutKeys} = clean;
  assertNoPlainSecrets(JSON.stringify({...JSON.parse(output), active:activeWithoutKeys}), knownSecrets);
  if (new Blob([output]).size > RAW_LIMIT) throw limit();
  return output;
}
export function parseFirebase(text, providers) {
  if (typeof text !== 'string' || text.length > RAW_LIMIT) throw bad();
  let raw;
  try { raw = JSON.parse(text); } catch { throw bad(); }
  if (raw?.format !== FORMAT || !Array.isArray(raw.archives) || raw.archives.length > ARCHIVE_LIMIT || !Array.isArray(raw.previewFonts)) throw bad();
  const active = parseCloud(raw.active, providers);
  const ids = new Set();
  const archives = raw.archives.map(row => {
    const meta = archiveMetadata(row), snapshot = readProjectBackup(row.snapshot);
    if (ids.has(meta.id)) throw bad();
    ids.add(meta.id);
    return {...meta, snapshot, cueCount:snapshot.cues.length};
  });
  const previewFonts = readProjectBackup({app:'Meir SubStudio',version:4,cues:[],assFontsBase64:raw.previewFonts}).assFonts;
  return {active, archives, previewFonts, drawerOpen:raw.drawerOpen === true, export:exportOptions(raw.export)};
}
export function firebaseSession({active, drawerOpen}) {
  const {project, settings, media, ui} = active;
  return {...project, videoMeta:media, requireVideoMatch:true, playbackRate:rates.has(settings.playbackRate) ? settings.playbackRate : 1,
    ui:{...ui, drawerOpen}};
}
async function consume(stream, limitBytes) {
  const reader = stream.getReader(), parts = [];
  let size = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      if ((size += value.byteLength) > limitBytes) { await reader.cancel().catch(() => {}); throw limit(); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}
export async function firebaseDigest(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2,'0')).join('');
}
export async function packFirebase(text) {
  const plain = new TextEncoder().encode(text);
  if (!plain.length || plain.length > RAW_LIMIT) throw limit();
  const digest = await firebaseDigest(plain);
  const zipped = await consume(new Blob([plain]).stream().pipeThrough(new CompressionStream('gzip')), ZIP_LIMIT);
  const chunks = [];
  for (let i = 0; i < zipped.length; i += CHUNK_SIZE) chunks.push(zipped.subarray(i,i + CHUNK_SIZE));
  return {digest, chunks};
}
export async function unpackFirebase(head, chunks) {
  if (!digestPattern.test(head?.digest || '') || !Number.isInteger(head.count) || head.count < 1 || head.count > MAX_CHUNKS || chunks.length !== head.count
      || chunks.some((chunk,i) => chunk.digest !== head.digest || !chunk.data.length || chunk.data.length > CHUNK_SIZE || (i < chunks.length - 1 && chunk.data.length !== CHUNK_SIZE))
      || chunks.reduce((n,c) => n+c.data.length,0) > ZIP_LIMIT) throw bad();
  let plain;
  try { plain = await consume(new Blob(chunks.map(c => c.data)).stream().pipeThrough(new DecompressionStream('gzip')), RAW_LIMIT); } catch { throw bad(); }
  if (await firebaseDigest(plain) !== head.digest) throw bad();
  return new TextDecoder('utf-8', {fatal:true}).decode(plain);
}
