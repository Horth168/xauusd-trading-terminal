import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { getOne } from '../lib/db';
import { useAiData } from '../ai/client';
import { AgentCard, DecisionBadge, PlanCard, ReasonList, ScoreBars, StatusBadge } from '../ai/ui/components';
import { SignalChart } from '../ai/ui/SignalChart';
import { displayStatus, signalR } from '../ai/signals';
import { providerLabel } from '../market/providers/labels';
import { fmtDateTime } from '../lib/time';
import { num } from '../lib/format';
import { useSettings } from '../store/settings';
import { SignalTradeActions, sourceFromSignal } from '../components/PositionCalculator';
import type { AnalysisReport } from '../ai/types';

export default function SignalDetailPage() {
  const { id = '' } = useParams();
  const tz = useSettings((s) => s.timezone);
  const { signals, loading } = useAiData();
  const s = signals.find((x) => x.id === decodeURIComponent(id));
  const [report, setReport] = useState<AnalysisReport | null>(null);
  useEffect(() => { if (s?.reportId) getOne<any>('ai_reports', s.reportId).then((r) => setReport(r)).catch(() => setReport(null)); }, [s?.reportId]);

  if (!s) return <div className="flex flex-col items-center gap-3 py-20 text-sm text-ink-400">{loading ? <Loader2 className="animate-spin text-gold-400" /> : <>Signal not found.<Link to="/signals?tab=history" className="btn h-11 md:h-9"><ArrowLeft size={14} /> All signals</Link></>}</div>;
  const r = signalR(s);
  const overlay = report?.overlay ?? { tf: s.entryTf, levels: [], events: [], sweeps: [], zones: [], pools: [], plan: s.plan };
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <Link to="/signals?tab=history" className="-ml-2 inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-2 text-sm text-ink-400 transition-colors hover:bg-white/[0.04] hover:text-ink-100 active:scale-95"><ArrowLeft size={16} /> Signals</Link>
      <div className="card-gold page-in p-4 md:p-5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <DecisionBadge decision={s.side} large />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={displayStatus(s)} />
              {r != null && <span className={`text-sm font-bold tabular-nums ${r > 0 ? 'text-up' : 'text-down'}`}>{r > 0 ? '+' : ''}{r.toFixed(2)}R</span>}
            </div>
            <div className="break-words text-sm font-medium leading-snug text-ink-100">{s.strategyName} · {s.entryTf}</div>
            <div className="text-xs text-ink-400">{fmtDateTime(s.createdAt, tz)}</div>
          </div>
          <div className="shrink-0 text-right"><div className="eyebrow">Confidence</div><div className="num text-2xl font-semibold text-gold-300">{s.score.total}<span className="text-xs text-ink-400">/100</span></div></div>
        </div>
        {s.statusReason && <p className="mt-3 break-words text-sm leading-relaxed text-ink-300">{s.statusReason}</p>}
        <div className="mt-4 grid gap-4 lg:grid-cols-[1.5fr_1fr]">
          <div className="min-w-0"><SignalChart bars={s.candles ?? []} overlay={overlay} markTime={s.barTime} height={360} /></div>
          <div className="min-w-0 space-y-4">
            <div className="rounded-2xl border border-gold-500/30 bg-gold-500/[0.06] p-3 md:p-4"><PlanCard plan={s.plan} digits={s.market.digits} /><SignalTradeActions source={sourceFromSignal(s)} className="mt-3 border-t border-white/5 pt-3" /></div>
            <ScoreBars score={s.score} />
            <div className="grid grid-cols-2 gap-2 text-xs [&>div]:min-w-0 [&>div]:break-words [&>div]:leading-snug">
              <div className="rounded-xl bg-white/[0.03] p-2.5"><div className="text-ink-400">Price at signal</div><div className="font-mono text-ink-100">bid {num(s.market.bid)} / ask {num(s.market.ask)}</div></div>
              <div className="rounded-xl bg-white/[0.03] p-2.5"><div className="text-ink-400">Spread</div><div className="font-mono text-ink-100">{num(s.market.spread)}{s.market.spreadAssumed ? ' (assumed)' : ''}</div></div>
              <div className="rounded-xl bg-white/[0.03] p-2.5"><div className="text-ink-400">Market data time</div><div className="text-ink-100">{fmtDateTime(s.marketTime ?? s.market.updatedAt, tz)}</div></div>
              <div className="rounded-xl bg-white/[0.03] p-2.5"><div className="text-ink-400">Entry expiry</div><div className="text-ink-100">{s.expiresAt ? fmtDateTime(s.expiresAt, tz) : '—'}</div></div>
              <div className="rounded-xl bg-white/[0.03] p-2.5"><div className="text-ink-400">Higher-TF direction</div><div className={`capitalize ${s.htfDirection === 'bullish' ? 'text-up' : s.htfDirection === 'bearish' ? 'text-down' : 'text-ink-100'}`}>{s.htfDirection ?? s.biases.D1 ?? 'n/a'}</div></div>
              <div className="rounded-xl bg-white/[0.03] p-2.5"><div className="text-ink-400">Data source</div><div className="text-ink-100">{providerLabel(s.market.source)}{s.market.freshness ? ` · ${s.market.freshness}` : ''}</div></div>
              <div className="rounded-xl bg-white/[0.03] p-2.5"><div className="text-ink-400">Max favourable</div><div className="font-mono text-up">{num(s.mfe ?? 0)}</div></div>
              <div className="rounded-xl bg-white/[0.03] p-2.5"><div className="text-ink-400">Max adverse</div><div className="font-mono text-down">{num(s.mae ?? 0)}</div></div>
              {s.filledAt && <div className="col-span-2 rounded-xl bg-white/[0.03] p-2.5"><div className="text-ink-400">Entry filled</div><div className="text-ink-100">{fmtDateTime(s.filledAt, tz)}{s.timeToTargetSec ? ` · target after ${Math.round(s.timeToTargetSec / 60)} min` : ''}</div></div>}
            </div>
          </div>
        </div>
      </div>
      <div className="card min-w-0 space-y-5 p-4 md:p-5">
        <ReasonList title="Technical confirmations" items={s.confirmations?.length ? s.confirmations : s.reasonsFor} tone="up" />
        <ReasonList title="Against / risks" items={s.reasonsAgainst} tone="down" />
        <ReasonList title="Invalidation" items={[s.plan.invalidation]} tone="down" />
        <ReasonList title="How the prices were calculated" items={s.plan.calc} tone="muted" />
        <p className="break-words text-[11px] leading-relaxed text-ink-500 [overflow-wrap:anywhere]">Data: {providerLabel(s.market.source)}{s.market.source === 'mt5' && s.market.server ? ` ${s.market.server}` : ''} · signal {s.id} · confidence score is rule-based, not a win probability</p>
      </div>
      {report && <div className="stagger space-y-2"><h2 className="px-1 text-[11px] font-semibold uppercase tracking-wider text-ink-400">Multi-agent reports at signal time</h2>{report.agents.map((a) => <AgentCard key={a.agent} a={a} />)}</div>}
    </div>
  );
}
