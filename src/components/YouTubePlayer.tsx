import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { AlertCircle, ExternalLink, Loader2, RefreshCw, SkipForward } from 'lucide-react';
import {
  describeYouTubePlayerError,
  loadYouTubeIframeAPI,
  type YTPlayerInstance,
} from '../utils/youtubeIframeApi';
import type { PlaybackStatus } from '../types/jamroom';
import { SYNC_CONSTANTS } from '../utils/playbackSync';

export interface YouTubePlayerErrorInfo {
  code: number | null;
  message: string;
  recoverable: boolean;
}

export type PlaybackTriggerSource = 'auto' | 'gesture';

export interface YouTubePlayerHandle {
  play: (source?: PlaybackTriggerSource) => void;
  pause: () => void;
  seekTo: (seconds: number, source?: PlaybackTriggerSource) => void;
  loadVideo: (
    videoId: string,
    autoPlay?: boolean,
    startSeconds?: number,
    source?: PlaybackTriggerSource,
  ) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number | null;
  isMuted: () => boolean;
  unMute: () => void;
  isReady: () => boolean;
  isIframeMounted: () => boolean;
  reloadCurrent: (options?: {
    autoPlay?: boolean;
    startSeconds?: number;
    source?: PlaybackTriggerSource;
  }) => void;
}

function logPlayerLifecycle(event: string, details: Record<string, unknown>) {
  if (import.meta.env.DEV) {
    console.info('[Jamify lifecycle]', event, details);
  }
}

interface YouTubePlayerProps {
  videoId: string;
  title: string;
  autoPlay?: boolean;
  startSeconds?: number;
  onReady?: () => void;
  onStateChange?: (status: PlaybackStatus, currentTime: number, duration: number) => void;
  onProgress?: (currentTime: number, duration: number) => void;
  onEnded?: (videoId: string) => void;
  onError?: (error: YouTubePlayerErrorInfo) => void;
  onMutedChange?: (muted: boolean) => void;
  onAutoplayBlocked?: () => void;
  onSkipNext?: () => void;
  canSkipNext?: boolean;
}

/**
 * Reusable official YouTube IFrame Player component.
 *
 * - Keeps exactly one YT.Player instance per mount and switches tracks via loadVideoById / cueVideoById.
 * - Mounts YouTube's iframe inside a dedicated imperative child element so React never fights iframe replacement.
 * - Leaves native YouTube controls fully visible and unobstructed.
 * - Polls progress only while actively playing and respects tab visibility changes.
 */
export const YouTubePlayer = forwardRef<YouTubePlayerHandle, YouTubePlayerProps>(
  function YouTubePlayer(
    {
      videoId,
      title,
      autoPlay = false,
      startSeconds = 0,
      onReady,
      onStateChange,
      onProgress,
      onEnded,
      onError,
      onMutedChange,
      onAutoplayBlocked,
      onSkipNext,
      canSkipNext = false,
    },
    ref,
  ) {
    const hostContainerRef = useRef<HTMLDivElement | null>(null);
    const playerRef = useRef<YTPlayerInstance | null>(null);
    const playerReadyRef = useRef(false);
    const loadedVideoIdRef = useRef<string>('');
    const pollTimerRef = useRef<number | null>(null);
    const autoplayTimerRef = useRef<number | null>(null);
    const lastMutedRef = useRef<boolean | null>(null);
    const latestVideoIdRef = useRef(videoId);
    const latestAutoPlayRef = useRef(autoPlay);
    const latestStartSecondsRef = useRef(startSeconds);

    // Store latest callbacks in refs so YT.Player event handlers never read stale closures
    const callbacksRef = useRef({
      onReady,
      onStateChange,
      onProgress,
      onEnded,
      onError,
      onMutedChange,
      onAutoplayBlocked,
    });
    callbacksRef.current = {
      onReady,
      onStateChange,
      onProgress,
      onEnded,
      onError,
      onMutedChange,
      onAutoplayBlocked,
    };
    latestVideoIdRef.current = videoId;
    latestAutoPlayRef.current = autoPlay;
    latestStartSecondsRef.current = startSeconds;

    const [apiLoading, setApiLoading] = useState(true);
    const [playerError, setPlayerError] = useState<YouTubePlayerErrorInfo | null>(null);
    const [retryNonce, setRetryNonce] = useState(0);

    const stopPolling = useCallback(() => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    }, []);

    const clearAutoplayTimer = useCallback(() => {
      if (autoplayTimerRef.current !== null) {
        window.clearTimeout(autoplayTimerRef.current);
        autoplayTimerRef.current = null;
      }
    }, []);

    const reportMutedIfChanged = useCallback(() => {
      const player = playerRef.current;
      if (!player || !playerReadyRef.current || typeof player.isMuted !== 'function') return;
      try {
        const muted = Boolean(player.isMuted());
        if (muted !== lastMutedRef.current) {
          lastMutedRef.current = muted;
          callbacksRef.current.onMutedChange?.(muted);
        }
      } catch {
        // Ignore transient iframe state errors
      }
    }, []);

    const isIframeMounted = useCallback(
      () => Boolean(hostContainerRef.current?.querySelector('iframe')),
      [],
    );

    const scheduleAutoplayDetection = useCallback(
      (source: PlaybackTriggerSource = 'auto') => {
        clearAutoplayTimer();
        autoplayTimerRef.current = window.setTimeout(() => {
          if (document.hidden) return;
          const player = playerRef.current;
          if (!player || !playerReadyRef.current) {
            logPlayerLifecycle('autoplay-block check', {
              source,
              blocked: true,
              state: null,
              iframeMounted: isIframeMounted(),
            });
            callbacksRef.current.onAutoplayBlocked?.();
            return;
          }
          let state: number | null = null;
          try {
            state = player.getPlayerState();
          } catch {
            state = null;
          }
          // UNSTARTED (-1), PAUSED (2), CUED (5), or null after playVideo indicates resume was blocked
          const blocked = state === -1 || state === 2 || state === 5 || state === null;
          logPlayerLifecycle('autoplay-block check', {
            source,
            blocked,
            state,
            iframeMounted: isIframeMounted(),
          });
          if (blocked) {
            callbacksRef.current.onAutoplayBlocked?.();
          }
        }, SYNC_CONSTANTS.AUTOPLAY_DETECT_MS);
      },
      [clearAutoplayTimer, isIframeMounted],
    );

    const readTimes = useCallback(() => {
      const player = playerRef.current;
      if (!player || !playerReadyRef.current) {
        return { currentTime: 0, duration: 0 };
      }
      try {
        const currentTime = Number(player.getCurrentTime()) || 0;
        const duration = Number(player.getDuration()) || 0;
        return {
          currentTime: currentTime >= 0 ? currentTime : 0,
          duration: duration >= 0 ? duration : 0,
        };
      } catch {
        return { currentTime: 0, duration: 0 };
      }
    }, []);

    const startPolling = useCallback(() => {
      stopPolling();
      pollTimerRef.current = window.setInterval(() => {
        if (document.hidden) return;
        const { currentTime, duration } = readTimes();
        callbacksRef.current.onProgress?.(currentTime, duration);
        reportMutedIfChanged();
      }, 500);
    }, [readTimes, reportMutedIfChanged, stopPolling]);

    const loadVideoIntoExistingPlayer = useCallback(
      (
        targetVideoId: string,
        shouldAutoPlay: boolean,
        seekStart: number,
        source: PlaybackTriggerSource = 'auto',
      ) => {
        const player = playerRef.current;
        if (!player || !playerReadyRef.current || !targetVideoId) return;

        setPlayerError(null);
        clearAutoplayTimer();
        loadedVideoIdRef.current = targetVideoId;
        const safeStart = Number.isFinite(seekStart) && seekStart > 0 ? Math.floor(seekStart) : 0;

        try {
          if (shouldAutoPlay) {
            logPlayerLifecycle('loadVideoById', {
              mode: source,
              autoPlay: true,
              startSeconds: safeStart,
              iframeMounted: isIframeMounted(),
            });
            player.loadVideoById({ videoId: targetVideoId, startSeconds: safeStart });
            scheduleAutoplayDetection(source);
          } else {
            logPlayerLifecycle('cueVideoById', {
              mode: source,
              autoPlay: false,
              startSeconds: safeStart,
              iframeMounted: isIframeMounted(),
            });
            player.cueVideoById({ videoId: targetVideoId, startSeconds: safeStart });
          }
          callbacksRef.current.onStateChange?.('loading', safeStart, 0);
        } catch {
          const info: YouTubePlayerErrorInfo = {
            code: null,
            message: 'Could not load this video into the YouTube player.',
            recoverable: true,
          };
          setPlayerError(info);
          callbacksRef.current.onError?.(info);
        }
      },
      [clearAutoplayTimer, isIframeMounted, scheduleAutoplayDetection],
    );

    useImperativeHandle(
      ref,
      () => ({
        play: (source: PlaybackTriggerSource = 'auto') => {
          const player = playerRef.current;
          if (!player || !playerReadyRef.current) return;
          let stateBefore: number | null = null;
          try {
            stateBefore = player.getPlayerState();
          } catch {
            stateBefore = null;
          }
          logPlayerLifecycle('playVideo', {
            mode: source,
            stateBefore,
            iframeMounted: isIframeMounted(),
          });
          try {
            player.playVideo();
            scheduleAutoplayDetection(source);
          } catch {
            // Ignore transient iframe readiness errors
          }
        },
        pause: () => {
          const player = playerRef.current;
          if (!player || !playerReadyRef.current) return;
          clearAutoplayTimer();
          try {
            player.pauseVideo();
          } catch {
            // Ignore transient iframe readiness errors
          }
        },
        seekTo: (seconds: number, source: PlaybackTriggerSource = 'auto') => {
          const player = playerRef.current;
          if (!player || !playerReadyRef.current) return;
          clearAutoplayTimer();
          const clamped = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
          logPlayerLifecycle('seekTo', {
            mode: source,
            seconds: Math.round(clamped),
            iframeMounted: isIframeMounted(),
          });
          try {
            player.seekTo(clamped, true);
            const { duration } = readTimes();
            callbacksRef.current.onProgress?.(clamped, duration);
          } catch {
            // Ignore transient seek errors
          }
        },
        loadVideo: (
          targetVideoId: string,
          shouldAutoPlay = true,
          seekStart = 0,
          source: PlaybackTriggerSource = 'auto',
        ) => {
          if (!targetVideoId) return;
          loadVideoIntoExistingPlayer(targetVideoId, shouldAutoPlay, seekStart, source);
        },
        getCurrentTime: () => readTimes().currentTime,
        getDuration: () => readTimes().duration,
        getPlayerState: () => {
          const player = playerRef.current;
          if (!player || !playerReadyRef.current) return null;
          try {
            return player.getPlayerState();
          } catch {
            return null;
          }
        },
        isMuted: () => {
          const player = playerRef.current;
          if (!player || !playerReadyRef.current || typeof player.isMuted !== 'function') {
            return false;
          }
          try {
            return Boolean(player.isMuted());
          } catch {
            return false;
          }
        },
        unMute: () => {
          const player = playerRef.current;
          if (!player || !playerReadyRef.current || typeof player.unMute !== 'function') return;
          try {
            player.unMute();
            lastMutedRef.current = false;
            callbacksRef.current.onMutedChange?.(false);
          } catch {
            // Ignore transient errors
          }
        },
        isReady: () => playerReadyRef.current && playerRef.current !== null,
        isIframeMounted,
        reloadCurrent: (options) => {
          const source = options?.source ?? 'auto';
          const autoPlayNext = options?.autoPlay ?? latestAutoPlayRef.current;
          const startNext = options?.startSeconds ?? latestStartSecondsRef.current;
          const mounted = isIframeMounted();
          let currentState: number | null = null;
          try {
            currentState =
              playerRef.current && playerReadyRef.current
                ? playerRef.current.getPlayerState()
                : null;
          } catch {
            currentState = null;
          }

          if (playerRef.current && playerReadyRef.current && mounted && currentState !== null) {
            loadVideoIntoExistingPlayer(latestVideoIdRef.current, autoPlayNext, startNext, source);
          } else {
            logPlayerLifecycle('player reload', {
              mode: source,
              iframeMounted: mounted,
              ready: playerReadyRef.current,
              state: currentState,
              startSeconds: Math.round(startNext),
            });
            latestAutoPlayRef.current = autoPlayNext;
            latestStartSecondsRef.current = startNext;
            setRetryNonce((n) => n + 1);
          }
        },
      }),
      [
        clearAutoplayTimer,
        isIframeMounted,
        loadVideoIntoExistingPlayer,
        readTimes,
        scheduleAutoplayDetection,
      ],
    );

    // Initialize the single YT.Player instance on mount (or manual retry after API load failure)
    useEffect(() => {
      let cancelled = false;
      setApiLoading(true);
      setPlayerError(null);
      playerReadyRef.current = false;

      const mountPlayer = async () => {
        try {
          const YT = await loadYouTubeIframeAPI();
          if (cancelled || !hostContainerRef.current) return;

          // Imperative child element isolates YouTube's iframe replacement from React reconciliation
          hostContainerRef.current.innerHTML = '';
          const targetNode = document.createElement('div');
          targetNode.className = 'w-full h-full';
          hostContainerRef.current.appendChild(targetNode);

          const initialVideoId = latestVideoIdRef.current;
          const initialAutoPlay = latestAutoPlayRef.current;
          const initialStart = Math.max(0, Math.floor(latestStartSecondsRef.current || 0));
          loadedVideoIdRef.current = initialVideoId;

          const player = new YT.Player(targetNode, {
            width: '100%',
            height: '100%',
            videoId: initialVideoId,
            playerVars: {
              autoplay: initialAutoPlay ? 1 : 0,
              controls: 1,
              enablejsapi: 1,
              playsinline: 1,
              rel: 0,
              modestbranding: 1,
              origin: window.location.origin,
              ...(initialStart > 0 ? { start: initialStart } : {}),
            },
            events: {
              onReady: () => {
                if (cancelled) return;
                playerReadyRef.current = true;
                setApiLoading(false);
                let initialState: number | null = null;
                try {
                  initialState = player.getPlayerState();
                } catch {
                  initialState = null;
                }
                logPlayerLifecycle('player ready', {
                  iframeMounted: isIframeMounted(),
                  state: initialState,
                  autoPlay: latestAutoPlayRef.current,
                });
                callbacksRef.current.onReady?.();

                const { currentTime, duration } = readTimes();
                callbacksRef.current.onProgress?.(currentTime, duration);
                reportMutedIfChanged();

                // If videoId changed while the API script was still loading, load the latest one now
                if (latestVideoIdRef.current && latestVideoIdRef.current !== loadedVideoIdRef.current) {
                  loadVideoIntoExistingPlayer(
                    latestVideoIdRef.current,
                    latestAutoPlayRef.current,
                    latestStartSecondsRef.current,
                    'auto',
                  );
                } else if (latestAutoPlayRef.current) {
                  try {
                    logPlayerLifecycle('playVideo', {
                      mode: 'auto',
                      stateBefore: initialState,
                      iframeMounted: isIframeMounted(),
                    });
                    player.playVideo();
                    scheduleAutoplayDetection('auto');
                  } catch {
                    // Mobile browsers may require a manual tap - native controls remain usable
                    callbacksRef.current.onAutoplayBlocked?.();
                  }
                }
              },
              onStateChange: (event) => {
                if (cancelled) return;
                const { currentTime, duration } = readTimes();
                const state = event.data;

                if (state === YT.PlayerState.PLAYING) {
                  clearAutoplayTimer();
                  setPlayerError(null);
                  startPolling();
                  reportMutedIfChanged();
                  callbacksRef.current.onProgress?.(currentTime, duration);
                  callbacksRef.current.onStateChange?.('playing', currentTime, duration);
                } else if (state === YT.PlayerState.PAUSED) {
                  clearAutoplayTimer();
                  stopPolling();
                  callbacksRef.current.onProgress?.(currentTime, duration);
                  callbacksRef.current.onStateChange?.('paused', currentTime, duration);
                } else if (state === YT.PlayerState.BUFFERING) {
                  clearAutoplayTimer();
                  callbacksRef.current.onStateChange?.('buffering', currentTime, duration);
                } else if (state === YT.PlayerState.ENDED) {
                  clearAutoplayTimer();
                  stopPolling();
                  callbacksRef.current.onProgress?.(duration || currentTime, duration);
                  callbacksRef.current.onStateChange?.('ended', duration || currentTime, duration);
                  callbacksRef.current.onEnded?.(loadedVideoIdRef.current || latestVideoIdRef.current);
                } else if (state === YT.PlayerState.CUED) {
                  stopPolling();
                  callbacksRef.current.onProgress?.(currentTime, duration);
                  callbacksRef.current.onStateChange?.('paused', currentTime, duration);
                }
              },
              onError: (event) => {
                if (cancelled) return;
                clearAutoplayTimer();
                stopPolling();
                const mapped = describeYouTubePlayerError(Number(event.data));
                setPlayerError(mapped);
                callbacksRef.current.onError?.(mapped);
              },
            },
          });

          playerRef.current = player;
        } catch (err) {
          if (cancelled) return;
          setApiLoading(false);
          const info: YouTubePlayerErrorInfo = {
            code: null,
            message:
              err instanceof Error
                ? err.message
                : 'Could not load the YouTube player. Check your internet connection.',
            recoverable: true,
          };
          setPlayerError(info);
          callbacksRef.current.onError?.(info);
        }
      };

      void mountPlayer();

      return () => {
        cancelled = true;
        clearAutoplayTimer();
        stopPolling();
        playerReadyRef.current = false;
        const player = playerRef.current;
        playerRef.current = null;
        if (player) {
          logPlayerLifecycle('player destroyed', { iframeMounted: isIframeMounted() });
          try {
            player.destroy();
          } catch {
            // Ignore cleanup errors if iframe was already detached
          }
        }
        if (hostContainerRef.current) {
          hostContainerRef.current.innerHTML = '';
        }
      };
    }, [
      clearAutoplayTimer,
      isIframeMounted,
      loadVideoIntoExistingPlayer,
      readTimes,
      reportMutedIfChanged,
      retryNonce,
      scheduleAutoplayDetection,
      startPolling,
      stopPolling,
    ]);

    // Switch tracks smoothly without recreating the iframe player instance
    useEffect(() => {
      if (!playerReadyRef.current || !playerRef.current) return;
      if (!videoId || videoId === loadedVideoIdRef.current) return;
      loadVideoIntoExistingPlayer(videoId, autoPlay, startSeconds);
    }, [autoPlay, loadVideoIntoExistingPlayer, startSeconds, videoId]);

    // Refresh progress & mute state promptly when returning from lock screen, tab switch, or bfcache
    useEffect(() => {
      const refreshOnForeground = () => {
        if (document.hidden || !playerReadyRef.current) return;
        const { currentTime, duration } = readTimes();
        callbacksRef.current.onProgress?.(currentTime, duration);
        reportMutedIfChanged();
      };
      const handleVisibilityChange = () => {
        if (!document.hidden) {
          refreshOnForeground();
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);
      window.addEventListener('pageshow', refreshOnForeground);
      document.addEventListener('resume', refreshOnForeground);
      return () => {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        window.removeEventListener('pageshow', refreshOnForeground);
        document.removeEventListener('resume', refreshOnForeground);
      };
    }, [readTimes, reportMutedIfChanged]);

    const handleRetry = () => {
      if (playerRef.current && playerReadyRef.current && isIframeMounted()) {
        loadVideoIntoExistingPlayer(videoId, true, 0, 'gesture');
      } else {
        setRetryNonce((n) => n + 1);
      }
    };

    const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

    return (
      <div className="relative w-full aspect-video rounded-[2px] overflow-hidden bg-[#060708] border border-[#232830]">
        {/* Official YouTube iframe mounts inside this dedicated node (never obscured when healthy) */}
        <div
          ref={hostContainerRef}
          aria-label={`YouTube player for ${title}`}
          className="w-full h-full"
        />

        {/* Loading indicator only while the official IFrame API initializes */}
        {apiLoading && !playerError && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[#060708]/95 text-center px-4">
            <Loader2 className="w-6 h-6 text-[#C9F23D] animate-spin" aria-hidden="true" />
            <p className="text-xs text-[#A1A9B3]">Loading official YouTube player...</p>
          </div>
        )}

        {/* Clear recovery overlay only when video playback or API loading genuinely fails */}
        {playerError && (
          <div
            role="alert"
            className="absolute inset-0 flex flex-col items-center justify-center gap-3.5 bg-[#060708]/95 p-5 text-center"
          >
            <AlertCircle className="w-7 h-7 text-[#F87171]" aria-hidden="true" />
            <div className="space-y-1 max-w-md">
              <p className="font-display text-sm font-medium text-[#F5F6F3]">Unable to play this video</p>
              <p className="text-xs text-[#A1A9B3] leading-relaxed">{playerError.message}</p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {playerError.recoverable && (
                <button
                  type="button"
                  onClick={handleRetry}
                  className="jamify-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[2px] bg-[#C9F23D] hover:bg-[#D7F766] text-[#060708] text-xs font-semibold whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retry
                </button>
              )}
              {canSkipNext && onSkipNext && (
                <button
                  type="button"
                  onClick={onSkipNext}
                  className="jamify-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[2px] bg-[#15181E] hover:bg-[#1D2129] border border-[#343C47] text-[#F5F6F3] text-xs font-medium whitespace-nowrap"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                  Skip to next
                </button>
              )}
              <a
                href={watchUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="jamify-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[2px] bg-[#15181E] hover:bg-[#1D2129] border border-[#232830] text-[#A1A9B3] hover:text-[#F5F6F3] text-xs font-medium whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open on YouTube
              </a>
            </div>
          </div>
        )}
      </div>
    );
  },
);
