import { LineStyle, type IPriceLine, type ISeriesApi, type SeriesMarker, type SeriesType, type Time } from 'lightweight-charts';
import type { Bar } from '../../market/types';
import type { AiOverlay } from '../types';
import { ALL_AI_LAYERS, type AiLayers } from './overlayStore';

/** Resolved colours for AI annotations; callers pass theme tokens, defaults are the AUREX dark palette. */
export interface AiColors { up: string; down: string; gold: string; info: string; liquidity: string; choch: string; sweep: string }
export const DEFAULT_AI_COLORS: AiColors = { up: '#24B68A', down: '#E45D68', gold: '#D6B66D', info: '#6E96DC', liquidity: '#B58CE0', choch: '#B58CE0', sweep: '#E59A4F' };

/** Price lines for AI levels (S/R, liquidity, entry, SL, TP1–TP3). Returns them so callers can remove them. Labels are short tags. */
export function addOverlayLines(series: ISeriesApi<SeriesType>, ov: AiOverlay, layers: AiLayers = ALL_AI_LAYERS, c: AiColors = DEFAULT_AI_COLORS): IPriceLine[] {
  const lines: IPriceLine[] = [];
  const add = (price: number, color: string, style: LineStyle, width: 1 | 2, title: string, axis = true) => {
    if (Number.isFinite(price)) lines.push(series.createPriceLine({ price, color, lineStyle: style, lineWidth: width, axisLabelVisible: axis, title }));
  };
  if (layers.sr) for (const l of ov.levels.slice(0, 6)) add(l.price, l.kind === 'support' ? c.up : c.down, LineStyle.Dotted, 1, l.kind === 'support' ? 'S' : 'R', false);
  if (layers.liquidity) for (const pool of ov.pools.slice(0, 4)) add(pool.price, c.liquidity, LineStyle.SparseDotted, 1, pool.side === 'buy' ? 'BSL' : 'SSL', false);
  const p = ov.plan;
  if (p) {
    if (layers.entry) add(p.entryRef, c.gold, LineStyle.Solid, 2, p.side);
    if (layers.sl) add(p.sl, c.down, LineStyle.Dashed, 2, 'SL');
    if (layers.tp) {
      add(p.tp1, c.up, LineStyle.Dashed, 2, 'TP1');
      add(p.tp2, c.up, LineStyle.Dotted, 2, 'TP2');
      if (p.tp3 != null) add(p.tp3, c.up, LineStyle.SparseDotted, 1, 'TP3');
    }
  }
  return lines;
}

/** Markers for BOS / CHoCH and liquidity sweeps, snapped to bars present on the chart. */
export function overlayMarkers(ov: AiOverlay, bars: Bar[], tfSeconds: number, layers: AiLayers = ALL_AI_LAYERS, c: AiColors = DEFAULT_AI_COLORS): SeriesMarker<Time>[] {
  const times = new Set(bars.map((b) => b.time));
  const snap = (t: number) => {
    const bucket = Math.floor(t / tfSeconds) * tfSeconds;
    return times.has(bucket) ? bucket : null;
  };
  const out: SeriesMarker<Time>[] = [];
  for (const e of ov.events) {
    if (e.kind === 'BOS' ? !layers.bos : !layers.choch) continue;
    const t = snap(e.time);
    if (t != null) out.push({ time: t as Time, position: e.direction === 'bullish' ? 'belowBar' : 'aboveBar', shape: 'square', color: e.kind === 'CHOCH' ? c.choch : c.info, text: e.kind === 'CHOCH' ? 'CHoCH' : 'BOS', size: 0.6 });
  }
  if (layers.liquidity) for (const s of ov.sweeps) {
    const t = snap(s.time);
    if (t != null) out.push({ time: t as Time, position: s.side === 'buy' ? 'aboveBar' : 'belowBar', shape: 'circle', color: c.sweep, text: 'Sweep', size: 0.6 });
  }
  return out;
}
