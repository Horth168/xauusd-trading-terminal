import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AreaSeries, BarSeries, CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineSeries, LineStyle, LineType, PriceScaleMode,
  createChart, createSeriesMarkers, createTextWatermark,
  type IChartApi, type IPriceLine, type ISeriesApi, type ISeriesMarkersPluginApi, type ITextWatermarkPluginApi, type LineWidth, type SeriesMarker, type SeriesType, type Time, type UTCTimestamp,
  type DeepPartial, type ChartOptions,
} from 'lightweight-charts';
import { ChevronsLeft, ChevronsRight, CloudOff, Loader2, Pause, Play, RefreshCw, X } from 'lucide-react';
import { Button, Select } from '../components/ui';
import { feed, useFeed } from '../market/feed';
import { upsertBar } from '../market/aggregate';
import { bucketStart, getTimeframe } from '../market/timeframes';
import type { Bar } from '../market/types';
import { useSettings, type IndicatorInstance } from '../store/settings';
import { computeInstance, indicatorMeta, paneOverride, useScripts } from '../indicators/registry';
import { heikinAshi } from '../indicators/ta';
import type { IndicatorOutput } from '../indicators/types';
import { fmtDateTime, fmtTime, fmtDate, tzOffset } from '../lib/time';
import { num } from '../lib/format';
import { DrawingLayer } from './drawings/DrawingLayer';
import { useDrawings } from './drawings/model';
import { useChartMarks } from '../store/chartMarks';
import { useAlerts, createPriceAlert } from '../alerts/engine';
import { useAiOverlay } from '../ai/ui/overlayStore';
import { addOverlayLines, overlayMarkers } from '../ai/ui/overlayMarks';
import { AiZones } from '../ai/ui/AiZones';
import type { AiColors } from '../ai/ui/overlayMarks';
import { useResolvedTheme } from '../store/theme';
import { chartColors, type ChartColors } from './chartTheme';
import { useChartPrefs, type PriceScaleModeId } from './chartPrefs';
import { ChartLegend } from './ChartLegend';
import { LastPriceTag } from './LastPriceTag';
import { sessionTint } from './sessions';
import { providerLabel } from '../market/providers/labels';
import { barIndexAtTime, clampCursor, followRange, resumeCursor } from './replay';

interface Props {
  index: number;
  active: boolean;
  /** draw the gold 'active pane' ring (multi-chart layouts only) */
  highlight?: boolean;
  onActivate: () => void;
  onEditIndicator: (chartIndex: number, uid: string) => void;
  registerApi?: (api: PaneApi | null) => void;
}

export interface PaneApi {
  screenshot: () => Promise<Blob | null>;
  startReplay: () => void;
}

const aiColors = (c: ChartColors): AiColors => ({ up: c.up, down: c.down, gold: c.gold, info: c.info, liquidity: '#B58CE0', choch: '#B58CE0', sweep: '#E59A4F' });

function chartThemeOptions(c: ChartColors, grid = true): DeepPartial<ChartOptions> {
  const label = { labelBackgroundColor: c.crossLabel, color: c.cross, style: LineStyle.Dashed, width: 1 as LineWidth };
  return {
    layout: { background: { type: ColorType.Solid, color: c.bg }, textColor: c.text, panes: { separatorColor: c.sep, separatorHoverColor: c.sepHover } },
    grid: { vertLines: { color: c.grid, visible: grid }, horzLines: { color: c.grid, visible: grid } },
    crosshair: { vertLine: label, horzLine: label },
    rightPriceScale: { borderColor: c.border, borderVisible: false },
    timeScale: { borderColor: c.border, borderVisible: false },
  };
}

/**
 * Options applied to the main price series for the current theme + chart type. The built-in last-value label is
 * hidden (LastPriceTag draws a label with the candle countdown instead); the dotted price line stays and is
 * recoloured green/red by LastPriceTag.
 */
function mainSeriesOptions(type: string, c: ChartColors) {
  const live = { priceLineVisible: true, priceLineStyle: LineStyle.Dotted, priceLineWidth: 1 as LineWidth, lastValueVisible: false };
  if (type === 'line') return { ...live, color: c.gold };
  if (type === 'area') return { ...live, lineColor: c.gold, topColor: c.goldTop, bottomColor: c.goldBottom };
  if (type === 'bars') return { ...live, upColor: c.up, downColor: c.down, thinBars: false };
  return { ...live, upColor: c.up, downColor: c.down, wickUpColor: c.up, wickDownColor: c.down, borderVisible: false };
}

const SCALE_MODE: Record<PriceScaleModeId, PriceScaleMode> = { normal: PriceScaleMode.Normal, log: PriceScaleMode.Logarithmic, percent: PriceScaleMode.Percentage };
/** Magnet to the full OHLC for candle-like charts, to the close for line / area. */
const crosshairMode = (magnet: boolean, type: string) => (!magnet ? CrosshairMode.Normal : type === 'line' || type === 'area' ? CrosshairMode.Magnet : CrosshairMode.MagnetOHLC);
const watermarkSize = (w: number) => (w < 420 ? 30 : w < 900 ? 44 : 56);

const withAlpha = (color: string, hexAlpha: string) => (/^#[0-9a-f]{6}$/i.test(color) ? color + hexAlpha : color);
const asWidth = (w: number | undefined): LineWidth => Math.max(1, Math.min(4, Math.round(w ?? 2))) as LineWidth;

interface IndRender {
  key: string;
  series: ISeriesApi<SeriesType>[];
  lines: IPriceLine[];
}

const t = (x: number) => x as UTCTimestamp;

export function ChartPane({ index, active, highlight = false, onActivate, onEditIndicator, registerApi }: Props) {
  const cfg = useSettings((s) => s.charts[index]);
  const tz = useSettings((s) => s.timezone);
  const contractSize = useSettings((s) => s.contractSize);
  const updateChart = useSettings((s) => s.updateChart);
  const generation = useFeed((s) => s.generation);
  const source = useFeed((s) => s.source);
  const digits = useFeed((s) => s.symbol.digits);
  const scripts = useScripts((s) => s.scripts);
  const alerts = useAlerts((s) => s.alerts);
  const marks = useChartMarks();
  const aiVisible = useAiOverlay((s) => s.visible);
  const aiOverlay = useAiOverlay((s) => s.overlay);
  const aiLayers = useAiOverlay((s) => s.layers);
  const theme = useResolvedTheme((s) => s.theme);
  const showSessions = useChartPrefs((s) => s.sessionShading);
  const crosshairMagnet = useChartPrefs((s) => s.crosshairMagnet);
  const priceScaleMode = useChartPrefs((s) => s.priceScaleMode);
  const showCountdown = useChartPrefs((s) => s.showCountdown);
  const showWatermark = useChartPrefs((s) => s.showWatermark);
  const showGrid = useChartPrefs((s) => s.showGrid);
  const showVolume = useChartPrefs((s) => s.showVolume);
  const extrasRef = useRef({ showSessions, showVolume });
  extrasRef.current = { showSessions, showVolume };
  const [initialColors] = useState(chartColors);
  const colorsRef = useRef<ChartColors>(initialColors);

  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const mainRef = useRef<ISeriesApi<SeriesType> | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const volRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const sessRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const watermarkRef = useRef<ITextWatermarkPluginApi<Time> | null>(null);
  const barsRef = useRef<Bar[]>([]);
  const indRef = useRef(new Map<string, IndRender>());
  const outputsRef = useRef(new Map<string, IndicatorOutput>());
  const askLineRef = useRef<IPriceLine | null>(null);
  const alertLinesRef = useRef<IPriceLine[]>([]);
  const loadingOlder = useRef(false);
  const [chartReady, setChartReady] = useState<{ chart: IChartApi; series: ISeriesApi<SeriesType> } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [empty, setEmpty] = useState(false);
  const [retry, setRetry] = useState(0);
  const [indErrors, setIndErrors] = useState<Record<string, string>>({});
  const [, bump] = useState(0);

  // Replay state
  const [replay, setReplay] = useState<{ mode: 'off' | 'pick' | 'on'; cursor: number; playing: boolean; speed: number }>({ mode: 'off', cursor: 0, playing: false, speed: 1 });
  const replayRef = useRef(replay);
  replayRef.current = replay;
  /** close time of the candle last shown in replay; lets replay survive a timeframe change */
  const replayEndRef = useRef<number | null>(null);
  /** next cursor change is the start of a replay: position the candle at ~80 % of the view */
  const replayEnterRef = useRef(false);
  const prevReplayMode = useRef(replay.mode);
  const pickDown = useRef<{ x: number; y: number; id: number } | null>(null);
  const [replayBarH, setReplayBarH] = useState(0);

  const tf = useMemo(() => getTimeframe(cfg.tf), [cfg.tf]);
  const tfRef = useRef(tf);
  tfRef.current = tf;
  const isHA = cfg.chartType === 'heikin' || cfg.indicators.some((i) => i.type === 'heikin' && i.visible);

  const displayBars = useCallback((): Bar[] => {
    const r = replayRef.current;
    const b = barsRef.current;
    return r.mode === 'on' ? b.slice(0, r.cursor + 1) : b;
  }, []);
  const lastBar = useCallback((): Bar | undefined => {
    const r = replayRef.current;
    const b = barsRef.current;
    return r.mode === 'on' ? b[Math.min(r.cursor, b.length - 1)] : b[b.length - 1];
  }, []);

  // ---------- chart lifecycle ----------
  useEffect(() => {
    const el = containerRef.current!;
    const c = chartColors();
    colorsRef.current = c;
    const prefs = useChartPrefs.getState();
    const themed = chartThemeOptions(c, prefs.showGrid);
    const chart = createChart(el, {
      ...themed,
      autoSize: true,
      layout: { ...themed.layout, fontSize: 11, fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace", attributionLogo: false },
      crosshair: { ...themed.crosshair, mode: crosshairMode(prefs.crosshairMagnet, useSettings.getState().charts[index]?.chartType ?? 'candles') },
      rightPriceScale: { ...themed.rightPriceScale, mode: SCALE_MODE[prefs.priceScaleMode], minimumWidth: 66, entireTextOnly: true, scaleMargins: { top: 0.1, bottom: 0.08 } },
      timeScale: { ...themed.timeScale, timeVisible: true, secondsVisible: false, rightOffset: 8, barSpacing: 8, minBarSpacing: 0.5 },
      // Kinetic (momentum) scrolling on touch and mouse; pinch / wheel zoom; double-click an axis to reset it.
      kineticScroll: { touch: true, mouse: true },
      handleScale: { axisPressedMouseMove: true, axisDoubleClickReset: true, mouseWheel: true, pinch: true },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    });
    chartRef.current = chart;
    // Faint centred watermark behind the candles (text / colour / size applied by an effect below).
    watermarkRef.current = createTextWatermark(chart.panes()[0], { visible: false, horzAlign: 'center', vertAlign: 'center', lines: [] });
    chart.subscribeClick(() => {
      if (replayRef.current.mode === 'pick') return; // picking uses pointer events (same for touch and mouse)
      if (useDrawings.getState().tool === 'cursor') useDrawings.getState().select(null);
    });
    return () => {
      chartRef.current = null;
      chart.remove();
      mainRef.current = null;
      markersRef.current = null;
      volRef.current = null;
      sessRef.current = null;
      watermarkRef.current = null;
      if (indTimer.current) { clearTimeout(indTimer.current); indTimer.current = null; }
      indRef.current.clear();
      setChartReady(null);
    };
  }, []);

  // timezone-aware axis labels
  useEffect(() => {
    chartRef.current?.applyOptions({
      localization: { timeFormatter: (time: Time) => fmtDateTime(time as number, tz), priceFormatter: (p: number) => num(p, digits) },
      timeScale: {
        tickMarkFormatter: (time: Time, type: number) => {
          const s = time as number;
          if (type === 0) return new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric' }).format(s * 1000);
          if (type === 1) return new Intl.DateTimeFormat('en-GB', { timeZone: tz, month: 'short' }).format(s * 1000);
          if (type === 2) return new Intl.DateTimeFormat('en-US', { timeZone: tz, day: 'numeric', month: 'short' }).format(s * 1000);
          return fmtTime(s, tz, type === 4);
        },
      },
    });
  }, [tz, digits]);

  // theme: recolour the existing chart in place (no re-creation, nothing to leak)
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const c = chartColors();
    colorsRef.current = c;
    chart.applyOptions(chartThemeOptions(c, useChartPrefs.getState().showGrid));
    mainRef.current?.applyOptions(mainSeriesOptions(cfg.chartType, c));
    askLineRef.current?.applyOptions({ color: c.info });
    updateMarkers();
    syncExtras();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme]);

  // chart display preferences (grid, crosshair magnet, price scale mode)
  useEffect(() => {
    const c = colorsRef.current;
    chartRef.current?.applyOptions({ grid: { vertLines: { color: c.grid, visible: showGrid }, horzLines: { color: c.grid, visible: showGrid } } });
  }, [showGrid, theme]);
  useEffect(() => { chartRef.current?.applyOptions({ crosshair: { mode: crosshairMode(crosshairMagnet, cfg.chartType) } }); }, [crosshairMagnet, cfg.chartType]);
  useEffect(() => { chartRef.current?.priceScale('right').applyOptions({ mode: SCALE_MODE[priceScaleMode] }); }, [priceScaleMode]);

  // watermark "XAUUSD · 15m"
  useEffect(() => {
    const wm = watermarkRef.current;
    const el = containerRef.current;
    if (!wm || !el) return;
    let size = 0;
    const apply = () => {
      const next = watermarkSize(el.clientWidth);
      if (next === size && size) return;
      size = next;
      wm.applyOptions({
        visible: showWatermark,
        lines: [{ text: `XAUUSD · ${tf.label}`, color: colorsRef.current.watermark, fontSize: next, fontStyle: '600', fontFamily: 'Inter, ui-sans-serif, system-ui, -apple-system, sans-serif' }],
      });
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, [showWatermark, tf.label, theme]);

  // main series (recreated when chart type changes)
  useEffect(() => {
    const chart = chartRef.current!;
    if (mainRef.current) { markersRef.current?.detach(); chart.removeSeries(mainRef.current); markersRef.current = null; }
    const fmt = { type: 'price' as const, precision: digits, minMove: 1 / 10 ** digits };
    const c = colorsRef.current;
    let s: ISeriesApi<SeriesType>;
    if (cfg.chartType === 'line') s = chart.addSeries(LineSeries, { ...mainSeriesOptions('line', c), lineWidth: 2, priceFormat: fmt });
    else if (cfg.chartType === 'area') s = chart.addSeries(AreaSeries, { ...mainSeriesOptions('area', c), lineWidth: 2, priceFormat: fmt });
    else if (cfg.chartType === 'bars') s = chart.addSeries(BarSeries, { ...mainSeriesOptions('bars', c), priceFormat: fmt });
    else s = chart.addSeries(CandlestickSeries, { ...mainSeriesOptions('candles', c), priceFormat: fmt });
    mainRef.current = s;
    markersRef.current = createSeriesMarkers(s, []);
    askLineRef.current = null;
    alertLinesRef.current = [];
    setChartReady({ chart, series: s });
    if (barsRef.current.length) applyMain();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.chartType, digits]);

  const toSeriesData = useCallback((bars: Bar[]) => {
    const src = isHA ? heikinAshi(bars) : bars;
    if (cfg.chartType === 'line' || cfg.chartType === 'area') return src.map((b) => ({ time: t(b.time), value: b.close }));
    return src.map((b) => ({ time: t(b.time), open: b.open, high: b.high, low: b.low, close: b.close }));
  }, [isHA, cfg.chartType]);

  /**
   * Volume histogram (only when the provider really supplies volume — spot XAU/USD usually doesn't, then nothing is
   * drawn) and London / New York session shading on intraday charts. Both live on hidden overlay scales in pane 0
   * (so they never affect the price scale or the crosshair magnet) and are ordered beneath the candles.
   */
  const syncExtras = useCallback(() => {
    const chart = chartRef.current;
    if (!chart || !mainRef.current) return;
    const bars = displayBars();
    const c = colorsRef.current;
    const ftf = tfRef.current;
    const vol = extrasRef.current.showVolume && bars.some((b) => (b.volume ?? 0) > 0);
    if (vol) {
      if (!volRef.current) {
        volRef.current = chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false }, 0);
        chart.priceScale('vol', 0).applyOptions({ scaleMargins: { top: 0.8, bottom: 0 }, visible: false });
      }
      volRef.current.setData(bars.map((b) => (b.volume != null ? { time: t(b.time), value: b.volume, color: b.close >= b.open ? c.upFill : c.downFill } : { time: t(b.time) })));
      volRef.current.setSeriesOrder(0);
    } else if (volRef.current) { chart.removeSeries(volRef.current); volRef.current = null; }
    chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.1, bottom: vol ? 0.22 : 0.08 } });

    const sess = extrasRef.current.showSessions && !ftf.calendar && ftf.seconds < 4 * 3600 && bars.length > 0;
    if (sess) {
      if (!sessRef.current) {
        sessRef.current = chart.addSeries(HistogramSeries, { priceScaleId: 'sess', base: 0, autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 1 } }), lastValueVisible: false, priceLineVisible: false, priceFormat: { type: 'price', precision: 0, minMove: 1 } }, 0);
        chart.priceScale('sess', 0).applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false });
      }
      sessRef.current.setData(bars.map((b) => { const col = sessionTint(b.time, c.light); return col ? { time: t(b.time), value: 1, color: col } : { time: t(b.time) }; }));
      sessRef.current.setSeriesOrder(0);
    } else if (sessRef.current) { chart.removeSeries(sessRef.current); sessRef.current = null; }
  }, [displayBars]);

  /** Live update of the forming candle for the volume / session series (no full redraw). */
  const updateExtras = useCallback((bar: Bar) => {
    const c = colorsRef.current;
    if (volRef.current && bar.volume != null) volRef.current.update({ time: t(bar.time), value: bar.volume, color: bar.close >= bar.open ? c.upFill : c.downFill });
    else if (!volRef.current && extrasRef.current.showVolume && (bar.volume ?? 0) > 0) syncExtras();
    if (sessRef.current) {
      const col = sessionTint(bar.time, c.light);
      sessRef.current.update(col ? { time: t(bar.time), value: 1, color: col } : { time: t(bar.time) });
    }
  }, [syncExtras]);

  const applyMain = useCallback(() => {
    const s = mainRef.current;
    if (!s) return;
    s.setData(toSeriesData(displayBars()) as any);
    syncExtras();
  }, [toSeriesData, displayBars, syncExtras]);

  useEffect(() => { syncExtras(); }, [showVolume, showSessions, tf, syncExtras]);

  // ---------- indicators ----------
  const indTimer = useRef<number | null>(null);
  const runIndicators = useCallback(async () => {
    const chart = chartRef.current;
    if (!chart || !mainRef.current) return;
    const bars = displayBars();
    if (!bars.length) return;
    const tzOff = tzOffset(tz, bars[bars.length - 1].time);
    const visible = cfg.indicators.filter((i) => i.visible && i.type !== 'heikin');
    const results = await Promise.all(visible.map((inst) => computeInstance(inst, bars, tzOff).then((o) => ({ inst, o, err: null as string | null })).catch((e) => ({ inst, o: null, err: String(e.message ?? e) }))));
    if (chartRef.current !== chart) return;
    const errs: Record<string, string> = {};
    results.forEach((r) => { if (r.err) errs[r.inst.uid] = r.err; });
    setIndErrors(errs);
    outputsRef.current = new Map(results.filter((r) => r.o).map((r) => [r.inst.uid, r.o!]));

    // structure signature: when it changes, rebuild all indicator series (keeps pane indexes consistent)
    const sig = results.map((r) => `${r.inst.uid}:${r.inst.lineWidth}:${r.o ? r.o.plots.map((p) => `${p.id}/${p.style}/${p.pane}/${p.color}`).join(',') + '|' + r.o.hlines.map((h) => h.price).join(',') : 'x'}`).join(';');
    const current = [...indRef.current.values()].map((r) => r.key).join(';');
    if (sig !== current || indRef.current.size !== results.length) {
      for (const r of indRef.current.values()) r.series.forEach((s) => chart.removeSeries(s));
      indRef.current.clear();
      let paneCounter = 0;
      for (const r of results) {
        const entry: IndRender = { key: '', series: [], lines: [] };
        if (r.o) {
          const separate = r.o.plots.some((p) => p.pane === 'separate');
          const pane = separate ? ++paneCounter : 0;
          // An oscillator the user moved onto the price chart gets its own hidden scale so it can't squash the candles.
          const ownScale = !separate && paneOverride(r.inst) === 'overlay' && !indicatorMeta(r.inst.type).overlay;
          const scaleId = ownScale ? `ind-${r.inst.uid}` : undefined;
          for (const p of r.o.plots) {
            const color = r.inst.colors[p.id] ?? p.color;
            const precise = pane > 0 || ownScale;
            const common = { priceLineVisible: false, lastValueVisible: !ownScale, title: '', ...(scaleId ? { priceScaleId: scaleId } : {}), priceFormat: { type: 'price' as const, precision: precise ? 2 : digits, minMove: precise ? 0.01 : 1 / 10 ** digits } };
            const lineWidth = asWidth(p.lineWidth ?? r.inst.lineWidth);
            let s: ISeriesApi<SeriesType>;
            if (p.style === 'histogram') s = chart.addSeries(HistogramSeries, { ...common, color }, pane);
            else if (p.style === 'area') s = chart.addSeries(AreaSeries, { ...common, lineColor: color, topColor: withAlpha(color, '55'), bottomColor: withAlpha(color, '00'), lineWidth }, pane);
            else s = chart.addSeries(LineSeries, { ...common, color, lineWidth, lineType: p.style === 'step' ? LineType.WithSteps : LineType.Simple, lineVisible: p.style !== 'dots', pointMarkersVisible: p.style === 'dots', crosshairMarkerVisible: false }, pane);
            entry.series.push(s);
          }
          if (scaleId) chart.priceScale(scaleId, 0).applyOptions({ scaleMargins: { top: 0.75, bottom: 0.02 }, visible: false });
          if (entry.series[0]) for (const h of r.o.hlines) entry.lines.push(entry.series[0].createPriceLine({ price: h.price, color: h.color, lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: h.title }));
        }
        entry.key = `${r.inst.uid}:${r.inst.lineWidth}:${r.o ? r.o.plots.map((p) => `${p.id}/${p.style}/${p.pane}/${p.color}`).join(',') + '|' + r.o.hlines.map((h) => h.price).join(',') : 'x'}`;
        indRef.current.set(r.inst.uid, entry);
      }
      // Main price pane gets most of the space; each oscillator pane an equal share of the rest.
      const panes = chart.panes();
      if (panes.length > 1) {
        panes[0].setStretchFactor(Math.max(2, 6 - panes.length));
        panes.slice(1).forEach((p) => p.setStretchFactor(1));
      }
    }
    // data
    const last = bars[bars.length - 1].time;
    for (const r of results) {
      const entry = indRef.current.get(r.inst.uid);
      if (!entry || !r.o) continue;
      r.o.plots.forEach((p, k) => {
        const s = entry.series[k];
        if (!s) return;
        const off = p.offset ?? 0;
        const data: { time: UTCTimestamp; value?: number; color?: string }[] = [];
        for (let i = 0; i < p.values.length; i++) {
          const j = i + off;
          if (j < 0) continue;
          const time = j < bars.length ? bars[j].time : last + (j - bars.length + 1) * tf.seconds;
          const v = p.values[i];
          if (!Number.isFinite(v)) { data.push({ time: t(time) }); continue; }
          const c = p.colors?.[i];
          data.push(c ? { time: t(time), value: v, color: c } : { time: t(time), value: v });
        }
        data.sort((a, b) => a.time - b.time);
        s.setData(dedupe(data));
      });
    }
    updateMarkers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.indicators, tz, digits, displayBars, tf.seconds, scripts]);

  const scheduleIndicators = useCallback((delay = 400) => {
    if (indTimer.current) return;
    indTimer.current = window.setTimeout(() => { indTimer.current = null; runIndicators(); }, delay);
  }, [runIndicators]);

  useEffect(() => { if (chartReady && barsRef.current.length) runIndicators(); }, [chartReady, runIndicators]);

  // ---------- markers (indicator signals + backtest trades) ----------
  const updateMarkers = useCallback(() => {
    const m = markersRef.current;
    if (!m) return;
    const bars = displayBars();
    const times = new Set(bars.map((b) => b.time));
    const out: SeriesMarker<Time>[] = [];
    for (const o of outputsRef.current.values()) for (const mk of o.markers) {
      const b = bars[mk.index];
      if (b) out.push({ time: t(b.time), position: mk.position, shape: mk.shape, color: mk.color, text: mk.text });
    }
    const st = useChartMarks.getState();
    for (const tr of st.trades) {
      const et = bucketStart(tr.entryTime, tf), xt = bucketStart(tr.exitTime, tf);
      const long = tr.side === 'long';
      const c = colorsRef.current;
      if (times.has(et)) out.push({ time: t(et), position: long ? 'belowBar' : 'aboveBar', shape: long ? 'arrowUp' : 'arrowDown', color: long ? c.up : c.down, text: `#${tr.id} ${long ? 'L' : 'S'}` });
      if (times.has(xt)) out.push({ time: t(xt), position: long ? 'aboveBar' : 'belowBar', shape: 'circle', color: tr.pnl >= 0 ? c.up : c.down, text: `${tr.pnl >= 0 ? '+' : ''}${tr.pnl.toFixed(0)}` });
    }
    const ai = useAiOverlay.getState();
    if (ai.visible && ai.overlay) out.push(...overlayMarkers(ai.overlay, bars, tf.seconds, ai.layers, aiColors(colorsRef.current)));
    out.sort((a, b) => (a.time as number) - (b.time as number));
    m.setMarkers(out);
  }, [displayBars, tf]);

  useEffect(() => { updateMarkers(); }, [marks.trades, updateMarkers, aiVisible, aiOverlay, aiLayers]);

  // AI overlay price lines (levels, liquidity, entry / SL / TP1 / TP2 / TP3), filtered by the enabled layers
  useEffect(() => {
    const s = mainRef.current;
    if (!s || !aiVisible || !aiOverlay) return;
    const lines = addOverlayLines(s, aiOverlay, aiLayers, aiColors(colorsRef.current));
    // Skip cleanup if the chart was already removed (unmount) — touching a disposed chart throws.
    return () => { if (chartRef.current && mainRef.current === s) lines.forEach((l) => s.removePriceLine(l)); };
  }, [aiVisible, aiOverlay, aiLayers, chartReady, theme]);

  // Focused backtest trade: SL/TP/entry price lines + scroll to it
  useEffect(() => {
    const s = mainRef.current, chart = chartRef.current;
    if (!s || !chart || !marks.focus) return;
    const f = marks.focus;
    const c = colorsRef.current;
    const lines = [
      s.createPriceLine({ price: f.entryPrice, color: c.fg, lineStyle: LineStyle.Solid, lineWidth: 1, title: `#${f.id} entry` }),
      f.sl ? s.createPriceLine({ price: f.sl, color: c.down, lineStyle: LineStyle.Dashed, lineWidth: 1, title: 'SL' }) : null,
      f.tp ? s.createPriceLine({ price: f.tp, color: c.up, lineStyle: LineStyle.Dashed, lineWidth: 1, title: 'TP' }) : null,
      s.createPriceLine({ price: f.exitPrice, color: f.pnl >= 0 ? c.up : c.down, lineStyle: LineStyle.Dotted, lineWidth: 1, title: 'exit' }),
    ].filter(Boolean) as IPriceLine[];
    const bars = barsRef.current;
    const i = bars.findIndex((b) => b.time >= bucketStart(f.entryTime, tf));
    if (i >= 0) chart.timeScale().setVisibleLogicalRange({ from: i - 60, to: i + 60 });
    return () => { if (chartRef.current && mainRef.current === s) lines.forEach((l) => s.removePriceLine(l)); };
  }, [marks.focus, chartReady, tf, loading, theme]);

  // Alert lines on chart
  useEffect(() => {
    const s = mainRef.current;
    if (!s) return;
    alertLinesRef.current.forEach((l) => s.removePriceLine(l));
    alertLinesRef.current = alerts
      .filter((a) => a.kind === 'price' && a.active && a.price != null)
      .map((a) => s.createPriceLine({ price: a.price!, color: colorsRef.current.alert, lineStyle: LineStyle.LargeDashed, lineWidth: 1, title: `⏰ ${a.condition === 'above' ? '↑' : a.condition === 'below' ? '↓' : '↕'}` }));
  }, [alerts, chartReady]);

  // ---------- data loading + live updates ----------
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setEmpty(false);
    // Replay survives a timeframe change: continue at the same moment on the new candles.
    const resumeAt = replayRef.current.mode === 'on' ? replayEndRef.current : null;
    setReplay((r) => ({ ...r, mode: resumeAt != null ? 'on' : r.mode === 'pick' ? 'pick' : 'off', playing: false }));
    barsRef.current = [];
    if (!source || !feed.hasCandles) {
      // No source, or a quote-only source: show an explicit state instead of simulated candles.
      setLoading(false);
      if (!source) setError('No market data source connected.');
      mainRef.current?.setData([]);
      return;
    }
    feed.load(cfg.tf, 1500).then((bars) => {
      if (cancelled) return;
      barsRef.current = bars;
      setEmpty(bars.length === 0);
      if (resumeAt != null) {
        const resumed = resumeCursor(bars, resumeAt, tfRef.current.seconds);
        const next = resumed != null ? { ...replayRef.current, mode: 'on' as const, cursor: resumed, playing: false } : { ...replayRef.current, mode: 'off' as const, playing: false };
        replayRef.current = next; // displayBars() reads the ref: never flash future candles
        replayEnterRef.current = resumed != null;
        setReplay(next);
      }
      applyMain();
      showLatest(true);
      if (replayRef.current.mode === 'on') {
        const c = replayRef.current.cursor;
        const ts = chartRef.current?.timeScale();
        const r = ts ? followRange(ts.getVisibleLogicalRange(), c, true) : null;
        if (r && ts) ts.setVisibleLogicalRange(r);
        replayEnterRef.current = false;
        replayEndRef.current = bars[c] ? bars[c].time + tfRef.current.seconds : replayEndRef.current;
      }
      setLoading(false);
      runIndicators();
      bump((x) => x + 1);
    }).catch((e) => { if (!cancelled) { setLoading(false); setError(String(e.message ?? e)); } });

    const unsub = feed.subscribe(cfg.tf, (bar) => {
      if (cancelled || !barsRef.current.length) return;
      const arr = barsRef.current;
      const lastTime = arr[arr.length - 1].time;
      if (bar.time < lastTime) {
        // A just-closed candle re-sent by the feed: ignore if unchanged, otherwise redraw everything
        // (lightweight-charts can only update() the latest bar).
        const old = arr.find((b) => b.time === bar.time);
        if (old && old.open === bar.open && old.high === bar.high && old.low === bar.low && old.close === bar.close && old.volume === bar.volume) return;
        upsertBar(arr, bar);
        if (replayRef.current.mode !== 'on') { applyMain(); scheduleIndicators(800); }
        return;
      }
      upsertBar(arr, bar);
      if (replayRef.current.mode === 'on') return;
      const s = mainRef.current;
      if (s) {
        const src = isHA ? heikinAshi(barsRef.current.slice(-2)).slice(-1)[0] : bar;
        if (cfg.chartType === 'line' || cfg.chartType === 'area') s.update({ time: t(src.time), value: src.close });
        else s.update({ time: t(src.time), open: src.open, high: src.high, low: src.low, close: src.close });
        updateExtras(bar);
      }
      scheduleIndicators(800);
      bump((x) => x + 1);
    });

    const onRange = (range: { from: number; to: number } | null) => {
      if (!range || range.from > 40 || loadingOlder.current || replayRef.current.mode !== 'off' || !barsRef.current.length) return;
      loadingOlder.current = true;
      const before = barsRef.current.length;
      feed.loadOlder(cfg.tf).then((merged) => {
        if (cancelled || !merged) return;
        const added = merged.length - before;
        barsRef.current = merged;
        const ts = chartRef.current?.timeScale();
        const vr = ts?.getVisibleLogicalRange();
        applyMain();
        if (vr && ts) ts.setVisibleLogicalRange({ from: vr.from + added, to: vr.to + added });
        runIndicators();
      }).catch(() => {}).finally(() => { loadingOlder.current = false; });
    };
    chartRef.current?.timeScale().subscribeVisibleLogicalRangeChange(onRange as any);
    return () => {
      cancelled = true;
      unsub();
      chartRef.current?.timeScale().unsubscribeVisibleLogicalRangeChange(onRange as any);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.tf, generation, source, retry]);

  useEffect(() => { applyMain(); runIndicators(); }, [isHA]); // eslint-disable-line react-hooks/exhaustive-deps

  /** First load: fit short histories entirely; long ones show the latest ~160 candles (older history lazy-loads on scroll). */
  function showLatest(fit: boolean) {
    const ts = chartRef.current?.timeScale();
    if (!ts) return;
    const n = barsRef.current.length;
    if (fit && n > 0 && n <= 200) ts.fitContent();
    else ts.setVisibleLogicalRange({ from: Math.max(0, n - 160), to: n + 6 });
  }

  // Ask line: only when the provider genuinely supplies bid/ask (spot feeds don't — then no line at all).
  useEffect(() => {
    const s = mainRef.current;
    if (!s) return;
    const drop = () => { if (askLineRef.current && chartRef.current && mainRef.current === s) s.removePriceLine(askLineRef.current); askLineRef.current = null; };
    const sync = (ask: number | undefined) => {
      if (ask == null || !Number.isFinite(ask) || replayRef.current.mode === 'on') { drop(); return; }
      if (!askLineRef.current) askLineRef.current = s.createPriceLine({ price: ask, color: colorsRef.current.info, lineStyle: LineStyle.Dotted, lineWidth: 1, title: 'Ask', axisLabelVisible: true });
      else askLineRef.current.applyOptions({ price: ask });
    };
    sync(useFeed.getState().tick?.ask);
    const unsub = useFeed.subscribe((st) => sync(st.tick?.ask));
    return () => { unsub(); drop(); };
  }, [chartReady]);

  // ---------- replay ----------
  useEffect(() => {
    const was = prevReplayMode.current;
    prevReplayMode.current = replay.mode;
    if (replay.mode === 'pick' || (replay.mode === 'off' && was !== 'on')) return; // nothing on screen changes
    applyMain();
    runIndicators();
    if (replay.mode === 'off') { replayEndRef.current = null; if (barsRef.current.length) showLatest(false); return; }
    const b = barsRef.current[replay.cursor];
    if (b) replayEndRef.current = b.time + tfRef.current.seconds;
    const ts = chartRef.current?.timeScale();
    const next = ts ? followRange(ts.getVisibleLogicalRange(), replay.cursor, replayEnterRef.current) : null;
    replayEnterRef.current = false;
    if (next && ts) ts.setVisibleLogicalRange(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replay.mode, replay.cursor]);

  /** Start replay at a bar index (that candle is the last one on screen). */
  const startReplayAt = useCallback((index: number) => {
    const n = barsRef.current.length;
    if (!n) return;
    replayEnterRef.current = true;
    setReplay((r) => ({ ...r, mode: 'on', cursor: clampCursor(index, n), playing: false }));
  }, []);

  /** Pick mode: a tap / click (not a drag) on the chart chooses the start candle by its time. */
  const onPickUp = (e: React.PointerEvent) => {
    const down = pickDown.current;
    pickDown.current = null;
    if (replayRef.current.mode !== 'pick' || !down || down.id !== e.pointerId) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) return; // that was a pan
    if ((e.target as HTMLElement).closest('button')) return; // banner buttons
    const el = containerRef.current, chart = chartRef.current;
    if (!el || !chart) return;
    const box = el.getBoundingClientRect();
    const x = e.clientX - box.left;
    if (x < 0 || x > box.width - chart.priceScale('right').width() || e.clientY < box.top || e.clientY > box.bottom) return;
    const ts = chart.timeScale();
    const time = ts.coordinateToTime(x) as number | null;
    const bars = barsRef.current;
    let i = time != null ? barIndexAtTime(bars, time) : -1;
    if (i < 0) { const l = ts.coordinateToLogical(x); i = l == null ? bars.length - 1 : Math.round(l as number); }
    startReplayAt(i);
  };

  // Keyboard (desktop): Space play/pause, arrow keys one candle, Esc exit.
  useEffect(() => {
    if (replay.mode !== 'on' || !active) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(el.tagName))) return;
      const n = barsRef.current.length;
      if (e.key === ' ') { e.preventDefault(); setReplay((r) => ({ ...r, playing: !r.playing })); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); setReplay((r) => ({ ...r, playing: false, cursor: clampCursor(r.cursor + 1, n) })); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); setReplay((r) => ({ ...r, playing: false, cursor: clampCursor(r.cursor - 1, n) })); }
      else if (e.key === 'Escape') setReplay((r) => ({ ...r, mode: 'off', playing: false }));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [replay.mode, active]);

  useEffect(() => {
    if (!replay.playing || replay.mode !== 'on') return;
    const id = window.setInterval(() => {
      setReplay((r) => (r.cursor >= barsRef.current.length - 1 ? { ...r, playing: false } : { ...r, cursor: r.cursor + 1 }));
    }, 1000 / replay.speed);
    return () => clearInterval(id);
  }, [replay.playing, replay.speed, replay.mode]);

  // ---------- pane API (screenshot, replay) ----------
  useEffect(() => {
    registerApi?.({
      screenshot: async () => {
        const chart = chartRef.current;
        if (!chart) return null;
        const canvas = chart.takeScreenshot();
        const svg = containerRef.current?.parentElement?.querySelector('svg.absolute') as SVGSVGElement | null;
        if (svg) {
          const xml = new XMLSerializer().serializeToString(svg);
          const img = new Image();
          img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
          await new Promise((r) => { img.onload = r; img.onerror = r; });
          canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
        }
        return new Promise((r) => canvas.toBlob(r, 'image/png'));
      },
      startReplay: () => setReplay((r) => ({ ...r, mode: 'pick', playing: false })),
    });
    return () => registerApi?.(null);
  }, [registerApi]);

  // ---------- render ----------
  const bars = displayBars();
  const toggleInd = (inst: IndicatorInstance) => updateChart(index, { indicators: cfg.indicators.map((i) => (i.uid === inst.uid ? { ...i, visible: !i.visible } : i)) });
  const removeInd = (inst: IndicatorInstance) => updateChart(index, { indicators: cfg.indicators.filter((i) => i.uid !== inst.uid) });
  const quoteOnly = !!source && !feed.hasCandles;
  // Read in render (CSS variables are already switched when the theme store updates) so overlays recolour at once.
  const colors = useMemo(() => chartColors(), [theme]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`relative h-full w-full overflow-hidden bg-ink-950 ${active && highlight ? 'ring-1 ring-inset ring-gold-500/40' : ''}`} onPointerDownCapture={(e) => { onActivate(); if (replayRef.current.mode === 'pick') pickDown.current = { x: e.clientX, y: e.clientY, id: e.pointerId }; }}
      onPointerUpCapture={onPickUp}>
      {/* In replay the chart ends above the control bar so the newest candles are never hidden behind it. */}
      <div ref={containerRef} className="absolute inset-x-0 top-0" style={{ bottom: replay.mode === 'on' ? replayBarH : 0 }} />
      {chartReady && (
        <DrawingLayer
          chart={chartReady.chart}
          series={chartReady.series}
          getBars={displayBars}
          tfSeconds={tf.seconds}
          digits={digits}
          contractSize={contractSize}
          active={active}
          onAlert={(price) => createPriceAlert(price, barsRef.current[barsRef.current.length - 1]?.close)}
        />
      )}
      {chartReady && aiVisible && aiOverlay && (
        <AiZones chart={chartReady.chart} series={chartReady.series} getBars={displayBars} tfSeconds={tf.seconds} overlay={aiOverlay} layers={aiLayers} />
      )}
      {chartReady && !loading && bars.length > 0 && (
        <LastPriceTag
          chart={chartReady.chart}
          series={chartReady.series}
          getLastBar={lastBar}
          tf={tf}
          digits={digits}
          up={colors.up}
          down={colors.down}
          showCountdown={showCountdown}
          replay={replay.mode === 'on'}
        />
      )}

      <ChartLegend
        chart={chartReady?.chart ?? null}
        getBars={displayBars}
        cfg={cfg}
        tf={tf}
        digits={digits}
        tz={tz}
        up={colors.up}
        down={colors.down}
        outputs={outputsRef.current}
        indErrors={indErrors}
        replayOn={replay.mode === 'on'}
        onToggle={toggleInd}
        onEdit={(inst) => onEditIndicator(index, inst.uid)}
        onRemove={removeInd}
      />

      {loading && (
        <div className="absolute inset-0 z-[19] bg-ink-950" aria-busy="true" aria-label={`Loading ${tf.label} candles`}>
          {/* Placeholder skeleton (no data) while the real candles load */}
          <div className="absolute inset-x-3 bottom-10 top-16 flex items-end gap-[5px] overflow-hidden opacity-70 md:inset-x-5">
            {SKELETON_BARS.map((h, i) => <div key={i} className="skeleton min-w-0 flex-1 !rounded-[2px]" style={{ height: `${h}%` }} />)}
          </div>
          <div className="absolute right-0 top-14 bottom-10 w-[66px] space-y-6 px-2 pt-2">
            {[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="skeleton h-2.5" />)}
          </div>
          <div className="absolute inset-x-0 bottom-0 flex h-8 items-center justify-center">
            <div className="flex items-center gap-2 rounded-full border border-white/[0.08] bg-ink-850/90 px-3 py-1 text-[11px] text-ink-300 shadow-pop"><Loader2 size={13} className="animate-spin text-gold-400" /> Loading {tf.label} candles…</div>
          </div>
        </div>
      )}
      {!loading && (quoteOnly || error || empty) && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-ink-950/40 p-6 text-center backdrop-blur-[2px]">
          <div className="page-in w-full max-w-sm rounded-3xl border border-white/[0.08] bg-ink-850/95 p-6 text-sm leading-relaxed text-ink-200 shadow-pop">
            <span className={`mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl ${error ? 'bg-down/10 text-down' : 'bg-white/[0.05] text-ink-300'}`}><CloudOff size={22} /></span>
            {quoteOnly ? (
              <>
                <p className="mb-1 text-[15px] font-semibold text-ink-100">Quote only — no candles</p>
                <p className="text-ink-300">{providerLabel(source)} provides live quotes but no candle history. Configure Twelve Data or Pyth for charts.</p>
                <p className="mt-2 text-xs text-ink-400">The live price is still shown in the ticker · Settings → Market data.</p>
              </>
            ) : error ? (
              <>
                <p className="mb-1 text-[15px] font-semibold text-ink-100">Chart data unavailable</p>
                <p className="break-words text-ink-300">{error}</p>
                <p className="mt-2 text-xs text-ink-400">No candles are shown rather than simulated ones.</p>
                {source && <Button className="mt-4 h-11 w-full rounded-2xl" loading={loading} onClick={() => setRetry((x) => x + 1)}>{!loading && <RefreshCw size={15} />} Retry</Button>}
              </>
            ) : (
              <>
                <p className="mb-1 text-[15px] font-semibold text-ink-100">No candles for {tf.label}</p>
                <p className="text-ink-300">{providerLabel(source)} returned no history for this timeframe.</p>
                <Button className="mt-4 h-11 w-full rounded-2xl" loading={loading} onClick={() => setRetry((x) => x + 1)}>{!loading && <RefreshCw size={15} />} Retry</Button>
              </>
            )}
          </div>
        </div>
      )}

      {replay.mode === 'pick' && (
        <div className="animate-in absolute inset-x-3 top-12 z-30 mx-auto flex max-w-sm items-center gap-3 rounded-2xl bg-gold-500 px-4 py-3 text-sm font-medium text-obsidian shadow-2xl">
          <span className="min-w-0 flex-1 leading-snug">Tap the candle where replay should start<span className="block text-[11px] font-normal opacity-75">Drag the chart to go further back</span></span>
          <button className="h-10 shrink-0 rounded-xl bg-ink-950/15 px-3 text-xs font-semibold transition-transform active:scale-95 md:h-8" onClick={() => startReplayAt(barsRef.current.length - 101)}>100 back</button>
          <button className="h-10 shrink-0 rounded-xl bg-ink-950/15 px-3 text-xs font-semibold transition-transform active:scale-95 md:h-8" onClick={() => setReplay((r) => ({ ...r, mode: 'off' }))}>Cancel</button>
        </div>
      )}
      {replay.mode === 'on' && (
        <ReplayBar
          playing={replay.playing}
          speed={replay.speed}
          label={bars[bars.length - 1] ? fmtDate(bars[bars.length - 1].time, tz) + ' ' + fmtTime(bars[bars.length - 1].time, tz) : ''}
          onHeight={setReplayBarH}
          canBack={replay.cursor > 10}
          canForward={replay.cursor < barsRef.current.length - 1}
          onTogglePlay={() => setReplay((r) => ({ ...r, playing: !r.playing }))}
          onStep={(n) => setReplay((r) => ({ ...r, playing: false, cursor: clampCursor(r.cursor + n, barsRef.current.length) }))}
          onSpeed={(speed) => setReplay((r) => ({ ...r, speed }))}
          onExit={() => setReplay((r) => ({ ...r, mode: 'off', playing: false }))}
        />
      )}
    </div>
  );
}

const STEP_PRESETS = [1, 5, 10, 20, 50];
/** Static placeholder heights for the loading skeleton (decorative only, not data). */
const SKELETON_BARS = [38, 52, 44, 61, 48, 57, 70, 63, 55, 66, 74, 60, 68, 79, 72, 64, 58, 69, 77, 83, 71, 66, 75, 62];

/** Replay controls: jump back / forward by a chosen number of candles, play, speed, exit. */
function ReplayBar(p: { onHeight: (h: number) => void; playing: boolean; speed: number; label: string; canBack: boolean; canForward: boolean; onTogglePlay: () => void; onStep: (n: number) => void; onSpeed: (s: number) => void; onExit: () => void }) {
  const [step, setStep] = useState<number>(() => { try { return Number(localStorage.getItem('xau-replay-step')) || 5; } catch { return 5; } });
  const [custom, setCustom] = useState(false);
  const choose = (n: number) => { const v = Math.max(1, Math.min(1000, Math.round(n) || 1)); setStep(v); try { localStorage.setItem('xau-replay-step', String(v)); } catch { /* private mode */ } };
  const boxRef = useRef<HTMLDivElement>(null);
  const { onHeight } = p;
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => onHeight(Math.ceil(el.offsetHeight) + 18));
    ro.observe(el);
    return () => { ro.disconnect(); onHeight(0); };
  }, [onHeight]);
  const btn = 'flex h-10 min-w-[64px] items-center justify-center gap-1 rounded-xl bg-white/[0.06] px-3 text-sm font-semibold text-ink-100 transition-all active:scale-95 disabled:opacity-30';
  return (
    <div ref={boxRef} className="animate-in absolute inset-x-2 bottom-3 z-30 mx-auto max-w-md rounded-2xl border border-white/10 bg-ink-850/95 p-2.5 shadow-2xl backdrop-blur-xl">
      <div className="flex items-center gap-2">
        <button className={btn} disabled={!p.canBack} onClick={() => p.onStep(-step)} title={`Back ${step} candles`}><ChevronsLeft size={18} />{step}</button>
        <button className="flex h-10 w-12 shrink-0 items-center justify-center rounded-xl bg-gold-500 text-obsidian transition-all active:scale-95" onClick={p.onTogglePlay} title={p.playing ? 'Pause' : 'Play'}>{p.playing ? <Pause size={18} /> : <Play size={18} />}</button>
        <button className={btn} disabled={!p.canForward} onClick={() => p.onStep(step)} title={`Forward ${step} candles`}>{step}<ChevronsRight size={18} /></button>
        <div className="ml-auto flex items-center gap-1">
          <div className="w-[74px]">
            <Select<number> size="sm" value={p.speed} onChange={p.onSpeed} label="Play speed" title="Play speed" options={[0.5, 1, 2, 4, 10].map((s) => ({ value: s, label: `${s}x` }))} />
          </div>
          <button className="flex h-10 w-10 items-center justify-center rounded-xl text-down transition-all hover:bg-down/10 active:scale-95" title="Exit replay" onClick={p.onExit}><X size={18} /></button>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="shrink-0 text-[11px] text-ink-400">Step</span>
        {STEP_PRESETS.map((n) => (
          <button key={n} onClick={() => { setCustom(false); choose(n); }} className={`h-7 min-w-[34px] rounded-lg px-2 text-xs font-medium transition-colors ${step === n && !custom ? 'bg-gold-500/20 text-gold-300' : 'bg-white/[0.04] text-ink-300'}`}>{n}</button>
        ))}
        {custom || !STEP_PRESETS.includes(step)
          ? <input autoFocus={custom} type="number" inputMode="numeric" min={1} max={1000} className="h-7 w-16 rounded-lg bg-white/[0.06] px-2 text-center text-xs text-gold-300 outline-none ring-1 ring-gold-500/40" value={step} onChange={(e) => choose(Number(e.target.value))} />
          : <button onClick={() => setCustom(true)} className="h-7 rounded-lg bg-white/[0.04] px-2 text-xs text-ink-300">Custom</button>}
        <span className="ml-auto min-w-0 truncate font-mono text-[11px] text-ink-400" title={p.label}>{p.label}</span>
      </div>
    </div>
  );
}

function dedupe(data: { time: number }[]) {
  const out: any[] = [];
  for (const d of data) {
    if (out.length && out[out.length - 1].time === d.time) out[out.length - 1] = d;
    else out.push(d);
  }
  return out;
}
