import { describe, expect, it } from 'vitest';
import type { Bar } from '../market/types';
import { barIndexAtTime, clampCursor, followRange, resumeCursor } from './replay';

const bars = (n: number, step: number): Bar[] => Array.from({ length: n }, (_, i) => ({ time: i * step, open: 1, high: 1, low: 1, close: 1 }));

describe('bar replay helpers', () => {
  it('finds the candle under a time', () => {
    const b = bars(50, 300);
    expect(barIndexAtTime(b, 0)).toBe(0);
    expect(barIndexAtTime(b, 899)).toBe(2);
    expect(barIndexAtTime(b, -1)).toBe(-1);
    expect(barIndexAtTime(b, 1e9)).toBe(49);
  });
  it('keeps at least 10 candles and never past the end', () => {
    expect(clampCursor(3, 100)).toBe(10);
    expect(clampCursor(500, 100)).toBe(99);
    expect(clampCursor(3, 5)).toBe(4);
  });
  it('switching 5m → 15m resumes at the last 15m candle closed by then (no future candles)', () => {
    // 5m replay showing the 16:25 candle → it closes at 16:30; the last fully closed 15m candle opened 16:15.
    const m15 = bars(200, 900);
    const end = 16 * 3600 + 30 * 60;
    expect(m15[resumeCursor(m15, end, 900)!].time).toBe(16 * 3600 + 15 * 60);
    expect(resumeCursor(m15, -5000, 900)).toBeNull();
  });
  it('follows the replay candle', () => {
    expect(followRange({ from: 0, to: 100 }, 50, false)).toBeNull(); // in view: leave the user's scroll alone
    expect(followRange({ from: 0, to: 100 }, 95, false)).toEqual({ from: 10, to: 110 }); // at the edge: scroll
    expect(followRange({ from: 0, to: 100 }, 300, true)).toEqual({ from: 215, to: 315 }); // entering: ~80 %
  });
});
