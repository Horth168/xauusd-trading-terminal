import type { Timeframe } from '../market/timeframes';

/** Unix seconds at which the candle opened at `barTime` closes (calendar-aware for weekly / monthly candles). */
export function candleCloseTime(barTime: number, tf: Timeframe): number {
  if (tf.calendar === 'month') {
    const d = new Date(barTime * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000;
  }
  if (tf.calendar === 'week') return barTime + 7 * 86400;
  return barTime + tf.seconds;
}

/**
 * Seconds until the last candle closes, or null when that candle is not the one currently forming
 * (market closed, stale feed, replay) — then no countdown is shown rather than a misleading one.
 */
export function secondsToClose(lastBarTime: number, tf: Timeframe, nowSec: number): number | null {
  const left = candleCloseTime(lastBarTime, tf) - nowSec;
  if (!(left > 0) || lastBarTime > nowSec + 60) return null;
  return Math.ceil(left);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 59 → "00:59", 3725 → "1:02:05", 200000 → "2d 07h". */
export function formatCountdown(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  if (d > 0) return `${d}d ${pad(h)}h`;
  if (h > 0) return `${h}:${pad(m)}:${pad(r)}`;
  return `${pad(m)}:${pad(r)}`;
}
