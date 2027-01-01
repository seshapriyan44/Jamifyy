import { useState, type FormEvent } from 'react';
import { Plus, Search } from 'lucide-react';
import { getReadableErrorMessage } from '../firebase/errors';
import { VALIDATION_LIMITS } from '../types/jamroom';
import { detectMusicUrlType, validateQueueRequest } from '../utils/validation';

interface SearchBarPreviewProps {
  onAddRequest: (params: {
    title: string;
    artist: string;
    externalUrl: string;
  }) => Promise<void>;
  disabled?: boolean;
}

/**
 * Search & link import interface designed for upcoming YouTube search and Spotify URL resolution.
 * Also supports adding a real Firestore-backed song request so participants can collaborate on
 * the live shared queue immediately without faking YouTube or Spotify playback.
 */
export function SearchBarPreview({ onAddRequest, disabled = false }: SearchBarPreviewProps) {
  const [query, setQuery] = useState('');
  const [artist, setArtist] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [showArtistInput, setShowArtistInput] = useState(false);

  const detectedUrlType = detectMusicUrlType(query);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const isUrl = detectedUrlType !== null;
    const titleValue = isUrl
      ? `${detectedUrlType === 'spotify' ? 'Spotify' : 'YouTube'} link request`
      : query.trim();
    const urlValue = isUrl ? query.trim() : '';

    const validationError = validateQueueRequest(titleValue, artist, urlValue);
    if (validationError) {
      setFormError(validationError);
      return;
    }

    setSubmitting(true);
    try {
      await onAddRequest({
        title: titleValue,
        artist: artist.trim(),
        externalUrl: urlValue,
      });
      setQuery('');
      setArtist('');
      setShowArtistInput(false);
    } catch (err) {
      setFormError(getReadableErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      aria-label="Search and Add to Shared Queue"
      className="rounded-2xl bg-[#141619] border border-[#262A31] p-5 space-y-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-[#F4F5F7]">
          Search &amp; Queue
        </h2>
        <span className="text-xs text-[#9BA1AB]">
          Live queue requests · YouTube &amp; Spotify lookup in Phase 2
        </span>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-4 h-4 text-[#6E7580] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (formError) setFormError(null);
              }}
              maxLength={VALIDATION_LIMITS.QUEUE_URL_MAX}
              placeholder="Song title to request, or paste a Spotify / YouTube link..."
              disabled={disabled || submitting}
              className="w-full pl-10 pr-4 py-2.5 rounded-lg bg-[#0B0C0E] border border-[#262A31] focus:border-[#C9F23D] text-sm text-[#F4F5F7] placeholder:text-[#6E7580] outline-none transition-colors disabled:opacity-50"
            />
          </div>

          <button
            type="submit"
            disabled={disabled || submitting || !query.trim()}
            className="inline-flex items-center justify-center gap-2 py-2.5 px-5 rounded-lg bg-[#C9F23D] text-[#0B0C0E] text-sm font-semibold hover:bg-[#D6F662] transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Plus className="w-4 h-4" />
            {submitting ? 'Adding...' : 'Add Request'}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowArtistInput((prev) => !prev)}
            className="text-xs text-[#9BA1AB] hover:text-[#F4F5F7] transition-colors whitespace-nowrap"
          >
            {showArtistInput ? 'Hide artist field' : '+ Add artist name (optional)'}
          </button>

          {detectedUrlType && (
            <p className="text-xs text-[#FBBF24]">
              {detectedUrlType === 'spotify' ? 'Spotify' : 'YouTube'} link detected · Automatic metadata lookup arrives in Phase 2.
            </p>
          )}
        </div>

        {showArtistInput && (
          <input
            type="text"
            value={artist}
            onChange={(e) => setArtist(e.target.value)}
            maxLength={VALIDATION_LIMITS.QUEUE_ARTIST_MAX}
            placeholder="Artist or channel name"
            disabled={disabled || submitting}
            className="w-full px-3.5 py-2 rounded-lg bg-[#0B0C0E] border border-[#262A31] focus:border-[#C9F23D] text-sm text-[#F4F5F7] placeholder:text-[#6E7580] outline-none transition-colors disabled:opacity-50"
          />
        )}

        {formError && (
          <p role="alert" className="text-xs text-[#F87171]">
            {formError}
          </p>
        )}
      </form>
    </section>
  );
}
