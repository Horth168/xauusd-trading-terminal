import { useEffect, useRef } from 'react';
import { MismatchDirection, type IChartApi, type ISeriesApi, type SeriesType } from 'lightweight-charts';
import type { Bar } from '../market/types';
import type { Timeframe } from '../market/timeframes';
import { num } from '../lib/format';
import { formatCountdown, secondsToClose } from './countdown';

interface Props {
  chart: IChartApi;
  series: ISeriesApi<SeriesType>;
  /** the last displayed real candle (respects replay) */
  getLastBar: () => Bar | undefined;
  tf: Timeframe;
  digits: number;
  up: string;
  down: string;
  showCountdown: boolean;
  replay: boolean;
}

/**
 * Last-price label drawn over the right price scale: a solid green/red box with the price and, below it, the time
 * left until the forming candle closes. The built-in last-value label is hidden; this overlay is positioned with
 * series.priceToCoordinate() in a requestAnimationFrame loop (so it follows scroll, zoom and autoscale exactly) and
 * only touches the DOM when something visibly changed. The series' dotted price line is recoloured to match.
 */
export function LastPriceTag({ chart, series, getLastBar, tf, digits, up, down, showCountdown, replay }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const priceRef = useRef<HTMLSpanElement>(null);
  const cdRef = useRef<HTMLSpanElement>(null);
  const lastBarRef = useRef(getLastBar);
  lastBarRef.current = getLastBar;

  useEffect(() => {
    let raf = 0;
    let disposed = false;
    // cd starts as a value a countdown never has, so the first frame always writes it (clears a stale countdown when replay starts)
    const prev = { y: NaN, w: NaN, price: '', cd: '-', color: '', visible: false };
    let lineColor = '';
    const hide = (el: HTMLDivElement) => { if (prev.visible) { el.style.visibility = 'hidden'; prev.visible = false; } };

    const frame = () => {
      if (disposed) return;
      raf = requestAnimationFrame(frame);
      const el = boxRef.current;
      if (!el) return;
      let value: number | null = null;
      let dirUp = true;
      let paneH = 0, scaleW = 0, y: number | null = null;
      try {
        const d = series.dataByIndex(Number.MAX_SAFE_INTEGER, MismatchDirection.NearestLeft) as Record<string, number> | null;
        if (d) {
          value = 'close' in d ? d.close : 'value' in d ? d.value : null;
          const bar = lastBarRef.current();
          dirUp = 'open' in d && 'close' in d ? d.close >= d.open : bar ? bar.close >= bar.open : true;
        }
        if (value == null || !Number.isFinite(value)) { hide(el); return; }
        y = series.priceToCoordinate(value);
        paneH = chart.panes()[0]?.getHeight() ?? 0;
        scaleW = chart.priceScale('right').width();
      } catch {
        // chart disposed between frames
        hide(el);
        return;
      }
      if (y == null || scaleW <= 0 || y < 0 || y > paneH) { hide(el); return; }

      const color = dirUp ? up : down;
      if (color !== lineColor) {
        lineColor = color;
        try { series.applyOptions({ priceLineColor: color }); } catch { /* disposed */ }
      }
      if (!prev.visible) { el.style.visibility = 'visible'; prev.visible = true; }
      if (color !== prev.color) { el.style.backgroundColor = color; prev.color = color; }
      if (scaleW !== prev.w) { el.style.width = `${scaleW}px`; prev.w = scaleW; }
      const ry = Math.round(y);
      if (ry !== prev.y) { el.style.transform = `translate3d(0, ${ry - 9}px, 0)`; prev.y = ry; }
      const price = num(value, digits);
      if (price !== prev.price && priceRef.current) { priceRef.current.textContent = price; prev.price = price; }
      let cd = '';
      if (showCountdown && !replay) {
        const bar = lastBarRef.current();
        const left = bar ? secondsToClose(bar.time, tf, Date.now() / 1000) : null;
        if (left != null) cd = formatCountdown(left);
      }
      if (cd !== prev.cd && cdRef.current) {
        cdRef.current.textContent = cd;
        cdRef.current.style.display = cd ? 'block' : 'none';
        prev.cd = cd;
      }
    };
    raf = requestAnimationFrame(frame);
    return () => { disposed = true; cancelAnimationFrame(raf); };
  }, [chart, series, tf, digits, up, down, showCountdown, replay]);

  return (
    <div
      ref={boxRef}
      aria-hidden
      className="pointer-events-none absolute right-0 top-0 z-[15] select-none rounded-l-[3px] font-mono tabular-nums text-white shadow-[0_2px_8px_-2px_rgb(0_0_0/0.45)] will-change-transform"
      style={{ visibility: 'hidden' }}
    >
      <span ref={priceRef} className="block h-[18px] px-1.5 text-[11px] font-semibold leading-[18px]" />
      <span ref={cdRef} className="block h-[14px] px-1.5 pb-0.5 text-[10px] font-medium leading-[13px] opacity-90" style={{ display: 'none' }} />
    </div>
  );
}
