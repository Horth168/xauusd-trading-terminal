import { describe, expect, it } from 'vitest';
import type { Bar } from '../market/types';
import { emptySignals } from '../indicators/types';
import { DEFAULT_CONFIG, computeStats, monthlyStats, runBacktest, type BacktestConfig, type CurvePoint, type Trade } from './engine';
import { outOfSample } from './validation';
import { rankRobustness, robustnessRow, sideBreakdown, splitIndex } from './analytics';

const mkTrade = (id: number, pnl: number, side: 'long' | 'short' = 'long', risk = 50, exitTime = 1704067200 + id * 86400): Trade => ({
  id, side, signalTime: exitTime - 7200, entryTime: exitTime - 3600, entryPrice: 2000, lots: 0.1, initialSl: 1995, tps: [], exitTime, exitPrice: 2000, exitReason: pnl > 0 ? 'TP' : 'SL',
  fills: [], grossPnl: pnl, commission: 0, pnl, rMultiple: pnl / risk, riskUsd: risk, bars: 2, mfe: 0, mae: 0, balanceAfter: 0,
});

describe('metrics on a hand-built trade list', () => {
  const pnls = [100, 50, -30, -20, -10, 60];
  let bal = 1000;
  const trades = pnls.map((p, i) => { const t = mkTrade(i + 1, p, i % 2 ? 'short' : 'long'); bal += p; t.balanceAfter = bal; return t; });
  const curve: CurvePoint[] = [{ time: 0, balance: 1000, equity: 1000 }, ...trades.map((t) => ({ time: t.exitTime, balance: t.balanceAfter, equity: t.balanceAfter }))];
  const s = computeStats(trades, curve, 1000);

  it('profit factor, gross profit/loss and net', () => {
    expect(s.grossProfit).toBe(210);
    expect(s.grossLoss).toBe(60);
    expect(s.netProfit).toBe(150);
    expect(s.profitFactor).toBeCloseTo(3.5);
    expect(s.finalBalance).toBe(1150);
  });

  it('expectancy, averages, largest win/loss and R', () => {
    expect(s.expectedPayoff).toBeCloseTo(25);
    expect(s.avgWin).toBeCloseTo(70);
    expect(s.avgLoss).toBeCloseTo(20);
    expect(s.largestWin).toBe(100);
    expect(s.largestLoss).toBe(-30);
    expect(s.winRate).toBeCloseTo(50);
    expect(s.avgR).toBeCloseTo(150 / 6 / 50);
  });

  it('drawdown (absolute and %)', () => {
    // peak 1150 → trough 1090
    expect(s.maxDrawdown).toBeCloseTo(60);
    expect(s.maxDrawdownPct).toBeCloseTo((60 / 1150) * 100);
  });

  it('consecutive wins and losses', () => {
    expect(s.maxConsecWins).toBe(2);
    expect(s.maxConsecLosses).toBe(3);
  });

  it('long vs short breakdown and monthly table', () => {
    const b = sideBreakdown(trades);
    expect(b.long.trades + b.short.trades).toBe(6);
    expect(b.long.net).toBe(100 - 30 - 10);
    expect(b.short.net).toBe(50 - 20 + 60);
    expect(b.short.profitFactor).toBeCloseTo(110 / 20);
    const m = monthlyStats(trades, 1000);
    expect(m.reduce((a, x) => a + x.pnl, 0)).toBe(150);
    expect(m.reduce((a, x) => a + x.trades, 0)).toBe(6);
  });

  it('profit factor is Infinity with no losses and 0 with no trades', () => {
    expect(computeStats([mkTrade(1, 10)], [], 1000).profitFactor).toBe(Infinity);
    expect(computeStats([], [], 1000).profitFactor).toBe(0);
  });
});

const flat = (n: number, px = 2000): Bar[] => Array.from({ length: n }, (_, i) => ({ time: 1704067200 + i * 900, open: px, high: px, low: px, close: px }));
const base = (p: Partial<BacktestConfig> = {}): BacktestConfig => ({
  ...DEFAULT_CONFIG, initialBalance: 10000, sizing: { mode: 'fixed', lots: 1 }, spread: 0, slippage: 0, commissionPerLot: 0,
  sl: { mode: 'points', value: 10, atrLength: 14 }, tp: { mode: 'points', levels: [{ value: 20, closePct: 100 }], atrLength: 14 }, exitOnSignal: true, ...p,
});

describe('trading costs', () => {
  const bars = flat(6);
  for (const side of ['long', 'short'] as const) {
    it(`${side}: spread, slippage and commission each reduce P&L by the exact amount`, () => {
      const s = emptySignals(bars.length);
      s[side][0] = true;
      s[side === 'long' ? 'exitLong' : 'exitShort'][2] = true; // exit at bar 3 open (market exit → slippage applies)
      const pnl = (p: Partial<BacktestConfig>) => runBacktest(bars, s, base(p)).trades[0].pnl;
      expect(pnl({})).toBeCloseTo(0);
      expect(pnl({ spread: 0.25 })).toBeCloseTo(-0.25 * 100);
      expect(pnl({ slippage: 0.05 })).toBeCloseTo(-0.1 * 100); // entry + exit
      expect(pnl({ commissionPerLot: 7 })).toBeCloseTo(-7);
      expect(pnl({ spread: 0.25, slippage: 0.05, commissionPerLot: 7 })).toBeCloseTo(-(0.35 * 100) - 7);
      expect(pnl({ commissionPerLot: 7, sizing: { mode: 'fixed', lots: 0.5 } })).toBeCloseTo(-3.5);
    });
  }

  it('contract size scales P&L (100 oz per lot by default)', () => {
    const b = flat(4);
    b[2] = { ...b[2], high: 2025, close: 2020 };
    const s = emptySignals(4);
    s.long[0] = true;
    expect(runBacktest(b, s, base()).trades[0].pnl).toBeCloseTo(20 * 100);
    expect(runBacktest(b, s, base({ contractSize: 10 })).trades[0].pnl).toBeCloseTo(20 * 10);
  });
});

describe('direction filter', () => {
  const bars = flat(30);
  const s = emptySignals(30);
  for (let i = 0; i < 28; i += 4) (i % 8 ? s.short : s.long)[i] = true;
  for (let i = 2; i < 28; i += 4) { s.exitLong[i] = true; s.exitShort[i] = true; }
  it('long only / short only / both', () => {
    const both = runBacktest(bars, s, base({ direction: 'both' })).trades;
    const longs = runBacktest(bars, s, base({ direction: 'long' })).trades;
    const shorts = runBacktest(bars, s, base({ direction: 'short' })).trades;
    expect(longs.length).toBeGreaterThan(0);
    expect(shorts.length).toBeGreaterThan(0);
    expect(longs.every((t) => t.side === 'long')).toBe(true);
    expect(shorts.every((t) => t.side === 'short')).toBe(true);
    expect(both.length).toBe(longs.length + shorts.length);
  });
});

describe('in-sample / out-of-sample split', () => {
  it('split index boundaries and clamping', () => {
    expect(splitIndex(100, 0.7)).toBe(70);
    expect(splitIndex(100, 0.8)).toBe(80);
    expect(splitIndex(100, 0.2)).toBe(50); // clamped to 50%
    expect(splitIndex(100, 0.99)).toBe(90); // clamped to 90%
    expect(splitIndex(100, NaN)).toBe(70);
  });

  it('IS and OOS cover the data without overlap', () => {
    const bars = flat(200);
    const s = emptySignals(200);
    for (let i = 0; i < 195; i += 10) { s.long[i] = true; s.exitLong[i + 5] = true; }
    const r = outOfSample(bars, s, base(), 0.7);
    expect(r.inSample.from).toBe(bars[0].time);
    expect(r.inSample.to).toBe(bars[139].time);
    expect(r.outSample.from).toBe(bars[140].time);
    expect(r.outSample.to).toBe(bars[199].time);
    expect(r.inSample.stats.totalTrades).toBe(14);
    expect(r.outSample.stats.totalTrades).toBe(6);
  });
});

describe('robustness ranking', () => {
  const st = (p: Partial<ReturnType<typeof computeStats>>) => ({ ...computeStats([], [], 1000), ...p });
  it('does not crown the highest return: few trades and a collapsing OOS rank below a steady strategy', () => {
    const months = (n: number, win: number) => Array.from({ length: n }, (_, i) => ({ month: `2025-${String(i + 1).padStart(2, '0')}`, pnl: i < win ? 10 : -5, trades: 5 }));
    const lucky = robustnessRow({ id: 'lucky', name: 'Lucky', stats: st({ totalTrades: 12, profitFactor: 4, maxDrawdownPct: 35, netProfit: 900, returnPct: 90 }), monthly: months(3, 1), inSample: st({ totalTrades: 9, profitFactor: 6, expectedPayoff: 100 }), outSample: st({ totalTrades: 3, profitFactor: 0.5, expectedPayoff: -20 }) });
    const steady = robustnessRow({ id: 'steady', name: 'Steady', stats: st({ totalTrades: 120, profitFactor: 1.4, maxDrawdownPct: 9, netProfit: 150, returnPct: 15 }), monthly: months(6, 4), inSample: st({ totalTrades: 84, profitFactor: 1.45, expectedPayoff: 1.3 }), outSample: st({ totalTrades: 36, profitFactor: 1.3, expectedPayoff: 1.0 }) });
    expect(lucky.weak).toBe(true);
    expect(lucky.oosDegradation).toBeCloseTo(120);
    expect(steady.oosDegradation).toBeCloseTo(((1.3 - 1.0) / 1.3) * 100);
    expect(rankRobustness([lucky, steady]).map((r) => r.id)).toEqual(['steady', 'lucky']);
  });
});
