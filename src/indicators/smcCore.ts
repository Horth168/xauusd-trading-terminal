/**
 * Shared building blocks for the AURUM gold engines (AI Sniper, MSNR Fibonacci Sniper):
 * confirmed swing points, non-repainting higher-timeframe trend, trading sessions and an honest trade simulator.
 * Everything here uses only candles that had closed at the moment of evaluation.
 */
import type { Bar } from '../market/types';
import { ema } from './ta';
import { aggregate } from './crt';

export type Side = 'BUY' | 'SELL';
export type Grade = 'A+' | 'A' | 'B';

/** Chart candle size in seconds (most common gap between the last ~200 candles). */
export function barSeconds(bars: Bar[]): number {
  const count = new Map<number, number>();
  for (let i = Math.max(1, bars.length - 200); i < bars.length; i++) { const d = bars[i].time - bars[i - 1].time; if (d > 0) count.set(d, (count.get(d) ?? 0) + 1); }
  let best = 60, c = 0;
  for (const [d, k] of count) if (k > c) { best = d; c = k; }
  return best;
}

/**
 * Confirmed pivots: a pivot high at bar j is known only at bar j + len (len candles later), like TradingView's
 * ta.pivothigh(len, len). `foundAt[i]` lists the pivot that became known on bar i. Highest strictly above the left
 * side and not below anything on the right side.
 */
export function confirmedPivots(src: number[], len: number, kind: 'high' | 'low'): { at: number; index: number; price: number }[] {
  const out: { at: number; index: number; price: number }[] = [];
  for (let j = len; j + len < src.length; j++) {
    const v = src[j];
    let ok = true;
    for (let k = 1; k <= len && ok; k++) {
      const l = src[j - k], r = src[j + k];
      ok = kind === 'high' ? v > l && v >= r : v < l && v <= r;
    }
    if (ok) out.push({ at: j + len, index: j, price: v });
  }
  return out;
}

/**
 * Trend of a candle series: structure direction (close beyond the last confirmed swing high/low) agreeing with
 * EMA 50/200. 1 bullish, −1 bearish, 0 neutral. Value at index k uses candles up to k only.
 */
export function trendSeries(bars: Bar[], swingLen: number): number[] {
  const n = bars.length;
  const c = bars.map((b) => b.close);
  const e50 = ema(c, 50), e200 = ema(c, 200);
  const ph = new Map(confirmedPivots(bars.map((b) => b.high), swingLen, 'high').map((p) => [p.at, p.price]));
  const pl = new Map(confirmedPivots(bars.map((b) => b.low), swingLen, 'low').map((p) => [p.at, p.price]));
  let sh = NaN, sl = NaN, dir = 0;
  const out = new Array<number>(n).fill(0);
  for (let k = 0; k < n; k++) {
    if (ph.has(k)) sh = ph.get(k)!;
    if (pl.has(k)) sl = pl.get(k)!;
    if (Number.isFinite(sh) && c[k] > sh) { dir = 1; sh = NaN; }
    if (Number.isFinite(sl) && c[k] < sl) { dir = -1; sl = NaN; }
    const ed = Number.isFinite(e200[k]) ? (c[k] > e50[k] && e50[k] > e200[k] ? 1 : c[k] < e50[k] && e50[k] < e200[k] ? -1 : 0) : 0;
    out[k] = dir === 1 && ed >= 0 ? 1 : dir === -1 && ed <= 0 ? -1 : 0;
  }
  return out;
}

/** Short-term momentum of a candle series: close vs a rising/falling EMA 20 with RSI 14 on the same side of 50. */
export function momentumSeries(bars: Bar[]): number[] {
  const c = bars.map((b) => b.close);
  const e = ema(c, 20);
  const r = rsiSeries(c, 14);
  return c.map((x, k) => (k < 1 ? 0 : x > e[k] && r[k] > 50 && e[k] > e[k - 1] ? 1 : x < e[k] && r[k] < 50 && e[k] < e[k - 1] ? -1 : 0));
}

function rsiSeries(c: number[], len: number): number[] {
  const out = new Array<number>(c.length).fill(NaN);
  let up = 0, dn = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    const u = Math.max(d, 0), w = Math.max(-d, 0);
    if (i <= len) { up += u / len; dn += w / len; if (i < len) continue; }
    else { up = (up * (len - 1) + u) / len; dn = (dn * (len - 1) + w) / len; }
    out[i] = dn === 0 ? 100 : 100 - 100 / (1 + up / dn);
  }
  return out;
}

/**
 * Map a higher-timeframe series onto chart candles without look-ahead: each chart candle sees the value of the
 * last HTF candle that had fully closed when the chart candle closed (TradingView request.security with
 * lookahead_off + confirmed-bar indexing gives the same). When the HTF is not higher than the chart, the series is
 * computed on the chart candles directly.
 */
export function htfOnChart(bars: Bar[], chartSec: number, htfSec: number, calc: (b: Bar[]) => number[]): number[] {
  if (htfSec <= chartSec) return calc(bars);
  const htf = aggregate(bars, htfSec);
  const v = calc(htf);
  const out = new Array<number>(bars.length).fill(0);
  let k = -1;
  for (let i = 0; i < bars.length; i++) {
    const closeT = bars[i].time + chartSec;
    while (k + 1 < htf.length && htf[k + 1].time + htfSec <= closeT) k++;
    out[i] = k >= 0 ? v[k] : 0;
  }
  return out;
}

/** Sessions in Cambodia time (UTC+7) by default: [start, end) minutes of the local day; end < start wraps midnight. */
export interface SessionDef { id: 'asia' | 'london' | 'newyork' | 'overlap'; label: string; from: number; to: number }
export const SESSIONS_UTC7: SessionDef[] = [
  { id: 'asia', label: 'Asia', from: 7 * 60, to: 15 * 60 },
  { id: 'london', label: 'London', from: 14 * 60, to: 23 * 60 },
  { id: 'newyork', label: 'New York', from: 19 * 60, to: 4 * 60 },
  { id: 'overlap', label: 'London/NY overlap', from: 19 * 60, to: 23 * 60 },
];
export function inSession(t: number, s: SessionDef, tzOffsetH = 7): boolean {
  const m = (((Math.floor(t / 60) + tzOffsetH * 60) % 1440) + 1440) % 1440;
  return s.from <= s.to ? m >= s.from && m < s.to : m >= s.from || m < s.to;
}

// ───────────────────────────── trade simulation ─────────────────────────────

export interface TradeIdea {
  index: number; // candle whose close confirmed the signal (entry = that close)
  side: Side;
  grade: Grade;
  entry: number;
  sl: number;
  /** take-profit levels, nearest first */
  tps: number[];
  /** short reason, e.g. "Asian low sweep → CHoCH → FVG" */
  why: string;
}

export interface SimTrade extends TradeIdea {
  risk: number;
  /** index of the TP the trade is judged on */
  target: number;
  targetR: number;
  result: 'win' | 'loss' | 'open';
  exitIndex: number | null;
  /** net R after costs (closed trades) */
  r: number | null;
  /** how many TPs were reached before the stop (within the tracking window) */
  tpsHit: number;
  slHit: boolean;
}

export interface SimStats {
  buys: number; sells: number; closed: number; wins: number; losses: number; open: number;
  winRate: number | null;
  /** per TP level: % of closed trades that reached it before the stop */
  tpRates: (number | null)[];
  slRate: number | null;
  avgPlannedRR: number | null;
  profitFactor: number | null;
  netR: number;
  expectancy: number | null;
  maxConsecLosses: number;
}

/**
 * One trade at a time: an idea is taken only when no earlier trade is still unresolved. A trade resolves when its
 * target TP or its stop is reached; after that the price is still followed (for TP-level statistics) until the stop,
 * the last TP or the next trade. Conservative candle handling: if the stop is touched in a candle, any TP touched in
 * that same candle is ignored (the order inside a candle is unknown). Costs (spread + commission + slippage, in
 * price) are subtracted from every closed trade's R.
 */
export function simulate(bars: Bar[], ideas: TradeIdea[], opts: { target: number; costPts: number }): { trades: SimTrade[]; stats: SimStats } {
  const sorted = [...ideas].sort((a, b) => a.index - b.index);
  const trades: SimTrade[] = [];
  let freeFrom = 0;
  const firstHits: { tp: number[]; sl: number }[] = [];
  for (const id of sorted) {
    if (id.index < freeFrom) continue;
    const buy = id.side === 'BUY';
    const risk = Math.abs(id.entry - id.sl);
    if (!(risk > 0) || !id.tps.length) continue;
    const target = Math.min(opts.target, id.tps.length - 1);
    const tp = id.tps.map(() => Infinity);
    let sl = Infinity;
    for (let q = id.index + 1; q < bars.length; q++) {
      const b = bars[q];
      if (buy ? b.low <= id.sl : b.high >= id.sl) { sl = q; break; }
      id.tps.forEach((p, k) => { if (tp[k] === Infinity && (buy ? b.high >= p : b.low <= p)) tp[k] = q; });
      if (tp[id.tps.length - 1] !== Infinity) break;
    }
    const win = tp[target] < sl;
    const resolvedAt = win ? tp[target] : sl;
    const targetR = Math.abs(id.tps[target] - id.entry) / risk;
    const cost = opts.costPts / risk;
    trades.push({ ...id, risk, target, targetR, result: win ? 'win' : sl !== Infinity ? 'loss' : 'open', exitIndex: Number.isFinite(resolvedAt) ? resolvedAt : null, r: win ? targetR - cost : sl !== Infinity ? -1 - cost : null, tpsHit: 0, slHit: false });
    firstHits.push({ tp, sl });
    freeFrom = Number.isFinite(resolvedAt) ? resolvedAt : Infinity;
  }
  // tracking window ends at the stop, the last TP, or when the next trade opens
  trades.forEach((t, k) => {
    const cut = k + 1 < trades.length ? trades[k + 1].index : Infinity;
    const h = firstHits[k];
    t.tpsHit = h.tp.filter((x) => x <= cut && x < h.sl).length;
    t.slHit = h.sl <= cut;
  });

  const closed = trades.filter((t) => t.result !== 'open');
  const wins = closed.filter((t) => t.result === 'win').length;
  let pos = 0, neg = 0, net = 0, streak = 0, maxStreak = 0;
  for (const t of closed) {
    const r = t.r!;
    net += r;
    if (r >= 0) pos += r; else neg -= r;
    if (t.result === 'loss') { streak++; maxStreak = Math.max(maxStreak, streak); } else streak = 0;
  }
  const levels = Math.max(0, ...trades.map((t) => t.tps.length));
  const pct = (a: number, b: number) => (b ? (a / b) * 100 : null);
  return {
    trades,
    stats: {
      buys: trades.filter((t) => t.side === 'BUY').length, sells: trades.filter((t) => t.side === 'SELL').length,
      closed: closed.length, wins, losses: closed.length - wins, open: trades.length - closed.length,
      winRate: pct(wins, closed.length),
      tpRates: Array.from({ length: levels }, (_, k) => pct(closed.filter((t) => t.tpsHit > k).length, closed.length)),
      slRate: pct(closed.filter((t) => t.slHit).length, closed.length),
      avgPlannedRR: closed.length ? closed.reduce((a, t) => a + t.targetR, 0) / closed.length : null,
      profitFactor: neg > 0 ? pos / neg : pos > 0 ? Infinity : null,
      netR: net, expectancy: closed.length ? net / closed.length : null, maxConsecLosses: maxStreak,
    },
  };
}
