import { useEffect, useRef, useState } from 'react';
import { useFeed } from '../market/feed';
import { useSettings } from '../store/settings';
import { fmtTime, sessionState, TIMEZONES, goldMarketLikelyOpen } from '../lib/time';
import { num } from '../lib/format';
import { fmtAge } from '../market/constants';
import { Select } from './ui';

const STATE_STYLE: Record<string, { dot: string; label: string; text: string }> = {
  live: { dot: 'bg-up live-pulse', label: 'LIVE', text: 'text-up' },
  delayed: { dot: 'bg-gold-400', label: 'DELAYED', text: 'text-gold-300' },
  stale: { dot: 'bg-down', label: 'STALE', text: 'text-down' },
  closed: { dot: 'bg-ink-400', label: 'MARKET CLOSED', text: 'text-ink-300' },
  connecting: { dot: 'bg-ink-400 animate-pulse', label: 'CONNECTING', text: 'text-ink-300' },
  reconnecting: { dot: 'bg-gold-500 animate-pulse', label: 'RECONNECTING', text: 'text-gold-300' },
  offline: { dot: 'bg-down', label: 'OFFLINE', text: 'text-down' },
  error: { dot: 'bg-down', label: 'ERROR', text: 'text-down' },
};

/** Truthful feed state: LIVE only for a streamed price ≤15 s old; otherwise DELAYED / STALE with the real age. */
export function FeedBadge({ compact = false }: { compact?: boolean }) {
  const status = useFeed((s) => s.status);
  const age = useFeed((s) => s.ageSec);
  const st = STATE_STYLE[status.state];
  const detail = status.detail ?? 'Connecting to data source…';
  const showAge = age != null && (status.state === 'delayed' || status.state === 'stale' || status.state === 'closed');
  return (
    <div className="flex min-w-0 items-center gap-1.5" title={`${detail}${age != null ? ` · price age ${fmtAge(age)}` : ''}`}>
      <span className={`h-2 w-2 shrink-0 rounded-full ${st.dot}`} />
      <span className={`whitespace-nowrap text-[11px] font-semibold tracking-wide ${st.text}`}>{st.label}</span>
      {showAge && <span className="whitespace-nowrap font-mono text-[11px] text-ink-400">{fmtAge(age!)}</span>}
      {!compact && <span className="min-w-0 truncate text-[11px] text-ink-400" title={detail}>{detail}</span>}
    </div>
  );
}

export function PriceTicker() {
  const tick = useFeed((s) => s.tick);
  const prev = useFeed((s) => s.prevBid);
  const digits = useFeed((s) => s.symbol.digits);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !tick || prev == null || tick.bid === prev) return;
    el.classList.remove('flash-up', 'flash-down');
    void el.offsetWidth;
    el.classList.add(tick.bid > prev ? 'flash-up' : 'flash-down');
  }, [tick, prev]);
  if (!tick) return <span className="font-mono text-sm text-ink-400">—</span>;
  const spread = tick.ask != null ? (tick.ask - tick.bid) * 10 ** digits : null;
  return (
    <div className="flex items-center gap-2 font-mono text-xs">
      <span ref={ref} className={`rounded px-1 text-sm font-semibold ${prev != null && tick.bid < prev ? 'text-down' : 'text-up'}`}>{num(tick.bid, digits)}</span>
      {tick.ask != null ? (
        <>
          <span className="text-ink-400">Bid</span>
          <span className="text-info">{num(tick.ask, digits)}</span>
          <span className="text-ink-400">Ask · {spread!.toFixed(0)} pts</span>
        </>
      ) : <span className="text-ink-400">spot · no bid/ask</span>}
    </div>
  );
}

export function StatusBar() {
  const tz = useSettings((s) => s.timezone);
  const set = useSettings((s) => s.set);
  const lastUpdate = useFeed((s) => s.lastUpdate);
  const [now, setNow] = useState(Date.now() / 1000);
  useEffect(() => { const id = setInterval(() => setNow(Date.now() / 1000), 1000); return () => clearInterval(id); }, []);
  const sessions = sessionState(now);
  const hours = useFeed((s) => s.hours);
  const marketOpen = hours ? hours.open : goldMarketLikelyOpen(now);
  return (
    <div className="flex h-8 shrink-0 items-center gap-3 overflow-x-auto border-t border-white/[0.06] bg-ink-900 px-2 text-[11px] text-ink-400">
      <div className="hidden min-w-0 max-w-[45%] shrink md:block"><FeedBadge /></div>
      <div className="shrink-0 md:hidden"><FeedBadge compact /></div>
      {lastUpdate && <span className="shrink-0">updated {fmtTime(lastUpdate / 1000, tz, true)}</span>}
      <span className="shrink-0">{marketOpen ? 'Gold market open' : 'Gold market closed'}</span>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {sessions.map((s) => (
          <span key={s.name} className="flex items-center gap-1" title={`${s.name}: ${fmtTime(s.openAt, tz)}–${fmtTime(s.closeAt, tz)} (${tz})`}>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: s.isOpen ? s.color : '#3a3a43' }} />
            <span className={s.isOpen ? 'text-ink-200' : ''}>{s.name}</span>
          </span>
        ))}
        <span className="font-mono text-ink-200">{fmtTime(now, tz, true)}</span>
        <div className="w-[150px]">
          <Select size="sm" value={tz} onChange={(v) => set({ timezone: v })} label="Chart timezone" title="Chart timezone"
            className="[&&]:!h-6 [&&]:!min-h-[24px] [&&]:!rounded-md [&&]:!px-2 [&&]:!py-0 [&&]:!text-[11px] [&&]:!text-ink-200"
            options={TIMEZONES.map((z) => ({ value: z.id, label: z.label }))} />
        </div>
      </div>
    </div>
  );
}
