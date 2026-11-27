/**
 * Post-processing of real backtest results: long/short breakdown, in-sample/out-of-sample split boundaries and a
 * robustness view. Robustness deliberately ignores net return when ranking — a high return with few trades,
 * deep drawdown or a collapsing out-of-sample period is not a robust strategy.
 */
import type { Stats, Trade } from './engine';

export interface SideStats { trades: number; wins: number; losses: number; winRate: number; net: number; grossProfit: number; grossLoss: number; profitFactor: number; avgR: number; expectancy: number }

export function sideStats(trades: Trade[]): SideStats {
  const wins = trades.filter((t) => t.pnl > 0), losses = trades.filter((t) => t.pnl < 0);
  const gp = wins.reduce((a, t) => a + t.pnl, 0), gl = -losses.reduce((a, t) => a + t.pnl, 0);
  const rs = trades.map((t) => t.rMultiple).filter(Number.isFinite);
  return {
    trades: trades.length, wins: wins.length, losses: losses.length, winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
    net: gp - gl, grossProfit: gp, grossLoss: gl, profitFactor: gl ? gp / gl : gp > 0 ? Infinity : 0,
    avgR: rs.length ? rs.reduce((a, r) => a + r, 0) / rs.length : NaN, expectancy: trades.length ? (gp - gl) / trades.length : 0,
  };
}

export function sideBreakdown(trades: Trade[]): { long: SideStats; short: SideStats } {
  return { long: sideStats(trades.filter((t) => t.side === 'long')), short: sideStats(trades.filter((t) => t.side === 'short')) };
}

/** Index of the first out-of-sample bar for a split ratio (clamped to 0.5–0.9 so both parts have data). */
export function splitIndex(n: number, ratio: number): number {
  const r = Math.min(0.9, Math.max(0.5, Number.isFinite(ratio) ? ratio : 0.7));
  return Math.max(1, Math.min(n - 1, Math.floor(n * r)));
}

export const MIN_TRADES = 30;

export interface RobustnessInput { id: string; name: string; stats: Stats; monthly: { month: string; pnl: number; trades: number }[]; inSample: Stats; outSample: Stats }

export interface RobustnessRow {
  id: string; name: string;
  trades: number; weak: boolean; profitFactor: number; maxDrawdownPct: number;
  months: number; profitableMonths: number; monthlyConsistency: number; // % of active months with profit
  isPf: number; oosPf: number; isExpectancy: number; oosExpectancy: number;
  /** % drop of expectancy per trade from in-sample to out-of-sample (positive = worse OOS). NaN if undefined. */
  oosDegradation: number;
  checks: { label: string; pass: boolean }[];
  score: number; // checks passed
  netProfit: number; returnPct: number; // shown, never used for ranking
}

const finitePf = (pf: number) => (Number.isFinite(pf) ? pf : pf > 0 ? 99 : 0);

export function robustnessRow(x: RobustnessInput): RobustnessRow {
  const active = x.monthly.filter((m) => m.trades > 0);
  const prof = active.filter((m) => m.pnl > 0).length;
  const consistency = active.length ? (prof / active.length) * 100 : 0;
  const isE = x.inSample.expectedPayoff, osE = x.outSample.expectedPayoff;
  const degradation = isE > 0 ? ((isE - osE) / isE) * 100 : NaN;
  const weak = x.stats.totalTrades < MIN_TRADES;
  const checks = [
    { label: `≥ ${MIN_TRADES} trades`, pass: !weak },
    { label: 'Profit factor ≥ 1.2', pass: finitePf(x.stats.profitFactor) >= 1.2 },
    { label: 'Max drawdown ≤ 20%', pass: x.stats.maxDrawdownPct <= 20 },
    { label: '≥ 55% profitable months', pass: active.length >= 2 && consistency >= 55 },
    { label: 'Out-of-sample PF > 1', pass: x.outSample.totalTrades > 0 && finitePf(x.outSample.profitFactor) > 1 },
    { label: 'OOS expectancy keeps ≥ 50% of in-sample', pass: isE > 0 && osE > 0 && osE >= isE * 0.5 },
  ];
  return {
    id: x.id, name: x.name, trades: x.stats.totalTrades, weak, profitFactor: x.stats.profitFactor, maxDrawdownPct: x.stats.maxDrawdownPct,
    months: active.length, profitableMonths: prof, monthlyConsistency: consistency,
    isPf: x.inSample.profitFactor, oosPf: x.outSample.profitFactor, isExpectancy: isE, oosExpectancy: osE, oosDegradation: degradation,
    checks, score: checks.filter((c) => c.pass).length, netProfit: x.stats.netProfit, returnPct: x.stats.returnPct,
  };
}

/** Rank by robustness checks passed, then OOS profit factor, then lower drawdown. Net profit is never a criterion. */
export function rankRobustness(rows: RobustnessRow[]): RobustnessRow[] {
  return [...rows].sort((a, b) => b.score - a.score || finitePf(b.oosPf) - finitePf(a.oosPf) || a.maxDrawdownPct - b.maxDrawdownPct);
}
