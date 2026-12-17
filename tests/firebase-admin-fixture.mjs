// Loopback-only fixtures. No Google or production Firebase traffic.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
export const projectId = 'demo-substudio';
export const localConfig = {projectId,apiKey:'AIza000000000000000000000000000000000000'};
export const originalRules = await readFile(new URL('../firestore.rules',import.meta.url),'utf8');
export const approvedEmails = [...originalRules.matchAll(/^\s*'([^'\s]+@[^'\s]+)'[,;]?\s*$/gm)].map(m=>m[1]);
assert.equal(approvedEmails.length,2);
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9099');
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8087');
export async function publishLocalRules(content) {
  const r = await fetch(`http://127.0.0.1:8087/emulator/v1/projects/${projectId}:securityRules`,{
    method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({ignore_errors:false,rules:{files:[{name:'security.rules',content}]}})
  });
  const result = await r.json();
  assert(r.ok && !result.issues?.some(x=>x.severity==='ERROR'),JSON.stringify(result));
}
export async function seedLocalGoogle(email, origin = 'http://localhost') {
  const credential = JSON.stringify({sub:`local-${email}`,email,email_verified:true});
  const r = await fetch(`http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=${localConfig.apiKey}`,{
    method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(8000),
    body:JSON.stringify({requestUri:origin,postBody:new URLSearchParams({id_token:credential,providerId:'google.com'}).toString(),returnSecureToken:true}),
  });
  const d = await r.json();
  assert(r.ok && d.idToken && d.localId,JSON.stringify(d.error || {}));
  const claims = JSON.parse(Buffer.from(d.idToken.split('.')[1],'base64url'));
  assert.equal(claims.firebase.sign_in_provider,'google.com');
  assert.equal(claims.email_verified,true);
  return {uid:d.localId,email:d.email,token:d.idToken,refresh:d.refreshToken,expires:claims.exp*1000};
}
