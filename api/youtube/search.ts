import { searchYouTubeMusic } from '../../server/youtubeSearch';

const RATE_LIMIT = {
  windowMs: 60_000,
  maxRequests: 30,
  maxTrackedIps: 5_000,
} as const;

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
} as const;

interface RateLimitBucket {
  timestamps: number[];
}

// Best-effort per-warm-instance limiter and lazy pruning (avoids lingering timers in serverless runtimes).
const buckets = new Map<string, RateLimitBucket>();
let lastPruneAt = 0;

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
