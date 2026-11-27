/**
 * Per-trade P&L maths for the manual trading journal. Pure functions only (unit tested in calc.test.ts).
 *
 * Sign conventions (kept compatible with records saved by earlier versions):
 * - `pnl`        GROSS P&L in USD, before any costs. Positive = profit.
 * - `commission`, `swap`, `otherFees`  are COSTS: a positive number is a charge that reduces net P&L,
 *   a negative number is a credit/rebate (e.g. a positive overnight swap paid to you is entered as −1.20).
 * - `fees`       the total cost = commission + swap + otherFees (legacy records only have `fees`).
 * - net P&L      = pnl − fees.
 *
 * Gross P&L is auto-calculated as (exit − entry) × lots × contractSize for a BUY and the negative for a SELL,
 * unless the trade carries `pnlOverride: true` (the user typed the broker's actual result).
 */

export type Side = 'buy' | 'sell';

export const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export interface GrossInput {
  side?: Side;
  entry?: number | null;
  exit?: number | null;
  lots?: number | null;
  contractSize?: number | null;
}

/** Gross P&L from prices, or null when not enough information. */
export function grossPnl({ side, entry, exit, lots, contractSize }: GrossInput): number | null {
  if (!side || !fin(entry) || !fin(exit) || !fin(lots) || !fin(contractSize) || lots <= 0 || contractSize <= 0) return null;
  const dir = side === 'buy' ? 1 : -1;
  return round2((exit - entry) * dir * lots * contractSize);
}

export interface CostInput {
  commission?: number | null;
  swap?: number | null;
  otherFees?: number | null;
  /** legacy combined cost, used only when no breakdown is present */
  fees?: number | null;
}

export const hasCostBreakdown = (c: CostInput) => fin(c.commission) || fin(c.swap) || fin(c.otherFees);

/** Total trading cost (positive = charge). */
export function tradeCosts(c: CostInput): number {
  if (hasCostBreakdown(c)) return round2((fin(c.commission) ? c.commission : 0) + (fin(c.swap) ? c.swap : 0) + (fin(c.otherFees) ? c.otherFees : 0));
  return fin(c.fees) ? c.fees : 0;
}

export interface PnlInput extends GrossInput, CostInput {
  pnl?: number | null;
  pnlOverride?: boolean;
}

export interface ResolvedPnl {
  /** value saved as `pnl` (gross) — null if it can't be determined yet */
  pnl: number | null;
  /** value saved as `fees` */
  fees: number;
  net: number | null;
  /** price-based gross, for showing "calculated" next to an override */
  calculated: number | null;
  /** true when the saved gross comes from the user, not from prices */
  manual: boolean;
}

export function resolvePnl(t: PnlInput): ResolvedPnl {
  const calculated = grossPnl(t);
  const fees = tradeCosts(t);
  const manual = Boolean(t.pnlOverride) || calculated == null;
  const pnl = manual ? (fin(t.pnl) ? t.pnl : null) : calculated;
  return { pnl, fees, net: pnl == null ? null : round2(pnl - fees), calculated, manual };
}

/** Gross that yields a given net (used when the user types the broker's net result directly). */
export const grossFromNet = (net: number, costs: CostInput) => round2(net + tradeCosts(costs));

/**
 * Decides whether an existing record (possibly saved before `pnlOverride` existed) should be edited in override mode:
 * legacy records keep their stored P&L unless it matches the price calculation.
 */
export function inferOverride(t: PnlInput): boolean {
  if (typeof t.pnlOverride === 'boolean') return t.pnlOverride;
  if (!fin(t.pnl)) return false;
  const c = grossPnl(t);
  return c == null || Math.abs(c - t.pnl) > 0.005;
}

/** Realized R multiple: price move in the trade's favour ÷ initial risk (|entry − SL|). Null without a usable SL. */
export function realizedR(t: { side: Side; entry: number; exit: number; sl?: number | null }): number | null {
  if (!fin(t.sl) || !fin(t.entry) || !fin(t.exit)) return null;
  const risk = Math.abs(t.entry - t.sl);
  if (!(risk > 0)) return null;
  return ((t.exit - t.entry) * (t.side === 'buy' ? 1 : -1)) / risk;
}

/** Planned reward:risk from TP and SL distances. Null without both. */
export function plannedRR(t: { entry: number; sl?: number | null; tp?: number | null }): number | null {
  if (!fin(t.sl) || !fin(t.tp) || !fin(t.entry)) return null;
  const risk = Math.abs(t.entry - t.sl);
  return risk > 0 ? Math.abs(t.tp - t.entry) / risk : null;
}

// ---------------------------------------------------------------- times

const validHm = (hm: string | undefined) => (hm && /^\d{2}:\d{2}$/.test(hm) ? hm : null);
const nextDay = (key: string) => new Date(Date.parse(`${key}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

/**
 * Builds unix open/close times from a local trade date (YYYY-MM-DD) and optional HH:MM entry/exit times.
 * `fromLocal` converts a local 'YYYY-MM-DDTHH:MM' in the user's timezone to unix seconds (lib/time fromLocalInput).
 * If the exit time is earlier than the entry time the trade is assumed to close on the next day.
 * Without an exit time the close time equals the entry time (or local noon when neither is given).
 */
export function composeTradeTimes(dateKey: string, entryHm: string | undefined, exitHm: string | undefined, fromLocal: (v: string) => number): { openTime?: number; date: number } {
  const e = validHm(entryHm), x = validHm(exitHm);
  const openTime = e ? fromLocal(`${dateKey}T${e}`) : undefined;
  let date: number;
  if (x) date = fromLocal(`${e && x < e ? nextDay(dateKey) : dateKey}T${x}`);
  else date = openTime ?? fromLocal(`${dateKey}T12:00`);
  return { openTime, date };
}
