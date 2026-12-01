'use client';

/* Phone sign-in with Firebase, as in the iOS app: Firebase texts the code and confirms it in
   the browser; our server then checks Firebase's ID token before signing in to the backend.
   Loaded on demand so the Firebase SDK isn't in the app's first download. */

import type { ConfirmationResult, RecaptchaVerifier } from 'firebase/auth';

let pending: ConfirmationResult | null = null;
let verifier: RecaptchaVerifier | null = null;

async function auth() {
  const { initializeApp, getApps } = await import('firebase/app');
  const { getAuth } = await import('firebase/auth');
  const existing = getApps()[0];
  // Must be a Firebase *Web* app's config: an iOS app's API key fails phone sign-in with auth/invalid-app-credential.
  const app = existing ?? initializeApp({
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  });
  if (!existing) await startAppCheck(app);
  return getAuth(app);
}

/*
 * The Firebase project enforces App Check on Authentication, so sign-in requests must carry an
 * App Check token (otherwise: auth/firebase-app-check-token-is-invalid). The web app proves itself
 * with Fraud Defense (reCAPTCHA Enterprise) — the console's classic reCAPTCHA v3 option is deprecated.
 * Local development uses a debug token registered in the Firebase console.
 */
async function startAppCheck(app: import('firebase/app').FirebaseApp) {
  const siteKey = process.env.NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY;
  const debugToken = process.env.NEXT_PUBLIC_FIREBASE_APPCHECK_DEBUG_TOKEN;
  if (!siteKey && !debugToken) return;
  if (debugToken && process.env.NODE_ENV !== 'production') {
    (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string }).FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken;
  }
  const { initializeAppCheck, ReCaptchaEnterpriseProvider } = await import('firebase/app-check');
  // In debug mode the provider is never asked for a token, so a placeholder key is enough locally.
  initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(siteKey || 'debug-mode'), isTokenAutoRefreshEnabled: true });
}

const MESSAGES: Record<string, string> = {
  'auth/invalid-phone-number': 'That phone number doesn’t look right. Check it and try again.',
  'auth/too-many-requests': 'Too many attempts. Please wait a few minutes and try again.',
  'auth/quota-exceeded': 'We can’t send codes right now. Please try again later.',
  'auth/invalid-verification-code': 'That code isn’t right. Check the text and try again.',
  'auth/code-expired': 'That code has expired. Send a new one.',
  'auth/captcha-check-failed': 'The security check failed. Reload the page and try again.',
  'auth/unauthorized-domain': 'Sign-in isn’t enabled for this website yet.',
  'auth/firebase-app-check-token-is-invalid': 'This website couldn’t pass the security check. Reload the page and try again.',
  'auth/network-request-failed': 'You’re offline. Check your connection and try again.',
};
/** A readable message; unknown errors keep Firebase's code so support can tell what happened. */
export function firebaseMessage(error: unknown) {
  const code = (error as { code?: string })?.code ?? '';
  console.warn('[firebase]', code || error);
  if (MESSAGES[code]) return MESSAGES[code];
  // No Firebase code: usually reCAPTCHA / App Check (e.g. this domain isn't allowed for the site key).
  const detail = code ? code.replace('auth/', '') : String((error as { message?: string })?.message ?? '').slice(0, 120);
  return `We couldn’t send the code. Please try again.${detail ? ` (${detail})` : ''}`;
}

/** Texts a code to `phone` (E.164). `buttonId` hosts the invisible reCAPTCHA. Throws with a readable message. */
export async function sendCode(phone: string, buttonId: string): Promise<void> {
  const a = await auth();
  const { RecaptchaVerifier, signInWithPhoneNumber } = await import('firebase/auth');
  // A fresh element every time: reCAPTCHA refuses to render twice into the same element, which
  // broke retries ("already rendered", with no Firebase error code).
  try { verifier?.clear(); } catch { /* already gone */ }
  const host = document.getElementById(buttonId);
  if (!host) throw new Error('Please reload the page and try again.');
  host.replaceChildren();
  const el = document.createElement('div');
  host.appendChild(el);
  verifier = new RecaptchaVerifier(a, el, { size: 'invisible' });
  try {
    pending = await signInWithPhoneNumber(a, phone, verifier);
  } catch (error) {
    try { verifier?.clear(); } catch { /* already gone */ }
    verifier = null;
    throw new Error(firebaseMessage(error));
  }
}

/** Confirms the code and returns the Firebase ID token to send to our server. */
export async function confirmCode(code: string): Promise<string> {
  if (!pending) throw new Error('Send a new code and try again.');
  try {
    const cred = await pending.confirm(code);
    return await cred.user.getIdToken();
  } catch (error) {
    throw new Error(firebaseMessage(error));
  }
}

/** Signs out of Firebase too (the backend session is ended by DELETE /api/wc/session). */
export async function firebaseSignOut() {
  try { const a = await auth(); const { signOut } = await import('firebase/auth'); await signOut(a); } catch { /* not signed in */ }
  pending = null;
}
