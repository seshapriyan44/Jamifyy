import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { PlaybackStatus } from '../types/jamroom';
import { PlaybackEqualizer } from './PlaybackEqualizer';

interface VinylPresentationProps {
  title: string;
  artist?: string;
  thumbnailUrl?: string;
  durationText?: string;
  addedByName: string;
  status: PlaybackStatus;
  statusLabel: string;
  statusTextColor: string;
  progressPercent: number;
  isBusy: boolean;
  isOnline: boolean;
  upNextTitle?: string;
}

const STROBE_TICKS = Array.from({ length: 36 }, (_, i) => i * 10);

/**
 * Editorial Hi-Fi turntable plinth for Jamify's Audio Mode.
 * Rotation uses animation-play-state so pausing or buffering holds the disc
 * at its exact angle instead of snapping back to 0deg.
 */
export function VinylPresentation({
  title,
  artist,
  thumbnailUrl,
  durationText,
  addedByName,
  status,
  statusLabel,
  statusTextColor,
  progressPercent,
  isBusy,
  isOnline,
  upNextTitle,
}: VinylPresentationProps) {
  const [imgFailed, setImgFailed] = useState(false);

  // Reset image error state whenever the track artwork URL changes
  useEffect(() => {
    setImgFailed(false);
  }, [thumbnailUrl]);

  const isSpinning = status === 'playing';
  const showArtwork = Boolean(thumbnailUrl) && !imgFailed;

  // Circular SVG progress ring math
  const ringRadius = 114;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const clampedProgress = Math.max(0, Math.min(100, progressPercent));
  const strokeDashoffset = ringCircumference * (1 - clampedProgress / 100);
  const progressAngleRad = (clampedProgress / 100) * Math.PI * 2;
  const tipX = 128 + ringRadius * Math.cos(progressAngleRad);
  const tipY = 128 + ringRadius * Math.sin(progressAngleRad);

  return (
    <div className="relative bg-[#060708] border border-[#232830] jamify-draft-grid rounded-[2px] flex flex-col sm:flex-row items-stretch min-w-0 overflow-hidden">
      {/* Subtle Kiss Land seafoam ambient light beneath turntable platter (never overlaps YouTube iframe) */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute -left-16 -top-12 w-80 h-80 rounded-full bg-[radial-gradient(circle,rgba(58,179,152,0.24),transparent_68%)] transition-opacity duration-700 ${
          isSpinning ? 'opacity-100 jamify-rim-breathe' : 'opacity-45'
        }`}
      />

      {/* Left Platter Deck */}
      <div className="relative p-6 sm:p-7 flex items-center justify-center sm:border-r border-[#232830] shrink-0">
        <div className="relative w-48 h-48 sm:w-52 sm:h-52 lg:w-56 lg:h-56 flex items-center justify-center">
          {/* Restrained lime strobe glow strictly while actively playing */}
          <div
            aria-hidden="true"
            className={`absolute inset-4 rounded-full bg-[#C9F23D]/[0.08] blur-2xl transition-opacity duration-700 pointer-events-none ${
              isSpinning ? 'opacity-100' : 'opacity-15'
            }`}
          />

          {/* Precision strobe tick ring + circular SVG progress arc + playhead tip */}
          <svg
            viewBox="0 0 256 256"
            aria-hidden="true"
            className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none"
          >
            {/* Outer brushed hardware index ticks */}
            {STROBE_TICKS.map((deg) => {
              const rad = (deg * Math.PI) / 180;
              const isMajor = deg % 90 === 0;
              const r1 = isMajor ? 120 : 122;
              const r2 = 125.5;
              return (
                <line
                  key={deg}
                  x1={128 + r1 * Math.cos(rad)}
                  y1={128 + r1 * Math.sin(rad)}
                  x2={128 + r2 * Math.cos(rad)}
                  y2={128 + r2 * Math.sin(rad)}
                  stroke={isMajor ? '#3AB398' : '#343C47'}
                  strokeOpacity={isMajor ? 0.65 : 0.6}
                  strokeWidth={isMajor ? 1.5 : 1}
                />
              );
            })}

            <circle
              cx="128"
              cy="128"
              r={ringRadius}
              fill="none"
              stroke="#232830"
              strokeWidth="2"
            />
            {clampedProgress > 0 && (
              <>
                <circle
                  cx="128"
                  cy="128"
                  r={ringRadius}
                  fill="none"
                  stroke="#C9F23D"
                  strokeWidth="2.5"
                  strokeLinecap="square"
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={strokeDashoffset}
                  className="transition-[stroke-dashoffset] duration-300 ease-linear"
                />
                <circle
                  cx={tipX}
                  cy={tipY}
                  r="3.6"
                  fill="#C9F23D"
                  className="transition-all duration-300 ease-linear"
                />
              </>
            )}
          </svg>

          {/* Outer platter lip with distinct Kiss Land translucent seafoam rim sheen + gentle hover lift */}
          <div
            className={`relative w-[82%] h-[82%] rounded-full p-[3px] bg-[#060708] transition-[transform,box-shadow] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] hover:scale-[1.02] ${
              isSpinning
                ? 'shadow-[0_24px_54px_rgba(0,0,0,0.86),0_0_0_1px_rgba(58,179,152,0.52),0_0_32px_-6px_rgba(58,179,152,0.48)]'
                : 'shadow-[0_22px_48px_rgba(0,0,0,0.82),0_0_0_1px_rgba(58,179,152,0.28),0_0_22px_-10px_rgba(58,179,152,0.3)]'
            }`}
            aria-hidden="true"
          >
            {/* Rotating vinyl disc (grooves + Kiss Land seafoam rim + current track center label) */}
            <div
              className={`relative w-full h-full rounded-full overflow-hidden flex items-center justify-center jamify-vinyl-disc ${
                isSpinning ? 'jamify-vinyl-spinning' : 'jamify-vinyl-paused'
              }`}
              style={{
                background:
                  'radial-gradient(circle at center, #0C1211 0%, #0C1211 33%, #1A2825 35%, #0A0E0E 37%, #1B2926 41%, #090D0D 45%, #182724 49%, #0A0D0E 54%, #1A2B27 59%, #090C0C 64%, #172A26 69%, #0A0E0E 75%, #1D3731 81%, #0B1211 87%, #255248 93%, #3AB398 98.5%, #0B1714 100%)',
              }}
            >
              {/* Diagonal specular light wedge echoing Kiss Land translucent turquoise wax */}
              <div
                className="absolute inset-0 rounded-full pointer-events-none"
                style={{
                  background:
                    'conic-gradient(from 28deg, transparent 0deg, rgba(168,240,224,0.2) 22deg, rgba(255,255,255,0.08) 38deg, transparent 64deg, transparent 180deg, rgba(58,179,152,0.18) 210deg, transparent 250deg, transparent 360deg)',
                }}
              />

              {/* Fine concentric groove highlight arcs */}
              <div className="absolute inset-[8%] rounded-full border border-[#3AB398]/24 pointer-events-none" />
              <div className="absolute inset-[17%] rounded-full border border-white/[0.06] pointer-events-none" />
              <div className="absolute inset-[25%] rounded-full border border-[#3AB398]/14 pointer-events-none" />

              {/* Current track artwork center label (preserved) */}
              <div className="relative w-[43%] h-[43%] rounded-full overflow-hidden bg-[#15181E] border-2 border-[#060708] ring-1 ring-[#C9F23D]/55 shadow-inner flex items-center justify-center">
                {showArtwork ? (
                  <img
                    src={thumbnailUrl}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={() => setImgFailed(true)}
                    className="w-full h-full object-cover scale-110 select-none"
                  />
                ) : (
                  <svg
                    viewBox="0 0 80 80"
                    fill="none"
                    className="w-full h-full bg-[#15181E]"
                  >
                    <circle cx="40" cy="40" r="38" fill="#0F1514" />
                    <circle cx="40" cy="40" r="28" stroke="#3AB398" strokeOpacity="0.55" strokeWidth="1.5" />
                    <circle
                      cx="40"
                      cy="40"
                      r="20"
                      stroke="#C9F23D"
                      strokeWidth="2"
                      strokeDasharray="36 90"
                    />
                    <circle cx="40" cy="40" r="10" fill="#15181E" stroke="#343C47" strokeWidth="1" />
                  </svg>
                )}

                {/* Center spindle */}
                <div className="absolute w-3 h-3 rounded-full bg-[#060708] border border-[#545F6E] shadow-sm" />
              </div>
            </div>
          </div>

          {/* Machined turntable tonearm driven solely by CSS transform */}
          <svg
            viewBox="0 0 60 120"
            fill="none"
            aria-hidden="true"
            className="pointer-events-none absolute -right-1 top-1 w-11 h-24 origin-[44px_18px] transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)]"
            style={{
              transform: isSpinning ? 'rotate(20deg)' : 'rotate(2deg)',
            }}
          >
            {/* Counterweight */}
            <rect x="38" y="3" width="12" height="7" rx="1" fill="#15181E" stroke="#343C47" strokeWidth="1" />
            {/* Pivot gimbal */}
            <circle cx="44" cy="18" r="7" fill="#15181E" stroke="#545F6E" strokeWidth="1.5" />
            <circle cx="44" cy="18" r="2.5" fill="#A1A9B3" />
            {/* Arm tube */}
            <path
              d="M44 18L36 74L26 92"
              stroke="#B4BCC6"
              strokeWidth="2"
              strokeLinecap="square"
              strokeLinejoin="round"
            />
            {/* Cartridge headshell */}
            <rect
              x="20"
              y="90"
              width="8"
              height="14"
              rx="1"
              transform="rotate(28 24 97)"
              fill="#15181E"
              stroke="#C9F23D"
              strokeOpacity={isSpinning ? 0.95 : 0.35}
              strokeWidth="1.25"
            />
          </svg>
        </div>
      </div>

      {/* Editorial Track Placard */}
      <div className="relative flex-1 min-w-0 flex flex-col justify-between text-center sm:text-left border-t sm:border-t-0 border-[#232830]">
        <div className="px-5 sm:px-6 py-3 border-b border-[#232830] flex flex-wrap items-center justify-center sm:justify-between gap-x-3 gap-y-1 text-xs">
          <span className={`inline-flex items-center gap-2 font-medium ${statusTextColor}`}>
            {isBusy && isOnline ? (
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
            ) : (
              <PlaybackEqualizer playing={isSpinning && isOnline} tone="accent" size="sm" />
            )}
            {statusLabel}
          </span>
          {durationText && (
            <span className="font-mono tabular-nums text-[#A1A9B3]">
              {durationText}
            </span>
          )}
        </div>

        <div
          key={`${title}|${artist ?? ''}`}
          className="jamify-track-change px-5 sm:px-6 py-5 sm:py-6 flex-1 flex flex-col justify-center space-y-2.5 min-w-0"
        >
          <h2 className="font-display text-2xl sm:text-[26px] font-bold text-[#F5F6F3] leading-[1.1] tracking-[-0.03em] break-words line-clamp-3">
            {title}
          </h2>
          {artist ? (
            <p className="text-sm text-[#A1A9B3] truncate">{artist}</p>
          ) : null}
        </div>

        <div className="px-5 sm:px-6 py-3 border-t border-[#232830] bg-[#101216]/75 flex flex-wrap items-center justify-center sm:justify-between gap-x-4 gap-y-1 text-xs text-[#707884]">
          <span className="truncate">
            Queued by <span className="text-[#A1A9B3]">{addedByName}</span>
          </span>
          {upNextTitle && (
            <span className="truncate max-w-full">
              Next <span className="text-[#F5F6F3]">{upNextTitle}</span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
