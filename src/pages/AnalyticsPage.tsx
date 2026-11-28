import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BookOpenText, CalendarDays, Plus } from 'lucide-react';
import { Empty, PageHeader, Segmented, Skeleton, Stat } from '../components/ui';
import { CountBars, EquityChart, PnlBars, downsample } from '../components/charts';
import { useCollection } from '../lib/db';
import { useSettings } from '../store/settings';
import { dailyPnl, groupPnl, netOf, periodRange, splitCashflows, type AccountBalance, type CashFlow, type JournalTrade, type Period } from '../journal/stats';
import { ANALYTICS_PERIODS, NO_STRATEGY, SESSION_HOURS, fmtDuration, performance, pnlHistogram, sessionLabelInTz, type Group } from '../journal/analytics';
import { PeriodPicker, defaultCustomRange } from '../journal/PeriodPicker';
import { TradeForm } from '../journal/TradeForm';
import { fmtDate } from '../lib/time';
import { monthlyExits, type MonthExits } from '../journal/exits';
import { num, pct, pnlClass, signedUsd, usd } from '../lib/format';

type BarsBy = 'day' | 'week' | 'month';

export default function AnalyticsPage() {
  const tz = useSettings((s) => s.timezone);
  const trades = useCollection<JournalTrade>('trades');
  const cash = useCollection<CashFlow | AccountBalance>('cashflows');
  const [period, setPeriod] = useState<Period>('thisMonth');
  const [custom, setCustom] = useState(defaultCustomRange);
  const [barsBy, setBarsBy] = useState<BarsBy>('day');
  const [adding, setAdding] = useState(false);

  const [from, to] = periodRange(period, tz, Date.now() / 1000, custom);
  const flows = useMemo(() => splitCashflows(cash.items).flows, [cash.items]);
  const perf = useMemo(() => performance(trades.items, flows, tz, from, to), [trades.items, flows, tz, from, to]);
  const inPeriod = useMemo(() => trades.items.filter((t) => t.date >= from && t.date < to), [trades.items, from, to]);
  const s = perf.summary;

  const bars = useMemo(() => barsBy === 'day'
    ? dailyPnl(inPeriod, tz).map((d) => ({ label: d.day.slice(5), pnl: Math.round(d.pnl * 100) / 100 }))
    : groupPnl(inPeriod, tz, barsBy).map((g) => ({ ...g, pnl: Math.round(g.pnl * 100) / 100 })), [inPeriod, tz, barsBy]);
  const curve = useMemo(() => downsample(perf.curve.map((c) => ({ label: fmtDate(c.time, tz), equity: Math.round(c.cum * 100) / 100 })), 800), [perf.curve, tz]);
  const hist = useMemo(() => pnlHistogram(inPeriod.map(netOf)).map((b) => ({ label: b.label, count: b.count, sign: b.from >= 0 ? 1 : -1 })), [inPeriod]);
  const months = useMemo(() => monthlyExits(trades.items, tz).slice(-12).reverse(), [trades.items, tz]);
  const toBars = (g: Group[]) => g.map((x) => ({ label: x.key, pnl: x.pnl }));

  const periodLabel = period === 'custom' ? 'custom range' : undefined;
  const loading = trades.loading;

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Performance" subtitle="Analytics computed only from the trades in your journal"
        actions={<>
          <Link to="/journey" className="btn h-11 md:h-9"><BookOpenText size={14} /> Journal</Link>
          <Link to="/calendar" className="btn h-11 md:h-9"><CalendarDays size={14} /> Calendar</Link>
        </>} />
      <div className="mb-4"><PeriodPicker value={period} onChange={setPeriod} custom={custom} onCustom={setCustom} tz={tz} periods={ANALYTICS_PERIODS} /></div>

      {loading ? (
        <div className="space-y-4" aria-busy="true" aria-label="Loading analytics">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-24 rounded-2xl" />)}</div>
          <div className="grid gap-4 lg:grid-cols-2"><Skeleton className="h-72 rounded-2xl" /><Skeleton className="h-72 rounded-2xl" /></div>
        </div>
      ) : trades.error ? <p className="p-6 text-center text-sm text-down">{trades.error}</p> : !inPeriod.length ? (
        <Empty>
          <p>No trades recorded {periodLabel ? `in this ${periodLabel}` : 'in this period'}.</p>
          <p className="text-xs">Analytics appear once you record trades. {trades.items.length > 0 && 'Try a longer period, e.g. All time.'}</p>
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            {trades.items.length > 0 && <button className="btn h-11 md:h-9" onClick={() => setPeriod('all')}>Show all time</button>}
            <button className="btn-gold h-11 md:h-9" onClick={() => setAdding(true)}><Plus size={14} /> Record trade</button>
          </div>
        </Empty>
      ) : (
        <>
          <div className="stagger grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Total net P&L" value={signedUsd(s.netPnl)} tone={s.netPnl > 0 ? 'up' : s.netPnl < 0 ? 'down' : null} sub={`${s.totalTrades} trades`} />
            <Stat label="Wins / losses" value={<span><span className="text-up">{s.wins}</span> / <span className="text-down">{s.losses}</span></span>} sub={s.breakeven ? `${s.breakeven} break-even` : undefined} />
            <Stat label="Win rate" value={pct(s.winRate)} sub="wins ÷ all trades" />
            <Stat label="Profit factor" value={Number.isFinite(perf.profitFactor) ? num(perf.profitFactor) : '∞'} sub="gross win ÷ gross loss (net)" />
            <Stat label="Average R:R" value={perf.r.avgR == null ? '—' : `${perf.r.avgR.toFixed(2)}R`} tone={perf.r.avgR == null ? null : perf.r.avgR > 0 ? 'up' : 'down'}
              sub={perf.r.nR ? `realized, ${perf.r.nR} trade${perf.r.nR === 1 ? '' : 's'} with SL${perf.r.avgPlanned != null ? ` · planned ${perf.r.avgPlanned.toFixed(2)}` : ''}` : 'needs trades with a stop loss'} />
            <Stat label="Max drawdown" value={usd(perf.drawdown.amount)} tone={perf.drawdown.amount ? 'down' : null} sub="on cumulative realized P&L" />
            <Stat label="Equity growth" value={perf.equityGrowthPct == null ? '—' : `${perf.equityGrowthPct >= 0 ? '+' : ''}${perf.equityGrowthPct.toFixed(2)}%`} tone={perf.equityGrowthPct == null ? null : perf.equityGrowthPct >= 0 ? 'up' : 'down'}
              sub={perf.startEquity != null ? `vs est. equity ${usd(perf.startEquity, 0)} at start` : 'record deposits to calculate'} />
            <Stat label="Avg holding time" value={fmtDuration(perf.holding.avg)} sub={perf.holding.n ? `${perf.holding.n} trade${perf.holding.n === 1 ? '' : 's'} with entry time` : 'needs entry times'} />
            <Stat label="Best strategy" value={perf.bestStrategy?.key ?? '—'} tone="up" sub={perf.bestStrategy ? `${signedUsd(perf.bestStrategy.pnl)} · ${perf.bestStrategy.count}t` : 'tag trades with a strategy'} />
            <Stat label="Worst strategy" value={perf.worstStrategy?.key ?? '—'} tone="down" sub={perf.worstStrategy ? `${signedUsd(perf.worstStrategy.pnl)} · ${perf.worstStrategy.count}t` : 'needs 2+ strategies'} />
            <Stat label="Best / worst weekday" value={<span><span className="text-up">{perf.bestWeekday?.key ?? '—'}</span> / <span className="text-down">{perf.worstWeekday?.key ?? '—'}</span></span>}
              sub={perf.bestWeekday ? `${signedUsd(perf.bestWeekday.pnl)}${perf.worstWeekday ? ` / ${signedUsd(perf.worstWeekday.pnl)}` : ''}` : undefined} />
            <Stat label="Best session" value={perf.bestSession?.key ?? '—'} tone="gold" sub={perf.bestSession ? `${signedUsd(perf.bestSession.pnl)} · ${perf.bestSession.count}t · by entry` : undefined} />
          </div>

          <div className="stagger mt-4 grid gap-4 lg:grid-cols-2">
            <ChartCard title={`P&L by ${barsBy}`} right={<Segmented value={barsBy} onChange={setBarsBy} options={[{ value: 'day', label: 'Daily' }, { value: 'week', label: 'Weekly' }, { value: 'month', label: 'Monthly' }]} />}>
              <PnlBars data={bars} height={230} />
            </ChartCard>
            <ChartCard title="Cumulative realized P&L" note="Starts at $0 at the period start; deposits and withdrawals are not included.">
              <EquityChart data={curve} showBalance={false} height={230} />
            </ChartCard>
            <ChartCard title="Win/loss distribution" note="Number of trades per net P&L range (USD).">
              <CountBars data={hist} height={230} />
            </ChartCard>
            <ChartCard title="Strategy comparison" note="Net P&L per strategy.">
              <PnlBars data={toBars(perf.strategies)} layout="vertical" height={Math.max(160, perf.strategies.length * 34 + 30)} categoryWidth={100} />
              <GroupTable groups={perf.strategies} label="Strategy" muted={NO_STRATEGY} />
            </ChartCard>
            <ChartCard title="Performance by weekday" note={`By close date in ${tz}.`}>
              <PnlBars data={toBars(perf.weekdays)} height={200} />
              <GroupTable groups={perf.weekdays.filter((g) => g.count)} label="Day" />
            </ChartCard>
            <ChartCard title="Performance by session" note={`By entry time. ${SESSION_HOURS.map((x) => `${x.id} ${String(x.fromUtc).padStart(2, '0')}–${String(x.toUtc).padStart(2, '0')} UTC (${sessionLabelInTz(x, tz)} local)`).join(' · ')}. Trades without an entry time use the close time.`}>
              <PnlBars data={toBars(perf.sessions)} height={200} />
              <GroupTable groups={perf.sessions} label="Session" />
            </ChartCard>
            {months.some((m) => m.tp || m.sl) && (
              <div className="lg:col-span-2">
                <ChartCard title="TP vs SL hits by month" note="All trades, by close month. Change is vs the month before. Trades closed by hand are not counted as TP or SL.">
                  <MonthlyExitTable months={months} />
                </ChartCard>
              </div>
            )}
          </div>
        </>
      )}
      {adding && <TradeForm trade={{}} onClose={() => setAdding(false)} />}
    </div>
  );
}

function ChartCard({ title, note, right, children }: { title: string; note?: string; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="card min-w-0 p-4 md:p-5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <h3 className="min-w-0 break-words text-sm font-semibold text-ink-100">{title}</h3>
        {right}
      </div>
      {note && <p className="-mt-1 mb-2 break-words text-[11px] leading-relaxed text-ink-400">{note}</p>}
      {children}
    </div>
  );
}

const monthName = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

function Chg({ d, goodWhenUp, suffix = '' }: { d: number | null; goodWhenUp: boolean; suffix?: string }) {
  if (d == null) return null;
  const r = Math.round(d);
  if (!r) return <span className="ml-1 text-[10px] text-ink-500">=</span>;
  return <span className={`ml-1 text-[10px] font-semibold ${(goodWhenUp ? r > 0 : r < 0) ? 'text-up' : 'text-down'}`}>{r > 0 ? '▲' : '▼'}{Math.abs(r)}{suffix}</span>;
}

function MonthlyExitTable({ months }: { months: MonthExits[] }) {
  return (
    <div className="-mx-1 overflow-x-auto overscroll-x-contain px-1">
      <table className="table-x text-xs">
        <thead><tr><th>Month</th><th className="text-right">Trades</th><th className="text-right text-up">TP hit</th><th className="text-right text-down">SL hit</th><th className="text-right">By hand</th><th className="min-w-[110px]">TP rate</th></tr></thead>
        <tbody>
          {months.map((m) => {
            const hit = m.tp + m.sl;
            return (
              <tr key={m.month}>
                <td className="whitespace-nowrap">{monthName(m.month)}</td>
                <td className="num text-right">{m.total}</td>
                <td className="num whitespace-nowrap text-right font-semibold text-up">{m.tp}<Chg d={m.dTp} goodWhenUp /></td>
                <td className="num whitespace-nowrap text-right font-semibold text-down">{m.sl}<Chg d={m.dSl} goodWhenUp={false} /></td>
                <td className="num text-right text-ink-400">{m.other + m.so}</td>
                <td>
                  {hit ? <div className="flex items-center gap-2">
                    <div className="flex h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-down"><div className="h-full bg-up" style={{ width: `${m.tpRate}%` }} /></div>
                    <span className="num whitespace-nowrap">{pct(m.tpRate ?? 0, 0)}<Chg d={m.dTpRate} goodWhenUp suffix="pt" /></span>
                  </div> : <span className="text-ink-500">—</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function GroupTable({ groups, label, muted }: { groups: Group[]; label: string; muted?: string }) {
  if (!groups.length) return null;
  return (
    <div className="-mx-1 mt-2 overflow-x-auto overscroll-x-contain px-1">
      <table className="table-x text-xs">
        <thead><tr><th>{label}</th><th className="text-right">Trades</th><th className="text-right">Win rate</th><th className="text-right">Net P&L</th></tr></thead>
        <tbody>
          {groups.map((g) => (
            <tr key={g.key}>
              <td className={`min-w-[96px] max-w-[200px] !whitespace-normal break-words ${g.key === muted ? 'text-ink-400' : ''}`}>{g.key}</td>
              <td className="num text-right">{g.count}</td>
              <td className="num text-right">{g.count ? pct(g.winRate, 0) : '—'}</td>
              <td className={`num text-right ${pnlClass(g.pnl)}`}>{g.count ? signedUsd(g.pnl) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
