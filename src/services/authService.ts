import {
  browserLocalPersistence,
  onAuthStateChanged,
  setPersistence,
  signInAnonymously,
  type Unsubscribe,
  type User,
} from 'firebase/auth';
import { auth } from '../firebase/config';

let pendingSignIn: Promise<User> | null = null;

/**
 * Ensures the visitor has a persisted anonymous Firebase Auth identity.
 * Deduplicates concurrent calls during mount so React strict renders never spawn multiple users.
 */
export async function ensureAnonymousAuth(): Promise<User> {
  if (auth.currentUser) {
    return auth.currentUser;
  }
  if (pendingSignIn) {
    return pendingSignIn;
  }

  pendingSignIn = (async () => {
    await setPersistence(auth, browserLocalPersistence);
    const credential = await signInAnonymously(auth);
    return credential.user;
  })();

  try {
    return await pendingSignIn;
  } finally {
    pendingSignIn = null;
  }
}

export function subscribeToAuthState(callback: (user: User | null) => void): Unsubscribe {
  return onAuthStateChanged(auth, callback);
}
