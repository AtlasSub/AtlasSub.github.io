import {initializeApp,initializeAuth,inMemoryPersistence,browserPopupRedirectResolver,GoogleAuthProvider,signInWithPopup,signOut} from './vendor/firebase/auth-popup.js';
import {FirebaseError,configuredFirebase,validAccount} from './firebase-store.js';

const codes = Object.freeze({
  'auth/popup-closed-by-user':'GOOGLE_POPUP_CLOSED',
  'auth/cancelled-popup-request':'GOOGLE_POPUP_CLOSED',
  'auth/popup-blocked':'GOOGLE_POPUP_BLOCKED',
  'auth/web-storage-unsupported':'GOOGLE_POPUP_BLOCKED',
  'auth/operation-not-supported-in-this-environment':'GOOGLE_POPUP_BLOCKED',
  'auth/unauthorized-domain':'GOOGLE_DOMAIN',
  'auth/operation-not-allowed':'GOOGLE_DISABLED',
  'auth/account-exists-with-different-credential':'GOOGLE_ACCOUNT_LINK_REQUIRED',
  'auth/network-request-failed':'GOOGLE_NETWORK',
  'auth/user-disabled':'USER_DISABLED'
});

// Using a local, modular copy of the Firebase Auth browser SDK avoids loading
// arbitrary third-party code before the user asks to open Google's sign-in popup.
// Firebase receives an identity grant, never a Google Drive permission grant.
export function createFirebaseGoogleSignin(config) {
  if (!configuredFirebase(config)) throw new FirebaseError(400,'INVALID_ARGUMENT');
  const {apiKey,projectId} = config;
  const authDomain = /^[a-z0-9.-]+\.firebaseapp\.com$/.test(config.authDomain || '') ? config.authDomain : `${projectId}.firebaseapp.com`;
  const app = initializeApp({apiKey,projectId,authDomain},'MeirSubStudioGoogle');
  const auth = initializeAuth(app,{persistence:inMemoryPersistence});
  return async (signal) => {
    try {
      if (signal.aborted) throw signal.reason;
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({prompt:'select_account'});
      const {user} = await signInWithPopup(auth,provider,browserPopupRedirectResolver);
      if (signal.aborted) throw signal.reason;
      const token = await user.getIdTokenResult();
      if (signal.aborted) throw signal.reason;
      const account = {uid:user.uid,email:user.email || '',name:user.displayName || '',photo:user.photoURL || '',token:token.token,refresh:user.refreshToken,expires:Date.parse(token.expirationTime)};
      if (!validAccount(account) || token.signInProvider !== 'google.com' || token.claims.email_verified !== true) {
        throw new FirebaseError(400,'GOOGLE_ACCOUNT_UNVERIFIED');
      }
      return account;
    } catch (error) {
      if (signal.aborted || error instanceof FirebaseError) throw error;
      throw new FirebaseError(400,codes[error?.code] || 'GOOGLE_SIGNIN_FAILED');
    } finally {
      // The site's existing tab-local Firebase session now owns the short-lived
      // token and refresh flow. Do not add a second browser-persistent session.
      await signOut(auth).catch(() => {});
    }
  };
}
