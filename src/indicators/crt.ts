/**
 * CRT (Candle Range Theory) + TBS / TWS entries, with a 1H + 4H bias.
 *
 *  1. Bias (1H and 4H, closed candles only). A timeframe is bullish when its last closed candle swept the previous
 *     candle's low and closed back inside that range (bullish CRT), or closed above the previous high; bearish is the
 *     mirror. Without either, it follows the side of the 20-EMA of that timeframe's closes.
 *  2. CRT range = high / low of the last CLOSED range candle (1H on a 5m chart, 4H on 15m by default).
 *  3. Entry on the 5m / 15m chart, during the next range candle, in the bias direction:
 *       TWS (Turtle Wick Soup): a candle's wick goes beyond the range level but its body stays inside.
 *       TBS (Turtle Body Soup): a candle's body closes beyond the level, then within a few candles one closes back inside.
 *     Entry = close of the confirming candle. SL = beyond the sweep's extreme + buffer (at least `minRiskAtr` × ATR away).
 *     TP = the other side of the range.
 *  4. A setup is only reported when reward : risk to TP is at least `minRR` (default 2).
 *
 * Pure and deterministic; uses only candles that had closed at the signal candle's close (no look-ahead).
 */
import type { Bar } from '../market/types';
import { atr, ema } from './ta';

export type CrtModel = 'TBS' | 'TWS';
export type Bias = 'bullish' | 'bearish' | 'neutral';
export type CrtSide = 'BUY' | 'SELL';

export interface CrtParams {
  /** seconds per chart candle */
  tfSec: number;
  /** seconds per range candle (3600 or 14400) */
  rangeSec: number;
  models: CrtModel[];
  /** bias needed: both 1H and 4H, or only one of them */
  bias: 'H1+H4' | 'H4' | 'H1';
  minRR: number;
  /** TBS: candles allowed between the body close outside and the close back inside */
  confirmBars: number;
  /** SL buffer beyond the sweep extreme, in ATR(14) of the chart timeframe */
  slBufferAtr: number;
  /** the stop is never closer than this many ATR(14) — tighter stops get taken by normal candle noise */
  minRiskAtr: number;
}

export const DEFAULT_CRT: Omit<CrtParams, 'tfSec' | 'rangeSec'> = { models: ['TBS', 'TWS'], bias: 'H1+H4', minRR: 2, confirmBars: 3, slBufferAtr: 0.1, minRiskAtr: 0.5 };

export interface CrtSignal {
  index: number; // chart candle that confirmed (signal on its close)
  time: number;
  side: CrtSide;
  model: CrtModel;
  entry: number;
  sl: number;
  tp: number;
  rr: number;
  rangeHigh: number;
  rangeLow: number;
  /** open time of the range candle */
  rangeTime: number;
  biasH1: Bias;
  biasH4: Bias;
  /** filled when a later candle in the data reached TP or SL first */
  outcome?: { result: 'tp' | 'sl'; index: number };
}

export interface CrtResult {
  signals: CrtSignal[];
  /** per chart candle: the CRT range in force (NaN before the first closed range candle) */
  rangeHigh: number[];
  rangeLow: number[];
  biasH1: Bias[];
  biasH4: Bias[];
}

/** Group candles into higher-timeframe candles aligned to UTC (1H at :00, 4H at 00/04/08/12/16/20 UTC). */
export function aggregate(bars: Bar[], sec: number): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    const start = Math.floor(b.time / sec) * sec;
    const last = out[out.length - 1];
    if (last && last.time === start) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
    } else out.push({ time: start, open: b.open, high: b.high, low: b.low, close: b.close });
  }
  return out;
}

/** Last index whose candle had closed by `t` (open + sec <= t); -1 if none. */
function lastClosed(htf: Bar[], sec: number, t: number): number {
  let lo = 0, hi = htf.length - 1, ans = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (htf[m].time + sec <= t) { ans = m; lo = m + 1; } else hi = m - 1;
  }
  return ans;
}

/** Bias of a higher timeframe as of candle k (closed): CRT sweep, then breakout, then side of the 20-EMA. */
export function htfBias(htf: Bar[], k: number, ema20: number[]): Bias {
  if (k < 1) return 'neutral';
  const c1 = htf[k - 1], c2 = htf[k];
  if (c2.low < c1.low && c2.close > c1.low && c2.close <= c1.high) return 'bullish'; // swept the low, back inside
  if (c2.high > c1.high && c2.close < c1.high && c2.close >= c1.low) return 'bearish';
  if (c2.close > c1.high) return 'bullish';
  if (c2.close < c1.low) return 'bearish';
  const e = ema20[k];
  if (!Number.isFinite(e)) return 'neutral';
  return c2.close > e ? 'bullish' : c2.close < e ? 'bearish' : 'neutral';
}

function biasOk(p: CrtParams, side: CrtSide, h1: Bias, h4: Bias): boolean {
  const want: Bias = side === 'BUY' ? 'bullish' : 'bearish';
  if (p.bias === 'H1') return h1 === want;
  if (p.bias === 'H4') return h4 === want;
  return h1 === want && h4 === want;
}

/**
 * Scan chart candles for CRT + TBS / TWS setups. `h1` / `h4` may be given (real higher-timeframe candles);
 * otherwise they are built from the chart candles.
 */
export function crtScan(bars: Bar[], p: CrtParams, htf?: { h1?: Bar[]; h4?: Bar[] }): CrtResult {
  const n = bars.length;
  const res: CrtResult = { signals: [], rangeHigh: new Array(n).fill(NaN), rangeLow: new Array(n).fill(NaN), biasH1: new Array(n).fill('neutral'), biasH4: new Array(n).fill('neutral') };
  if (n < 3) return res;
  const h1 = htf?.h1?.length ? htf.h1 : aggregate(bars, 3600);
  const h4 = htf?.h4?.length ? htf.h4 : aggregate(bars, 14400);
  const rangeBars = p.rangeSec === 14400 ? h4 : p.rangeSec === 3600 ? h1 : aggregate(bars, p.rangeSec);
  const e1 = ema(h1.map((b) => b.close), 20), e4 = ema(h4.map((b) => b.close), 20);
  const a = atr(bars, 14);
  const models = new Set(p.models);
  /** per range candle and side: already signalled (one setup per side per range) */
  const used = new Set<string>();
  /** TBS: index of the first candle whose body closed beyond the level, per range candle and side */
  const bodyOut = new Map<string, number>();

  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const closeT = b.time + p.tfSec;
    const r = lastClosed(rangeBars, p.rangeSec, b.time); // range candle closed before this candle opened
    const k1 = lastClosed(h1, 3600, closeT), k4 = lastClosed(h4, 14400, closeT);
    const bH1 = htfBias(h1, k1, e1), bH4 = htfBias(h4, k4, e4);
    res.biasH1[i] = bH1; res.biasH4[i] = bH4;
    if (r < 0) continue;
    const R = rangeBars[r];
    // only while we are inside the NEXT range candle (the one after R)
    if (b.time >= R.time + 2 * p.rangeSec) continue;
    res.rangeHigh[i] = R.high; res.rangeLow[i] = R.low;
    const atrNow = a[i];
    if (!(atrNow > 0) || !(R.high > R.low) || goldClosed(b.time)) continue;

    for (const side of ['BUY', 'SELL'] as const) {
      const key = `${R.time}|${side}`;
      if (used.has(key)) continue;
      const buy = side === 'BUY';
      const level = buy ? R.low : R.high;
      const bodyBeyond = buy ? Math.max(b.open, b.close) < level : Math.min(b.open, b.close) > level;
      if (bodyBeyond && !bodyOut.has(key)) bodyOut.set(key, i);

      let model: CrtModel | null = null;
      const closesInside = buy ? b.close > level && b.close < R.high : b.close < level && b.close > R.low;
      if (closesInside) {
        const j = bodyOut.get(key);
        if (models.has('TBS') && j != null && j < i && i - j <= p.confirmBars) model = 'TBS';
        else if (models.has('TWS') && (buy ? b.low < level && Math.min(b.open, b.close) >= level : b.high > level && Math.max(b.open, b.close) <= level) && j == null) model = 'TWS';
      }
      // a TBS that took too long to come back is no longer valid
      if (!closesInside && bodyOut.has(key) && i - bodyOut.get(key)! > p.confirmBars) { used.add(key); continue; }
      if (!model) continue;
      if (!biasOk(p, side, bH1, bH4)) continue;

      // sweep extreme: from the start of the current range period to this candle
      const periodStart = R.time + p.rangeSec;
      let ext = buy ? Infinity : -Infinity;
      for (let q = i; q >= 0 && bars[q].time >= periodStart; q--) ext = buy ? Math.min(ext, bars[q].low) : Math.max(ext, bars[q].high);
      const entry = b.close;
      const minRisk = p.minRiskAtr * atrNow;
      const sl = buy ? Math.min(ext - p.slBufferAtr * atrNow, entry - minRisk) : Math.max(ext + p.slBufferAtr * atrNow, entry + minRisk);
      const tp = buy ? R.high : R.low;
      const risk = Math.abs(entry - sl);
      const reward = buy ? tp - entry : entry - tp;
      if (!(risk > 0) || !(reward > 0)) continue;
      const rr = reward / risk;
      used.add(key);
      if (rr < p.minRR) continue;
      res.signals.push({ index: i, time: b.time, side, model, entry, sl, tp, rr, rangeHigh: R.high, rangeLow: R.low, rangeTime: R.time, biasH1: bH1, biasH4: bH4 });
    }
  }

  // outcome of each signal on the following candles (SL first when both are inside one candle: conservative)
  for (const s of res.signals) {
    const buy = s.side === 'BUY';
    for (let q = s.index + 1; q < n; q++) {
      const c = bars[q];
      const hitSl = buy ? c.low <= s.sl : c.high >= s.sl;
      const hitTp = buy ? c.high >= s.tp : c.low <= s.tp;
      if (hitSl) { s.outcome = { result: 'sl', index: q }; break; }
      if (hitTp) { s.outcome = { result: 'tp', index: q }; break; }
    }
  }
  return res;
}

/**
 * Gold's weekly close (about Friday 21:00 UTC to Sunday 22:00 UTC). Some feeds still print flat candles then;
 * a "sweep" there is not a real trade.
 */
export function goldClosed(t: number): boolean {
  const d = new Date(t * 1000), day = d.getUTCDay(), h = d.getUTCHours();
  return day === 6 || (day === 5 && h >= 21) || (day === 0 && h < 22);
}

/** Range candle size used by "Auto": 1H for charts up to 5m, 4H above. */
export const autoRangeSec = (tfSec: number) => (tfSec <= 300 ? 3600 : 14400);
