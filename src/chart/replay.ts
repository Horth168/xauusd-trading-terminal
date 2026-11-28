/** Pure helpers for bar replay (kept out of the component so they can be tested). */
import type { Bar } from '../market/types';

/** Fewest candles replay keeps on screen (indicators need some history). */
export const MIN_REPLAY_BARS = 10;

/** Index of the last bar that opened at or before `time` (-1 when every bar is later). Bars are sorted by time. */
export function barIndexAtTime(bars: Bar[], time: number): number {
  let lo = 0, hi = bars.length - 1, ans = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (bars[m].time <= time) { ans = m; lo = m + 1; } else hi = m - 1;
  }
  return ans;
}

export const clampCursor = (cursor: number, n: number) => Math.max(Math.min(MIN_REPLAY_BARS, n - 1), Math.min(n - 1, Math.round(cursor)));

/**
 * After a timeframe change, continue replay at the same moment: the last bar of the new timeframe that had fully
 * closed by `endTime` (the close of the candle that was last on screen), so no future price leaks in.
 * Returns null when the new history does not reach back that far.
 */
export function resumeCursor(bars: Bar[], endTime: number, tfSeconds: number): number | null {
  if (!bars.length) return null;
  const i = barIndexAtTime(bars, endTime - tfSeconds);
  return i < 0 ? null : clampCursor(i, bars.length);
}

/**
 * Visible range that keeps the replay candle in view. On entering replay (`enter`) the candle sits at ~80 % of the
 * width; while stepping, the view only scrolls when the candle reaches the right edge (or is off to the left).
 */
export function followRange(range: { from: number; to: number } | null, cursor: number, enter: boolean): { from: number; to: number } | null {
  if (!range) return null;
  const width = Math.max(20, range.to - range.from);
  const margin = Math.max(3, Math.round(width * 0.15));
  if (enter || cursor > range.to - margin || cursor < range.from) {
    const to = cursor + margin;
    return { from: to - width, to };
  }
  return null;
}
