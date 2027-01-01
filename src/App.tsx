import { useCallback, useEffect, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Toast, type ToastMessage } from './components/Toast';
import { getReadableErrorMessage } from './firebase/errors';
import { useAuth } from './hooks/useAuth';
import { ListeningRoomPage } from './pages/ListeningRoomPage';
import { WelcomePage } from './pages/WelcomePage';
import { ensureAnonymousAuth } from './services/authService';
import { createRoom, joinRoom } from './services/roomService';
import { readRoomCodeFromUrl, syncRoomCodeToUrl } from './utils/roomCode';
import {
  clearActiveRoomCode,
  getSavedSession,
  getSavedUsername,
  saveActiveRoomCode,
  saveUsername,
} from './utils/session';

function JamifyApp() {
  const {
    user,
    authReady,
    isSigningIn,
    authError,
    anonymousAuthDisabled,
    retryAuth,
  } = useAuth();

  const [initialUrlCode] = useState<string>(() => readRoomCodeFromUrl());
  const [username, setUsername] = useState<string>(() => getSavedUsername());
  const [activeRoomCode, setActiveRoomCode] = useState<string | null>(() => {
    const urlCode = readRoomCodeFromUrl();
    const savedSession = getSavedSession();
    // Auto-resume when refreshing inside the same active room
    if (savedSession?.roomCode && savedSession.username) {
      if (!urlCode || urlCode === savedSession.roomCode) {
        return savedSession.roomCode;
      }
    }
    return null;
  });

  const [busyAction, setBusyAction] = useState<'create' | 'join' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [prefillJoinCode, setPrefillJoinCode] = useState<string>('');
  const [toast, setToast] = useState<ToastMessage | null>(null);

  useEffect(() => {
    syncRoomCodeToUrl(activeRoomCode);
  }, [activeRoomCode]);

  const notify = useCallback(
    (text: string, tone: ToastMessage['tone'] = 'success') => {
      setToast({ id: Date.now(), text, tone });
    },
    [],
  );

  const ensureSignedInUser = useCallback(async () => {
    if (user) return user;
    try {
      return await ensureAnonymousAuth();
    } catch (err) {
      // Refresh useAuth error banner state and throw the live error directly
      void retryAuth();
      throw new Error(getReadableErrorMessage(err));
    }
  }, [user, retryAuth]);

  const handleCreateRoom = useCallback(
    async (params: { username: string; roomName: string }) => {
      setActionError(null);
      setBusyAction('create');
      try {
        const authedUser = await ensureSignedInUser();
        const createdRoom = await createRoom({
          uid: authedUser.uid,
          username: params.username,
          roomName: params.roomName,
        });
        saveUsername(params.username);
        saveActiveRoomCode(createdRoom.code);
        setUsername(params.username);
        setActiveRoomCode(createdRoom.code);
        notify(`Room ${createdRoom.code} created`, 'success');
      } catch (err) {
        setActionError(getReadableErrorMessage(err));
      } finally {
        setBusyAction(null);
      }
    },
    [ensureSignedInUser, notify],
  );

  const handleJoinRoom = useCallback(
    async (params: { username: string; roomCode: string }) => {
      setActionError(null);
      setBusyAction('join');
      try {
        const authedUser = await ensureSignedInUser();
        const joinedRoom = await joinRoom({
          roomCode: params.roomCode,
          uid: authedUser.uid,
          username: params.username,
        });
        saveUsername(params.username);
        saveActiveRoomCode(joinedRoom.code);
        setUsername(params.username);
        setActiveRoomCode(joinedRoom.code);
        notify(`Joined ${joinedRoom.name}`, 'success');
      } catch (err) {
        setActionError(getReadableErrorMessage(err));
      } finally {
        setBusyAction(null);
      }
    },
    [ensureSignedInUser, notify],
  );

  const handleExitRoom = useCallback(() => {
    clearActiveRoomCode();
    setActiveRoomCode(null);
    setPrefillJoinCode('');
    setActionError(null);
  }, []);

  const handleDisconnectedFromRoom = useCallback(
    (code: string, message: string) => {
      clearActiveRoomCode();
      setActiveRoomCode(null);
      setPrefillJoinCode(code);
      setActionError(message);
    },
    [],
  );

  const isRestoringSession = Boolean(activeRoomCode && !user && !authReady && !authError);

  return (
    <>
      {isRestoringSession ? (
        <div className="min-h-screen bg-[#0A0B0D] text-[#F5F6F3] jamify-draft-grid flex items-center justify-center p-6">
          <p className="text-sm text-[#A1A9B3]">Restoring your room session...</p>
        </div>
      ) : activeRoomCode && user ? (
        <ListeningRoomPage
          roomCode={activeRoomCode}
          uid={user.uid}
          username={username || 'Listener'}
          authReady={authReady}
          onExitRoom={handleExitRoom}
          onDisconnected={handleDisconnectedFromRoom}
          onNotify={notify}
        />
      ) : (
        <WelcomePage
          initialUsername={username}
          initialJoinCode={activeRoomCode || prefillJoinCode || initialUrlCode}
          authReady={authReady}
          isSigningIn={isSigningIn}
          authError={authError}
          anonymousAuthDisabled={anonymousAuthDisabled}
          onRetryAuth={retryAuth}
          onCreateRoom={handleCreateRoom}
          onJoinRoom={handleJoinRoom}
          actionError={actionError}
          onClearActionError={() => setActionError(null)}
          busyAction={busyAction}
        />
      )}

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <JamifyApp />
    </ErrorBoundary>
  );
}
