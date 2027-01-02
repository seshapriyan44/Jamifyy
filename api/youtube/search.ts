// Self-contained Vercel serverless handler mirroring server/youtubeSearch.ts.
// Kept free of relative imports so Node.js ESM on Vercel never fails with ERR_MODULE_NOT_FOUND
// when compiling api/youtube/search.ts without bundling files outside /api.
// Keep search logic in sync with server/youtubeSearch.ts (used by Express in server.ts).

interface YouTubeSearchResultItem {
  videoId: string;
  title: string;
  channelTitle: string;
  thumbnailUrl: string;
  durationSeconds: number | null;
  durationText: string | null;
  url: string;
}

interface YouTubeSearchSuccessPayload {
  query: string;
  cached: boolean;
  results: YouTubeSearchResultItem[];
}

interface YouTubeSearchErrorPayload {
  error: string;
  code:
    | 'INVALID_QUERY'
    | 'API_KEY_MISSING'
    | 'API_KEY_INVALID'
    | 'QUOTA_EXCEEDED'
    | 'UPSTREAM_ERROR';
}

interface YouTubeSearchOutcome {
  status: number;
  body: YouTubeSearchSuccessPayload | YouTubeSearchErrorPayload;
}

interface CacheEntry {
  expiresAt: number;
  results: YouTubeSearchResultItem[];
}

interface YouTubeErrorResponse {
  error?: {
    errors?: Array<{ reason?: string; message?: string }>;
  };
}

interface RateLimitBucket {
  timestamps: number[];
}

const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';
const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 120;
const MAX_RESULTS = 10;
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_CACHE_ENTRIES = 150;
const REQUEST_TIMEOUT_MS = 8000;

const RATE_LIMIT = {
  windowMs: 60_000,
  maxRequests: 30,
  maxTrackedIps: 5_000,
} as const;

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
} as const;

// Short-lived in-memory cache + in-flight deduplication per warm serverless instance
const searchCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<YouTubeSearchOutcome>>();

// Best-effort per-warm-instance limiter with lazy pruning (avoids lingering timers in serverless runtimes)
const buckets = new Map<string, RateLimitBucket>();
let lastPruneAt = 0;

function sanitizeQuery(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // Strip ASCII control characters and collapse whitespace
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length < MIN_QUERY_LENGTH || cleaned.length > MAX_QUERY_LENGTH) {
    return null;
  }
  return cleaned;
}

function getCacheKey(query: string): string {
  return query.toLowerCase();
}

function readFromCache(key: string): YouTubeSearchResultItem[] | null {
  const entry = searchCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    searchCache.delete(key);
    return null;
  }
  // Refresh insertion order for lightweight LRU behavior
  searchCache.delete(key);
  searchCache.set(key, entry);
  return entry.results;
}

function writeToCache(key: string, results: YouTubeSearchResultItem[]): void {
  if (searchCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey !== undefined) {
      searchCache.delete(oldestKey);
    }
  }
  searchCache.set(key, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    results,
  });
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_match, dec) => {
      const codePoint = Number(dec);
      return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : '';
    });
}

function parseIsoDuration(iso?: string): { durationSeconds: number | null; durationText: string | null } {
  if (!iso || typeof iso !== 'string') {
    return { durationSeconds: null, durationText: null };
  }
  const match = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) {
    return { durationSeconds: null, durationText: null };
  }

  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2] ?? 0);
  const seconds = Number(match[3] ?? 0);
  const totalSeconds = hours * 3600 + minutes * 60 + seconds;

  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    return { durationSeconds: null, durationText: null };
  }

  if (hours > 0) {
    return {
      durationSeconds: totalSeconds,
      durationText: `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`,
    };
  }

  return {
    durationSeconds: totalSeconds,
    durationText: `${minutes}:${String(seconds).padStart(2, '0')}`,
  };
}

function pickThumbnailUrl(
  thumbnails?: {
    high?: { url?: string };
    medium?: { url?: string };
    default?: { url?: string };
  },
): string {
  const candidates = [
    thumbnails?.high?.url,
    thumbnails?.medium?.url,
    thumbnails?.default?.url,
  ];
  for (const url of candidates) {
    if (typeof url === 'string' && url.startsWith('https://') && url.length <= 300) {
      return url;
    }
  }
  return '';
}

function isPlaceholderApiKey(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  return !trimmed || trimmed === 'MY_YOUTUBE_API_KEY';
}

function mapYouTubeError(status: number, payload: YouTubeErrorResponse | null): YouTubeSearchOutcome {
  const reasons = payload?.error?.errors?.map((e) => e.reason ?? '') ?? [];

  if (
    status === 403 &&
    reasons.some((r) => r === 'quotaExceeded' || r === 'dailyLimitExceeded' || r === 'rateLimitExceeded')
  ) {
    return {
      status: 429,
      body: {
        error: 'Daily YouTube search quota has been reached. Please try again after midnight Pacific time.',
        code: 'QUOTA_EXCEEDED',
      },
    };
  }

  if (status === 400 || status === 401 || status === 403) {
    if (
      reasons.some((r) =>
        ['keyInvalid', 'accessNotConfigured', 'ipRefererBlocked', 'forbidden', 'API_KEY_INVALID'].includes(r),
      )
    ) {
      return {
        status: 503,
        body: {
          error: 'YouTube Data API v3 access is unavailable. Verify YOUTUBE_API_KEY and confirm the API is enabled.',
          code: 'API_KEY_INVALID',
        },
      };
    }
  }

  return {
    status: 502,
    body: {
      error: 'YouTube search is temporarily unavailable. Please try again shortly.',
      code: 'UPSTREAM_ERROR',
    },
  };
}

async function fetchFromYouTube(query: string, apiKey: string): Promise<YouTubeSearchOutcome> {
  const searchParams = new URLSearchParams({
    part: 'snippet',
    type: 'video',
    videoEmbeddable: 'true',
    maxResults: String(MAX_RESULTS),
    q: query,
    fields: 'items(id/videoId,snippet/title,snippet/channelTitle,snippet/thumbnails(high/url,medium/url,default/url))',
    key: apiKey,
  });

  const searchRes = await fetch(`${YOUTUBE_API_BASE}/search?${searchParams.toString()}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!searchRes.ok) {
    const errPayload = (await searchRes.json().catch(() => null)) as YouTubeErrorResponse | null;
    return mapYouTubeError(searchRes.status, errPayload);
  }

  const searchJson = (await searchRes.json()) as {
    items?: Array<{
      id?: { videoId?: string };
      snippet?: {
        title?: string;
        channelTitle?: string;
        thumbnails?: {
          high?: { url?: string };
          medium?: { url?: string };
          default?: { url?: string };
        };
      };
    }>;
  };

  const candidates = (searchJson.items ?? [])
    .map((item) => {
      const videoId = item.id?.videoId?.trim() ?? '';
      if (!VIDEO_ID_REGEX.test(videoId)) return null;
      return {
        videoId,
        title: decodeHtmlEntities(item.snippet?.title?.trim() ?? '').slice(0, 120),
        channelTitle: decodeHtmlEntities(item.snippet?.channelTitle?.trim() ?? '').slice(0, 80),
        thumbnailUrl: pickThumbnailUrl(item.snippet?.thumbnails),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null && entry.title.length > 0);

  if (candidates.length === 0) {
    return {
      status: 200,
      body: { query, cached: false, results: [] },
    };
  }

  // Retrieve duration & double-check embeddability via videos.list (costs only 1 quota unit!)
  const detailsMap = new Map<
    string,
    { durationSeconds: number | null; durationText: string | null; embeddable: boolean }
  >();

  try {
    const videoParams = new URLSearchParams({
      part: 'contentDetails,status',
      id: candidates.map((c) => c.videoId).join(','),
      fields: 'items(id,contentDetails/duration,status/embeddable)',
      key: apiKey,
    });
    const detailsRes = await fetch(`${YOUTUBE_API_BASE}/videos?${videoParams.toString()}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (detailsRes.ok) {
      const detailsJson = (await detailsRes.json()) as {
        items?: Array<{
          id?: string;
          contentDetails?: { duration?: string };
          status?: { embeddable?: boolean };
        }>;
      };

      for (const item of detailsJson.items ?? []) {
        if (!item.id) continue;
        const parsedDuration = parseIsoDuration(item.contentDetails?.duration);
        detailsMap.set(item.id, {
          durationSeconds: parsedDuration.durationSeconds,
          durationText: parsedDuration.durationText,
          embeddable: item.status?.embeddable !== false,
        });
      }
    }
  } catch {
    // Gracefully keep search results without durations if videos.list times out
  }

  const results: YouTubeSearchResultItem[] = [];
  for (const item of candidates) {
    const details = detailsMap.get(item.videoId);
    if (details && details.embeddable === false) {
      continue;
    }
    results.push({
      videoId: item.videoId,
      title: item.title,
      channelTitle: item.channelTitle,
      thumbnailUrl: item.thumbnailUrl,
      durationSeconds: details?.durationSeconds ?? null,
      durationText: details?.durationText ?? null,
      url: `https://www.youtube.com/watch?v=${item.videoId}`,
    });
  }

  return {
    status: 200,
    body: {
      query,
      cached: false,
      results,
    },
  };
}

async function searchYouTubeMusic(rawQuery: unknown): Promise<YouTubeSearchOutcome> {
  const query = sanitizeQuery(rawQuery);
  if (!query) {
    return {
      status: 400,
      body: {
        error: `Search query must be between ${MIN_QUERY_LENGTH} and ${MAX_QUERY_LENGTH} characters.`,
        code: 'INVALID_QUERY',
      },
    };
  }

  const apiKey = process.env.YOUTUBE_API_KEY;
  if (isPlaceholderApiKey(apiKey)) {
    return {
      status: 503,
      body: {
        error: 'YouTube search is not configured yet. Add YOUTUBE_API_KEY in the Secrets panel to enable live search.',
        code: 'API_KEY_MISSING',
      },
    };
  }

  const cacheKey = getCacheKey(query);
  const cachedResults = readFromCache(cacheKey);
  if (cachedResults) {
    return {
      status: 200,
      body: {
        query,
        cached: true,
        results: cachedResults,
      },
    };
  }

  const existingPromise = inFlightRequests.get(cacheKey);
  if (existingPromise) {
    return existingPromise;
  }

  const requestPromise = (async (): Promise<YouTubeSearchOutcome> => {
    try {
      const outcome = await fetchFromYouTube(query, apiKey!.trim());
      if (outcome.status === 200 && 'results' in outcome.body) {
        writeToCache(cacheKey, outcome.body.results);
      }
      return outcome;
    } catch (error) {
      const isTimeout = error instanceof Error && error.name === 'TimeoutError';
      return {
        status: isTimeout ? 504 : 502,
        body: {
          error: isTimeout
            ? 'YouTube search timed out. Please try again.'
            : 'Could not reach YouTube right now. Please try again.',
          code: 'UPSTREAM_ERROR',
        },
      };
    } finally {
      inFlightRequests.delete(cacheKey);
    }
  })();

  inFlightRequests.set(cacheKey, requestPromise);
  return requestPromise;
}

function extractClientIp(request: Request): string {
  const candidates = [
    request.headers.get('x-vercel-forwarded-for'),
    request.headers.get('x-forwarded-for'),
    request.headers.get('x-real-ip'),
  ];

  for (const raw of candidates) {
    if (!raw) continue;
    const first = raw.split(',')[0]?.trim();
    if (first) {
      return first.slice(0, 64);
    }
  }

  return 'unknown';
}

function pruneExpiredBuckets(now: number): void {
  if (now - lastPruneAt < RATE_LIMIT.windowMs && buckets.size < RATE_LIMIT.maxTrackedIps) {
    return;
  }
  const cutoff = now - RATE_LIMIT.windowMs;
  for (const [ip, bucket] of buckets) {
    const fresh = bucket.timestamps.filter((ts) => ts > cutoff);
    if (fresh.length === 0) {
      buckets.delete(ip);
    } else {
      bucket.timestamps = fresh;
    }
  }
  lastPruneAt = now;
}

function checkRateLimit(ip: string): {
  allowed: boolean;
  headers: Record<string, string>;
} {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT.windowMs;
  pruneExpiredBuckets(now);

  let bucket = buckets.get(ip);
  if (!bucket) {
    if (buckets.size >= RATE_LIMIT.maxTrackedIps) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey !== undefined) {
        buckets.delete(oldestKey);
      }
    }
    bucket = { timestamps: [] };
    buckets.set(ip, bucket);
  }

  bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);

  const resetAtSeconds = Math.ceil(
    ((bucket.timestamps[0] ?? now) + RATE_LIMIT.windowMs) / 1000,
  );

  if (bucket.timestamps.length >= RATE_LIMIT.maxRequests) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((bucket.timestamps[0] + RATE_LIMIT.windowMs - now) / 1000),
    );
    return {
      allowed: false,
      headers: {
        'Retry-After': String(retryAfterSeconds),
        'X-RateLimit-Limit': String(RATE_LIMIT.maxRequests),
        'X-RateLimit-Remaining': '0',
        'X-RateLimit-Reset': String(resetAtSeconds),
        'Cache-Control': 'no-store',
      },
    };
  }

  bucket.timestamps.push(now);
  const remaining = Math.max(0, RATE_LIMIT.maxRequests - bucket.timestamps.length);

  return {
    allowed: true,
    headers: {
      'X-RateLimit-Limit': String(RATE_LIMIT.maxRequests),
      'X-RateLimit-Remaining': String(remaining),
      'X-RateLimit-Reset': String(resetAtSeconds),
    },
  };
}

export async function GET(request: Request): Promise<Response> {
  const clientIp = extractClientIp(request);
  const rateLimit = checkRateLimit(clientIp);

  if (!rateLimit.allowed) {
    return Response.json(
      {
        error: 'Too many search requests. Please wait a moment and try again.',
        code: 'RATE_LIMITED',
      },
      {
        status: 429,
        headers: {
          ...BASE_SECURITY_HEADERS,
          ...rateLimit.headers,
        },
      },
    );
  }

  try {
    const query = new URL(request.url).searchParams.get('q');
    const outcome = await searchYouTubeMusic(query);

    return Response.json(outcome.body, {
      status: outcome.status,
      headers: {
        ...BASE_SECURITY_HEADERS,
        ...rateLimit.headers,
        'Cache-Control': outcome.status === 200 ? 'private, max-age=120' : 'no-store',
      },
    });
  } catch {
    return Response.json(
      {
        error: 'YouTube search is temporarily unavailable. Please try again shortly.',
        code: 'UPSTREAM_ERROR',
      },
      {
        status: 500,
        headers: {
          ...BASE_SECURITY_HEADERS,
          ...rateLimit.headers,
          'Cache-Control': 'no-store',
        },
      },
    );
  }
}
