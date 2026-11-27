import { describe, expect, it } from 'vitest';
import { getTimeframe } from '../market/timeframes';
import { candleCloseTime, formatCountdown, secondsToClose } from './countdown';

describe('candle countdown', () => {
  it('formats mm:ss, h:mm:ss and days', () => {
    expect(formatCountdown(59)).toBe('00:59');
    expect(formatCountdown(679)).toBe('11:19');
    expect(formatCountdown(3725)).toBe('1:02:05');
    expect(formatCountdown(2 * 86400 + 7 * 3600)).toBe('2d 07h');
  });

  it('counts down to the close of the forming candle', () => {
    const m15 = getTimeframe('M15');
    const open = 1_700_000_100 - (1_700_000_100 % 900);
    expect(secondsToClose(open, m15, open + 221)).toBe(679);
  });

  it('shows nothing for a candle that already closed (market closed / stale)', () => {
    const h1 = getTimeframe('H1');
    expect(secondsToClose(0, h1, 7200)).toBeNull();
  });

  it('closes monthly candles at the next calendar month', () => {
    const feb = Date.UTC(2024, 1, 1) / 1000;
    expect(candleCloseTime(feb, getTimeframe('MN1'))).toBe(Date.UTC(2024, 2, 1) / 1000);
  });
});
