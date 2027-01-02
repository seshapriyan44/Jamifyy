// Self-contained Vercel serverless handler mirroring server/youtubePlaylist.ts.
// Kept free of relative imports so Node.js ESM on Vercel never fails with ERR_MODULE_NOT_FOUND
// when compiling api/youtube/playlist.ts without bundling files outside /api.
// Keep playlist logic in sync with server/youtubePlaylist.ts (used by Express in server.ts).

type YouTubePlaylistTrackStatus =
  | 'playable'
  | 'non_embeddable'
  | 'private'
  | 'deleted'
  | 'unavailable';

interface YouTubePlaylistTrack {
  position: number;
  videoId: string;
  title: string;
  channelTitle: string;
  thumbnailUrl: string;
  durationSeconds: number | null;
  durationText: string | null;
  url: string;
  availability: YouTubePlaylistTrackStatus;
  embeddable: boolean;
  reason: string | null;
}

interface YouTubePlaylistMetadata {
  playlistId: string;
  title: string;
  channelTitle: string;
  thumbnailUrl: string;
  totalItemCount: number;
  fetchedItemCount: number;
  playableCount: number;
  unavailableCount: number;
  truncated: boolean;
  maxItems: number;
}

interface YouTubePlaylistSuccessPayload {
  playlist: YouTubePlaylistMetadata;
  tracks: YouTubePlaylistTrack[];
  cached: boolean;
}

interface YouTubePlaylistErrorPayload {
  error: string;
  code:
    | 'INVALID_PLAYLIST_URL'
    | 'PLAYLIST_NOT_FOUND'
    | 'API_KEY_MISSING'
    | 'API_KEY_INVALID'
    | 'QUOTA_EXCEEDED'
    | 'UPSTREAM_ERROR';
}

interface YouTubePlaylistOutcome {
  status: number;
  body: YouTubePlaylistSuccessPayload | YouTubePlaylistErrorPayload;
}

interface CacheEntry {
  expiresAt: number;
  playlist: YouTubePlaylistMetadata;
  tracks: YouTubePlaylistTrack[];
}

interface YouTubeErrorResponse {
  error?: {
    errors?: Array<{ reason?: string; message?: string }>;
  };
}

interface ThumbnailSet {
  high?: { url?: string };
  medium?: { url?: string };
  default?: { url?: string };
}

interface PlaylistApiItem {
  id?: string;
  snippet?: {
    title?: string;
    channelTitle?: string;
    thumbnails?: ThumbnailSet;
  };
  contentDetails?: {
    itemCount?: number;
  };
}

interface PlaylistItemsApiItem {
  snippet?: {
    position?: number;
    title?: string;
    channelTitle?: string;
    videoOwnerChannelTitle?: string;
    thumbnails?: ThumbnailSet;
  };
  contentDetails?: {
    videoId?: string;
  };
  status?: {
    privacyStatus?: string;
  };
}

interface VideoDetailsApiItem {
  id?: string;
  snippet?: {
    title?: string;
    channelTitle?: string;
    thumbnails?: ThumbnailSet;
  };
  contentDetails?: {
    duration?: string;
  };
  status?: {
    privacyStatus?: string;
    uploadStatus?: string;
    embeddable?: boolean;
  };
}

interface RateLimitBucket {
  timestamps: number[];
}

const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';
const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const PLAYLIST_ID_REGEX = /^[a-zA-Z0-9_-]{10,128}$/;
const MAX_PLAYLIST_INPUT_LENGTH = 500;
const MAX_PLAYLIST_ITEMS = 100;
const PAGE_SIZE = 50;
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_CACHE_ENTRIES = 60;
const REQUEST_TIMEOUT_MS = 8000;

const ALLOWED_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
]);

const UNSUPPORTED_SYSTEM_PLAYLISTS = new Set(['WL', 'LL', 'LM', 'SE']);

const RATE_LIMIT = {
  windowMs: 60_000,
  maxRequests: 15,
  maxTrackedIps: 5_000,
} as const;

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
} as const;

const playlistCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<YouTubePlaylistOutcome>>();

// Best-effort per-warm-instance limiter with lazy pruning (avoids lingering timers in serverless runtimes)
const buckets = new Map<string, RateLimitBucket>();
let lastPruneAt = 0;

function readFromCache(key: string): CacheEntry | null {
  const entry = playlistCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    playlistCache.delete(key);
    return null;
  }
  playlistCache.delete(key);
  playlistCache.set(key, entry);
  return entry;
}

function writeToCache(
  key: string,
  playlist: YouTubePlaylistMetadata,
  tracks: YouTubePlaylistTrack[],
): void {
  if (playlistCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = playlistCache.keys().next().value;
    if (oldestKey !== undefined) {
      playlistCache.delete(oldestKey);
    }
  }
  playlistCache.set(key, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    playlist,
    tracks,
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

function pickThumbnailUrl(thumbnails?: ThumbnailSet): string {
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

function extractYouTubePlaylistId(raw: unknown): {
  playlistId: string | null;
  error: string | null;
} {
  if (typeof raw !== 'string') {
    return {
      playlistId: null,
      error: 'Enter a valid YouTube playlist URL or playlist ID.',
    };
  }

  const trimmed = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!trimmed) {
    return {
      playlistId: null,
      error: 'Paste a YouTube playlist URL or playlist ID to continue.',
    };
  }
  if (trimmed.length > MAX_PLAYLIST_INPUT_LENGTH) {
    return {
      playlistId: null,
      error: 'Playlist URL is too long.',
    };
  }

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) || trimmed.includes('/') || trimmed.includes('?')) {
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

    if (!PLAYLIST_ID_REGEX.test(listParam)) {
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

  if (VIDEO_ID_REGEX.test(trimmed)) {
    return {
      playlistId: null,
      error: 'That looks like a single video ID. Paste a YouTube playlist URL or playlist ID.',
    };
  }

  if (!PLAYLIST_ID_REGEX.test(trimmed)) {
    return {
      playlistId: null,
      error: 'Enter a valid YouTube playlist URL or playlist ID.',
    };
  }

  return { playlistId: trimmed, error: null };
}

function mapYouTubeError(
  status: number,
  payload: YouTubeErrorResponse | null,
): YouTubePlaylistOutcome {
  const reasons = payload?.error?.errors?.map((e) => e.reason ?? '') ?? [];

  if (
    status === 403 &&
    reasons.some((r) => r === 'quotaExceeded' || r === 'dailyLimitExceeded' || r === 'rateLimitExceeded')
  ) {
    return {
      status: 429,
      body: {
        error: 'Daily YouTube API quota has been reached. Please try again after midnight Pacific time.',
        code: 'QUOTA_EXCEEDED',
      },
    };
  }

  if (
    status === 404 &&
    reasons.some((r) => r === 'playlistNotFound' || r === 'notFound')
  ) {
    return {
      status: 404,
      body: {
        error: 'Playlist not found. Make sure it exists and is public or unlisted.',
        code: 'PLAYLIST_NOT_FOUND',
      },
    };
  }

  if (status === 403 && reasons.some((r) => r === 'playlistItemsNotAccessible' || r === 'forbidden')) {
    return {
      status: 404,
      body: {
        error: 'This playlist is private or cannot be accessed. Only public and unlisted playlists can be imported.',
        code: 'PLAYLIST_NOT_FOUND',
      },
    };
  }

  if (status === 400 || status === 401 || status === 403) {
    if (
      reasons.some((r) =>
        ['keyInvalid', 'accessNotConfigured', 'ipRefererBlocked', 'API_KEY_INVALID'].includes(r),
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
      error: 'YouTube playlist loading is temporarily unavailable. Please try again shortly.',
      code: 'UPSTREAM_ERROR',
    },
  };
}

function classifyPlaylistItem(
  item: PlaylistItemsApiItem,
  orderIndex: number,
  detailsMap: Map<string, VideoDetailsApiItem>,
): YouTubePlaylistTrack {
  const rawVideoId = item.contentDetails?.videoId?.trim() ?? '';
  const hasValidVideoId = VIDEO_ID_REGEX.test(rawVideoId);
  const rawTitle = decodeHtmlEntities(item.snippet?.title?.trim() ?? '').slice(0, 120);
  const snippetPrivacy = item.status?.privacyStatus ?? '';
  const rawChannel = decodeHtmlEntities(
    (item.snippet?.videoOwnerChannelTitle ?? item.snippet?.channelTitle ?? '').trim(),
  ).slice(0, 80);
  const fallbackThumb = pickThumbnailUrl(item.snippet?.thumbnails);

  if (rawTitle === 'Deleted video' || !hasValidVideoId) {
    return {
      position: orderIndex,
      videoId: hasValidVideoId ? rawVideoId : '',
      title: rawTitle || 'Deleted video',
      channelTitle: rawChannel,
      thumbnailUrl: fallbackThumb,
      durationSeconds: null,
      durationText: null,
      url: hasValidVideoId ? `https://www.youtube.com/watch?v=${rawVideoId}` : '',
      availability: 'deleted',
      embeddable: false,
      reason: 'Deleted video',
    };
  }

  if (rawTitle === 'Private video' || snippetPrivacy === 'private') {
    return {
      position: orderIndex,
      videoId: rawVideoId,
      title: rawTitle || 'Private video',
      channelTitle: rawChannel,
      thumbnailUrl: fallbackThumb,
      durationSeconds: null,
      durationText: null,
      url: `https://www.youtube.com/watch?v=${rawVideoId}`,
      availability: 'private',
      embeddable: false,
      reason: 'Private video',
    };
  }

  const details = detailsMap.get(rawVideoId);
  if (!details) {
    return {
      position: orderIndex,
      videoId: rawVideoId,
      title: rawTitle || 'Unavailable video',
      channelTitle: rawChannel,
      thumbnailUrl: fallbackThumb,
      durationSeconds: null,
      durationText: null,
      url: `https://www.youtube.com/watch?v=${rawVideoId}`,
      availability: 'unavailable',
      embeddable: false,
      reason: 'Unavailable on YouTube',
    };
  }

  const detailTitle = decodeHtmlEntities(details.snippet?.title?.trim() ?? '').slice(0, 120);
  const detailChannel = decodeHtmlEntities(details.snippet?.channelTitle?.trim() ?? '').slice(0, 80);
  const detailThumb = pickThumbnailUrl(details.snippet?.thumbnails);
  const parsedDuration = parseIsoDuration(details.contentDetails?.duration);
  const privacy = details.status?.privacyStatus;
  const uploadStatus = details.status?.uploadStatus;
  const embeddable = details.status?.embeddable !== false;

  const finalTitle = detailTitle || rawTitle || 'Untitled video';
  const finalChannel = detailChannel || rawChannel;
  const finalThumb = detailThumb || fallbackThumb;

  if (uploadStatus === 'deleted') {
    return {
      position: orderIndex,
      videoId: rawVideoId,
      title: finalTitle,
      channelTitle: finalChannel,
      thumbnailUrl: finalThumb,
      durationSeconds: null,
      durationText: null,
      url: `https://www.youtube.com/watch?v=${rawVideoId}`,
      availability: 'deleted',
      embeddable: false,
      reason: 'Deleted video',
    };
  }

  if (privacy === 'private') {
    return {
      position: orderIndex,
      videoId: rawVideoId,
      title: finalTitle,
      channelTitle: finalChannel,
      thumbnailUrl: finalThumb,
      durationSeconds: null,
      durationText: null,
      url: `https://www.youtube.com/watch?v=${rawVideoId}`,
      availability: 'private',
      embeddable: false,
      reason: 'Private video',
    };
  }

  if (uploadStatus === 'rejected' || uploadStatus === 'failed') {
    return {
      position: orderIndex,
      videoId: rawVideoId,
      title: finalTitle,
      channelTitle: finalChannel,
      thumbnailUrl: finalThumb,
      durationSeconds: null,
      durationText: null,
      url: `https://www.youtube.com/watch?v=${rawVideoId}`,
      availability: 'unavailable',
      embeddable: false,
      reason: 'Unavailable on YouTube',
    };
  }

  if (!embeddable) {
    return {
      position: orderIndex,
      videoId: rawVideoId,
      title: finalTitle,
      channelTitle: finalChannel,
      thumbnailUrl: finalThumb,
      durationSeconds: parsedDuration.durationSeconds,
      durationText: parsedDuration.durationText,
      url: `https://www.youtube.com/watch?v=${rawVideoId}`,
      availability: 'non_embeddable',
      embeddable: false,
      reason: 'Embedding disabled by owner',
    };
  }

  return {
    position: orderIndex,
    videoId: rawVideoId,
    title: finalTitle,
    channelTitle: finalChannel,
    thumbnailUrl: finalThumb,
    durationSeconds: parsedDuration.durationSeconds,
    durationText: parsedDuration.durationText,
    url: `https://www.youtube.com/watch?v=${rawVideoId}`,
    availability: 'playable',
    embeddable: true,
    reason: null,
  };
}

async function fetchPlaylistFromYouTube(
  playlistId: string,
  apiKey: string,
): Promise<YouTubePlaylistOutcome> {
  const metaParams = new URLSearchParams({
    part: 'snippet,contentDetails',
    id: playlistId,
    fields:
      'items(id,snippet(title,channelTitle,thumbnails(high/url,medium/url,default/url)),contentDetails/itemCount)',
    key: apiKey,
  });

  const metaRes = await fetch(`${YOUTUBE_API_BASE}/playlists?${metaParams.toString()}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!metaRes.ok) {
    const errPayload = (await metaRes.json().catch(() => null)) as YouTubeErrorResponse | null;
    return mapYouTubeError(metaRes.status, errPayload);
  }

  const metaJson = (await metaRes.json()) as { items?: PlaylistApiItem[] };
  const metaItem = metaJson.items?.[0];
  if (!metaItem || !metaItem.id) {
    return {
      status: 404,
      body: {
        error: 'Playlist not found. Make sure it exists and is public or unlisted.',
        code: 'PLAYLIST_NOT_FOUND',
      },
    };
  }

  const playlistTitle =
    decodeHtmlEntities(metaItem.snippet?.title?.trim() ?? '').slice(0, 140) || 'YouTube Playlist';
  const playlistChannel = decodeHtmlEntities(metaItem.snippet?.channelTitle?.trim() ?? '').slice(0, 80);
  const playlistThumb = pickThumbnailUrl(metaItem.snippet?.thumbnails);
  const reportedTotal =
    typeof metaItem.contentDetails?.itemCount === 'number' &&
    Number.isFinite(metaItem.contentDetails.itemCount)
      ? Math.max(0, Math.floor(metaItem.contentDetails.itemCount))
      : 0;

  const rawItems: PlaylistItemsApiItem[] = [];
  let pageToken: string | undefined;
  let hasMorePages = false;
  const maxPages = Math.ceil(MAX_PLAYLIST_ITEMS / PAGE_SIZE);

  for (let page = 0; page < maxPages; page += 1) {
    const remaining = MAX_PLAYLIST_ITEMS - rawItems.length;
    if (remaining <= 0) break;

    const itemParams = new URLSearchParams({
      part: 'snippet,contentDetails,status',
      playlistId,
      maxResults: String(Math.min(PAGE_SIZE, remaining)),
      fields:
        'nextPageToken,items(snippet(position,title,channelTitle,videoOwnerChannelTitle,thumbnails(high/url,medium/url,default/url)),contentDetails/videoId,status/privacyStatus)',
      key: apiKey,
    });
    if (pageToken) {
      itemParams.set('pageToken', pageToken);
    }

    const itemsRes = await fetch(`${YOUTUBE_API_BASE}/playlistItems?${itemParams.toString()}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!itemsRes.ok) {
      const errPayload = (await itemsRes.json().catch(() => null)) as YouTubeErrorResponse | null;
      return mapYouTubeError(itemsRes.status, errPayload);
    }

    const itemsJson = (await itemsRes.json()) as {
      nextPageToken?: string;
      items?: PlaylistItemsApiItem[];
    };

    const pageItems = Array.isArray(itemsJson.items) ? itemsJson.items : [];
    rawItems.push(...pageItems);

    if (itemsJson.nextPageToken && rawItems.length < MAX_PLAYLIST_ITEMS) {
      pageToken = itemsJson.nextPageToken;
    } else {
      hasMorePages = Boolean(itemsJson.nextPageToken);
      break;
    }
  }

  const orderedItems = rawItems
    .slice(0, MAX_PLAYLIST_ITEMS)
    .map((item, idx) => ({ item, idx, pos: typeof item.snippet?.position === 'number' ? item.snippet.position : idx }))
    .sort((a, b) => a.pos - b.pos || a.idx - b.idx);

  const uniqueVideoIds: string[] = [];
  const seenIds = new Set<string>();
  for (const entry of orderedItems) {
    const vid = entry.item.contentDetails?.videoId?.trim() ?? '';
    const title = entry.item.snippet?.title?.trim() ?? '';
    if (
      VIDEO_ID_REGEX.test(vid) &&
      title !== 'Deleted video' &&
      title !== 'Private video' &&
      entry.item.status?.privacyStatus !== 'private' &&
      !seenIds.has(vid)
    ) {
      seenIds.add(vid);
      uniqueVideoIds.push(vid);
    }
  }

  const detailsMap = new Map<string, VideoDetailsApiItem>();
  for (let i = 0; i < uniqueVideoIds.length; i += PAGE_SIZE) {
    const batchIds = uniqueVideoIds.slice(i, i + PAGE_SIZE);
    const videoParams = new URLSearchParams({
      part: 'snippet,contentDetails,status',
      id: batchIds.join(','),
      fields:
        'items(id,snippet(title,channelTitle,thumbnails(high/url,medium/url,default/url)),contentDetails/duration,status(privacyStatus,uploadStatus,embeddable))',
      key: apiKey,
    });

    const detailsRes = await fetch(`${YOUTUBE_API_BASE}/videos?${videoParams.toString()}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!detailsRes.ok) {
      const errPayload = (await detailsRes.json().catch(() => null)) as YouTubeErrorResponse | null;
      return mapYouTubeError(detailsRes.status, errPayload);
    }

    const detailsJson = (await detailsRes.json()) as { items?: VideoDetailsApiItem[] };
    for (const item of detailsJson.items ?? []) {
      if (item.id && VIDEO_ID_REGEX.test(item.id)) {
        detailsMap.set(item.id, item);
      }
    }
  }

  const tracks = orderedItems.map((entry, index) =>
    classifyPlaylistItem(entry.item, index, detailsMap),
  );

  const playableCount = tracks.filter((t) => t.availability === 'playable').length;
  const unavailableCount = tracks.length - playableCount;
  const totalItemCount = Math.max(reportedTotal, tracks.length);
  const truncated = hasMorePages || totalItemCount > MAX_PLAYLIST_ITEMS;

  return {
    status: 200,
    body: {
      playlist: {
        playlistId,
        title: playlistTitle,
        channelTitle: playlistChannel,
        thumbnailUrl: playlistThumb,
        totalItemCount,
        fetchedItemCount: tracks.length,
        playableCount,
        unavailableCount,
        truncated,
        maxItems: MAX_PLAYLIST_ITEMS,
      },
      tracks,
      cached: false,
    },
  };
}

async function fetchYouTubePlaylist(rawInput: unknown): Promise<YouTubePlaylistOutcome> {
  const parsed = extractYouTubePlaylistId(rawInput);
  if (!parsed.playlistId) {
    return {
      status: 400,
      body: {
        error: parsed.error || 'Enter a valid YouTube playlist URL or playlist ID.',
        code: 'INVALID_PLAYLIST_URL',
      },
    };
  }

  const apiKey = process.env.YOUTUBE_API_KEY;
  if (isPlaceholderApiKey(apiKey)) {
    return {
      status: 503,
      body: {
        error: 'YouTube playlist importing is not configured yet. Add YOUTUBE_API_KEY on the server to enable it.',
        code: 'API_KEY_MISSING',
      },
    };
  }

  const cacheKey = parsed.playlistId;
  const cached = readFromCache(cacheKey);
  if (cached) {
    return {
      status: 200,
      body: {
        playlist: cached.playlist,
        tracks: cached.tracks,
        cached: true,
      },
    };
  }

  const existingPromise = inFlightRequests.get(cacheKey);
  if (existingPromise) {
    return existingPromise;
  }

  const requestPromise = (async (): Promise<YouTubePlaylistOutcome> => {
    try {
      const outcome = await fetchPlaylistFromYouTube(cacheKey, apiKey!.trim());
      if (outcome.status === 200 && 'playlist' in outcome.body) {
        writeToCache(cacheKey, outcome.body.playlist, outcome.body.tracks);
      }
      return outcome;
    } catch (error) {
      const isTimeout = error instanceof Error && error.name === 'TimeoutError';
      return {
        status: isTimeout ? 504 : 502,
        body: {
          error: isTimeout
            ? 'Loading the YouTube playlist timed out. Please try again.'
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
        error: 'Too many playlist import requests. Please wait a moment and try again.',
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
    const searchParams = new URL(request.url).searchParams;
    const rawPlaylist = searchParams.get('url') ?? searchParams.get('playlistId') ?? searchParams.get('list');
    const outcome = await fetchYouTubePlaylist(rawPlaylist);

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
        error: 'YouTube playlist loading is temporarily unavailable. Please try again shortly.',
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
