import { describe, expect, it, vi } from 'vitest';
import { aggregate, mergeBars, upsertBar } from './aggregate';
import { classifyAge, fmtAge, LIVE_MAX_AGE_SEC } from './constants';
import { backoffMs, ProviderError, RateBudget, withRetry } from './net';
import { basePlan, providerOrder } from './plan';
import { getTimeframe } from './timeframes';
import type { Bar } from './types';

const bar = (time: number, o: number, h: number, l: number, c: number, volume?: number): Bar => ({ time, open: o, high: h, low: l, close: c, ...(volume != null ? { volume } : {}) });

describe('freshness classification (never a fake LIVE)', () => {
  it('only streamed, recent prices are LIVE', () => {
    expect(classifyAge(2, 2, true)).toBe('live');
    expect(classifyAge(LIVE_MAX_AGE_SEC, 2, true)).toBe('live');
    expect(classifyAge(LIVE_MAX_AGE_SEC + 1, 2, true)).toBe('delayed');
    // a polled source is never LIVE, however fresh
    expect(classifyAge(0, 60, false)).toBe('delayed');
  });
  it('turns STALE once the price is older than ~2 poll intervals', () => {
    expect(classifyAge(149, 60, false)).toBe('delayed');
    expect(classifyAge(151, 60, false)).toBe('stale');
    expect(classifyAge(3600, 2, true)).toBe('stale');
  });
  it('formats ages', () => {
    expect(fmtAge(5)).toBe('5s');
    expect(fmtAge(125)).toBe('2m 5s');
    expect(fmtAge(7300)).toBe('2h 1m');
    expect(fmtAge(90000)).toBe('1d 1h');
  });
});

describe('provider fallback order', () => {
  it('auto prefers Pyth, then Twelve Data, then the quote-only fallback', () => {
    expect(providerOrder('auto', { pyth: true, twelvedata: true })).toEqual(['pyth', 'twelvedata', 'goldapi']);
    expect(providerOrder('auto', { pyth: false, twelvedata: true })).toEqual(['twelvedata', 'goldapi']);
    expect(providerOrder('auto', { pyth: false, twelvedata: false })).toEqual(['goldapi']);
  });
  it('a fixed mode tries only that provider', () => {
    expect(providerOrder('twelvedata', { pyth: true, twelvedata: false })).toEqual(['twelvedata']);
  });
});

describe('timeframe plans', () => {
  it('uses native timeframes when available', () => {
    expect(basePlan('H4', 'twelvedata')).toMatchObject({ derived: false });
    expect(basePlan('M15', 'pyth')).toMatchObject({ derived: false });
  });
  it('derives Pyth H4 from real H1 candles', () => {
    const p = basePlan('H4', 'pyth');
    expect(p.derived).toBe(true);
    expect(p.base.id).toBe('H1');
  });
  it('refuses candles from a quote-only provider', () => {
    expect(() => basePlan('M5', 'goldapi')).toThrow(/cannot provide/);
  });
});

describe('candle aggregation', () => {
  it('aggregates M5 into M15 without inventing prices', () => {
    const t0 = 1_700_000_100 - (1_700_000_100 % 900);
    const m5 = [bar(t0, 10, 12, 9, 11, 5), bar(t0 + 300, 11, 15, 10, 14, 3), bar(t0 + 600, 14, 14, 8, 9, 2), bar(t0 + 900, 9, 10, 9, 10, 1)];
    const m15 = aggregate(m5, getTimeframe('M15'));
    expect(m15).toEqual([bar(t0, 10, 15, 8, 9, 10), bar(t0 + 900, 9, 10, 9, 10, 1)]);
  });
  it('omits volume when the source has none', () => {
    const t0 = 1_700_000_000 - (1_700_000_000 % 3600);
    const out = aggregate([bar(t0, 1, 2, 0, 1), bar(t0 + 900, 1, 3, 1, 2)], getTimeframe('H1'));
    expect(out[0].volume).toBeUndefined();
  });
  it('upserts forming bars and merges series without duplicates', () => {
    const s = [bar(0, 1, 1, 1, 1), bar(60, 2, 2, 2, 2)];
    upsertBar(s, bar(60, 2, 3, 2, 3));
    upsertBar(s, bar(120, 3, 3, 3, 3));
    upsertBar(s, bar(30, 9, 9, 9, 9)); // out of order insert
    expect(s.map((b) => b.time)).toEqual([0, 30, 60, 120]);
    expect(s[2].close).toBe(3);
    expect(mergeBars([bar(0, 1, 1, 1, 1)], [bar(0, 2, 2, 2, 2), bar(60, 3, 3, 3, 3)]).map((b) => b.close)).toEqual([2, 3]);
  });
});

describe('networking: retry, backoff, rate budget', () => {
  it('backoff grows exponentially and is capped', () => {
    const a = backoffMs(0), b = backoffMs(3), c = backoffMs(20, 30_000);
    expect(a).toBeGreaterThanOrEqual(750); expect(a).toBeLessThanOrEqual(1250);
    expect(b).toBeGreaterThanOrEqual(6000); expect(b).toBeLessThanOrEqual(10000);
    expect(c).toBeLessThanOrEqual(37_500);
  });
  it('retries transient errors (reconnection) and then succeeds', async () => {
    vi.useFakeTimers();
    let n = 0;
    const p = withRetry(async () => { n++; if (n < 3) throw new ProviderError(0, 'network error'); return 'ok'; }, { attempts: 3 });
    await vi.runAllTimersAsync();
    await expect(p).resolves.toBe('ok');
    expect(n).toBe(3);
    vi.useRealTimers();
  });
  it('does not retry permanent errors (missing key / not configured)', async () => {
    let n = 0;
    await expect(withRetry(async () => { n++; throw new ProviderError(503, 'not configured'); })).rejects.toThrow('not configured');
    await expect(withRetry(async () => { n++; throw new ProviderError(401, 'unauthorized'); })).rejects.toThrow('unauthorized');
    expect(n).toBe(2);
  });
  it('rate budget never exceeds its per-minute limit', () => {
    const b = new RateBudget(2);
    const t = 1_000_000;
    expect(b.waitMs(t)).toBe(0); b.take(t);
    expect(b.waitMs(t + 1)).toBe(0); b.take(t + 1);
    expect(b.waitMs(t + 2)).toBeGreaterThan(59_000);
    expect(b.waitMs(t + 60_001)).toBe(0);
  });
});
