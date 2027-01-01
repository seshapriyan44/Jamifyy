import { useCallback, useEffect, useRef, useState } from 'react';
import { getReadableErrorMessage } from '../firebase/errors';
import {
  joinRoom,
  subscribeToMyParticipant,
  subscribeToParticipants,
  subscribeToQueue,
  subscribeToRoom,
} from '../services/roomService';
import type { Participant, QueueItem, Room } from '../types/jamroom';
import { normalizeRoomCode } from '../utils/roomCode';

interface UseRoomResult {
  room: Room | null;
  participants: Participant[];
  queue: QueueItem[];
  queueLoaded: boolean;
  loading: boolean;
  error: string | null;
  roomState: 'loading' | 'active' | 'ended' | 'expired' | 'not_found' | 'disconnected' | 'error';
  markVoluntaryLeave: () => void;
}

export function buildDisconnectedMessage(roomCode: string): string {
  return `The host disconnected you from room ${normalizeRoomCode(roomCode)}. You can rejoin using the same code.`;
}

function isPermissionDeniedMessage(err: unknown): boolean {
  const msg = getReadableErrorMessage(err).toLowerCase();
  return msg.includes('permission');
}

/**
 * Keeps the active room, participants, queue, and own membership synchronized
 * in real time. Tears down all listeners immediately if the current member's
 * participant document disappears unexpectedly (host Disconnect).
 */
export function useRoom(params: {
  roomCode: string | null;
  uid: string | null;
  username: string;
  authReady: boolean;
}): UseRoomResult {
  const { roomCode, uid, username, authReady } = params;
  const [room, setRoom] = useState<Room | null>(null);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [queueLoaded, setQueueLoaded] = useState(false);
  const [loading, setLoading] = useState(Boolean(roomCode));
  const [error, setError] = useState<string | null>(null);
  const [roomState, setRoomState] = useState<UseRoomResult['roomState']>('loading');

  const voluntaryLeaveRef = useRef(false);
  const usernameRef = useRef(username);
  usernameRef.current = username;
  const markVoluntaryLeave = useCallback(() => {
    voluntaryLeaveRef.current = true;
  }, []);

  useEffect(() => {
    if (!authReady || !roomCode || !uid) {
      return;
    }

    voluntaryLeaveRef.current = false;
    let cancelled = false;
    let disconnectedHandled = false;
    let unsubRoom: (() => void) | null = null;
    let unsubParticipants: (() => void) | null = null;
    let unsubQueue: (() => void) | null = null;
    let unsubMyParticipant: (() => void) | null = null;
    let expiryTimer: number | null = null;

    const cleanupSubListeners = () => {
      unsubParticipants?.();
      unsubQueue?.();
      unsubMyParticipant?.();
      unsubParticipants = null;
      unsubQueue = null;
      unsubMyParticipant = null;
    };

    const cleanupExpiryTimer = () => {
      if (expiryTimer !== null) {
        window.clearTimeout(expiryTimer);
        expiryTimer = null;
      }
    };

    const cleanup = () => {
      cleanupExpiryTimer();
      unsubRoom?.();
      unsubRoom = null;
      cleanupSubListeners();
    };

    const transitionToDisconnected = () => {
      if (cancelled || disconnectedHandled || voluntaryLeaveRef.current) return;
      disconnectedHandled = true;
      cleanup();
      setRoom(null);
      setParticipants([]);
      setQueue([]);
      setQueueLoaded(false);
      setError(buildDisconnectedMessage(roomCode));
      setRoomState('disconnected');
    };

    const scheduleExpiry = (expiresAtMs: number) => {
      cleanupExpiryTimer();
      if (expiresAtMs <= 0) return;
      const remainingMs = expiresAtMs - Date.now();
      if (remainingMs <= 0) {
        cleanupSubListeners();
        setRoomState('expired');
        return;
      }
      // Clamp to signed 32-bit max timeout (~24.8 days)
      expiryTimer = window.setTimeout(() => {
        if (cancelled) return;
        cleanupSubListeners();
        setRoomState('expired');
      }, Math.min(remainingMs, 2_147_483_647));
    };

    const connect = async () => {
      setLoading(true);
      setError(null);
      setRoom(null);
      setParticipants([]);
      setQueue([]);
      setQueueLoaded(false);
      setRoomState('loading');

      try {
        // Ensure participant record exists without issuing a redundant write if already current
        const verifiedRoom = await joinRoom({
          roomCode,
          uid,
          username: usernameRef.current || 'Listener',
          skipWriteIfCurrent: true,
        });

        if (cancelled) return;

        setRoom(verifiedRoom);
        setRoomState('active');
        scheduleExpiry(verifiedRoom.expiresAt?.toMillis?.() ?? 0);

        // Subscribe every member to their own participant doc to detect host Disconnect instantly
        unsubMyParticipant = subscribeToMyParticipant(
          roomCode,
          uid,
          (self) => {
            if (cancelled || disconnectedHandled) return;
            if (!self) {
              transitionToDisconnected();
            }
          },
          () => {
            // Non-fatal: permission denials on subcollections also trigger disconnect handling
          },
        );

        unsubRoom = subscribeToRoom(
          roomCode,
          (nextRoom) => {
            if (cancelled || disconnectedHandled) return;
            if (!nextRoom) {
              cleanupExpiryTimer();
              cleanupSubListeners();
              setRoom(null);
              setParticipants([]);
              setQueue([]);
              setQueueLoaded(false);
              setRoomState('not_found');
              return;
            }
            setRoom(nextRoom);
            const expiresAtMs = nextRoom.expiresAt?.toMillis?.() ?? 0;
            if (nextRoom.status === 'ended') {
              cleanupExpiryTimer();
              cleanupSubListeners();
              setRoomState('ended');
            } else if (expiresAtMs > 0 && expiresAtMs <= Date.now()) {
              cleanupExpiryTimer();
              cleanupSubListeners();
              setRoomState('expired');
            } else {
              scheduleExpiry(expiresAtMs);
              setRoomState('active');
            }
          },
          (err) => {
            if (cancelled || disconnectedHandled) return;
            cleanupExpiryTimer();
            cleanupSubListeners();
            setError(getReadableErrorMessage(err));
            setRoomState('error');
          },
        );

        unsubParticipants = subscribeToParticipants(
          roomCode,
          (nextParticipants) => {
            if (cancelled || disconnectedHandled) return;
            setParticipants(nextParticipants);
          },
          (err) => {
            if (cancelled || disconnectedHandled) return;
            if (isPermissionDeniedMessage(err) && !voluntaryLeaveRef.current) {
              transitionToDisconnected();
              return;
            }
            setError(getReadableErrorMessage(err));
          },
        );

        unsubQueue = subscribeToQueue(
          roomCode,
          (nextQueue) => {
            if (cancelled || disconnectedHandled) return;
            setQueue(nextQueue);
            setQueueLoaded(true);
          },
          (err) => {
            if (cancelled || disconnectedHandled) return;
            if (isPermissionDeniedMessage(err) && !voluntaryLeaveRef.current) {
              transitionToDisconnected();
              return;
            }
            setError(getReadableErrorMessage(err));
          },
          verifiedRoom.roomInstanceId,
        );
      } catch (err) {
        if (cancelled) return;
        cleanup();
        const msg = getReadableErrorMessage(err);
        setError(msg);
        const lower = msg.toLowerCase();
        if (lower.includes('not found')) {
          setRoomState('not_found');
        } else if (lower.includes('expired')) {
          setRoomState('expired');
        } else if (lower.includes('ended')) {
          setRoomState('ended');
        } else {
          setRoomState('error');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void connect();

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [authReady, roomCode, uid]);

  return {
    room,
    participants,
    queue,
    queueLoaded,
    loading,
    error,
    roomState,
    markVoluntaryLeave,
  };
}
