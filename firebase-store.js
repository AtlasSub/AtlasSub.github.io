import {CHUNK_SIZE, MAX_CHUNKS, unpackFirebase} from './firebase-backup.js';

export const configuredFirebase = config => /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(config?.projectId || '')
  && /^AIza[a-zA-Z0-9_-]{30,50}$/.test(config?.apiKey || '');
export class FirebaseError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
async function json(url, {signal, method = 'GET', body, token, form} = {}) {
  // Fixed destination, no redirects, no cookies, no credential or response logging.
  const response = await fetch(url, {method, redirect:'error',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
    headers:{...(token ? {Authorization:`Bearer ${token}`} : {}), ...(body ? {'Content-Type':form ? 'application/x-www-form-urlencoded' : 'application/json'} : {})},
    ...(body ? {body:form ? new URLSearchParams(body) : JSON.stringify(body)} : {})});
  if (!response.ok) {
    const info = await response.json().catch(() => null);
    throw new FirebaseError(response.status, info?.error?.status || (/^[A-Z0-9_]+$/.test(info?.error?.message || '') ? info.error.message : 'FIREBASE_ERROR'));
  }
  return response.json();
}
const asAccount = (raw,email) => ({uid:raw.localId || raw.user_id, email:raw.email || email,
  token:raw.idToken || raw.id_token, refresh:raw.refreshToken || raw.refresh_token,
  expires:Date.now() + (Number(raw.expiresIn || raw.expires_in) || 3600) * 1000});
export const validAccount = a => /^[a-zA-Z0-9_-]{1,128}$/.test(a?.uid || '') && typeof a.email === 'string'
  && typeof a.token === 'string' && a.token.length > 10 && typeof a.refresh === 'string' && a.refresh.length > 1 && Number.isFinite(a.expires);
export async function signInFirebase(config, email, password, signal, root = 'https://identitytoolkit.googleapis.com') {
  const account = asAccount(await json(`${root}/v1/accounts:signInWithPassword?key=${encodeURIComponent(config.apiKey)}`,
    {body:{email,password,returnSecureToken:true}, method:'POST', signal}),email);
  if (!validAccount(account)) throw new FirebaseError(401,'INVALID_ACCOUNT');
  return account;
}
export async function refreshFirebase(config, account, signal, root = 'https://securetoken.googleapis.com') {
  const raw = await json(`${root}/v1/token?key=${encodeURIComponent(config.apiKey)}`,
    {body:{grant_type:'refresh_token',refresh_token:account.refresh}, form:true, method:'POST', signal});
  const next = {...asAccount(raw, account.email), name:account.name || '', photo:account.photo || ''};
  if (!validAccount(next) || next.uid !== account.uid) throw new FirebaseError(401,'INVALID_ACCOUNT');
  return next;
}
const base64 = bytes => {
  let out = '';
  for (let i=0; i<bytes.length; i+=16384) out += String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(out);
};
const digestRE = /^[a-f0-9]{64}$/;
export function firebaseStore(config, uid, token, signal, root = 'https://firestore.googleapis.com') {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) throw new FirebaseError(401,'INVALID_ACCOUNT');
  const db = `projects/${config.projectId}/databases/(default)/documents`;
  const path = `${db}/meirSubStudioBackupV1/${uid}`;
  const slot = i => `${path}/substudioChunks/${i}`;
  const read = name => json(`${root}/v1/${name}`,{signal,token});
  const commit = writes => json(`${root}/v1/${db}:commit`,{method:'POST',body:{writes},signal,token});
  return {
    async head() {
      let d;
      try { d = await read(path); }
      catch (e) { if (e.status === 404 && e.code === 'NOT_FOUND') return null; throw e; }
      const head = {count:Number(d.fields?.count?.integerValue),digest:d.fields?.digest?.stringValue,
        savedAt:d.fields?.savedAt?.timestampValue, updateTime:d.updateTime};
      if (Number(d.fields?.version?.integerValue) !== 1 || head.count < 1 || head.count > MAX_CHUNKS || !Number.isInteger(head.count)
          || !digestRE.test(head.digest || '') || !Number.isFinite(Date.parse(head.savedAt)) || !Number.isFinite(Date.parse(head.updateTime))) throw new FirebaseError(422,'INVALID_BACKUP');
      return head;
    },
    async get(head) {
      try {
        const chunks = await Promise.all(Array.from({length:head.count}, async (_,i) => {
          const d = await read(slot(i)), base = d.fields?.data?.bytesValue;
          if (typeof base !== 'string' || base.length > Math.ceil(CHUNK_SIZE/3)*4 || d.fields?.digest?.stringValue !== head.digest) throw new FirebaseError(422,'INVALID_BACKUP');
          return {digest:head.digest, data:Uint8Array.from(atob(base), c=>c.charCodeAt(0))};
        }));
        return await unpackFirebase(head,chunks);
      } catch (e) { if (e instanceof FirebaseError && ![404,422].includes(e.status)) throw e; throw new FirebaseError(422,'INVALID_BACKUP'); }
    },
    async put(previous, packed) {
      const {chunks, digest} = packed, count = chunks.length;
      if (!digestRE.test(digest || '') || count < 1 || count > MAX_CHUNKS || chunks.some(c=>!c.length || c.length>CHUNK_SIZE)) throw new FirebaseError(422,'INVALID_BACKUP');
      const writes = [{update:{name:path,fields:{version:{integerValue:'1'},digest:{stringValue:digest},count:{integerValue:String(count)}}},
        updateTransforms:[{fieldPath:'savedAt',setToServerValue:'REQUEST_TIME'}],
        currentDocument:previous ? {updateTime:previous.updateTime} : {exists:false}}];
      chunks.forEach((data,i) => writes.push({update:{name:slot(i),fields:{digest:{stringValue:digest},data:{bytesValue:base64(data)}}}}));
      for (let i=count;i<(previous?.count || 0);i++) writes.push({delete:slot(i)});
      const result = await commit(writes);
      if (!Number.isFinite(Date.parse(result.writeResults?.[0]?.updateTime)) || !Number.isFinite(Date.parse(result.commitTime))) throw new FirebaseError(502,'UNKNOWN_COMMIT');
      return {count,digest,savedAt:result.commitTime,updateTime:result.writeResults[0].updateTime};
    }
  };
}

const FIRESTORE_API = 'https://firestore.googleapis.com';
const UID = /^[a-zA-Z0-9_-]{1,128}$/;
export const ASS_PRESETS = Object.freeze({custom:'עיצוב מותאם אישית',source:'עיצוב מקור',may:'תבנית מאי',april:'תבנית אפריל'});
export const BUILTIN_DEFAULTS = Object.freeze({assPreset:'custom',batchSize:35,autoFollow:true});
export const validSharedDefaults = d => !!d && Object.hasOwn(ASS_PRESETS,d.assPreset)
  && [20,35,50].includes(d.batchSize) && typeof d.autoFollow === 'boolean';

function metaStore(config, token, signal, root) {
  const docs = `projects/${config.projectId}/databases/(default)/documents`;
  return {
    async read(path) {
      try {
        const doc = await json(`${root}/v1/${docs}/${path}`,{signal, token});
        if (!doc.fields || !Number.isFinite(Date.parse(doc.updateTime))) throw new FirebaseError(422,'INVALID_SETTINGS');
        return doc;
      } catch (error) {
        if (error.status === 404 && error.code === 'NOT_FOUND') return null;
        throw error;
      }
    },
    async write(path, previous, fields) {
      await json(`${root}/v1/${docs}:commit`,{signal,token,method:'POST',body:{writes:[{
        update:{name:`${docs}/${path}`,fields},
        updateTransforms:[{fieldPath:'updatedAt',setToServerValue:'REQUEST_TIME'}],
        currentDocument:previous ? {updateTime:previous.updateTime} : {exists:false}
      }]}});
    }
  };
}
const DEFAULTS_PATH = 'meirSubStudioConfigV1/sharedDefaults';
const POLICY_PATH = 'meirSubStudioConfigV1/backupPolicy';
const accessPath = uid => {
  if (!UID.test(uid)) throw new FirebaseError(400,'INVALID_ACCOUNT');
  return `meirSubStudioCloudAccessV1/${uid}`;
};
const resource = (doc, value) => doc ? {value, updateTime:doc.updateTime, updatedAt:doc.fields.updatedAt?.timestampValue} : null;
async function readDefaults(store) {
  const doc = await store.read(DEFAULTS_PATH);
  if (!doc) return null;
  const value = {assPreset:doc.fields.assPreset?.stringValue, batchSize:Number(doc.fields.batchSize?.integerValue), autoFollow:doc.fields.autoFollow?.booleanValue};
  if (!validSharedDefaults(value)) throw new FirebaseError(422,'INVALID_SETTINGS');
  return resource(doc,value);
}
export function readPublicSubstudioDefaults(config, signal, root = FIRESTORE_API) {
  return readDefaults(metaStore(config,null,signal,root));
}
export function firebaseAdminStore(config, account, signal, root = FIRESTORE_API) {
  const store = metaStore(config,account.token,signal,root);
  const admin = async () => {
    const docs = `projects/${config.projectId}/databases/(default)/documents`;
    const name = `${docs}/meirSubStudioConfigV1/adminProbe`;
    try {
      // batchGet explicitly distinguishes an authorized read of a missing
      // document from unrelated 404s (e.g. a misconfigured database).
      const reply = await json(`${root}/v1/${docs}:batchGet`,{
        method:'POST',body:{documents:[name]},signal,token:account.token});
      if (reply?.length === 1 && (reply[0]?.missing === name || reply[0]?.found?.name === name)) return true;
      throw new FirebaseError(502,'INVALID_ADMIN_PROBE');
    } catch (e) {
      if (e.status === 403 && e.code === 'PERMISSION_DENIED') return false;
      throw e;
    }
  };
  return {
    admin,
    async access(uid = account.uid) {
      const doc = await store.read(accessPath(uid));
      const value = doc?.fields.status?.stringValue;
      if (doc && !['approved','suspended'].includes(value)) throw new FirebaseError(422,'INVALID_SETTINGS');
      return resource(doc,value);
    },
    async setAccess(uid, previous, status) {
      if (!['approved','suspended'].includes(status)) throw new FirebaseError(400,'INVALID_SETTINGS');
      await store.write(accessPath(uid),previous,{status:{stringValue:status}});
    },
    async policy() {
      const doc = await store.read(POLICY_PATH);
      const value = doc?.fields.requireApproval?.booleanValue;
      if (doc && typeof value !== 'boolean') throw new FirebaseError(422,'INVALID_SETTINGS');
      return resource(doc,value);
    },
    async setPolicy(previous, requireApproval) {
      if (typeof requireApproval !== 'boolean') throw new FirebaseError(400,'INVALID_SETTINGS');
      await store.write(POLICY_PATH,previous,{requireApproval:{booleanValue:requireApproval}});
    },
    defaults: () => readDefaults(store),
    async setDefaults(previous, value) {
      if (!validSharedDefaults(value)) throw new FirebaseError(400,'INVALID_SETTINGS');
      await store.write(DEFAULTS_PATH,previous,{assPreset:{stringValue:value.assPreset},batchSize:{integerValue:String(value.batchSize)},autoFollow:{booleanValue:value.autoFollow}});
    }
  };
}
