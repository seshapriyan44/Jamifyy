import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Check,
  ListMusic,
  Music,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { PlaylistImportModal } from './PlaylistImportModal';
import { getReadableErrorMessage } from '../firebase/errors';
import {
  normalizeSearchQuery,
  searchYouTubeTracks,
  YouTubeSearchError,
  type YouTubeSearchErrorCode,
} from '../services/youtubeService';
import { VALIDATION_LIMITS, type YouTubeSearchResult } from '../types/jamroom';
import { validateQueueRequest } from '../utils/validation';

interface YouTubeSearchPanelProps {
  onAddYouTubeTrack: (track: YouTubeSearchResult) => Promise<void>;
  onImportYouTubePlaylist?: (tracks: YouTubeSearchResult[]) => Promise<void>;
  currentQueueCount?: number;
  onAddManualRequest: (params: {
    title: string;
    artist: string;
    externalUrl: string;
  }) => Promise<void>;
  disabled?: boolean;
}

const DEBOUNCE_MS = 450;

interface ThumbnailProps {
  src: string;
  alt: string;
}

function ResultThumbnail({ src, alt }: ThumbnailProps) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div className="w-20 sm:w-24 aspect-video rounded-[2px] bg-[#060708] border border-[#232830] flex items-center justify-center shrink-0">
        <Music className="w-4 h-4 text-[#707884]" aria-hidden="true" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-20 sm:w-24 aspect-video rounded-[2px] object-cover bg-[#060708] border border-[#232830] shrink-0"
    />
  );
}

/**
 * Functional YouTube Music search console backed by GET /api/youtube/search.
 */
export function YouTubeSearchPanel({
  onAddYouTubeTrack,
  onImportYouTubePlaylist,
  currentQueueCount = 0,
  onAddManualRequest,
  disabled = false,
}: YouTubeSearchPanelProps) {
  const [input, setInput] = useState('');
  const [results, setResults] = useState<YouTubeSearchResult[]>([]);
  const [searchedQuery, setSearchedQuery] = useState('');
  const [cachedHit, setCachedHit] = useState(false);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<{
    message: string;
    code: YouTubeSearchErrorCode;
  } | null>(null);

  const [addingVideoId, setAddingVideoId] = useState<string | null>(null);
  const [addedVideoIds, setAddedVideoIds] = useState<Record<string, boolean>>({});
  const [queueError, setQueueError] = useState<string | null>(null);

  // Preserved collapsed manual request option
  const [showManualForm, setShowManualForm] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualArtist, setManualArtist] = useState('');
  const [manualSubmitting, setManualSubmitting] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [showPlaylistModal, setShowPlaylistModal] = useState(false);

  const debounceRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastFetchedQueryRef = useRef<string>('');
  const addedTimersRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const timers = addedTimersRef.current;
    return () => {
      if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
      abortRef.current?.abort();
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const executeSearch = useCallback(async (rawQuery: string, force = false) => {
    const normalized = normalizeSearchQuery(rawQuery);
    if (normalized.length < VALIDATION_LIMITS.YOUTUBE_SEARCH_MIN) {
      abortRef.current?.abort();
      setLoading(false);
      setSearchError(null);
      setResults([]);
      setSearchedQuery('');
      setCachedHit(false);
      lastFetchedQueryRef.current = '';
      return;
    }

    const lower = normalized.toLowerCase();
    if (!force && lower === lastFetchedQueryRef.current) {
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setSearchError(null);
    setQueueError(null);

    try {
      const response = await searchYouTubeTracks(normalized, controller.signal);
      if (controller.signal.aborted) return;
      lastFetchedQueryRef.current = lower;
      setSearchedQuery(response.query);
      setCachedHit(response.cached);
      setResults(response.results);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return;
      }
      lastFetchedQueryRef.current = '';
      setResults([]);
      setSearchedQuery(normalized);
      setCachedHit(false);
      if (err instanceof YouTubeSearchError) {
        setSearchError({ message: err.message, code: err.code });
      } else {
        setSearchError({
          message: err instanceof Error ? err.message : 'YouTube search failed. Please try again.',
          code: 'UPSTREAM_ERROR',
        });
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  // Debounced auto-search as the user types
  useEffect(() => {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }

    const normalized = normalizeSearchQuery(input);
    if (normalized.length === 0) {
      abortRef.current?.abort();
      setLoading(false);
      setResults([]);
      setSearchedQuery('');
      setCachedHit(false);
      setSearchError(null);
      lastFetchedQueryRef.current = '';
      return;
    }

    if (normalized.length < VALIDATION_LIMITS.YOUTUBE_SEARCH_MIN) {
      abortRef.current?.abort();
      setLoading(false);
      setSearchError(null);
      return;
    }

    debounceRef.current = window.setTimeout(() => {
      void executeSearch(normalized);
    }, DEBOUNCE_MS);

    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
  }, [input, executeSearch]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    void executeSearch(input, true);
  };

  const handleClear = () => {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    abortRef.current?.abort();
    setInput('');
    setResults([]);
    setSearchedQuery('');
    setCachedHit(false);
    setSearchError(null);
    setQueueError(null);
    setLoading(false);
    lastFetchedQueryRef.current = '';
  };

  const handleAddTrack = async (track: YouTubeSearchResult) => {
    setQueueError(null);
    setAddingVideoId(track.videoId);
    try {
      await onAddYouTubeTrack(track);
      setAddedVideoIds((prev) => ({ ...prev, [track.videoId]: true }));
      const existingTimer = addedTimersRef.current.get(track.videoId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }
      const timer = window.setTimeout(() => {
        addedTimersRef.current.delete(track.videoId);
        setAddedVideoIds((prev) => {
          const next = { ...prev };
          delete next[track.videoId];
          return next;
        });
      }, 2400);
      addedTimersRef.current.set(track.videoId, timer);
    } catch (err) {
      setQueueError(getReadableErrorMessage(err));
    } finally {
      setAddingVideoId(null);
    }
  };

  const handleManualSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setManualError(null);
    const validationErr = validateQueueRequest(manualTitle, manualArtist);
    if (validationErr) {
      setManualError(validationErr);
      return;
    }
    setManualSubmitting(true);
    try {
      await onAddManualRequest({
        title: manualTitle.trim(),
        artist: manualArtist.trim(),
        externalUrl: '',
      });
      setManualTitle('');
      setManualArtist('');
      setShowManualForm(false);
    } catch (err) {
      setManualError(getReadableErrorMessage(err));
    } finally {
      setManualSubmitting(false);
    }
  };

  const trimmedInput = normalizeSearchQuery(input);
  const showShortHint =
    trimmedInput.length > 0 && trimmedInput.length < VALIDATION_LIMITS.YOUTUBE_SEARCH_MIN;
  const showEmptyResults =
    !loading && !searchError && searchedQuery.length >= VALIDATION_LIMITS.YOUTUBE_SEARCH_MIN && results.length === 0;

  return (
    <section
      aria-label="YouTube Music Search"
      className="space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h2 className="font-display text-lg font-medium text-[#F5F6F3] tracking-[-0.02em]">
            Add to queue
          </h2>
          <span className="font-mono text-[11px] text-[#707884]">
            YouTube search
          </span>
        </div>

        {onImportYouTubePlaylist && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => setShowPlaylistModal(true)}
            className="jamify-press min-h-[38px] sm:min-h-[32px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[2px] bg-[#15181E] hover:bg-[#1D2129] border border-[#343C47] hover:border-[#C9F23D]/70 text-xs font-medium text-[#F5F6F3] hover:text-[#C9F23D] whitespace-nowrap shrink-0 transition-colors disabled:opacity-50"
          >
            <ListMusic className="w-3.5 h-3.5 text-[#C9F23D]" aria-hidden="true" />
            Import playlist
          </button>
        )}
      </div>

      {/* Fused Recessed Console Search Bar */}
      <form
        onSubmit={handleSubmit}
        className="flex flex-col sm:flex-row bg-[#060708] border border-[#232830] focus-within:border-[#C9F23D] rounded-[2px] overflow-hidden transition-colors"
      >
        <div className="relative flex-1 min-w-0">
          <Search
            className="w-4 h-4 text-[#707884] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            maxLength={VALIDATION_LIMITS.YOUTUBE_SEARCH_MAX}
            placeholder="Find a song, artist, or album on YouTube..."
            disabled={disabled}
            aria-label="Search YouTube songs, artists, or albums"
            className="w-full min-h-[46px] sm:min-h-[44px] pl-10 pr-11 py-2.5 bg-transparent text-sm text-[#F5F6F3] placeholder:text-[#707884] outline-none disabled:opacity-50"
          />
          {input && (
            <button
              type="button"
              onClick={handleClear}
              aria-label="Clear search"
              className="absolute right-0.5 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center text-[#707884] hover:text-[#F5F6F3] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <button
          type="submit"
          disabled={disabled || loading || trimmedInput.length < VALIDATION_LIMITS.YOUTUBE_SEARCH_MIN}
          className="jamify-press min-h-[46px] sm:min-h-[44px] inline-flex items-center justify-center gap-2 py-2 px-6 border-t sm:border-t-0 sm:border-l border-[#232830] bg-[#C9F23D] hover:bg-[#D7F766] text-[#060708] text-xs font-semibold whitespace-nowrap shrink-0 disabled:bg-[#101216] disabled:text-[#707884] disabled:cursor-not-allowed"
        >
          <Search className="w-3.5 h-3.5" />
          {loading ? 'Searching...' : 'Search'}
        </button>
      </form>

      {/* Hint for short query */}
      {showShortHint && (
        <p className="text-xs text-[#A1A9B3]">
          Type at least {VALIDATION_LIMITS.YOUTUBE_SEARCH_MIN} characters to search YouTube.
        </p>
      )}

      {/* Queue write error */}
      {queueError && (
        <p role="alert" className="text-xs text-[#F87171]">
          {queueError}
        </p>
      )}

      {/* Loading skeleton */}
      {loading && (
        <div className="divide-y divide-[#232830]" aria-label="Searching YouTube" aria-busy="true">
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className="flex items-center gap-3 py-3 animate-pulse"
            >
              <div className="w-20 sm:w-24 aspect-video rounded-[2px] bg-[#15181E] shrink-0" />
              <div className="flex-1 min-w-0 space-y-2">
                <div className="h-3.5 w-3/4 rounded-[2px] bg-[#15181E]" />
                <div className="h-3 w-1/2 rounded-[2px] bg-[#15181E]" />
              </div>
              <div className="h-8 w-20 rounded-[2px] bg-[#15181E] shrink-0" />
            </div>
          ))}
        </div>
      )}

      {/* Search error states */}
      {!loading && searchError && (
        <div
          role="alert"
          className="rounded-[2px] bg-[#17130D] border border-[#554220] p-4 flex items-start gap-3"
        >
          <AlertCircle className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-2">
            <p className="font-display text-sm font-medium text-[#F5F6F3]">
              {searchError.code === 'API_KEY_MISSING'
                ? 'YouTube search not configured yet'
                : searchError.code === 'QUOTA_EXCEEDED'
                  ? 'Search quota reached'
                  : 'Unable to search YouTube'}
            </p>
            <p className="text-xs text-[#A1A9B3] leading-relaxed">
              {searchError.message}
            </p>
            {searchError.code !== 'API_KEY_MISSING' && searchError.code !== 'INVALID_QUERY' && (
              <button
                type="button"
                onClick={() => void executeSearch(input, true)}
                className="jamify-press min-h-[40px] sm:min-h-[34px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[2px] bg-[#15181E] hover:bg-[#1D2129] border border-[#343C47] text-xs font-medium text-[#F5F6F3] whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry search
              </button>
            )}
          </div>
        </div>
      )}

      {/* Empty results */}
      {showEmptyResults && (
        <div className="py-8 px-4 text-center bg-[#060708] border border-[#232830] rounded-[2px] space-y-1.5">
          <p className="font-display text-sm font-medium text-[#F5F6F3]">No results found</p>
          <p className="text-xs text-[#A1A9B3]">
            No embeddable YouTube videos matched &ldquo;{searchedQuery}&rdquo;. Try another title or artist.
          </p>
        </div>
      )}

      {/* Results ledger */}
      {!loading && !searchError && results.length > 0 && (
        <div className="space-y-1">
          <div className="flex items-baseline justify-between gap-2 pb-2 text-xs text-[#707884]">
            <span>
              <span className="font-mono tabular-nums text-[#F5F6F3]">{results.length}</span>{' '}
              {results.length === 1 ? 'result' : 'results'} for &ldquo;{searchedQuery}&rdquo;
            </span>
            {cachedHit && <span className="font-mono text-[11px]">Cached</span>}
          </div>

          <ul className="divide-y divide-[#232830] border-y border-[#232830]">
            {results.map((track, idx) => {
              const isAdding = addingVideoId === track.videoId;
              const isAdded = Boolean(addedVideoIds[track.videoId]);

              return (
                <li
                  key={track.videoId}
                  style={{ animationDelay: `${Math.min(idx, 6) * 32}ms` }}
                  className="jamify-row-in flex items-center gap-3 py-3 hover:bg-[#101216] -mx-2 px-2 rounded-[2px] transition-colors"
                >
                  <ResultThumbnail src={track.thumbnailUrl} alt={track.title} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-[#F5F6F3] line-clamp-2 sm:truncate">
                      {track.title}
                    </p>
                    <p className="text-xs text-[#A1A9B3] truncate mt-0.5">
                      {track.channelTitle || 'YouTube'}
                      {track.durationText ? (
                        <>
                          <span className="text-[#343C47] mx-1.5" aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums text-[#707884]">
                            {track.durationText}
                          </span>
                        </>
                      ) : null}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={disabled || isAdding}
                    onClick={() => void handleAddTrack(track)}
                    className={`jamify-press min-h-[42px] sm:min-h-[34px] inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-[2px] text-xs font-semibold whitespace-nowrap shrink-0 disabled:opacity-50 ${
                      isAdded
                        ? 'bg-[#C9F23D]/12 border border-[#C9F23D]/55 text-[#C9F23D]'
                        : 'bg-[#060708] hover:bg-[#C9F23D] border border-[#343C47] hover:border-[#C9F23D] text-[#F5F6F3] hover:text-[#060708]'
                    }`}
                  >
                    {isAdded ? (
                      <>
                        <Check className="w-3.5 h-3.5 jamify-pop" />
                        Added
                      </>
                    ) : (
                      <>
                        <Plus className="w-3.5 h-3.5" />
                        {isAdding ? 'Adding' : 'Add'}
                      </>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Idle guidance + optional manual request disclosure */}
      {!loading && !searchError && !searchedQuery && !showShortHint && (
        <p className="text-xs text-[#707884]">
          Tracks you add appear instantly in everyone&apos;s shared queue and play through the host-synced YouTube player.
        </p>
      )}

      <div className="pt-3 border-t border-[#232830]">
        <button
          type="button"
          onClick={() => {
            setShowManualForm((prev) => !prev);
            setManualError(null);
          }}
          className="min-h-[36px] text-xs font-medium text-[#A1A9B3] hover:text-[#F5F6F3] transition-colors whitespace-nowrap"
        >
          {showManualForm ? 'Hide manual request form' : '+ Add a manual text request instead'}
        </button>

        {showManualForm && (
          <form onSubmit={handleManualSubmit} className="jamify-panel-in mt-3 space-y-3 bg-[#060708] border border-[#232830] rounded-[2px] p-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <input
                type="text"
                value={manualTitle}
                onChange={(e) => {
                  setManualTitle(e.target.value);
                  if (manualError) setManualError(null);
                }}
                maxLength={VALIDATION_LIMITS.QUEUE_TITLE_MAX}
                placeholder="Song title"
                disabled={disabled || manualSubmitting}
                className="w-full min-h-[44px] sm:min-h-[38px] px-0 py-2 bg-transparent border-0 border-b border-[#343C47] focus:border-[#C9F23D] text-sm text-[#F5F6F3] placeholder:text-[#707884] outline-none transition-colors"
              />
              <input
                type="text"
                value={manualArtist}
                onChange={(e) => setManualArtist(e.target.value)}
                maxLength={VALIDATION_LIMITS.QUEUE_ARTIST_MAX}
                placeholder="Artist (optional)"
                disabled={disabled || manualSubmitting}
                className="w-full min-h-[44px] sm:min-h-[38px] px-0 py-2 bg-transparent border-0 border-b border-[#343C47] focus:border-[#C9F23D] text-sm text-[#F5F6F3] placeholder:text-[#707884] outline-none transition-colors"
              />
            </div>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={disabled || manualSubmitting || !manualTitle.trim()}
                className="jamify-press min-h-[42px] sm:min-h-[36px] inline-flex items-center gap-1.5 px-4 py-2 rounded-[2px] bg-[#15181E] hover:bg-[#1D2129] border border-[#343C47] text-xs font-medium text-[#F5F6F3] whitespace-nowrap disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" />
                {manualSubmitting ? 'Adding...' : 'Add request'}
              </button>
              <span className="text-xs text-[#707884]">
                Saved as pending YouTube match
              </span>
            </div>
            {manualError && (
              <p role="alert" className="text-xs text-[#F87171]">
                {manualError}
              </p>
            )}
          </form>
        )}
      </div>

      {onImportYouTubePlaylist && (
        <PlaylistImportModal
          isOpen={showPlaylistModal}
          currentQueueCount={currentQueueCount}
          disabled={disabled}
          onClose={() => setShowPlaylistModal(false)}
          onImportTracks={onImportYouTubePlaylist}
        />
      )}
    </section>
  );
}
