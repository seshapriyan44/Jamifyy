import { useEffect, useState } from 'react';
import { Loader2, UserX, X } from 'lucide-react';
import type { Participant } from '../types/jamroom';

interface DisconnectConfirmModalProps {
  participant: Participant | null;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Confirmation dialog shown to the room host before disconnecting a listener.
 * Disconnected participants can rejoin using the same room code.
 */
export function DisconnectConfirmModal({
  participant,
  submitting,
  onCancel,
  onConfirm,
}: DisconnectConfirmModalProps) {
  const [renderedParticipant, setRenderedParticipant] = useState<Participant | null>(participant);
  const [isClosing, setIsClosing] = useState(false);

  useEffect(() => {
    if (participant) {
      setRenderedParticipant(participant);
      setIsClosing(false);
      return;
    }
    if (!renderedParticipant) return;
    setIsClosing(true);
    const timer = window.setTimeout(() => {
      setRenderedParticipant(null);
      setIsClosing(false);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [participant, renderedParticipant]);

  useEffect(() => {
    if (!participant) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [participant, submitting, onCancel]);

  if (!renderedParticipant) return null;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 ${
        isClosing ? 'jamify-backdrop-out pointer-events-none' : 'jamify-backdrop'
      }`}
      role="presentation"
      onClick={() => {
        if (!submitting && !isClosing) onCancel();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="disconnect-modal-title"
        aria-describedby="disconnect-modal-desc"
        className={`${
          isClosing ? 'jamify-dialog-out' : 'jamify-dialog'
        } w-full max-w-sm rounded-[2px] bg-[#15181E] border border-[#343C47] overflow-hidden shadow-[0_24px_60px_rgba(0,0,0,0.82)]`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#232830] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <UserX className="w-4 h-4 text-[#F87171] shrink-0" aria-hidden="true" />
            <h2
              id="disconnect-modal-title"
              className="font-display text-base font-medium text-[#F5F6F3] truncate"
            >
              Disconnect participant?
            </h2>
          </div>

          <button
            type="button"
            onClick={onCancel}
            disabled={submitting || isClosing}
            aria-label="Close confirmation dialog"
            className="w-9 h-9 -mr-2 flex items-center justify-center rounded-[2px] text-[#A1A9B3] hover:text-[#F5F6F3] hover:bg-[#1D2129] transition-colors disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-5 space-y-2">
          <p className="font-mono text-xs text-[#F87171] truncate">{renderedParticipant.username}</p>
          <p id="disconnect-modal-desc" className="text-sm text-[#A1A9B3] leading-relaxed">
            This listener will be removed from the room right away. They can rejoin anytime using the same room code.
          </p>
        </div>

        <div className="px-5 py-3.5 border-t border-[#232830] bg-[#060708] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting || isClosing}
            className="jamify-press min-h-[44px] sm:min-h-[38px] py-2 px-4 rounded-[2px] bg-[#15181E] hover:bg-[#1D2129] border border-[#343C47] text-xs font-medium text-[#F5F6F3] whitespace-nowrap disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={submitting || isClosing}
            className="jamify-press min-h-[44px] sm:min-h-[38px] inline-flex items-center justify-center gap-1.5 py-2 px-4 rounded-[2px] bg-[#F87171] hover:opacity-90 text-[#060708] text-xs font-semibold whitespace-nowrap disabled:opacity-60"
          >
            {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            {submitting ? 'Disconnecting...' : 'Disconnect'}
          </button>
        </div>
      </div>
    </div>
  );
}
