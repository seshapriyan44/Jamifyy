export type BrandLogoVariant = 'horizontal' | 'symbol' | 'compact';
export type BrandLogoTone = 'default' | 'mono-light' | 'mono-dark';

interface BrandLogoProps {
  variant?: BrandLogoVariant;
  tone?: BrandLogoTone;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const SYMBOL_SRC: Record<BrandLogoTone, string> = {
  default: '/brand/jamify-symbol.png',
  'mono-light': '/brand/jamify-symbol-mono-light.png',
  'mono-dark': '/brand/jamify-symbol-mono-dark.png',
};

const WORDMARK_COLOR: Record<BrandLogoTone, string> = {
  default: 'text-[#F5F6F3]',
  'mono-light': 'text-[#F5F6F3]',
  'mono-dark': 'text-[#0A0B0D]',
};

/**
 * Official Jamify brand symbol rendered directly from the supplied artwork
 * (transparent PNG extracted cleanly without redrawing or simplifying).
 */
export function JamifySymbol({
  size = 32,
  tone = 'default',
  className = '',
}: {
  size?: number;
  tone?: BrandLogoTone;
  className?: string;
}) {
  return (
    <img
      src={SYMBOL_SRC[tone]}
      alt=""
      width={size}
      height={size}
      decoding="async"
      draggable={false}
      aria-hidden="true"
      className={`shrink-0 object-contain select-none ${className}`}
      style={{ width: size, height: size }}
    />
  );
}

/**
 * Primary Jamify brand lockup supporting horizontal, compact mobile, symbol-only,
 * and monochrome light/dark variants using the official supplied artwork.
 */
export function BrandLogo({
  variant = 'horizontal',
  tone = 'default',
  size = 'md',
  className = '',
}: BrandLogoProps) {
  const iconSize =
    variant === 'compact'
      ? 26
      : size === 'sm'
        ? 28
        : size === 'lg'
          ? 40
          : 34;

  const wordmarkClass =
    variant === 'compact'
      ? 'text-[15px] tracking-[-0.02em]'
      : size === 'sm'
        ? 'text-[16px] tracking-[-0.02em]'
        : size === 'lg'
          ? 'text-[22px] tracking-[-0.03em]'
          : 'text-[18px] tracking-[-0.025em]';

  const gapClass = variant === 'compact' ? 'gap-2' : 'gap-2.5';

  if (variant === 'symbol') {
    return (
      <span
        className={`inline-flex items-center shrink-0 select-none ${className}`}
        role="img"
        aria-label="Jamify"
      >
        <JamifySymbol size={iconSize} tone={tone} />
      </span>
    );
  }

  return (
    <span
      className={`group inline-flex items-center ${gapClass} whitespace-nowrap shrink-0 select-none ${className}`}
    >
      <JamifySymbol
        size={iconSize}
        tone={tone}
        className="transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-105"
      />
      <span
        className={`${wordmarkClass} font-display font-bold leading-none ${WORDMARK_COLOR[tone]}`}
      >
        Jamify
      </span>
    </span>
  );
}
