import { VALIDATION_LIMITS } from '../types/jamroom';
import { normalizeRoomCode } from './roomCode';

export function validateUsername(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length < VALIDATION_LIMITS.USERNAME_MIN) {
    return `Username must be at least ${VALIDATION_LIMITS.USERNAME_MIN} characters.`;
  }
  if (trimmed.length > VALIDATION_LIMITS.USERNAME_MAX) {
    return `Username must be ${VALIDATION_LIMITS.USERNAME_MAX} characters or fewer.`;
  }
  return null;
}

export function validateRoomName(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null; // Optional — service will supply a sensible default like "Alex's Room"
  }
  if (trimmed.length > VALIDATION_LIMITS.ROOM_NAME_MAX) {
    return `Room name must be ${VALIDATION_LIMITS.ROOM_NAME_MAX} characters or fewer.`;
  }
  return null;
}

export function validateRoomCode(raw: string): string | null {
  const code = normalizeRoomCode(raw);
  if (code.length !== VALIDATION_LIMITS.ROOM_CODE_LENGTH) {
    return `Enter a ${VALIDATION_LIMITS.ROOM_CODE_LENGTH}-character room code.`;
  }
  if (!VALIDATION_LIMITS.ROOM_CODE_PATTERN.test(code)) {
    return 'Room codes only use letters A-Z (no I, L, O) and digits 2-9.';
  }
  return null;
}

export function isSafeExternalUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (trimmed.length > VALIDATION_LIMITS.QUEUE_URL_MAX) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && !/\s/.test(trimmed);
  } catch {
    return false;
  }
}

export function validateQueueRequest(
  titleRaw: string,
  artistRaw: string,
  externalUrlRaw = '',
): string | null {
  const title = titleRaw.trim();
  const artist = artistRaw.trim();
  const externalUrl = externalUrlRaw.trim();
  if (title.length < VALIDATION_LIMITS.QUEUE_TITLE_MIN) {
    return 'Enter a song title before adding it to the queue.';
  }
  if (title.length > VALIDATION_LIMITS.QUEUE_TITLE_MAX) {
    return `Song title must be ${VALIDATION_LIMITS.QUEUE_TITLE_MAX} characters or fewer.`;
  }
  if (artist.length > VALIDATION_LIMITS.QUEUE_ARTIST_MAX) {
    return `Artist name must be ${VALIDATION_LIMITS.QUEUE_ARTIST_MAX} characters or fewer.`;
  }
  if (externalUrl && !isSafeExternalUrl(externalUrl)) {
    return 'Only valid HTTPS links up to 300 characters are supported.';
  }
  return null;
}

export function detectMusicUrlType(raw: string): 'spotify' | 'youtube' | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    if (
      host === 'open.spotify.com' &&
      (path.startsWith('/track/') || path.startsWith('/album/') || path.startsWith('/playlist/'))
    ) {
      return 'spotify';
    }
    if (
      (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') &&
      path.startsWith('/watch')
    ) {
      return 'youtube';
    }
    if (host === 'youtu.be' && path.length > 1) {
      return 'youtube';
    }
    return null;
  } catch {
    return null;
  }
}

export function formatRelativeTime(dateMs: number): string {
  const diffSeconds = Math.max(0, Math.floor((Date.now() - dateMs) / 1000));
  if (diffSeconds < 45) return 'just now';
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

export function formatExpiryRemaining(expiresAtMs: number): string {
  const remainingMs = expiresAtMs - Date.now();
  if (remainingMs <= 0) return 'Expired';
  const hours = Math.floor(remainingMs / (1000 * 60 * 60));
  const minutes = Math.floor((remainingMs % (1000 * 60 * 60)) / (1000 * 60));
  if (hours > 0) return `${hours}h ${minutes}m left`;
  return `${Math.max(1, minutes)}m left`;
}

export function formatDurationSeconds(rawSeconds: number): string {
  if (!Number.isFinite(rawSeconds) || rawSeconds < 0) return '0:00';
  const total = Math.floor(rawSeconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function isPlayableYouTubeItem(
  item: { source?: string; status?: string; youtubeVideoId?: string } | null | undefined,
): boolean {
  return Boolean(
    item &&
      item.source === 'youtube' &&
      (item.status === 'ready' || item.status === 'played') &&
      typeof item.youtubeVideoId === 'string' &&
      VALIDATION_LIMITS.YOUTUBE_VIDEO_ID_PATTERN.test(item.youtubeVideoId),
  );
}

export function isReadyYouTubeItem(
  item: { source?: string; status?: string; youtubeVideoId?: string } | null | undefined,
): boolean {
  return Boolean(
    item &&
      item.source === 'youtube' &&
      item.status === 'ready' &&
      typeof item.youtubeVideoId === 'string' &&
      VALIDATION_LIMITS.YOUTUBE_VIDEO_ID_PATTERN.test(item.youtubeVideoId),
  );
}
