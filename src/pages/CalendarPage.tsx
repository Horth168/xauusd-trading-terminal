import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BarChart3, ChevronLeft, ChevronRight, Plus, Trophy, TrendingDown } from 'lucide-react';
import { Empty, Modal, PageHeader, Skeleton, Stat } from '../components/ui';
import { useCollection } from '../lib/db';
import { useSettings } from '../store/settings';
import { useResolvedTheme, token } from '../store/theme';
import { dailyPnl, netOf, resultOf, type JournalTrade } from '../journal/stats';
import { compactSigned, heatAlpha, monthGrid, monthSummary, shiftMonth, WEEKDAYS, type DayAgg } from '../journal/analytics';
import { TradeForm } from '../journal/TradeForm';
import { dayKey, fmtTime, fromLocalInput } from '../lib/time';
import { num, pct, pnlClass, signedUsd, usd } from '../lib/format';

const fmtDay = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

export default function CalendarPage() {
  const tz = useSettings((s) => s.timezone);
  const theme = useResolvedTheme((s) => s.theme);
  const trades = useCollection<JournalTrade>('trades');
  const today = dayKey(Date.now() / 1000, tz);
  const [ym, setYm] = useState(today.slice(0, 7));
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Partial<JournalTrade> | null>(null);

  const ms = useMemo(() => monthSummary(trades.items, ym, tz), [trades.items, ym, tz]);
  const weeks = useMemo(() => monthGrid(ym), [ym]);
  const allDays = useMemo(() => dailyPnl(trades.items, tz), [trades.items, tz]);
  const allBest = useMemo(() => [...allDays].filter((d) => d.pnl > 0).sort((a, b) => b.pnl - a.pnl).slice(0, 3), [allDays]);
  const allWorst = useMemo(() => [...allDays].filter((d) => d.pnl < 0).sort((a, b) => a.pnl - b.pnl).slice(0, 3), [allDays]);
  const dayTrades = useMemo(() => (selected ? trades.items.filter((t) => dayKey(t.date, tz) === selected).sort((a, b) => a.date - b.date) : []), [selected, trades.items, tz]);
  // colours re-read on theme change
  const colors = useMemo(() => ({ up: (a: number) => token('up', a), down: (a: number) => token('down', a) }), [theme]); // eslint-disable-line react-hooks/exhaustive-deps

  const [y, m] = ym.split('-').map(Number);
  const monthLabel = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const weekTotals = weeks.map((w) => {
    const ds = w.filter(Boolean).map((d) => ms.days.get(d!)).filter(Boolean) as DayAgg[];
    return { from: w.find(Boolean)!, to: [...w].reverse().find(Boolean)!, pnl: ds.reduce((a, d) => a + d.pnl, 0), count: ds.reduce((a, d) => a + d.count, 0) };
  });
  const dayStats = selected ? ms.days.get(selected) ?? allDays.find((d) => d.day === selected) : undefined;

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="P&L Calendar" subtitle={`Daily net P&L by close time · days in ${tz}`} actions={
        <div className="flex items-center gap-1">
          <button className="btn-icon h-11 w-11 hover:bg-white/[0.06] active:scale-90 md:h-9 md:w-9" aria-label="Previous month" onClick={() => setYm(shiftMonth(ym, -1))}><ChevronLeft size={18} /></button>
          <span className="min-w-[9.5rem] px-1 text-center text-sm font-semibold text-ink-100" aria-live="polite">{monthLabel}</span>
          <button className="btn-icon h-11 w-11 hover:bg-white/[0.06] active:scale-90 md:h-9 md:w-9" aria-label="Next month" onClick={() => setYm(shiftMonth(ym, 1))}><ChevronRight size={18} /></button>
          <button className="btn ml-1 h-11 md:h-9" disabled={ym === today.slice(0, 7)} onClick={() => setYm(today.slice(0, 7))}>Today</button>
        </div>} />

      <div className="stagger mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-8">
        <Stat label="Total net P&L" value={signedUsd(ms.totalNet)} tone={ms.totalNet > 0 ? 'up' : ms.totalNet < 0 ? 'down' : null} sub={`${ms.tradingDays} trading day${ms.tradingDays === 1 ? '' : 's'}`} />
        <Stat label="Net profit" value={usd(ms.netProfit)} tone="up" sub="sum of winning days" />
        <Stat label="Net loss" value={usd(ms.netLoss)} tone="down" sub="sum of losing days" />
        <Stat label="Win / loss / BE days" value={<span><span className="text-up">{ms.winningDays}</span> / <span className="text-down">{ms.losingDays}</span> / <span className="text-ink-300">{ms.breakevenDays}</span></span>} />
        <Stat label="Trades" value={ms.totalTrades} sub={ms.totalTrades ? `win rate ${pct(ms.winRate)}` : 'no trades'} />
        <Stat label="Avg daily P&L" value={ms.tradingDays ? signedUsd(ms.avgDaily) : '—'} tone={ms.avgDaily > 0 ? 'up' : ms.avgDaily < 0 ? 'down' : null} sub="per trading day" />
        <Stat label="Best day" value={ms.bestDay ? signedUsd(ms.bestDay.pnl) : '—'} sub={ms.bestDay?.day ?? 'no winning day'} tone="up" />
        <Stat label="Worst day" value={ms.worstDay ? signedUsd(ms.worstDay.pnl) : '—'} sub={ms.worstDay?.day ?? 'no losing day'} tone="down" />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
        <div className="min-w-0">
          <div className="card overflow-hidden p-1.5 sm:p-2.5">
            {trades.loading && <div className="grid grid-cols-7 gap-1 p-0.5" aria-busy="true">{Array.from({ length: 35 }, (_, i) => <Skeleton key={i} className="h-[56px] sm:h-[84px]" />)}</div>}
            <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-medium uppercase tracking-wider text-ink-400 sm:grid-cols-[repeat(7,minmax(0,1fr))_80px] sm:text-[11px]">
              {WEEKDAYS.map((d) => <div key={d} className="py-1.5">{d}</div>)}<div className="hidden py-1.5 sm:block">Week</div>
            </div>
            {!trades.loading && weeks.map((w, wi) => (
              <div key={wi} className="mt-1 grid grid-cols-7 gap-1 p-0.5 sm:grid-cols-[repeat(7,minmax(0,1fr))_80px]">
                {w.map((d, i) => {
                  if (!d) return <div key={i} />;
                  const v = ms.days.get(d);
                  const a = v ? heatAlpha(v.pnl, ms.maxAbs) : 0;
                  const bg = v ? (v.pnl > 0 ? colors.up(a) : v.pnl < 0 ? colors.down(a) : undefined) : undefined;
                  return (
                    <button key={d} onClick={() => setSelected(d)} style={bg ? { background: bg } : undefined}
                      aria-label={`${d}${v ? `: ${signedUsd(v.pnl)}, ${v.count} trades` : ': no trades'}`} aria-current={d === today ? 'date' : undefined} aria-pressed={selected === d}
                      className={`flex min-h-[56px] min-w-0 flex-col overflow-hidden rounded-lg border p-1 text-left outline-none transition-[transform,border-color,box-shadow,filter] duration-200 ease-out hover:brightness-125 focus-visible:ring-2 focus-visible:ring-gold-400/60 active:scale-[0.94] sm:min-h-[84px] sm:rounded-xl sm:p-1.5 ${v ? (v.pnl === 0 ? 'bg-ink-700/60' : '') : 'bg-ink-900 hover:bg-ink-800'} ${selected === d ? 'border-gold-400 shadow-[0_0_0_1px_rgb(var(--gold-400)/0.6),0_8px_20px_-10px_rgb(var(--gold-500)/0.6)]' : 'border-white/5 hover:border-white/20'} ${d === today && selected !== d ? 'ring-2 ring-gold-500/60 ring-offset-1 ring-offset-ink-850' : ''}`}>
                      <span className={`text-[10px] sm:text-[11px] ${d === today ? 'inline-flex h-4 min-w-[16px] items-center justify-center self-start rounded-full bg-gold-500/90 px-1 font-bold text-obsidian sm:h-5 sm:min-w-[20px]' : 'text-ink-300'}`}>{Number(d.slice(8))}</span>
                      {v && <>
                        <span className={`num mt-auto truncate text-[10px] font-semibold sm:hidden ${pnlClass(v.pnl)}`}>{compactSigned(v.pnl)}</span>
                        <span className={`num mt-auto hidden truncate text-xs font-semibold sm:block ${pnlClass(v.pnl)}`}>{signedUsd(v.pnl)}</span>
                        <span className="truncate text-[9px] text-ink-300 sm:text-[10px]">{v.count}<span className="hidden sm:inline"> trade{v.count > 1 ? 's' : ''}</span><span className="sm:hidden">t</span></span>
                      </>}
                    </button>
                  );
                })}
                <div className="hidden min-w-0 flex-col justify-center rounded-lg bg-ink-900 p-1.5 text-right sm:flex">
                  <span className={`num truncate text-[11px] font-semibold ${pnlClass(weekTotals[wi].pnl)}`}>{weekTotals[wi].count ? signedUsd(weekTotals[wi].pnl) : '—'}</span>
                  <span className="text-[10px] text-ink-400">{weekTotals[wi].count} trades</span>
                </div>
              </div>
            ))}
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 pb-1 text-[10px] text-ink-400">
              <span className="flex items-center gap-1"><span className="h-3 w-3 rounded" style={{ background: colors.up(0.6) }} /> profit</span>
              <span className="flex items-center gap-1"><span className="h-3 w-3 rounded" style={{ background: colors.down(0.6) }} /> loss</span>
              <span className="flex items-center gap-1"><span className="h-3 w-3 rounded bg-ink-700/60" /> break-even</span>
              <span className="flex items-center gap-1"><span className="h-3 w-3 rounded border border-white/10 bg-ink-900" /> no trades</span>
              <span>· stronger colour = larger |P&L|</span>
            </div>
          </div>

          {/* Phone: weekly totals as a list (the week column is hidden below 640px) */}
          <div className="card mt-3 divide-y divide-white/5 sm:hidden">
            {weekTotals.map((w, i) => (
              <div key={i} className="flex min-h-[44px] items-center justify-between gap-3 px-4 py-2 text-xs">
                <span className="min-w-0 text-ink-400">Week {i + 1} · {Number(w.from.slice(8))}–{Number(w.to.slice(8))}</span>
                <span className="shrink-0"><span className="mr-2 text-ink-400">{w.count} trades</span><span className={`num font-semibold ${pnlClass(w.pnl)}`}>{w.count ? signedUsd(w.pnl) : '—'}</span></span>
              </div>
            ))}
          </div>
        </div>

        <div className="space-y-4">
          <div className="card p-4 text-xs md:p-5">
            <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-ink-100"><Trophy size={14} className="text-gold-400" /> Best days (all time)</h3>
            {!allBest.length && <p className="text-ink-400">No winning days recorded yet.</p>}
            {allBest.map((d) => <DayLink key={d.day} d={d} onClick={() => { setYm(d.day.slice(0, 7)); setSelected(d.day); }} />)}
            <h3 className="mb-2 mt-3 flex items-center gap-1.5 text-sm font-semibold text-ink-100"><TrendingDown size={14} className="text-down" /> Worst days (all time)</h3>
            {!allWorst.length && <p className="text-ink-400">No losing days recorded yet.</p>}
            {allWorst.map((d) => <DayLink key={d.day} d={d} onClick={() => { setYm(d.day.slice(0, 7)); setSelected(d.day); }} />)}
          </div>
          <Link to="/analytics" className="card card-link flex min-h-[52px] items-center gap-2 p-4 text-sm text-ink-200 hover:border-gold-500/40"><BarChart3 size={16} className="text-gold-300" /> Full performance analytics <ChevronRight size={14} className="ml-auto" /></Link>
        </div>
      </div>

      {selected && !editing && (
        <Modal open onClose={() => setSelected(null)} title={fmtDay(selected)}
          footer={<button className="btn-gold" onClick={() => setEditing({ date: fromLocalInput(`${selected}T12:00`, tz) })}><Plus size={14} /> Record trade on this day</button>}>
          {dayStats && (
            <div className="stagger mb-3 grid grid-cols-3 gap-2 text-center">
              <div className="card-quiet p-2"><div className="eyebrow">Net</div><div className={`num text-sm font-semibold ${pnlClass(dayStats.pnl)}`}>{signedUsd(dayStats.pnl)}</div></div>
              <div className="card-quiet p-2"><div className="eyebrow">Trades</div><div className="num text-sm font-semibold text-ink-100">{dayStats.count}</div></div>
              <div className="card-quiet p-2"><div className="eyebrow">Win rate</div><div className="num text-sm font-semibold text-ink-100">{pct((dayStats.wins / dayStats.count) * 100, 0)}</div></div>
            </div>
          )}
          {!dayTrades.length ? <Empty>No trades on this day yet.<span className="text-xs">Tap “Record trade on this day” to add one.</span></Empty> : (
            <div className="stagger space-y-1.5">
              {dayTrades.map((t) => (
                <button key={t.id} className="flex min-h-[52px] w-full items-center gap-3 rounded-xl border border-white/[0.05] bg-ink-800 px-3 py-2.5 text-left text-xs transition-[background-color,transform] duration-150 hover:bg-ink-700 active:scale-[0.98]" onClick={() => setEditing(t)}>
                  <span className={`w-9 shrink-0 font-bold ${t.side === 'buy' ? 'text-up' : 'text-down'}`}>{t.side.toUpperCase()}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words leading-snug text-ink-100">{t.lots} {t.instrument}{t.strategy ? ` · ${t.strategy}` : ''}</span>
                    <span className="block break-words leading-snug text-ink-400">{t.openTime ? `${fmtTime(t.openTime, tz)} → ` : ''}{fmtTime(t.date, tz)} · {num(t.entry)} → {num(t.exit)} · {resultOf(t)}</span>
                  </span>
                  <span className={`num shrink-0 font-semibold ${pnlClass(netOf(t))}`}>{signedUsd(netOf(t))}</span>
                </button>
              ))}
            </div>
          )}
        </Modal>
      )}
      {editing && <TradeForm trade={editing} onClose={() => setEditing(null)} />}
      {trades.error && <p className="mt-3 text-sm text-down">{trades.error}</p>}
    </div>
  );
}

function DayLink({ d, onClick }: { d: { day: string; pnl: number; count: number }; onClick: () => void }) {
  return (
    <button className="-mx-2 flex min-h-[44px] w-[calc(100%+1rem)] items-center justify-between gap-2 rounded-lg px-2 transition-[background-color,color,transform] duration-150 hover:bg-white/[0.04] hover:text-gold-300 active:scale-[0.98] md:min-h-[36px]" onClick={onClick}>
      <span className="min-w-0">{d.day} <span className="text-ink-400">· {d.count}t</span></span><span className={`num ${pnlClass(d.pnl)}`}>{signedUsd(d.pnl)}</span>
    </button>
  );
}
