import type { PlaybackState, QueueItem } from '../types/jamroom';
import { isReadyYouTubeItem } from './validation';

/**
 * Shared timing constants for Phase 2C host checkpoints, participant drift
 * correction, and best-effort near-gapless track lookahead.
 */
export const SYNC_CONSTANTS = {
  /** Host publishes a Firestore position checkpoint every 8s while actively playing. */
  HOST_CHECKPOINT_INTERVAL_MS: 8000,
  /** Only seek a participant when drift exceeds 2.5 seconds to avoid jitter. */
  DRIFT_THRESHOLD_SECONDS: 2.5,
  /** On initial join or manual "Tap to Sync", seek when off by at least 1.5 seconds. */
  JOIN_CATCHUP_THRESHOLD_SECONDS: 1.5,
  /** Minimum delay between automatic drift-correction seeks on a participant. */
  SEEK_COOLDOWN_MS: 2000,
  /** Window to ignore delayed YouTube PAUSED echoes from Jamify's own pause() call. */
  PROGRAMMATIC_PAUSE_ECHO_MS: 1200,
  /** Delay after an automatic seek before checking whether a follow-up play() is needed. */
  SEEK_SETTLE_TIMEOUT_MS: 1500,
  /** Grace window after returning to foreground for delayed OS suspension events. */
  BACKGROUND_WAKE_GRACE_MS: 1500,
  /** Start preparing the next queued track's metadata/thumbnail 15s before the end. */
  PRELOAD_LEAD_SECONDS: 15,
  /** Cap client-side extrapolation if a host stops publishing updates mid-song. */
  MAX_EXTRAPOLATION_SECONDS: 300,
  /** Delay before treating an unstarted auto-play attempt as browser-blocked. */
  AUTOPLAY_DETECT_MS: 2200,
} as const;

export type AutoplayFailureKind = 'background_suspended' | 'autoplay_blocked';

/**
 * Resolves the host's intended `isPlaying` value when the host iframe changes
 * state. Transient buffering and loading preserve the prior playing intent so
 * participants are not paused by temporary host buffering.
 */
export function resolveHostPlaybackIntent(
  status: PlaybackState['status'],
  previousIsPlaying: boolean,
): boolean {
  switch (status) {
    case 'playing':
      return true;
    case 'buffering':
    case 'loading':
      return Boolean(previousIsPlaying);
    case 'paused':
    case 'ended':
    case 'error':
    case 'idle':
      return false;
    default:
      return Boolean(previousIsPlaying);
  }
}

/**
 * Returns true when the shared host playback state intends audio to be playing.
 * Transient host buffering preserves `playback.isPlaying` intent.
 */
export function isPlaybackActivelyPlaying(playback: PlaybackState | null | undefined): boolean {
  if (!playback) return false;
  if (playback.status === 'playing') return true;
  if (playback.status === 'buffering') return Boolean(playback.isPlaying);
  if (!playback.status) return Boolean(playback.isPlaying);
  return false;
}

/**
 * Returns true when a delayed YouTube PAUSED event falls inside the short
 * window right after Jamify called player.pause() programmatically.
 */
export function shouldIgnorePauseEcho(input: {
  nowMs: number;
  lastProgrammaticPauseAtMs: number;
  windowMs?: number;
}): boolean {
  const {
    nowMs,
    lastProgrammaticPauseAtMs,
    windowMs = SYNC_CONSTANTS.PROGRAMMATIC_PAUSE_ECHO_MS,
  } = input;
  if (lastProgrammaticPauseAtMs <= 0) return false;
  const elapsed = nowMs - lastProgrammaticPauseAtMs;
  return elapsed >= 0 && elapsed <= windowMs;
}

/**
 * Separates genuine background suspension from foreground autoplay blocking.
 */
export function classifyAutoplayFailure(input: {
  documentHidden: boolean;
  lastForegroundAtMs: number;
  nowMs: number;
  graceMs?: number;
}): AutoplayFailureKind {
  const {
    documentHidden,
    lastForegroundAtMs,
    nowMs,
    graceMs = SYNC_CONSTANTS.BACKGROUND_WAKE_GRACE_MS,
  } = input;
  if (documentHidden) return 'background_suspended';
  if (lastForegroundAtMs > 0) {
    const elapsedSinceForeground = nowMs - lastForegroundAtMs;
    if (elapsedSinceForeground >= 0 && elapsedSinceForeground < graceMs) {
      return 'background_suspended';
    }
  }
  return 'autoplay_blocked';
}

export interface ParticipantSyncPlanInput {
  playback: PlaybackState | null | undefined;
  documentHidden: boolean;
  hasUnlockedAudio: boolean;
  participantPausedLocally: boolean;
  suspendedWhileHidden: boolean;
  hostJustStartedPlaying: boolean;
  forceCatchup: boolean;
  allowAutoPlay: boolean;
  needsResync: boolean;
  actualSeconds: number;
  expectedSeconds: number;
  playerState: number | null;
  nowMs: number;
  lastSeekAtMs: number;
  pendingSeekPlay: boolean;
}

export interface ParticipantSyncPlan {
  shouldPause: boolean;
  shouldSeek: boolean;
  shouldPlay: boolean;
  deferSeek: boolean;
  waitForSeekSettle: boolean;
  preserveNeedsResync: boolean;
  clearNeedsResync: boolean;
}

const NOOP_PLAN: ParticipantSyncPlan = {
  shouldPause: false,
  shouldSeek: false,
  shouldPlay: false,
  deferSeek: false,
  waitForSeekSettle: false,
  preserveNeedsResync: false,
  clearNeedsResync: false,
};

/**
 * Pure planner for participant synchronization commands so seek/play/pause
 * sequencing stays deterministic, avoids hidden-tab seeks, ignores transient
 * host buffering, and avoids synchronous play() on stale pre-seek state.
 */
export function computeParticipantSyncPlan(
  input: ParticipantSyncPlanInput,
): ParticipantSyncPlan {
  const {
    playback,
    documentHidden,
    hasUnlockedAudio,
    participantPausedLocally,
    suspendedWhileHidden,
    hostJustStartedPlaying,
    forceCatchup,
    allowAutoPlay,
    needsResync,
    actualSeconds,
    expectedSeconds,
    playerState,
    nowMs,
    lastSeekAtMs,
    pendingSeekPlay,
  } = input;

  // Never issue competing pause/seek/play calls while host is loading a track
  // or experiencing temporary buffering.
  if (!playback || playback.status === 'loading' || playback.status === 'buffering') {
    return {
      ...NOOP_PLAN,
      preserveNeedsResync: needsResync,
    };
  }

  const targetPlaying = isPlaybackActivelyPlaying(playback);
  const canSeek = forceCatchup || nowMs - lastSeekAtMs >= SYNC_CONSTANTS.SEEK_COOLDOWN_MS;

  if (!targetPlaying) {
    const shouldPause = playerState === 1 || playerState === 3;
    const needsPausedSeek = shouldCorrectDrift(
      actualSeconds,
      expectedSeconds,
      SYNC_CONSTANTS.DRIFT_THRESHOLD_SECONDS,
    );
    if (documentHidden && needsPausedSeek) {
      return {
        ...NOOP_PLAN,
        shouldPause,
        deferSeek: true,
        preserveNeedsResync: true,
      };
    }
    const shouldSeek = !documentHidden && canSeek && needsPausedSeek;
    return {
      ...NOOP_PLAN,
      shouldPause,
      shouldSeek,
      preserveNeedsResync: needsPausedSeek && !shouldSeek,
      clearNeedsResync: !needsPausedSeek || shouldSeek,
    };
  }

  // Host intends playback to be active: wait for user gesture before unmuted autoplay
  if (!hasUnlockedAudio) {
    const needsJoinSeek =
      (forceCatchup || needsResync) &&
      shouldCorrectDrift(
        actualSeconds,
        expectedSeconds,
        SYNC_CONSTANTS.JOIN_CATCHUP_THRESHOLD_SECONDS,
      );
    if (documentHidden && needsJoinSeek) {
      return {
        ...NOOP_PLAN,
        deferSeek: true,
        preserveNeedsResync: true,
      };
    }
    return {
      ...NOOP_PLAN,
      shouldSeek: needsJoinSeek,
      preserveNeedsResync: needsResync && !needsJoinSeek,
      clearNeedsResync: needsJoinSeek,
    };
  }

  // Respect deliberate local pause or genuine background suspension until resumed
  if (
    (participantPausedLocally || suspendedWhileHidden) &&
    !forceCatchup &&
    !hostJustStartedPlaying
  ) {
    return {
      ...NOOP_PLAN,
      preserveNeedsResync: needsResync,
    };
  }

  const threshold =
    forceCatchup || needsResync
      ? SYNC_CONSTANTS.JOIN_CATCHUP_THRESHOLD_SECONDS
      : SYNC_CONSTANTS.DRIFT_THRESHOLD_SECONDS;
  const needsSeek = shouldCorrectDrift(actualSeconds, expectedSeconds, threshold);

  // Preserve background audio continuity: defer automatic seeks while hidden
  if (documentHidden) {
    const shouldPlayOnResumeTransition =
      allowAutoPlay && hostJustStartedPlaying && playerState !== 1 && playerState !== 3;
    return {
      ...NOOP_PLAN,
      shouldPlay: shouldPlayOnResumeTransition,
      deferSeek: needsSeek,
      preserveNeedsResync: needsSeek || needsResync || shouldPlayOnResumeTransition,
      clearNeedsResync: !needsSeek && !needsResync && playerState === 1,
    };
  }

  // Visible seek path: issue seek once and wait for iframe transition instead of
  // firing playVideo() synchronously on potentially stale pre-seek player state.
  if (needsSeek && canSeek) {
    return {
      ...NOOP_PLAN,
      shouldSeek: true,
      waitForSeekSettle: allowAutoPlay && playerState !== 1,
      preserveNeedsResync: true,
    };
  }

  // Drift still exceeds threshold but we are inside seek cooldown
  if (needsSeek) {
    return {
      ...NOOP_PLAN,
      preserveNeedsResync: true,
    };
  }

  // No seek needed: verify actual player state before deciding to play or clear resync
  if (playerState === 1) {
    return {
      ...NOOP_PLAN,
      clearNeedsResync: true,
    };
  }

  if (allowAutoPlay && !pendingSeekPlay && playerState !== 3) {
    return {
      ...NOOP_PLAN,
      shouldPlay: true,
      preserveNeedsResync: true,
    };
  }

  return {
    ...NOOP_PLAN,
    preserveNeedsResync: needsResync || pendingSeekPlay,
  };
}

/**
 * Returns true when an unlocked participant should load/play right away
 * (including host-initiated 'loading' transitions where isPlaying is true).
 * Unlike isPlaybackActivelyPlaying, this must NOT be used to extrapolate time.
 */
export function shouldParticipantAutoPlay(playback: PlaybackState | null | undefined): boolean {
  if (!playback) return false;
  if (playback.status === 'playing') return true;
  if (playback.status === 'loading') return Boolean(playback.isPlaying);
  if (playback.status === 'buffering') return Boolean(playback.isPlaying);
  if (!playback.status) return Boolean(playback.isPlaying);
  return false;
}

/**
 * Estimates the host's current playback position from the latest Firestore
 * checkpoint plus elapsed wall time while actively playing.
 * Only extrapolates elapsed wall time when host status is 'playing' (or legacy
 * unset status with isPlaying=true), not while host is buffering.
 */
export function computeExpectedPosition(
  playback: PlaybackState | null | undefined,
  durationSeconds = 0,
  nowMs: number = Date.now(),
): number {
  if (!playback) return 0;
  const basePosition = Number.isFinite(playback.positionSeconds)
    ? Math.max(0, playback.positionSeconds)
    : 0;

  let expected = basePosition;
  const shouldExtrapolate =
    playback.status === 'playing' || (!playback.status && Boolean(playback.isPlaying));
  if (shouldExtrapolate) {
    const updatedAtMs = playback.updatedAt?.toMillis?.() ?? 0;
    if (updatedAtMs > 0 && nowMs > updatedAtMs) {
      const elapsedSeconds = Math.min(
        SYNC_CONSTANTS.MAX_EXTRAPOLATION_SECONDS,
        Math.max(0, (nowMs - updatedAtMs) / 1000),
      );
      expected = basePosition + elapsedSeconds;
    }
  }

  if (Number.isFinite(durationSeconds) && durationSeconds > 0) {
    return Math.max(0, Math.min(durationSeconds, expected));
  }
  return Math.max(0, expected);
}

/**
 * Determines whether a participant's current playback time has drifted far
 * enough from the host's expected position to justify issuing a seek.
 */
export function shouldCorrectDrift(
  actualSeconds: number,
  expectedSeconds: number,
  thresholdSeconds: number = SYNC_CONSTANTS.DRIFT_THRESHOLD_SECONDS,
): boolean {
  if (!Number.isFinite(actualSeconds) || !Number.isFinite(expectedSeconds)) {
    return false;
  }
  return Math.abs(actualSeconds - expectedSeconds) > thresholdSeconds;
}

/**
 * Finds the next ready YouTube track after `currentTrackId`, preserving queue
 * order and skipping legacy manual text requests that have no playable video.
 */
export function getNextReadyYouTubeTrack(
  queue: QueueItem[],
  currentTrackId: string,
): QueueItem | null {
  if (queue.length === 0) return null;
  const currentIndex = queue.findIndex((item) => item.id === currentTrackId);
  if (currentIndex >= 0) {
    return queue.slice(currentIndex + 1).find((item) => isReadyYouTubeItem(item)) ?? null;
  }
  return queue.find((item) => item.id !== currentTrackId && isReadyYouTubeItem(item)) ?? null;
}

/**
 * Returns true when the current track is close enough to its end to prepare
 * the next queued YouTube track ahead of time.
 */
export function isApproachingTrackEnd(
  currentTimeSeconds: number,
  durationSeconds: number,
  leadSeconds: number = SYNC_CONSTANTS.PRELOAD_LEAD_SECONDS,
): boolean {
  if (
    !Number.isFinite(currentTimeSeconds) ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0
  ) {
    return false;
  }
  const remaining = durationSeconds - currentTimeSeconds;
  return remaining > 0 && remaining <= leadSeconds;
}
