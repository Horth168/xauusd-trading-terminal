/**
 * Smart Money Concepts from OHLC only: fair value gaps, order blocks, displacement, premium/discount.
 * These are price-pattern definitions — no order-flow or institutional data is implied or invented.
 */
import type { Bar } from '../market/types';
import { findSwings } from './structure';
import type { DealingRange, Inducement, StructureEvent, Swing, Zone } from './types';

/** Displacement = candle body at least `mult` × ATR. */
export function isDisplacement(bar: Bar, atrAt: number, mult = 1.2): 'bullish' | 'bearish' | null {
  const body = bar.close - bar.open;
  if (!(atrAt > 0) || Math.abs(body) < mult * atrAt) return null;
  return body > 0 ? 'bullish' : 'bearish';
}

/** Three-candle imbalance: bullish if low[k] > high[k-2]; bearish if high[k] < low[k-2]. */
export function fairValueGaps(bars: Bar[], atrArr: number[], minAtr = 0.1, recent = 60): Zone[] {
  const out: Zone[] = [];
  const start = Math.max(2, bars.length - recent);
  for (let k = start; k < bars.length; k++) {
    const a = bars[k - 2], c = bars[k];
    const minGap = (atrArr[k] || 0) * minAtr;
    if (c.low > a.high && c.low - a.high >= minGap) {
      const z: Zone = { kind: 'FVG', direction: 'bullish', top: c.low, bottom: a.high, time: bars[k - 1].time, index: k - 1, mitigated: false };
      z.mitigated = bars.slice(k + 1).some((b) => b.low <= z.bottom);
      out.push(z);
    } else if (c.high < a.low && a.low - c.high >= minGap) {
      const z: Zone = { kind: 'FVG', direction: 'bearish', top: a.low, bottom: c.high, time: bars[k - 1].time, index: k - 1, mitigated: false };
      z.mitigated = bars.slice(k + 1).some((b) => b.high >= z.top);
      out.push(z);
    }
  }
  return out;
}

/** Order block = last opposite-colour candle before the move that broke structure. Invalidated by a close through it. */
export function orderBlocks(bars: Bar[], events: StructureEvent[], maxBack = 10): Zone[] {
  const out: Zone[] = [];
  for (const e of events.slice(-6)) {
    for (let j = e.index - 1; j >= Math.max(0, e.index - maxBack); j--) {
      const b = bars[j];
      const opposite = e.direction === 'bullish' ? b.close < b.open : b.close > b.open;
      if (!opposite) continue;
      const z: Zone = { kind: 'OB', direction: e.direction, top: b.high, bottom: b.low, time: b.time, index: j, mitigated: false };
      const later = bars.slice(e.index + 1);
      z.mitigated = e.direction === 'bullish' ? later.some((x) => x.close < z.bottom) : later.some((x) => x.close > z.top);
      out.push(z);
      break;
    }
  }
  return out;
}

/** Position of price inside the latest dealing range (last confirmed swing high & low). */
export function premiumDiscount(swings: Swing[], price: number): { zone: 'premium' | 'discount' | 'equilibrium' | 'unknown'; high: number; low: number; pct: number } {
  const hi = [...swings].reverse().find((s) => s.kind === 'high');
  const lo = [...swings].reverse().find((s) => s.kind === 'low');
  if (!hi || !lo || hi.price <= lo.price) return { zone: 'unknown', high: NaN, low: NaN, pct: NaN };
  const pct = (price - lo.price) / (hi.price - lo.price);
  return { zone: pct > 0.55 ? 'premium' : pct < 0.45 ? 'discount' : 'equilibrium', high: hi.price, low: lo.price, pct };
}

/** Dealing range with its equilibrium (50 %) — same definition as premiumDiscount(). */
export function dealingRange(swings: Swing[], price: number): DealingRange {
  const pd = premiumDiscount(swings, price);
  return { high: pd.high, low: pd.low, equilibrium: Number.isFinite(pd.high) ? (pd.high + pd.low) / 2 : NaN, pct: pd.pct, zone: pd.zone };
}

/**
 * Supply / demand: a base of 1–3 small-bodied candles (each body ≤ 0.5 ATR) immediately followed by a displacement
 * candle (body ≥ 1.2 ATR). Demand = base before a bullish displacement, supply = before a bearish one.
 * Zone = base high..low. Mitigated once a later candle CLOSES through the far edge (below demand / above supply).
 */
export function supplyDemand(bars: Bar[], atrArr: number[], recent = 80): Zone[] {
  const out: Zone[] = [];
  const start = Math.max(1, bars.length - recent);
  for (let k = start; k < bars.length; k++) {
    const dir = isDisplacement(bars[k], atrArr[k]);
    if (!dir) continue;
    let j = k - 1, count = 0;
    while (j >= 0 && count < 3 && atrArr[j] > 0 && Math.abs(bars[j].close - bars[j].open) <= 0.5 * atrArr[j]) { j--; count++; }
    if (!count) continue;
    const base = bars.slice(j + 1, k);
    const top = Math.max(...base.map((b) => b.high)), bottom = Math.min(...base.map((b) => b.low));
    const bullish = dir === 'bullish';
    const later = bars.slice(k + 1);
    out.push({ kind: 'SD', direction: dir, top, bottom, time: base[0].time, index: j + 1, mitigated: bullish ? later.some((x) => x.close < bottom) : later.some((x) => x.close > top) });
  }
  return out;
}

/** Inducement per the definition on the `Inducement` type. Uses only candles that are already closed. */
export function inducement(bars: Bar[], events: StructureEvent[], swings: Swing[]): Inducement | null {
  const e = events[events.length - 1];
  if (!e) return null;
  const bull = e.direction === 'bullish';
  const prot = [...swings].reverse().find((s) => s.kind === (bull ? 'low' : 'high') && s.index < e.index);
  if (!prot) return null;
  const internal = findSwings(bars, 1).filter((s) => s.kind === (bull ? 'low' : 'high') && s.index > e.index && (bull ? s.price > prot.price : s.price < prot.price));
  const idm = internal[internal.length - 1];
  if (!idm) return null;
  let sweptIndex: number | null = null;
  for (let k = idm.index + 2; k < bars.length; k++) if (bull ? bars[k].low < idm.price : bars[k].high > idm.price) { sweptIndex = k; break; }
  return { direction: e.direction, price: idm.price, index: idm.index, time: idm.time, protectedLevel: prot.price, swept: sweptIndex != null, sweptIndex };
}

/** Is the latest close inside (retesting) a zone? */
export function inZone(price: number, z: { top: number; bottom: number }, pad = 0) {
  return price <= z.top + pad && price >= z.bottom - pad;
}
