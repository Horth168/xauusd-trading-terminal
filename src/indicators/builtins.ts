import * as ta from './ta';
import type { Bar } from '../market/types';
import { emptyOutput, type IndicatorDef, type InputDef, type PlotOutput } from './types';
import { DEFAULT_CRT, autoRangeSec, crtScan, type CrtModel } from './crt';
import { AURUM_INDICATORS } from './aurumIndicators';

const int = (id: string, label: string, def: number, min = 1, max = 1000): InputDef => ({ id, label, type: 'int', default: def, min, max, step: 1 });
const float = (id: string, label: string, def: number, step = 0.1): InputDef => ({ id, label, type: 'float', default: def, step });
const bool = (id: string, label: string, def: boolean): InputDef => ({ id, label, type: 'bool', default: def });
const select = (id: string, label: string, def: string, options: string[]): InputDef => ({ id, label, type: 'select', default: def, options });
const source: InputDef = select('source', 'Source', 'close', ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4']);
const anchor: InputDef = select('anchor', 'Session anchor', 'UTC', ['UTC', 'Chart timezone']);

/** AUREX palette (hex so users can edit them with a colour input). */
const GOLD = '#D6B66D', GOLD_LIGHT = '#F0DDAA', UP = '#24B68A', DOWN = '#E45D68', INFO = '#6E96DC', VIOLET = '#B58CE0', ORANGE = '#E59A4F', MUTED = '#6E7584';

/** Params arrive from persisted settings, so coerce defensively. */
const n = (v: unknown, d: number) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? x : d; };
const len = (v: unknown, d: number) => Math.max(1, Math.round(n(v, d)));

function src(bars: Bar[], s: unknown): number[] {
  switch (s) {
    case 'open': return bars.map((b) => b.open);
    case 'high': return bars.map((b) => b.high);
    case 'low': return bars.map((b) => b.low);
    case 'hl2': return bars.map((b) => (b.high + b.low) / 2);
    case 'hlc3': return bars.map((b) => (b.high + b.low + b.close) / 3);
    case 'ohlc4': return bars.map((b) => (b.open + b.high + b.low + b.close) / 4);
    default: return bars.map((b) => b.close);
  }
}

const line = (id: string, title: string, values: number[], color: string, pane: PlotOutput['pane'], extra: Partial<PlotOutput> = {}): PlotOutput => ({ id, title, values, color, style: 'line', pane, ...extra });

/** Chart candle size in seconds: the most common gap between candles. */
function chartTfSeconds(bars: Bar[]): number {
  const count = new Map<number, number>();
  for (let i = Math.max(1, bars.length - 200); i < bars.length; i++) { const d = bars[i].time - bars[i - 1].time; if (d > 0) count.set(d, (count.get(d) ?? 0) + 1); }
  let best = 300, c = 0;
  for (const [d, k] of count) if (k > c) { best = d; c = k; }
  return best;
}

export const NO_VOLUME_NOTE = 'needs volume data — this XAU/USD spot feed provides none';

const fibKey = (r: number) => `f${String(r).replace('.', '')}`;

export const BUILTINS: IndicatorDef[] = [
  {
    id: 'ema', name: 'Exponential Moving Average', shortName: 'EMA', overlay: true,
    inputs: [int('length', 'Length', 21), source], colors: { ema: GOLD },
    compute: (bars, p) => { const o = emptyOutput(bars.length); const l = len(p.length, 21); o.plots.push(line('ema', `EMA ${l}`, ta.ema(src(bars, p.source), l), '', 'overlay')); return o; },
  },
  {
    id: 'sma', name: 'Simple Moving Average', shortName: 'SMA', overlay: true,
    inputs: [int('length', 'Length', 50), source], colors: { sma: INFO },
    compute: (bars, p) => { const o = emptyOutput(bars.length); const l = len(p.length, 50); o.plots.push(line('sma', `SMA ${l}`, ta.sma(src(bars, p.source), l), '', 'overlay')); return o; },
  },
  {
    id: 'vwap', name: 'VWAP (session, needs volume)', shortName: 'VWAP', overlay: true,
    inputs: [anchor], colors: { vwap: VIOLET },
    compute: (bars, p, ctx) => {
      const o = emptyOutput(bars.length);
      // Without real volume a VWAP would just be a typical-price average — show nothing instead of a fake line.
      if (!ta.hasVolume(bars)) { o.notes!.push(NO_VOLUME_NOTE); o.plots.push(line('vwap', 'VWAP', new Array<number>(bars.length).fill(NaN), '', 'overlay')); return o; }
      o.plots.push(line('vwap', 'VWAP', ta.vwap(bars, p.anchor === 'UTC' ? 0 : ctx.tzOffsetSec), '', 'overlay'));
      return o;
    },
  },
  {
    id: 'bb', name: 'Bollinger Bands', shortName: 'BB', overlay: true,
    inputs: [int('length', 'Length', 20), float('mult', 'StdDev', 2), source], colors: { basis: GOLD, upper: INFO, lower: INFO },
    compute: (bars, p) => {
      const o = emptyOutput(bars.length); const b = ta.bollinger(src(bars, p.source), len(p.length, 20), n(p.mult, 2));
      o.plots.push(line('basis', 'Basis', b.basis, '', 'overlay'), line('upper', 'Upper', b.upper, '', 'overlay'), line('lower', 'Lower', b.lower, '', 'overlay'));
      return o;
    },
  },
  {
    id: 'donchian', name: 'Donchian Channels', shortName: 'DC', overlay: true,
    inputs: [int('length', 'Length', 20)], colors: { upper: UP, basis: GOLD, lower: DOWN },
    compute: (bars, p) => {
      const o = emptyOutput(bars.length); const d = ta.donchian(bars, len(p.length, 20));
      o.plots.push(line('upper', 'Upper', d.upper, '', 'overlay'), line('basis', 'Basis', d.basis, '', 'overlay'), line('lower', 'Lower', d.lower, '', 'overlay'));
      return o;
    },
  },
  {
    id: 'pivots', name: 'Pivot Points (classic)', shortName: 'Pivots', overlay: true,
    inputs: [select('period', 'Period', 'Daily', ['Daily', 'Weekly']), anchor, bool('r3', 'Show R3 / S3', true)],
    colors: { p: GOLD, r1: DOWN, r2: DOWN, r3: DOWN, s1: UP, s2: UP, s3: UP },
    compute: (bars, p, ctx) => {
      const o = emptyOutput(bars.length);
      const pv = ta.pivots(bars, p.period === 'Weekly' ? 'W' : 'D', p.anchor === 'UTC' ? 0 : ctx.tzOffsetSec);
      const step = { style: 'step' as const };
      o.plots.push(line('p', 'P', pv.p, '', 'overlay', step), line('r1', 'R1', pv.r1, '', 'overlay', step), line('s1', 'S1', pv.s1, '', 'overlay', step), line('r2', 'R2', pv.r2, '', 'overlay', step), line('s2', 'S2', pv.s2, '', 'overlay', step));
      if (p.r3 !== false) o.plots.push(line('r3', 'R3', pv.r3, '', 'overlay', step), line('s3', 'S3', pv.s3, '', 'overlay', step));
      return o;
    },
  },
  {
    id: 'fib', name: 'Auto Fibonacci Retracement', shortName: 'Fib', overlay: true,
    inputs: [int('lookback', 'Lookback bars', 120, 5, 5000), select('mode', 'Mode', 'Latest swing', ['Latest swing', 'Rolling'])],
    colors: Object.fromEntries(ta.FIB_RATIOS.map((r) => [fibKey(r), r === 0 || r === 1 ? MUTED : r === 0.5 ? GOLD_LIGHT : r === 0.618 ? GOLD : INFO])),
    compute: (bars, p) => {
      const o = emptyOutput(bars.length);
      const lb = Math.min(len(p.lookback, 120), Math.max(1, bars.length));
      if (bars.length < 2) return o;
      let values: number[][];
      if (p.mode === 'Rolling') values = ta.fibRetracement(bars, lb).values;
      else {
        // Latest swing: levels of the most recent lookback window, drawn across that window only (like a drawing).
        const win = bars.slice(-lb);
        const f = ta.fibRetracement(win, win.length);
        values = f.values.map((v) => { const out = new Array<number>(bars.length).fill(NaN); const last = v[v.length - 1]; for (let i = bars.length - win.length; i < bars.length; i++) out[i] = last; return out; });
      }
      ta.FIB_RATIOS.forEach((r, k) => o.plots.push(line(fibKey(r), String(r), values[k], '', 'overlay', { lineWidth: 1 })));
      return o;
    },
  },
  {
    id: 'ichimoku', name: 'Ichimoku Cloud', shortName: 'Ichimoku', overlay: true,
    inputs: [int('conv', 'Conversion', 9), int('base', 'Base', 26), int('spanB', 'Span B', 52), int('disp', 'Displacement', 26)],
    colors: { tenkan: INFO, kijun: DOWN, spanA: UP, spanB: DOWN, chikou: MUTED },
    compute: (bars, p) => {
      const o = emptyOutput(bars.length); const disp = len(p.disp, 26);
      const ic = ta.ichimoku(bars, len(p.conv, 9), len(p.base, 26), len(p.spanB, 52), disp);
      o.plots.push(
        line('tenkan', 'Conversion', ic.tenkan, '', 'overlay'),
        line('kijun', 'Base', ic.kijun, '', 'overlay'),
        line('spanA', 'Lead A', ic.spanA, '', 'overlay', { offset: disp - 1 }),
        line('spanB', 'Lead B', ic.spanB, '', 'overlay', { offset: disp - 1 }),
        line('chikou', 'Lagging', ic.chikou, '', 'overlay', { offset: -(disp - 1) }),
      );
      return o;
    },
  },
  {
    id: 'supertrend', name: 'Supertrend', shortName: 'ST', overlay: true,
    inputs: [int('length', 'ATR length', 10), float('mult', 'Factor', 3)], colors: { up: UP, down: DOWN },
    compute: (bars, p) => {
      const o = emptyOutput(bars.length); const st = ta.supertrend(bars, len(p.length, 10), n(p.mult, 3));
      o.plots.push(line('st', 'Supertrend', st.line, '', 'overlay', { colors: st.dir.map((d) => (d === 1 ? '$up' : d === -1 ? '$down' : undefined)) }));
      for (let i = 1; i < bars.length; i++) {
        if (st.dir[i] === 1 && st.dir[i - 1] === -1) { o.markers.push({ index: i, position: 'belowBar', shape: 'arrowUp', color: UP, text: 'ST' }); o.signals.long[i] = true; o.signals.exitShort[i] = true; }
        if (st.dir[i] === -1 && st.dir[i - 1] === 1) { o.markers.push({ index: i, position: 'aboveBar', shape: 'arrowDown', color: DOWN, text: 'ST' }); o.signals.short[i] = true; o.signals.exitLong[i] = true; }
      }
      return o;
    },
  },
  {
    id: 'heikin', name: 'Heikin Ashi (candle transform)', shortName: 'HA', overlay: true, inputs: [], colors: {}, transformsCandles: true,
    compute: (bars) => emptyOutput(bars.length),
  },
  {
    id: 'volume', name: 'Volume (needs volume data)', shortName: 'Vol', overlay: false,
    inputs: [int('ma', 'MA length', 20)], colors: { up: 'rgba(36,182,138,0.6)', down: 'rgba(228,93,104,0.6)', ma: GOLD },
    compute: (bars, p) => {
      const o = emptyOutput(bars.length);
      if (!ta.hasVolume(bars)) o.notes!.push(NO_VOLUME_NOTE);
      const vol = bars.map((b) => (b.volume == null ? NaN : b.volume));
      o.plots.push({ id: 'vol', title: 'Volume', values: vol, color: '', colors: bars.map((b) => (b.close >= b.open ? '$up' : '$down')), style: 'histogram', pane: 'separate' });
      o.plots.push(line('ma', `MA ${len(p.ma, 20)}`, ta.sma(vol, len(p.ma, 20)), '', 'separate'));
      return o;
    },
  },
  {
    id: 'rsi', name: 'Relative Strength Index', shortName: 'RSI', overlay: false,
    inputs: [int('length', 'Length', 14), source, float('ob', 'Overbought', 70, 1), float('os', 'Oversold', 30, 1)], colors: { rsi: VIOLET },
    compute: (bars, p) => {
      const o = emptyOutput(bars.length); const l = len(p.length, 14);
      o.plots.push(line('rsi', `RSI ${l}`, ta.rsi(src(bars, p.source), l), '', 'separate'));
      o.hlines.push({ price: n(p.ob, 70), title: 'OB', color: MUTED }, { price: n(p.os, 30), title: 'OS', color: MUTED });
      return o;
    },
  },
  {
    id: 'macd', name: 'MACD', shortName: 'MACD', overlay: false,
    inputs: [int('fast', 'Fast', 12), int('slow', 'Slow', 26), int('signal', 'Signal', 9), source], colors: { macd: INFO, signal: ORANGE, up: 'rgba(36,182,138,0.7)', down: 'rgba(228,93,104,0.7)' },
    compute: (bars, p) => {
      const o = emptyOutput(bars.length); const m = ta.macd(src(bars, p.source), len(p.fast, 12), len(p.slow, 26), len(p.signal, 9));
      o.plots.push({ id: 'hist', title: 'Histogram', values: m.hist, color: '', colors: m.hist.map((h) => (h >= 0 ? '$up' : '$down')), style: 'histogram', pane: 'separate' });
      o.plots.push(line('macd', 'MACD', m.line, '', 'separate'), line('signal', 'Signal', m.signal, '', 'separate'));
      return o;
    },
  },
  {
    id: 'stoch', name: 'Stochastic', shortName: 'Stoch', overlay: false,
    inputs: [int('k', '%K length', 14), int('smooth', '%K smoothing', 3), int('d', '%D length', 3)], colors: { k: INFO, d: ORANGE },
    compute: (bars, p) => {
      const o = emptyOutput(bars.length); const s = ta.stoch(bars, len(p.k, 14), len(p.smooth, 3), len(p.d, 3));
      o.plots.push(line('k', '%K', s.k, '', 'separate'), line('d', '%D', s.d, '', 'separate'));
      o.hlines.push({ price: 80, title: '80', color: MUTED }, { price: 20, title: '20', color: MUTED });
      return o;
    },
  },
  {
    id: 'cci', name: 'Commodity Channel Index', shortName: 'CCI', overlay: false,
    inputs: [int('length', 'Length', 20)], colors: { cci: UP },
    compute: (bars, p) => {
      const o = emptyOutput(bars.length); const l = len(p.length, 20);
      o.plots.push(line('cci', `CCI ${l}`, ta.cci(bars, l), '', 'separate'));
      o.hlines.push({ price: 100, title: '+100', color: MUTED }, { price: -100, title: '-100', color: MUTED });
      return o;
    },
  },
  {
    id: 'atr', name: 'Average True Range', shortName: 'ATR', overlay: false,
    inputs: [int('length', 'Length', 14)], colors: { atr: DOWN },
    compute: (bars, p) => { const o = emptyOutput(bars.length); const l = len(p.length, 14); o.plots.push(line('atr', `ATR ${l}`, ta.atr(bars, l), '', 'separate')); return o; },
  },
  {
    id: 'adx', name: 'ADX / DMI', shortName: 'ADX', overlay: false,
    inputs: [int('length', 'Length', 14)], colors: { adx: GOLD, plus: UP, minus: DOWN },
    compute: (bars, p) => {
      const o = emptyOutput(bars.length); const a = ta.adx(bars, len(p.length, 14));
      o.plots.push(line('adx', 'ADX', a.adx, '', 'separate'), line('plus', '+DI', a.plusDI, '', 'separate'), line('minus', '-DI', a.minusDI, '', 'separate'));
      o.hlines.push({ price: 25, title: '25', color: MUTED });
      return o;
    },
  },
  {
    id: 'crt', name: 'CRT + TBS / TWS (1H·4H bias, 5m/15m entry)', shortName: 'CRT', overlay: true,
    inputs: [
      select('model', 'Entry model', 'TBS + TWS', ['TBS + TWS', 'TBS', 'TWS']),
      select('bias', 'Bias', '1H + 4H', ['1H + 4H', '4H only', '1H only']),
      select('range', 'CRT range candle', 'Auto', ['Auto', '1H', '4H']),
      float('minRR', 'Minimum reward : risk', 2, 0.5),
      int('confirm', 'TBS: candles to close back inside', 3, 1, 10),
      float('buffer', 'SL buffer (× ATR)', 0.1, 0.05),
      float('minRisk', 'Minimum SL distance (× ATR)', 0.5, 0.1),
      bool('history', 'Show past setups', true),
    ],
    colors: { high: DOWN, low: UP },
    compute: (bars, p) => {
      const o = emptyOutput(bars.length);
      if (bars.length < 30) { o.notes!.push('needs more candles'); return o; }
      const tfSec = chartTfSeconds(bars);
      if (tfSec > 3600) { o.notes!.push('use a 5m–1h chart (entries are on 5m / 15m)'); return o; }
      const models: CrtModel[] = p.model === 'TBS' ? ['TBS'] : p.model === 'TWS' ? ['TWS'] : ['TBS', 'TWS'];
      const rangeSec = p.range === '1H' ? 3600 : p.range === '4H' ? 14400 : autoRangeSec(tfSec);
      const r = crtScan(bars, {
        ...DEFAULT_CRT, tfSec, rangeSec, models,
        bias: p.bias === '4H only' ? 'H4' : p.bias === '1H only' ? 'H1' : 'H1+H4',
        minRR: n(p.minRR, 2), confirmBars: len(p.confirm, 3), slBufferAtr: n(p.buffer, 0.1), minRiskAtr: n(p.minRisk, 0.5),
      });
      o.plots.push(
        line('high', `CRT high (${rangeSec === 3600 ? '1H' : '4H'})`, r.rangeHigh, '', 'overlay', { style: 'step', lineWidth: 1 }),
        line('low', `CRT low (${rangeSec === 3600 ? '1H' : '4H'})`, r.rangeLow, '', 'overlay', { style: 'step', lineWidth: 1 }),
      );
      const last = bars.length - 1;
      const shown = p.history === false ? r.signals.slice(-1) : r.signals;
      for (const sg of shown) {
        const buy = sg.side === 'BUY';
        o.markers.push({ index: sg.index, position: buy ? 'belowBar' : 'aboveBar', shape: buy ? 'arrowUp' : 'arrowDown', color: buy ? UP : DOWN, text: `${sg.side} ${sg.model} 1:${sg.rr.toFixed(1)}` });
        if (sg.outcome) o.markers.push({ index: sg.outcome.index, position: sg.outcome.result === 'tp' ? (buy ? 'aboveBar' : 'belowBar') : (buy ? 'belowBar' : 'aboveBar'), shape: 'circle', color: sg.outcome.result === 'tp' ? UP : DOWN, text: sg.outcome.result.toUpperCase() });
      }
      for (const sg of r.signals) {
        (sg.side === 'BUY' ? o.signals.long : o.signals.short)[sg.index] = true;
        o.signals.sl[sg.index] = sg.sl; o.signals.tp[sg.index] = sg.tp;
        o.alerts.push({ index: sg.index, message: `CRT ${sg.model} ${sg.side} · entry ${sg.entry.toFixed(2)} · SL ${sg.sl.toFixed(2)} · TP ${sg.tp.toFixed(2)} (1:${sg.rr.toFixed(2)})` });
      }
      const arrow = (b: string) => (b === 'bullish' ? '▲' : b === 'bearish' ? '▼' : '–');
      const biasTxt = `bias 4H ${arrow(r.biasH4[last])} 1H ${arrow(r.biasH1[last])}`;
      // The latest setup stays on the chart (entry / SL / TP lines) until it reaches TP or SL.
      const live = r.signals.length ? r.signals[r.signals.length - 1] : null;
      if (live && !live.outcome) {
        o.hlines.push(
          { price: live.entry, title: `${live.side} entry ${live.entry.toFixed(2)}`, color: GOLD },
          { price: live.sl, title: `SL ${live.sl.toFixed(2)}`, color: DOWN },
          { price: live.tp, title: `TP ${live.tp.toFixed(2)} (1:${live.rr.toFixed(1)})`, color: UP },
        );
        o.notes!.push(`${live.side} ${live.model} · entry ${live.entry.toFixed(2)} · SL ${live.sl.toFixed(2)} · TP ${live.tp.toFixed(2)} (1:${live.rr.toFixed(1)}) · ${biasTxt}`);
      } else {
        const done = r.signals.filter((x) => x.outcome);
        const wins = done.filter((x) => x.outcome!.result === 'tp').length;
        o.notes!.push(`no open setup · ${biasTxt}${done.length ? ` · past: ${wins} TP / ${done.length - wins} SL` : ''}`);
      }
      return o;
    },
  },
  ...AURUM_INDICATORS,
];

export const BUILTIN_MAP = new Map(BUILTINS.map((d) => [d.id, d]));

export function defaultParams(def: { inputs: InputDef[] }): Record<string, any> {
  return Object.fromEntries(def.inputs.map((i) => [i.id, i.default]));
}

/** Resolve plot colors: '' -> instance/default color by plot id; '$key' -> named color key. */
export function resolveColors(plots: PlotOutput[], colors: Record<string, string>, fallback: string[] = [GOLD, INFO, UP, DOWN, VIOLET]) {
  plots.forEach((pl, i) => {
    if (!pl.color || pl.color.startsWith('$')) pl.color = colors[pl.color ? pl.color.slice(1) : pl.id] ?? colors[pl.id] ?? fallback[i % fallback.length];
    if (pl.colors) pl.colors = pl.colors.map((c) => (c && c.startsWith('$') ? colors[c.slice(1)] ?? c : c));
  });
}
