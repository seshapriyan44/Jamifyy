import { VALIDATION_LIMITS, type YouTubeSearchResult } from '../types/jamroom';

export type YouTubeSearchErrorCode =
  | 'INVALID_QUERY'
  | 'API_KEY_MISSING'
  | 'API_KEY_INVALID'
  | 'QUOTA_EXCEEDED'
  | 'RATE_LIMITED'
  | 'UPSTREAM_ERROR'
  | 'NETWORK_ERROR';

export class YouTubeSearchError extends Error {
  public readonly code: YouTubeSearchErrorCode;

  constructor(message: string, code: YouTubeSearchErrorCode) {
    super(message);
    this.name = 'YouTubeSearchError';
    this.code = code;
  }
}

export interface YouTubeSearchResponse {
  query: string;
  cached: boolean;
  results: YouTubeSearchResult[];
}

interface CacheEntry {
  expiresAt: number;
  results: YouTubeSearchResult[];
}

const CLIENT_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const CLIENT_MAX_CACHE_ENTRIES = 40;

const clientCache = new Map<string, CacheEntry>();
const inFlightSearches = new Map<string, Promise<YouTubeSearchResponse>>();

export function normalizeSearchQuery(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function getCacheKey(query: string): string {
  return query.toLowerCase();
}

function readClientCache(key: string): YouTubeSearchResult[] | null {
  const entry = clientCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    clientCache.delete(key);
    return null;
  }
  clientCache.delete(key);
  clientCache.set(key, entry);
  return entry.results;
}

function writeClientCache(key: string, results: YouTubeSearchResult[]): void {
  if (clientCache.size >= CLIENT_MAX_CACHE_ENTRIES) {
    const oldestKey = clientCache.keys().next().value;
    if (oldestKey !== undefined) {
      clientCache.delete(oldestKey);
    }
  }
  clientCache.set(key, {
    expiresAt: Date.now() + CLIENT_CACHE_TTL_MS,
    results,
  });
}

/**
 * Searches YouTube music videos through Jamify's server-side Express proxy.
 * Uses short-lived client caching and request deduplication to preserve API quota.
 */
export async function searchYouTubeTracks(
  rawQuery: string,
  signal?: AbortSignal,
): Promise<YouTubeSearchResponse> {
  const query = normalizeSearchQuery(rawQuery);
  if (query.length < VALIDATION_LIMITS.YOUTUBE_SEARCH_MIN) {
    throw new YouTubeSearchError(
      `Type at least ${VALIDATION_LIMITS.YOUTUBE_SEARCH_MIN} characters to search YouTube.`,
      'INVALID_QUERY',
    );
  }
  if (query.length > VALIDATION_LIMITS.YOUTUBE_SEARCH_MAX) {
    throw new YouTubeSearchError(
      `Keep search queries under ${VALIDATION_LIMITS.YOUTUBE_SEARCH_MAX} characters.`,
      'INVALID_QUERY',
    );
  }

  const key = getCacheKey(query);
  const cached = readClientCache(key);
  if (cached) {
    return { query, cached: true, results: cached };
  }

  // Deduplicate identical concurrent calls across components without aborting shared requests
  const existing = inFlightSearches.get(key);
  if (existing && !signal) {
    return existing;
  }

  const fetchTask = (async (): Promise<YouTubeSearchResponse> => {
    let response: Response;
    try {
      const url = `/api/youtube/search?q=${encodeURIComponent(query)}`;
      response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      throw new YouTubeSearchError(
        'Could not reach the search server. Check your connection and try again.',
        'NETWORK_ERROR',
      );
    }

    const payload = (await response.json().catch(() => null)) as
      | { query?: string; cached?: boolean; results?: YouTubeSearchResult[]; error?: string; code?: YouTubeSearchErrorCode }
      | null;

    if (!response.ok) {
      throw new YouTubeSearchError(
        payload?.error || 'YouTube search is unavailable right now.',
        payload?.code || 'UPSTREAM_ERROR',
      );
    }

    const results = Array.isArray(payload?.results) ? payload.results : [];
    writeClientCache(key, results);

    return {
      query: payload?.query ?? query,
      cached: Boolean(payload?.cached),
      results,
    };
  })();

  if (!signal) {
    inFlightSearches.set(key, fetchTask);
    try {
      return await fetchTask;
    } finally {
      inFlightSearches.delete(key);
    }
  }

  return fetchTask;
}
