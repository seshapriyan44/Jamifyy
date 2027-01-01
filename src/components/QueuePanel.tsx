import { useEffect, useRef, useState } from 'react';
import { ListMusic, Music, Play, Trash2 } from 'lucide-react';
import type { QueueItem } from '../types/jamroom';
import { isPlayableYouTubeItem } from '../utils/validation';
import { PlaybackEqualizer } from './PlaybackEqualizer';

interface QueuePanelProps {
  items: QueueItem[];
  currentUid: string;
  isHost: boolean;
  loading: boolean;
  activeTrackId?: string;
  isPlaying?: boolean;
  onPlayTrack?: (item: QueueItem) => void;
  onRemove: (itemId: string) => Promise<void>;
}

function QueueThumbnail({ src, alt }: { src?: string; alt: string }) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div className="w-12 aspect-video rounded-[2px] bg-[#060708] border border-[#232830] flex items-center justify-center shrink-0">
        <Music className="w-3.5 h-3.5 text-[#707884]" aria-hidden="true" />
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
      className="w-12 aspect-video rounded-[2px] object-cover bg-[#060708] border border-[#232830] shrink-0"
    />
  );
}

export function QueuePanel({
  items,
  currentUid,
  isHost,
  loading,
  activeTrackId = '',
  isPlaying = false,
  onPlayTrack,
  onRemove,
}: QueuePanelProps) {
  const initialLoadedRef = useRef(false);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const [recentIds, setRecentIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (loading) return;
    const currentIds = new Set(items.map((item) => item.id));
    if (!initialLoadedRef.current) {
      initialLoadedRef.current = true;
      seenIdsRef.current = currentIds;
      return;
    }

    const newlyAdded: string[] = [];
    for (const id of currentIds) {
      if (!seenIdsRef.current.has(id)) {
        newlyAdded.push(id);
      }
    }
    seenIdsRef.current = currentIds;

    if (newlyAdded.length === 0) return;
    setRecentIds((prev) => {
      const next = new Set(prev);
      for (const id of newlyAdded) next.add(id);
      return next;
    });
    const timer = window.setTimeout(() => {
      setRecentIds((prev) => {
        const next = new Set(prev);
        for (const id of newlyAdded) next.delete(id);
        return next;
      });
    }, 360);
    return () => window.clearTimeout(timer);
  }, [items, loading]);

  return (
    <section aria-label="Shared Music Queue" className="space-y-4">
      <div className="flex items-baseline justify-between gap-2 pb-3 border-b border-[#232830]">
        <h2 className="font-display text-lg font-medium text-[#F5F6F3] tracking-[-0.02em]">
          Up next
        </h2>
        <span className="font-mono text-[11px] text-[#707884] tabular-nums">
          {String(items.length).padStart(2, '0')} {items.length === 1 ? 'track' : 'tracks'}
        </span>
      </div>

      {loading ? (
        <div className="space-y-2.5 py-2" aria-label="Loading queue">
          <div className="h-14 rounded-[2px] bg-[#15181E] animate-pulse" />
          <div className="h-14 rounded-[2px] bg-[#15181E] animate-pulse" />
          <div className="h-14 rounded-[2px] bg-[#15181E] animate-pulse" />
        </div>
      ) : items.length === 0 ? (
        <div className="py-12 px-4 text-center bg-[#060708] border border-[#232830] jamify-draft-grid rounded-[2px] space-y-2.5">
          <ListMusic className="w-6 h-6 text-[#707884] mx-auto" aria-hidden="true" />
          <p className="font-display text-base font-medium text-[#F5F6F3]">
            Nothing queued yet
          </p>
          <p className="text-xs text-[#A1A9B3] max-w-[26ch] mx-auto leading-relaxed">
            Search YouTube to add songs. Everyone in the room sees updates in real time.
          </p>
        </div>
      ) : (
        <ol className="divide-y divide-[#232830]/80">
          {items.map((item, index) => {
            const canDelete = isHost || item.addedByUid === currentUid;
            const playable = isPlayableYouTubeItem(item);
            const isCurrent = Boolean(activeTrackId && item.id === activeTrackId);

            const secondaryText = isCurrent
              ? isPlaying
                ? 'Playing now'
                : 'Selected'
              : item.source === 'youtube'
                ? item.status === 'played'
                  ? 'Played'
                  : item.artist || 'YouTube'
                : item.source === 'spotify'
                  ? 'Spotify'
                  : 'Pending match';

            const addedByLabel = item.addedByUid === currentUid ? 'you' : item.addedByName;

            const isNew = recentIds.has(item.id);

            return (
              <li
                key={item.id}
                className={`flex items-center gap-2.5 py-3 group transition-[background-color,box-shadow] duration-200 rounded-[2px] ${
                  isNew ? 'jamify-row-in' : ''
                } ${
                  isCurrent
                    ? 'bg-[#C9F23D]/[0.07] shadow-[inset_0_0_0_1px_rgba(201,242,61,0.3)] -mx-2 px-2 my-1'
                    : 'hover:bg-[#15181E] -mx-2 px-2'
                }`}
              >
                <span
                  className={`font-mono w-5 text-[11px] tabular-nums flex items-center justify-end shrink-0 ${
                    isCurrent ? 'text-[#C9F23D]' : 'text-[#707884]'
                  }`}
                >
                  {isCurrent ? (
                    <PlaybackEqualizer
                      playing={isPlaying}
                      tone="accent"
                      size="sm"
                      label={isPlaying ? 'Playing now' : 'Selected track'}
                    />
                  ) : (
                    String(index + 1).padStart(2, '0')
                  )}
                </span>

                <QueueThumbnail src={item.thumbnailUrl} alt={item.title} />

                <div className="min-w-0 flex-1">
                  <p
                    className={`text-[13px] font-medium truncate ${
                      isCurrent
                        ? 'text-[#C9F23D]'
                        : item.status === 'played'
                          ? 'text-[#A1A9B3]'
                          : 'text-[#F5F6F3]'
                    }`}
                  >
                    {item.title}
                  </p>
                  <p className="text-[11px] text-[#707884] truncate mt-0.5">
                    <span className={isCurrent ? 'text-[#C9F23D]/85' : 'text-[#A1A9B3]'}>
                      {secondaryText}
                    </span>
                    <span className="text-[#343C47] mx-1" aria-hidden="true">·</span>
                    <span>{addedByLabel}</span>
                  </p>
                </div>

                {item.durationText && (
                  <span className="hidden sm:inline xl:inline font-mono text-[11px] text-[#707884] tabular-nums shrink-0 group-hover:hidden">
                    {item.durationText}
                  </span>
                )}

                <div className="flex items-center gap-0.5 shrink-0">
                  {isHost && playable && onPlayTrack && (
                    <button
                      type="button"
                      onClick={() => onPlayTrack(item)}
                      aria-label={
                        isCurrent
                          ? `Restart ${item.title}`
                          : item.status === 'played'
                            ? `Replay ${item.title}`
                            : `Play ${item.title}`
                      }
                      title={
                        isCurrent
                          ? 'Selected track'
                          : item.status === 'played'
                            ? 'Replay track'
                            : 'Play now'
                      }
                      className={`jamify-press w-9 h-9 md:w-8 md:h-8 rounded-[2px] flex items-center justify-center ${
                        isCurrent
                          ? 'text-[#C9F23D] bg-[#C9F23D]/14'
                          : 'text-[#A1A9B3] hover:text-[#060708] hover:bg-[#C9F23D]'
                      }`}
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                    </button>
                  )}

                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => void onRemove(item.id)}
                      aria-label={`Remove ${item.title} from queue`}
                      title={isHost && item.addedByUid !== currentUid ? 'Remove as host' : 'Remove your request'}
                      className="jamify-press w-9 h-9 md:w-8 md:h-8 rounded-[2px] flex items-center justify-center text-[#707884] hover:text-[#F87171] hover:bg-[#1D2129]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
