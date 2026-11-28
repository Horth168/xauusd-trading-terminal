import { describe, expect, it } from 'vitest';
import { exitReasonOf, exitStats, monthlyExits, previousRange } from './exits';
import type { JournalTrade } from './stats';

const T = (o: Partial<JournalTrade>): JournalTrade => ({ id: Math.random().toString(36), date: Date.UTC(2026, 10, 10) / 1000, instrument: 'XAUUSD', side: 'buy', lots: 0.01, entry: 4000, exit: 4010, pnl: 10, fees: 0, ...o } as JournalTrade);

describe('exitReasonOf', () => {
  it('broker tag always wins', () => {
    expect(exitReasonOf(T({ exitReason: 'sl', exit: 4100, tp: 4100 }))).toBe('sl');
    expect(exitReasonOf(T({ exitReason: 'manual', sl: 3990, exit: 3990 }))).toBe('manual');
  });
  it('falls back to prices: at/through the stop is SL, at/through the target is TP', () => {
    expect(exitReasonOf(T({ side: 'buy', sl: 3990, exit: 3989.5 }))).toBe('sl');
    expect(exitReasonOf(T({ side: 'buy', tp: 4010, exit: 4010.02 }))).toBe('tp');
    expect(exitReasonOf(T({ side: 'sell', sl: 4010, tp: 3980, exit: 4010.1 }))).toBe('sl');
    expect(exitReasonOf(T({ side: 'sell', sl: 4010, tp: 3980, exit: 3980 }))).toBe('tp');
  });
  it('a close between the levels is not TP or SL', () => {
    expect(exitReasonOf(T({ sl: 3990, tp: 4050, exit: 4010 }))).toBeNull();
    expect(exitReasonOf(T({}))).toBeNull();
  });
});

describe('exitStats / monthlyExits', () => {
  const oct = Date.UTC(2026, 9, 15) / 1000, nov = Date.UTC(2026, 10, 15) / 1000;
  const trades = [
    T({ date: oct, exitReason: 'tp' }), T({ date: oct, exitReason: 'sl' }), T({ date: oct, exitReason: 'sl' }),
    T({ date: nov, exitReason: 'tp' }), T({ date: nov, exitReason: 'tp' }), T({ date: nov, exitReason: 'sl' }), T({ date: nov, exitReason: 'manual' }), T({ date: nov, exitReason: 'so' }),
  ];
  it('counts TP, SL and the rest; TP rate ignores manual closes', () => {
    const s = exitStats(trades.slice(3));
    expect(s).toMatchObject({ tp: 2, sl: 1, so: 1, other: 1, total: 5 });
    expect(s.tpRate).toBeCloseTo(66.667, 2);
  });
  it('compares each month with the one before', () => {
    const m = monthlyExits(trades, 'UTC');
    expect(m.map((x) => x.month)).toEqual(['2026-10', '2026-11']);
    expect(m[0]).toMatchObject({ dTp: null, dSl: null });
    expect(m[1]).toMatchObject({ tp: 2, sl: 1, dTp: 1, dSl: -1 });
    expect(m[1].dTpRate).toBeCloseTo(66.667 - 33.333, 2);
  });
  it('previous period of "this month" is the whole previous month', () => {
    const p = previousRange('thisMonth', Date.UTC(2026, 10, 1) / 1000, Date.UTC(2026, 11, 1) / 1000, 'UTC');
    expect(p?.range).toEqual([Date.UTC(2026, 9, 1) / 1000, Date.UTC(2026, 10, 1) / 1000]);
    expect(previousRange('all', 0, Infinity, 'UTC')).toBeNull();
  });
});
