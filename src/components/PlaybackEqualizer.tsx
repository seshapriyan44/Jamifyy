interface PlaybackEqualizerProps {
  playing: boolean;
  tone?: 'accent' | 'subtle';
  size?: 'sm' | 'md';
  label?: string;
}

const BAR_DELAYS = ['0ms', '140ms', '70ms', '210ms'];
const BAR_REST_SCALE = [0.28, 0.52, 0.34, 0.44];

/**
 * Minimal 4-bar playback indicator driven strictly by real active playback state.
 * Uses compositor-only scaleY transforms and rests cleanly when paused or idle.
 */
export function PlaybackEqualizer({
  playing,
  tone = 'accent',
  size = 'sm',
  label,
}: PlaybackEqualizerProps) {
  const heightClass = size === 'md' ? 'h-4' : 'h-3';
  const barWidth = size === 'md' ? 'w-[2.5px]' : 'w-[2px]';
  const colorClass = tone === 'accent' ? 'bg-[#C9F23D]' : 'bg-[#A1A9B3]';

  return (
    <span
      className={`inline-flex items-end gap-[2px] ${heightClass} shrink-0`}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {BAR_DELAYS.map((delay, idx) => (
        <span
          key={idx}
          className={`${barWidth} h-full origin-bottom ${colorClass} transition-transform duration-300 ease-out ${
            playing ? 'jamify-eq-bar' : ''
          }`}
          style={{
            animationDelay: playing ? delay : undefined,
            transform: playing ? undefined : `scaleY(${BAR_REST_SCALE[idx]})`,
          }}
        />
      ))}
    </span>
  );
}
