import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Copy, Disc3, ListMusic, Search, Users, X } from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { DisconnectConfirmModal } from '../components/DisconnectConfirmModal';
import { FooterCredit } from '../components/FooterCredit';
import { NowPlayingStage } from '../components/NowPlayingStage';
import { QueuePanel } from '../components/QueuePanel';
import { RoomSidebar } from '../components/RoomSidebar';
import { TransferHostConfirmModal } from '../components/TransferHostConfirmModal';
import { YouTubeSearchPanel } from '../components/YouTubeSearchPanel';
import type { YouTubePlayerErrorInfo } from '../components/YouTubePlayer';
import { buildDisconnectedMessage, useRoom } from '../hooks/useRoom';
import {
  addQueueRequest,
  addYouTubeTrackToQueue,
  addYouTubeTracksBatch,
  disconnectParticipant,
  endRoom,
  leaveRoom,
  removeQueueItem,
  transferHost,
  updatePlaybackState,
  updateQueueItemStatus,
} from '../services/roomService';
import { getReadableErrorMessage } from '../firebase/errors';
import type { Participant, PlaybackStatus, QueueItem, YouTubeSearchResult } from '../types/jamroom';
import { getNextReadyYouTubeTrack, resolveHostPlaybackIntent } from '../utils/playbackSync';
import { formatRoomCodeDisplay } from '../utils/roomCode';
import { clearActiveRoomCode } from '../utils/session';
import { isPlayableYouTubeItem, isReadyYouTubeItem } from '../utils/validation';

interface ListeningRoomPageProps {
  roomCode: string;
  uid: string;
  username: string;
  authReady: boolean;
  onExitRoom: () => void;
  onDisconnected: (roomCode: string, message: string) => void;
  onNotify: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

type MobileTab = 'stage' | 'queue' | 'people';

export function ListeningRoomPage({
  roomCode,
  uid,
  username,
  authReady,
  onExitRoom,
  onDisconnected,
  onNotify,
}: ListeningRoomPageProps) {
  const [mobileTab, setMobileTab] = useState<MobileTab>('stage');
  const [tabletPeopleOpen, setTabletPeopleOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [ending, setEnding] = useState(false);
  const [disconnectTarget, setDisconnectTarget] = useState<Participant | null>(null);
  const [disconnectingUid, setDisconnectingUid] = useState<string | null>(null);
  const [transferTarget, setTransferTarget] = useState<Participant | null>(null);
  const [transferringUid, setTransferringUid] = useState<string | null>(null);
  const [copiedHeaderCode, setCopiedHeaderCode] = useState(false);
  const headerCopyTimerRef = useRef<number | null>(null);
  const disconnectedNotifiedRef = useRef(false);

  useEffect(() => {
    return () => {
      if (headerCopyTimerRef.current !== null) {
        window.clearTimeout(headerCopyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!tabletPeopleOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setTabletPeopleOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [tabletPeopleOpen]);

  const {
    room,
    participants,
    queue,
    queueLoaded,
    loading,
    error,
    roomState,
    markVoluntaryLeave,
  } = useRoom({
    roomCode,
    uid,
    username,
    authReady,
  });

  // Immediately return disconnected users to the Join screen with room code prefilled
  useEffect(() => {
    if (roomState === 'disconnected' && !disconnectedNotifiedRef.current) {
      disconnectedNotifiedRef.current = true;
      clearActiveRoomCode();
      setDisconnectTarget(null);
      setTransferTarget(null);
      onDisconnected(roomCode, error || buildDisconnectedMessage(roomCode));
    }
  }, [roomState, roomCode, error, onDisconnected]);

  const isHost = room?.hostId === uid;
  const prevIsHostRef = useRef(isHost);
  const [autoPlayRequested, setAutoPlayRequested] = useState(false);

  // Refs prevent duplicate ended-event advancement or stale queue reads inside player callbacks
  const queueRef = useRef<QueueItem[]>(queue);
  queueRef.current = queue;
  const handledEndedKeyRef = useRef<string>('');
  const lastMissingTrackResetRef = useRef<string>('');

  const currentTrackId = room?.playback?.currentTrackId ?? '';

  const activeTrack = useMemo(() => {
    if (!currentTrackId) return null;
    const match = queue.find((item) => item.id === currentTrackId) ?? null;
    return match && isPlayableYouTubeItem(match) ? match : null;
  }, [currentTrackId, queue]);

  const playableQueue = useMemo(
    () => queue.filter((item) => isPlayableYouTubeItem(item)),
    [queue],
  );

  const firstPlayableTrack = useMemo(
    () => queue.find((item) => isReadyYouTubeItem(item)) ?? playableQueue[0] ?? null,
    [queue, playableQueue],
  );

  const activePlayableIndex = useMemo(() => {
    if (!activeTrack) return -1;
    return playableQueue.findIndex((item) => item.id === activeTrack.id);
  }, [activeTrack, playableQueue]);

  const nextReadyTrack = useMemo(
    () => (activeTrack ? getNextReadyYouTubeTrack(queue, activeTrack.id) : null),
    [activeTrack, queue],
  );

  const hostPresent = useMemo(
    () => Boolean(room && participants.some((p) => p.uid === room.hostId)),
    [participants, room],
  );

  const canPrevious = activePlayableIndex > 0;
  const canNext = activePlayableIndex >= 0 && activePlayableIndex < playableQueue.length - 1;

  const activeTrackRef = useRef<QueueItem | null>(activeTrack);
  activeTrackRef.current = activeTrack;
  const hasLocalHostIntentRef = useRef<boolean>(false);
  const latestHostIntentPlayingRef = useRef<boolean>(false);
  const lastHostSeekAtMsRef = useRef<number>(0);

  // Sync host-only modal & playback intent refs cleanly on host ownership transitions
  useEffect(() => {
    const wasHost = prevIsHostRef.current;
    prevIsHostRef.current = isHost;
    if (!wasHost && isHost) {
      hasLocalHostIntentRef.current = false;
      lastHostSeekAtMsRef.current = 0;
    } else if (wasHost && !isHost) {
      setDisconnectTarget(null);
      setTransferTarget(null);
    }
  }, [isHost]);

  const persistPlayback = useCallback(
    async (
      status: PlaybackStatus,
      isPlaying: boolean,
      track: QueueItem | null,
      positionSeconds: number,
    ) => {
      if (!isHost || !room || room.status !== 'active') return;
      hasLocalHostIntentRef.current = true;
      latestHostIntentPlayingRef.current = Boolean(isPlaying);
      try {
        await updatePlaybackState(roomCode, uid, {
          isPlaying,
          currentTrackId: track?.id ?? '',
          currentVideoId: track?.youtubeVideoId ?? '',
          status,
          positionSeconds,
          source: track ? 'youtube' : 'none',
        });
      } catch (err) {
        onNotify(getReadableErrorMessage(err), 'error');
      }
    },
    [isHost, room, roomCode, uid, onNotify],
  );

  const handleSelectTrack = useCallback(
    async (item: QueueItem) => {
      if (!isHost) return;
      if (!isPlayableYouTubeItem(item)) {
        onNotify('This queue item does not have a playable YouTube video yet.', 'info');
        return;
      }

      handledEndedKeyRef.current = '';
      lastMissingTrackResetRef.current = '';
      setAutoPlayRequested(true);

      // Re-mark played items back to ready when the host explicitly replays them
      if (item.status === 'played') {
        updateQueueItemStatus(roomCode, item.id, 'ready').catch(() => {
          // Non-fatal: playback still proceeds smoothly
        });
      }

      await persistPlayback('loading', true, item, 0);
      setMobileTab('stage');
    },
    [isHost, onNotify, persistPlayback, roomCode],
  );

  const handlePlayFirst = useCallback(() => {
    if (!firstPlayableTrack) return;
    void handleSelectTrack(firstPlayableTrack);
  }, [firstPlayableTrack, handleSelectTrack]);

  const handlePreviousTrack = useCallback(() => {
    if (!isHost || activePlayableIndex <= 0) return;
    const prevTrack = playableQueue[activePlayableIndex - 1];
    if (prevTrack) {
      void handleSelectTrack(prevTrack);
    }
  }, [isHost, activePlayableIndex, playableQueue, handleSelectTrack]);

  const handleNextTrack = useCallback(() => {
    if (!isHost || activePlayableIndex < 0) return;
    const nextTrack = playableQueue[activePlayableIndex + 1];
    if (nextTrack) {
      void handleSelectTrack(nextTrack);
    }
  }, [isHost, activePlayableIndex, playableQueue, handleSelectTrack]);

  const handlePlayerStateChange = useCallback(
    (status: PlaybackStatus, currentTime: number) => {
      if (!isHost) return;
      const track = activeTrackRef.current;
      if (!track) return;

      // Let handleTrackEnded issue the single authoritative write on track completion
      if (status === 'ended') {
        return;
      }

      // Skip redundant 'loading' write if we already persisted it on selection
      if (
        status === 'loading' &&
        room?.playback?.currentTrackId === track.id &&
        room?.playback?.status === 'loading'
      ) {
        return;
      }

      if (status === 'playing') {
        // Re-arm ended-event handler whenever playback actively resumes/replays
        handledEndedKeyRef.current = '';
      }

      // Skip transient buffering writes right after a host seek so a stale
      // pre-seek iframe position never races the authoritative seek write.
      if (status === 'buffering' && Date.now() - lastHostSeekAtMsRef.current < 1500) {
        return;
      }

      const previousIntent = hasLocalHostIntentRef.current
        ? latestHostIntentPlayingRef.current
        : Boolean(room?.playback?.isPlaying || room?.playback?.status === 'playing');
      const nextIsPlaying = resolveHostPlaybackIntent(status, previousIntent);

      void persistPlayback(status, nextIsPlaying, track, currentTime);
    },
    [
      isHost,
      persistPlayback,
      room?.playback?.currentTrackId,
      room?.playback?.isPlaying,
      room?.playback?.status,
    ],
  );

  const handleHostSeek = useCallback(
    (seconds: number) => {
      if (!isHost) return;
      const track = activeTrackRef.current;
      if (!track) return;
      const currentlyPlaying = hasLocalHostIntentRef.current
        ? latestHostIntentPlayingRef.current
        : room?.playback?.status === 'playing' || Boolean(room?.playback?.isPlaying);
      lastHostSeekAtMsRef.current = Date.now();
      void persistPlayback(
        currentlyPlaying ? 'playing' : 'paused',
        Boolean(currentlyPlaying),
        track,
        seconds,
      );
    },
    [isHost, persistPlayback, room?.playback?.isPlaying, room?.playback?.status],
  );

  const handleHostCheckpoint = useCallback(
    (positionSeconds: number) => {
      if (!isHost || !room || room.status !== 'active') return;
      const track = activeTrackRef.current;
      if (!track) return;
      hasLocalHostIntentRef.current = true;
      latestHostIntentPlayingRef.current = true;
      // Lightweight periodic write (every 8s while playing) without noisy toast errors
      updatePlaybackState(roomCode, uid, {
        isPlaying: true,
        currentTrackId: track.id,
        currentVideoId: track.youtubeVideoId ?? '',
        status: 'playing',
        positionSeconds,
        source: 'youtube',
      }).catch(() => {
        // Transient network hiccup; next checkpoint will catch up
      });
    },
    [isHost, room, roomCode, uid],
  );

  const handleTrackEnded = useCallback(
    (endedVideoId: string) => {
      if (!isHost) return;
      const track = activeTrackRef.current;
      if (!track || track.youtubeVideoId !== endedVideoId) return;

      const endedKey = `${track.id}:${endedVideoId}`;
      if (handledEndedKeyRef.current === endedKey) return;
      handledEndedKeyRef.current = endedKey;

      const latestQueue = queueRef.current;

      // Mark completed track as played (best-effort)
      updateQueueItemStatus(roomCode, track.id, 'played').catch(() => {
        // Non-fatal
      });

      // Advance to the next ready YouTube track after the finished one, skipping manual requests
      const nextReady = getNextReadyYouTubeTrack(latestQueue, track.id);

      if (nextReady) {
        setAutoPlayRequested(true);
        void persistPlayback('loading', true, nextReady, 0);
      } else {
        setAutoPlayRequested(false);
        void persistPlayback('ended', false, track, track.durationSeconds ?? 0);
      }
    },
    [isHost, persistPlayback, roomCode],
  );

  const handlePlayerError = useCallback(
    (errorInfo: YouTubePlayerErrorInfo) => {
      if (!isHost) return;
      const track = activeTrackRef.current;
      if (!track) return;
      void persistPlayback('error', false, track, 0);
      onNotify(errorInfo.message, 'error');
    },
    [isHost, onNotify, persistPlayback],
  );

  // If the currently selected queue item is deleted, reset shared playback cleanly to idle
  useEffect(() => {
    if (!isHost || loading || !queueLoaded || !room || room.status !== 'active') return;
    const trackedId = room.playback?.currentTrackId ?? '';
    if (!trackedId) {
      lastMissingTrackResetRef.current = '';
      return;
    }
    const stillExists = queue.some((item) => item.id === trackedId && isPlayableYouTubeItem(item));
    if (stillExists) {
      lastMissingTrackResetRef.current = '';
      return;
    }
    if (lastMissingTrackResetRef.current === trackedId) return;
    lastMissingTrackResetRef.current = trackedId;
    setAutoPlayRequested(false);
    void persistPlayback('idle', false, null, 0);
    onNotify('Active track was removed from the queue.', 'info');
  }, [isHost, loading, queueLoaded, room, queue, persistPlayback, onNotify]);

  const handleCopy = async (text: string, label: string): Promise<boolean> => {
    if (!navigator.clipboard?.writeText) {
      onNotify(`Copy manually: ${text}`, 'info');
      return false;
    }
    try {
      await navigator.clipboard.writeText(text);
      onNotify(label, 'success');
      return true;
    } catch {
      onNotify('Could not access clipboard. Select and copy manually.', 'error');
      return false;
    }
  };

  const handleHeaderCopy = async () => {
    const copied = await handleCopy(roomCode, 'Room code copied');
    if (!copied) {
      setCopiedHeaderCode(false);
      return;
    }
    setCopiedHeaderCode(true);
    if (headerCopyTimerRef.current !== null) {
      window.clearTimeout(headerCopyTimerRef.current);
    }
    headerCopyTimerRef.current = window.setTimeout(() => setCopiedHeaderCode(false), 1800);
  };

  const handleLeave = async () => {
    setLeaving(true);
    markVoluntaryLeave();
    try {
      await leaveRoom(roomCode, uid);
    } catch {
      // Allow exiting cleanly even if the room already ended or doc was removed
    } finally {
      setLeaving(false);
      onExitRoom();
    }
  };

  const handleEndRoom = async () => {
    setEnding(true);
    try {
      await endRoom(roomCode);
      onNotify('Listening room ended', 'info');
    } catch (err) {
      onNotify(getReadableErrorMessage(err), 'error');
    } finally {
      setEnding(false);
    }
  };

  const handleConfirmDisconnect = async () => {
    if (!disconnectTarget || disconnectingUid || !isHost) return;
    const target = disconnectTarget;
    setDisconnectingUid(target.uid);
    try {
      await disconnectParticipant({
        roomCode,
        hostUid: uid,
        targetUid: target.uid,
      });
      setDisconnectTarget(null);
      onNotify(`Disconnected ${target.username}`, 'info');
    } catch (err) {
      onNotify(getReadableErrorMessage(err), 'error');
    } finally {
      setDisconnectingUid(null);
    }
  };

  const handleConfirmTransferHost = async () => {
    if (!transferTarget || transferringUid || !isHost) return;
    const target = transferTarget;
    setTransferringUid(target.uid);
    try {
      const { newHostName } = await transferHost({
        roomCode,
        currentHostUid: uid,
        targetUid: target.uid,
      });
      setTransferTarget(null);
      onNotify(`Transferred host ownership to ${newHostName}`, 'success');
    } catch (err) {
      onNotify(getReadableErrorMessage(err), 'error');
    } finally {
      setTransferringUid(null);
    }
  };

  const handleAddYouTubeTrack = async (track: YouTubeSearchResult) => {
    await addYouTubeTrackToQueue({
      roomCode,
      uid,
      username,
      track,
      roomInstanceId: room?.roomInstanceId,
    });
    onNotify('Added YouTube track to queue', 'success');
  };

  const handleImportYouTubePlaylist = async (tracks: YouTubeSearchResult[]) => {
    const result = await addYouTubeTracksBatch({
      roomCode,
      uid,
      username,
      tracks,
      roomInstanceId: room?.roomInstanceId,
    });
    onNotify(
      `Imported ${result.insertedCount} ${result.insertedCount === 1 ? 'track' : 'tracks'} to queue`,
      'success',
    );
  };

  const handleAddRequest = async (params: {
    title: string;
    artist: string;
    externalUrl: string;
  }) => {
    await addQueueRequest({
      roomCode,
      uid,
      username,
      title: params.title,
      artist: params.artist,
      externalUrl: params.externalUrl,
      roomInstanceId: room?.roomInstanceId,
    });
    onNotify('Track request added to queue', 'success');
  };

  const handleRemoveQueueItem = async (itemId: string) => {
    try {
      await removeQueueItem(roomCode, itemId);
      onNotify('Removed from queue', 'info');
    } catch (err) {
      onNotify(getReadableErrorMessage(err), 'error');
    }
  };

  // Loading state
  if (loading) {
    return (
      <div className="min-h-screen bg-[#0A0B0D] text-[#F5F6F3] jamify-atmosphere-room jamify-draft-grid flex flex-col items-center justify-center p-6 gap-5">
        <BrandLogo />
        <div className="border-t border-[#232830] pt-4 flex flex-col items-center gap-2 text-center min-w-[220px]">
          <p className="font-mono text-sm tracking-[0.26em] text-[#C9F23D] tabular-nums">
            {formatRoomCodeDisplay(roomCode)}
          </p>
          <p className="text-xs text-[#A1A9B3]">Connecting to listening room...</p>
        </div>
      </div>
    );
  }

  // Unavailable states: invalid code, expired, ended, disconnected, or error
  if (roomState !== 'active' || !room) {
    const title =
      roomState === 'disconnected'
        ? 'Disconnected from room'
        : roomState === 'not_found'
          ? 'Room not found'
          : roomState === 'expired'
            ? 'This room has expired'
            : roomState === 'ended'
              ? 'This room has ended'
              : 'Unable to open room';

    const description =
      roomState === 'disconnected'
        ? error || buildDisconnectedMessage(roomCode)
        : roomState === 'not_found'
          ? `No active listening room matches code ${formatRoomCodeDisplay(roomCode)}. Check the code with your host and try again.`
          : roomState === 'expired'
            ? 'Jamify sessions stay active for 24 hours. Return home to start a fresh room.'
            : roomState === 'ended'
              ? 'The host closed this listening session. You can head back home to create or join another room.'
              : error || 'We could not connect to this room right now.';

    return (
      <div className="min-h-screen bg-[#0A0B0D] text-[#F5F6F3] jamify-atmosphere-room jamify-draft-grid flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-md rounded-[2px] bg-[#101216] border border-[#343C47] overflow-hidden jamify-dialog">
          <div className="px-6 py-4 border-b border-[#232830] flex items-center justify-between">
            <BrandLogo size="sm" />
            <span className="font-mono text-xs tracking-[0.18em] text-[#707884] tabular-nums">
              {formatRoomCodeDisplay(roomCode)}
            </span>
          </div>
          <div className="px-6 py-7 space-y-3">
            <h1 className="font-display text-2xl font-bold text-[#F5F6F3] tracking-[-0.03em]">
              {title}
            </h1>
            <p className="text-sm text-[#A1A9B3] leading-relaxed">{description}</p>
          </div>
          <div className="px-6 py-4 border-t border-[#232830] bg-[#060708]">
            <button
              type="button"
              onClick={onExitRoom}
              className="jamify-press w-full min-h-[46px] inline-flex items-center justify-center gap-2 py-2.5 px-5 rounded-[2px] bg-[#C9F23D] hover:bg-[#D7F766] text-[#060708] text-sm font-semibold whitespace-nowrap"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Jamify Home
            </button>
          </div>
        </div>
        <footer className="mt-6 text-center">
          <FooterCredit />
        </footer>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0A0B0D] text-[#F5F6F3] jamify-atmosphere-room flex flex-col lg:flex-row">
      {/* Desktop Left Rail: Room Dossier & Participants (lg+ 2-zone / xl+ 3-zone) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-[258px] xl:w-[268px] 2xl:w-[284px] lg:shrink-0 lg:sticky lg:top-0 lg:h-screen bg-[#101216] border-r border-[#232830]">
        <RoomSidebar
          room={room}
          participants={participants}
          currentUid={uid}
          isHost={isHost}
          onCopy={handleCopy}
          onLeave={() => void handleLeave()}
          onEndRoom={() => void handleEndRoom()}
          onRequestDisconnect={
            isHost ? (participant) => setDisconnectTarget(participant) : undefined
          }
          disconnectingUid={disconnectingUid}
          onRequestTransferHost={
            isHost ? (participant) => setTransferTarget(participant) : undefined
          }
          transferringUid={transferringUid}
          endingRoom={ending}
          leavingRoom={leaving}
        />
      </aside>

      {/* Mobile & Tablet Compact Top Bar (solid surface, zero blur over iframe) */}
      <header className="lg:hidden sticky top-0 z-30 bg-[#101216] border-b border-[#232830] px-4 md:px-6 h-12 md:h-14 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <BrandLogo variant="compact" className="md:hidden" />
          <BrandLogo size="sm" className="hidden md:inline-flex" />
          <span className="hidden md:inline text-[#343C47]" aria-hidden="true">/</span>
          <span className="hidden md:inline font-display text-sm font-medium text-[#F5F6F3] truncate">
            {room.name}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleHeaderCopy()}
            aria-label={copiedHeaderCode ? 'Room code copied' : 'Copy room code'}
            className={`jamify-press min-h-[44px] md:min-h-[40px] inline-flex items-center gap-2 px-3 rounded-[2px] bg-[#060708] border font-mono text-xs font-medium tracking-[0.14em] whitespace-nowrap shrink-0 tabular-nums transition-colors ${
              copiedHeaderCode
                ? 'border-[#C9F23D]/70 text-[#C9F23D]'
                : 'border-[#343C47] hover:border-[#C9F23D]/60 text-[#C9F23D]'
            }`}
          >
            <span>{copiedHeaderCode ? 'Copied' : formatRoomCodeDisplay(room.code)}</span>
            {copiedHeaderCode ? (
              <Check className="w-3.5 h-3.5 jamify-pop" aria-hidden="true" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-[#A1A9B3]" aria-hidden="true" />
            )}
          </button>

          {/* Tablet-only slide-over People & Room drawer button */}
          <button
            type="button"
            onClick={() => setTabletPeopleOpen(true)}
            aria-label="Open participants and room details"
            className="hidden md:inline-flex lg:hidden jamify-press min-h-[40px] items-center gap-1.5 px-3 rounded-[2px] bg-[#060708] border border-[#343C47] hover:border-[#A1A9B3] text-xs font-medium text-[#F5F6F3] whitespace-nowrap shrink-0"
          >
            <Users className="w-3.5 h-3.5 text-[#A1A9B3]" aria-hidden="true" />
            <span className="font-mono tabular-nums">{String(participants.length).padStart(2, '0')}</span>
          </button>
        </div>
      </header>

      {/* Centre + Right Workspace Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Desktop Console Context Header */}
        <header className="hidden lg:flex sticky top-0 z-20 items-center justify-between gap-6 px-6 xl:px-8 h-14 border-b border-[#232830] bg-[#101216]">
          <div className="min-w-0 flex items-center gap-3">
            <span className="font-mono text-[11px] text-[#707884] shrink-0">Room</span>
            <span className="text-[#343C47]" aria-hidden="true">/</span>
            <h1 className="font-display text-base font-medium text-[#F5F6F3] truncate tracking-[-0.02em]">
              {room.name}
            </h1>
          </div>

          <div className="flex items-center gap-4 text-xs text-[#A1A9B3] shrink-0 whitespace-nowrap">
            <span>
              Host <span className="text-[#F5F6F3] font-medium">{room.hostName}</span>
            </span>
            <span className="h-3.5 w-px bg-[#232830]" aria-hidden="true" />
            <span className="font-mono tabular-nums text-[#A1A9B3]">
              {String(participants.length).padStart(2, '0')} {participants.length === 1 ? 'listener' : 'listeners'}
            </span>
            <span className="h-3.5 w-px bg-[#232830]" aria-hidden="true" />
            <span className="font-mono tabular-nums text-[#A1A9B3]">
              {String(queue.length).padStart(2, '0')} queued
            </span>
          </div>
        </header>

        {/* Inline non-fatal listener error notice (above grid so it never collides with xl row placement) */}
        {error && (
          <div
            role="alert"
            className="mx-4 sm:mx-6 xl:mx-8 mt-4 rounded-[2px] bg-[#1A1111] border border-[#5A2A2A] px-4 py-3 text-xs text-[#F87171]"
          >
            {error}
          </div>
        )}

        {/* Responsive Main Workspace Grid (single persistent component instances across ALL breakpoints):
            - Mobile (<md): 1 tab visible at a time with fixed bottom nav
            - Tablet (md–lg): Full-width stage above 2-col Search | Queue split
            - Laptop (lg–xl): Left sidebar + full-width stage above 2-col Search | Queue
            - Desktop (xl+): 3-zone (Left rail | Centre Stage + Search | Right Persistent Queue) */}
        <main className="flex-1 min-w-0 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_364px] 2xl:grid-cols-[minmax(0,1fr)_408px] xl:grid-rows-[auto_1fr] items-stretch">
          {/* Zone: Now Playing Stage (sits on recessed deep obsidian canvas) */}
          <div
            className={`min-w-0 px-4 sm:px-6 xl:px-8 pt-5 md:pt-6 xl:pt-7 pb-6 md:col-span-2 xl:col-span-1 xl:row-start-1 ${
              mobileTab === 'stage'
                ? 'block pb-[calc(5.25rem+env(safe-area-inset-bottom))] md:pb-6'
                : 'hidden md:block'
            }`}
          >
            <NowPlayingStage
              room={room}
              isHost={isHost}
              hostPresent={hostPresent}
              activeTrack={activeTrack}
              nextReadyTrack={nextReadyTrack}
              queueCount={queue.length}
              firstPlayableTrack={firstPlayableTrack}
              canPrevious={canPrevious}
              canNext={canNext}
              autoPlayRequested={autoPlayRequested}
              onPlayFirst={handlePlayFirst}
              onPrevious={handlePreviousTrack}
              onNext={handleNextTrack}
              onPlayerStateChange={handlePlayerStateChange}
              onHostCheckpoint={handleHostCheckpoint}
              onTrackEnded={handleTrackEnded}
              onPlayerError={handlePlayerError}
              onHostSeek={handleHostSeek}
            />

            {/* Mobile-only compact jump strip to Search & Queue without duplicating them */}
            <div className="md:hidden mt-6 pt-4 border-t border-[#232830] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-mono text-[11px] text-[#707884] tabular-nums">
                  Up next · {String(queue.length).padStart(2, '0')} queued
                </p>
                <p className="text-xs font-medium text-[#F5F6F3] truncate mt-0.5">
                  {nextReadyTrack ? nextReadyTrack.title : 'Add songs to the room queue'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMobileTab('queue')}
                className="jamify-press min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-[2px] bg-[#15181E] border border-[#343C47] hover:border-[#C9F23D] text-xs font-semibold text-[#F5F6F3] whitespace-nowrap shrink-0"
              >
                <Search className="w-3.5 h-3.5 text-[#C9F23D]" aria-hidden="true" />
                Queue
              </button>
            </div>
          </div>

          {/* Zone: YouTube Search Console */}
          <div
            className={`min-w-0 px-4 sm:px-6 xl:px-8 pt-6 pb-8 border-t border-[#232830] xl:col-span-1 xl:row-start-2 ${
              mobileTab === 'queue' ? 'block border-t-0 md:border-t jamify-panel-in md:animate-none' : 'hidden md:block'
            }`}
          >
            <YouTubeSearchPanel
              onAddYouTubeTrack={handleAddYouTubeTrack}
              onImportYouTubePlaylist={handleImportYouTubePlaylist}
              currentQueueCount={queue.length}
              onAddManualRequest={handleAddRequest}
            />
          </div>

          {/* Zone: Shared Queue Ledger (Mobile Queue tab | md/lg right column | xl+ persistent sticky rail) */}
          <aside
            aria-label="Up next queue"
            className={`min-w-0 bg-[#101216] px-4 sm:px-6 pt-6 pb-[calc(5.25rem+env(safe-area-inset-bottom))] border-t border-[#232830] md:pb-8 md:border-l md:border-[#232830] xl:px-6 xl:pt-6 xl:pb-8 xl:col-start-2 xl:row-start-1 xl:row-span-2 xl:border-t-0 xl:sticky xl:top-14 xl:h-[calc(100vh-3.5rem)] xl:overflow-y-auto ${
              mobileTab === 'queue' ? 'block jamify-panel-in md:animate-none' : 'hidden md:block'
            }`}
          >
            <QueuePanel
              items={queue}
              currentUid={uid}
              isHost={isHost}
              loading={!queueLoaded}
              activeTrackId={activeTrack?.id ?? ''}
              isPlaying={room.playback?.status === 'playing' || Boolean(room.playback?.isPlaying)}
              onPlayTrack={(item) => void handleSelectTrack(item)}
              onRemove={handleRemoveQueueItem}
            />
          </aside>

          {/* Mobile People Tab */}
          <div
            className={`md:hidden bg-[#101216] px-4 pt-4 pb-[calc(5.25rem+env(safe-area-inset-bottom))] min-h-[calc(100vh-6.5rem)] ${
              mobileTab === 'people' ? 'block jamify-panel-in' : 'hidden'
            }`}
          >
            <RoomSidebar
              room={room}
              participants={participants}
              currentUid={uid}
              isHost={isHost}
              onCopy={handleCopy}
              onLeave={() => void handleLeave()}
              onEndRoom={() => void handleEndRoom()}
              onRequestDisconnect={
                isHost ? (participant) => setDisconnectTarget(participant) : undefined
              }
              disconnectingUid={disconnectingUid}
              onRequestTransferHost={
                isHost ? (participant) => setTransferTarget(participant) : undefined
              }
              transferringUid={transferringUid}
              endingRoom={ending}
              leavingRoom={leaving}
              compactMobile
            />
            <footer className="mt-5 pt-4 border-t border-[#232830] text-center">
              <FooterCredit />
            </footer>
          </div>
        </main>

        <footer className="hidden md:flex items-center justify-between gap-4 border-t border-[#232830] bg-[#0A0B0D] px-6 xl:px-8 py-3.5 text-xs text-[#707884]">
          <span>Jamify</span>
          <FooterCredit />
        </footer>
      </div>

      {/* Tablet Slide-Over People & Room Drawer */}
      {tabletPeopleOpen && (
        <div
          className="hidden md:flex lg:hidden fixed inset-0 z-40 justify-end bg-black/70 jamify-backdrop"
          role="presentation"
          onClick={() => setTabletPeopleOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Participants and room controls"
            className="jamify-drawer-in w-[348px] max-w-[90vw] h-full bg-[#101216] border-l border-[#343C47] flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 h-14 border-b border-[#232830] shrink-0">
              <span className="font-display text-sm font-medium text-[#F5F6F3]">
                Room &amp; people
              </span>
              <button
                type="button"
                onClick={() => setTabletPeopleOpen(false)}
                aria-label="Close participants drawer"
                className="w-10 h-10 flex items-center justify-center rounded-[2px] text-[#A1A9B3] hover:text-[#F5F6F3] hover:bg-[#1D2129] transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
              <RoomSidebar
                room={room}
                participants={participants}
                currentUid={uid}
                isHost={isHost}
                onCopy={handleCopy}
                onLeave={() => {
                  setTabletPeopleOpen(false);
                  void handleLeave();
                }}
                onEndRoom={() => {
                  setTabletPeopleOpen(false);
                  void handleEndRoom();
                }}
                onRequestDisconnect={
                  isHost ? (participant) => setDisconnectTarget(participant) : undefined
                }
                disconnectingUid={disconnectingUid}
                onRequestTransferHost={
                  isHost ? (participant) => setTransferTarget(participant) : undefined
                }
                transferringUid={transferringUid}
                endingRoom={ending}
                leavingRoom={leaving}
                compactMobile
              />
            </div>
          </div>
        </div>
      )}

      {/* Mobile Fixed Bottom Thumb-Zone Navigation (stays compact + safe-area aware) */}
      <nav
        aria-label="Room sections"
        className="md:hidden fixed inset-x-0 bottom-0 z-30 bg-[#101216] border-t border-[#232830] pb-[env(safe-area-inset-bottom)]"
      >
        <div role="tablist" aria-label="Room sections" className="grid grid-cols-3 divide-x divide-[#232830] h-14">
          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === 'stage'}
            onClick={() => setMobileTab('stage')}
            className={`relative min-h-[44px] flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
              mobileTab === 'stage' ? 'text-[#C9F23D] bg-[#060708]' : 'text-[#A1A9B3]'
            }`}
          >
            {mobileTab === 'stage' && (
              <span aria-hidden="true" className="absolute top-0 inset-x-0 h-[2px] bg-[#C9F23D]" />
            )}
            <Disc3 className="w-[17px] h-[17px]" aria-hidden="true" />
            <span>Stage</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === 'queue'}
            onClick={() => setMobileTab('queue')}
            className={`relative min-h-[44px] flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
              mobileTab === 'queue' ? 'text-[#C9F23D] bg-[#060708]' : 'text-[#A1A9B3]'
            }`}
          >
            {mobileTab === 'queue' && (
              <span aria-hidden="true" className="absolute top-0 inset-x-0 h-[2px] bg-[#C9F23D]" />
            )}
            <ListMusic className="w-[17px] h-[17px]" aria-hidden="true" />
            <span className="tabular-nums">Queue ({queue.length})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === 'people'}
            onClick={() => setMobileTab('people')}
            className={`relative min-h-[44px] flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
              mobileTab === 'people' ? 'text-[#C9F23D] bg-[#060708]' : 'text-[#A1A9B3]'
            }`}
          >
            {mobileTab === 'people' && (
              <span aria-hidden="true" className="absolute top-0 inset-x-0 h-[2px] bg-[#C9F23D]" />
            )}
            <Users className="w-[17px] h-[17px]" aria-hidden="true" />
            <span className="tabular-nums">People ({participants.length})</span>
          </button>
        </div>
      </nav>

      {isHost && (
        <>
          <DisconnectConfirmModal
            participant={disconnectTarget}
            submitting={Boolean(
              disconnectingUid && disconnectTarget && disconnectingUid === disconnectTarget.uid,
            )}
            onCancel={() => setDisconnectTarget(null)}
            onConfirm={() => void handleConfirmDisconnect()}
          />
          <TransferHostConfirmModal
            participant={transferTarget}
            submitting={Boolean(
              transferringUid && transferTarget && transferringUid === transferTarget.uid,
            )}
            onCancel={() => setTransferTarget(null)}
            onConfirm={() => void handleConfirmTransferHost()}
          />
        </>
      )}
    </div>
  );
}
