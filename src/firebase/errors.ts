import { auth, firebaseProjectId } from './config';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

/**
 * Wraps Firestore errors with structured auth & path context before throwing,
 * matching the Firebase integration debugging specification.
 */
export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isQuotaExceededError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('Quota exceeded') || message.includes('resource-exhausted');
}

export function isAnonymousAuthDisabledError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : '';
  return (
    code === 'auth/operation-not-allowed' ||
    code === 'auth/admin-restricted-operation' ||
    message.includes('operation-not-allowed') ||
    message.includes('admin-restricted-operation')
  );
}

export function getFirebaseAuthProvidersUrl(): string {
  return `https://console.firebase.google.com/project/${firebaseProjectId}/authentication/providers`;
}

/**
 * Maps internal Firebase/Firestore errors into clear, human-friendly messages for UI display.
 */
export function getReadableErrorMessage(error: unknown): string {
  if (isAnonymousAuthDisabledError(error)) {
    return 'Anonymous guest sign-in is not enabled yet in Firebase Console. Enable the Anonymous provider under Authentication > Sign-in method.';
  }
  if (isQuotaExceededError(error)) {
    return 'Daily free-tier Firestore quota has been reached. Quota resets at midnight Pacific time.';
  }

  const raw = error instanceof Error ? error.message : String(error);
  // Check for structured JSON Firestore error wrappers
  if (raw.startsWith('{') && raw.includes('"operationType"')) {
    try {
      const parsed = JSON.parse(raw) as FirestoreErrorInfo;
      if (parsed.error.toLowerCase().includes('permission')) {
        return 'Permission denied by Firestore security rules. Please rejoin the room or confirm Anonymous Auth is active.';
      }
      return parsed.error;
    } catch {
      return raw;
    }
  }
  return raw || 'Something went wrong. Please try again.';
}
