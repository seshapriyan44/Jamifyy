import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { searchYouTubeMusic } from './server/youtubeSearch.ts';
import { fetchYouTubePlaylist } from './server/youtubePlaylist.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

const YOUTUBE_SEARCH_RATE_LIMIT = {
  windowMs: 60_000,
  maxRequests: 30,
  maxTrackedIps: 5_000,
};

const YOUTUBE_PLAYLIST_RATE_LIMIT = {
  windowMs: 60_000,
  maxRequests: 15,
  maxTrackedIps: 5_000,
};

interface RateLimitBucket {
  timestamps: number[];
}

function createSearchRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  maxTrackedIps: number;
  message?: string;
}) {
  const buckets = new Map<string, RateLimitBucket>();

  const pruneTimer = setInterval(() => {
    const cutoff = Date.now() - options.windowMs;
    for (const [ip, bucket] of buckets) {
      const fresh = bucket.timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        buckets.delete(ip);
      } else {
        bucket.timestamps = fresh;
      }
    }
  }, options.windowMs);
  pruneTimer.unref?.();

  return (req: Request, res: Response, next: () => void) => {
    const now = Date.now();
    const cutoff = now - options.windowMs;
    const ip = req.ip || req.socket.remoteAddress || 'unknown';

    let bucket = buckets.get(ip);
    if (!bucket) {
      if (buckets.size >= options.maxTrackedIps) {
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
      ((bucket.timestamps[0] ?? now) + options.windowMs) / 1000,
    );

    if (bucket.timestamps.length >= options.maxRequests) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((bucket.timestamps[0] + options.windowMs - now) / 1000),
      );
      res.set('Retry-After', String(retryAfterSeconds));
      res.set('X-RateLimit-Limit', String(options.maxRequests));
      res.set('X-RateLimit-Remaining', '0');
      res.set('X-RateLimit-Reset', String(resetAtSeconds));
      res.set('Cache-Control', 'no-store');
      res.status(429).json({
        error: options.message ?? 'Too many search requests. Please wait a moment and try again.',
        code: 'RATE_LIMITED',
      });
      return;
    }

    bucket.timestamps.push(now);
    const remaining = Math.max(0, options.maxRequests - bucket.timestamps.length);
    res.set('X-RateLimit-Limit', String(options.maxRequests));
    res.set('X-RateLimit-Remaining', String(remaining));
    res.set('X-RateLimit-Reset', String(resetAtSeconds));
    next();
  };
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Baseline security headers (intentionally omits X-Frame-Options so iframe embedding works)
  app.use((_req: Request, res: Response, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '100kb' }));

  const youtubeSearchRateLimit = createSearchRateLimiter(YOUTUBE_SEARCH_RATE_LIMIT);
  const youtubePlaylistRateLimit = createSearchRateLimiter({
    ...YOUTUBE_PLAYLIST_RATE_LIMIT,
    message: 'Too many playlist import requests. Please wait a moment and try again.',
  });

  // Health check for the full-stack runtime
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      service: 'jamify',
      version: '1.0.0',
      integrations: {
        firebase: true,
        youtube: Boolean(
          process.env.YOUTUBE_API_KEY &&
          process.env.YOUTUBE_API_KEY.trim() !== 'MY_YOUTUBE_API_KEY',
        ),
        spotify: false,
      },
    });
  });

  // Official YouTube Data API v3 search proxy (keeps YOUTUBE_API_KEY strictly server-side)
  app.get('/api/youtube/search', youtubeSearchRateLimit, async (req: Request, res: Response) => {
    const outcome = await searchYouTubeMusic(req.query.q);
    res.set('Cache-Control', outcome.status === 200 ? 'private, max-age=120' : 'no-store');
    res.status(outcome.status).json(outcome.body);
  });

  // Official YouTube Data API v3 playlist import proxy (keeps YOUTUBE_API_KEY strictly server-side)
  app.get('/api/youtube/playlist', youtubePlaylistRateLimit, async (req: Request, res: Response) => {
    const rawPlaylist = req.query.url ?? req.query.playlistId ?? req.query.list;
    const outcome = await fetchYouTubePlaylist(rawPlaylist);
    res.set('Cache-Control', outcome.status === 200 ? 'private, max-age=120' : 'no-store');
    res.status(outcome.status).json(outcome.body);
  });

  // Future enhancement placeholder: Spotify link metadata resolver (tracks, albums, playlists)
  app.post('/api/spotify/resolve', (_req: Request, res: Response) => {
    res.status(501).json({
      error: 'Spotify URL importing is not available yet.',
      code: 'NOT_IMPLEMENTED',
    });
  });

  // API 404 handler so unknown /api/* routes return JSON instead of index.html
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  const httpServer = http.createServer(app);

  if (!isProduction) {
    // Development: mount Vite as middleware inside Express (never mount Express inside vite.config.ts).
    // Pass the HTTP server to Vite's ws option so @vite/client connects on the app origin instead of port 24678.
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
        hmr: !hmrDisabled,
        watch: hmrDisabled ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // Production: serve built static assets and SPA fallback
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Jamify server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Jamify server:', err);
  process.exit(1);
});
