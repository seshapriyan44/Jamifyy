import { initializeApp, type FirebaseApp, type FirebaseOptions } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore, type Firestore } from 'firebase/firestore';
import fallbackFirebaseConfig from '../../firebase-applet-config.json';

export interface FirebaseEnvInput {
  VITE_FIREBASE_API_KEY?: string;
  VITE_FIREBASE_AUTH_DOMAIN?: string;
  VITE_FIREBASE_PROJECT_ID?: string;
  VITE_FIREBASE_APP_ID?: string;
  VITE_FIREBASE_MESSAGING_SENDER_ID?: string;
  VITE_FIREBASE_STORAGE_BUCKET?: string;
}

export interface ResolvedFirebaseConfig {
  source: 'env' | 'fallback';
  options: FirebaseOptions;
  projectId: string;
  databaseId: string;
  useDefaultDatabase: boolean;
}

const REQUIRED_ENV_KEYS = [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_APP_ID',
] as const;

const ALL_ENV_KEYS = [
  ...REQUIRED_ENV_KEYS,
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
] as const;

function readTrimmed(value: string | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Resolves Firebase configuration from VITE_FIREBASE_* env vars when any are set,
 * or falls back to firebase-applet-config.json when all env vars are absent.
 * Env-selected configurations always target the default Firestore database.
 */
export function resolveFirebaseConfig(
  env: FirebaseEnvInput,
  fallback: typeof fallbackFirebaseConfig = fallbackFirebaseConfig,
): ResolvedFirebaseConfig {
  const normalized: Record<(typeof ALL_ENV_KEYS)[number], string | undefined> = {
    VITE_FIREBASE_API_KEY: readTrimmed(env.VITE_FIREBASE_API_KEY),
    VITE_FIREBASE_AUTH_DOMAIN: readTrimmed(env.VITE_FIREBASE_AUTH_DOMAIN),
    VITE_FIREBASE_PROJECT_ID: readTrimmed(env.VITE_FIREBASE_PROJECT_ID),
    VITE_FIREBASE_APP_ID: readTrimmed(env.VITE_FIREBASE_APP_ID),
    VITE_FIREBASE_MESSAGING_SENDER_ID: readTrimmed(env.VITE_FIREBASE_MESSAGING_SENDER_ID),
    VITE_FIREBASE_STORAGE_BUCKET: readTrimmed(env.VITE_FIREBASE_STORAGE_BUCKET),
  };

  const hasAnyEnvVar = ALL_ENV_KEYS.some((key) => normalized[key] !== undefined);

  if (!hasAnyEnvVar) {
    const fallbackDbId = readTrimmed(fallback.firestoreDatabaseId);
    const useDefaultDatabase = !fallbackDbId || fallbackDbId === '(default)';

    return {
      source: 'fallback',
      options: fallback,
      projectId: fallback.projectId,
      databaseId: useDefaultDatabase ? '(default)' : fallbackDbId,
      useDefaultDatabase,
    };
  }

  const missingRequiredKeys = REQUIRED_ENV_KEYS.filter(
    (key) => normalized[key] === undefined,
  );

  if (missingRequiredKeys.length > 0) {
    throw new Error(
      `Incomplete Firebase environment configuration. Missing required variables: ${missingRequiredKeys.join(', ')}. ` +
        'Set all required VITE_FIREBASE_* variables (VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, ' +
        'VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_APP_ID) or remove them all to use firebase-applet-config.json.',
    );
  }

  const apiKey = normalized.VITE_FIREBASE_API_KEY!;
  const authDomain = normalized.VITE_FIREBASE_AUTH_DOMAIN!;
  const projectId = normalized.VITE_FIREBASE_PROJECT_ID!;
  const appId = normalized.VITE_FIREBASE_APP_ID!;

  // Never merge optional fields from firebase-applet-config.json into an env-selected project.
  const options: FirebaseOptions = {
    apiKey,
    authDomain,
    projectId,
    appId,
    ...(normalized.VITE_FIREBASE_MESSAGING_SENDER_ID
      ? { messagingSenderId: normalized.VITE_FIREBASE_MESSAGING_SENDER_ID }
      : {}),
    ...(normalized.VITE_FIREBASE_STORAGE_BUCKET
      ? { storageBucket: normalized.VITE_FIREBASE_STORAGE_BUCKET }
      : {}),
  };

  return {
    source: 'env',
    options,
    projectId,
    databaseId: '(default)',
    useDefaultDatabase: true,
  };
}

// Reference Vite env vars statically so Vite injects them at build time.
const resolvedConfig: ResolvedFirebaseConfig = resolveFirebaseConfig({
  VITE_FIREBASE_API_KEY: import.meta.env.VITE_FIREBASE_API_KEY,
  VITE_FIREBASE_AUTH_DOMAIN: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  VITE_FIREBASE_PROJECT_ID: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  VITE_FIREBASE_APP_ID: import.meta.env.VITE_FIREBASE_APP_ID,
  VITE_FIREBASE_MESSAGING_SENDER_ID: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  VITE_FIREBASE_STORAGE_BUCKET: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
});

const app: FirebaseApp = initializeApp(resolvedConfig.options);

// Env-selected configs use the default Firestore database; AI Studio fallback keeps its named DB ID.
export const db: Firestore = resolvedConfig.useDefaultDatabase
  ? getFirestore(app)
  : getFirestore(app, resolvedConfig.databaseId);
export const auth: Auth = getAuth(app);
export const firebaseProjectId: string = resolvedConfig.projectId;
export const firebaseDatabaseId: string = resolvedConfig.databaseId;

/**
 * Startup connectivity check against Firestore.
 * Uses getDocFromServer once at boot to detect offline / misconfigured settings early.
 * Permission denied is expected on the denied test path and confirms server reachability.
 */
async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      const sourceLabel =
        resolvedConfig.source === 'env'
          ? 'VITE_FIREBASE_* environment variables'
          : 'firebase-applet-config.json';
      console.error(`Firestore connection failed: client is offline. Check ${sourceLabel}.`);
    }
  }
}

void testConnection();
