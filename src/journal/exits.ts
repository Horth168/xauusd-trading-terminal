/**
 * How a trade ended: take-profit, stop-loss, stop-out or closed by hand.
 * MT5 reports tag the closing deal ("[tp …]", "[sl …]", "[so …]") — that is stored on import and always wins.
 * For trades without a tag (typed by hand, screenshots, CSV) the exit price is compared with the trade's own TP/SL.
 */
import { periodRange, type JournalTrade, type Period } from './stats';
import { dayKey } from '../lib/time';

export type ExitReason = 'tp' | 'sl' | 'so' | 'manual';

/**
 * Price tolerance for "closed at the level" when the broker did not tag the close: about one spread (0.01 % of price,
 * gold ≈ $0.36). Some brokers fill stops slightly before the chart level because they trigger on bid/ask.
 */
const tol = (price: number) => Math.max(0.011, Math.abs(price) * 1e-4);

export function exitReasonOf(t: Pick<JournalTrade, 'side' | 'exit' | 'sl' | 'tp'> & { exitReason?: ExitReason }): ExitReason | null {
  if (t.exitReason) return t.exitReason;
  const { side, exit, sl, tp } = t;
  if (exit == null || !Number.isFinite(exit)) return null;
  const buy = side === 'buy';
  // A stop can only fill at or beyond its level (slippage), never before it.
  if (sl != null && sl > 0 && (buy ? exit <= sl + tol(sl) : exit >= sl - tol(sl))) return 'sl';
  if (tp != null && tp > 0 && (buy ? exit >= tp - tol(tp) : exit <= tp + tol(tp))) return 'tp';
  return null;
}

export interface ExitStats { tp: number; sl: number; so: number; other: number; total: number; /** TP ÷ (TP + SL), % — null when neither happened */ tpRate: number | null }

export function exitStats(trades: Pick<JournalTrade, 'side' | 'exit' | 'sl' | 'tp' | 'exitReason'>[]): ExitStats {
  const s: ExitStats = { tp: 0, sl: 0, so: 0, other: 0, total: trades.length, tpRate: null };
  for (const t of trades) {
    const r = exitReasonOf(t);
    if (r === 'tp') s.tp++; else if (r === 'sl') s.sl++; else if (r === 'so') s.so++; else s.other++;
  }
  s.tpRate = s.tp + s.sl ? (s.tp / (s.tp + s.sl)) * 100 : null;
  return s;
}

export interface MonthExits extends ExitStats {
  month: string; // YYYY-MM (user's timezone, by close time)
  /** change vs the previous month in this list (null for the first month) */
  dTp: number | null; dSl: number | null; dTpRate: number | null;
}

/** TP / SL hits per calendar month (by close date in the user's timezone), oldest first, with month-over-month change. */
export function monthlyExits(trades: JournalTrade[], tz: string): MonthExits[] {
  const by = new Map<string, JournalTrade[]>();
  for (const t of trades) { const m = dayKey(t.date, tz).slice(0, 7); by.set(m, [...(by.get(m) ?? []), t]); }
  const months = [...by.keys()].sort();
  const out: MonthExits[] = [];
  for (const m of months) {
    const s = exitStats(by.get(m)!);
    const prev = out[out.length - 1];
    out.push({ ...s, month: m, dTp: prev ? s.tp - prev.tp : null, dSl: prev ? s.sl - prev.sl : null, dTpRate: prev && prev.tpRate != null && s.tpRate != null ? s.tpRate - prev.tpRate : null });
  }
  return out;
}

/**
 * The period to compare against: the month before for a month view, the day/week before for day/week views,
 * the same length immediately before for anything else. Null for "all time".
 */
export function previousRange(period: Period, from: number, to: number, tz: string): { range: [number, number]; label: string } | null {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from <= 0) return null;
  const before = from - 1;
  switch (period) {
    case 'thisMonth': case 'lastMonth': return { range: periodRange('thisMonth', tz, before), label: 'last month' };
    case 'today': case 'yesterday': return { range: periodRange('today', tz, before), label: 'the day before' };
    case 'thisWeek': case 'lastWeek': return { range: periodRange('thisWeek', tz, before), label: 'the week before' };
    case 'all': return null;
    default: return { range: [from - (to - from), from], label: 'the period before' };
  }
}
