/** Historical trade replay: steps through backtest trades and draws each one on the real candles around it. */
import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, Pause, Play } from 'lucide-react';
import type { Bar } from '../market/types';
import type { Trade } from './engine';
import { useChartTheme } from './charts';
import { fmtDateTime } from '../lib/time';
import { num, pnlClass, signedUsd } from '../lib/format';

const indexAt = (bars: Bar[], t: number) => {
  let lo = 0, hi = bars.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bars[m].time <= t) lo = m; else hi = m - 1; }
  return lo;
};

export function TradeReplay({ bars, trades, tz, onInspect }: { bars: Bar[] | null; trades: Trade[]; tz: string; onInspect?: (t: Trade) => void }) {
  const [k, setK] = useState(0);
  const [playing, setPlaying] = useState(false);
  const c = useChartTheme();
  const t = trades[Math.min(k, trades.length - 1)];

  useEffect(() => { setK(0); setPlaying(false); }, [trades]);
  useEffect(() => {
    if (!playing) return;
    const h = setInterval(() => setK((x) => { if (x >= trades.length - 1) { setPlaying(false); return x; } return x + 1; }), 1600);
    return () => clearInterval(h);
  }, [playing, trades.length]);

  const view = useMemo(() => {
    if (!bars?.length || !t) return null;
    const ei = indexAt(bars, t.entryTime), xi = indexAt(bars, t.exitTime);
    const a = Math.max(0, ei - 30), b = Math.min(bars.length - 1, xi + 12);
    let slice = bars.slice(a, b + 1);
    const offset = a;
    let step = 1;
    if (slice.length > 220) { step = Math.ceil(slice.length / 220); slice = slice.filter((_, i) => i % step === 0); }
    const prices = slice.flatMap((x) => [x.high, x.low]).concat([t.entryPrice, t.exitPrice, ...(Number.isFinite(t.initialSl) ? [t.initialSl] : []), ...t.tps]);
    const lo = Math.min(...prices), hi = Math.max(...prices);
    return { slice, ei: (ei - offset) / step, xi: (xi - offset) / step, lo: lo - (hi - lo) * 0.05, hi: hi + (hi - lo) * 0.05, step };
  }, [bars, t]);

  if (!trades.length) return null;
  const W = 720, H = 260, padR = 58;
  const plotW = W - padR;

  return (
    <div className="card min-w-0 p-3 md:p-4">
      <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="text-sm font-semibold text-ink-100">Trade replay</h3>
        <span className="text-[11px] leading-snug text-ink-400">real candles around each trade · signal on close, fill next open</span>
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <button className="btn-icon" aria-label="Previous trade" onClick={() => setK((x) => Math.max(0, x - 1))} disabled={k === 0}><ChevronLeft size={16} /></button>
          <button className={`btn-icon ${playing ? 'on' : ''}`} aria-label={playing ? 'Pause' : 'Play'} onClick={() => setPlaying((p) => !p)}>{playing ? <Pause size={15} /> : <Play size={15} />}</button>
          <button className="btn-icon" aria-label="Next trade" onClick={() => setK((x) => Math.min(trades.length - 1, x + 1))} disabled={k >= trades.length - 1}><ChevronRight size={16} /></button>
          <span className="num min-w-[64px] px-1 text-center text-xs text-ink-300">{k + 1} / {trades.length}</span>
          {onInspect && t && <button className="btn h-10 px-3 text-xs md:h-8 md:px-2" onClick={() => onInspect(t)}><Eye size={13} /> Main chart</button>}
        </div>
      </div>
      <input type="range" min={0} max={trades.length - 1} value={k} onChange={(e) => { setPlaying(false); setK(Number(e.target.value)); }} className="mb-2 w-full accent-gold-500" aria-label="Trade" />
      {t && (
        <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs leading-snug [&>span]:min-w-0 [&>span]:break-words">
          <span className={t.side === 'long' ? 'font-semibold text-up' : 'font-semibold text-down'}>#{t.id} {t.side.toUpperCase()}</span>
          <span className="text-ink-400">Entry <b className="num text-ink-100">{num(t.entryPrice)}</b> · {fmtDateTime(t.entryTime, tz)}</span>
          <span className="text-ink-400">Exit <b className="num text-ink-100">{num(t.exitPrice)}</b> · {fmtDateTime(t.exitTime, tz)} ({t.fills.map((f) => f.reason).join('+') || t.exitReason})</span>
          <span className="text-ink-400">SL <b className="num text-down">{Number.isFinite(t.initialSl) ? num(t.initialSl) : '—'}</b></span>
          <span className="text-ink-400">TP <b className="num text-up">{t.tps.length ? t.tps.map((x) => num(x)).join(' / ') : '—'}</b></span>
          <span className={`num font-semibold ${pnlClass(t.pnl)}`}>{signedUsd(t.pnl)}{Number.isFinite(t.rMultiple) ? ` (${t.rMultiple.toFixed(2)}R)` : ''}</span>
        </div>
      )}
      {!view ? (
        <p className="rounded-xl bg-ink-900 p-4 text-xs leading-relaxed text-ink-400">Candles are not in memory for this result (loaded from history). Run the backtest again to replay trades on the chart, or use “Main chart”.</p>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full rounded-xl bg-ink-900" role="img" aria-label={`Trade ${t.id} replay`}>
          {(() => {
            const n = view.slice.length;
            const cw = plotW / Math.max(n, 1);
            const y = (p: number) => 8 + ((view.hi - p) / (view.hi - view.lo || 1)) * (H - 24);
            const x = (i: number) => i * cw + cw / 2;
            const lines: { p: number; color: string; label: string; dash?: string }[] = [
              { p: t.entryPrice, color: c.gold, label: 'Entry' },
              ...(Number.isFinite(t.initialSl) ? [{ p: t.initialSl, color: c.down, label: 'SL', dash: '4 3' }] : []),
              ...t.tps.map((p, i) => ({ p, color: c.up, label: t.tps.length > 1 ? `TP${i + 1}` : 'TP', dash: '4 3' })),
            ];
            return (
              <>
                <rect x={x(view.ei) - cw / 2} y={0} width={Math.max(cw, x(view.xi) - x(view.ei) + cw)} height={H} fill={t.pnl >= 0 ? c.up : c.down} opacity={0.07} />
                {view.slice.map((b, i) => {
                  const up = b.close >= b.open;
                  const col = up ? c.up : c.down;
                  const top = y(Math.max(b.open, b.close)), bot = y(Math.min(b.open, b.close));
                  return (
                    <g key={b.time}>
                      <line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)} stroke={col} strokeWidth={1} />
                      <rect x={x(i) - Math.max(cw * 0.35, 0.5)} y={top} width={Math.max(cw * 0.7, 1)} height={Math.max(bot - top, 1)} fill={col} />
                    </g>
                  );
                })}
                {lines.map((l) => (
                  <g key={l.label}>
                    <line x1={0} x2={plotW} y1={y(l.p)} y2={y(l.p)} stroke={l.color} strokeWidth={1} strokeDasharray={l.dash} opacity={0.9} />
                    <text x={plotW + 4} y={y(l.p) + 3} fontSize={10} fill={l.color}>{l.label} {l.p.toFixed(2)}</text>
                  </g>
                ))}
                <polygon points={t.side === 'long'
                  ? `${x(view.ei)},${y(t.entryPrice) + 2} ${x(view.ei) - 5},${y(t.entryPrice) + 11} ${x(view.ei) + 5},${y(t.entryPrice) + 11}`
                  : `${x(view.ei)},${y(t.entryPrice) - 2} ${x(view.ei) - 5},${y(t.entryPrice) - 11} ${x(view.ei) + 5},${y(t.entryPrice) - 11}`} fill={c.gold} />
                <circle cx={x(view.xi)} cy={y(t.exitPrice)} r={4} fill="none" stroke={t.pnl >= 0 ? c.up : c.down} strokeWidth={2} />
                <line x1={x(view.ei)} y1={y(t.entryPrice)} x2={x(view.xi)} y2={y(t.exitPrice)} stroke={c.text} strokeWidth={1} strokeDasharray="2 3" opacity={0.6} />
                {view.step > 1 && <text x={6} y={H - 6} fontSize={10} fill={c.tick}>showing every {view.step}th candle</text>}
              </>
            );
          })()}
        </svg>
      )}
    </div>
  );
}
