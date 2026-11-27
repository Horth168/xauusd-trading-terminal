import { useMemo, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowDownRight, ArrowUpRight, BellRing, Bot, CalendarDays, ChevronRight, Loader2, MessageSquareText, Plus, Radar, RefreshCw } from 'lucide-react';
import { useFeed } from '../market/feed';
import { providerLabel } from '../market/providers/labels';
import { fmtAge } from '../market/constants';
import { useSettings } from '../store/settings';
import { useCollection } from '../lib/db';
import { dayKey, fmtDate, fmtDateTime, fmtTime } from '../lib/time';
import { num, pct, pnlClass, signedUsd } from '../lib/format';
import { useLiveAnalysis } from '../ai/ui/useLiveAnalysis';
import { BiasPill, DecisionBadge, PlanCard, StatusBadge } from '../ai/ui/components';
import { displayStatus, reportDisplayStatus } from '../ai/signals';
import { reportSummary } from '../ai/explain';
import { useAiOverlay } from '../ai/ui/overlayStore';
import { ASSISTANT_QUESTIONS } from '../ai/answers';
import { groupPnl, netOf, splitCashflows, summarize, periodRange, type AccountBalance, type CashFlow, type JournalTrade } from '../journal/stats';
import { byStrategy, bestWorst, heatAlpha, monthGrid, monthSummary, NO_STRATEGY, compactSigned } from '../journal/analytics';
import { EquityChart, PnlBars } from '../components/charts';
import { Button } from '../components/ui';
import { FeedBadge } from '../components/FeedStatus';
import type { AlertDoc } from '../alerts/engine';

/**
 * AUREX landing dashboard. Every number comes from real records (journal, signals, alerts) or the live feed; empty
 * states are shown instead of placeholders. Trading P&L never includes deposits/withdrawals.
 */

function Kpi({ label, value, sub, tone, to }: { label: string; value: ReactNode; sub?: ReactNode; tone?: string; to?: string }) {
  const body = (
    <>
      <div className="eyebrow">{label}</div>
      <div className={`num mt-1.5 break-words text-[21px] font-semibold leading-tight md:text-[22px] ${tone ?? 'text-ink-100'}`}>{value}</div>
      {sub && <div className="mt-1 text-[11.5px] leading-snug text-ink-400">{sub}</div>}
    </>
  );
  return to
    ? <Link to={to} className="card card-link block p-4">{body}</Link>
    : <div className="card p-4">{body}</div>;
}

function Panel({ title, icon, action, children, className = '' }: { title: string; icon?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card min-w-0 p-4 md:p-5 ${className}`}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold text-ink-100">{icon}{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const MoreLink = ({ to, children = 'View all' }: { to: string; children?: ReactNode }) => (
  <Link to={to} className="flex items-center gap-0.5 text-xs font-medium text-gold-300 hover:text-gold-200">{children}<ChevronRight size={14} /></Link>
);

function MarketHero() {
  const tick = useFeed((s) => s.tick);
  const status = useFeed((s) => s.status);
  const source = useFeed((s) => s.source);
  const age = useFeed((s) => s.ageSec);
  const ref = useFeed((s) => s.dayRef);
  const hours = useFeed((s) => s.hours);
  const tz = useSettings((s) => s.timezone);
  const change = tick && ref ? tick.bid - ref.close : null;
  const changePct = change != null && ref ? (change / ref.close) * 100 : null;
  const up = (change ?? 0) >= 0;
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm font-semibold tracking-wide text-ink-200">XAU/USD</span>
        <span className="text-xs text-ink-400">Gold spot · {providerLabel(source)}</span>
      </div>
      <div className="mt-1 flex flex-wrap items-end gap-x-4 gap-y-1">
        <span className="num text-[40px] font-semibold leading-none tracking-tight text-ink-100 md:text-5xl">{tick ? num(tick.bid, 2) : '—'}</span>
        {change != null && changePct != null ? (
          <span className={`num mb-1 flex items-center gap-1 text-sm font-medium ${up ? 'text-up' : 'text-down'}`}>
            {up ? <ArrowUpRight size={16} /> : <ArrowDownRight size={16} />}{up ? '+' : ''}{num(change, 2)} ({up ? '+' : ''}{changePct.toFixed(2)}%)
          </span>
        ) : <span className="mb-1 text-xs text-ink-400">daily change needs candle data</span>}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-ink-400">
        <FeedBadge compact />
        <span>{hours ? (hours.open ? 'Market open' : 'Market closed') : 'Market hours unknown'}</span>
        {tick && <span>Updated {fmtTime(tick.time / 1000, tz, true)}{age != null ? ` · ${fmtAge(age)} ago` : ''}</span>}
      </div>
      {(status.state === 'stale' || status.state === 'offline') && (
        <p className="mt-3 rounded-xl bg-down/10 px-3 py-2 text-xs text-down">{status.detail} — analysis cannot confirm entries until fresh data arrives.</p>
      )}
      <p className="mt-3 text-[11px] text-ink-500">Independent spot price — your broker's XAUUSD CFD quote can differ.</p>
    </div>
  );
}

function CalendarPreview({ trades }: { trades: JournalTrade[] }) {
  const tz = useSettings((s) => s.timezone);
  const ym = dayKey(Date.now() / 1000, tz).slice(0, 7);
  const ms = useMemo(() => monthSummary(trades, ym, tz), [trades, ym, tz]);
  const grid = monthGrid(ym);
  const today = dayKey(Date.now() / 1000, tz);
  return (
    <div>
      <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-medium text-ink-500">{['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => <span key={i}>{d}</span>)}</div>
      <div className="mt-1 grid grid-cols-7 gap-1">
        {grid.flat().map((day, i) => {
          if (!day) return <span key={i} />;
          const d = ms.days.get(day);
          const a = d ? heatAlpha(d.pnl, ms.maxAbs) : 0;
          const bg = d && d.pnl !== 0 ? `rgb(var(--${d.pnl > 0 ? 'up' : 'down'}) / ${a})` : undefined;
          return (
            <Link key={day} to="/calendar" title={d ? `${day}: ${signedUsd(d.pnl)} · ${d.count} trades` : day}
              className={`flex aspect-square items-center justify-center rounded-md text-[11px] ${d ? 'font-semibold text-ink-100' : 'bg-white/[0.03] text-ink-500'} ${day === today ? 'ring-1 ring-gold-400' : ''}`}
              style={bg ? { background: bg } : d ? { background: 'rgb(var(--ink-700))' } : undefined}>
              {Number(day.slice(8))}
            </Link>
          );
        })}
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center text-[11px]">
        <div><div className="text-ink-400">Net</div><div className={`num font-semibold ${pnlClass(ms.totalNet)}`}>{compactSigned(ms.totalNet)}</div></div>
        <div><div className="text-ink-400">Green / red days</div><div className="num font-semibold text-ink-100">{ms.winningDays} / {ms.losingDays}</div></div>
        <div><div className="text-ink-400">Trades</div><div className="num font-semibold text-ink-100">{ms.totalTrades}</div></div>
      </div>
    </div>
  );
}

export default function DashboardPage() {
  const nav = useNavigate();
  const tz = useSettings((s) => s.timezone);
  const a = useLiveAnalysis();
  const r = a.report;
  const trades = useCollection<JournalTrade>('trades');
  const cash = useCollection<CashFlow | AccountBalance>('cashflows');
  const alerts = useCollection<AlertDoc>('alerts');

  const j = useMemo(() => {
    const list = trades.items;
    const [d0, d1] = periodRange('today', tz);
    const [m0, m1] = periodRange('thisMonth', tz);
    const inRange = (t: JournalTrade, f: number, to: number) => t.date >= f && t.date < to;
    const today = summarize(list.filter((t) => inRange(t, d0, d1)), tz);
    const month = summarize(list.filter((t) => inRange(t, m0, m1)), tz);
    const all = summarize(list, tz);
    const strategies = byStrategy(list);
    const { best } = bestWorst(strategies, [NO_STRATEGY]);
    const sorted = [...list].sort((x, y) => x.date - y.date);
    let cum = 0;
    const curve = sorted.map((t) => { cum += netOf(t); return { label: fmtDate(t.date, tz), equity: Math.round(cum * 100) / 100 }; });
    const monthly = groupPnl(list, tz, 'month').slice(-12).map((g) => ({ label: g.label, pnl: Math.round(g.pnl * 100) / 100 }));
    const recent = [...list].sort((x, y) => y.date - x.date).slice(0, 5);
    const { flows } = splitCashflows(cash.items);
    return { today, month, all, best, curve, monthly, recent, flowCount: flows.length };
  }, [trades.items, cash.items, tz]);

  const recentSignals = a.signals.slice(0, 4);
  const priceAlerts = alerts.items.filter((x) => x.active && x.kind === 'price' && x.price != null).slice(0, 4);
  const tick = useFeed((s) => s.tick);
  const noTrades = !trades.loading && trades.items.length === 0;

  return (
    <div className="stagger mx-auto max-w-7xl space-y-4 md:space-y-5">
      {/* Top: market + AI decision */}
      <div className="grid gap-4 md:gap-5 lg:grid-cols-[1.25fr_1fr]">
        <section className="card-gold relative overflow-hidden p-5 md:p-6">
          <div className="pointer-events-none absolute -right-24 -top-28 h-72 w-72 rounded-full bg-gold-400/[0.07] blur-3xl" />
          <MarketHero />
          <div className="mt-5 border-t border-white/5 pt-4">
            <div className="eyebrow mb-2">Market trend · AI analyst</div>
            <div className="grid grid-cols-3 gap-2">
              <BiasPill tf="D1" label="direction" bias={r?.biases.D1} />
              <BiasPill tf="H4" label="structure" bias={r?.biases.H4} />
              <BiasPill tf="H1" label="bias" bias={r?.biases.H1} />
            </div>
          </div>
        </section>

        <Panel title="Latest AI analysis" icon={<Bot size={17} className="text-gold-400" />}
          action={<Button className="!h-9 px-3 text-xs" onClick={a.run} loading={a.running} aria-label="Run analysis">{!a.running && <RefreshCw size={13} />} Analyze</Button>}>
          {!r ? (
            <p className="text-sm text-ink-400">{a.error ?? (a.running ? 'Analysing closed candles…' : 'Waiting for candle data. Configure Twelve Data or Pyth in Settings → Market data.')}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <DecisionBadge decision={r.decision} large />
                <StatusBadge status={reportDisplayStatus(r)} />
                <span className="ml-auto text-[11px] text-ink-400">{a.origin} · {fmtTime(r.createdAt, tz)}</span>
              </div>
              <p className="mt-3 line-clamp-3 text-sm text-ink-300">{reportSummary(r)}</p>
              {r.plan && r.decision !== 'WAIT' && <div className="mt-3 rounded-xl border border-gold-400/20 bg-gold-400/[0.04] p-3"><PlanCard plan={r.plan} digits={r.market.digits} /></div>}
              <div className="mt-3 flex items-center justify-between text-xs text-ink-400">
                <span>Confidence score {r.score.total}/100 <span className="text-ink-500">(rule-based, not a win probability)</span></span>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link to="/ai" className="btn-gold h-9">Full analysis</Link>
                <button className="btn h-9" onClick={() => { useAiOverlay.getState().show(r); nav('/chart'); }}>Show on chart</button>
              </div>
            </>
          )}
        </Panel>
      </div>

      {/* KPI cards */}
      <div className="stagger grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Today's P&L" value={signedUsd(j.today.netPnl)} tone={pnlClass(j.today.netPnl)} sub={`${j.today.totalTrades} trades`} to="/journey" />
        <Kpi label="This month" value={signedUsd(j.month.netPnl)} tone={pnlClass(j.month.netPnl)} sub={`${j.month.totalTrades} trades`} to="/calendar" />
        <Kpi label="Total net P&L" value={signedUsd(j.all.netPnl)} tone={pnlClass(j.all.netPnl)} sub="trading only · excl. deposits" to="/analytics" />
        <Kpi label="Win rate" value={j.all.totalTrades ? pct(j.all.winRate) : '—'} sub={`${j.all.wins}W · ${j.all.losses}L`} to="/analytics" />
        <Kpi label="Total trades" value={j.all.totalTrades} sub={j.all.totalTrades ? `PF ${Number.isFinite(j.all.profitFactor) ? j.all.profitFactor.toFixed(2) : '∞'}` : 'none recorded'} to="/journey" />
        <Kpi label="Best strategy" value={j.best ? <span className="font-sans text-base">{j.best.key}</span> : '—'} sub={j.best ? `${signedUsd(j.best.pnl)} · ${j.best.count} trades` : 'tag trades with a strategy'} to="/analytics" />
      </div>

      {noTrades && (
        <div className="card flex flex-wrap items-center gap-3 p-4 text-sm text-ink-300">
          <span className="flex-1">Your journal is empty. Record the trades you take on your broker to unlock P&L, the calendar and analytics.</span>
          <Link to="/journey" className="btn-gold"><Plus size={15} /> Record a trade</Link>
        </div>
      )}

      {/* Visuals */}
      <div className="grid gap-4 md:gap-5 lg:grid-cols-[1.6fr_1fr]">
        <Panel title="Equity curve" action={<MoreLink to="/analytics">Analytics</MoreLink>}>
          {j.curve.length > 1 ? <EquityChart data={j.curve} height={240} showBalance={false} /> : <p className="py-12 text-center text-sm text-ink-400">Cumulative trading P&L appears after two recorded trades.</p>}
        </Panel>
        <Panel title="This month" icon={<CalendarDays size={16} className="text-gold-400" />} action={<MoreLink to="/calendar">Calendar</MoreLink>}>
          <CalendarPreview trades={trades.items} />
        </Panel>
      </div>

      <div className="grid gap-4 md:gap-5 lg:grid-cols-[1fr_1fr]">
        <Panel title="Monthly P&L" action={<MoreLink to="/analytics" />}>
          {j.monthly.length ? <PnlBars data={j.monthly} height={220} /> : <p className="py-12 text-center text-sm text-ink-400">No closed trades yet.</p>}
        </Panel>
        <Panel title="Recent AI signals" icon={<Radar size={16} className="text-gold-400" />} action={<MoreLink to="/signals" />}>
          {recentSignals.length ? (
            <ul className="divide-y divide-white/5">
              {recentSignals.map((s) => (
                <li key={s.id}>
                  <button className="-mx-2 flex w-[calc(100%+16px)] items-center gap-3 rounded-xl px-2 py-2.5 text-left transition-colors duration-200 hover:bg-white/[0.04] active:scale-[0.99]" onClick={() => nav(`/signals/${encodeURIComponent(s.id)}`)}>
                    <DecisionBadge decision={s.side} />
                    <div className="min-w-0 flex-1">
                      <div className="num truncate text-[13px] text-ink-200">{num(s.plan.entryRef)} · SL {num(s.plan.sl)} · TP1 {num(s.plan.tp1)}</div>
                      <div className="truncate text-[11px] text-ink-400">{s.strategyName} · {s.entryTf} · {fmtDateTime(s.createdAt, tz)}</div>
                    </div>
                    <StatusBadge status={displayStatus(s)} />
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="py-8 text-center text-sm text-ink-400">No confirmed signals yet. The analyst only confirms when every rule is met — WAIT is normal.</p>}
        </Panel>
      </div>

      <div className="grid gap-4 md:gap-5 lg:grid-cols-3">
        <Panel title="Recent trades" action={<MoreLink to="/journey" />}>
          {j.recent.length ? (
            <ul className="divide-y divide-white/5">
              {j.recent.map((t) => (
                <li key={t.id} className="flex items-center gap-3 py-2.5 text-sm">
                  <span className={`w-10 shrink-0 rounded-md py-0.5 text-center text-[11px] font-semibold ${t.side === 'buy' ? 'bg-up/15 text-up' : 'bg-down/15 text-down'}`}>{t.side.toUpperCase()}</span>
                  <div className="min-w-0 flex-1"><div className="truncate text-ink-200">{t.strategy || t.instrument || 'XAUUSD'}</div><div className="text-[11px] text-ink-400">{fmtDate(t.date, tz)} · {t.lots} lot</div></div>
                  <span className={`num font-semibold ${pnlClass(netOf(t))}`}>{signedUsd(netOf(t))}</span>
                </li>
              ))}
            </ul>
          ) : <p className="py-8 text-center text-sm text-ink-400">No trades recorded.</p>}
        </Panel>

        <Panel title="Price alerts" icon={<BellRing size={16} className="text-gold-400" />} action={<MoreLink to="/alerts">Manage</MoreLink>}>
          {priceAlerts.length ? (
            <ul className="divide-y divide-white/5">
              {priceAlerts.map((al) => {
                const dist = tick && al.price != null ? al.price - tick.bid : null;
                return (
                  <li key={al.id} className="flex items-center gap-3 py-2.5 text-sm">
                    <span className="text-ink-400">{al.condition ?? 'cross'}</span>
                    <span className="num font-semibold text-ink-100">{num(al.price!)}</span>
                    <span className="ml-auto num text-xs text-ink-400">{dist != null ? `${dist >= 0 ? '+' : ''}${num(dist)} away` : ''}</span>
                  </li>
                );
              })}
            </ul>
          ) : <p className="py-8 text-center text-sm text-ink-400">No active price alerts. Create one on the chart or the Alerts page.</p>}
        </Panel>

        <Panel title="AUREX Assistant" icon={<MessageSquareText size={16} className="text-gold-400" />} action={<MoreLink to="/assistant">Open</MoreLink>}>
          <p className="mb-3 text-xs text-ink-400">Answers use your real analysis, signals and journal. It never places trades.</p>
          <div className="flex flex-wrap gap-2">
            {ASSISTANT_QUESTIONS.slice(0, 5).map((q) => (
              <Link key={q} to={`/assistant?q=${encodeURIComponent(q)}`} className="rounded-full border border-white/10 bg-white/[0.02] px-3.5 py-2 text-xs text-ink-200 transition-all duration-200 hover:-translate-y-px hover:border-gold-400/40 hover:text-gold-200 active:scale-95">{q}</Link>
            ))}
          </div>
          {j.flowCount > 0 && <p className="mt-4 text-[11px] text-ink-500">Deposits/withdrawals are tracked separately on the Funds page and never count as trading P&L.</p>}
        </Panel>
      </div>
      <p className="pb-2 text-center text-[11px] text-ink-500">AUREX is analysis-only. It never places, modifies or closes trades.</p>
    </div>
  );
}
