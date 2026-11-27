import { describe, expect, it } from 'vitest';
import type { Bar } from '../market/types';
import { aggregate } from '../market/aggregate';
import { getTimeframe } from '../market/timeframes';
import { syntheticM1 } from '../ai/testdata';
import { LIBRARY, libraryConfig, libraryParams } from './library';
import { STRATEGY_MAP, closedHtfIndex, donchian, inferBarSeconds } from './strategies';
import { DEFAULT_CONFIG, runBacktest } from './engine';

// Synthetic candles for tests only — the app itself only ever backtests real downloaded candles.
const m15 = aggregate(syntheticM1(60 * 24 * 30, 11), getTimeframe('M15'));

describe('strategy library', () => {
  it('has 12 strategies, each with complete metadata and a runnable definition', () => {
    expect(LIBRARY).toHaveLength(12);
    expect(new Set(LIBRARY.map((s) => s.id)).size).toBe(12);
    for (const s of LIBRARY) {
      expect(STRATEGY_MAP.get(s.id), s.id).toBeTruthy();
      expect(s.description.length).toBeGreaterThan(10);
      expect(s.entry.length).toBeGreaterThan(0);
      expect(s.exit.length).toBeGreaterThan(0);
      expect(s.indicators.length).toBeGreaterThan(0);
      expect(s.stopLoss && s.takeProfit && s.riskReward && s.timeframe).toBeTruthy();
      expect(() => getTimeframe(s.defaults.tf)).not.toThrow();
    }
  });

  for (const s of LIBRARY) {
    it(`${s.id}: signals use closed data only (appending future candles never changes earlier signals)`, () => {
      const def = STRATEGY_MAP.get(s.id)!;
      const p = libraryParams(s.id);
      const full = def.compute(m15, p, { tzOffsetSec: 0 }).signals;
      for (const k of [900, 1700, 2400]) {
        const part = def.compute(m15.slice(0, k), p, { tzOffsetSec: 0 }).signals;
        for (let i = 0; i < k; i++) {
          if (part.long[i] !== full.long[i] || part.short[i] !== full.short[i] || part.exitLong[i] !== full.exitLong[i] || part.exitShort[i] !== full.exitShort[i]) {
            throw new Error(`${s.id}: signal at bar ${i} changed when candles after ${k} were added`);
          }
          if (!Object.is(part.sl[i], full.sl[i])) throw new Error(`${s.id}: stop at bar ${i} changed when candles after ${k} were added`);
        }
      }
    });

    it(`${s.id}: produces entries with valid structural stops and trades through the engine`, () => {
      const def = STRATEGY_MAP.get(s.id)!;
      const sig = def.compute(m15, libraryParams(s.id), { tzOffsetSec: 0 }).signals;
      const n = sig.long.filter(Boolean).length + sig.short.filter(Boolean).length;
      expect(n).toBeGreaterThan(0);
      if (s.defaults.sl.mode === 'signal') {
        for (let i = 0; i < m15.length; i++) {
          if (sig.long[i]) expect(sig.sl[i]).toBeLessThan(m15[i].close);
          if (sig.short[i]) expect(sig.sl[i]).toBeGreaterThan(m15[i].close);
        }
      }
      const r = runBacktest(m15, sig, libraryConfig(s.id, { ...DEFAULT_CONFIG, initialBalance: 10000 }));
      expect(r.trades.length).toBeGreaterThan(0);
      for (const t of r.trades) expect(t.entryTime).toBeGreaterThan(t.signalTime); // filled on the next candle
    });
  }
});

describe('helpers', () => {
  const bar = (i: number, h: number, l: number): Bar => ({ time: i * 900, open: (h + l) / 2, high: h, low: l, close: (h + l) / 2 });

  it('Donchian excludes the current candle from its own channel', () => {
    const bars = [bar(0, 10, 5), bar(1, 12, 6), bar(2, 20, 1)];
    const d = donchian(bars, 2);
    expect(d.upper[2]).toBe(12);
    expect(d.lower[2]).toBe(5);
    expect(d.upper[0]).toBeNaN();
  });

  it('multi-timeframe uses only higher-TF candles that have fully closed', () => {
    const m15b = Array.from({ length: 12 }, (_, i) => bar(i, 10 + i, 5)); // 3 hours of M15
    const h1 = aggregate(m15b, getTimeframe('H1'));
    const idx = closedHtfIndex(m15b, h1, inferBarSeconds(m15b), 3600);
    expect(inferBarSeconds(m15b)).toBe(900);
    // bars 0..2 close before the first hour ends → no closed H1 yet; bar 3 closes exactly at 01:00 → H1 #0 is closed
    expect(idx.slice(0, 4)).toEqual([-1, -1, -1, 0]);
    expect(idx[6]).toBe(0);
    expect(idx[7]).toBe(1);
    expect(idx[11]).toBe(2);
  });

  it('multi-timeframe rejects a higher timeframe that is not higher', () => {
    const h1 = aggregate(m15, getTimeframe('H1'));
    expect(() => STRATEGY_MAP.get('mtf_trend')!.compute(h1, { ...libraryParams('mtf_trend'), htf: 'M30' }, { tzOffsetSec: 0 })).toThrow(/must be above/);
  });
});
