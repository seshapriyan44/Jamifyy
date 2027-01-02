import {
  VALIDATION_LIMITS,
  type YouTubePlaylistMetadata,
  type YouTubePlaylistResponse,
  type YouTubePlaylistTrack,
  type YouTubePlaylistTrackStatus,
  type YouTubeSearchResult,
} from '../types/jamroom';
import { isSafeExternalUrl } from '../utils/validation';

export type YouTubePlaylistErrorCode =
  | 'INVALID_PLAYLIST_URL'
  | 'PLAYLIST_NOT_FOUND'
  | 'API_KEY_MISSING'
  | 'API_KEY_INVALID'
  | 'QUOTA_EXCEEDED'
  | 'RATE_LIMITED'
  | 'UPSTREAM_ERROR'
  | 'NETWORK_ERROR';

export class YouTubePlaylistError extends Error {
  public readonly code: YouTubePlaylistErrorCode;

  constructor(message: string, code: YouTubePlaylistErrorCode) {
    super(message);
    this.name = 'YouTubePlaylistError';
    this.code = code;
  }
}

interface CacheEntry {
  expiresAt: number;
  data: YouTubePlaylistResponse;
}

const PLAYLIST_ID_PATTERN = /^[a-zA-Z0-9_-]{10,128}$/;
const ALLOWED_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
]);
const UNSUPPORTED_SYSTEM_PLAYLISTS = new Set(['WL', 'LL', 'LM', 'SE']);
const VALID_AVAILABILITY_STATUSES = new Set<YouTubePlaylistTrackStatus>([
  'playable',
  'non_embeddable',
  'private',
  'deleted',
  'unavailable',
]);

const CLIENT_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const CLIENT_MAX_CACHE_ENTRIES = 20;

const clientCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<YouTubePlaylistResponse>>();

/**
 * Validates and extracts a YouTube playlist ID from a URL or bare playlist ID
 * before making an API request, giving instant inline feedback.
 */
export function extractYouTubePlaylistId(raw: string): {
  playlistId: string | null;
  error: string | null;
} {
  const trimmed = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!trimmed) {
    return {
      playlistId: null,
      error: 'Paste a YouTube playlist URL or playlist ID to continue.',
    };
  }
  if (trimmed.length > VALIDATION_LIMITS.PLAYLIST_URL_MAX) {
    return {
      playlistId: null,
      error: 'Playlist URL is too long.',
    };
  }

  if (
    /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ||
    trimmed.includes('/') ||
    trimmed.includes('?')
  ) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return {
        playlistId: null,
        error: 'Enter a valid YouTube playlist URL starting with https://.',
      };
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return {
        playlistId: null,
        error: 'Only https:// YouTube playlist links are supported.',
      };
    }

    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_YOUTUBE_HOSTS.has(host)) {
      return {
        playlistId: null,
        error: 'Only YouTube and YouTube Music playlist links are supported.',
      };
    }

    const listParam = parsed.searchParams.get('list')?.trim() ?? '';
    if (!listParam) {
      return {
        playlistId: null,
        error: 'That YouTube link does not include a playlist ID (?list=...).',
      };
    }

    if (UNSUPPORTED_SYSTEM_PLAYLISTS.has(listParam.toUpperCase())) {
      return {
        playlistId: null,
        error: 'Personal playlists like Watch Later or Liked Videos cannot be imported.',
      };
    }

    if (!PLAYLIST_ID_PATTERN.test(listParam)) {
      return {
        playlistId: null,
        error: 'The playlist ID in that URL is invalid.',
      };
    }

    return { playlistId: listParam, error: null };
  }

  if (UNSUPPORTED_SYSTEM_PLAYLISTS.has(trimmed.toUpperCase())) {
    return {
      playlistId: null,
      error: 'Personal playlists like Watch Later or Liked Videos cannot be imported.',
    };
  }

  if (VALIDATION_LIMITS.YOUTUBE_VIDEO_ID_PATTERN.test(trimmed)) {
    return {
      playlistId: null,
      error: 'That looks like a single video ID. Paste a YouTube playlist URL or playlist ID.',
    };
  }

  if (!PLAYLIST_ID_PATTERN.test(trimmed)) {
    return {
      playlistId: null,
      error: 'Enter a valid YouTube playlist URL or playlist ID.',
    };
  }

  return { playlistId: trimmed, error: null };
}

function readClientCache(key: string): YouTubePlaylistResponse | null {
  const entry = clientCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    clientCache.delete(key);
    return null;
  }
  clientCache.delete(key);
  clientCache.set(key, entry);
  return { ...entry.data, cached: true };
}

function writeClientCache(key: string, data: YouTubePlaylistResponse): void {
  if (clientCache.size >= CLIENT_MAX_CACHE_ENTRIES) {
    const oldestKey = clientCache.keys().next().value;
    if (oldestKey !== undefined) {
      clientCache.delete(oldestKey);
    }
  }
  clientCache.set(key, {
    expiresAt: Date.now() + CLIENT_CACHE_TTL_MS,
    data,
  });
}

function safeHttpsThumbnail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, VALIDATION_LIMITS.QUEUE_URL_MAX);
  return trimmed && isSafeExternalUrl(trimmed) ? trimmed : '';
}

function normalizeTrack(raw: unknown, fallbackIndex: number): YouTubePlaylistTrack {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawVideoId = typeof record.videoId === 'string' ? record.videoId.trim() : '';
  const hasValidVideoId = VALIDATION_LIMITS.YOUTUBE_VIDEO_ID_PATTERN.test(rawVideoId);
  const rawAvailability = record.availability as YouTubePlaylistTrackStatus;
  const availability: YouTubePlaylistTrackStatus =
    VALID_AVAILABILITY_STATUSES.has(rawAvailability) ? rawAvailability : 'unavailable';
  const embeddable = availability === 'playable' && Boolean(record.embeddable) && hasValidVideoId;
  const normalizedAvailability: YouTubePlaylistTrackStatus =
    availability === 'playable' && !embeddable ? 'unavailable' : availability;

  const durationSeconds =
    typeof record.durationSeconds === 'number' &&
    Number.isFinite(record.durationSeconds) &&
    record.durationSeconds >= 0 &&
    record.durationSeconds <= 86400
      ? record.durationSeconds
      : null;

  const durationText =
    typeof record.durationText === 'string' && record.durationText.trim()
      ? record.durationText.trim().slice(0, VALIDATION_LIMITS.YOUTUBE_DURATION_TEXT_MAX)
      : null;

  const title =
    (typeof record.title === 'string' ? record.title.trim() : '').slice(
      0,
      VALIDATION_LIMITS.QUEUE_TITLE_MAX,
    ) || 'Untitled video';

  const channelTitle = (
    typeof record.channelTitle === 'string' ? record.channelTitle.trim() : ''
  ).slice(0, VALIDATION_LIMITS.QUEUE_ARTIST_MAX);

  const position =
    typeof record.position === 'number' && Number.isFinite(record.position) && record.position >= 0
      ? record.position
      : fallbackIndex;

  return {
    position,
    videoId: hasValidVideoId ? rawVideoId : '',
    title,
    channelTitle,
    thumbnailUrl: safeHttpsThumbnail(record.thumbnailUrl),
    durationSeconds,
    durationText,
    url: hasValidVideoId ? `https://www.youtube.com/watch?v=${rawVideoId}` : '',
    availability: normalizedAvailability,
    embeddable,
    reason:
      normalizedAvailability === 'playable'
        ? null
        : typeof record.reason === 'string' && record.reason.trim()
          ? record.reason.trim()
          : 'Unavailable on YouTube',
  };
}

function normalizePlaylistResponse(
  payload: Record<string, unknown>,
  fallbackPlaylistId: string,
): YouTubePlaylistResponse {
  const rawMeta = (payload.playlist && typeof payload.playlist === 'object'
    ? payload.playlist
    : {}) as Record<string, unknown>;
  const rawTracks = Array.isArray(payload.tracks) ? payload.tracks : [];

  const tracks = rawTracks
    .slice(0, VALIDATION_LIMITS.PLAYLIST_IMPORT_MAX)
    .map((track, idx) => normalizeTrack(track, idx))
    .sort((a, b) => a.position - b.position);

  const playableCount = tracks.filter((t) => t.availability === 'playable').length;
  const unavailableCount = tracks.length - playableCount;
  const totalItemCount =
    typeof rawMeta.totalItemCount === 'number' && Number.isFinite(rawMeta.totalItemCount)
      ? Math.max(tracks.length, Math.floor(rawMeta.totalItemCount))
      : tracks.length;
  const maxItems =
    typeof rawMeta.maxItems === 'number' && Number.isFinite(rawMeta.maxItems)
      ? rawMeta.maxItems
      : VALIDATION_LIMITS.PLAYLIST_IMPORT_MAX;

  const playlist: YouTubePlaylistMetadata = {
    playlistId:
      typeof rawMeta.playlistId === 'string' && rawMeta.playlistId.trim()
        ? rawMeta.playlistId.trim()
        : fallbackPlaylistId,
    title:
      (typeof rawMeta.title === 'string' ? rawMeta.title.trim() : '').slice(0, 140) ||
      'YouTube Playlist',
    channelTitle: (typeof rawMeta.channelTitle === 'string' ? rawMeta.channelTitle.trim() : '').slice(
      0,
      VALIDATION_LIMITS.QUEUE_ARTIST_MAX,
    ),
    thumbnailUrl: safeHttpsThumbnail(rawMeta.thumbnailUrl),
    totalItemCount,
    fetchedItemCount: tracks.length,
    playableCount,
    unavailableCount,
    truncated: Boolean(rawMeta.truncated) || totalItemCount > maxItems,
    maxItems,
  };

  return {
    playlist,
    tracks,
    cached: Boolean(payload.cached),
  };
}

/**
 * Converts a playable playlist track into the shared YouTubeSearchResult shape
 * consumed by the queue insertion service.
 */
export function toYouTubeSearchResult(track: YouTubePlaylistTrack): YouTubeSearchResult {
  return {
    videoId: track.videoId,
    title: track.title,
    channelTitle: track.channelTitle,
    thumbnailUrl: track.thumbnailUrl,
    durationSeconds: track.durationSeconds,
    durationText: track.durationText,
    url: `https://www.youtube.com/watch?v=${track.videoId}`,
  };
}

/**
 * Fetches YouTube playlist metadata and ordered tracks from Jamify's server-side API.
 */
export async function fetchYouTubePlaylist(
  rawInput: string,
  signal?: AbortSignal,
): Promise<YouTubePlaylistResponse> {
  const parsed = extractYouTubePlaylistId(rawInput);
  if (!parsed.playlistId) {
    throw new YouTubePlaylistError(
      parsed.error || 'Enter a valid YouTube playlist URL or playlist ID.',
      'INVALID_PLAYLIST_URL',
    );
  }

  const cacheKey = parsed.playlistId;
  const cached = readClientCache(cacheKey);
  if (cached) {
    return cached;
  }

  const existing = inFlightRequests.get(cacheKey);
  if (existing && !signal) {
    return existing;
  }

  const fetchTask = (async (): Promise<YouTubePlaylistResponse> => {
    let response: Response;
    try {
      const url = `/api/youtube/playlist?playlistId=${encodeURIComponent(cacheKey)}`;
      response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      throw new YouTubePlaylistError(
        'Could not reach the playlist server. Check your connection and try again.',
        'NETWORK_ERROR',
      );
    }

    const payload = (await response.json().catch(() => null)) as
      | (Record<string, unknown> & { error?: string; code?: YouTubePlaylistErrorCode })
      | null;

    if (!response.ok) {
      throw new YouTubePlaylistError(
        payload?.error || 'Could not load this YouTube playlist right now.',
        payload?.code || 'UPSTREAM_ERROR',
      );
    }

    const normalized = normalizePlaylistResponse(payload ?? {}, cacheKey);
    writeClientCache(cacheKey, normalized);
    return normalized;
  })();

  if (!signal) {
    inFlightRequests.set(cacheKey, fetchTask);
    try {
      return await fetchTask;
    } finally {
      inFlightRequests.delete(cacheKey);
    }
  }

  return fetchTask;
}
