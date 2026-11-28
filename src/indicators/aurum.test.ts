import { describe, expect, it } from 'vitest';
import type { Bar } from '../market/types';
import { confirmedPivots, inSession, SESSIONS_UTC7, simulate, type TradeIdea } from './smcCore';
import { DEFAULT_SNIPER, sniperScan, type SniperParams } from './sniper';
import { DEFAULT_MSNR, msnrScan, type MsnrParams } from './msnr';

const T0 = Date.UTC(2026, 10, 2, 10, 0) / 1000; // Monday 10:00 UTC
const mk = (rows: [number, number, number, number][], flat = 60, base = 100): Bar[] => [
  ...Array.from({ length: flat }, (_, i) => ({ time: T0 + i * 60, open: base, high: base + 0.3, low: base - 0.3, close: base })),
  ...rows.map(([o, h, l, c], k) => ({ time: T0 + (flat + k) * 60, open: o, high: h, low: l, close: c })),
];

describe('trade simulator', () => {
  const bars = mk([[100, 100, 100, 100], [100, 102.5, 99.5, 102], [102, 103.5, 98.9, 101], [101, 101, 95, 96]], 2);
  const idea = (o: Partial<TradeIdea>): TradeIdea => ({ index: 2, side: 'BUY', grade: 'A', entry: 100, sl: 99, tps: [101, 102, 103], why: '', ...o });
  it('wins when the target is reached before the stop', () => {
    const r = simulate(bars, [idea({})], { target: 1, costPts: 0 });
    expect(r.trades[0]).toMatchObject({ result: 'win', exitIndex: 3, r: 2 });
    expect(r.stats).toMatchObject({ closed: 1, wins: 1, winRate: 100 });
  });
  it('SL and TP in the same candle → counted as a loss (conservative)', () => {
    const r = simulate(bars, [idea({ tps: [103, 104, 105], sl: 99 })], { target: 0, costPts: 0 });
    expect(r.trades[0]).toMatchObject({ result: 'loss', exitIndex: 4, tpsHit: 0 });
  });
  it('a new trade only after the previous one resolved; costs are taken off R; open trades are not counted', () => {
    const r = simulate(bars, [idea({}), idea({ index: 3 }), idea({ index: 5, tps: [200] })], { target: 1, costPts: 0.1 });
    // idea 3 opens on the candle where trade 2 reached its target (allowed); idea 5 waits for trade 3's stop (candle 4)
    expect(r.trades.map((t) => t.index)).toEqual([2, 3, 5]);
    expect(r.trades[0].r).toBeCloseTo(1.9);
    expect(r.stats).toMatchObject({ closed: 2, open: 1, buys: 3 });
  });
});

describe('swings and sessions', () => {
  it('confirms a pivot only len candles later', () => {
    expect(confirmedPivots([1, 2, 5, 2, 1], 2, 'high')).toEqual([{ at: 4, index: 2, price: 5 }]);
  });
  it('Cambodia-time sessions', () => {
    const london = SESSIONS_UTC7[1], ny = SESSIONS_UTC7[2];
    expect(inSession(Date.UTC(2026, 10, 2, 8, 0) / 1000, london)).toBe(true); // 15:00 UTC+7
    expect(inSession(Date.UTC(2026, 10, 2, 20, 30) / 1000, ny)).toBe(true); // 03:30 UTC+7 (wraps midnight)
    expect(inSession(Date.UTC(2026, 10, 2, 22, 0) / 1000, ny)).toBe(false); // 05:00 UTC+7
  });
});

describe('AURUM AI SNIPER', () => {
  // swing low 97 (bar 62), swing high 101 (bar 65), sweep of 97 closing back above (bar 68), close above 101 (bar 69)
  const rows: [number, number, number, number][] = [
    [100, 100.5, 99, 99.2], [99.2, 99.4, 98, 98.2], [98.2, 98.4, 97, 97.5], [97.5, 99, 97.4, 98.8], [98.8, 100, 98.6, 99.8],
    [99.8, 101, 99.5, 99.9], [99.9, 100.2, 99, 99.2], [99.2, 99.5, 98, 98.3], [98.3, 98.5, 96.5, 97.6], [97.6, 102, 97.5, 101.8],
  ];
  const P: SniperParams = { ...DEFAULT_SNIPER, chartSec: 60, swingLen: 2, trendMode: 'off', useMomTf: false, useEma: false, useSessions: false, minEr: 0, minAtrRatio: 0, maxSlAtr: 100, useFvgEntry: false, grades: { 'A+': true, A: true, B: true } };
  it('sell-side sweep → close above the swing high → BUY with SL under the sweep and 1R/2R/3R targets', () => {
    const s = sniperScan(mk(rows), P);
    expect(s.sweeps.some((w) => w.index === 68 && w.side === 'sell-side' && w.level === 97)).toBe(true);
    const idea = s.ideas.find((x) => x.index === 69)!;
    expect(idea).toBeTruthy();
    expect(idea.side).toBe('BUY');
    expect(idea.entry).toBe(101.8);
    expect(idea.sl).toBeLessThan(96.5);
    const risk = idea.entry - idea.sl;
    expect(idea.tps.map((t) => +((t - idea.entry) / risk).toFixed(6))).toEqual([1, 2, 3]);
    expect(idea.why).toContain('Swing low sweep');
  });
  it('no signal without a liquidity sweep', () => {
    const noSweep = rows.map((r, k) => (k === 8 ? [98.3, 98.5, 97.2, 97.6] as [number, number, number, number] : r));
    expect(sniperScan(mk(noSweep), P).ideas.find((x) => x.index === 69)).toBeUndefined();
  });
  it('B grade is hidden by default', () => {
    const s = sniperScan(mk(rows), { ...P, grades: { 'A+': true, A: false, B: false } });
    expect(s.ideas.find((x) => x.index === 69)).toBeUndefined();
  });
});

describe('AURUM MSNR FIBONACCI', () => {
  // drop from a 113 swing high into a 100.5 close-valley (support), bounce, retest with a long-wick rejection, break minor high
  const rows: [number, number, number, number][] = [
    [110, 111, 109.5, 110.5], [110.5, 112, 110, 111.5], [111.5, 113, 111, 112.5], [112.5, 112.8, 110, 110.5], [110.5, 110.8, 107, 107.5],
    [107.5, 107.8, 104, 104.5], [104.5, 105, 101, 101.5], [101.5, 102, 100, 100.5], [100.5, 102.6, 100.2, 102.4], [102.4, 103.2, 102, 103],
    [103, 103.5, 102.6, 103.3], [103.3, 103.8, 102.9, 103.1], [103.1, 103.3, 102.3, 102.5], [102.5, 102.8, 101.8, 102],
    [102, 102.2, 100.6, 101.2], [101.2, 101.5, 99.9, 101.3], [101.3, 103.5, 101.2, 103.3], [103.3, 104.6, 103.2, 104.4],
  ];
  const bars = mk(rows, 60, 110);
  const P: MsnrParams = { ...DEFAULT_MSNR, chartSec: 60, swingLen: 3, minorLen: 2, useM15: false, useM5: false, minRR: 1.0, fibMethod: 'projection' };
  it('support test → rejection → close above the minor high → BUY with the 50% projected target', () => {
    const s = msnrScan(bars, P);
    const idea = s.ideas[s.ideas.length - 1];
    expect(idea).toBeTruthy();
    expect(idea.side).toBe('BUY');
    expect(idea.index).toBe(77);
    expect(idea.fib.high).toBe(113);
    expect(idea.fib.low).toBe(99.9);
    expect(idea.tps[0]).toBeCloseTo(idea.entry + 0.5 * (113 - 99.9), 6);
    expect(idea.sl).toBeLessThan(99.9);
    expect(idea.zone.kind).toBe('support');
  });
  it('retracement method: when the 50% level is too close for the risk, there is no trade (nothing substituted)', () => {
    const s = msnrScan(bars, { ...P, fibMethod: 'retracement', minRR: 1.0 });
    expect(s.ideas.find((x) => x.index === 77)).toBeUndefined();
  });
});
