// Static-site integration using Google Identity Services and Drive appDataFolder only.
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const SCOPES = `${DRIVE_SCOPE} openid email`;
export const GIS_SCRIPT = 'https://accounts.google.com/gsi/client';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const USERINFO = 'https://openidconnect.googleapis.com/v1/userinfo';
const KIND = 'substudio-live-v1';
const FILE = 'Meir-SubStudio-Sync-v1.json.gz';
const ID = /^[a-f0-9]{32}$/;
const SIG = /^[a-f0-9]{64}$/;
const DRIVE_ID = /^[\w-]{1,150}$/;
const CONTENT_MAX = 64 * 1024 * 1024;
const MAX_DEVICES = 25;
export const cloudId = () => crypto.randomUUID().replaceAll('-', '');
export const isClientId = (x) => typeof x === 'string' && /^[\w-]{8,160}\.apps\.googleusercontent\.com$/.test(x);
const cloudError = (code, status) => Object.assign(new Error(code), {code, status});

let scriptLoad;
export function loadGoogleIdentity() {
  if (globalThis.google?.accounts?.oauth2) return Promise.resolve();
  if (scriptLoad) return scriptLoad;
  scriptLoad = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = GIS_SCRIPT; script.async = true;
    const fail = () => { clearTimeout(timer); script.remove(); scriptLoad = undefined; reject(cloudError('google-library')); };
    const timer = setTimeout(fail, 12000);
    script.onload = () => { clearTimeout(timer); globalThis.google?.accounts?.oauth2 ? resolve() : fail(); };
    script.onerror = fail;
    document.head.append(script);
  });
  return scriptLoad;
}

// Call directly from a click once the library has loaded. The token stays in this tab's memory.
export function requestGoogleToken(clientId, {hint, switchAccount = false} = {}) {
  if (!isClientId(clientId)) return Promise.reject(cloudError('client-id'));
  return new Promise((resolve, reject) => {
    const oauth = globalThis.google?.accounts?.oauth2;
    if (!oauth) { reject(cloudError('google-library')); return; }
    let done = false;
    const finish = (fn, arg) => { if (!done) { done = true; clearTimeout(timer); fn(arg); } };
    const timer = setTimeout(() => finish(reject, cloudError('google-timeout')), 90000);
    try {
      const client = oauth.initTokenClient({client_id: clientId, scope: SCOPES, include_granted_scopes: false,
        callback: (response) => {
          const granted = new Set(String(response?.scope || '').split(/\s+/));
          if (response?.error || typeof response?.access_token !== 'string') return finish(reject, cloudError('google-consent'));
          if (!granted.has(DRIVE_SCOPE) || !granted.has('openid') || !(granted.has('email') || granted.has('https://www.googleapis.com/auth/userinfo.email'))) return finish(reject, cloudError('google-scope'));
          if ([...granted].some(value => /^https:\/\/www\.googleapis\.com\/auth\/drive(?:\.|$)/.test(value) && value !== DRIVE_SCOPE)) return finish(reject, cloudError('google-scope'));
          const ttl = Number(response.expires_in);
          if (!Number.isFinite(ttl) || ttl <= 0) return finish(reject, cloudError('google-token'));
          finish(resolve, {token: response.access_token, expiresAt: Date.now() + ttl * 1000});
        }, error_callback: () => finish(reject, cloudError('google-popup'))});
      client.requestAccessToken({prompt: !hint || switchAccount ? 'select_account' : '', ...(hint && !switchAccount ? {hint} : {})});
    } catch { finish(reject, cloudError('google-popup')); }
  });
}

async function guardedFetch(fetcher, url, token, signal, extra = {}) {
  const res = await fetcher(url, {...extra, signal, credentials: 'omit', cache: 'no-store', redirect: 'error',
    headers: {...extra.headers, Authorization: `Bearer ${token}`}});
  if (!res.ok) throw cloudError(res.status === 401 ? 'google-token' : `drive-${res.status}`, res.status);
  return res;
}
export async function googleAccount(token, signal, fetcher = fetch) {
  const response = await guardedFetch(fetcher, USERINFO, token, signal);
  const obj = await response.json();
  if (typeof obj?.sub !== 'string' || !/^[\w-]{1,128}$/.test(obj.sub) || typeof obj.email !== 'string' || obj.email.length > 254 || !obj.email.includes('@') || obj.email_verified !== true) throw cloudError('google-identity');
  return {sub: obj.sub, email: obj.email};
}

export async function textDigest(s) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
}
const clockEntries = (clock) => Object.entries(clock || {});
export const dominates = (a, b) => clockEntries(b).every(([k, n]) => (a[k] || 0) >= n) && clockEntries(a).some(([k, n]) => n > (b[k] || 0));
export function revisionHeads(rows) {
  const unique = [...new Map(rows.map(r => [r.rev, r])).values()];
  return unique.filter(a => !unique.some(b => a !== b && dominates(b.clock, a.clock)));
}
export function nextRevision(heads, device, sig) {
  if (!ID.test(device) || !SIG.test(sig)) throw cloudError('format');
  const clock = {};
  for (const row of heads) for (const [key, n] of clockEntries(row.clock)) clock[key] = Math.max(clock[key] || 0, n);
  if ((clock[device] || 0) >= 999999999) throw cloudError('cloud-limit');
  clock[device] = (clock[device] || 0) + 1;
  if (Object.keys(clock).length > MAX_DEVICES) throw cloudError('cloud-limit');
  return {rev: cloudId(), sig, clock, by:device};
}
export const headIds = (heads) => heads.map(h => h.rev).sort().join(',');
// Pure decision: an unseen remote state always stops automatic writes, even when local is dirty.
export function syncDecision({owner, binding, heads, digest, projectId}) {
  if (!binding || binding.owner !== owner) return 'attach';
  if (heads.length !== 1) return heads.length ? 'conflict' : 'remote-missing';
  const [head] = heads;
  if (head.rev !== binding.rev) return head.sig === digest ? 'recover-write' : digest === binding.digest ? 'remote-newer' : 'conflict';
  if (digest === binding.digest) return 'current';
  return projectId !== binding.projectId ? 'project-changed' : 'push';
}
function fromDrive(file) {
  const p = file.appProperties;
  if (!p || p.kind !== KIND || !DRIVE_ID.test(file.id) || !ID.test(p.rev) || !SIG.test(p.sig) || !Number.isFinite(Date.parse(file.createdTime))) throw cloudError('remote-format');
  const clock = {};
  for (const [key, raw] of Object.entries(p)) {
    if (!key.startsWith('v_')) continue;
    const id = key.slice(2), n = Number(raw);
    if (!ID.test(id) || !Number.isSafeInteger(n) || n < 1 || n > 999999999) throw cloudError('remote-format');
    clock[id] = n;
  }
  if (!Object.keys(clock).length || Object.keys(clock).length > MAX_DEVICES) throw cloudError('remote-format');
  return {id: file.id, rev: p.rev, sig: p.sig, clock, by:ID.test(p.by || '') && clock[p.by] ? p.by : null, created: Date.parse(file.createdTime)};
}
async function unpack(response) {
  if (!response.body || typeof DecompressionStream !== 'function') throw cloudError('compression');
  const read = response.body.pipeThrough(new DecompressionStream('gzip')).getReader();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  const parts = []; let size = 0;
  try {
    while (true) {
      const {value, done} = await read.read(); if (done) break;
      size += value.byteLength;
      if (size > CONTENT_MAX) throw cloudError('size');
      parts.push(decoder.decode(value, {stream:true}));
    }
    return parts.join('') + decoder.decode();
  } catch (e) { await read.cancel().catch(() => {}); throw e; }
}
export function driveStore(token, signal, fetcher = fetch) {
  const call = (url, opts) => guardedFetch(fetcher, url, token, signal, opts);
  return {
    async list() {
      let pageToken = ''; const rows = [];
      for (let page = 0; page < 30; page++) {
        const params = new URLSearchParams({spaces:'appDataFolder', q:`name = '${FILE}'`, pageSize:'100', fields:'nextPageToken,incompleteSearch,files(id,createdTime,appProperties)'});
        if (pageToken) params.set('pageToken', pageToken);
        const r = await (await call(`${DRIVE}/files?${params}`)).json();
        if (r.incompleteSearch || !Array.isArray(r.files)) throw cloudError('drive-list');
        rows.push(...r.files.map(fromDrive));
        pageToken = r.nextPageToken;
        if (!pageToken) return rows;
      }
      throw cloudError('cloud-limit');
    },
    async fetch(row) {
      if (!DRIVE_ID.test(row.id)) throw cloudError('remote-format');
      const text = await unpack(await call(`${DRIVE}/files/${encodeURIComponent(row.id)}?alt=media`));
      if (await textDigest(text) !== row.sig) throw cloudError('remote-integrity');
      try { return JSON.parse(text); } catch { throw cloudError('remote-format'); }
    },
    async append(row, text) {
      if (typeof CompressionStream !== 'function') throw cloudError('compression');
      const input = new Blob([text], {type:'application/json'});
      if (input.size > CONTENT_MAX) throw cloudError('size');
      const packed = await new Response(input.stream().pipeThrough(new CompressionStream('gzip'))).blob();
      const delimiter = `substudio_${cloudId()}`;
      const appProperties = {kind: KIND, rev: row.rev, sig: row.sig, by:row.by, ...Object.fromEntries(clockEntries(row.clock).map(([k,n]) => [`v_${k}`, String(n)]))};
      const metadata = {name:FILE, mimeType:'application/gzip', parents:['appDataFolder'], appProperties};
      if (packed.size > 5 * 1024 * 1024) {
        const session = await call(`${UPLOAD}/files?uploadType=resumable&fields=id,createdTime,appProperties`, {method:'POST', body:JSON.stringify(metadata), headers:{'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':'application/gzip','X-Upload-Content-Length':String(packed.size)}});
        const target = new URL(session.headers.get('Location') || 'about:blank');
        if (target.origin !== 'https://www.googleapis.com' || target.pathname !== '/upload/drive/v3/files' || !target.searchParams.has('upload_id')) throw cloudError('drive-upload');
        return fromDrive(await (await call(target, {method:'PUT',body:packed,headers:{'Content-Type':'application/gzip'}})).json());
      }
      const payload = new Blob([`--${delimiter}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${delimiter}\r\nContent-Type: application/gzip\r\n\r\n`, packed, `\r\n--${delimiter}--\r\n`]);
      const r = await call(`${UPLOAD}/files?uploadType=multipart&fields=id,createdTime,appProperties`, {method:'POST', body:payload, headers:{'Content-Type':`multipart/related; boundary=${delimiter}`}});
      return fromDrive(await r.json());
    },
    async remove(row) {
      if (!DRIVE_ID.test(row.id)) throw cloudError('remote-format');
      try { await call(`${DRIVE}/files/${encodeURIComponent(row.id)}`, {method:'DELETE'}); }
      catch (e) { if (e.status !== 404) throw e; }
    }
  };
}
export function pruneCandidates(rows, now = Date.now()) {
  const heads = revisionHeads(rows);
  // Keep every unresolved branch, the newest 12 superseded copies and at least an hour.
  // Limit deletes per sweep. A previously absent offline branch will be visible even if its old parent was pruned.
  return rows.filter(r => heads.some(h => dominates(h.clock, r.clock))).sort((a,b) => b.created - a.created)
    .slice(12).filter(r => now - r.created > 60 * 60 * 1000).slice(0, 8);
}
