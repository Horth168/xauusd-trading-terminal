/** AUREX brand: geometric "A" mark (two faceted gold legs + champagne crossbar) and the wordmark. */

export function AurexMark({ size = 28, className = '' }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={className} aria-hidden="true">
      <rect x="21" y="36" width="22" height="5" fill="#F0DDAA" />
      <polygon points="8,56 27,8 37,8 18,56" fill="#D6B66D" />
      <polygon points="32,20.5 37,8 56,56 46,56" fill="#A88A48" />
    </svg>
  );
}

/** Horizontal logo: mark + AUREX wordmark + optional subtitle. Text colours follow the theme. */
export function AurexLogo({ size = 28, subtitle = true, className = '' }: { size?: number; subtitle?: boolean; className?: string }) {
  return (
    <div className={`flex items-center gap-2.5 ${className}`} aria-label="AUREX — AI Gold Analytics">
      <AurexMark size={size} />
      <div className="leading-none">
        <div className="font-display font-semibold tracking-[0.24em] text-ink-100" style={{ fontSize: size * 0.6 }}>AUREX</div>
        {subtitle && <div className="mt-1 font-medium tracking-[0.3em] text-ink-400" style={{ fontSize: Math.max(8, size * 0.28) }}>AI GOLD ANALYTICS</div>}
      </div>
    </div>
  );
}

/** Loading screen: the mark draws itself once, then the crossbar glints while loading. */
export function Splash({ label }: { label?: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5 bg-ink-950">
      <svg viewBox="0 0 64 64" width={64} height={64} className="aurex-splash" aria-hidden="true">
        <rect className="glint" x="21" y="36" width="22" height="5" fill="#F0DDAA" />
        <path d="M8 56 L27 8 L37 8 L18 56 Z" fill="#D6B66D" stroke="#D6B66D" strokeWidth="0.5" />
        <path d="M32 20.5 L37 8 L56 56 L46 56 Z" fill="#A88A48" stroke="#A88A48" strokeWidth="0.5" />
      </svg>
      <div className="text-center">
        <div className="font-display text-lg font-semibold tracking-[0.3em] text-ink-100">AUREX</div>
        <div className="mt-1 text-[10px] font-medium tracking-[0.32em] text-ink-400">{label ?? 'AI GOLD ANALYTICS'}</div>
      </div>
    </div>
  );
}
