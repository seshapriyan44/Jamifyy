import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, AlertCircle, X } from 'lucide-react';

export interface ToastMessage {
  id: number;
  text: string;
  tone: 'success' | 'error' | 'info';
}

interface ToastProps {
  toast: ToastMessage | null;
  onDismiss: () => void;
}

export function Toast({ toast, onDismiss }: ToastProps) {
  const [renderedToast, setRenderedToast] = useState<ToastMessage | null>(toast);
  const [isExiting, setIsExiting] = useState(false);
  const exitTimerRef = useRef<number | null>(null);

  const clearExitTimer = useCallback(() => {
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
  }, []);

  const triggerDismiss = useCallback(() => {
    if (isExiting) return;
    setIsExiting(true);
    clearExitTimer();
    exitTimerRef.current = window.setTimeout(() => {
      exitTimerRef.current = null;
      setRenderedToast(null);
      setIsExiting(false);
      onDismiss();
    }, 160);
  }, [clearExitTimer, isExiting, onDismiss]);

  useEffect(() => {
    if (toast) {
      clearExitTimer();
      setRenderedToast(toast);
      setIsExiting(false);
      return;
    }
    if (!renderedToast) return;
    setIsExiting(true);
    clearExitTimer();
    exitTimerRef.current = window.setTimeout(() => {
      exitTimerRef.current = null;
      setRenderedToast(null);
      setIsExiting(false);
    }, 160);
  }, [toast, renderedToast, clearExitTimer]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(triggerDismiss, 3200);
    return () => window.clearTimeout(timer);
  }, [toast, triggerDismiss]);

  useEffect(() => clearExitTimer, [clearExitTimer]);

  if (!renderedToast) return null;

  const isError = renderedToast.tone === 'error';

  return (
    <div
      role={isError ? 'alert' : 'status'}
      aria-live="polite"
      className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] md:bottom-5 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-sm pointer-events-none"
    >
      <div
        key={renderedToast.id}
        className={`${
          isExiting ? 'jamify-toast-out pointer-events-none' : 'jamify-toast pointer-events-auto'
        } flex items-center gap-3 pl-4 pr-1.5 py-1.5 min-h-[48px] rounded-[2px] bg-[#15181E] border border-t-2 shadow-[0_20px_48px_rgba(0,0,0,0.75)] text-sm text-[#F5F6F3] ${
          isError ? 'border-[#343C47] border-t-[#F87171]' : 'border-[#343C47] border-t-[#C9F23D]'
        }`}
      >
        {isError ? (
          <AlertCircle className="w-4 h-4 text-[#F87171] shrink-0" aria-hidden="true" />
        ) : (
          <Check className="w-4 h-4 text-[#C9F23D] shrink-0 jamify-pop" aria-hidden="true" />
        )}
        <span className="flex-1 min-w-0 leading-snug">{renderedToast.text}</span>
        <button
          type="button"
          onClick={triggerDismiss}
          disabled={isExiting}
          aria-label="Dismiss notification"
          className="w-10 h-10 flex items-center justify-center rounded-[2px] text-[#A1A9B3] hover:text-[#F5F6F3] hover:bg-[#1D2129] transition-colors shrink-0 disabled:opacity-40"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
