import { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { ensureAnonymousAuth, subscribeToAuthState } from '../services/authService';
import {
  getReadableErrorMessage,
  isAnonymousAuthDisabledError,
} from '../firebase/errors';

interface AuthState {
  user: User | null;
  authReady: boolean;
  isSigningIn: boolean;
  authError: string | null;
  anonymousAuthDisabled: boolean;
  retryAuth: () => Promise<User | null>;
}

/**
 * Manages the internal Firebase Anonymous Authentication session without
 * presenting a mandatory login screen to the user.
 */
export function useAuth(): AuthState {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [anonymousAuthDisabled, setAnonymousAuthDisabled] = useState(false);

  const runAnonymousSignIn = useCallback(async (): Promise<User | null> => {
    setIsSigningIn(true);
    setAuthError(null);
    try {
      const signedInUser = await ensureAnonymousAuth();
      setUser(signedInUser);
      setAnonymousAuthDisabled(false);
      return signedInUser;
    } catch (error) {
      setAnonymousAuthDisabled(isAnonymousAuthDisabledError(error));
      setAuthError(getReadableErrorMessage(error));
      return null;
    } finally {
      setIsSigningIn(false);
      setAuthReady(true);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeToAuthState((currentUser) => {
      if (currentUser) {
        setUser(currentUser);
        setAuthError(null);
        setAnonymousAuthDisabled(false);
        setIsSigningIn(false);
        setAuthReady(true);
      } else {
        void runAnonymousSignIn();
      }
    });

    return unsubscribe;
  }, [runAnonymousSignIn]);

  return {
    user,
    authReady,
    isSigningIn,
    authError,
    anonymousAuthDisabled,
    retryAuth: runAnonymousSignIn,
  };
}
