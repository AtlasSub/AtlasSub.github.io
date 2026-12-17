// Unit checks for the full-site backup: sealing, wrong password, tampering, validation, secret leak guard.
import assert from 'node:assert/strict';
import { sealKeys, openKeys, buildFullBackup, parseFullBackup, assertNoPlainSecrets, BackupError } from '../site-backup.js';
const keys = { modelscope: ['ms-dummy-key-one', 'ms-dummy-key-two'], pollinations: ['sk_dummyPollinations_1'], openrouter: ['sk-or-v1-dummyOpenRouterKeyA', 'sk-or-v1-dummyOpenRouterKeyB'] };
const sealed = await sealKeys(keys, 'correct horse battery');
const text = JSON.stringify(sealed);
for (const k of Object.values(keys).flat()) assert(!text.includes(k), 'no plaintext key in envelope');
assert.deepEqual(await openKeys(sealed, 'correct horse battery'), keys, 'all keys per provider round trip, order kept');
await assert.rejects(() => openKeys(sealed, 'wrong password!!'), (e) => e instanceof BackupError && /הסיסמה שגויה/.test(e.message));
await assert.rejects(() => openKeys(sealed, ''), BackupError);
const tampered = { ...sealed, ct: sealed.ct.slice(0, -8) + (sealed.ct.endsWith('AAAAAAAA') ? 'BBBBBBBB' : 'AAAAAAAA') };
await assert.rejects(() => openKeys(tampered, 'correct horse battery'), BackupError, 'tampered ciphertext rejected');
await assert.rejects(() => openKeys({ ...sealed, iter: 1 }, 'correct horse battery'), BackupError, 'weak iteration count rejected');
await assert.rejects(() => openKeys({ ...sealed, iter: 700000 }, 'correct horse battery'), BackupError, 'iteration count is bound to the ciphertext');
await assert.rejects(() => sealKeys(keys, 'short'), BackupError);
const again = await sealKeys(keys, 'correct horse battery');
assert.notEqual(again.salt, sealed.salt); assert.notEqual(again.ct, sealed.ct);
assert.throws(() => assertNoPlainSecrets(`x ${keys.modelscope[0]} y`, Object.values(keys).flat()), BackupError);
const project = { app: 'Meir SubStudio', version: 4, cues: [{ id: 'c1', start: 1, end: 2, original: 'Hi', text: 'שלום', style: {} }], assFontsBase64: [], globalStyle: {}, aiContext: {},
  };
const file = buildFullBackup({ project, settings: { ai: { provider: 'openrouter', rankedMode: false, modelOrder: [{ provider: 'openrouter', model: 'z-ai/glm-5.3:free' }], evil: 'x', modelscopeKey: 'leak' }, ass: { typography: 'april', legacyRtl: true }, player: { volume: 0.3, muted: true } },
  archives: [{ id: 'proj_1', name: 'A', cueCount: 1, snapshot: project }], previewFontsBase64: [], sealedKeys: sealed, appVersion: '1.8.20' });
const parsed = parseFullBackup(JSON.parse(JSON.stringify(file)), ['modelscope', 'pollinations', 'ovh', 'classic', 'openrouter']);
assert.equal(parsed.project.cues[0].text, 'שלום'); assert.equal(parsed.archives.length, 1);
assert.equal(parsed.settings.ai.provider, 'openrouter'); assert.equal(parsed.settings.ai.rankedMode, false);
assert(!('evil' in parsed.settings.ai) && !('modelscopeKey' in parsed.settings.ai), 'settings allowlist drops unknown and key fields');
assert.deepEqual(parsed.settings.player, { volume: 0.3, muted: true }); assert.equal(parsed.settings.ass.legacyRtl, true);
assert.throws(() => parseFullBackup({ app: 'x' }, []), BackupError);
assert.throws(() => parseFullBackup({ ...JSON.parse(JSON.stringify(file)), archives: [{ id: '../x', snapshot: project }] }, []), BackupError);
assert.throws(() => parseFullBackup({ ...JSON.parse(JSON.stringify(file)), project: { ...project, cues: [{ id: 'a', start: 2, end: 1, text: '' }] } }, []), BackupError);
// QA restore marks survive validation and are dropped when malformed
const marked = { ...project, cues: [{ ...project.cues[0], qaRestore: { text: { before: ['a', null, null], applied: ['b', null, null], kinds: ['punctuation'] }, time: { before: ['x'], applied: [3] } } }] };
const p2 = parseFullBackup({ ...JSON.parse(JSON.stringify(file)), project: marked }, []);
assert.deepEqual(Object.keys(p2.project.cues[0].qaRestore), ['text']);
console.log('PASS site backup: AES-GCM sealed keys for every provider, wrong password, tamper and iteration binding, allowlisted settings, strict validation, leak guard, QA marks');

const layout = { ...project, cues: [{ ...project.cues[0], position: {x:.35, y:.67, align:7}, background:{mode:'box',color:'#123456'} }] };
const withLayout = parseFullBackup({ ...JSON.parse(JSON.stringify(file)), project: layout }, []);
assert.deepEqual(withLayout.project.cues[0].position, {x:.35, y:.67, align:7});
assert.deepEqual(withLayout.project.cues[0].background, {mode:'box',color:'#123456'});
layout.cues[0].position = {x:1.1,y:0,align:2};
layout.cues[0].background = {mode:'box',color:'bad'};
const badLayout = parseFullBackup({ ...JSON.parse(JSON.stringify(file)), project: layout }, []);
assert.equal(badLayout.project.cues[0].position, undefined);
assert.equal(badLayout.project.cues[0].background, undefined);
console.log('PASS backup position and cue background round trip, bad values safely skipped');
