import { useEffect, useState } from 'react';
import type { IChartApi, MouseEventParams, Time } from 'lightweight-charts';
import { ChevronDown, Eye, EyeOff, Info, Settings2, X } from 'lucide-react';
import { AurexMark } from '../components/Brand';
import { useFeed } from '../market/feed';
import type { Bar } from '../market/types';
import type { Timeframe } from '../market/timeframes';
import type { ChartConfig, IndicatorInstance } from '../store/settings';
import type { IndicatorOutput } from '../indicators/types';
import { indicatorMeta } from '../indicators/registry';
import { useAiOverlay } from '../ai/ui/overlayStore';
import { useChartMarks } from '../store/chartMarks';
import { fmtDateTime } from '../lib/time';
import { num } from '../lib/format';
import { useChartPrefs } from './chartPrefs';

const DOT: Record<string, { cls: string; label: string }> = {
  live: { cls: 'bg-up live-pulse', label: 'Live' },
  delayed: { cls: 'bg-gold-400', label: 'Delayed' },
  stale: { cls: 'bg-down', label: 'Stale' },
  closed: { cls: 'bg-ink-400', label: 'Market closed' },
  connecting: { cls: 'bg-ink-400 animate-pulse', label: 'Connecting' },
  reconnecting: { cls: 'bg-gold-500 animate-pulse', label: 'Reconnecting' },
  offline: { cls: 'bg-down', label: 'Offline' },
  error: { cls: 'bg-down', label: 'Error' },
};

interface Props {
  chart: IChartApi | null;
  getBars: () => Bar[];
  cfg: ChartConfig;
  tf: Timeframe;
  digits: number;
  tz: string;
  up: string;
  down: string;
  outputs: Map<string, IndicatorOutput>;
  indErrors: Record<string, string>;
  replayOn: boolean;
  onToggle: (inst: IndicatorInstance) => void;
  onEdit: (inst: IndicatorInstance) => void;
  onRemove: (inst: IndicatorInstance) => void;
}

const signed = (v: number, digits: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), digits)}`;

/**
 * Overlay legend in the chart's top-left corner (no box): brand coin, symbol · SPOT · timeframe, live dot; then the
 * close and change of the hovered candle (crosshair) or the last candle; then a collapsible list of indicators.
 * It subscribes to the crosshair itself so hovering re-renders only this legend, not the whole pane.
 */
export function ChartLegend(p: Props) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const status = useFeed((s) => s.status.state);
  const open = useChartPrefs((s) => s.legendIndicatorsOpen);
  const setPrefs = useChartPrefs((s) => s.setPrefs);
  const aiVisible = useAiOverlay((s) => s.visible);
  const aiReport = useAiOverlay((s) => s.report);
  const marksLabel = useChartMarks((s) => s.label);
  const marksCount = useChartMarks((s) => s.trades.length);

  useEffect(() => {
    const chart = p.chart;
    if (!chart) return;
    const h = (e: MouseEventParams<Time>) => setHoverIdx(e.logical == null || e.time == null ? null : Math.round(e.logical as number));
    chart.subscribeCrosshairMove(h);
    return () => { try { chart.unsubscribeCrosshairMove(h); } catch { /* chart already removed */ } };
  }, [p.chart]);

  const bars = p.getBars();
  const li = hoverIdx != null && hoverIdx >= 0 && hoverIdx < bars.length ? hoverIdx : bars.length - 1;
  const lb = bars[li];
  const prev = bars[li - 1];
  const ref = prev ? prev.close : lb?.open;
  const chg = lb && ref != null ? lb.close - ref : 0;
  const pctChg = lb && ref ? (chg / ref) * 100 : 0;
  const color = chg >= 0 ? p.up : p.down;
  const dot = DOT[status] ?? DOT.connecting;
  const n = p.cfg.indicators.length;

  return (
    <div className="pointer-events-none absolute left-2.5 top-2 z-20 max-w-[calc(100%-88px)] select-none text-[11px] leading-[18px] md:left-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-[radial-gradient(circle_at_35%_30%,#3A3222,#15130E)] ring-1 ring-gold-400/45">
          <AurexMark size={11} />
        </span>
        <span className="min-w-0 truncate text-[12.5px] leading-5">
          <b className="font-semibold tracking-wide text-ink-100">XAUUSD</b>
          <span className="text-ink-400"> · SPOT · {p.tf.label}</span>
        </span>
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot.cls}`} title={dot.label} aria-label={`Feed ${dot.label}`} />
        {p.replayOn && <span className="shrink-0 rounded bg-gold-500/20 px-1 text-[10px] font-semibold text-gold-300">REPLAY</span>}
      </div>

      {lb && (
        <div className="flex flex-wrap items-baseline gap-x-2 font-mono tabular-nums">
          {hoverIdx != null && <span className="hidden text-ink-400 sm:inline">{fmtDateTime(lb.time, p.tz)}</span>}
          <span className="hidden text-ink-400 sm:inline">O<b className="ml-0.5 font-medium" style={{ color }}>{num(lb.open, p.digits)}</b></span>
          <span className="hidden text-ink-400 sm:inline">H<b className="ml-0.5 font-medium" style={{ color }}>{num(lb.high, p.digits)}</b></span>
          <span className="hidden text-ink-400 sm:inline">L<b className="ml-0.5 font-medium" style={{ color }}>{num(lb.low, p.digits)}</b></span>
          <span className="text-ink-400">C<b className="ml-1 font-semibold" style={{ color }}>{num(lb.close, p.digits)}</b></span>
          <span className="font-medium" style={{ color }}>{signed(chg, p.digits)} ({signed(pctChg, 2)}%)</span>
          {lb.volume != null && <span className="text-ink-400">Vol <b className="font-medium text-ink-200">{lb.volume.toLocaleString('en-US')}</b></span>}
        </div>
      )}

      {n > 0 && (
        <button
          className="pointer-events-auto mt-1 inline-flex h-6 items-center gap-1 rounded-md border border-white/[0.08] bg-ink-950/60 px-1.5 text-[11px] font-medium text-ink-300 backdrop-blur-sm transition-all active:scale-95 hover:text-ink-100"
          onClick={() => setPrefs({ legendIndicatorsOpen: !open })}
          aria-expanded={open}
          aria-label={open ? `Hide ${n} indicator legends` : `Show ${n} indicator legends`}
        >
          <ChevronDown size={13} className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />{n}
        </button>
      )}

      {open && p.cfg.indicators.map((inst) => {
        const meta = indicatorMeta(inst.type);
        const o = p.outputs.get(inst.uid);
        const note = inst.visible ? o?.notes?.[0] : undefined;
        const err = p.indErrors[inst.uid];
        return (
          <div key={inst.uid} className="pointer-events-auto group flex flex-wrap items-center gap-x-1.5 text-ink-300">
            <span className={inst.visible ? '' : 'opacity-40'}>{meta.shortName} <span className="text-ink-400">{meta.inputs.filter((i) => i.type === 'int' || i.type === 'float').map((i) => inst.params[i.id]).join(' ')}</span></span>
            {inst.visible && !note && o?.plots.slice(0, 4).map((pl) => {
              const v = pl.values[li - (pl.offset ?? 0)];
              return <span key={pl.id} className="font-mono tabular-nums" style={{ color: inst.colors[pl.id] ?? pl.color }}>{Number.isFinite(v) ? num(v, pl.pane === 'overlay' ? p.digits : 2) : '—'}</span>;
            })}
            {note && <span className="flex items-center gap-1 text-ink-400" title={note}><Info size={11} />{note}</span>}
            {err && <span className="text-down" title={err}>error: {err.slice(0, 60)}</span>}
            <span className="flex gap-0.5 opacity-80 transition-opacity group-hover:opacity-100 md:opacity-0">
              <button className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-white/[0.06] hover:text-gold-300 md:h-6 md:w-6" title={inst.visible ? 'Hide' : 'Show'} aria-label={inst.visible ? 'Hide indicator' : 'Show indicator'} onClick={() => p.onToggle(inst)}>{inst.visible ? <Eye size={12} /> : <EyeOff size={12} />}</button>
              <button className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-white/[0.06] hover:text-gold-300 md:h-6 md:w-6" title="Settings" aria-label="Indicator settings" onClick={() => p.onEdit(inst)}><Settings2 size={12} /></button>
              <button className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-white/[0.06] hover:text-down md:h-6 md:w-6" title="Remove" aria-label="Remove indicator" onClick={() => p.onRemove(inst)}><X size={12} /></button>
            </span>
          </div>
        );
      })}

      {aiVisible && aiReport && (
        <div className="pointer-events-auto mt-0.5 flex items-center gap-1.5 text-ink-300">
          <span className={`rounded px-1 text-[10px] font-semibold ${aiReport.decision === 'BUY' ? 'bg-up/15 text-up' : aiReport.decision === 'SELL' ? 'bg-down/15 text-down' : 'bg-white/[0.06] text-ink-200'}`}>AI {aiReport.decision}</span>
          <span className="min-w-0 truncate text-ink-300" title={`${aiReport.strategyName ? `${aiReport.strategyName} · ` : ''}score ${aiReport.score.total}`}>{aiReport.strategyName ? `${aiReport.strategyName} · ` : ''}score {aiReport.score.total}</span>
          <button className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md hover:text-down md:h-5 md:w-5" title="Hide AI overlay" aria-label="Hide AI overlay" onClick={() => useAiOverlay.getState().setVisible(false)}><X size={12} /></button>
        </div>
      )}
      {marksCount > 0 && (
        <div className="pointer-events-auto flex items-center gap-1.5 text-ink-300">
          <span className="min-w-0 break-words text-gold-300">Backtest: {marksLabel} ({marksCount} trades)</span>
          <button className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md hover:text-down md:h-5 md:w-5" aria-label="Clear backtest marks" onClick={() => useChartMarks.getState().clear()}><X size={12} /></button>
        </div>
      )}
    </div>
  );
}
