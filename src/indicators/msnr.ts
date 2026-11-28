/**
 * AURUM MSNR FIBONACCI SNIPER — Market Structure + Support/Resistance with a Fibonacci 50 % target (XAUUSD).
 *
 * Levels (MSNR): support / resistance come from confirmed major swing points, by default on CLOSING prices (the
 * line-chart peaks and valleys MSNR traders mark), each widened into a zone of ± zoneAtr × ATR. A zone counts its
 * reactions (price enters it and closes back out on the right side). A support that is closed through becomes
 * resistance (and vice versa); a zone broken a second time is removed.
 *
 * BUY (SELL is the mirror):
 *  1. Price comes down into a support zone (test starts when a candle's low reaches the zone top from above).
 *  2. Rejection: a candle in the test with a long lower wick (≥ 45 % of its range) closing above the zone middle,
 *     or a bullish engulfing candle.
 *  3. Structure: within `testWindow` candles, a candle CLOSES above the last confirmed minor swing high
 *     (minor CHoCH when minor structure was bearish, otherwise BOS). That close is the entry.
 *  4. Fibonacci: the measured swing runs from the most recent confirmed major swing high that formed before the test
 *     and lies above the confirmation level (the origin of the drop into support) down to the test low.
 *       retracement — TP = test low + 50 % × (swing high − test low)
 *       projection  — TP = entry + 50 % × (swing high − test low)   (half the measured move, projected from entry)
 *     The TP must be above the entry and give reward : risk ≥ minRR, otherwise there is NO trade (no other level is
 *     substituted).
 *  5. SL below min(test low, zone bottom) − buffer, never closer than minSlAtr × ATR.
 *  Grade: A+ = strong zone (2+ reactions or flipped) + strong rejection + M15 trend + M5 structure agree;
 *         A = at least one of M15 / M5 agrees; B = neither (off by default).
 * Swings are confirmed swingLen / minorLen candles after they form; signals are on candle closes and never move.
 */
import type { Bar } from '../market/types';
import { atr as atrF } from './ta';
import { confirmedPivots, htfOnChart, trendSeries, type Grade, type Side, type TradeIdea } from './smcCore';

export type FibMethod = 'retracement' | 'projection';
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] as const;

export interface MsnrParams {
  chartSec: number;
  swingLen: number;
  minorLen: number;
  levelSource: 'close' | 'wick';
  zoneAtr: number;
  maxZones: number;
  testWindow: number;
  fibMethod: FibMethod;
  minRR: number;
  slBufAtr: number;
  minSlAtr: number;
  maxSlAtr: number;
  useM15: boolean;
  useM5: boolean;
  trendSec: number;
  structSec: number;
  htfSwing: number;
  grades: Record<Grade, boolean>;
}

export const DEFAULT_MSNR: Omit<MsnrParams, 'chartSec'> = {
  swingLen: 10, minorLen: 3, levelSource: 'close', zoneAtr: 0.3, maxZones: 10, testWindow: 20, fibMethod: 'retracement', minRR: 1.5,
  slBufAtr: 0.2, minSlAtr: 0.5, maxSlAtr: 4, useM15: true, useM5: true, trendSec: 900, structSec: 300, htfSwing: 3,
  grades: { 'A+': true, A: true, B: false },
};

export interface Zone { kind: 'support' | 'resistance'; price: number; top: number; bot: number; born: number; touches: number; flipped: boolean; inside: boolean }

export interface MsnrIdea extends TradeIdea {
  fib: { high: number; low: number; highIndex: number; lowIndex: number; method: FibMethod; tp50: number };
  zone: { kind: Zone['kind']; top: number; bot: number; touches: number; flipped: boolean };
  structure: 'BOS' | 'CHoCH';
}

export interface MsnrState {
  ideas: MsnrIdea[];
  zones: Zone[]; // at the last candle
  nearestSupport: number[]; nearestResistance: number[]; // zone middle per candle (NaN when none)
  breaks: { index: number; level: number; dir: 1 | -1; kind: 'BOS' | 'CHoCH' }[];
  entries: { index: number; kind: 'support' | 'resistance'; top: number; bot: number }[];
  m15: number[]; m5: number[]; minorDir: number[];
}

type Test = { zone: Zone; start: number; ext: number; reject: boolean; strong: boolean; conf: number; done: boolean };

export function msnrScan(bars: Bar[], p: MsnrParams): MsnrState {
  const n = bars.length;
  const st: MsnrState = { ideas: [], zones: [], nearestSupport: new Array(n).fill(NaN), nearestResistance: new Array(n).fill(NaN), breaks: [], entries: [], m15: [], m5: [], minorDir: new Array(n).fill(0) };
  if (n < 60) return st;
  const A = atrF(bars, 14);
  st.m15 = htfOnChart(bars, p.chartSec, p.trendSec, (b) => trendSeries(b, p.htfSwing));
  st.m5 = htfOnChart(bars, p.chartSec, p.structSec, (b) => trendSeries(b, p.htfSwing));
  const hiSrc = bars.map((b) => (p.levelSource === 'close' ? Math.max(b.open, b.close) : b.high));
  const loSrc = bars.map((b) => (p.levelSource === 'close' ? Math.min(b.open, b.close) : b.low));
  const majorH = new Map(confirmedPivots(hiSrc, p.swingLen, 'high').map((x) => [x.at, x]));
  const majorL = new Map(confirmedPivots(loSrc, p.swingLen, 'low').map((x) => [x.at, x]));
  // Fibonacci anchors use the real candle extremes
  const fibH = new Map(confirmedPivots(bars.map((b) => b.high), p.swingLen, 'high').map((x) => [x.at, x]));
  const fibL = new Map(confirmedPivots(bars.map((b) => b.low), p.swingLen, 'low').map((x) => [x.at, x]));
  const minorH = new Map(confirmedPivots(bars.map((b) => b.high), p.minorLen, 'high').map((x) => [x.at, x]));
  const minorL = new Map(confirmedPivots(bars.map((b) => b.low), p.minorLen, 'low').map((x) => [x.at, x]));

  const zones: Zone[] = [];
  const fibHs: { index: number; price: number }[] = [], fibLs: { index: number; price: number }[] = [];
  let mH = NaN, mHBroken = true, mL = NaN, mLBroken = true, minorDir = 0;
  let buyT: Test | null = null, sellT: Test | null = null;

  const addZone = (kind: Zone['kind'], price: number, i: number) => {
    const w = p.zoneAtr * A[i];
    if (!(w > 0)) return;
    // merge with an existing zone of the same kind that overlaps (keeps the older one, counts a reaction)
    const same = zones.find((z) => z.kind === kind && Math.abs(z.price - price) <= w);
    if (same) { same.touches++; return; }
    zones.push({ kind, price, top: price + w, bot: price - w, born: i, touches: 1, flipped: false, inside: false });
    const ofKind = zones.filter((z) => z.kind === kind);
    if (ofKind.length > p.maxZones) zones.splice(zones.indexOf(ofKind[0]), 1);
  };

  for (let i = 0; i < n; i++) {
    const b = bars[i], prev = bars[i - 1], atr = A[i];
    // new confirmed swings
    const hJ = majorH.get(i), lJ = majorL.get(i);
    if (hJ) addZone('resistance', hJ.price, i);
    if (lJ) addZone('support', lJ.price, i);
    const fh = fibH.get(i), fl = fibL.get(i);
    if (fh) { fibHs.push({ index: fh.index, price: fh.price }); if (fibHs.length > 30) fibHs.shift(); }
    if (fl) { fibLs.push({ index: fl.index, price: fl.price }); if (fibLs.length > 30) fibLs.shift(); }
    const mh = minorH.get(i), ml = minorL.get(i);
    if (mh) { mH = mh.price; mHBroken = false; }
    if (ml) { mL = ml.price; mLBroken = false; }

    // minor structure (close beyond confirmed minor swing)
    let bullBreak = false, bearBreak = false, bullChoch = false, bearChoch = false;
    if (Number.isFinite(mH) && !mHBroken && b.close > mH) { bullBreak = true; bullChoch = minorDir === -1; minorDir = 1; mHBroken = true; st.breaks.push({ index: i, level: mH, dir: 1, kind: bullChoch ? 'CHoCH' : 'BOS' }); }
    if (Number.isFinite(mL) && !mLBroken && b.close < mL) { bearBreak = true; bearChoch = minorDir === 1; minorDir = -1; mLBroken = true; st.breaks.push({ index: i, level: mL, dir: -1, kind: bearChoch ? 'CHoCH' : 'BOS' }); }
    st.minorDir[i] = minorDir;

    // zone maintenance: reactions, flips, removal
    for (let k = zones.length - 1; k >= 0; k--) {
      const z = zones[k];
      if (z.born === i) continue;
      const sup = z.kind === 'support';
      const broken = sup ? b.close < z.bot : b.close > z.top;
      if (broken) {
        if (z.flipped) { zones.splice(k, 1); continue; }
        z.kind = sup ? 'resistance' : 'support'; z.flipped = true; z.inside = false; z.touches = 1;
        continue;
      }
      const touching = sup ? b.low <= z.top : b.high >= z.bot;
      if (touching && !z.inside) z.inside = true;
      if (z.inside && (sup ? b.close > z.top : b.close < z.bot)) { z.inside = false; z.touches++; }
    }

    // ---- tests (price reaching a zone from the right side) ----
    if (prev && !buyT) {
      const z = zones.filter((x) => x.kind === 'support' && x.born < i && b.low <= x.top && prev.close > x.top && b.close >= x.bot).sort((a, c) => c.top - a.top)[0];
      if (z) { buyT = { zone: z, start: i, ext: b.low, reject: false, strong: false, conf: Number.isFinite(mH) && !mHBroken ? mH : NaN, done: false }; st.entries.push({ index: i, kind: 'support', top: z.top, bot: z.bot }); }
    }
    if (prev && !sellT) {
      const z = zones.filter((x) => x.kind === 'resistance' && x.born < i && b.high >= x.bot && prev.close < x.bot && b.close <= x.top).sort((a, c) => a.bot - c.bot)[0];
      if (z) { sellT = { zone: z, start: i, ext: b.high, reject: false, strong: false, conf: Number.isFinite(mL) && !mLBroken ? mL : NaN, done: false }; st.entries.push({ index: i, kind: 'resistance', top: z.top, bot: z.bot }); }
    }

    const rng = b.high - b.low, body = Math.abs(b.close - b.open);
    const lowerWick = Math.min(b.open, b.close) - b.low, upperWick = b.high - Math.max(b.open, b.close);
    const bullEngulf = !!prev && prev.close < prev.open && b.close > b.open && b.close >= prev.open && b.open <= prev.close;
    const bearEngulf = !!prev && prev.close > prev.open && b.close < b.open && b.close <= prev.open && b.open >= prev.close;

    const evalTest = (t: Test, side: Side) => {
      const buy = side === 'BUY', z = t.zone, dir = buy ? 1 : -1;
      if (buy ? b.close < z.bot : b.close > z.top) return false; // zone failed
      if (i - t.start > p.testWindow) return false; // took too long
      t.ext = buy ? Math.min(t.ext, b.low) : Math.max(t.ext, b.high);
      const mid = (z.top + z.bot) / 2;
      const wickRej = rng > 0 && (buy ? lowerWick / rng >= 0.45 && b.close > mid : upperWick / rng >= 0.45 && b.close < mid);
      const engulf = buy ? bullEngulf : bearEngulf;
      if (wickRej || engulf) { t.reject = true; if ((rng > 0 && (buy ? lowerWick : upperWick) / rng >= 0.6) || (engulf && body >= 0.8 * atr)) t.strong = true; }
      // the confirmation level is the last minor swing known when the test started; if none, use the next one
      if (!Number.isFinite(t.conf)) t.conf = buy ? (!mHBroken || bullBreak ? mH : NaN) : (!mLBroken || bearBreak ? mL : NaN);
      const confirmed = t.reject && Number.isFinite(t.conf) && (buy ? b.close > t.conf && b.close > z.top : b.close < t.conf && b.close < z.bot);
      if (!confirmed) return true;
      t.done = true;
      // Fibonacci measured swing
      // the leg's origin: the most recent confirmed major swing beyond the confirmation level, formed before the test
      const anchor = [...(buy ? fibHs : fibLs)].reverse().find((x) => x.index < t.start && (buy ? x.price > t.conf : x.price < t.conf));
      if (!anchor) return false;
      const hi = buy ? anchor.price : t.ext, lo = buy ? t.ext : anchor.price;
      const span = hi - lo;
      if (!(span > 0)) return false;
      const entry = b.close;
      const tp = p.fibMethod === 'retracement' ? (buy ? lo + 0.5 * span : hi - 0.5 * span) : entry + dir * 0.5 * span;
      const raw = buy ? Math.min(t.ext, z.bot) - p.slBufAtr * atr : Math.max(t.ext, z.top) + p.slBufAtr * atr;
      const sl = buy ? Math.min(raw, entry - p.minSlAtr * atr) : Math.max(raw, entry + p.minSlAtr * atr);
      const risk = Math.abs(entry - sl), reward = (tp - entry) * dir;
      if (!(risk > 0) || risk > p.maxSlAtr * atr || !(reward > 0) || reward / risk < p.minRR) return false;
      const strongZone = z.touches >= 2 || z.flipped;
      const m15ok = !p.useM15 || st.m15[i] === dir, m5ok = !p.useM5 || st.m5[i] === dir;
      const grade: Grade = strongZone && t.strong && m15ok && m5ok ? 'A+' : m15ok || m5ok ? 'A' : 'B';
      if (!p.grades[grade]) return false;
      const kind: 'BOS' | 'CHoCH' = (buy ? bullChoch : bearChoch) ? 'CHoCH' : 'BOS';
      st.ideas.push({
        index: i, side, grade, entry, sl, tps: [tp],
        why: `${z.flipped ? 'Flipped ' : ''}${z.kind} ${z.touches}× → ${t.strong ? 'strong ' : ''}rejection → close beyond minor swing → Fib 50% (${p.fibMethod})`,
        fib: { high: hi, low: lo, highIndex: buy ? anchor.index : t.start, lowIndex: buy ? t.start : anchor.index, method: p.fibMethod, tp50: tp },
        zone: { kind: z.kind, top: z.top, bot: z.bot, touches: z.touches, flipped: z.flipped },
        structure: kind,
      });
      return false;
    };
    if (buyT && !evalTest(buyT, 'BUY')) buyT = null;
    if (sellT && !evalTest(sellT, 'SELL')) sellT = null;

    // nearest zones for plotting
    let ns = NaN, nr = NaN;
    for (const z of zones) {
      if (z.kind === 'support' && z.price <= b.close && (!Number.isFinite(ns) || z.price > ns)) ns = z.price;
      if (z.kind === 'resistance' && z.price >= b.close && (!Number.isFinite(nr) || z.price < nr)) nr = z.price;
    }
    st.nearestSupport[i] = ns; st.nearestResistance[i] = nr;
  }
  st.zones = zones.map((z) => ({ ...z }));
  return st;
}
