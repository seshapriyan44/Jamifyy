import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, ArrowUpRight, Check, Plus } from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { FirebaseSetupNotice } from '../components/FirebaseSetupNotice';
import { FooterCredit } from '../components/FooterCredit';
import { VALIDATION_LIMITS } from '../types/jamroom';
import { normalizeRoomCode } from '../utils/roomCode';
import {
  validateRoomCode,
  validateRoomName,
  validateUsername,
} from '../utils/validation';

const HERO_IMAGE_SRC = '/src/assets/images/jamify_hero_kissland_1798733546952.jpg';

interface WelcomePageProps {
  initialUsername: string;
  initialJoinCode: string;
  authReady: boolean;
  isSigningIn: boolean;
  authError: string | null;
  anonymousAuthDisabled: boolean;
  onRetryAuth: () => void;
  onCreateRoom: (params: { username: string; roomName: string }) => Promise<void>;
  onJoinRoom: (params: { username: string; roomCode: string }) => Promise<void>;
  actionError: string | null;
  onClearActionError: () => void;
  busyAction: 'create' | 'join' | null;
}

export function WelcomePage({
  initialUsername,
  initialJoinCode,
  authReady,
  isSigningIn,
  authError,
  anonymousAuthDisabled,
  onRetryAuth,
  onCreateRoom,
  onJoinRoom,
  actionError,
  onClearActionError,
  busyAction,
}: WelcomePageProps) {
  const [mode, setMode] = useState<'create' | 'join'>(initialJoinCode ? 'join' : 'create');
  const [username, setUsername] = useState(initialUsername);
  const [roomName, setRoomName] = useState('');
  const [roomCode, setRoomCode] = useState(initialJoinCode);
  const [localError, setLocalError] = useState<string | null>(null);
  const [heroError, setHeroError] = useState(false);

  const usernameInputRef = useRef<HTMLInputElement | null>(null);
  const codeInputRef = useRef<HTMLInputElement | null>(null);
  const focusTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (initialJoinCode) {
      setRoomCode(normalizeRoomCode(initialJoinCode));
      setMode('join');
    }
  }, [initialJoinCode]);

  const switchMode = (nextMode: 'create' | 'join', focusInput = false) => {
    setMode(nextMode);
    setLocalError(null);
    onClearActionError();
    if (focusTimerRef.current !== null) {
      window.clearTimeout(focusTimerRef.current);
      focusTimerRef.current = null;
    }
    if (focusInput) {
      focusTimerRef.current = window.setTimeout(() => {
        focusTimerRef.current = null;
        if (nextMode === 'join' && username.trim()) {
          codeInputRef.current?.focus();
        } else {
          usernameInputRef.current?.focus();
        }
      }, 40);
    }
  };

  const displayedError = localError || actionError;
  const authBlocked = anonymousAuthDisabled || Boolean(authError);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setLocalError(null);
    onClearActionError();

    const usernameError = validateUsername(username);
    if (usernameError) {
      setLocalError(usernameError);
      return;
    }

    if (mode === 'create') {
      const roomNameError = validateRoomName(roomName);
      if (roomNameError) {
        setLocalError(roomNameError);
        return;
      }
      await onCreateRoom({ username: username.trim(), roomName: roomName.trim() });
    } else {
      const codeError = validateRoomCode(roomCode);
      if (codeError) {
        setLocalError(codeError);
        return;
      }
      await onJoinRoom({
        username: username.trim(),
        roomCode: normalizeRoomCode(roomCode),
      });
    }
  };

  return (
    <div id="top" className="min-h-screen bg-[#0A0B0D] text-[#F5F6F3] jamify-atmosphere-home flex flex-col">
      {/* Architectural 3-Zone Editorial Top Bar */}
      <header className="w-full bg-[#101216] border-b border-[#232830]">
        <div className="w-full max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12 h-16 flex items-center justify-between gap-8">
          <a href="#top" className="shrink-0 whitespace-nowrap">
            <BrandLogo />
          </a>

          <nav aria-label="Primary" className="hidden md:flex items-center gap-8 text-[13px] font-medium text-[#A1A9B3]">
            <button
              type="button"
              onClick={() => switchMode('create', true)}
              className="hover:text-[#F5F6F3] transition-colors whitespace-nowrap shrink-0"
            >
              Create room
            </button>
            <button
              type="button"
              onClick={() => switchMode('join', true)}
              className="hover:text-[#F5F6F3] transition-colors whitespace-nowrap shrink-0"
            >
              Join by code
            </button>
            <a
              href="#features"
              className="hover:text-[#F5F6F3] transition-colors whitespace-nowrap shrink-0"
            >
              How it works
            </a>
          </nav>

          <button
            type="button"
            onClick={() => switchMode('create', true)}
            className="jamify-press min-h-[40px] inline-flex items-center gap-1.5 px-4 py-2 rounded-[2px] bg-[#C9F23D] hover:bg-[#D7F766] text-[#060708] text-xs font-semibold whitespace-nowrap shrink-0"
          >
            Start session
            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Main Architectural Split Hero (full-bleed ruled structure) */}
      <main className="flex-1 flex flex-col">
        <section
          aria-label="Jamify introduction and room entry"
          className="w-full border-b border-[#232830]"
        >
          <div className="w-full max-w-[1440px] mx-auto grid grid-cols-1 lg:grid-cols-12 lg:grid-rows-[auto_1fr] items-stretch">
            {/* 1. Editorial Masthead (Mobile: 1st | Desktop: left col, top row) */}
            <div className="lg:col-start-1 lg:col-span-6 lg:row-start-1 px-5 sm:px-8 lg:px-12 pt-9 pb-7 sm:pt-11 sm:pb-8 lg:pt-14 lg:pb-10 lg:border-r lg:border-[#232830] jamify-enter">
              <div className="space-y-5">
                <h1 className="font-display text-[clamp(2.85rem,5.4vw,4.75rem)] font-bold tracking-[-0.045em] text-[#F5F6F3] leading-[0.98] text-balance max-w-[12ch]">
                  Listen together, in real time.
                </h1>

                <div className="space-y-2.5">
                  <p className="text-[15px] text-[#A1A9B3] leading-[1.68] max-w-[46ch]">
                    Same song, same second, zero aux-cord fistfights. Spin up a room, drop a 6-character code in the group chat, and let everyone hijack the queue.
                  </p>
                  <p className="text-xs font-mono text-[#C9F23D]/90">
                    Free, no sign-up.
                  </p>
                </div>
              </div>
            </div>

            {/* 2. Kiss Land Photographic Plate (Mobile: 2nd | Desktop: right col, spanning both rows) */}
            <div className="group lg:col-start-7 lg:col-span-6 lg:row-start-1 lg:row-span-2 relative bg-[#060708] border-y lg:border-y-0 border-[#232830] flex flex-col jamify-enter-delay-1 overflow-hidden">
              {/* Subtle animated Kiss Land seafoam ambient light along edge of frame */}
              <div
                aria-hidden="true"
                className="jamify-hero-ambient pointer-events-none absolute -right-20 top-1/4 w-96 h-96 rounded-full bg-[radial-gradient(circle,rgba(58,179,152,0.2),transparent_70%)] z-10 mix-blend-screen"
              />

              <figure className="relative w-full aspect-[16/10] sm:aspect-[16/9] lg:aspect-auto lg:flex-1 lg:min-h-[620px] flex flex-col">
                {!heroError ? (
                  <img
                    src={HERO_IMAGE_SRC}
                    alt="Matte black studio headphones beside a dark turntable playing the translucent turquoise Kiss Land vinyl record"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroError(true)}
                    className="w-full h-full object-cover object-[58%_center] lg:object-center lg:absolute lg:inset-0 transition-transform duration-700 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.018]"
                  />
                ) : (
                  <div className="w-full h-full flex-1 flex items-center justify-center bg-[#060708] jamify-draft-grid p-12">
                    <svg
                      width="156"
                      height="156"
                      viewBox="0 0 140 140"
                      fill="none"
                      aria-hidden="true"
                    >
                      <circle cx="70" cy="70" r="56" stroke="#232830" strokeWidth="2" />
                      <circle cx="70" cy="70" r="42" stroke="#3AB398" strokeWidth="2" strokeOpacity="0.6" />
                      <circle cx="70" cy="70" r="24" stroke="#C9F23D" strokeWidth="2" strokeDasharray="48 92" />
                      <circle cx="70" cy="70" r="6" fill="#C9F23D" />
                    </svg>
                  </div>
                )}
              </figure>
            </div>

            {/* 3. Ruled Console Entry Dock (Mobile: 3rd | Desktop: left col, bottom row) */}
            <div className="lg:col-start-1 lg:col-span-6 lg:row-start-2 flex flex-col justify-end px-5 sm:px-8 lg:px-12 pt-7 pb-10 sm:pt-8 sm:pb-12 lg:pt-0 lg:pb-14 lg:border-r lg:border-[#232830] jamify-enter">
              <div className="lg:border-t lg:border-[#232830] lg:pt-7 space-y-6">
                {/* Architectural Mode Switcher with Sliding Lime Indicator */}
                <div
                  role="tablist"
                  aria-label="Room action"
                  className="relative grid grid-cols-2 border-b border-[#232830]"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'create'}
                    onClick={() => switchMode('create')}
                    className={`relative min-h-[48px] flex items-center gap-2.5 pb-3 text-sm font-semibold transition-colors whitespace-nowrap ${
                      mode === 'create'
                        ? 'text-[#F5F6F3]'
                        : 'text-[#707884] hover:text-[#A1A9B3]'
                    }`}
                  >
                    <span className={`font-mono text-[11px] tabular-nums transition-colors ${mode === 'create' ? 'text-[#C9F23D]' : 'text-[#707884]'}`}>
                      01
                    </span>
                    Create room
                  </button>

                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'join'}
                    onClick={() => switchMode('join')}
                    className={`relative min-h-[48px] flex items-center gap-2.5 pb-3 pl-5 border-l border-[#232830] text-sm font-semibold transition-colors whitespace-nowrap ${
                      mode === 'join'
                        ? 'text-[#F5F6F3]'
                        : 'text-[#707884] hover:text-[#A1A9B3]'
                    }`}
                  >
                    <span className={`font-mono text-[11px] tabular-nums transition-colors ${mode === 'join' ? 'text-[#C9F23D]' : 'text-[#707884]'}`}>
                      02
                    </span>
                    Join room
                  </button>

                  <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute -bottom-px left-0 h-[2px] w-1/2 bg-[#C9F23D] transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                      mode === 'join' ? 'translate-x-full' : 'translate-x-0'
                    }`}
                  />
                </div>

                {authBlocked && authError && (
                  <FirebaseSetupNotice
                    message={authError}
                    anonymousAuthDisabled={anonymousAuthDisabled}
                    onRetry={() => void onRetryAuth()}
                    retrying={isSigningIn}
                  />
                )}

                <form onSubmit={handleSubmit} className="space-y-6">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                    <div className="space-y-2">
                      <label
                        htmlFor="jamify-username"
                        className="block text-xs font-medium text-[#A1A9B3]"
                      >
                        Display name
                      </label>
                      <input
                        ref={usernameInputRef}
                        id="jamify-username"
                        type="text"
                        autoComplete="nickname"
                        value={username}
                        onChange={(e) => {
                          setUsername(e.target.value);
                          if (localError) setLocalError(null);
                          if (actionError) onClearActionError();
                        }}
                        maxLength={VALIDATION_LIMITS.USERNAME_MAX}
                        placeholder="Maya"
                        className="w-full min-h-[46px] px-0 py-2 bg-transparent border-0 border-b border-[#343C47] hover:border-[#A1A9B3] focus:border-[#C9F23D] rounded-none text-[15px] text-[#F5F6F3] placeholder:text-[#707884] outline-none transition-colors"
                      />
                    </div>

                    {mode === 'create' ? (
                      <div key="create-field" className="space-y-2 jamify-panel-in">
                        <label
                          htmlFor="jamify-name"
                          className="block text-xs font-medium text-[#A1A9B3]"
                        >
                          Room name <span className="text-[#707884]">(optional)</span>
                        </label>
                        <input
                          id="jamify-name"
                          type="text"
                          value={roomName}
                          onChange={(e) => {
                            setRoomName(e.target.value);
                            if (localError) setLocalError(null);
                          }}
                          maxLength={VALIDATION_LIMITS.ROOM_NAME_MAX}
                          placeholder="Late Night Vinyl"
                          className="w-full min-h-[46px] px-0 py-2 bg-transparent border-0 border-b border-[#343C47] hover:border-[#A1A9B3] focus:border-[#C9F23D] rounded-none text-[15px] text-[#F5F6F3] placeholder:text-[#707884] outline-none transition-colors"
                        />
                      </div>
                    ) : (
                      <div key="join-field" className="space-y-2 jamify-panel-in">
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor="jamify-code"
                            className="block text-xs font-medium text-[#A1A9B3]"
                          >
                            Six-character room code
                          </label>
                          <span
                            className={`inline-flex items-center gap-1 font-mono text-[11px] tabular-nums transition-colors ${
                              roomCode.length === VALIDATION_LIMITS.ROOM_CODE_LENGTH
                                ? 'text-[#C9F23D]'
                                : 'text-[#707884]'
                            }`}
                          >
                            {roomCode.length === VALIDATION_LIMITS.ROOM_CODE_LENGTH && (
                              <Check className="w-3 h-3 jamify-pop" aria-hidden="true" />
                            )}
                            {roomCode.length}/{VALIDATION_LIMITS.ROOM_CODE_LENGTH}
                          </span>
                        </div>
                        <input
                          ref={codeInputRef}
                          id="jamify-code"
                          type="text"
                          autoCapitalize="characters"
                          autoCorrect="off"
                          spellCheck={false}
                          value={roomCode}
                          onChange={(e) => {
                            setRoomCode(normalizeRoomCode(e.target.value));
                            if (localError) setLocalError(null);
                            if (actionError) onClearActionError();
                          }}
                          maxLength={VALIDATION_LIMITS.ROOM_CODE_LENGTH}
                          placeholder="K7M9P2"
                          className={`w-full min-h-[46px] px-3 py-2 bg-[#060708] border rounded-[2px] font-mono text-lg font-medium tracking-[0.26em] text-[#C9F23D] placeholder:text-[#707884] placeholder:tracking-[0.26em] outline-none transition-colors uppercase tabular-nums ${
                            roomCode.length === VALIDATION_LIMITS.ROOM_CODE_LENGTH
                              ? 'border-[#C9F23D]/70'
                              : 'border-[#343C47] hover:border-[#A1A9B3] focus:border-[#C9F23D]'
                          }`}
                        />
                      </div>
                    )}
                  </div>

                  {displayedError && (
                    <p role="alert" className="text-xs text-[#F87171] leading-relaxed">
                      {displayedError}
                    </p>
                  )}

                  <div className="flex flex-col sm:flex-row sm:items-center gap-4 pt-1">
                    <button
                      type="submit"
                      disabled={busyAction !== null || (!authReady && isSigningIn)}
                      className="jamify-press min-h-[50px] inline-flex items-center justify-center gap-2.5 py-3 px-7 rounded-[2px] bg-[#C9F23D] hover:bg-[#D7F766] active:bg-[#B5DC2C] text-[#060708] text-sm font-semibold whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {mode === 'create' ? (
                        <>
                          <Plus className="w-4 h-4 shrink-0" />
                          {busyAction === 'create' ? 'Creating Room...' : 'Create Listening Room'}
                        </>
                      ) : (
                        <>
                          {busyAction === 'join' ? 'Joining Room...' : 'Join Listening Room'}
                          <ArrowRight className="w-4 h-4 shrink-0" />
                        </>
                      )}
                    </button>

                    <p className="text-xs text-[#707884] leading-relaxed">
                      Active 24 hours.
                    </p>
                  </div>
                </form>
              </div>
            </div>
          </div>
        </section>

        {/* Ruled Architectural 3-Column Feature Index */}
        <section
          id="features"
          aria-label="How Jamify works"
          className="w-full border-b border-[#232830] bg-[#101216]/65 jamify-enter-delay-2"
        >
          <div className="w-full max-w-[1440px] mx-auto grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[#232830]">
            <article className="px-5 sm:px-8 lg:px-12 py-8 sm:py-10 space-y-3">
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-display text-3xl font-bold tracking-[-0.04em] text-[#C9F23D] tabular-nums">
                  01
                </span>
                <span className="font-mono text-[11px] text-[#707884]">Sync</span>
              </div>
              <h2 className="font-display text-xl font-medium text-[#F5F6F3] tracking-[-0.02em]">
                Host-led playback
              </h2>
              <p className="text-sm text-[#A1A9B3] leading-[1.65] max-w-[36ch]">
                Play, pause, seek, and skip stay synchronized across every connected listener using the official YouTube player.
              </p>
            </article>

            <article className="px-5 sm:px-8 lg:px-12 py-8 sm:py-10 space-y-3">
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-display text-3xl font-bold tracking-[-0.04em] text-[#C9F23D] tabular-nums">
                  02
                </span>
                <span className="font-mono text-[11px] text-[#707884]">Queue</span>
              </div>
              <h2 className="font-display text-xl font-medium text-[#F5F6F3] tracking-[-0.02em]">
                Shared live lineup
              </h2>
              <p className="text-sm text-[#A1A9B3] leading-[1.65] max-w-[36ch]">
                Search YouTube directly inside the listening room, add songs for everyone, and keep the night moving together.
              </p>
            </article>

            <article className="px-5 sm:px-8 lg:px-12 py-8 sm:py-10 space-y-3">
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-display text-3xl font-bold tracking-[-0.04em] text-[#C9F23D] tabular-nums">
                  03
                </span>
                <span className="font-mono text-[11px] text-[#707884]">Deck</span>
              </div>
              <h2 className="font-display text-xl font-medium text-[#F5F6F3] tracking-[-0.02em]">
                Video or vinyl mode
              </h2>
              <p className="text-sm text-[#A1A9B3] leading-[1.65] max-w-[36ch]">
                Flip instantly between the official music video and the spinning vinyl turntable without interrupting playback.
              </p>
            </article>
          </div>
        </section>
      </main>

      {/* Quiet Editorial Footer */}
      <footer className="w-full bg-[#0A0B0D]">
        <div className="w-full max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12 py-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 text-xs text-[#707884]">
          <span>Jamify · Collaborative listening rooms powered by YouTube</span>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5">
            <FooterCredit />
            <a
              href="#top"
              className="text-[#A1A9B3] hover:text-[#F5F6F3] transition-colors whitespace-nowrap"
            >
              Back to top
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
