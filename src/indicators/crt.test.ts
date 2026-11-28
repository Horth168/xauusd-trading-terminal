import { describe, expect, it } from 'vitest';
import type { Bar } from '../market/types';
import { DEFAULT_CRT, aggregate, crtScan, htfBias, type CrtParams } from './crt';

const H = 3600;
const T0 = Date.UTC(2026, 10, 2, 0, 0, 0) / 1000; // Monday 00:00 UTC
const bar = (time: number, open: number, high: number, low: number, close: number): Bar => ({ time, open, high, low, close });

/** 5m candles from 09:00 to 10:55 drifting inside 103–108, then the candles under test from 11:00. */
function chart(test: [number, number, number, number][]): Bar[] {
  const out: Bar[] = [];
  for (let k = 0; k < 24; k++) {
    const t = T0 + 9 * H + k * 300;
    const o = 104 + (k % 4), c = 104 + ((k + 1) % 4);
    out.push(bar(t, o, Math.max(o, c) + 0.5, Math.min(o, c) - 0.5, c));
  }
  test.forEach(([o, h, l, c], k) => out.push(bar(T0 + 11 * H + k * 300, o, h, l, c)));
  return out;
}

// 1H: the 10:00 candle is the CRT range (100 – 110) and closed above the 09:00 high → 1H bullish.
const h1 = [bar(T0 + 9 * H, 100, 104, 98, 103), bar(T0 + 10 * H, 103, 110, 100, 108), bar(T0 + 11 * H, 108, 109, 99, 101)];
// 4H: the 04:00 candle closed above the 00:00 high → 4H bullish.
const h4Bull = [bar(T0, 90, 95, 88, 94), bar(T0 + 4 * H, 94, 100, 93, 99)];
const h4Bear = [bar(T0, 90, 95, 88, 94), bar(T0 + 4 * H, 94, 96, 85, 86)];
const P: CrtParams = { ...DEFAULT_CRT, tfSec: 300, rangeSec: H };

describe('CRT + TBS / TWS', () => {
  it('TWS: wick below the previous 1H low, body back inside → BUY, SL under the wick, TP at the range high', () => {
    const r = crtScan(chart([[102, 103, 99, 101], [101, 102, 100.5, 101.5]]), P, { h1, h4: h4Bull });
    expect(r.signals).toHaveLength(1);
    const s = r.signals[0];
    expect(s).toMatchObject({ side: 'BUY', model: 'TWS', entry: 101, tp: 110, rangeLow: 100, rangeHigh: 110, biasH1: 'bullish', biasH4: 'bullish' });
    expect(s.sl).toBeLessThan(99);
    expect(s.sl).toBeGreaterThan(98.5);
    expect(s.rr).toBeGreaterThanOrEqual(2);
  });

  it('TBS: a body closes below the level, the next candle closes back inside → BUY on the second candle', () => {
    const r = crtScan(chart([[99.8, 100.2, 99, 99.2], [99.3, 101.4, 99.1, 101.2]]), P, { h1, h4: h4Bull });
    expect(r.signals.map((s) => [s.model, s.side, s.index])).toEqual([['TBS', 'BUY', 25]]);
    expect(r.signals[0].sl).toBeLessThan(99);
  });

  it('no trade against the 4H bias', () => {
    expect(crtScan(chart([[102, 103, 99, 101]]), P, { h1, h4: h4Bear }).signals).toEqual([]);
    expect(crtScan(chart([[102, 103, 99, 101]]), { ...P, bias: 'H1' }, { h1, h4: h4Bear }).signals).toHaveLength(1);
  });

  it('skips setups below the minimum reward : risk', () => {
    expect(crtScan(chart([[102, 103, 99, 101]]), { ...P, minRR: 10 }, { h1, h4: h4Bull }).signals).toEqual([]);
  });

  it('only the chosen model fires', () => {
    expect(crtScan(chart([[102, 103, 99, 101]]), { ...P, models: ['TBS'] }, { h1, h4: h4Bull }).signals).toEqual([]);
  });

  it('records whether TP or SL was reached first', () => {
    const r = crtScan(chart([[102, 103, 99, 101], [101, 105, 100.5, 104], [104, 110.2, 103, 109]]), P, { h1, h4: h4Bull });
    expect(r.signals[0].outcome).toEqual({ result: 'tp', index: 26 });
  });

  it('builds UTC-aligned higher-timeframe candles and reads bias', () => {
    const b = aggregate([bar(T0, 1, 3, 0.5, 2), bar(T0 + 1800, 2, 4, 1, 3), bar(T0 + H, 3, 3.5, 2, 2.5)], H);
    expect(b).toEqual([bar(T0, 1, 4, 0.5, 3), bar(T0 + H, 3, 3.5, 2, 2.5)]);
    // swept the previous low and closed back inside → bullish CRT
    expect(htfBias([bar(0, 5, 6, 4, 5), bar(H, 5, 5.5, 3.5, 4.5)], 1, [NaN, NaN])).toBe('bullish');
    expect(htfBias([bar(0, 5, 6, 4, 5), bar(H, 5, 6.5, 4.5, 5.5)], 1, [NaN, NaN])).toBe('bearish');
  });
});

describe('market hours', () => {
  it('treats the weekend as closed', async () => {
    const { goldClosed } = await import('./crt');
    expect(goldClosed(Date.UTC(2026, 10, 21, 23, 45) / 1000)).toBe(true); // Saturday
    expect(goldClosed(Date.UTC(2026, 10, 20, 21, 30) / 1000)).toBe(true); // Friday after the close
    expect(goldClosed(Date.UTC(2026, 10, 22, 23, 0) / 1000)).toBe(false); // Sunday evening open
    expect(goldClosed(Date.UTC(2026, 10, 2, 11, 0) / 1000)).toBe(false); // Monday
  });
});
