import { useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Activity, ChevronRight, History, LineChart } from 'lucide-react';
import { useAiData } from '../ai/client';
import { displayStatus, groupSignals, isActive, signalR, signalStats } from '../ai/signals';
import { DecisionBadge, EmptyState, StatusBadge } from '../ai/ui/components';
import { EquityChart } from '../components/charts';
import { PageHeader, Segmented, Skeleton, Stat } from '../components/ui';
import { dayKey, fmtDate, fmtDateTime } from '../lib/time';
import { num, pct } from '../lib/format';
import { useSettings } from '../store/settings';
import { weekKey } from '../journal/stats';
import type { SignalRecord } from '../ai/types';
import { SignalTradeActions, sourceFromSignal } from '../components/PositionCalculator';

type Tab = 'active' | 'history' | 'performance';

function SignalRow({ s }: { s: SignalRecord }) {
  const nav = useNavigate();
  const tz = useSettings((x) => x.timezone);
  const r = signalR(s);
  return (
    <div>
    <button onClick={() => nav(`/signals/${encodeURIComponent(s.id)}`)} className="group flex w-full items-center gap-3 px-4 py-3.5 text-left transition-[background-color,transform] duration-150 hover:bg-white/[0.04] active:scale-[0.99] active:bg-white/[0.06]">
      <DecisionBadge decision={s.side} />
      <div className="min-w-0 flex-1">
        <div className="break-words text-sm font-medium leading-snug text-ink-100">{s.strategyName} · {s.entryTf} · confidence {s.score.total}</div>
        <div className="mt-0.5 break-words font-mono text-xs leading-snug text-ink-400">{num(s.plan.entryLow)}–{num(s.plan.entryHigh)} · SL {num(s.plan.sl)} · TP1 {num(s.plan.tp1)} · TP2 {num(s.plan.tp2)}{s.plan.tp3 != null ? ` · TP3 ${num(s.plan.tp3)}` : ''}</div>
        <div className="mt-0.5 break-words text-[11px] leading-snug text-ink-500">{fmtDateTime(s.createdAt, tz)}{s.expiresAt && s.outcome === 'PENDING_ENTRY' && s.status === 'CONFIRMED' ? ` · entry expires ${fmtDateTime(s.expiresAt, tz)}` : ''}</div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <StatusBadge status={displayStatus(s)} />
        {r != null && <span className={`text-xs font-semibold tabular-nums ${r > 0 ? 'text-up' : 'text-down'}`}>{r > 0 ? '+' : ''}{r.toFixed(2)}R</span>}
      </div>
      <ChevronRight size={16} className="shrink-0 text-ink-500 transition-transform duration-200 group-hover:translate-x-0.5" />
    </button>
    <SignalTradeActions compact source={sourceFromSignal(s)} className="-mt-1 px-4 pb-3 md:pl-[76px]" />
    </div>
  );
}

export default function SignalsPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'active';
  const tz = useSettings((s) => s.timezone);
  const { signals, loading } = useAiData();
  const activeList = signals.filter(isActive);
  const stats = useMemo(() => signalStats(signals), [signals]);
  const curve = useMemo(() => {
    let cum = 0;
    return [...signals].sort((a, b) => a.createdAt - b.createdAt).map((s) => ({ s, r: signalR(s) })).filter((x) => x.r != null).map(({ s, r }) => { cum += r!; return { label: fmtDate(s.createdAt, tz), equity: Math.round(cum * 100) / 100 }; });
  }, [signals, tz]);
  const groups: [string, (s: SignalRecord) => string][] = [
    ['Side', (s) => s.side], ['Status', (s) => displayStatus(s)], ['Strategy', (s) => s.strategyName], ['Timeframe', (s) => s.entryTf],
    ['Week', (s) => weekKey(s.createdAt, tz)], ['Month', (s) => dayKey(s.createdAt, tz).slice(0, 7)],
    ['Quarter', (s) => { const [y, m] = dayKey(s.createdAt, tz).split('-').map(Number); return `${y}-Q${Math.ceil(m / 3)}`; }], ['Year', (s) => dayKey(s.createdAt, tz).slice(0, 4)],
  ];

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="AI Signals" subtitle="Every confirmed signal, tracked on real subsequent candles — separate from your own trading P&L."
        actions={<Segmented value={tab} onChange={(v) => setParams({ tab: v })} options={[{ value: 'active', label: `Active (${activeList.length})` }, { value: 'history', label: 'History' }, { value: 'performance', label: 'Performance' }]} />} />

      {loading && !signals.length && (
        <div className="card divide-y divide-white/5 overflow-hidden" aria-busy="true">
          {[0, 1, 2].map((i) => <div key={i} className="flex items-center gap-3 px-4 py-3.5"><Skeleton className="h-7 w-14" /><div className="flex-1 space-y-1.5"><Skeleton className="h-3.5 w-3/4" /><Skeleton className="h-3 w-1/2" /></div></div>)}
        </div>
      )}

      {tab === 'active' && !(loading && !signals.length) && (activeList.length
        ? <div className="card stagger divide-y divide-white/5 overflow-hidden">{activeList.map((s) => <SignalRow key={s.id} s={s} />)}</div>
        : <EmptyState icon={Activity} title="No active signals">The analyst only confirms when every mandatory rule is met. WAIT is the default.
            <span className="mt-3 flex flex-wrap justify-center gap-2"><Link to="/ai" className="btn-gold h-11 md:h-9">Open AI Analyst</Link>{signals.length > 0 && <button className="btn h-11 md:h-9" onClick={() => setParams({ tab: 'history' })}>View history</button>}</span>
          </EmptyState>)}

      {tab === 'history' && !(loading && !signals.length) && (signals.length
        ? <div className="card stagger divide-y divide-white/5 overflow-hidden">{signals.map((s) => <SignalRow key={s.id} s={s} />)}</div>
        : <EmptyState icon={History} title="No signal history yet">Signals appear here once the background scanner (or your analysis) confirms one.
            <span className="mt-3 flex justify-center"><Link to="/ai" className="btn-gold h-11 md:h-9">Run an analysis</Link></span>
          </EmptyState>)}

      {tab === 'performance' && !(loading && !signals.length) && (stats.total === 0 ? <EmptyState icon={LineChart} title="No signals to measure yet">Performance is tracked automatically once signals are confirmed.<span className="mt-3 flex justify-center"><Link to="/ai" className="btn h-11 md:h-9">Open AI Analyst</Link></span></EmptyState> : (
        <div className="space-y-4">
          <div className="stagger grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Signals" value={stats.total} sub={`${stats.open} open · ${stats.expired} expired · ${stats.cancelled} cancelled`} />
            <Stat label="Win rate" value={pct(stats.winRate)} sub={`${stats.wins} W · ${stats.losses} L (decided)`} />
            <Stat label="Total" value={`${stats.totalR >= 0 ? '+' : ''}${stats.totalR.toFixed(2)}R`} tone={stats.totalR >= 0 ? 'up' : 'down'} />
            <Stat label="Average" value={`${stats.avgR.toFixed(2)}R`} sub="per decided signal" />
            <Stat label="Max drawdown" value={`${stats.maxDrawdownR.toFixed(2)}R`} tone="down" />
            <Stat label="Streaks" value={`${stats.maxConsecWins}W / ${stats.maxConsecLosses}L`} sub={`${stats.ambiguous} ambiguous (excluded)`} />
          </div>
          {curve.length > 1 && <div className="card min-w-0 p-4 md:p-5"><h3 className="mb-2 text-sm font-semibold text-ink-100">Cumulative result (R)</h3><EquityChart data={curve} showBalance={false} height={220} /></div>}
          <p className="text-[11px] leading-relaxed text-ink-400">R: TP1 = +RR1, TP2 = +RR2, TP3 = +RR3, STOP LOSS HIT = −1R. Ambiguous candles (SL and TP inside one candle, shown as CANCELLED), expired and cancelled signals are excluded from win rate. Confidence scores are rule-based, not win probabilities. Past signal results do not predict future results.</p>
          <div className="stagger grid gap-4 lg:grid-cols-2">
            {groups.map(([title, key]) => (
              <div key={title} className="card min-w-0 overflow-hidden">
                <h3 className="px-4 pt-4 text-sm font-semibold text-ink-100">By {title.toLowerCase()}</h3>
                <div className="mt-1 overflow-x-auto overscroll-x-contain">
                <table className="table-x text-xs"><thead><tr><th>{title}</th><th>Signals</th><th>Win %</th><th>Total R</th><th>Avg R</th></tr></thead>
                  <tbody>{groupSignals(signals, key).map((g) => <tr key={g.key}><td className="min-w-[96px] max-w-[200px] !whitespace-normal break-words">{g.key}</td><td>{g.stats.total}</td><td>{pct(g.stats.winRate)}</td><td className={g.stats.totalR >= 0 ? 'text-up' : 'text-down'}>{g.stats.totalR.toFixed(2)}</td><td>{g.stats.avgR.toFixed(2)}</td></tr>)}</tbody>
                </table>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
