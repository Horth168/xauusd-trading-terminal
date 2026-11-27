import { useFeed } from '../market/feed';
import { num } from '../lib/format';

const DOT: Record<string, string> = {
  live: 'bg-up live-pulse', delayed: 'bg-gold-400', stale: 'bg-down', closed: 'bg-ink-400',
  connecting: 'bg-ink-400 animate-pulse', reconnecting: 'bg-gold-400 animate-pulse', offline: 'bg-down', error: 'bg-down',
};

/** Compact XAU/USD price + status dot (top bars). Daily change uses the active source's own previous daily close. */
export function MarketPill({ compact = false }: { compact?: boolean }) {
  const tick = useFeed((s) => s.tick);
  const state = useFeed((s) => s.status.state);
  const ref = useFeed((s) => s.dayRef);
  const change = tick && ref ? tick.bid - ref.close : null;
  const pct = change != null && ref ? (change / ref.close) * 100 : null;
  return (
    <div className="flex items-center gap-1.5" title={`XAU/USD spot · ${state}`}>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[state]}`} />
      <span className="num text-[13px] font-semibold text-ink-100">{tick ? num(tick.bid, 2) : '—'}</span>
      {!compact && pct != null && <span className={`num text-[11px] ${pct >= 0 ? 'text-up' : 'text-down'}`}>{pct >= 0 ? '+' : ''}{pct.toFixed(2)}%</span>}
    </div>
  );
}
