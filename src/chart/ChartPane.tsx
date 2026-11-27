import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AreaSeries, BarSeries, CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineSeries, LineStyle, LineType,
  createChart, createSeriesMarkers,
  type IChartApi, type IPriceLine, type ISeriesApi, type ISeriesMarkersPluginApi, type LineWidth, type SeriesMarker, type SeriesType, type Time, type UTCTimestamp,
  type DeepPartial, type ChartOptions,
} from 'lightweight-charts';
import { ChevronsLeft, ChevronsRight, CloudOff, Eye, EyeOff, Info, Loader2, Pause, Play, RefreshCw, Settings2, X } from 'lucide-react';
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
import { token, useResolvedTheme } from '../store/theme';
import { providerLabel } from '../market/providers/labels';

interface Props {
  index: number;
  active: boolean;
  onActivate: () => void;
  onEditIndicator: (chartIndex: number, uid: string) => void;
  registerApi?: (api: PaneApi | null) => void;
}

export interface PaneApi {
  screenshot: () => Promise<Blob | null>;
  startReplay: () => void;
}

/**
 * Theme token as a comma-separated rgba() string. lightweight-charts' colour parser expects the classic syntax,
 * so the space-separated `rgb(r g b / a)` returned by token() is converted.
 */
function tok(name: string, alpha = 1): string {
  const m = /rgb\((\d+)\s+(\d+)\s+(\d+)/.exec(token(name));
  return m ? `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${alpha})` : alpha === 1 ? '#888888' : `rgba(136, 136, 136, ${alpha})`;
}

/** Chart colours resolved from the theme's CSS variables (re-read whenever the theme changes). */
function chartColors() {
  return {
    bg: tok('ink-950'), text: tok('ink-300'), grid: tok('contrast', 0.045), border: tok('contrast', 0.08),
    cross: tok('ink-400'), crossLabel: tok('ink-700'), up: tok('up'), down: tok('down'),
    gold: tok('gold-400'), goldTop: tok('gold-400', 0.28), goldBottom: tok('gold-400', 0), info: tok('info'),
    alert: '#E59A4F', fg: tok('ink-100'), sep: tok('contrast', 0.06), sepHover: tok('contrast', 0.12),
  };
}
type ChartColors = ReturnType<typeof chartColors>;

const aiColors = (c: ChartColors): AiColors => ({ up: c.up, down: c.down, gold: c.gold, info: c.info, liquidity: '#B58CE0', choch: '#B58CE0', sweep: '#E59A4F' });

function chartThemeOptions(c: ChartColors): DeepPartial<ChartOptions> {
  return {
    layout: { background: { type: ColorType.Solid, color: c.bg }, textColor: c.text, panes: { separatorColor: c.sep, separatorHoverColor: c.sepHover } },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    crosshair: { vertLine: { color: c.cross, labelBackgroundColor: c.crossLabel }, horzLine: { color: c.cross, labelBackgroundColor: c.crossLabel } },
    rightPriceScale: { borderColor: c.border },
    timeScale: { borderColor: c.border },
  };
}

/** Options applied to the main price series for the current theme + chart type (live price line in gold). */
function mainSeriesOptions(type: string, c: ChartColors) {
  const live = { priceLineVisible: true, priceLineColor: c.gold, priceLineStyle: LineStyle.Dashed, priceLineWidth: 1 as LineWidth, lastValueVisible: true };
  if (type === 'line') return { ...live, color: c.gold };
  if (type === 'area') return { ...live, lineColor: c.gold, topColor: c.goldTop, bottomColor: c.goldBottom };
  if (type === 'bars') return { ...live, upColor: c.up, downColor: c.down };
  return { ...live, upColor: c.up, downColor: c.down, wickUpColor: c.up, wickDownColor: c.down, borderVisible: false };
}

const withAlpha = (color: string, hexAlpha: string) => (/^#[0-9a-f]{6}$/i.test(color) ? color + hexAlpha : color);
const asWidth = (w: number | undefined): LineWidth => Math.max(1, Math.min(4, Math.round(w ?? 2))) as LineWidth;

interface IndRender {
  key: string;
  series: ISeriesApi<SeriesType>[];
  lines: IPriceLine[];
}

const t = (x: number) => x as UTCTimestamp;

export function ChartPane({ index, active, onActivate, onEditIndicator, registerApi }: Props) {
  const cfg = useSettings((s) => s.charts[index]);
  const tz = useSettings((s) => s.timezone);
  const contractSize = useSettings((s) => s.contractSize);
  const updateChart = useSettings((s) => s.updateChart);
  const { generation, source } = useFeed((s) => ({ generation: s.generation, source: s.source }));
  const digits = useFeed((s) => s.symbol.digits);
  const scripts = useScripts((s) => s.scripts);
  const alerts = useAlerts((s) => s.alerts);
  const marks = useChartMarks();
  const aiVisible = useAiOverlay((s) => s.visible);
  const aiOverlay = useAiOverlay((s) => s.overlay);
  const aiReport = useAiOverlay((s) => s.report);
  const aiLayers = useAiOverlay((s) => s.layers);
  const theme = useResolvedTheme((s) => s.theme);
  const [initialColors] = useState(chartColors);
  const colorsRef = useRef<ChartColors>(initialColors);

  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const mainRef = useRef<ISeriesApi<SeriesType> | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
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
  const [legendIdx, setLegendIdx] = useState<number | null>(null);
  const [indErrors, setIndErrors] = useState<Record<string, string>>({});
  const [, bump] = useState(0);

  // Replay state
  const [replay, setReplay] = useState<{ mode: 'off' | 'pick' | 'on'; cursor: number; playing: boolean; speed: number }>({ mode: 'off', cursor: 0, playing: false, speed: 1 });
  const replayRef = useRef(replay);
  replayRef.current = replay;

  const tf = useMemo(() => getTimeframe(cfg.tf), [cfg.tf]);
  const isHA = cfg.chartType === 'heikin' || cfg.indicators.some((i) => i.type === 'heikin' && i.visible);

  const displayBars = useCallback((): Bar[] => {
    const r = replayRef.current;
    const b = barsRef.current;
    return r.mode === 'on' ? b.slice(0, r.cursor + 1) : b;
  }, []);

  // ---------- chart lifecycle ----------
  useEffect(() => {
    const el = containerRef.current!;
    const c = chartColors();
    colorsRef.current = c;
    const themed = chartThemeOptions(c);
    const chart = createChart(el, {
      ...themed,
      autoSize: true,
      layout: { ...themed.layout, fontSize: 11, fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace", attributionLogo: false },
      crosshair: { ...themed.crosshair, mode: CrosshairMode.Normal },
      rightPriceScale: { ...themed.rightPriceScale, scaleMargins: { top: 0.08, bottom: 0.08 } },
      timeScale: { ...themed.timeScale, timeVisible: true, secondsVisible: false, rightOffset: 8, barSpacing: 7, minBarSpacing: 0.5 },
      kineticScroll: { touch: true, mouse: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    });
    chartRef.current = chart;
    chart.subscribeCrosshairMove((p) => {
      if (p.logical == null || p.time == null) { setLegendIdx(null); return; }
      setLegendIdx(Math.round(p.logical as number));
    });
    chart.subscribeClick((p) => {
      const r = replayRef.current;
      if (r.mode === 'pick' && p.logical != null) {
        const cursor = Math.max(10, Math.min(barsRef.current.length - 1, Math.round(p.logical as number)));
        setReplay({ mode: 'on', cursor, playing: false, speed: r.speed });
        return;
      }
      if (useDrawings.getState().tool === 'cursor') useDrawings.getState().select(null);
    });
    return () => {
      chartRef.current = null;
      chart.remove();
      mainRef.current = null;
      markersRef.current = null;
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
          if (type === 2) return new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: '2-digit', month: 'short' }).format(s * 1000);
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
    chart.applyOptions(chartThemeOptions(c));
    mainRef.current?.applyOptions(mainSeriesOptions(cfg.chartType, c));
    askLineRef.current?.applyOptions({ color: c.info });
    updateMarkers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme]);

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

  const applyMain = useCallback(() => {
    const s = mainRef.current;
    if (!s) return;
    s.setData(toSeriesData(displayBars()) as any);
  }, [toSeriesData, displayBars]);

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
    setReplay((r) => ({ ...r, mode: 'off', playing: false }));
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
      applyMain();
      const n = bars.length;
      chartRef.current?.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 160), to: n + 6 });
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
    applyMain();
    runIndicators();
    if (replay.mode === 'off') {
      const n = barsRef.current.length;
      chartRef.current?.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 160), to: n + 6 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replay.mode, replay.cursor]);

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

  // ---------- legend ----------
  const bars = displayBars();
  const li = legendIdx != null && legendIdx >= 0 && legendIdx < bars.length ? legendIdx : bars.length - 1;
  const lb = bars[li];
  const prev = bars[li - 1];
  const chg = lb && prev ? lb.close - prev.close : 0;

  const toggleInd = (inst: IndicatorInstance) => updateChart(index, { indicators: cfg.indicators.map((i) => (i.uid === inst.uid ? { ...i, visible: !i.visible } : i)) });
  const removeInd = (inst: IndicatorInstance) => updateChart(index, { indicators: cfg.indicators.filter((i) => i.uid !== inst.uid) });

  const quoteOnly = !!source && !feed.hasCandles;
  const up = chg >= 0;
  const tone = up ? 'text-up' : 'text-down';

  return (
    <div className={`relative h-full w-full overflow-hidden bg-ink-950 ${active ? 'ring-1 ring-inset ring-gold-500/40' : ''}`} onPointerDownCapture={onActivate}>
      <div ref={containerRef} className="absolute inset-0" />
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

      {/* Legend: symbol, OHLC of the hovered (or last) candle, indicator values */}
      <div className="pointer-events-none absolute left-2 top-1.5 z-20 max-w-[calc(100%-72px)] select-none text-[11px] leading-5">
        <div className="flex flex-wrap items-center gap-x-2 font-mono tabular-nums">
          <span className="flex items-center gap-1.5 font-sans">
            <span className="font-semibold tracking-wide text-ink-100">XAU/USD</span>
            <span className="rounded bg-white/[0.06] px-1 text-[10px] font-semibold text-gold-300">{cfg.tf.startsWith('C') ? tf.label : cfg.tf}</span>
            {source && <span className="hidden text-[10px] text-ink-400 sm:inline">{providerLabel(source)}</span>}
          </span>
          {replay.mode === 'on' && <span className="rounded bg-gold-500/20 px-1 font-sans text-[10px] font-semibold text-gold-300">REPLAY</span>}
          {lb && (
            <>
              <span className="hidden text-ink-400 sm:inline">{fmtDateTime(lb.time, tz)}</span>
              <span className="text-ink-400">O<b className={`ml-0.5 font-medium ${tone}`}>{num(lb.open, digits)}</b></span>
              <span className="text-ink-400">H<b className={`ml-0.5 font-medium ${tone}`}>{num(lb.high, digits)}</b></span>
              <span className="text-ink-400">L<b className={`ml-0.5 font-medium ${tone}`}>{num(lb.low, digits)}</b></span>
              <span className="text-ink-400">C<b className={`ml-0.5 font-medium ${tone}`}>{num(lb.close, digits)}</b></span>
              <span className={tone}>{up ? '+' : ''}{num(chg, digits)} ({prev ? ((chg / prev.close) * 100).toFixed(2) : '0.00'}%)</span>
              {lb.volume != null && <span className="text-ink-400">Vol <b className="font-medium text-ink-200">{lb.volume}</b></span>}
            </>
          )}
        </div>
        {cfg.indicators.map((inst) => {
          const meta = indicatorMeta(inst.type);
          const o = outputsRef.current.get(inst.uid);
          const note = inst.visible ? o?.notes?.[0] : undefined;
          return (
            <div key={inst.uid} className="pointer-events-auto group flex flex-wrap items-center gap-x-1.5 text-ink-300">
              <span className={inst.visible ? '' : 'opacity-40'}>{meta.shortName} <span className="text-ink-400">{meta.inputs.filter((i) => i.type === 'int' || i.type === 'float').map((i) => inst.params[i.id]).join(' ')}</span></span>
              {inst.visible && !note && o?.plots.slice(0, 4).map((p) => {
                const v = p.values[li - (p.offset ?? 0)];
                return <span key={p.id} className="font-mono tabular-nums" style={{ color: inst.colors[p.id] ?? p.color }}>{Number.isFinite(v) ? num(v, p.pane === 'overlay' ? digits : 2) : '—'}</span>;
              })}
              {note && <span className="flex items-center gap-1 text-ink-400" title={note}><Info size={11} />{note}</span>}
              {indErrors[inst.uid] && <span className="text-down" title={indErrors[inst.uid]}>error: {indErrors[inst.uid].slice(0, 60)}</span>}
              <span className="flex gap-1 opacity-70 group-hover:opacity-100 md:opacity-0">
                <button className="flex h-6 w-6 items-center justify-center rounded hover:bg-white/[0.06] hover:text-gold-300" title={inst.visible ? 'Hide' : 'Show'} aria-label={inst.visible ? 'Hide indicator' : 'Show indicator'} onClick={() => toggleInd(inst)}>{inst.visible ? <Eye size={12} /> : <EyeOff size={12} />}</button>
                <button className="flex h-6 w-6 items-center justify-center rounded hover:bg-white/[0.06] hover:text-gold-300" title="Settings" aria-label="Indicator settings" onClick={() => onEditIndicator(index, inst.uid)}><Settings2 size={12} /></button>
                <button className="flex h-6 w-6 items-center justify-center rounded hover:bg-white/[0.06] hover:text-down" title="Remove" aria-label="Remove indicator" onClick={() => removeInd(inst)}><X size={12} /></button>
              </span>
            </div>
          );
        })}
        {aiVisible && aiReport && (
          <div className="pointer-events-auto flex items-center gap-1.5 text-ink-300">
            <span className={`rounded px-1 text-[10px] font-semibold ${aiReport.decision === 'BUY' ? 'bg-up/15 text-up' : aiReport.decision === 'SELL' ? 'bg-down/15 text-down' : 'bg-white/[0.06] text-ink-200'}`}>AI {aiReport.decision}</span>
            <span className="min-w-0 truncate text-ink-300" title={`${aiReport.strategyName ? `${aiReport.strategyName} · ` : ''}score ${aiReport.score.total}`}>{aiReport.strategyName ? `${aiReport.strategyName} · ` : ''}score {aiReport.score.total}</span>
            <button className="shrink-0 hover:text-down" title="Hide AI overlay" aria-label="Hide AI overlay" onClick={() => useAiOverlay.getState().setVisible(false)}><X size={12} /></button>
          </div>
        )}
        {marks.trades.length > 0 && (
          <div className="pointer-events-auto flex items-center gap-1.5 text-ink-300">
            <span className="min-w-0 break-words text-gold-300">Backtest: {marks.label} ({marks.trades.length} trades)</span>
            <button className="shrink-0 hover:text-down" aria-label="Clear backtest marks" onClick={() => useChartMarks.getState().clear()}><X size={12} /></button>
          </div>
        )}
      </div>

      {loading && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-ink-950/50 backdrop-blur-[1px]">
          <div className="flex items-center gap-2 rounded-full border border-white/[0.08] bg-ink-850/90 px-3 py-1.5 text-xs text-ink-300 shadow-pop"><Loader2 size={14} className="animate-spin text-gold-400" /> Loading {tf.label} candles…</div>
        </div>
      )}
      {!loading && (quoteOnly || error || empty) && (
        <div className="absolute inset-0 z-20 flex items-center justify-center p-6 text-center">
          <div className="page-in max-w-sm rounded-2xl border border-white/[0.08] bg-ink-850/95 p-5 text-sm leading-relaxed text-ink-200 shadow-pop">
            <CloudOff size={22} className="mx-auto mb-2 text-ink-400" />
            {quoteOnly ? (
              <>
                <p className="mb-1 font-semibold text-ink-100">No candles from this source</p>
                <p className="text-ink-300">{providerLabel(source)} provides quotes only — configure Twelve Data or Pyth for candles.</p>
                <p className="mt-2 text-xs text-ink-400">The live quote is still shown in the price ticker. Settings → Market data.</p>
              </>
            ) : error ? (
              <>
                <p className="mb-1 font-semibold text-down">Chart data unavailable</p>
                <p className="text-ink-300">{error}</p>
                <p className="mt-2 text-xs text-ink-400">No candles are shown rather than simulated ones.</p>
                {source && <Button className="mt-3" loading={loading} onClick={() => setRetry((x) => x + 1)}>{!loading && <RefreshCw size={14} />} Retry</Button>}
              </>
            ) : (
              <>
                <p className="mb-1 font-semibold text-ink-100">No candles for {tf.label}</p>
                <p className="text-ink-300">{providerLabel(source)} returned no history for this timeframe.</p>
                <Button className="mt-3" loading={loading} onClick={() => setRetry((x) => x + 1)}>{!loading && <RefreshCw size={14} />} Retry</Button>
              </>
            )}
          </div>
        </div>
      )}

      {replay.mode === 'pick' && (
        <div className="animate-in absolute inset-x-3 top-12 z-30 mx-auto flex max-w-sm items-center gap-3 rounded-2xl bg-gold-500 px-4 py-3 text-sm font-medium text-obsidian shadow-2xl">
          <span className="min-w-0 flex-1 leading-snug">Tap the candle where replay should start</span>
          <button className="h-10 shrink-0 rounded-xl bg-ink-950/15 px-3 text-xs font-semibold transition-transform active:scale-95 md:h-8" onClick={() => setReplay((r) => ({ ...r, mode: 'off' }))}>Cancel</button>
        </div>
      )}
      {replay.mode === 'on' && (
        <ReplayBar
          playing={replay.playing}
          speed={replay.speed}
          label={bars[bars.length - 1] ? fmtDate(bars[bars.length - 1].time, tz) + ' ' + fmtTime(bars[bars.length - 1].time, tz) : ''}
          canBack={replay.cursor > 10}
          canForward={replay.cursor < barsRef.current.length - 1}
          onTogglePlay={() => setReplay((r) => ({ ...r, playing: !r.playing }))}
          onStep={(n) => setReplay((r) => ({ ...r, playing: false, cursor: Math.max(10, Math.min(barsRef.current.length - 1, r.cursor + n)) }))}
          onSpeed={(speed) => setReplay((r) => ({ ...r, speed }))}
          onExit={() => setReplay((r) => ({ ...r, mode: 'off', playing: false }))}
        />
      )}
    </div>
  );
}

const STEP_PRESETS = [1, 5, 10, 20, 50];

/** Replay controls: jump back / forward by a chosen number of candles, play, speed, exit. */
function ReplayBar(p: { playing: boolean; speed: number; label: string; canBack: boolean; canForward: boolean; onTogglePlay: () => void; onStep: (n: number) => void; onSpeed: (s: number) => void; onExit: () => void }) {
  const [step, setStep] = useState<number>(() => { try { return Number(localStorage.getItem('xau-replay-step')) || 5; } catch { return 5; } });
  const [custom, setCustom] = useState(false);
  const choose = (n: number) => { const v = Math.max(1, Math.min(1000, Math.round(n) || 1)); setStep(v); try { localStorage.setItem('xau-replay-step', String(v)); } catch { /* private mode */ } };
  const btn = 'flex h-10 min-w-[64px] items-center justify-center gap-1 rounded-xl bg-white/[0.06] px-3 text-sm font-semibold text-ink-100 transition-all active:scale-95 disabled:opacity-30';
  return (
    <div className="animate-in absolute inset-x-2 bottom-3 z-30 mx-auto max-w-md rounded-2xl border border-white/10 bg-ink-850/95 p-2.5 shadow-2xl backdrop-blur-xl">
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
