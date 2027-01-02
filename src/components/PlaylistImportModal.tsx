import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Ban,
  Check,
  ListMusic,
  Loader2,
  Lock,
  Music,
  Trash2,
  X,
} from 'lucide-react';
import { getReadableErrorMessage } from '../firebase/errors';
import {
  extractYouTubePlaylistId,
  fetchYouTubePlaylist,
  toYouTubeSearchResult,
  YouTubePlaylistError,
} from '../services/playlistService';
import {
  VALIDATION_LIMITS,
  type YouTubePlaylistResponse,
  type YouTubePlaylistTrack,
  type YouTubePlaylistTrackStatus,
  type YouTubeSearchResult,
} from '../types/jamroom';
import { BrandLogo } from './BrandLogo';

interface PlaylistImportModalProps {
  isOpen: boolean;
  currentQueueCount: number;
  disabled?: boolean;
  onClose: () => void;
  onImportTracks: (tracks: YouTubeSearchResult[]) => Promise<void>;
}

function PlaylistThumb({
  src,
  alt,
  size = 'track',
}: {
  src: string;
  alt: string;
  size?: 'header' | 'track';
}) {
  const [failed, setFailed] = useState(false);

  const dims =
    size === 'header'
      ? 'w-20 sm:w-28 aspect-video'
      : 'w-14 sm:w-16 aspect-video';

  if (!src || failed) {
    return (
      <div
        className={`${dims} rounded-[2px] bg-[#060708] border border-[#232830] flex items-center justify-center shrink-0`}
      >
        {size === 'header' ? (
          <ListMusic className="w-5 h-5 text-[#707884]" aria-hidden="true" />
        ) : (
          <Music className="w-3.5 h-3.5 text-[#707884]" aria-hidden="true" />
        )}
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
      className={`${dims} rounded-[2px] object-cover bg-[#060708] border border-[#232830] shrink-0`}
    />
  );
}

function AvailabilityBadge({ status }: { status: YouTubePlaylistTrackStatus }) {
  if (status === 'playable') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] bg-[#C9F23D]/10 border border-[#C9F23D]/35 font-mono text-[10px] uppercase tracking-[0.06em] text-[#C9F23D] whitespace-nowrap shrink-0">
        Playable
      </span>
    );
  }

  if (status === 'non_embeddable') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] bg-[#261E12] border border-[#554220] font-mono text-[10px] uppercase tracking-[0.06em] text-[#FBBF24] whitespace-nowrap shrink-0">
        <Ban className="w-2.5 h-2.5" aria-hidden="true" />
        No embed
      </span>
    );
  }

  if (status === 'private') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] bg-[#1A151B] border border-[#443347] font-mono text-[10px] uppercase tracking-[0.06em] text-[#C4A6C9] whitespace-nowrap shrink-0">
        <Lock className="w-2.5 h-2.5" aria-hidden="true" />
        Private
      </span>
    );
  }

  if (status === 'deleted') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] bg-[#201212] border border-[#5A2A2A] font-mono text-[10px] uppercase tracking-[0.06em] text-[#F87171] whitespace-nowrap shrink-0">
        <Trash2 className="w-2.5 h-2.5" aria-hidden="true" />
        Deleted
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] bg-[#181B21] border border-[#343C47] font-mono text-[10px] uppercase tracking-[0.06em] text-[#A1A9B3] whitespace-nowrap shrink-0">
      Unavailable
    </span>
  );
}

/**
 * Modal for importing playable tracks from a public or unlisted YouTube playlist
 * into Jamify's existing shared room queue.
 */
export function PlaylistImportModal({
  isOpen,
  currentQueueCount,
  disabled = false,
  onClose,
  onImportTracks,
}: PlaylistImportModalProps) {
  const [rendered, setRendered] = useState(isOpen);
  const [isClosing, setIsClosing] = useState(false);

  const [urlInput, setUrlInput] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [loadingPlaylist, setLoadingPlaylist] = useState(false);
  const [playlistData, setPlaylistData] = useState<YouTubePlaylistResponse | null>(null);
  const [selectedPositions, setSelectedPositions] = useState<Set<number>>(() => new Set());
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const importingRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);

  const remainingCapacity = Math.max(0, VALIDATION_LIMITS.QUEUE_MAX_ITEMS - currentQueueCount);

  useEffect(() => {
    if (isOpen) {
      setRendered(true);
      setIsClosing(false);
      const focusTimer = window.setTimeout(() => {
        inputRef.current?.focus();
      }, 60);
      return () => window.clearTimeout(focusTimer);
    }
    if (!rendered) return;
    setIsClosing(true);
    const timer = window.setTimeout(() => {
      setRendered(false);
      setIsClosing(false);
      // Reset transient status when closed
      abortRef.current?.abort();
      setValidationError(null);
      setFetchError(null);
      setImportError(null);
      setImportSuccess(null);
      setLoadingPlaylist(false);
      setImporting(false);
      importingRef.current = false;
    }, 150);
    return () => window.clearTimeout(timer);
  }, [isOpen, rendered]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !importing) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, importing, onClose]);

  const playableTracks = useMemo<YouTubePlaylistTrack[]>(() => {
    if (!playlistData) return [];
    return playlistData.tracks.filter((track) => track.availability === 'playable' && Boolean(track.videoId));
  }, [playlistData]);

  // Preserve original playlist order strictly when preparing the batch
  const selectedTracksOrdered = useMemo<YouTubePlaylistTrack[]>(() => {
    if (!playlistData) return [];
    return playlistData.tracks.filter(
      (track) =>
        track.availability === 'playable' &&
        Boolean(track.videoId) &&
        selectedPositions.has(track.position),
    );
  }, [playlistData, selectedPositions]);

  const selectedCount = selectedTracksOrdered.length;
  const exceedsCapacity = selectedCount > remainingCapacity;
  const excessCount = Math.max(0, selectedCount - remainingCapacity);

  const handleFetchPlaylist = async (event: FormEvent) => {
    event.preventDefault();
    if (loadingPlaylist || importing) return;

    setImportError(null);
    setImportSuccess(null);
    setFetchError(null);

    const parsed = extractYouTubePlaylistId(urlInput);
    if (!parsed.playlistId) {
      setValidationError(parsed.error || 'Enter a valid YouTube playlist URL or playlist ID.');
      return;
    }

    setValidationError(null);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoadingPlaylist(true);

    try {
      const response = await fetchYouTubePlaylist(urlInput, controller.signal);
      if (controller.signal.aborted) return;

      setPlaylistData(response);
      // Pre-select playable tracks up to the current remaining queue capacity
      // so users are never surprised by an immediate over-capacity error.
      const initialSelection = new Set<number>();
      let count = 0;
      for (const track of response.tracks) {
        if (track.availability === 'playable' && track.videoId) {
          if (count < remainingCapacity) {
            initialSelection.add(track.position);
            count += 1;
          }
        }
      }
      setSelectedPositions(initialSelection);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return;
      }
      setPlaylistData(null);
      setSelectedPositions(new Set());
      if (err instanceof YouTubePlaylistError) {
        setFetchError(err.message);
      } else {
        setFetchError(
          err instanceof Error ? err.message : 'Could not load this YouTube playlist right now.',
        );
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoadingPlaylist(false);
      }
    }
  };

  const toggleTrackSelection = (track: YouTubePlaylistTrack) => {
    if (track.availability !== 'playable' || !track.videoId || importing) return;
    setImportError(null);
    setSelectedPositions((prev) => {
      const next = new Set(prev);
      if (next.has(track.position)) {
        next.delete(track.position);
      } else {
        next.add(track.position);
      }
      return next;
    });
  };

  const handleSelectAllPlayable = () => {
    if (importing) return;
    setImportError(null);
    setSelectedPositions(new Set(playableTracks.map((t) => t.position)));
  };

  const handleSelectFitting = () => {
    if (importing || remainingCapacity <= 0) return;
    setImportError(null);
    setSelectedPositions(
      new Set(playableTracks.slice(0, remainingCapacity).map((t) => t.position)),
    );
  };

  const handleDeselectAll = () => {
    if (importing) return;
    setImportError(null);
    setSelectedPositions(new Set());
  };

  const handleImportSubmit = async () => {
    if (
      importingRef.current ||
      disabled ||
      !playlistData ||
      selectedCount === 0 ||
      exceedsCapacity
    ) {
      return;
    }

    importingRef.current = true;
    setImporting(true);
    setImportError(null);
    setImportSuccess(null);

    try {
      const batch = selectedTracksOrdered.map(toYouTubeSearchResult);
      await onImportTracks(batch);
      setImportSuccess(
        `Added ${batch.length} ${batch.length === 1 ? 'track' : 'tracks'} to the queue.`,
      );
      closeTimerRef.current = window.setTimeout(() => {
        setPlaylistData(null);
        setSelectedPositions(new Set());
        setUrlInput('');
        setImportSuccess(null);
        onClose();
      }, 450);
    } catch (err) {
      setImportError(getReadableErrorMessage(err));
      importingRef.current = false;
      setImporting(false);
    }
  };

  if (!rendered) return null;

  const canImport =
    !disabled &&
    !loadingPlaylist &&
    !importing &&
    selectedCount > 0 &&
    !exceedsCapacity &&
    !importSuccess;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/80 ${
        isClosing ? 'jamify-backdrop-out pointer-events-none' : 'jamify-backdrop'
      }`}
      role="presentation"
      onClick={() => {
        if (!importing && !isClosing) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="playlist-import-modal-title"
        className={`${
          isClosing ? 'jamify-dialog-out' : 'jamify-dialog'
        } w-full max-w-2xl max-h-[90vh] flex flex-col rounded-[2px] bg-[#101216] border border-[#343C47] overflow-hidden shadow-[0_28px_72px_rgba(0,0,0,0.86)]`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header className="px-4 sm:px-6 py-4 border-b border-[#232830] bg-[#15181E] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <BrandLogo size="sm" variant="symbol" />
            <div className="min-w-0">
              <h2
                id="playlist-import-modal-title"
                className="font-display text-base sm:text-lg font-medium text-[#F5F6F3] tracking-[-0.02em] truncate"
              >
                Import YouTube playlist
              </h2>
              <p className="font-mono text-[11px] text-[#707884] tabular-nums">
                Queue capacity: {currentQueueCount}/{VALIDATION_LIMITS.QUEUE_MAX_ITEMS} · {remainingCapacity} {remainingCapacity === 1 ? 'spot' : 'spots'} left
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={importing || isClosing}
            aria-label="Close playlist import dialog"
            className="w-11 h-11 sm:w-9 sm:h-9 -mr-2 flex items-center justify-center rounded-[2px] text-[#A1A9B3] hover:text-[#F5F6F3] hover:bg-[#1D2129] transition-colors disabled:opacity-40 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        {/* Scrollable Content */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-5 space-y-5">
          {/* A. URL input */}
          <form onSubmit={handleFetchPlaylist} className="space-y-2.5">
            <label
              htmlFor="youtube-playlist-url"
              className="block font-mono text-[11px] uppercase tracking-[0.1em] text-[#A1A9B3]"
            >
              YouTube playlist URL or ID
            </label>
            <div className="flex flex-col sm:flex-row bg-[#060708] border border-[#232830] focus-within:border-[#C9F23D] rounded-[2px] overflow-hidden transition-colors">
              <input
                ref={inputRef}
                id="youtube-playlist-url"
                type="text"
                value={urlInput}
                onChange={(e) => {
                  setUrlInput(e.target.value);
                  if (validationError) setValidationError(null);
                  if (fetchError) setFetchError(null);
                }}
                maxLength={VALIDATION_LIMITS.PLAYLIST_URL_MAX}
                placeholder="https://www.youtube.com/playlist?list=PL..."
                disabled={disabled || loadingPlaylist || importing}
                autoComplete="off"
                spellCheck={false}
                className="flex-1 min-w-0 min-h-[46px] sm:min-h-[44px] px-3.5 py-2.5 bg-transparent text-sm text-[#F5F6F3] placeholder:text-[#707884] outline-none disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={disabled || loadingPlaylist || importing || !urlInput.trim()}
                className="jamify-press min-h-[46px] sm:min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2 border-t sm:border-t-0 sm:border-l border-[#232830] bg-[#C9F23D] hover:bg-[#D7F766] text-[#060708] text-xs font-semibold whitespace-nowrap shrink-0 disabled:bg-[#101216] disabled:text-[#707884] disabled:cursor-not-allowed"
              >
                {loadingPlaylist && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                {loadingPlaylist ? 'Loading...' : 'Load playlist'}
              </button>
            </div>
            <p className="text-xs text-[#707884]">
              Supports public and unlisted YouTube or YouTube Music playlists (up to {VALIDATION_LIMITS.PLAYLIST_IMPORT_MAX} tracks per import).
            </p>
            {validationError && (
              <p role="alert" className="text-xs text-[#F87171]">
                {validationError}
              </p>
            )}
          </form>

          {/* Fetch error */}
          {fetchError && (
            <div
              role="alert"
              className="rounded-[2px] bg-[#17130D] border border-[#554220] p-4 flex items-start gap-3"
            >
              <AlertCircle className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" aria-hidden="true" />
              <p className="text-xs text-[#F5F6F3] leading-relaxed">{fetchError}</p>
            </div>
          )}

          {/* Loading skeleton */}
          {loadingPlaylist && (
            <div className="space-y-3 animate-pulse" aria-label="Loading playlist preview" aria-busy="true">
              <div className="flex items-center gap-3.5 p-3.5 rounded-[2px] bg-[#060708] border border-[#232830]">
                <div className="w-24 aspect-video rounded-[2px] bg-[#15181E] shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-2/3 rounded-[2px] bg-[#15181E]" />
                  <div className="h-3 w-1/3 rounded-[2px] bg-[#15181E]" />
                </div>
              </div>
              {[0, 1, 2, 3].map((idx) => (
                <div key={idx} className="flex items-center gap-3 py-2">
                  <div className="w-5 h-5 rounded-[2px] bg-[#15181E]" />
                  <div className="w-14 aspect-video rounded-[2px] bg-[#15181E]" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3.5 w-3/4 rounded-[2px] bg-[#15181E]" />
                    <div className="h-3 w-1/2 rounded-[2px] bg-[#15181E]" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* B. Playlist Preview + C. Track Selection */}
          {!loadingPlaylist && playlistData && (
            <div className="space-y-4">
              {/* Playlist Summary Header */}
              <div className="p-3.5 sm:p-4 rounded-[2px] bg-[#060708] border border-[#232830] flex items-start gap-3.5">
                <PlaylistThumb
                  src={playlistData.playlist.thumbnailUrl}
                  alt={playlistData.playlist.title}
                  size="header"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <h3 className="font-display text-sm sm:text-base font-medium text-[#F5F6F3] leading-snug line-clamp-2">
                    {playlistData.playlist.title}
                  </h3>
                  {playlistData.playlist.channelTitle && (
                    <p className="text-xs text-[#A1A9B3] truncate">
                      {playlistData.playlist.channelTitle}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 font-mono text-[11px] tabular-nums">
                    <span className="text-[#C9F23D]">
                      {playlistData.playlist.playableCount} playable
                    </span>
                    {playlistData.playlist.unavailableCount > 0 && (
                      <>
                        <span className="text-[#343C47]" aria-hidden="true">·</span>
                        <span className="text-[#FBBF24]">
                          {playlistData.playlist.unavailableCount} unavailable
                        </span>
                      </>
                    )}
                    <span className="text-[#343C47]" aria-hidden="true">·</span>
                    <span className="text-[#707884]">
                      {playlistData.playlist.totalItemCount} total
                    </span>
                    {playlistData.cached && (
                      <>
                        <span className="text-[#343C47]" aria-hidden="true">·</span>
                        <span className="text-[#707884]">Cached</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Notice when playlist exceeds 100-item API cap */}
              {playlistData.playlist.truncated && (
                <div className="rounded-[2px] bg-[#15181E] border border-[#343C47] px-3.5 py-2.5 text-xs text-[#A1A9B3] leading-relaxed">
                  Showing the first{' '}
                  <span className="font-mono text-[#F5F6F3] tabular-nums">
                    {playlistData.playlist.fetchedItemCount}
                  </span>{' '}
                  tracks out of{' '}
                  <span className="font-mono text-[#F5F6F3] tabular-nums">
                    {playlistData.playlist.totalItemCount}
                  </span>
                  . Jamify imports up to {VALIDATION_LIMITS.PLAYLIST_IMPORT_MAX} tracks per request.
                </div>
              )}

              {/* Queue capacity warning */}
              {remainingCapacity === 0 ? (
                <div
                  role="alert"
                  className="rounded-[2px] bg-[#1A1111] border border-[#5A2A2A] px-3.5 py-2.5 text-xs text-[#F87171]"
                >
                  The room queue is full ({currentQueueCount}/{VALIDATION_LIMITS.QUEUE_MAX_ITEMS}). Remove tracks from the queue before importing.
                </div>
              ) : exceedsCapacity ? (
                <div
                  role="alert"
                  className="rounded-[2px] bg-[#17130D] border border-[#554220] px-3.5 py-2.5 text-xs text-[#FBBF24] leading-relaxed"
                >
                  Only <span className="font-mono tabular-nums text-[#F5F6F3]">{remainingCapacity}</span>{' '}
                  {remainingCapacity === 1 ? 'spot is' : 'spots are'} left in the queue. Deselect{' '}
                  <span className="font-mono tabular-nums text-[#F5F6F3]">{excessCount}</span>{' '}
                  {excessCount === 1 ? 'track' : 'tracks'} so nothing gets cut off.
                </div>
              ) : null}

              {/* Bulk Selection Toolbar */}
              {playlistData.tracks.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#232830]">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSelectAllPlayable}
                      disabled={importing || playableTracks.length === 0}
                      className="min-h-[38px] sm:min-h-[32px] px-2.5 rounded-[2px] bg-[#15181E] hover:bg-[#1D2129] border border-[#343C47] text-[11px] font-medium text-[#F5F6F3] whitespace-nowrap disabled:opacity-40"
                    >
                      Select all playable ({playableTracks.length})
                    </button>
                    {playableTracks.length > remainingCapacity && remainingCapacity > 0 && (
                      <button
                        type="button"
                        onClick={handleSelectFitting}
                        disabled={importing}
                        className="min-h-[38px] sm:min-h-[32px] px-2.5 rounded-[2px] bg-[#15181E] hover:bg-[#1D2129] border border-[#C9F23D]/45 text-[11px] font-medium text-[#C9F23D] whitespace-nowrap disabled:opacity-40"
                      >
                        Select first {remainingCapacity} that fit
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleDeselectAll}
                      disabled={importing || selectedCount === 0}
                      className="min-h-[38px] sm:min-h-[32px] px-2.5 rounded-[2px] text-[11px] font-medium text-[#A1A9B3] hover:text-[#F5F6F3] whitespace-nowrap disabled:opacity-40"
                    >
                      Deselect all
                    </button>
                  </div>

                  <span className="font-mono text-[11px] text-[#A1A9B3] tabular-nums">
                    {selectedCount} selected
                  </span>
                </div>
              )}

              {/* Ordered Track List */}
              {playlistData.tracks.length === 0 ? (
                <div className="py-10 px-4 text-center rounded-[2px] bg-[#060708] border border-[#232830] space-y-1.5">
                  <p className="font-display text-sm font-medium text-[#F5F6F3]">
                    This playlist is empty
                  </p>
                  <p className="text-xs text-[#A1A9B3]">
                    No tracks were found in this YouTube playlist.
                  </p>
                </div>
              ) : (
                <ol className="divide-y divide-[#232830]/80 border-y border-[#232830]">
                  {playlistData.tracks.map((track, idx) => {
                    const isPlayable = track.availability === 'playable' && Boolean(track.videoId);
                    const isSelected = isPlayable && selectedPositions.has(track.position);
                    const checkboxId = `playlist-track-${track.position}-${idx}`;

                    return (
                      <li
                        key={`${track.position}-${track.videoId || 'missing'}`}
                        className={`flex items-center gap-3 py-2.5 px-2 transition-colors ${
                          isPlayable
                            ? isSelected
                              ? 'bg-[#C9F23D]/[0.06]'
                              : 'hover:bg-[#15181E]'
                            : 'opacity-65 bg-[#0A0B0D]'
                        }`}
                      >
                        <input
                          id={checkboxId}
                          type="checkbox"
                          checked={isSelected}
                          disabled={!isPlayable || importing}
                          onChange={() => toggleTrackSelection(track)}
                          aria-label={
                            isPlayable
                              ? `Select ${track.title}`
                              : `${track.title} cannot be selected (${track.reason || track.availability})`
                          }
                          className="w-4 h-4 accent-[#C9F23D] rounded-[2px] shrink-0 cursor-pointer disabled:cursor-not-allowed"
                        />

                        <span className="font-mono w-5 text-[11px] text-[#707884] tabular-nums text-right shrink-0">
                          {String(idx + 1).padStart(2, '0')}
                        </span>

                        <PlaylistThumb src={track.thumbnailUrl} alt={track.title} />

                        <label
                          htmlFor={checkboxId}
                          className={`min-w-0 flex-1 ${isPlayable ? 'cursor-pointer' : 'cursor-not-allowed'}`}
                        >
                          <p
                            className={`text-xs sm:text-[13px] font-medium truncate ${
                              isPlayable ? 'text-[#F5F6F3]' : 'text-[#A1A9B3] line-through decoration-[#5A2A2A]'
                            }`}
                          >
                            {track.title}
                          </p>
                          <p className="text-[11px] text-[#707884] truncate mt-0.5">
                            {isPlayable
                              ? track.channelTitle || 'YouTube'
                              : track.reason || 'Unavailable'}
                            {track.durationText && (
                              <>
                                <span className="text-[#343C47] mx-1.5" aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums">{track.durationText}</span>
                              </>
                            )}
                          </p>
                        </label>

                        <AvailabilityBadge status={track.availability} />
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          )}

          {/* Idle empty state */}
          {!loadingPlaylist && !playlistData && !fetchError && (
            <div className="py-10 px-4 text-center rounded-[2px] bg-[#060708] border border-[#232830] jamify-draft-grid space-y-2">
              <ListMusic className="w-6 h-6 text-[#707884] mx-auto" aria-hidden="true" />
              <p className="font-display text-sm font-medium text-[#F5F6F3]">
                Preview tracks before adding
              </p>
              <p className="text-xs text-[#A1A9B3] max-w-[42ch] mx-auto leading-relaxed">
                Paste a YouTube playlist URL above to inspect availability, pick which tracks you want, and add them in their exact order.
              </p>
            </div>
          )}

          {/* Import error or success feedback */}
          {importError && (
            <div
              role="alert"
              className="rounded-[2px] bg-[#1A1111] border border-[#5A2A2A] px-3.5 py-2.5 text-xs text-[#F87171]"
            >
              {importError}
            </div>
          )}
          {importSuccess && (
            <div
              role="status"
              className="rounded-[2px] bg-[#C9F23D]/10 border border-[#C9F23D]/45 px-3.5 py-2.5 text-xs text-[#C9F23D] flex items-center gap-2"
            >
              <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{importSuccess}</span>
            </div>
          )}
        </div>

        {/* Sticky Footer */}
        <footer className="px-4 sm:px-6 py-3.5 border-t border-[#232830] bg-[#060708] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <p className="font-mono text-[11px] text-[#707884] tabular-nums">
            {playlistData
              ? `${selectedCount} selected · ${remainingCapacity} queue ${remainingCapacity === 1 ? 'spot' : 'spots'} free`
              : `Max ${VALIDATION_LIMITS.QUEUE_MAX_ITEMS} active queue tracks`}
          </p>

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              disabled={importing || isClosing}
              className="jamify-press min-h-[44px] sm:min-h-[38px] py-2 px-4 rounded-[2px] bg-[#15181E] hover:bg-[#1D2129] border border-[#343C47] text-xs font-medium text-[#F5F6F3] whitespace-nowrap disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleImportSubmit()}
              disabled={!canImport}
              className="jamify-press min-h-[44px] sm:min-h-[38px] inline-flex items-center justify-center gap-2 py-2 px-4 sm:px-5 rounded-[2px] bg-[#C9F23D] hover:bg-[#D7F766] text-[#060708] text-xs font-semibold whitespace-nowrap disabled:bg-[#15181E] disabled:text-[#707884] disabled:border disabled:border-[#232830] disabled:cursor-not-allowed"
            >
              {importing && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              {importing
                ? `Adding ${selectedCount}...`
                : selectedCount > 0
                  ? `Add ${selectedCount} ${selectedCount === 1 ? 'track' : 'tracks'} to queue`
                  : 'Add to queue'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
