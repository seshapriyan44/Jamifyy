import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Crown,
  Disc3,
  ExternalLink,
  Loader2,
  Lock,
  MonitorPlay,
  Pause,
  Play,
  RefreshCw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  WifiOff,
} from 'lucide-react';
import {
  YouTubePlayer,
  type PlaybackTriggerSource,
  type YouTubePlayerErrorInfo,
  type YouTubePlayerHandle,
} from './YouTubePlayer';
import { VinylPresentation } from './VinylPresentation';
import { PlaybackEqualizer } from './PlaybackEqualizer';
import type { PlaybackStatus, QueueItem, Room } from '../types/jamroom';
import {
  classifyAutoplayFailure,
  computeExpectedPosition,
  computeParticipantSyncPlan,
  isApproachingTrackEnd,
  isPlaybackActivelyPlaying,
  shouldCorrectDrift,
  shouldIgnorePauseEcho,
  shouldParticipantAutoPlay,
  SYNC_CONSTANTS,
} from '../utils/playbackSync';
import {
  getSavedPresentationMode,
  savePresentationMode,
  type PresentationMode,
} from '../utils/session';
import { formatDurationSeconds, isPlayableYouTubeItem } from '../utils/validation';

const ALBUM_PLACEHOLDER_SRC = '/src/assets/images/jamroom_album_placeholder_1798732788461.jpg';
const KISS_LAND_IDLE_SRC = '/src/assets/images/jamify_hero_kissland_1798733546952.jpg';

function logStageLifecycle(event: string, details: Record<string, unknown>) {
  if (import.meta.env.DEV) {
    console.info('[Jamify lifecycle]', event, details);
  }
}

interface NowPlayingStageProps {
  room: Room;
  isHost: boolean;
  hostPresent: boolean;
  activeTrack: QueueItem | null;
  nextReadyTrack: QueueItem | null;
  queueCount: number;
  firstPlayableTrack: QueueItem | null;
  canPrevious: boolean;
  canNext: boolean;
  autoPlayRequested: boolean;
  onPlayFirst: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onPlayerStateChange: (status: PlaybackStatus, currentTime: number, duration: number) => void;
  onHostCheckpoint: (positionSeconds: number) => void;
  onTrackEnded: (videoId: string) => void;
  onPlayerError: (error: YouTubePlayerErrorInfo) => void;
  onHostSeek: (seconds: number) => void;
}

function getHostStatusLabel(status: PlaybackStatus, hasTrack: boolean): string {
  if (!hasTrack) return 'Idle';
  switch (status) {
    case 'loading':
      return 'Loading';
    case 'playing':
      return 'Playing';
    case 'paused':
      return 'Paused';
    case 'buffering':
      return 'Buffering';
    case 'ended':
      return 'Ended';
    case 'error':
      return 'Playback error';
    case 'idle':
    default:
      return 'Ready';
  }
}

/**
 * Center listening stage powered by the official YouTube IFrame Player API.
 *
 * - Host: controls shared playback (play, pause, seek, previous, next), publishes
 *   periodic ~8s checkpoints while playing, and triggers immediate track switches.
 * - Participants: run their own independent official YouTube player that follows
 *   the host's track, pauses/resumes, corrects drift > 2.5s, and handles mobile
 *   autoplay restrictions with a clear "Tap to Sync & Listen" action.
 */
export function NowPlayingStage({
  room,
  isHost,
  hostPresent,
  activeTrack,
  nextReadyTrack,
  queueCount,
  firstPlayableTrack,
  canPrevious,
  canNext,
  autoPlayRequested,
  onPlayFirst,
  onPrevious,
  onNext,
  onPlayerStateChange,
  onHostCheckpoint,
  onTrackEnded,
  onPlayerError,
  onHostSeek,
}: NowPlayingStageProps) {
  const playerRef = useRef<YouTubePlayerHandle | null>(null);
  const nextReadyTrackRef = useRef<QueueItem | null>(nextReadyTrack);
  nextReadyTrackRef.current = nextReadyTrack;

  const latestPlaybackRef = useRef(room.playback);
  latestPlaybackRef.current = room.playback;

  const [presentationMode, setPresentationMode] = useState<PresentationMode>(() =>
    getSavedPresentationMode(),
  );
  const [imageError, setImageError] = useState(false);
  const [isOnline, setIsOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );

  const [localStatus, setLocalStatus] = useState<PlaybackStatus>(
    room.playback?.status ?? (room.playback?.isPlaying ? 'playing' : 'idle'),
  );
  const [currentTime, setCurrentTime] = useState<number>(room.playback?.positionSeconds ?? 0);
  const [duration, setDuration] = useState<number>(activeTrack?.durationSeconds ?? 0);
  const [scrubValue, setScrubValue] = useState<number | null>(null);
  const [playerError, setPlayerError] = useState<YouTubePlayerErrorInfo | null>(null);

  // Participant-specific playback sync state (never modifies Firestore)
  const [hasUnlockedAudio, setHasUnlockedAudio] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [participantPausedLocally, setParticipantPausedLocally] = useState(false);
  const [preloadedThumbUrl, setPreloadedThumbUrl] = useState('');

  const lastSeekAtRef = useRef<number>(0);
  const lastProgrammaticPauseAtMsRef = useRef<number>(0);
  const pendingSeekPlayRef = useRef<boolean>(false);
  const seekSettleTimerRef = useRef<number | null>(null);
  const needsResyncRef = useRef<boolean>(false);
  const wasHostPlayingRef = useRef<boolean>(false);
  const prevTrackIdRef = useRef<string>('');
  const syncBadgeTimerRef = useRef<number | null>(null);

  // Lifecycle tracking: distinguish OS background suspension from user-initiated pauses
  const hiddenAtMsRef = useRef<number>(0);
  const lastForegroundAtMsRef = useRef<number>(0);
  const wasPlayingBeforeHideRef = useRef<boolean>(false);
  const lastStateBeforeHideRef = useRef<number | null>(null);
  const hideFlagTimerRef = useRef<number | null>(null);
  const [suspendedWhileHidden, setSuspendedWhileHidden] = useState(false);
  const [needsPlayerReload, setNeedsPlayerReload] = useState(false);
  const hasUnlockedAudioRef = useRef<boolean>(false);
  hasUnlockedAudioRef.current = hasUnlockedAudio;
  const participantPausedLocallyRef = useRef<boolean>(false);
  participantPausedLocallyRef.current = participantPausedLocally;
  const suspendedWhileHiddenRef = useRef<boolean>(false);
  suspendedWhileHiddenRef.current = suspendedWhileHidden;
  const isHostRef = useRef<boolean>(isHost);
  isHostRef.current = isHost;
  const prevIsHostRef = useRef<boolean>(isHost);
  const localStatusForRoleRef = useRef<PlaybackStatus>(localStatus);
  localStatusForRoleRef.current = localStatus;

  // Preserve unlocked audio state when a host transfers ownership mid-playback
  // so they do not see a false "Tap to sync & listen" prompt while already playing.
  useEffect(() => {
    const wasHost = prevIsHostRef.current;
    prevIsHostRef.current = isHost;
    if (wasHost && !isHost && localStatusForRoleRef.current === 'playing') {
      setHasUnlockedAudio(true);
      hasUnlockedAudioRef.current = true;
      wasHostPlayingRef.current = true;
    }
  }, [isHost]);

  const hasPlayableTrack = Boolean(activeTrack && isPlayableYouTubeItem(activeTrack));
  const activeVideoId = hasPlayableTrack ? activeTrack!.youtubeVideoId! : '';
  const hostIsPlaying = isPlaybackActivelyPlaying(room.playback);
  const participantShouldAutoPlay = shouldParticipantAutoPlay(room.playback);
  const hostStatus: PlaybackStatus =
    room.playback?.status ?? (hostIsPlaying ? 'playing' : hasPlayableTrack ? 'paused' : 'idle');

  const clearSeekSettleTimer = useCallback(() => {
    if (seekSettleTimerRef.current !== null) {
      window.clearTimeout(seekSettleTimerRef.current);
      seekSettleTimerRef.current = null;
    }
  }, []);

  const issueProgrammaticPause = useCallback(
    (player: YouTubePlayerHandle) => {
      clearSeekSettleTimer();
      pendingSeekPlayRef.current = false;
      lastProgrammaticPauseAtMsRef.current = Date.now();
      player.pause();
    },
    [clearSeekSettleTimer],
  );

  const scheduleSeekSettle = useCallback(() => {
    clearSeekSettleTimer();
    pendingSeekPlayRef.current = true;
    seekSettleTimerRef.current = window.setTimeout(() => {
      seekSettleTimerRef.current = null;
      if (isHost || document.hidden || !pendingSeekPlayRef.current) return;
      if (participantPausedLocallyRef.current || suspendedWhileHiddenRef.current) {
        pendingSeekPlayRef.current = false;
        return;
      }
      if (!isPlaybackActivelyPlaying(latestPlaybackRef.current)) {
        pendingSeekPlayRef.current = false;
        return;
      }
      const player = playerRef.current;
      if (!player || !player.isReady()) {
        pendingSeekPlayRef.current = false;
        return;
      }
      const state = player.getPlayerState();
      if (state === 1) {
        pendingSeekPlayRef.current = false;
        needsResyncRef.current = false;
        return;
      }
      // Still buffering after seek: wait for onStateChange instead of issuing overlapping play()
      if (state === 3) {
        return;
      }
      pendingSeekPlayRef.current = false;
      logStageLifecycle('seek settle playVideo', {
        role: 'participant',
        mode: 'auto',
        state,
        iframeMounted: player.isIframeMounted(),
      });
      player.play('auto');
    }, SYNC_CONSTANTS.SEEK_SETTLE_TIMEOUT_MS);
  }, [clearSeekSettleTimer, isHost]);

  const flashSyncing = useCallback(() => {
    setIsSyncing(true);
    if (syncBadgeTimerRef.current !== null) {
      window.clearTimeout(syncBadgeTimerRef.current);
    }
    syncBadgeTimerRef.current = window.setTimeout(() => {
      setIsSyncing(false);
    }, 1400);
  }, []);

  useEffect(() => {
    return () => {
      if (syncBadgeTimerRef.current !== null) {
        window.clearTimeout(syncBadgeTimerRef.current);
      }
      if (hideFlagTimerRef.current !== null) {
        window.clearTimeout(hideFlagTimerRef.current);
      }
      if (seekSettleTimerRef.current !== null) {
        window.clearTimeout(seekSettleTimerRef.current);
      }
    };
  }, []);

  // Track browser connectivity so temporary disconnects display clearly & trigger resync on return
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (!isHost) {
        needsResyncRef.current = true;
      }
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [isHost]);

  // Reset local visual state when the selected track changes
  useEffect(() => {
    const trackChanged = prevTrackIdRef.current !== (activeTrack?.id ?? '');
    prevTrackIdRef.current = activeTrack?.id ?? '';

    setPlayerError(null);
    setScrubValue(null);
    setDuration(activeTrack?.durationSeconds ?? 0);

    if (!activeTrack) {
      setLocalStatus('idle');
      setCurrentTime(0);
      setAutoplayBlocked(false);
      setParticipantPausedLocally(false);
      setSuspendedWhileHidden(false);
      lastProgrammaticPauseAtMsRef.current = 0;
      pendingSeekPlayRef.current = false;
      clearSeekSettleTimer();
      return;
    }

    if (trackChanged) {
      const initialPos =
        room.playback?.currentTrackId === activeTrack.id
          ? computeExpectedPosition(room.playback, activeTrack.durationSeconds ?? 0)
          : 0;
      setCurrentTime(initialPos);
      setAutoplayBlocked(false);
      setParticipantPausedLocally(false);
      setSuspendedWhileHidden(false);
      setNeedsPlayerReload(false);
      lastProgrammaticPauseAtMsRef.current = 0;
      pendingSeekPlayRef.current = false;
      clearSeekSettleTimer();
      wasPlayingBeforeHideRef.current = false;
      lastStateBeforeHideRef.current = null;
      if (hideFlagTimerRef.current !== null) {
        window.clearTimeout(hideFlagTimerRef.current);
        hideFlagTimerRef.current = null;
      }
      if (isHostRef.current) {
        setLocalStatus(room.playback?.status ?? 'loading');
      } else {
        setLocalStatus(hostIsPlaying ? 'loading' : 'paused');
        needsResyncRef.current = true;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTrack?.id]);

  // Host periodic position checkpoint (~8s) only while visible and actively playing
  useEffect(() => {
    if (!isHost || !hasPlayableTrack || localStatus !== 'playing' || room.status !== 'active') {
      return;
    }
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      const player = playerRef.current;
      if (!player || !player.isReady() || !player.isIframeMounted()) return;
      if (player.getPlayerState() !== 1) return;
      const pos = player.getCurrentTime();
      if (Number.isFinite(pos) && pos >= 0) {
        onHostCheckpoint(pos);
      }
    }, SYNC_CONSTANTS.HOST_CHECKPOINT_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [isHost, hasPlayableTrack, localStatus, room.status, onHostCheckpoint]);

  // Apply participant sync whenever host playback state updates in Firestore
  const applyParticipantSync = useCallback(
    (
      forceCatchup = false,
      options?: { allowAutoPlay?: boolean; source?: PlaybackTriggerSource },
    ) => {
      if (isHost || !hasPlayableTrack) return;
      const player = playerRef.current;
      if (!player || !player.isReady()) return;

      const allowAutoPlay = options?.allowAutoPlay ?? true;
      const source: PlaybackTriggerSource = options?.source ?? 'auto';
      const playback = latestPlaybackRef.current;
      const dur = player.getDuration() || activeTrack?.durationSeconds || 0;
      const targetPlaying = isPlaybackActivelyPlaying(playback);
      const expected = computeExpectedPosition(playback, dur, Date.now());
      const actual = player.getCurrentTime();
      const now = Date.now();
      const playerState = player.getPlayerState();

      // Detect fresh host play transition only on authoritative non-loading/non-buffering
      // updates so transient host buffering never resets or flickers host intent tracking.
      const hostJustStartedPlaying =
        playback?.status !== 'loading' &&
        playback?.status !== 'buffering' &&
        targetPlaying &&
        !wasHostPlayingRef.current;
      if (playback?.status !== 'loading' && playback?.status !== 'buffering') {
        wasHostPlayingRef.current = targetPlaying;
      }

      if (hostJustStartedPlaying) {
        setParticipantPausedLocally(false);
        participantPausedLocallyRef.current = false;
      }

      if (
        playback?.status !== 'loading' &&
        playback?.status !== 'buffering' &&
        !targetPlaying
      ) {
        setAutoplayBlocked(false);
        setSuspendedWhileHidden(false);
        suspendedWhileHiddenRef.current = false;
      }

      const plan = computeParticipantSyncPlan({
        playback,
        documentHidden: document.hidden,
        hasUnlockedAudio: hasUnlockedAudioRef.current,
        participantPausedLocally: participantPausedLocallyRef.current,
        suspendedWhileHidden: suspendedWhileHiddenRef.current,
        hostJustStartedPlaying,
        forceCatchup,
        allowAutoPlay,
        needsResync: needsResyncRef.current,
        actualSeconds: actual,
        expectedSeconds: expected,
        playerState,
        nowMs: now,
        lastSeekAtMs: lastSeekAtRef.current,
        pendingSeekPlay: pendingSeekPlayRef.current,
      });

      if (plan.shouldPause) {
        issueProgrammaticPause(player);
      }

      if (plan.shouldSeek) {
        lastSeekAtRef.current = now;
        needsResyncRef.current = plan.preserveNeedsResync;
        flashSyncing();
        player.seekTo(expected, source);
        if (plan.waitForSeekSettle) {
          scheduleSeekSettle();
        }
        return;
      }

      if (plan.deferSeek) {
        needsResyncRef.current = true;
        logStageLifecycle('seek deferred while hidden', {
          role: 'participant',
          actual: Math.round(actual),
          expected: Math.round(expected),
          state: playerState,
        });
      }

      if (plan.shouldPlay) {
        clearSeekSettleTimer();
        pendingSeekPlayRef.current = false;
        needsResyncRef.current = plan.preserveNeedsResync;
        player.play(source);
        return;
      }

      if (plan.clearNeedsResync) {
        needsResyncRef.current = false;
        pendingSeekPlayRef.current = false;
        clearSeekSettleTimer();
      } else if (plan.preserveNeedsResync) {
        needsResyncRef.current = true;
      }
    },
    [
      activeTrack?.durationSeconds,
      clearSeekSettleTimer,
      flashSyncing,
      hasPlayableTrack,
      isHost,
      issueProgrammaticPause,
      scheduleSeekSettle,
    ],
  );

  // Run participant sync whenever Firestore playback state or online status updates
  const playbackUpdatedAtMs = room.playback?.updatedAt?.toMillis?.() ?? 0;
  useEffect(() => {
    if (isHost || !hasPlayableTrack) return;
    applyParticipantSync(false);
  }, [
    isHost,
    hasPlayableTrack,
    room.playback?.currentTrackId,
    room.playback?.currentVideoId,
    room.playback?.status,
    room.playback?.isPlaying,
    room.playback?.positionSeconds,
    playbackUpdatedAtMs,
    isOnline,
    applyParticipantSync,
  ]);

  // Keep participant's displayed host progress current even before they unlock audio
  const totalDuration = duration > 0 ? duration : (activeTrack?.durationSeconds ?? 0);
  const approachingEnd =
    hasPlayableTrack && isApproachingTrackEnd(currentTime, totalDuration);

  // Preload next track thumbnail ahead of end (safe, zero-audio lookahead preparation)
  useEffect(() => {
    if (!approachingEnd || !nextReadyTrack?.thumbnailUrl) return;
    if (preloadedThumbUrl === nextReadyTrack.thumbnailUrl) return;
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.src = nextReadyTrack.thumbnailUrl;
    setPreloadedThumbUrl(nextReadyTrack.thumbnailUrl);
  }, [approachingEnd, nextReadyTrack?.thumbnailUrl, preloadedThumbUrl]);

  // Subtle read-only elapsed position estimate only while host is playing and participant hasn't started yet
  useEffect(() => {
    if (isHost || !hasPlayableTrack || !hostIsPlaying || localStatus === 'playing') {
      return;
    }
    const tick = () => {
      if (document.hidden) return;
      setCurrentTime(computeExpectedPosition(latestPlaybackRef.current, totalDuration, Date.now()));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [isHost, hasPlayableTrack, hostIsPlaying, localStatus, totalDuration]);

  const handlePlayerReady = useCallback(() => {
    if (isHost) return;
    // On initial mount/late join, sync player position to host's checkpoint immediately
    applyParticipantSync(true);
  }, [applyParticipantSync, isHost]);

  const handlePlayerStateChange = (
    status: PlaybackStatus,
    posSeconds: number,
    durSeconds: number,
  ) => {
    setLocalStatus(status);
    setCurrentTime(posSeconds);
    if (durSeconds > 0) {
      setDuration(durSeconds);
    }

    if (isHost) {
      if (status === 'playing') {
        setPlayerError(null);
        setAutoplayBlocked(false);
        setSuspendedWhileHidden(false);
        setNeedsPlayerReload(false);
        wasPlayingBeforeHideRef.current = false;
        if (hideFlagTimerRef.current !== null) {
          window.clearTimeout(hideFlagTimerRef.current);
          hideFlagTimerRef.current = null;
        }
      } else if (status === 'paused') {
        // Record if OS paused host playback while backgrounded so UI stays honest on return
        const isDuringOrJustAfterHide =
          document.hidden ||
          (lastForegroundAtMsRef.current > 0 && Date.now() - lastForegroundAtMsRef.current < 1500);
        if (isDuringOrJustAfterHide && wasPlayingBeforeHideRef.current) {
          setSuspendedWhileHidden(true);
        }
      }
      // Host explicitly writes 'loading' in handleSelectTrack/handleTrackEnded; skip
      // forwarding synthetic 'loading' events to prevent overwriting the outgoing track
      if (status !== 'loading') {
        onPlayerStateChange(status, posSeconds, durSeconds);
      }
      return;
    }

    // Participant side: never writes to Firestore
    if (status === 'playing') {
      lastProgrammaticPauseAtMsRef.current = 0;
      pendingSeekPlayRef.current = false;
      clearSeekSettleTimer();
      setHasUnlockedAudio(true);
      setAutoplayBlocked(false);
      setParticipantPausedLocally(false);
      participantPausedLocallyRef.current = false;
      setSuspendedWhileHidden(false);
      suspendedWhileHiddenRef.current = false;
      setNeedsPlayerReload(false);
      wasPlayingBeforeHideRef.current = false;
      if (hideFlagTimerRef.current !== null) {
        window.clearTimeout(hideFlagTimerRef.current);
        hideFlagTimerRef.current = null;
      }
      setPlayerError(null);
      if (playerRef.current) {
        setIsMuted(playerRef.current.isMuted());
      }
      // Catch up if buffering caused drift while starting, but defer seeks while hidden
      const playback = latestPlaybackRef.current;
      if (document.hidden) {
        const expected = computeExpectedPosition(playback, durSeconds || totalDuration, Date.now());
        if (
          isPlaybackActivelyPlaying(playback) &&
          shouldCorrectDrift(posSeconds, expected, SYNC_CONSTANTS.DRIFT_THRESHOLD_SECONDS)
        ) {
          needsResyncRef.current = true;
        }
      } else if (needsResyncRef.current) {
        applyParticipantSync(true, { allowAutoPlay: false, source: 'auto' });
      } else {
        const expected = computeExpectedPosition(playback, durSeconds || totalDuration, Date.now());
        if (
          playback?.status === 'playing' &&
          Date.now() - lastSeekAtRef.current >= SYNC_CONSTANTS.SEEK_COOLDOWN_MS &&
          shouldCorrectDrift(posSeconds, expected, SYNC_CONSTANTS.DRIFT_THRESHOLD_SECONDS)
        ) {
          lastSeekAtRef.current = Date.now();
          needsResyncRef.current = true;
          flashSyncing();
          playerRef.current?.seekTo(expected, 'auto');
        }
      }
    } else if (status === 'paused') {
      const playback = latestPlaybackRef.current;
      const now = Date.now();

      // If an automatic visible seek settled in PAUSED/CUED while host intends to play,
      // trigger one follow-up play('auto') instead of misclassifying it as a user pause.
      if (
        pendingSeekPlayRef.current &&
        !document.hidden &&
        isPlaybackActivelyPlaying(playback) &&
        !participantPausedLocallyRef.current &&
        !suspendedWhileHiddenRef.current
      ) {
        pendingSeekPlayRef.current = false;
        clearSeekSettleTimer();
        logStageLifecycle('post-seek pause -> playVideo', {
          role: 'participant',
          mode: 'auto',
          iframeMounted: playerRef.current?.isIframeMounted() ?? false,
        });
        playerRef.current?.play('auto');
        return;
      }

      if (!isPlaybackActivelyPlaying(playback)) {
        pendingSeekPlayRef.current = false;
        clearSeekSettleTimer();
        return;
      }

      // Ignore delayed PAUSED echoes caused by Jamify's own recent player.pause() call
      if (
        shouldIgnorePauseEcho({
          nowMs: now,
          lastProgrammaticPauseAtMs: lastProgrammaticPauseAtMsRef.current,
        })
      ) {
        logStageLifecycle('pause echo ignored', {
          role: 'participant',
          elapsedMs: now - lastProgrammaticPauseAtMsRef.current,
        });
        return;
      }

      if (hasUnlockedAudioRef.current) {
        // Distinguish mobile OS/browser background suspension from the user tapping pause
        const failureKind = classifyAutoplayFailure({
          documentHidden: document.hidden,
          lastForegroundAtMs: lastForegroundAtMsRef.current,
          nowMs: now,
        });
        if (failureKind === 'background_suspended') {
          setSuspendedWhileHidden(true);
          suspendedWhileHiddenRef.current = true;
          needsResyncRef.current = true;
        } else {
          setParticipantPausedLocally(true);
          participantPausedLocallyRef.current = true;
        }
      }
    }
  };

  const handlePlayerProgress = (posSeconds: number, durSeconds: number) => {
    if (scrubValue === null) {
      setCurrentTime(posSeconds);
    }
    if (durSeconds > 0) {
      setDuration(durSeconds);
    }
  };

  const handlePlayerEndedInternal = (endedVideoId: string) => {
    if (!isHost) {
      setLocalStatus('ended');
      return;
    }

    // Best-effort near-gapless transition: immediately switch the single reused YouTube
    // iframe to the next ready track BEFORE waiting for the Firestore round-trip.
    const nextReady = nextReadyTrackRef.current;
    if (nextReady && nextReady.youtubeVideoId && nextReady.youtubeVideoId !== endedVideoId) {
      playerRef.current?.loadVideo(nextReady.youtubeVideoId, true, 0);
    }

    onTrackEnded(endedVideoId);
  };

  const handlePlayerErrorInternal = (error: YouTubePlayerErrorInfo) => {
    setPlayerError(error);
    setLocalStatus('error');
    if (isHost) {
      onPlayerError(error);
    }
  };

  const handleAutoplayBlocked = useCallback(() => {
    const player = playerRef.current;
    const ready = player?.isReady() ?? false;
    const state = ready ? player?.getPlayerState() ?? null : null;
    const failureKind = classifyAutoplayFailure({
      documentHidden: document.hidden,
      lastForegroundAtMs: lastForegroundAtMsRef.current,
      nowMs: Date.now(),
    });
    logStageLifecycle('autoplay blocked', {
      role: isHost ? 'host' : 'participant',
      failureKind,
      hidden: document.hidden,
      ready,
      iframeMounted: player?.isIframeMounted() ?? false,
      state,
    });
    if (failureKind === 'background_suspended') {
      setSuspendedWhileHidden(true);
      suspendedWhileHiddenRef.current = true;
      if (!isHost) {
        needsResyncRef.current = true;
      }
    } else {
      setAutoplayBlocked(true);
    }
  }, [isHost]);

  // Lifecycle recovery across phone lock/unlock, app switch, tab switch, and bfcache restore.
  // Never pauses or destroys the player when hidden; reconciles real state on return.
  const localStatusRef = useRef<PlaybackStatus>(localStatus);
  localStatusRef.current = localStatus;
  const activeVideoIdRef = useRef<string>(activeVideoId);
  activeVideoIdRef.current = activeVideoId;
  const onHostCheckpointRef = useRef(onHostCheckpoint);
  onHostCheckpointRef.current = onHostCheckpoint;
  const onPlayerStateChangeRef = useRef(onPlayerStateChange);
  onPlayerStateChangeRef.current = onPlayerStateChange;
  const applyParticipantSyncRef = useRef(applyParticipantSync);
  applyParticipantSyncRef.current = applyParticipantSync;
  const activeTrackDurationRef = useRef<number>(activeTrack?.durationSeconds ?? 0);
  activeTrackDurationRef.current = activeTrack?.durationSeconds ?? 0;
  const handlePlayerEndedRef = useRef<(videoId: string) => void>(() => {});

  useEffect(() => {
    const scheduleClearWasPlayingFlag = () => {
      if (hideFlagTimerRef.current !== null) {
        window.clearTimeout(hideFlagTimerRef.current);
      }
      // Keep wasPlayingBeforeHideRef intact for 1.5s so delayed OS pause events after wake see it
      hideFlagTimerRef.current = window.setTimeout(() => {
        wasPlayingBeforeHideRef.current = false;
        hideFlagTimerRef.current = null;
      }, 1500);
    };

    const handleEnterBackground = (eventName: string) => {
      if (hideFlagTimerRef.current !== null) {
        window.clearTimeout(hideFlagTimerRef.current);
        hideFlagTimerRef.current = null;
      }
      const player = playerRef.current;
      const ready = player?.isReady() ?? false;
      const iframeMounted = player?.isIframeMounted() ?? false;
      const currentState = ready ? player?.getPlayerState() ?? null : null;

      // Sequential visibilitychange/pagehide/freeze events can fire after the OS already paused;
      // record the initial pre-background playing state only once per background cycle.
      if (hiddenAtMsRef.current === 0) {
        hiddenAtMsRef.current = Date.now();
        wasPlayingBeforeHideRef.current = localStatusRef.current === 'playing';
        lastStateBeforeHideRef.current = currentState;
      }

      logStageLifecycle(eventName, {
        role: isHost ? 'host' : 'participant',
        hidden: document.hidden,
        ready,
        iframeMounted,
        stateBefore: lastStateBeforeHideRef.current,
        wasPlaying: wasPlayingBeforeHideRef.current,
      });
    };

    const handleReturnForeground = (eventName: string) => {
      if (document.hidden) return;
      const now = Date.now();
      lastForegroundAtMsRef.current = now;
      const wasHiddenMs = hiddenAtMsRef.current > 0 ? now - hiddenAtMsRef.current : 0;
      hiddenAtMsRef.current = 0;

      const player = playerRef.current;
      const ready = player?.isReady() ?? false;
      const iframeMounted = player?.isIframeMounted() ?? false;
      const stateAfter = ready ? player?.getPlayerState() ?? null : null;
      const stateBefore = lastStateBeforeHideRef.current;
      const role = isHost ? 'host' : 'participant';

      // Never call playVideo() automatically on foreground return; reconcile state and show clear resume UI.
      if (!player || !ready || !iframeMounted || stateAfter === null) {
        logStageLifecycle('return foreground', {
          event: eventName,
          role,
          mode: 'auto',
          wasHiddenMs,
          ready,
          iframeMounted,
          stateBefore,
          stateAfter,
          action: 'await_manual_reload',
        });
        setLocalStatus('paused');
        setSuspendedWhileHidden(true);
        setNeedsPlayerReload(true);
        if (isHost) {
          if (isPlaybackActivelyPlaying(latestPlaybackRef.current)) {
            onPlayerStateChangeRef.current(
              'paused',
              player && ready ? player.getCurrentTime() : 0,
              activeTrackDurationRef.current || 0,
            );
          }
        } else {
          needsResyncRef.current = true;
        }
        scheduleClearWasPlayingFlag();
        return;
      }

      setNeedsPlayerReload(false);
      const pos = player.getCurrentTime();
      const dur = player.getDuration() || activeTrackDurationRef.current || 0;
      setCurrentTime(pos);
      if (dur > 0) setDuration(dur);

      if (isHost) {
        let action = 'none';
        // Host recovery: reconcile Firestore with actual YouTube player state after suspension
        if (stateAfter === 1) {
          action = 'checkpoint';
          setLocalStatus('playing');
          setAutoplayBlocked(false);
          setSuspendedWhileHidden(false);
          wasPlayingBeforeHideRef.current = false;
          if (hideFlagTimerRef.current !== null) {
            window.clearTimeout(hideFlagTimerRef.current);
            hideFlagTimerRef.current = null;
          }
          onHostCheckpointRef.current(pos);
        } else if (stateAfter === 2 || stateAfter === -1 || stateAfter === 5) {
          action = 'mark_suspended';
          setLocalStatus('paused');
          if (
            wasPlayingBeforeHideRef.current ||
            isPlaybackActivelyPlaying(latestPlaybackRef.current)
          ) {
            setSuspendedWhileHidden(true);
          }
          if (isPlaybackActivelyPlaying(latestPlaybackRef.current)) {
            onPlayerStateChangeRef.current('paused', pos, dur);
          }
          scheduleClearWasPlayingFlag();
        } else if (stateAfter === 0) {
          action = 'ended';
          setLocalStatus('ended');
          scheduleClearWasPlayingFlag();
          handlePlayerEndedRef.current(activeVideoIdRef.current);
        } else if (stateAfter === 3) {
          action = 'buffering';
          setLocalStatus('buffering');
          scheduleClearWasPlayingFlag();
        } else {
          scheduleClearWasPlayingFlag();
        }

        logStageLifecycle('return foreground', {
          event: eventName,
          role,
          mode: 'auto',
          wasHiddenMs,
          ready,
          iframeMounted,
          stateBefore,
          stateAfter,
          action,
        });
        return;
      }

      // Participant recovery: avoid seeking or playing automatically outside a user gesture
      const playback = latestPlaybackRef.current;
      const targetVideoId = playback?.currentVideoId ?? '';
      const hostPlaying = isPlaybackActivelyPlaying(playback);
      const trackChangedWhileHidden =
        Boolean(targetVideoId) &&
        Boolean(activeVideoIdRef.current) &&
        targetVideoId !== activeVideoIdRef.current;

      if (!trackChangedWhileHidden) {
        setIsMuted(player.isMuted());
      }

      let action = 'none';
      if (stateAfter === 1) {
        action = hostPlaying ? 'already_playing' : 'align_pause_with_host';
        setLocalStatus('playing');
        setAutoplayBlocked(false);
        setSuspendedWhileHidden(false);
        wasPlayingBeforeHideRef.current = false;
        if (hideFlagTimerRef.current !== null) {
          window.clearTimeout(hideFlagTimerRef.current);
          hideFlagTimerRef.current = null;
        }
        if (!hostPlaying) {
          applyParticipantSyncRef.current(true, { allowAutoPlay: false, source: 'auto' });
        }
      } else if (stateAfter === 2 || stateAfter === -1 || stateAfter === 5) {
        setLocalStatus('paused');
        const likelySuspended =
          hostPlaying &&
          !participantPausedLocallyRef.current &&
          (wasPlayingBeforeHideRef.current ||
            hasUnlockedAudioRef.current ||
            localStatusRef.current === 'playing');
        if (likelySuspended) {
          setSuspendedWhileHidden(true);
          needsResyncRef.current = true;
          action = 'await_manual_resume';
        } else if (!hostPlaying) {
          action = 'align_pause_with_host';
          applyParticipantSyncRef.current(true, { allowAutoPlay: false, source: 'auto' });
        } else {
          action = 'await_initial_tap';
        }
        scheduleClearWasPlayingFlag();
      } else if (stateAfter === 3) {
        action = 'buffering';
        setLocalStatus('buffering');
        scheduleClearWasPlayingFlag();
      } else if (stateAfter === 0) {
        action = 'ended';
        setLocalStatus('ended');
        scheduleClearWasPlayingFlag();
      } else {
        scheduleClearWasPlayingFlag();
      }

      if (trackChangedWhileHidden && hostPlaying) {
        needsResyncRef.current = true;
      }

      logStageLifecycle('return foreground', {
        event: eventName,
        role,
        mode: 'auto',
        wasHiddenMs,
        ready,
        iframeMounted,
        stateBefore,
        stateAfter,
        hostPlaying,
        trackChangedWhileHidden,
        action,
      });
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        handleEnterBackground('visibilitychange:hidden');
      } else {
        handleReturnForeground('visibilitychange:visible');
      }
    };
    const handlePageHide = () => handleEnterBackground('pagehide');
    const handlePageShow = () => handleReturnForeground('pageshow');
    const handleFreeze = () => handleEnterBackground('freeze');
    const handleResume = () => handleReturnForeground('resume');

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    document.addEventListener('freeze', handleFreeze);
    document.addEventListener('resume', handleResume);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
      document.removeEventListener('freeze', handleFreeze);
      document.removeEventListener('resume', handleResume);
      if (hideFlagTimerRef.current !== null) {
        window.clearTimeout(hideFlagTimerRef.current);
        hideFlagTimerRef.current = null;
      }
    };
  }, [isHost]);

  handlePlayerEndedRef.current = handlePlayerEndedInternal;

  const handleManualReload = () => {
    const player = playerRef.current;
    if (!player) return;
    const resumePos = isHost
      ? Math.max(0, currentTime || room.playback?.positionSeconds || 0)
      : computeExpectedPosition(latestPlaybackRef.current, totalDuration, Date.now());
    const shouldPlay = isHost ? true : isPlaybackActivelyPlaying(latestPlaybackRef.current);
    logStageLifecycle('reload requested', {
      role: isHost ? 'host' : 'participant',
      mode: 'gesture',
      reason: 'manual_reload_button',
      resumePosition: Math.round(resumePos),
    });
    setAutoplayBlocked(false);
    setNeedsPlayerReload(false);
    if (!isHost) {
      setHasUnlockedAudio(true);
      setParticipantPausedLocally(false);
    }
    player.reloadCurrent({ autoPlay: shouldPlay, startSeconds: resumePos, source: 'gesture' });
  };

  const handleTapToSync = () => {
    if (isHost || !hasPlayableTrack) return;
    lastProgrammaticPauseAtMsRef.current = 0;
    pendingSeekPlayRef.current = false;
    clearSeekSettleTimer();
    setHasUnlockedAudio(true);
    setAutoplayBlocked(false);
    setParticipantPausedLocally(false);
    participantPausedLocallyRef.current = false;
    setSuspendedWhileHidden(false);
    suspendedWhileHiddenRef.current = false;
    wasPlayingBeforeHideRef.current = false;
    if (hideFlagTimerRef.current !== null) {
      window.clearTimeout(hideFlagTimerRef.current);
      hideFlagTimerRef.current = null;
    }
    needsResyncRef.current = true;
    flashSyncing();

    const player = playerRef.current;
    if (!player) return;

    const ready = player.isReady();
    const iframeMounted = player.isIframeMounted();
    const state = ready ? player.getPlayerState() : null;
    const expected = computeExpectedPosition(latestPlaybackRef.current, totalDuration, Date.now());
    const actual = ready ? player.getCurrentTime() : 0;
    const hostPlaying = isPlaybackActivelyPlaying(latestPlaybackRef.current);

    logStageLifecycle('participant resume gesture', {
      role: 'participant',
      mode: 'gesture',
      ready,
      iframeMounted,
      state,
      hostPlaying,
      actual: Math.round(actual),
      expected: Math.round(expected),
    });

    if (!ready || !iframeMounted || state === null) {
      setSuspendedWhileHidden(true);
      suspendedWhileHiddenRef.current = true;
      setNeedsPlayerReload(true);
      player.reloadCurrent({ autoPlay: hostPlaying, startSeconds: expected, source: 'gesture' });
      return;
    }

    setNeedsPlayerReload(false);
    player.unMute();
    setIsMuted(false);

    if ((state === -1 || state === 5) && activeVideoId) {
      lastSeekAtRef.current = Date.now();
      player.loadVideo(activeVideoId, hostPlaying, expected, 'gesture');
      return;
    }

    const needsSeek = shouldCorrectDrift(
      actual,
      expected,
      SYNC_CONSTANTS.JOIN_CATCHUP_THRESHOLD_SECONDS,
    );

    if (hostPlaying) {
      if (needsSeek) {
        lastSeekAtRef.current = Date.now();
        player.seekTo(expected, 'gesture');
      }
      // Keep needsResyncRef true until PLAYING confirms recovery at the expected position
      player.play('gesture');
    } else {
      if (needsSeek) {
        lastSeekAtRef.current = Date.now();
        player.seekTo(expected, 'gesture');
      }
      needsResyncRef.current = false;
      issueProgrammaticPause(player);
    }
  };

  const handleUnmuteClick = () => {
    playerRef.current?.unMute();
    setIsMuted(false);
  };

  const handlePlayPauseClick = () => {
    if (!isHost || !hasPlayableTrack) return;
    const player = playerRef.current;
    if (!player) return;

    const ready = player.isReady();
    const iframeMounted = player.isIframeMounted();
    const state = ready ? player.getPlayerState() : null;
    const resumePos = Math.max(0, currentTime || room.playback?.positionSeconds || 0);

    logStageLifecycle('host play/pause gesture', {
      role: 'host',
      mode: 'gesture',
      localStatus,
      ready,
      iframeMounted,
      state,
      resumePosition: Math.round(resumePos),
    });

    if (localStatus === 'playing' && state === 1) {
      player.pause();
      return;
    }

    setAutoplayBlocked(false);

    if (!ready || !iframeMounted || state === null) {
      setSuspendedWhileHidden(true);
      setNeedsPlayerReload(true);
      player.reloadCurrent({ autoPlay: true, startSeconds: resumePos, source: 'gesture' });
      return;
    }

    setNeedsPlayerReload(false);

    if (localStatus === 'ended' || state === 0) {
      player.seekTo(0, 'gesture');
      player.play('gesture');
    } else if (state === -1 || state === 5) {
      player.loadVideo(activeVideoId, true, resumePos, 'gesture');
    } else {
      player.play('gesture');
    }
  };

  const commitSeek = (seconds: number) => {
    const safeSeconds = Math.max(0, Math.min(totalDuration || seconds, seconds));
    setScrubValue(null);
    setCurrentTime(safeSeconds);
    playerRef.current?.seekTo(safeSeconds);
    onHostSeek(safeSeconds);
  };

  const displayTime = scrubValue !== null ? scrubValue : Math.min(currentTime, totalDuration || currentTime);
  const progressPercent =
    totalDuration > 0 ? Math.max(0, Math.min(100, (displayTime / totalDuration) * 100)) : 0;

  const isPlayingUI = localStatus === 'playing';
  const isBusyUI = localStatus === 'loading' || localStatus === 'buffering' || isSyncing;
  const watchUrl = activeVideoId ? `https://www.youtube.com/watch?v=${activeVideoId}` : '';

  const needsParticipantTap =
    !isHost &&
    hasPlayableTrack &&
    hostIsPlaying &&
    (!hasUnlockedAudio ||
      autoplayBlocked ||
      participantPausedLocally ||
      suspendedWhileHidden ||
      localStatus !== 'playing');

  // Honest participant & host status labels (never claims playback is active when suspended)
  const statusLabel = isHost
    ? suspendedWhileHidden && localStatus === 'paused'
      ? 'Paused by device · tap Play'
      : getHostStatusLabel(localStatus, hasPlayableTrack)
    : !isOnline
      ? 'Offline · reconnecting'
      : localStatus === 'error'
        ? 'Playback error'
        : hostStatus === 'error'
          ? 'Host playback error'
          : !hostIsPlaying
            ? hostStatus === 'ended'
              ? 'Ended'
              : hostStatus === 'loading'
                ? 'Host loading'
                : hostStatus === 'buffering'
                  ? 'Host buffering'
                  : 'Paused with host'
            : localStatus === 'playing' && !isMuted
              ? isSyncing
                ? 'Syncing...'
                : hostStatus === 'buffering'
                  ? 'Host buffering'
                  : 'Listening in sync'
              : localStatus === 'playing' && isMuted
                ? 'Muted · tap Unmute'
                : localStatus === 'buffering'
                  ? 'Buffering'
                  : suspendedWhileHidden
                    ? 'Paused by device · tap to resume'
                    : autoplayBlocked
                      ? 'Autoplay blocked'
                      : hasUnlockedAudio
                        ? participantPausedLocally
                          ? 'Paused locally'
                          : 'Syncing...'
                        : 'Tap to sync & listen';

  const statusTextColor =
    localStatus === 'error' || !isOnline
      ? 'text-[#F87171]'
      : statusLabel === 'Listening in sync' || isBusyUI
        ? 'text-[#C9F23D]'
        : statusLabel === 'Muted · tap Unmute' ||
            statusLabel === 'Host buffering' ||
            autoplayBlocked ||
            suspendedWhileHidden
          ? 'text-[#FBBF24]'
          : 'text-[#F5F6F3]';

  const handlePresentationModeChange = (mode: PresentationMode) => {
    if (mode === presentationMode) return;
    setImageError(false);
    setPresentationMode(mode);
    savePresentationMode(mode);
  };

  const renderModeSwitch = () => (
    <div
      role="group"
      aria-label="Presentation mode"
      className="inline-flex items-center rounded-[2px] bg-[#060708] border border-[#232830] divide-x divide-[#232830] shrink-0 overflow-hidden"
    >
      <button
        type="button"
        onClick={() => handlePresentationModeChange('video')}
        aria-pressed={presentationMode === 'video'}
        className={`jamify-press min-h-[44px] sm:min-h-[34px] inline-flex items-center gap-1.5 px-3.5 py-1 text-xs font-semibold whitespace-nowrap ${
          presentationMode === 'video'
            ? 'bg-[#C9F23D] text-[#060708]'
            : 'text-[#A1A9B3] hover:text-[#F5F6F3] hover:bg-[#15181E]'
        }`}
      >
        <MonitorPlay className="w-3.5 h-3.5" aria-hidden="true" />
        Video
      </button>
      <button
        type="button"
        onClick={() => handlePresentationModeChange('audio')}
        aria-pressed={presentationMode === 'audio'}
        className={`jamify-press min-h-[44px] sm:min-h-[34px] inline-flex items-center gap-1.5 px-3.5 py-1 text-xs font-semibold whitespace-nowrap ${
          presentationMode === 'audio'
            ? 'bg-[#C9F23D] text-[#060708]'
            : 'text-[#A1A9B3] hover:text-[#F5F6F3] hover:bg-[#15181E]'
        }`}
      >
        <Disc3 className="w-3.5 h-3.5" aria-hidden="true" />
        Audio
      </button>
    </div>
  );

  // Idle stage when no playable YouTube track is selected yet
  if (!hasPlayableTrack || !activeTrack) {
    return (
      <section
        aria-label="Current Track Stage"
        className="space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-[#A1A9B3]">
            <span className="font-mono text-[#C9F23D]">Deck</span>
            <span className="text-[#343C47]" aria-hidden="true">/</span>
            <span>Standby</span>
          </div>
          {renderModeSwitch()}
        </div>

        {/* Architectural Idle Plinth with Prominent Kiss Land Vinyl Artwork */}
        <div className="group relative bg-[#060708] border border-[#232830] jamify-draft-grid rounded-[2px] overflow-hidden">
          <div
            aria-hidden="true"
            className="jamify-hero-ambient pointer-events-none absolute -left-20 -top-20 w-96 h-96 rounded-full bg-[radial-gradient(circle,rgba(58,179,152,0.22),transparent_68%)]"
          />

          <div className="relative flex flex-col sm:flex-row items-stretch">
            <div className="relative w-full sm:w-60 md:w-72 aspect-square sm:aspect-auto sm:min-h-[280px] bg-[#101216] border-b sm:border-b-0 sm:border-r border-[#232830] shrink-0 overflow-hidden">
              {!imageError ? (
                <img
                  src={presentationMode === 'audio' ? KISS_LAND_IDLE_SRC : ALBUM_PLACEHOLDER_SRC}
                  alt={
                    presentationMode === 'audio'
                      ? 'Dark turntable playing the translucent turquoise Kiss Land vinyl record beside studio headphones'
                      : 'Minimalist charcoal vinyl sleeve artwork placeholder'
                  }
                  referrerPolicy="no-referrer"
                  onError={() => setImageError(true)}
                  className="w-full h-full object-cover object-center sm:absolute sm:inset-0 transition-transform duration-700 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.02]"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center bg-[#0A0B0D]">
                  <svg width="72" height="72" viewBox="0 0 64 64" fill="none" aria-hidden="true">
                    <circle cx="32" cy="32" r="24" stroke="#343C47" strokeWidth="1.5" />
                    <circle cx="32" cy="32" r="14" stroke="#3AB398" strokeWidth="1.5" strokeOpacity="0.6" />
                    <circle cx="32" cy="32" r="8" stroke="#C9F23D" strokeWidth="1.5" strokeDasharray="18 32" />
                    <circle cx="32" cy="32" r="3" fill="#C9F23D" />
                  </svg>
                </div>
              )}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#060708]/85 to-transparent"
              />
              <span className="absolute left-3.5 bottom-3 font-mono text-[11px] text-[#E5E8EC]">
                {presentationMode === 'audio' ? 'Vinyl deck · Kiss Land' : 'Video stage'}
              </span>
            </div>

            <div className="flex-1 min-w-0 flex flex-col justify-between">
              <div className="px-6 py-7 sm:py-8 space-y-4">
                <p className="text-xs text-[#A1A9B3]">
                  {presentationMode === 'audio' ? 'Turntable standby' : 'YouTube stage standby'}
                  <span className="text-[#343C47] mx-2" aria-hidden="true">·</span>
                  <span>Synced room</span>
                </p>
                <h2 className="font-display text-3xl sm:text-[34px] font-bold text-[#F5F6F3] leading-[1.03] tracking-[-0.035em] text-balance">
                  No track playing yet
                </h2>
                <p className="text-sm text-[#A1A9B3] max-w-[44ch] leading-[1.65]">
                  {firstPlayableTrack
                    ? isHost
                      ? `Up first: "${firstPlayableTrack.title}"${firstPlayableTrack.artist ? ` by ${firstPlayableTrack.artist}` : ''}. Press play to start the session for everyone.`
                      : `Waiting for ${room.hostName} to start playback from the shared queue.`
                    : queueCount > 0
                      ? 'The queue currently holds manual text requests waiting for a YouTube match. Search YouTube to add a playable track.'
                      : 'Search YouTube below to line up tracks in real time. Once a song is queued, the host can start synchronized playback.'}
                </p>

                {isHost && firstPlayableTrack && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={onPlayFirst}
                      className="jamify-press min-h-[46px] inline-flex items-center gap-2 px-6 py-2.5 rounded-[2px] bg-[#C9F23D] hover:bg-[#D7F766] text-[#060708] text-sm font-semibold whitespace-nowrap"
                    >
                      <Play className="w-4 h-4 fill-current" />
                      Play first track
                    </button>
                  </div>
                )}
              </div>

              <div className="px-6 py-3 border-t border-[#232830] bg-[#101216]/75 flex flex-wrap items-center justify-between gap-2 text-xs text-[#A1A9B3]">
                {isHost ? (
                  <span className="inline-flex items-center gap-1.5 text-[#C9F23D] font-medium">
                    <Crown className="w-3.5 h-3.5" aria-hidden="true" />
                    You host playback
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-[#F5F6F3]">
                    <Lock className="w-3.5 h-3.5 text-[#A1A9B3]" aria-hidden="true" />
                    {room.hostName} controls playback
                  </span>
                )}
                <span className="font-mono tabular-nums text-[#707884]">
                  {String(queueCount).padStart(2, '0')} {queueCount === 1 ? 'track' : 'tracks'} queued
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Standby Recessed Transport Console */}
        <div className="bg-[#060708] border border-[#232830] rounded-[2px] px-4 sm:px-5 py-4 space-y-4">
          <div className="flex items-center gap-3.5">
            <span className="font-mono text-xs text-[#707884] tabular-nums w-11 text-right shrink-0">
              0:00
            </span>
            <div
              role="progressbar"
              aria-label="No track selected"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={0}
              className="flex-1 h-1 bg-[#232830] rounded-[1px] overflow-hidden"
            >
              <div className="h-full w-0 bg-[#C9F23D]" />
            </div>
            <span className="font-mono text-xs text-[#707884] tabular-nums w-11 shrink-0">
              --:--
            </span>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1 border-t border-[#232830]/80">
            {isHost ? (
              <div className="flex items-center justify-center sm:justify-start gap-2 pt-2 sm:pt-1">
                <button
                  type="button"
                  disabled
                  aria-label="Previous track unavailable"
                  className="w-10 h-10 rounded-[2px] flex items-center justify-center bg-[#101216] border border-[#232830] text-[#707884] cursor-not-allowed"
                >
                  <SkipBack className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={onPlayFirst}
                  disabled={!firstPlayableTrack}
                  aria-label={firstPlayableTrack ? 'Play first queued YouTube track' : 'No playable YouTube track queued'}
                  className={`jamify-press w-11 h-11 rounded-full flex items-center justify-center ${
                    firstPlayableTrack
                      ? 'bg-[#C9F23D] hover:bg-[#D7F766] text-[#060708]'
                      : 'bg-[#15181E] border border-[#343C47] text-[#707884] cursor-not-allowed'
                  }`}
                >
                  <Play className="w-4 h-4 ml-0.5 fill-current" />
                </button>
                <button
                  type="button"
                  disabled
                  aria-label="Next track unavailable"
                  className="w-10 h-10 rounded-[2px] flex items-center justify-center bg-[#101216] border border-[#232830] text-[#707884] cursor-not-allowed"
                >
                  <SkipForward className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-center sm:justify-start gap-2 text-xs text-[#A1A9B3] pt-2 sm:pt-1">
                <Lock className="w-3.5 h-3.5 text-[#707884]" aria-hidden="true" />
                <span>Waiting for host</span>
              </div>
            )}

            <p className="text-xs text-[#707884] text-center sm:text-right pt-0 sm:pt-1">
              {isHost
                ? 'Select any ready YouTube track in the queue to begin.'
                : `Only ${room.hostName} can play, pause, skip, or seek.`}
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Current Track Stage"
      className="@container space-y-4"
    >
      {/* Local-only presentation mode switch + direct YouTube link */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {renderModeSwitch()}

        <a
          href={watchUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="jamify-press min-h-[44px] sm:min-h-[34px] inline-flex items-center gap-1.5 px-3.5 py-1 rounded-[2px] bg-[#060708] hover:bg-[#15181E] border border-[#232830] hover:border-[#343C47] text-xs font-medium text-[#A1A9B3] hover:text-[#F5F6F3] whitespace-nowrap shrink-0"
        >
          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          Watch on YouTube
        </a>
      </div>

      {/*
        Single persistent layout container so switching Video / Audio mode ONLY
        changes CSS classes. Both keyed slots keep fixed tree positions so the
        official YouTubePlayer never unmounts, reloads, or interrupts playback.
      */}
      <div
        key="stage-layout"
        className={
          presentationMode === 'audio'
            ? 'flex flex-col @[800px]:flex-row @[800px]:items-stretch gap-4'
            : 'block'
        }
      >
        <div
          key="vinyl-slot"
          aria-hidden={presentationMode !== 'audio'}
          className={presentationMode === 'audio' ? 'flex-1 min-w-0' : 'hidden'}
        >
          <VinylPresentation
            title={activeTrack.title}
            artist={activeTrack.artist}
            thumbnailUrl={activeTrack.thumbnailUrl}
            durationText={activeTrack.durationText}
            addedByName={activeTrack.addedByName}
            status={localStatus}
            statusLabel={statusLabel}
            statusTextColor={statusTextColor}
            progressPercent={progressPercent}
            isBusy={isBusyUI}
            isOnline={isOnline}
            upNextTitle={approachingEnd && nextReadyTrack ? nextReadyTrack.title : undefined}
          />
        </div>

        {/* Independent official YouTube IFrame Player for BOTH host and participants */}
        <div
          key="yt-player-slot"
          className={
            presentationMode === 'audio'
              ? 'w-full @[800px]:w-[340px] shrink-0 self-center'
              : 'w-full'
          }
        >
          <YouTubePlayer
            ref={playerRef}
            videoId={activeVideoId}
            title={activeTrack.title}
            autoPlay={isHost ? autoPlayRequested : hasUnlockedAudio && participantShouldAutoPlay}
            startSeconds={
              room.playback?.currentTrackId === activeTrack.id
                ? computeExpectedPosition(room.playback, activeTrack.durationSeconds ?? 0)
                : 0
            }
            onReady={handlePlayerReady}
            onStateChange={handlePlayerStateChange}
            onProgress={handlePlayerProgress}
            onEnded={handlePlayerEndedInternal}
            onError={handlePlayerErrorInternal}
            onMutedChange={(muted) => setIsMuted(muted)}
            onAutoplayBlocked={handleAutoplayBlocked}
            onSkipNext={isHost ? onNext : undefined}
            canSkipNext={isHost && canNext}
          />
        </div>
      </div>

      {/* Offline / host-left notices */}
      {!isOnline && (
        <div
          role="alert"
          className="flex items-center gap-2.5 rounded-[2px] bg-[#1A1111] border border-[#5A2A2A] px-4 py-2.5 text-xs text-[#F87171]"
        >
          <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>You appear to be offline. Playback will re-sync automatically once reconnected.</span>
        </div>
      )}

      {!isHost && !hostPresent && isOnline && (
        <div
          role="status"
          className="flex items-center gap-2.5 rounded-[2px] bg-[#101216] border border-[#343C47] px-4 py-2.5 text-xs text-[#FBBF24]"
        >
          <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{room.hostName} left the room. Shared playback updates pause until the host rejoins.</span>
        </div>
      )}

      {/* Clear browser-suspension / blocked-resume notice with native YouTube fallback */}
      {isOnline &&
        !playerError &&
        localStatus !== 'playing' &&
        (suspendedWhileHidden || autoplayBlocked || needsPlayerReload) &&
        (isHost || hostIsPlaying) && (
          <div
            role="status"
            className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 rounded-[2px] bg-[#17130D] border border-[#554220] px-4 py-3 text-xs text-[#FBBF24]"
          >
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span className="leading-relaxed">
                {autoplayBlocked
                  ? 'Your browser blocked resume from this button. Tap the play button inside the YouTube video above to continue.'
                  : needsPlayerReload
                    ? 'The browser reset the YouTube player while in the background. Tap Reload player to reconnect at the current position.'
                    : isHost
                      ? 'Playback was paused by your browser while Jamify was in the background. Tap Play below, or use the YouTube play button above, to resume.'
                      : 'Playback was paused by your browser while Jamify was in the background. Tap Resume & Sync below, or use the YouTube play button above, to continue.'}
              </span>
            </div>
            {needsPlayerReload && (
              <button
                type="button"
                onClick={handleManualReload}
                className="jamify-press min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-[2px] bg-[#FBBF24] hover:bg-[#FCD34D] text-[#060708] text-xs font-semibold whitespace-nowrap shrink-0 self-start sm:self-center"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Reload player
              </button>
            )}
          </div>
        )}

      {/* Track metadata ledger (shown in Video Mode; Audio Mode displays this beside the vinyl) */}
      {presentationMode === 'video' && (
        <div className="min-w-0 pt-2 border-t border-[#232830] space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-[#A1A9B3]">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className={`inline-flex items-center gap-2 font-medium ${statusTextColor}`}>
                {isBusyUI && isOnline ? (
                  <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                ) : (
                  <PlaybackEqualizer playing={isPlayingUI && isOnline} tone="accent" size="sm" />
                )}
                {statusLabel}
              </span>
              <span className="text-[#343C47]" aria-hidden="true">·</span>
              <span>YouTube</span>
              {approachingEnd && nextReadyTrack && (
                <>
                  <span className="text-[#343C47]" aria-hidden="true">·</span>
                  <span className="text-[#A1A9B3] truncate max-w-[260px]">
                    Next <span className="text-[#F5F6F3]">{nextReadyTrack.title}</span>
                  </span>
                </>
              )}
            </div>
            {activeTrack.durationText && (
              <span className="font-mono tabular-nums text-[#A1A9B3]">
                {activeTrack.durationText}
              </span>
            )}
          </div>
          <div key={activeTrack.id} className="jamify-track-change space-y-1">
            <h2 className="font-display text-2xl sm:text-[26px] font-bold text-[#F5F6F3] leading-[1.12] tracking-[-0.03em] break-words">
              {activeTrack.title}
            </h2>
            <p className="text-sm text-[#A1A9B3] truncate">
              {activeTrack.artist || 'YouTube'}
              <span className="text-[#707884]">
                {' · '}Queued by {activeTrack.addedByName}
              </span>
            </p>
          </div>
        </div>
      )}

      {/* Inline error notice for participants */}
      {playerError && !isHost && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-[2px] bg-[#1A1111] border border-[#5A2A2A] px-4 py-2.5 text-xs text-[#F87171]"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{playerError.message}</span>
        </div>
      )}

      {/* Recessed Hi-Fi Transport Console Bar */}
      <div className="bg-[#060708] border border-[#232830] rounded-[2px] px-4 sm:px-5 py-4 space-y-4">
        <div className="flex items-center gap-3.5">
          <span className="font-mono text-xs text-[#F5F6F3] tabular-nums w-11 text-right shrink-0">
            {formatDurationSeconds(displayTime)}
          </span>

          {isHost ? (
            <div className="relative flex-1 flex items-center h-5">
              <div className="pointer-events-none absolute inset-x-0 h-1 bg-[#232830] rounded-[1px] overflow-hidden">
                <div
                  className="h-full bg-[#C9F23D]"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={totalDuration > 0 ? Math.floor(totalDuration) : 100}
                step={1}
                value={totalDuration > 0 ? Math.min(Math.floor(displayTime), Math.floor(totalDuration)) : 0}
                disabled={totalDuration <= 0 || localStatus === 'error'}
                aria-label="Seek playback position"
                onChange={(e) => setScrubValue(Number(e.target.value))}
                onPointerUp={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
                onKeyUp={(e) => {
                  if (
                    e.key === 'ArrowLeft' ||
                    e.key === 'ArrowRight' ||
                    e.key === 'Home' ||
                    e.key === 'End'
                  ) {
                    commitSeek(Number((e.target as HTMLInputElement).value));
                  }
                }}
                onBlur={() => {
                  if (scrubValue !== null) {
                    commitSeek(scrubValue);
                  }
                }}
                className="jamify-scrubber relative z-10 w-full bg-transparent disabled:opacity-40 disabled:cursor-not-allowed"
              />
            </div>
          ) : (
            <div
              role="progressbar"
              aria-label="Playback progress"
              aria-valuemin={0}
              aria-valuemax={totalDuration > 0 ? Math.floor(totalDuration) : 100}
              aria-valuenow={Math.floor(displayTime)}
              className="flex-1 h-1 rounded-[1px] bg-[#232830] overflow-hidden"
            >
              <div
                className="h-full bg-[#C9F23D] transition-all duration-300"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          )}

          <span className="font-mono text-xs text-[#707884] tabular-nums w-11 shrink-0">
            {totalDuration > 0
              ? formatDurationSeconds(totalDuration)
              : activeTrack.durationText ?? '--:--'}
          </span>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-2 border-t border-[#232830]/80">
          {isHost ? (
            <div className="flex items-center justify-center sm:justify-start gap-2">
              <button
                type="button"
                onClick={onPrevious}
                disabled={!canPrevious}
                title="Previous track"
                aria-label="Previous track"
                className={`jamify-press w-11 h-11 sm:w-10 sm:h-10 rounded-[2px] flex items-center justify-center border ${
                  canPrevious
                    ? 'bg-[#101216] hover:bg-[#1D2129] border-[#343C47] text-[#F5F6F3]'
                    : 'bg-[#0A0B0D] border-[#232830] text-[#707884] cursor-not-allowed'
                }`}
              >
                <SkipBack className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={handlePlayPauseClick}
                disabled={localStatus === 'error'}
                title={isPlayingUI ? 'Pause' : localStatus === 'ended' ? 'Replay' : 'Play'}
                aria-label={isPlayingUI ? 'Pause playback' : localStatus === 'ended' ? 'Replay track' : 'Play track'}
                className={`jamify-press w-12 h-12 rounded-full flex items-center justify-center ${
                  localStatus === 'error'
                    ? 'bg-[#15181E] border border-[#343C47] text-[#707884] cursor-not-allowed'
                    : isPlayingUI
                      ? 'bg-[#C9F23D] hover:bg-[#D7F766] text-[#060708] shadow-[0_0_32px_-4px_rgba(201,242,61,0.68)]'
                      : 'bg-[#C9F23D] hover:bg-[#D7F766] text-[#060708] shadow-[0_0_22px_-8px_rgba(201,242,61,0.45)]'
                }`}
              >
                {isPlayingUI ? (
                  <Pause className="w-5 h-5 fill-current" />
                ) : (
                  <Play className="w-5 h-5 ml-0.5 fill-current" />
                )}
              </button>

              <button
                type="button"
                onClick={onNext}
                disabled={!canNext}
                title="Next track"
                aria-label="Next track"
                className={`jamify-press w-11 h-11 sm:w-10 sm:h-10 rounded-[2px] flex items-center justify-center border ${
                  canNext
                    ? 'bg-[#101216] hover:bg-[#1D2129] border-[#343C47] text-[#F5F6F3]'
                    : 'bg-[#0A0B0D] border-[#232830] text-[#707884] cursor-not-allowed'
                }`}
              >
                <SkipForward className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
              {needsParticipantTap && (
                <button
                  type="button"
                  onClick={handleTapToSync}
                  className="jamify-press min-h-[44px] sm:min-h-[38px] inline-flex items-center gap-2 px-4 py-2 rounded-[2px] bg-[#C9F23D] hover:bg-[#D7F766] text-[#060708] text-xs font-semibold whitespace-nowrap"
                >
                  <Volume2 className="w-4 h-4" />
                  {suspendedWhileHidden || autoplayBlocked ? 'Resume & Sync' : 'Tap to Sync & Listen'}
                </button>
              )}

              {!needsParticipantTap && isMuted && localStatus === 'playing' && (
                <button
                  type="button"
                  onClick={handleUnmuteClick}
                  className="jamify-press min-h-[44px] sm:min-h-[38px] inline-flex items-center gap-2 px-3.5 py-2 rounded-[2px] bg-[#FBBF24] hover:bg-[#FCD34D] text-[#060708] text-xs font-semibold whitespace-nowrap"
                >
                  <VolumeX className="w-4 h-4" />
                  Unmute audio
                </button>
              )}

              {!needsParticipantTap && hostIsPlaying && (
                <button
                  type="button"
                  onClick={() => applyParticipantSync(true, { allowAutoPlay: true, source: 'gesture' })}
                  className="jamify-press min-h-[40px] sm:min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[2px] bg-[#15181E] hover:bg-[#1D2129] border border-[#343C47] text-xs font-medium text-[#A1A9B3] hover:text-[#F5F6F3] whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Re-sync
                </button>
              )}

              {!hostIsPlaying && (
                <span className="inline-flex items-center gap-1.5 text-xs text-[#F5F6F3]">
                  <Lock className="w-3.5 h-3.5 text-[#A1A9B3]" aria-hidden="true" />
                  {room.hostName} controls playback
                </span>
              )}
            </div>
          )}

          <p className="text-xs text-[#707884] text-center sm:text-right">
            {isHost ? (
              <span className="inline-flex items-center gap-1.5">
                <Crown className="w-3.5 h-3.5 text-[#C9F23D]" aria-hidden="true" />
                Host controls · Sync checkpoints every 8s
              </span>
            ) : (
              `Synced to ${room.hostName} · Ads & buffering may affect timing`
            )}
          </p>
        </div>
      </div>
    </section>
  );
}
