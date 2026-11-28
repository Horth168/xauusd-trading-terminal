import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Activity, AlertTriangle, Bot, CandlestickChart, ChevronRight, Clock, Database, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { Button, Skeleton } from '../components/ui';
import { useLiveAnalysis } from '../ai/ui/useLiveAnalysis';
import { AgentCard, DecisionBadge, PlanCard, ReasonList, ScoreBars, StatusBadge } from '../ai/ui/components';
import { SignalChart } from '../ai/ui/SignalChart';
import { useAiOverlay } from '../ai/ui/overlayStore';
import { reportDisplayStatus } from '../ai/signals';
import { MTF_ROLES } from '../ai/config';
import { feed, useFeed } from '../market/feed';
import { providerLabel } from '../market/providers/labels';
import { fmtDateTime } from '../lib/time';
import { num } from '../lib/format';
import { useSettings } from '../store/settings';
import { SignalTradeActions, sourceFromReport } from '../components/PositionCalculator';
import type { Bar } from '../market/types';
import type { AnalysisReport, MtfRow } from '../ai/types';

const ROLE_LABEL: Record<string, string> = Object.fromEntries(MTF_ROLES.map((r) => [r.key, r.label]));
const biasCls = (b?: string) => (b === 'bullish' ? 'text-up' : b === 'bearish' ? 'text-down' : 'text-ink-300');

function Tabs() {
  const items = [
    { to: '/ai', label: 'Analyst', icon: Activity, on: true },
    { to: '/assistant', label: 'Assistant', icon: Sparkles, on: false },
    { to: '/signals', label: 'Signals', icon: Bot, on: false },
  ];
  return (
    <div className="inline-flex max-w-full overflow-x-auto rounded-xl border border-white/[0.06] bg-ink-900/80 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {items.map(({ to, label, icon: Icon, on }) => (
        <Link key={to} to={to} aria-current={on ? 'page' : undefined}
          className={`flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium transition-[background-color,color,transform] duration-200 active:scale-95 md:min-h-[30px] md:text-xs ${on ? 'border border-white/[0.08] bg-ink-700 text-gold-300 shadow-[0_2px_10px_-4px_rgb(0_0_0/0.5)]' : 'text-ink-400 hover:bg-white/[0.04] hover:text-ink-100'}`}><Icon size={13} />{label}</Link>
      ))}
    </div>
  );
}

function MtfTable({ r }: { r: AnalysisReport }) {
  const rows: MtfRow[] = r.mtf ?? (['D1', 'H4', 'H1', 'M15', 'M5'] as const).filter((tf) => r.biases[tf]).map((tf) => ({
    tf, role: 'context', bias: r.biases[tf]!, trendLabel: '—', bars: 0, lastClose: null, lastTime: null, lastEvent: null, support: null, resistance: null, emaStack: 'n/a', rsi: null, adx: null, atr: null, insufficient: false,
  }));
  const lastBreak = (m: MtfRow) => (m.lastEvent ? `${m.lastEvent.kind} ${m.lastEvent.direction === 'bullish' ? '↑' : '↓'} ${num(m.lastEvent.level)}` : '—');
  return (
    <div className="card overflow-hidden">
      <h3 className="px-4 pt-4 text-[11px] font-semibold uppercase tracking-wider text-ink-400 md:px-5">Multi-timeframe analysis (closed candles)</h3>
      {/* Phone: one compact card per timeframe (a 10-column table would need several sideways swipes) */}
      <div className="stagger mt-3 space-y-2 px-3 md:hidden">
        {rows.map((m) => (
          <div key={m.tf} className="rounded-xl border border-white/[0.05] bg-white/[0.03] p-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-mono text-sm font-semibold text-ink-100">{m.tf}</span>
              <span className="min-w-0 flex-1 break-words text-xs text-ink-400">{ROLE_LABEL[m.role] ?? m.role}</span>
              <span className={`text-sm font-semibold capitalize ${biasCls(m.bias)}`}>{m.bias}{m.insufficient && <span title={`${m.bars} closed candles`} className="ml-1 text-gold-300">⚠</span>}</span>
            </div>
            {m.trendLabel && m.trendLabel !== '—' && <p className="mt-1.5 break-words text-xs leading-relaxed text-ink-300">{m.trendLabel}</p>}
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
              <div className="col-span-2 flex min-w-0 justify-between gap-2"><dt className="shrink-0 text-ink-500">Last break</dt><dd className="min-w-0 break-words text-right text-ink-200">{lastBreak(m)}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-ink-500">Support</dt><dd className="font-mono text-ink-200">{m.support != null ? num(m.support) : '—'}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-ink-500">Resistance</dt><dd className="font-mono text-ink-200">{m.resistance != null ? num(m.resistance) : '—'}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-ink-500">EMA stack</dt><dd className={`capitalize ${biasCls(m.emaStack)}`}>{m.emaStack}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-ink-500">RSI · ADX</dt><dd className="font-mono text-ink-200">{m.rsi != null ? m.rsi.toFixed(1) : '—'} · {m.adx != null ? m.adx.toFixed(1) : '—'}</dd></div>
            </dl>
          </div>
        ))}
      </div>
      {/* Desktop: full table, scrolls inside its own box if the window is narrow */}
      <div className="hidden overflow-x-auto overscroll-x-contain md:block">
        <table className="table-x mt-2 min-w-[760px] text-xs">
          <thead><tr><th>TF</th><th>Role</th><th>Bias</th><th>Structure</th><th>Last break</th><th>Support</th><th>Resistance</th><th>EMA stack</th><th>RSI</th><th>ADX</th></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.tf}>
                <td className="font-semibold text-ink-100">{m.tf}</td>
                <td className="text-ink-400">{ROLE_LABEL[m.role] ?? m.role}</td>
                <td className={`font-semibold capitalize ${biasCls(m.bias)}`}>{m.bias}{m.insufficient && <span title={`${m.bars} closed candles`} className="ml-1 text-gold-300">⚠</span>}</td>
                <td className="min-w-[200px] max-w-[320px] !whitespace-normal break-words text-ink-300">{m.trendLabel}</td>
                <td className="text-ink-300">{lastBreak(m)}</td>
                <td className="font-mono">{m.support != null ? num(m.support) : '—'}</td>
                <td className="font-mono">{m.resistance != null ? num(m.resistance) : '—'}</td>
                <td className={biasCls(m.emaStack)}>{m.emaStack}</td>
                <td className="font-mono">{m.rsi != null ? m.rsi.toFixed(1) : '—'}</td>
                <td className="font-mono">{m.adx != null ? m.adx.toFixed(1) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="px-4 pb-4 pt-3 text-[10.5px] leading-relaxed text-ink-500 md:px-5">Roles and timeframes are configurable in Settings → AI analyst. ⚠ = fewer closed candles than the analysis needs.</p>
    </div>
  );
}

export default function AiAnalystPage() {
  const nav = useNavigate();
  const tz = useSettings((s) => s.timezone);
  const a = useLiveAnalysis();
  const r = a.report;
  const generation = useFeed((s) => s.generation);
  const [bars, setBars] = useState<Bar[]>([]);

  useEffect(() => {
    if (!r) return;
    feed.load(r.entryTf, 200).then((b) => setBars(b.filter((x) => x.time <= r.barTime).slice(-150))).catch(() => setBars([]));
  }, [r?.id, generation]); // eslint-disable-line react-hooks/exhaustive-deps

  const showOnChart = () => { if (r) { useAiOverlay.getState().show(r); nav('/chart'); } };
  const fresh = r?.market.fresh ?? false;
  const freshness = r ? (r.market.freshness ?? (fresh ? 'live' : 'stale')) : null;
  const warnings = r ? (r.dataWarnings ?? (!fresh ? [`Market data is ${freshness}.`] : [])) : [];

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="hidden text-2xl font-semibold tracking-tight text-ink-100 md:block">AI Gold Analyst</h1>
          <p className="text-sm leading-relaxed text-ink-400">Deterministic multi-timeframe analysis of XAUUSD on closed candles. Analysis only: you place every trade yourself.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Tabs />
          <Button variant="gold" className="h-11 md:h-9" onClick={a.run} loading={a.running}>{!a.running && <RefreshCw size={15} />} {a.running ? 'Analyzing…' : 'Analyze now'}</Button>
        </div>
      </div>

      {a.error && <div className="animate-in flex items-start gap-2 rounded-2xl border border-down/30 bg-down/10 px-4 py-3 text-sm text-down"><AlertTriangle size={16} className="mt-0.5 shrink-0" /><span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{a.error}</span></div>}
      {!r && !a.error && (
        <div className="card-gold space-y-4 p-4 md:p-5" aria-busy="true">
          <div className="flex items-center gap-2 text-sm text-ink-300"><Loader2 size={16} className="animate-spin text-gold-400" /> Waiting for market data and the first analysis…</div>
          <div className="flex flex-wrap gap-3"><Skeleton className="h-12 w-32 rounded-xl" /><Skeleton className="h-6 w-24 self-center" /></div>
          <div className="grid gap-2 sm:grid-cols-3"><Skeleton className="h-14 rounded-xl" /><Skeleton className="h-14 rounded-xl" /><Skeleton className="h-14 rounded-xl" /></div>
          <Skeleton className="h-64 rounded-xl" />
        </div>
      )}

      {r && (
        <>
          {!!warnings.length && (
            <div className="rounded-2xl border border-gold-500/30 bg-gold-500/[0.07] px-4 py-3 text-sm text-gold-200">
              <div className="flex items-center gap-2 font-semibold"><AlertTriangle size={15} /> Data warnings</div>
              <ul className="mt-1 space-y-0.5 pl-6 text-xs leading-relaxed">{warnings.map((w, i) => <li key={i} className="list-disc break-words [overflow-wrap:anywhere]">{w}</li>)}</ul>
            </div>
          )}

          <div className="card-gold page-in p-4 md:p-5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
              <DecisionBadge decision={r.decision} large />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={reportDisplayStatus(r)} />
                  {r.status === 'SETUP_FORMING' && <StatusBadge status="SETUP_FORMING" />}
                </div>
                {r.strategyName && <div className="break-words text-sm font-medium leading-snug text-ink-100">{r.strategyName} · {r.entryTf}</div>}
                {r.htfDirection && <div className="text-xs text-ink-400">{r.mtf?.find((m) => m.role === 'direction')?.tf ?? 'D1'} direction: <b className={`capitalize ${biasCls(r.htfDirection)}`}>{r.htfDirection}</b></div>}
              </div>
              <div className="shrink-0 text-right"><div className="eyebrow">Confidence</div><div className="num text-2xl font-semibold text-gold-300">{r.score.total}<span className="text-xs text-ink-400">/100</span></div></div>
            </div>
            <div className="mt-4 grid gap-2 text-xs sm:grid-cols-3">
              <div className="flex items-start gap-2 rounded-xl bg-white/[0.04] px-3 py-2.5"><Database size={14} className="mt-0.5 shrink-0 text-ink-400" /><span className="min-w-0 flex-1"><span className="block text-ink-400">Data source</span><span className="block break-words leading-snug text-ink-100">{providerLabel(r.market.source)} · <b className={fresh ? 'text-up' : 'text-gold-300'}>{String(freshness).toUpperCase()}</b>{r.market.ageSec != null ? ` · ${Math.round(r.market.ageSec)}s` : ''}{r.market.spreadAssumed ? ' · spread assumed' : ''}</span></span></div>
              <div className="flex items-start gap-2 rounded-xl bg-white/[0.04] px-3 py-2.5"><Clock size={14} className="mt-0.5 shrink-0 text-ink-400" /><span className="min-w-0 flex-1"><span className="block break-words text-ink-400">Market time / last closed {r.entryTf}</span><span className="block break-words leading-snug text-ink-100">{fmtDateTime(r.market.updatedAt, tz)} / {fmtDateTime(r.barTime, tz)}</span></span></div>
              <div className="flex items-start gap-2 rounded-xl bg-white/[0.04] px-3 py-2.5"><Bot size={14} className="mt-0.5 shrink-0 text-ink-400" /><span className="min-w-0 flex-1"><span className="block text-ink-400">Analysed by</span><span className="block break-words leading-snug text-ink-100">{a.origin} · {fmtDateTime(r.createdAt, tz)}{r.expiresAt ? ` · expires ${fmtDateTime(r.expiresAt, tz)}` : ''}</span></span></div>
            </div>
            <p className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-400"><span>Bid <b className="num font-medium text-ink-200">{num(r.market.bid)}</b></span><span>Ask <b className="num font-medium text-ink-200">{num(r.market.ask)}</b></span><span>Spread <b className="num font-medium text-ink-200">{num(r.market.spread)}</b></span></p>

            <div className="mt-4 grid gap-4 lg:grid-cols-[1.5fr_1fr]">
              <div className="min-w-0">
                <SignalChart bars={bars} overlay={r.overlay} markTime={r.decision !== 'WAIT' ? r.barTime : undefined} height={340} />
                <button className="btn mt-2 h-11 text-xs md:h-9" onClick={showOnChart}><CandlestickChart size={14} /> Show on chart</button>
              </div>
              <div className="min-w-0 space-y-4">
                {r.plan ? (
                  <div className={`rounded-2xl border p-3 md:p-4 ${r.decision !== 'WAIT' ? 'border-gold-500/30 bg-gold-500/[0.06]' : 'border-white/5 bg-white/[0.02]'}`}>
                    {r.decision === 'WAIT' && <p className="mb-1 text-xs text-gold-300">Plan for the forming setup: NOT confirmed, do not act on it.</p>}
                    <PlanCard plan={r.plan} digits={r.market.digits} />
                    {(() => { const src = sourceFromReport(r); return src && <SignalTradeActions key={r.id} source={src} className="mt-3 border-t border-white/5 pt-3" />; })()}
                  </div>
                ) : <p className="rounded-2xl border border-white/5 bg-white/[0.02] p-4 text-sm leading-relaxed text-ink-400">No trade plan: no strategy has its core conditions in place. WAIT is the default.</p>}
                <ScoreBars score={r.score} min={r.minScore} />
                <p className="break-words text-[11px] leading-relaxed text-ink-400">
                  <b className="text-ink-300">How the confidence score works:</b> five analysts each award 0–20 points from fixed rules (trend alignment across timeframes, market structure, indicators, liquidity/price action, risk and execution). A signal needs every mandatory strategy rule, a passing risk check and at least {r.minScore}/100. It is a rule-based confidence score, not a probability of winning.
                </p>
              </div>
            </div>
          </div>

          <MtfTable r={r} />

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="card min-w-0 space-y-5 p-4 md:p-5">
              {r.decision === 'WAIT' && <ReasonList title="Why WAIT" items={r.waitReasons} tone="muted" />}
              <ReasonList title="Technical confirmations" items={(r.confirmations ?? r.reasonsFor).slice(0, 14)} tone="up" />
              <ReasonList title="Evidence against / risks" items={r.reasonsAgainst.slice(0, 10)} tone="down" />
              {r.plan && <ReasonList title="Invalidation" items={[r.plan.invalidation]} tone="down" />}
              {r.plan && <ReasonList title="How the prices were calculated" items={r.plan.calc} tone="muted" />}
              {!!r.intrabar?.length && <ReasonList title="Intrabar (unconfirmed, not used by any rule)" items={r.intrabar.map((x) => x.note)} tone="muted" />}
            </div>
            <div className="card min-w-0 p-4 md:p-5">
              <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-ink-400">Setup checklist</h3>
              <div className="stagger space-y-1.5">
                {r.candidates.map((c, i) => (
                  <div key={i} className="flex min-h-[44px] flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-white/[0.03] px-3 py-2 text-sm">
                    <span className={`w-10 shrink-0 font-semibold ${c.side === 'BUY' ? 'text-up' : 'text-down'}`}>{c.side}</span>
                    <span className="min-w-0 flex-1 basis-[8rem] break-words leading-snug text-ink-200">{c.strategy}</span>
                    <span className="ml-auto flex shrink-0 items-center gap-2"><span className="font-mono text-xs text-ink-400">{c.met}/{c.total}</span><StatusBadge status={c.status} /></span>
                  </div>
                ))}
                {!r.candidates.length && <p className="text-sm text-ink-400">No strategy candidates for this candle.</p>}
              </div>
              <h3 className="mb-2 mt-5 text-[11px] font-semibold uppercase tracking-wider text-ink-400">Limitations</h3>
              <ul className="space-y-1 text-xs leading-relaxed text-ink-400">{r.limitations.map((l, i) => <li key={i} className="flex gap-2"><span className="shrink-0">•</span><span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{l}</span></li>)}</ul>
              <p className="mt-3 break-all text-[10.5px] text-ink-500">Report {r.id} · config {r.configHash}</p>
            </div>
          </div>

          <div className="stagger space-y-2">
            <h2 className="px-1 text-[11px] font-semibold uppercase tracking-wider text-ink-400">Analyst reports</h2>
            {r.agents.map((ag) => <AgentCard key={ag.agent} a={ag} defaultOpen={ag.agent === 'reviewer'} />)}
          </div>
        </>
      )}

      <Link to="/assistant" className="card card-link flex items-center gap-3 p-4 hover:border-gold-500/30 md:p-5">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gold-500/15 text-gold-300"><Sparkles size={18} /></span>
        <span className="min-w-0 flex-1"><span className="block font-semibold text-ink-100">Ask the AUREX AI Assistant</span><span className="block text-sm leading-relaxed text-ink-400">Questions about this analysis, your signals, journal and backtests, grounded on your data.</span></span>
        <ChevronRight size={18} className="shrink-0 text-ink-400" />
      </Link>
    </div>
  );
}
