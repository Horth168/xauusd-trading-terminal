import * as ta from '../indicators/ta';
import { emptyOutput, type IndicatorDef, type InputDef } from '../indicators/types';
import type { Bar } from '../market/types';
import { aggregate } from '../market/aggregate';
import { getTimeframe } from '../market/timeframes';
import { findSwings, structureEvents } from '../ai/structure';

/**
 * Built-in strategies. Each returns causal entry/exit signals evaluated at bar CLOSE;
 * the engine fills them at the NEXT bar's open, so there is no look-ahead.
 * Where a strategy defines its own structural stop it writes the absolute price to `signals.sl[i]`
 * (used when the backtest's stop-loss method is "From strategy").
 */
const int = (id: string, label: string, def: number, min = 1): InputDef => ({ id, label, type: 'int', default: def, min, max: 1000, step: 1 });
const float = (id: string, label: string, def: number, step = 0.5): InputDef => ({ id, label, type: 'float', default: def, step });
const bool = (id: string, label: string, def: boolean): InputDef => ({ id, label, type: 'bool', default: def });

/** Donchian channel of the PREVIOUS `len` bars (the current bar is never part of its own reference). */
export function donchian(bars: Bar[], len: number) {
  const hi = ta.highest(bars.map((b) => b.high), len), lo = ta.lowest(bars.map((b) => b.low), len);
  const upper = bars.map((_, i) => (i ? hi[i - 1] : NaN)), lower = bars.map((_, i) => (i ? lo[i - 1] : NaN));
  return { upper, lower, mid: upper.map((u, i) => (u + lower[i]) / 2) };
}

/** Bar spacing of the series, from its first candles only (so appending later data cannot change it). */
export function inferBarSeconds(bars: Bar[]): number {
  let m = Infinity;
  for (let i = 1; i < Math.min(bars.length, 60); i++) m = Math.min(m, bars[i].time - bars[i - 1].time);
  return Number.isFinite(m) && m > 0 ? m : 60;
}

/**
 * For each entry bar, the index of the latest higher-timeframe candle that had fully CLOSED when that entry bar
 * closed (-1 if none). HTF candles are aggregated from the same real candles; partial candles are never used.
 */
export function closedHtfIndex(bars: Bar[], htf: Bar[], entrySec: number, htfSec: number): number[] {
  const out = new Array<number>(bars.length).fill(-1);
  let j = -1;
  for (let i = 0; i < bars.length; i++) {
    const closeAt = bars[i].time + entrySec;
    while (j + 1 < htf.length && htf[j + 1].time + htfSec <= closeAt) j++;
    out[i] = j;
  }
  return out;
}

const emaCross = (id: string, name: string, fast: number, slow: number, trend: number): IndicatorDef => ({
  id, name, shortName: `EMA ${fast}/${slow}`, overlay: true,
  inputs: [int('fast', 'Fast EMA', fast), int('slow', 'Slow EMA', slow), int('trend', 'Trend filter EMA (0 = off)', trend, 0)],
  colors: { fast: '#e8c25a', slow: '#6b8afd', trend: '#9a9aa5' },
  compute: (bars, p) => {
    const c = bars.map((b) => b.close);
    const f = ta.ema(c, p.fast), s = ta.ema(c, p.slow), tr = p.trend > 0 ? ta.ema(c, p.trend) : null;
    const o = emptyOutput(bars.length);
    o.plots.push({ id: 'fast', title: 'Fast', values: f, color: '', style: 'line', pane: 'overlay' }, { id: 'slow', title: 'Slow', values: s, color: '', style: 'line', pane: 'overlay' });
    if (tr) o.plots.push({ id: 'trend', title: 'Trend', values: tr, color: '', style: 'line', pane: 'overlay' });
    for (let i = 1; i < bars.length; i++) {
      const up = ta.crossover(f, s, i), dn = ta.crossunder(f, s, i);
      if (up) { o.signals.exitShort[i] = true; if (!tr || c[i] > tr[i]) o.signals.long[i] = true; }
      if (dn) { o.signals.exitLong[i] = true; if (!tr || c[i] < tr[i]) o.signals.short[i] = true; }
    }
    return o;
  },
});

export const STRATEGIES: IndicatorDef[] = [
  emaCross('ema_9_20', 'EMA 9/20 Crossover', 9, 20, 0),
  {
    id: 'ema_50_200', name: 'EMA 50/200 Trend Following', shortName: 'EMA 50/200', overlay: true,
    inputs: [int('fast', 'Fast EMA', 50), int('slow', 'Slow EMA', 200), bool('reentry', 'Re-enter on pullbacks to the fast EMA', true)],
    colors: { fast: '#e8c25a', slow: '#6b8afd' },
    compute: (bars, p) => {
      const c = bars.map((b) => b.close);
      const f = ta.ema(c, p.fast), s = ta.ema(c, p.slow);
      const o = emptyOutput(bars.length);
      o.plots.push({ id: 'fast', title: 'Fast', values: f, color: '', style: 'line', pane: 'overlay' }, { id: 'slow', title: 'Slow', values: s, color: '', style: 'line', pane: 'overlay' });
      for (let i = 1; i < bars.length; i++) {
        if (!Number.isFinite(s[i])) continue;
        const up = ta.crossover(f, s, i), dn = ta.crossunder(f, s, i);
        if (up) { o.signals.long[i] = true; o.signals.exitShort[i] = true; }
        else if (dn) { o.signals.short[i] = true; o.signals.exitLong[i] = true; }
        else if (p.reentry) {
          if (f[i] > s[i] && ta.crossover(c, f, i)) o.signals.long[i] = true;
          if (f[i] < s[i] && ta.crossunder(c, f, i)) o.signals.short[i] = true;
        }
      }
      return o;
    },
  },
  {
    id: 'rsi_reversion', name: 'RSI 30/70 Reversal', shortName: 'RSI 30/70', overlay: false,
    inputs: [int('length', 'RSI length', 14), float('os', 'Oversold', 30, 1), float('ob', 'Overbought', 70, 1), float('exit', 'Exit level', 50, 1)],
    colors: { rsi: '#c678dd' },
    compute: (bars, p) => {
      const r = ta.rsi(bars.map((b) => b.close), p.length);
      const o = emptyOutput(bars.length);
      o.plots.push({ id: 'rsi', title: 'RSI', values: r, color: '', style: 'line', pane: 'separate' });
      for (let i = 1; i < bars.length; i++) {
        if (ta.crossover(r, p.os, i)) o.signals.long[i] = true;
        if (ta.crossunder(r, p.ob, i)) o.signals.short[i] = true;
        if (ta.crossover(r, p.exit, i)) o.signals.exitLong[i] = true;
        if (ta.crossunder(r, p.exit, i)) o.signals.exitShort[i] = true;
      }
      return o;
    },
  },
  {
    id: 'macd_cross', name: 'MACD Crossover', shortName: 'MACD X', overlay: false,
    inputs: [int('fast', 'Fast', 12), int('slow', 'Slow', 26), int('signal', 'Signal', 9), bool('zero', 'Only buy below / sell above the zero line', true)],
    colors: { macd: '#2f9bff', signal: '#ff9f43' },
    compute: (bars, p) => {
      const m = ta.macd(bars.map((b) => b.close), p.fast, p.slow, p.signal);
      const o = emptyOutput(bars.length);
      o.plots.push({ id: 'macd', title: 'MACD', values: m.line, color: '', style: 'line', pane: 'separate' }, { id: 'signal', title: 'Signal', values: m.signal, color: '', style: 'line', pane: 'separate' });
      for (let i = 1; i < bars.length; i++) {
        if (ta.crossover(m.line, m.signal, i)) { o.signals.exitShort[i] = true; if (!p.zero || m.line[i] < 0) o.signals.long[i] = true; }
        if (ta.crossunder(m.line, m.signal, i)) { o.signals.exitLong[i] = true; if (!p.zero || m.line[i] > 0) o.signals.short[i] = true; }
      }
      return o;
    },
  },
  {
    id: 'bb_reversion', name: 'Bollinger Band Reversion', shortName: 'BB MR', overlay: true,
    inputs: [int('length', 'Length', 20), float('mult', 'StdDev', 2, 0.1)],
    colors: { basis: '#e8c25a', upper: '#6b8afd', lower: '#6b8afd' },
    compute: (bars, p) => {
      const c = bars.map((b) => b.close);
      const bb = ta.bollinger(c, p.length, p.mult);
      const o = emptyOutput(bars.length);
      o.plots.push({ id: 'basis', title: 'Basis', values: bb.basis, color: '', style: 'line', pane: 'overlay' }, { id: 'upper', title: 'Upper', values: bb.upper, color: '', style: 'line', pane: 'overlay' }, { id: 'lower', title: 'Lower', values: bb.lower, color: '', style: 'line', pane: 'overlay' });
      for (let i = 1; i < bars.length; i++) {
        if (ta.crossover(c, bb.lower, i)) o.signals.long[i] = true;
        if (ta.crossunder(c, bb.upper, i)) o.signals.short[i] = true;
        if (ta.crossover(c, bb.basis, i)) o.signals.exitLong[i] = true;
        if (ta.crossunder(c, bb.basis, i)) o.signals.exitShort[i] = true;
      }
      return o;
    },
  },
  {
    id: 'supertrend_follow', name: 'Supertrend Trend Following', shortName: 'ST', overlay: true,
    inputs: [int('length', 'ATR length', 10), float('mult', 'Factor', 3)],
    colors: { st: '#e8c25a' },
    compute: (bars, p) => {
      const st = ta.supertrend(bars, p.length, p.mult);
      const o = emptyOutput(bars.length);
      o.plots.push({ id: 'st', title: 'Supertrend', values: st.line, color: '', colors: st.dir.map((d) => (d === 1 ? '#22b07d' : '#e5484d')), style: 'line', pane: 'overlay' });
      for (let i = 1; i < bars.length; i++) {
        if (st.dir[i] === 1 && st.dir[i - 1] === -1) { o.signals.long[i] = true; o.signals.exitShort[i] = true; o.signals.sl[i] = st.line[i]; }
        if (st.dir[i] === -1 && st.dir[i - 1] === 1) { o.signals.short[i] = true; o.signals.exitLong[i] = true; o.signals.sl[i] = st.line[i]; }
      }
      return o;
    },
  },
  {
    id: 'stoch_cci', name: 'Stochastic + CCI Confirmation', shortName: 'Stoch+CCI', overlay: false,
    inputs: [int('kLen', 'Stochastic %K length', 14), int('kSmooth', '%K smoothing', 3), int('dLen', '%D length', 3), float('os', 'Stoch oversold', 20, 1), float('ob', 'Stoch overbought', 80, 1),
      int('cciLen', 'CCI length', 20), float('cciLevel', 'CCI level (±)', 100, 5), int('window', 'Confirmation window (bars)', 3)],
    colors: { k: '#2f9bff', d: '#ff9f43', cci: '#c678dd' },
    compute: (bars, p) => {
      const s = ta.stoch(bars, p.kLen, p.kSmooth, p.dLen);
      const cc = ta.cci(bars, p.cciLen);
      const o = emptyOutput(bars.length);
      o.plots.push({ id: 'k', title: '%K', values: s.k, color: '', style: 'line', pane: 'separate' }, { id: 'd', title: '%D', values: s.d, color: '', style: 'line', pane: 'separate' });
      const w = Math.max(1, p.window);
      const recently = (i: number, f: (k: number) => boolean) => { for (let k = Math.max(1, i - w + 1); k <= i; k++) if (f(k)) return true; return false; };
      for (let i = 1; i < bars.length; i++) {
        // Stochastic %K crosses %D after being oversold, confirmed by CCI recovering above -level within the window.
        const wasOs = recently(i, (k) => s.k[k - 1] < p.os), wasOb = recently(i, (k) => s.k[k - 1] > p.ob);
        if (ta.crossover(s.k, s.d, i) && wasOs && cc[i] > -p.cciLevel && recently(i, (k) => ta.crossover(cc, -p.cciLevel, k))) o.signals.long[i] = true;
        if (ta.crossunder(s.k, s.d, i) && wasOb && cc[i] < p.cciLevel && recently(i, (k) => ta.crossunder(cc, p.cciLevel, k))) o.signals.short[i] = true;
        if (ta.crossunder(s.k, s.d, i) && s.k[i - 1] > p.ob) o.signals.exitLong[i] = true;
        if (ta.crossover(s.k, s.d, i) && s.k[i - 1] < p.os) o.signals.exitShort[i] = true;
      }
      return o;
    },
  },
  {
    id: 'atr_breakout', name: 'ATR Breakout', shortName: 'ATR BO', overlay: true,
    inputs: [int('length', 'Basis EMA length', 20), int('atrLen', 'ATR length', 14), float('mult', 'ATR multiple', 2, 0.1)],
    colors: { upper: '#22b07d', lower: '#e5484d', basis: '#e8c25a' },
    compute: (bars, p) => {
      const c = bars.map((b) => b.close);
      const basis = ta.ema(c, p.length), a = ta.atr(bars, p.atrLen);
      const upper = basis.map((v, i) => v + p.mult * a[i]), lower = basis.map((v, i) => v - p.mult * a[i]);
      const o = emptyOutput(bars.length);
      o.plots.push({ id: 'basis', title: 'Basis', values: basis, color: '', style: 'line', pane: 'overlay' }, { id: 'upper', title: 'Upper', values: upper, color: '', style: 'line', pane: 'overlay' }, { id: 'lower', title: 'Lower', values: lower, color: '', style: 'line', pane: 'overlay' });
      for (let i = 1; i < bars.length; i++) {
        if (ta.crossover(c, upper, i)) o.signals.long[i] = true;
        if (ta.crossunder(c, lower, i)) o.signals.short[i] = true;
        if (ta.crossunder(c, basis, i)) o.signals.exitLong[i] = true;
        if (ta.crossover(c, basis, i)) o.signals.exitShort[i] = true;
      }
      return o;
    },
  },
  {
    id: 'donchian_breakout', name: 'Donchian Breakout', shortName: 'Donchian', overlay: true,
    inputs: [int('length', 'Channel length', 20), int('exitLength', 'Exit channel length', 10)],
    colors: { upper: '#22b07d', lower: '#e5484d' },
    compute: (bars, p) => {
      const ch = donchian(bars, p.length), ex = donchian(bars, p.exitLength);
      const o = emptyOutput(bars.length);
      o.plots.push({ id: 'upper', title: 'Upper', values: ch.upper, color: '', style: 'step', pane: 'overlay' }, { id: 'lower', title: 'Lower', values: ch.lower, color: '', style: 'step', pane: 'overlay' });
      for (let i = 1; i < bars.length; i++) {
        if (bars[i].close > ch.upper[i]) { o.signals.long[i] = true; o.signals.sl[i] = ex.lower[i]; }
        if (bars[i].close < ch.lower[i]) { o.signals.short[i] = true; o.signals.sl[i] = ex.upper[i]; }
        if (bars[i].close < ex.lower[i]) o.signals.exitLong[i] = true;
        if (bars[i].close > ex.upper[i]) o.signals.exitShort[i] = true;
      }
      return o;
    },
  },
  {
    id: 'mtf_trend', name: 'Multi-Timeframe Trend Following', shortName: 'MTF Trend', overlay: true,
    inputs: [{ id: 'htf', label: 'Higher timeframe', type: 'select', default: 'H4', options: ['M30', 'H1', 'H4', 'D1'] }, int('htfEma', 'Higher-TF EMA', 50), int('fast', 'Entry pullback EMA', 20), int('slow', 'Entry trend EMA', 50)],
    colors: { fast: '#e8c25a', slow: '#6b8afd' },
    compute: (bars, p) => {
      const o = emptyOutput(bars.length);
      if (bars.length < 3) return o;
      const entrySec = inferBarSeconds(bars);
      const htfTf = getTimeframe(String(p.htf));
      if (htfTf.seconds <= entrySec) throw new Error(`Higher timeframe ${htfTf.id} must be above the test timeframe.`);
      const htf = aggregate(bars, htfTf);
      const hEma = ta.ema(htf.map((b) => b.close), p.htfEma);
      const idx = closedHtfIndex(bars, htf, entrySec, htfTf.seconds);
      const c = bars.map((b) => b.close);
      const f = ta.ema(c, p.fast), s = ta.ema(c, p.slow);
      o.plots.push({ id: 'fast', title: 'Pullback EMA', values: f, color: '', style: 'line', pane: 'overlay' }, { id: 'slow', title: 'Trend EMA', values: s, color: '', style: 'line', pane: 'overlay' });
      const biasAt = (j: number): 1 | -1 | 0 => {
        if (j < 1 || !Number.isFinite(hEma[j]) || !Number.isFinite(hEma[j - 1])) return 0;
        if (htf[j].close > hEma[j] && hEma[j] > hEma[j - 1]) return 1;
        if (htf[j].close < hEma[j] && hEma[j] < hEma[j - 1]) return -1;
        return 0;
      };
      for (let i = 1; i < bars.length; i++) {
        const b = biasAt(idx[i]);
        if (b === 1 && ta.crossover(c, f, i) && c[i] > s[i]) o.signals.long[i] = true;
        if (b === -1 && ta.crossunder(c, f, i) && c[i] < s[i]) o.signals.short[i] = true;
        if (b === -1) o.signals.exitLong[i] = true;
        if (b === 1) o.signals.exitShort[i] = true;
      }
      return o;
    },
  },
  {
    id: 'smc_bos_fvg', name: 'Smart Money Concepts (BOS + FVG/OB retrace)', shortName: 'SMC', overlay: true,
    inputs: [int('lookback', 'Swing lookback (bars each side)', 3), int('maxBack', 'Bars before BOS to search FVG/OB', 10), int('expiry', 'Setup expiry (bars)', 30), float('buffer', 'Stop buffer (× ATR)', 0.2, 0.05)],
    colors: {},
    compute: (bars, p) => {
      const o = emptyOutput(bars.length);
      const lb = Math.max(1, p.lookback);
      const events = structureEvents(bars, findSwings(bars, lb), lb); // causal: swings revealed only once confirmed
      const a = ta.atr(bars, 14);
      type Setup = { dir: 1 | -1; top: number; bottom: number; from: number; until: number };
      let setup: Setup | null = null;
      let e = 0;
      for (let i = 0; i < bars.length; i++) {
        // Structure break at this close → find the imbalance (FVG) or order block that created it.
        while (e < events.length && events[e].index === i) {
          const ev = events[e++];
          const dir: 1 | -1 = ev.direction === 'bullish' ? 1 : -1;
          if (dir === 1) o.signals.exitShort[i] = true; else o.signals.exitLong[i] = true;
          let zone: { top: number; bottom: number } | null = null;
          for (let m = i; m >= Math.max(2, i - p.maxBack) && !zone; m--) {
            if (dir === 1 && bars[m].low > bars[m - 2].high) zone = { top: bars[m].low, bottom: bars[m - 2].high };
            if (dir === -1 && bars[m].high < bars[m - 2].low) zone = { top: bars[m - 2].low, bottom: bars[m].high };
          }
          for (let j = i - 1; j >= Math.max(0, i - p.maxBack) && !zone; j--) {
            const opp = dir === 1 ? bars[j].close < bars[j].open : bars[j].close > bars[j].open;
            if (opp) zone = { top: bars[j].high, bottom: bars[j].low };
          }
          setup = zone ? { dir, ...zone, from: i + 1, until: i + p.expiry } : null;
        }
        if (!setup || i < setup.from) continue;
        if (i > setup.until) { setup = null; continue; }
        const b = bars[i];
        const buf = (Number.isFinite(a[i]) ? a[i] : 0) * p.buffer;
        if (setup.dir === 1) {
          if (b.close < setup.bottom) { setup = null; continue; }
          if (b.low <= setup.top && b.close > b.open && b.close >= setup.bottom) { o.signals.long[i] = true; o.signals.sl[i] = Math.min(setup.bottom, b.low) - buf; setup = null; }
        } else {
          if (b.close > setup.top) { setup = null; continue; }
          if (b.high >= setup.bottom && b.close < b.open && b.close <= setup.top) { o.signals.short[i] = true; o.signals.sl[i] = Math.max(setup.top, b.high) + buf; setup = null; }
        }
      }
      return o;
    },
  },
  {
    id: 'liquidity_sweep', name: 'Liquidity Sweep Reversal', shortName: 'Sweep', overlay: true,
    inputs: [int('lookback', 'Swing lookback (bars each side)', 5), int('maxAge', 'Max swing age (bars)', 100), float('buffer', 'Stop buffer (× ATR)', 0.1, 0.05), bool('rejection', 'Require close in the opposite half of the candle', true)],
    colors: {},
    compute: (bars, p) => {
      const o = emptyOutput(bars.length);
      const lb = Math.max(1, p.lookback);
      const swings = findSwings(bars, lb).sort((x, y) => x.index - y.index);
      const a = ta.atr(bars, 14);
      let si = 0;
      let highs: { index: number; price: number }[] = [], lows: { index: number; price: number }[] = [];
      for (let k = 0; k < bars.length; k++) {
        // reveal swings confirmed by this close (j + lookback <= k)
        while (si < swings.length && swings[si].index + lb <= k) {
          const s = swings[si++];
          (s.kind === 'high' ? highs : lows).push({ index: s.index, price: s.price });
        }
        highs = highs.filter((s) => k - s.index <= p.maxAge);
        lows = lows.filter((s) => k - s.index <= p.maxAge);
        const b = bars[k];
        const mid = (b.high + b.low) / 2;
        const buf = (Number.isFinite(a[k]) ? a[k] : 0) * p.buffer;
        const sweptHi = highs.filter((s) => b.high > s.price);
        const sweptLo = lows.filter((s) => b.low < s.price);
        // a wick through resting liquidity that closes back inside = sweep; any trade through removes the level
        const hiSweep = sweptHi.some((s) => b.close < s.price) && (!p.rejection || b.close < mid);
        const loSweep = sweptLo.some((s) => b.close > s.price) && (!p.rejection || b.close > mid);
        if (hiSweep && !loSweep) { o.signals.short[k] = true; o.signals.sl[k] = b.high + buf; o.signals.exitLong[k] = true; }
        if (loSweep && !hiSweep) { o.signals.long[k] = true; o.signals.sl[k] = b.low - buf; o.signals.exitShort[k] = true; }
        if (sweptHi.length) highs = highs.filter((s) => !(b.high > s.price));
        if (sweptLo.length) lows = lows.filter((s) => !(b.low < s.price));
      }
      return o;
    },
  },
  // Legacy id kept so previously saved backtests and alerts keep working.
  emaCross('ema_cross', 'EMA Crossover (9/21 + 200 filter)', 9, 21, 200),
];

export const STRATEGY_MAP = new Map(STRATEGIES.map((s) => [s.id, s]));
