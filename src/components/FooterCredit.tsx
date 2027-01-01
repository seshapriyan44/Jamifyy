interface FooterCreditProps {
  className?: string;
}

/**
 * Subtle product signature displayed in Jamify footers.
 * Both names share identical size, weight, color, and visual prominence.
 */
export function FooterCredit({ className = '' }: FooterCreditProps) {
  return (
    <p className={`text-[11px] tracking-[0.01em] text-[#828B99] leading-relaxed ${className}`}>
      <a
        href="https://github.com/seshapriyan44"
        target="_blank"
        rel="noopener noreferrer"
        className="text-[#C9F23D]/85 hover:text-[#C9F23D] hover:underline underline-offset-2 transition-colors"
      >
        Seshapriyan
      </a>{' '}
      built it. <span className="text-[#C9F23D]/85">KAV</span> named it.
    </p>
  );
}
