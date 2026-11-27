import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Activity, AlertTriangle, Bot, CandlestickChart, Clock, Database, Loader2, RefreshCw, Sparkles } from 'lucide-react';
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
    <div className="inline-flex rounded-xl border border-white/5 bg-ink-900 p-1">
      {items.map(({ to, label, icon: Icon, on }) => (
        <Link key={to} to={to} className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${on ? 'bg-ink-700 text-gold-300 shadow' : 'text-ink-400 hover:text-ink-100'}`}><Icon size={13} />{label}</Link>
      ))}
    </div>
  );
}

function MtfTable({ r }: { r: AnalysisReport }) {
  const rows: MtfRow[] = r.mtf ?? (['D1', 'H4', 'H1', 'M15', 'M5'] as const).filter((tf) => r.biases[tf]).map((tf) => ({
    tf, role: 'context', bias: r.biases[tf]!, trendLabel: '—', bars: 0, lastClose: null, lastTime: null, lastEvent: null, support: null, resistance: null, emaStack: 'n/a', rsi: null, adx: null, atr: null, insufficient: false,
  }));
  return (
    <div className="card overflow-hidden">
      <h3 className="px-4 pt-4 text-[11px] font-semibold uppercase tracking-wider text-ink-400">Multi-timeframe analysis (closed candles)</h3>
      <div className="overflow-x-auto">
        <table className="table-x mt-2 min-w-[680px] text-xs">
          <thead><tr><th>TF</th><th>Role</th><th>Bias</th><th>Structure</th><th>Last break</th><th>Support</th><th>Resistance</th><th>EMA stack</th><th>RSI</th><th>ADX</th></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.tf}>
                <td className="font-semibold text-ink-100">{m.tf}</td>
                <td className="text-ink-400">{ROLE_LABEL[m.role] ?? m.role}</td>
                <td className={`font-semibold capitalize ${biasCls(m.bias)}`}>{m.bias}{m.insufficient && <span title={`${m.bars} closed candles`} className="ml-1 text-gold-300">⚠</span>}</td>
                <td className="max-w-[220px] truncate text-ink-300" title={m.trendLabel}>{m.trendLabel}</td>
                <td className="text-ink-300">{m.lastEvent ? `${m.lastEvent.kind} ${m.lastEvent.direction === 'bullish' ? '↑' : '↓'} ${num(m.lastEvent.level)}` : '—'}</td>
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
      <p className="px-4 pb-3 pt-2 text-[10.5px] text-ink-500">Roles and timeframes are configurable in Settings → AI analyst. ⚠ = fewer closed candles than the analysis needs.</p>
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
          <p className="text-sm text-ink-400">Deterministic multi-timeframe analysis of XAUUSD on closed candles. Analysis only: you place every trade yourself.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Tabs />
          <button className="btn-gold" onClick={a.run} disabled={a.running}>{a.running ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />} Analyze now</button>
        </div>
      </div>

      {a.error && <div className="flex items-start gap-2 rounded-2xl border border-down/30 bg-down/10 px-4 py-3 text-sm text-down"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{a.error}</div>}
      {!r && !a.error && <div className="card flex items-center justify-center gap-2 p-10 text-sm text-ink-400"><Loader2 size={16} className="animate-spin text-gold-400" /> Waiting for market data and the first analysis…</div>}

      {r && (
        <>
          {!!warnings.length && (
            <div className="rounded-2xl border border-gold-500/30 bg-gold-500/[0.07] px-4 py-3 text-sm text-gold-200">
              <div className="flex items-center gap-2 font-semibold"><AlertTriangle size={15} /> Data warnings</div>
              <ul className="mt-1 space-y-0.5 pl-6 text-xs">{warnings.map((w, i) => <li key={i} className="list-disc">{w}</li>)}</ul>
            </div>
          )}

          <div className="card p-4 md:p-5">
            <div className="flex flex-wrap items-center gap-3">
              <DecisionBadge decision={r.decision} large />
              <StatusBadge status={reportDisplayStatus(r)} />
              {r.status === 'SETUP_FORMING' && <StatusBadge status="SETUP_FORMING" />}
              {r.strategyName && <span className="text-sm text-ink-300">{r.strategyName} · {r.entryTf}</span>}
              {r.htfDirection && <span className="text-xs text-ink-400">{r.mtf?.find((m) => m.role === 'direction')?.tf ?? 'D1'} direction: <b className={`capitalize ${biasCls(r.htfDirection)}`}>{r.htfDirection}</b></span>}
            </div>
            <div className="mt-3 grid gap-2 text-xs sm:grid-cols-3">
              <div className="flex items-center gap-2 rounded-xl bg-white/[0.03] px-3 py-2"><Database size={14} className="shrink-0 text-ink-400" /><span className="min-w-0"><span className="block text-ink-400">Data source</span><span className="block truncate text-ink-100">{providerLabel(r.market.source)} · <b className={fresh ? 'text-up' : 'text-gold-300'}>{String(freshness).toUpperCase()}</b>{r.market.ageSec != null ? ` · ${Math.round(r.market.ageSec)}s` : ''}{r.market.spreadAssumed ? ' · spread assumed' : ''}</span></span></div>
              <div className="flex items-center gap-2 rounded-xl bg-white/[0.03] px-3 py-2"><Clock size={14} className="shrink-0 text-ink-400" /><span className="min-w-0"><span className="block text-ink-400">Market time / last closed {r.entryTf}</span><span className="block truncate text-ink-100">{fmtDateTime(r.market.updatedAt, tz)} / {fmtDateTime(r.barTime, tz)}</span></span></div>
              <div className="flex items-center gap-2 rounded-xl bg-white/[0.03] px-3 py-2"><Bot size={14} className="shrink-0 text-ink-400" /><span className="min-w-0"><span className="block text-ink-400">Analysed by</span><span className="block truncate text-ink-100">{a.origin} · {fmtDateTime(r.createdAt, tz)}{r.expiresAt ? ` · expires ${fmtDateTime(r.expiresAt, tz)}` : ''}</span></span></div>
            </div>
            <p className="mt-2 text-xs text-ink-400">Bid {num(r.market.bid)} · Ask {num(r.market.ask)} · Spread {num(r.market.spread)}</p>

            <div className="mt-4 grid gap-4 lg:grid-cols-[1.5fr_1fr]">
              <div>
                <SignalChart bars={bars} overlay={r.overlay} markTime={r.decision !== 'WAIT' ? r.barTime : undefined} height={340} />
                <button className="btn mt-2 h-9 text-xs" onClick={showOnChart}><CandlestickChart size={14} /> Show on chart</button>
              </div>
              <div className="space-y-4">
                {r.plan ? (
                  <div className={`rounded-2xl border p-3 ${r.decision !== 'WAIT' ? 'border-gold-500/25 bg-gold-500/[0.04]' : 'border-white/5 bg-white/[0.02]'}`}>
                    {r.decision === 'WAIT' && <p className="mb-1 text-xs text-gold-300">Plan for the forming setup: NOT confirmed, do not act on it.</p>}
                    <PlanCard plan={r.plan} digits={r.market.digits} />
                  </div>
                ) : <p className="rounded-2xl border border-white/5 bg-white/[0.02] p-4 text-sm text-ink-400">No trade plan: no strategy has its core conditions in place. WAIT is the default.</p>}
                <ScoreBars score={r.score} min={r.minScore} />
                <p className="text-[11px] leading-relaxed text-ink-400">
                  <b className="text-ink-300">How the confidence score works:</b> five analysts each award 0–20 points from fixed rules (trend alignment across timeframes, market structure, indicators, liquidity/price action, risk and execution). A signal needs every mandatory strategy rule, a passing risk check and at least {r.minScore}/100. It is a rule-based confidence score, not a probability of winning.
                </p>
              </div>
            </div>
          </div>

          <MtfTable r={r} />

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="card space-y-4 p-5">
              {r.decision === 'WAIT' && <ReasonList title="Why WAIT" items={r.waitReasons} tone="muted" />}
              <ReasonList title="Technical confirmations" items={(r.confirmations ?? r.reasonsFor).slice(0, 14)} tone="up" />
              <ReasonList title="Evidence against / risks" items={r.reasonsAgainst.slice(0, 10)} tone="down" />
              {r.plan && <ReasonList title="Invalidation" items={[r.plan.invalidation]} tone="down" />}
              {r.plan && <ReasonList title="How the prices were calculated" items={r.plan.calc} tone="muted" />}
              {!!r.intrabar?.length && <ReasonList title="Intrabar (unconfirmed, not used by any rule)" items={r.intrabar.map((x) => x.note)} tone="muted" />}
            </div>
            <div className="card p-5">
              <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-ink-400">Setup checklist</h3>
              <div className="space-y-1.5">
                {r.candidates.map((c, i) => (
                  <div key={i} className="flex items-center gap-2 rounded-xl bg-white/[0.03] px-3 py-2 text-sm">
                    <span className={`w-12 font-semibold ${c.side === 'BUY' ? 'text-up' : 'text-down'}`}>{c.side}</span>
                    <span className="flex-1 truncate text-ink-200">{c.strategy}</span>
                    <span className="font-mono text-xs text-ink-400">{c.met}/{c.total}</span>
                    <StatusBadge status={c.status} />
                  </div>
                ))}
              </div>
              <h3 className="mb-2 mt-5 text-[11px] font-semibold uppercase tracking-wider text-ink-400">Limitations</h3>
              <ul className="space-y-1 text-xs text-ink-400">{r.limitations.map((l, i) => <li key={i}>• {l}</li>)}</ul>
              <p className="mt-3 text-[10.5px] text-ink-500">Report {r.id} · config {r.configHash}</p>
            </div>
          </div>

          <div className="space-y-2">
            <h2 className="px-1 text-[11px] font-semibold uppercase tracking-wider text-ink-400">Analyst reports</h2>
            {r.agents.map((ag) => <AgentCard key={ag.agent} a={ag} defaultOpen={ag.agent === 'reviewer'} />)}
          </div>
        </>
      )}

      <Link to="/assistant" className="card flex items-center gap-3 p-4 transition-colors hover:border-gold-500/30">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gold-500/15 text-gold-300"><Sparkles size={18} /></span>
        <span className="min-w-0 flex-1"><span className="block font-semibold text-ink-100">Ask the AUREX AI Assistant</span><span className="block text-sm text-ink-400">Questions about this analysis, your signals, journal and backtests, grounded on your data.</span></span>
      </Link>
    </div>
  );
}
