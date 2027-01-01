import { AlertTriangle, ExternalLink, RefreshCw } from 'lucide-react';
import { getFirebaseAuthProvidersUrl } from '../firebase/errors';

interface FirebaseSetupNoticeProps {
  message: string;
  anonymousAuthDisabled: boolean;
  onRetry: () => void;
  retrying: boolean;
}

/**
 * Shown only when Firebase Anonymous Authentication is not yet enabled on the project
 * or when initial auth connection fails. Never blocks the user with cryptic codes.
 */
export function FirebaseSetupNotice({
  message,
  anonymousAuthDisabled,
  onRetry,
  retrying,
}: FirebaseSetupNoticeProps) {
  const providersUrl = getFirebaseAuthProvidersUrl();

  return (
    <div
      role="alert"
      className="rounded-[2px] bg-[#16120C] border border-[#554220] p-4 text-left space-y-3"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-display text-sm font-medium text-[#F5F6F3]">
            {anonymousAuthDisabled
              ? 'Enable Anonymous Sign-In to connect'
              : 'Connection issue'}
          </p>
          <p className="text-xs text-[#A1A9B3] leading-relaxed">
            {anonymousAuthDisabled
              ? 'Jamify uses Firebase Anonymous Authentication so friends can join without creating accounts. Turn on the Anonymous provider in your Firebase Console, then retry.'
              : message}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 pl-7">
        {anonymousAuthDisabled && (
          <a
            href={providersUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[36px] inline-flex items-center gap-1.5 text-xs font-medium text-[#C9F23D] hover:underline whitespace-nowrap shrink-0"
          >
            Open Firebase Console
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          </a>
        )}
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="jamify-press min-h-[40px] sm:min-h-[34px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[2px] bg-[#15181E] hover:bg-[#1D2129] border border-[#343C47] text-xs font-medium text-[#F5F6F3] whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} aria-hidden="true" />
          {retrying ? 'Checking...' : 'Retry connection'}
        </button>
      </div>
    </div>
  );
}
