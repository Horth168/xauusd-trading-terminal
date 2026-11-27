import { useEffect, useRef, useState } from 'react';
import type { IChartApi, ISeriesApi, Logical, SeriesType } from 'lightweight-charts';
import type { Bar } from '../../market/types';
import type { AiOverlay } from '../types';
import { atr } from '../../indicators/ta';
import { token, useResolvedTheme } from '../../store/theme';
import { ALL_AI_LAYERS, type AiLayers } from './overlayStore';

/**
 * Draws time/price rectangles (FVG, order blocks = supply/demand, S/R zones, entry zone, invalidation zone) over a
 * Lightweight Chart. Pointer events are disabled, so all chart interactions and drawing tools keep working underneath.
 * Labels are short tags (FVG, OB, S, R, BUY, SL) to keep the chart readable.
 */
export function AiZones({ chart, series, getBars, tfSeconds, overlay, layers = ALL_AI_LAYERS }: { chart: IChartApi; series: ISeriesApi<SeriesType>; getBars: () => Bar[]; tfSeconds: number; overlay: AiOverlay | null; layers?: AiLayers }) {
  const ref = useRef<SVGSVGElement>(null);
  const [, force] = useState(0);
  const theme = useResolvedTheme((s) => s.theme);
  const atrCache = useRef<{ key: string; value: number }>({ key: '', value: NaN });
  useEffect(() => {
    let raf = 0, sig = '';
    const loop = () => {
      const r = ref.current?.getBoundingClientRect();
      const range = chart.timeScale().getVisibleLogicalRange();
      const s = `${range?.from},${range?.to},${series.priceToCoordinate(1000)},${series.priceToCoordinate(5000)},${r?.width},${r?.height},${getBars().length}`;
      if (s !== sig) { sig = s; force((x) => x + 1); }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [chart, series, getBars]);

  if (!overlay) return <svg ref={ref} className="pointer-events-none absolute inset-0 z-[5] h-full w-full" />;
  void theme; // re-render on theme change so token() colours update
  const C = { up: token('up'), down: token('down'), gold: token('gold-400'), info: token('info') };
  const bars = getBars();
  const logical = (t: number) => {
    if (!bars.length) return 0;
    const last = bars.length - 1;
    if (t >= bars[last].time) return last + (t - bars[last].time) / tfSeconds;
    if (t <= bars[0].time) return (t - bars[0].time) / tfSeconds;
    let lo = 0, hi = last;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (bars[m].time <= t) lo = m; else hi = m; }
    return lo + (t - bars[lo].time) / Math.max(1, bars[hi].time - bars[lo].time);
  };
  const x = (t: number) => chart.timeScale().logicalToCoordinate(logical(t) as Logical) ?? -9999;
  const y = (p: number) => series.priceToCoordinate(p) ?? -9999;
  const W = ref.current?.getBoundingClientRect().width ?? 2000;
  const rect = (key: string, t0: number, top: number, bottom: number, color: string, fillAlpha: number, label: string, dim = false) => {
    if (!Number.isFinite(top) || !Number.isFinite(bottom)) return null;
    const x0 = Math.max(-10, x(t0)), y0 = y(top), y1 = y(bottom);
    if (y0 < -5000 || y1 < -5000) return null;
    return (
      <g key={key} opacity={dim ? 0.45 : 1}>
        <rect x={x0} y={Math.min(y0, y1)} width={Math.max(0, W - x0)} height={Math.max(1, Math.abs(y1 - y0))} fill={color} fillOpacity={fillAlpha} stroke={color} strokeOpacity={0.7} strokeWidth={0.8} strokeDasharray="3 3" />
        {label && <text x={Math.max(4, x0 + 4)} y={Math.min(y0, y1) + 10} fill={color} fontSize={9.5} fontWeight={600} letterSpacing={0.3}>{label}</text>}
      </g>
    );
  };

  // S/R zone half-height: a quarter of the chart's own ATR(14) — derived from the displayed candles, not invented.
  let band = NaN;
  if (layers.sr && overlay.levels.length && bars.length > 15) {
    const key = `${bars.length}:${bars[bars.length - 1].time}:${bars[bars.length - 1].close}`;
    if (atrCache.current.key !== key) { const a = atr(bars, 14); atrCache.current = { key, value: a[a.length - 1] }; }
    band = atrCache.current.value * 0.25;
  }

  const p = overlay.plan;
  const lastT = bars[bars.length - 1]?.time ?? 0;
  const firstT = bars[0]?.time ?? 0;
  return (
    <svg ref={ref} className="pointer-events-none absolute inset-0 z-[5] h-full w-full overflow-hidden">
      {Number.isFinite(band) && overlay.levels.slice(0, 6).map((l, i) => rect(`sr${i}`, Math.max(firstT, l.lastTime - tfSeconds * 40), l.price + band, l.price - band, l.kind === 'support' ? C.up : C.down, 0.06, ''))}
      {overlay.zones.filter((z) => (z.kind === 'FVG' ? layers.fvg : layers.ob)).map((z, i) =>
        rect(`z${i}`, z.time, z.top, z.bottom, z.direction === 'bullish' ? C.up : C.down, 0.1, z.kind === 'OB' ? (z.direction === 'bullish' ? 'Demand OB' : 'Supply OB') : 'FVG', z.mitigated))}
      {p && layers.entry && rect('entry', lastT - tfSeconds * 6, p.entryHigh, p.entryLow, C.gold, 0.16, p.side)}
      {p && layers.sl && rect('inval', lastT - tfSeconds * 6, p.sl, p.side === 'BUY' ? p.sl - p.risk * 0.25 : p.sl + p.risk * 0.25, C.down, 0.14, '')}
    </svg>
  );
}
