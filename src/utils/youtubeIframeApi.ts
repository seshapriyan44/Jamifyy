/**
 * Singleton loader and minimal TypeScript declarations for the official
 * YouTube IFrame Player API (https://developers.google.com/youtube/iframe_api_reference).
 *
 * Ensures the script is injected at most once and handles slow networks,
 * script errors, and React StrictMode double mounts safely.
 */

export interface YTPlayerOptions {
  videoId?: string;
  width?: string | number;
  height?: string | number;
  host?: string;
  playerVars?: {
    autoplay?: 0 | 1;
    controls?: 0 | 1;
    disablekb?: 0 | 1;
    enablejsapi?: 0 | 1;
    fs?: 0 | 1;
    iv_load_policy?: 1 | 3;
    modestbranding?: 0 | 1;
    origin?: string;
    playsinline?: 0 | 1;
    rel?: 0 | 1;
    start?: number;
  };
  events?: {
    onReady?: (event: YTPlayerEvent) => void;
    onStateChange?: (event: YTOnStateChangeEvent) => void;
    onError?: (event: YTOnErrorEvent) => void;
  };
}

export interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  loadVideoById: (options: { videoId: string; startSeconds?: number }) => void;
  cueVideoById: (options: { videoId: string; startSeconds?: number }) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  isMuted?: () => boolean;
  unMute?: () => void;
  getVideoData?: () => { video_id?: string; title?: string; author?: string };
  destroy: () => void;
}

export interface YTPlayerEvent {
  target: YTPlayerInstance;
}

export interface YTOnStateChangeEvent {
  target: YTPlayerInstance;
  data: number;
}

export interface YTOnErrorEvent {
  target: YTPlayerInstance;
  data: number;
}

export interface YTNamespace {
  Player: new (element: HTMLElement | string, options: YTPlayerOptions) => YTPlayerInstance;
  PlayerState: {
    UNSTARTED: -1;
    ENDED: 0;
    PLAYING: 1;
    PAUSED: 2;
    BUFFERING: 3;
    CUED: 5;
  };
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const YOUTUBE_IFRAME_API_URL = 'https://www.youtube.com/iframe_api';
const API_LOAD_TIMEOUT_MS = 12000;

let apiPromise: Promise<YTNamespace> | null = null;

/**
 * Loads the official YouTube IFrame Player API once and resolves with `window.YT`.
 * Resets cached promise on failure so the caller can retry after a network recovery.
 */
export function loadYouTubeIframeAPI(): Promise<YTNamespace> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('YouTube Player requires a browser environment.'));
  }

  if (window.YT && typeof window.YT.Player === 'function') {
    return Promise.resolve(window.YT);
  }

  if (apiPromise) {
    return apiPromise;
  }

  apiPromise = new Promise<YTNamespace>((resolve, reject) => {
    let settled = false;

    const cleanup = (timerId: number) => {
      window.clearTimeout(timerId);
    };

    const fail = (message: string, timerId: number) => {
      if (settled) return;
      settled = true;
      cleanup(timerId);
      apiPromise = null;
      reject(new Error(message));
    };

    const timerId = window.setTimeout(() => {
      fail('YouTube player took too long to load. Check your connection and try again.', timerId);
    }, API_LOAD_TIMEOUT_MS);

    const previousCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof previousCallback === 'function') {
        try {
          previousCallback();
        } catch {
          // Ignore errors from unrelated listeners
        }
      }
      if (settled) return;
      if (window.YT && typeof window.YT.Player === 'function') {
        settled = true;
        cleanup(timerId);
        resolve(window.YT);
      } else {
        fail('YouTube player API loaded unexpectedly. Please try again.', timerId);
      }
    };

    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${YOUTUBE_IFRAME_API_URL}"]`,
    );

    if (existingScript) {
      // Script tag exists from an earlier attempt; wait for ready callback or error
      const onError = () => {
        fail('Could not load YouTube player script. Check your network or content blockers.', timerId);
      };
      existingScript.addEventListener('error', onError, { once: true });
      // Also check in case it already finished loading between checks
      if (window.YT && typeof window.YT.Player === 'function') {
        settled = true;
        cleanup(timerId);
        resolve(window.YT);
      }
      return;
    }

    const script = document.createElement('script');
    script.src = YOUTUBE_IFRAME_API_URL;
    script.async = true;
    script.onerror = () => {
      script.remove();
      fail('Could not load YouTube player. Check your internet connection or ad blocker.', timerId);
    };
    document.head.appendChild(script);
  });

  return apiPromise;
}

/**
 * Maps official YouTube IFrame API error codes to plain-language explanations.
 */
export function describeYouTubePlayerError(code: number): {
  code: number;
  message: string;
  recoverable: boolean;
} {
  switch (code) {
    case 2:
      return {
        code,
        message: 'This YouTube video link looks invalid and cannot be played.',
        recoverable: false,
      };
    case 5:
      return {
        code,
        message: 'The video could not be played in your browser HTML5 player. Try retrying or skipping ahead.',
        recoverable: true,
      };
    case 100:
      return {
        code,
        message: 'This video was not found, deleted, or marked private on YouTube.',
        recoverable: false,
      };
    case 101:
    case 150:
      return {
        code,
        message: 'The video owner does not allow embedded playback outside YouTube.',
        recoverable: false,
      };
    case 153:
      return {
        code,
        message: 'YouTube rejected this embedded playback request. Try opening it directly on YouTube.',
        recoverable: true,
      };
    default:
      return {
        code,
        message: 'Playback failed for this video. Try retrying or skipping to the next track.',
        recoverable: true,
      };
  }
}
