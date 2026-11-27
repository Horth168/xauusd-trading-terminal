import { describe, expect, it } from 'vitest';
import type { Bar } from '../market/types';
import { analyze } from './analyze';
import { mtfAgent } from './agents';
import { mergeConfig } from './config';
import { buildContext } from './context';
import { buildPlan } from './levels';
import { displayStatus, reportDisplayStatus, signalR, updateSignal } from './signals';
import { inducement, supplyDemand } from './smc';
import { equalLevels, findSwings, structureEvents } from './structure';
import { BUILTIN_AI_STRATEGIES } from './strategies';
import { candleSet, snapshotAt, syntheticM1 } from './testdata';
import type { CandleSet, SignalOutcome, SignalRecord, SignalStatus } from './types';

const DAY = 86400;
const D0 = Date.UTC(2026, 0, 5) / 1000;

/** zig-zag daily candles from pivot values (each leg = 4 bars) */
function dailyZigzag(pivots: number[]): Bar[] {
  const bars: Bar[] = [];
  let i = 0;
  for (let p = 0; p < pivots.length - 1; p++) {
    for (let k = 0; k < 4; k++) {
      const a = pivots[p] + ((pivots[p + 1] - pivots[p]) * k) / 4, b = pivots[p] + ((pivots[p + 1] - pivots[p]) * (k + 1)) / 4;
      bars.push({ time: D0 + i++ * DAY, open: a, high: Math.max(a, b) + 2, low: Math.min(a, b) - 2, close: b });
    }
  }
  return bars;
}

describe('D1 overall direction', () => {
  const up = dailyZigzag([3000, 3100, 3050, 3150, 3090, 3200, 3140, 3260, 3190, 3310, 3250, 3370, 3300, 3420, 3360, 3480, 3410]);
  const down = up.map((b) => ({ ...b, open: 7000 - b.open, close: 7000 - b.close, high: 7000 - b.low, low: 7000 - b.high }));
  const asOf = up[up.length - 1].time + DAY;

  it('reads a bullish D1 bias from higher highs / higher lows and weights it in the MTF score', () => {
    const ctx = buildContext({ D1: up }, asOf, mergeConfig({}));
    const a = mtfAgent(ctx, 'BUY');
    expect((a.data!.biases as any).D1).toBe('bullish');
    expect(a.score).toBe(20); // only D1 available → its weight is re-normalised to the full 20
    expect(a.warnings.join(' ')).toMatch(/excluded/);
    expect(mtfAgent(ctx, 'SELL').score).toBe(0);
  });

  it('reports D1 first in the MTF table and as the higher-timeframe direction', () => {
    const set: CandleSet = { D1: down };
    const r = analyze(set, { source: 'twelvedata', fresh: true, freshness: 'delayed', bid: down[down.length - 1].close, ask: down[down.length - 1].close + 0.2, spread: 0.2, digits: 2, updatedAt: asOf }, {}, { asOf });
    expect(r.mtf?.[0]).toMatchObject({ tf: 'D1', role: 'direction', bias: 'bearish' });
    expect(r.htfDirection).toBe('bearish');
    expect(r.decision).toBe('WAIT'); // no entry-timeframe data → never forced
    expect(r.dataWarnings!.join(' ')).toMatch(/Insufficient M5/);
  });

  it('the direction timeframe is configurable', () => {
    const cfg = mergeConfig({ mtf: { direction: 'H4', structure: 'H4', bias: 'H1', setup: 'M15', entry: 'M5' } });
    expect(cfg.mtf.direction).toBe('H4');
    expect(mergeConfig({ entryTf: 'M15' }).mtf.entry).toBe('M15'); // entry follows entryTf
    expect(mergeConfig({ mtf: { direction: 'X' as any } as any }).mtf.direction).toBe('D1'); // invalid → default
  });
});

describe('levels: TP3 and ordering', () => {
  const set = candleSet(syntheticM1(60 * 24 * 12, 3));
  const cfg = mergeConfig({ minScore: 55 });

  it('buildPlan always returns SL < entry < TP1 < TP2 < TP3 for BUY and the mirror for SELL', () => {
    for (let i = 900; i < set.M5!.length; i += 97) {
      const asOf = set.M5![i].time;
      const ctx = buildContext(set, asOf, cfg);
      const mkt = snapshotAt(set, asOf);
      for (const side of ['BUY', 'SELL'] as const) {
        const p = buildPlan(ctx, { side, strategy: 't', strategyName: 't', entryType: 'market', conditions: [], triggerTime: asOf }, mkt)!;
        expect(p.tp3).toBeDefined();
        if (side === 'BUY') expect(p.sl < p.entryLow && p.entryHigh < p.tp1 && p.tp1 < p.tp2 && p.tp2 < p.tp3!).toBe(true);
        else expect(p.tp3! < p.tp2 && p.tp2 < p.tp1 && p.tp1 < p.entryLow && p.entryHigh < p.sl).toBe(true);
        expect(p.rr1 < p.rr2 && p.rr2 < p.rr3!).toBe(true);
        expect(p.calc.some((c) => c.startsWith('TP3'))).toBe(true);
      }
    }
  });

  it('confirmed reports carry TP3, expiry, market timestamp and confirmations', () => {
    let seen = 0;
    for (let i = 900; i < set.M5!.length; i += 6) {
      const asOf = set.M5![i].time;
      const r = analyze(set, snapshotAt(set, asOf), cfg, { asOf });
      if (r.status !== 'CONFIRMED') continue;
      seen++;
      expect(r.plan!.tp3).toBeDefined();
      expect(r.expiresAt).toBe(r.barTime + 300 + cfg.expiryBars * 300);
      expect(r.confirmations!.length).toBeGreaterThan(0);
      expect(r.limitations.join(' ')).toMatch(/NOT a win probability/);
    }
    expect(seen).toBeGreaterThan(0);
  });
});

describe('lifecycle display status', () => {
  const T0 = 1_800_000_000;
  const bar = (min: number, o: number, h: number, l: number, c: number): Bar => ({ time: T0 + 300 + min * 60, open: o, high: h, low: l, close: c });
  const sig = (over: Partial<SignalRecord['plan']> = {}): SignalRecord => ({
    id: 't', createdAt: T0, updatedAt: T0, side: 'BUY', status: 'CONFIRMED', outcome: 'PENDING_ENTRY', strategy: 's', strategyName: 'S', entryTf: 'M5', barTime: T0,
    plan: { side: 'BUY', entryType: 'market', entryLow: 4080, entryHigh: 4082, entryRef: 4082, sl: 4076, slMethod: '', tp1: 4094, tp2: 4100, tp3: 4110, tpMethod: '', risk: 6, rr1: 2, rr2: 3, rr3: 4.67, blockingLevel: null, invalidation: '', calc: [], ...over },
    score: { trend: 0, structure: 0, indicators: 0, liquidity: 0, risk: 0, total: 70 },
    market: { source: 'twelvedata', fresh: true, bid: 4081, ask: 4081.2, spread: 0.2, digits: 2, updatedAt: T0 },
    reasonsFor: [], reasonsAgainst: [], biases: {}, reportId: 'r', candles: [],
  });

  it('maps every status/outcome to exactly one of the nine labels', () => {
    const cases: [SignalStatus, SignalOutcome, string][] = [
      ['WAIT', 'PENDING_ENTRY', 'WAITING'], ['CONFIRMED', 'PENDING_ENTRY', 'CONFIRMED'], ['CONFIRMED', 'OPEN', 'ACTIVE'],
      ['CONFIRMED', 'TP1_HIT', 'TP1 HIT'], ['CONFIRMED', 'TP2_HIT', 'TP2 HIT'], ['CONFIRMED', 'TP3_HIT', 'TP3 HIT'],
      ['CONFIRMED', 'SL_HIT', 'STOP LOSS HIT'], ['INVALIDATED', 'CANCELLED', 'CANCELLED'], ['EXPIRED', 'EXPIRED', 'EXPIRED'],
      ['CONFIRMED', 'AMBIGUOUS', 'CANCELLED'],
    ];
    for (const [status, outcome, label] of cases) expect(displayStatus({ status, outcome })).toBe(label);
    expect(reportDisplayStatus({ status: 'SETUP_FORMING' })).toBe('WAITING');
    expect(reportDisplayStatus({ status: 'CONFIRMED' })).toBe('CONFIRMED');
  });

  it('tracks TP1 → TP2 → TP3 HIT and scores +rr3', () => {
    const bars = [bar(0, 4084, 4085, 4081, 4083), bar(1, 4083, 4095, 4083, 4094), bar(2, 4094, 4101, 4093, 4100), bar(3, 4100, 4111, 4099, 4110)];
    const s = updateSignal(sig(), bars, 'M1', { expiryBars: 6 }, 0.2);
    expect(s.outcome).toBe('TP3_HIT');
    expect(displayStatus(s)).toBe('TP3 HIT');
    expect(signalR(s)).toBeCloseTo(4.67);
    expect(s.closedAt).toBeTruthy();
  });

  it('keeps tracking TP3 after TP2 across incremental updates without replaying earlier candles', () => {
    const all = [bar(0, 4084, 4085, 4081, 4083), bar(1, 4083, 4095, 4083, 4094), bar(2, 4094, 4101, 4093, 4100), bar(3, 4100, 4104, 4096, 4103), bar(4, 4103, 4111, 4102, 4110)];
    let s = sig();
    for (let k = 1; k <= all.length; k++) s = updateSignal(s, all.slice(0, k), 'M1', { expiryBars: 6 }, 0.2);
    expect(s.outcome).toBe('TP3_HIT');
    // TP1 then back to entry closes at TP1 (incrementally, too)
    let t = sig();
    const b2 = [bar(0, 4084, 4085, 4081, 4083), bar(1, 4083, 4095, 4083, 4094), bar(2, 4094, 4094, 4081, 4082)];
    for (let k = 1; k <= b2.length; k++) t = updateSignal(t, b2.slice(0, k), 'M1', { expiryBars: 6 }, 0.2);
    expect(displayStatus(t)).toBe('TP1 HIT');
    expect(t.closedAt).toBeTruthy();
  });
});

describe('no look-ahead with D1 and new strategies', () => {
  it('appending future candles does not change a past report', () => {
    const full = syntheticM1(60 * 24 * 9, 21);
    const asOf = full[60 * 24 * 6].time + 37 * 60; // mid-candle on purpose
    const past = candleSet(full.filter((b) => b.time < asOf));
    const withFuture = candleSet(full);
    const strip = (r: any) => ({ ...r, createdAt: 0 });
    const cfg = mergeConfig({ minScore: 50 });
    const a = analyze(past, snapshotAt(withFuture, asOf), cfg, { asOf });
    const b = analyze(withFuture, snapshotAt(withFuture, asOf), cfg, { asOf });
    // the forming candles differ (partial vs complete) but are never used: every rule reads closed candles only
    expect(strip(a)).toEqual(strip(b));
  });

  it('defines eleven built-in setups, each with mandatory conditions', () => {
    const set = candleSet(syntheticM1(60 * 24 * 5, 4));
    const asOf = set.M5![1200].time;
    const ctx = buildContext(set, asOf, mergeConfig({}));
    expect(BUILTIN_AI_STRATEGIES.map((s) => s.id)).toEqual(expect.arrayContaining(['trend_continuation', 'reversal', 'breakout', 'breakout_retest', 'sweep_reversal', 'sr_rejection', 'ema_pullback', 'rsi_divergence', 'smc']));
    for (const st of BUILTIN_AI_STRATEGIES) for (const side of ['BUY', 'SELL'] as const) {
      const c = st.evaluate(ctx, side);
      expect(c).not.toBeNull();
      expect(c!.conditions.some((x) => x.mandatory)).toBe(true);
    }
  });
});

describe('stale or closed market → WAIT', () => {
  const set = candleSet(syntheticM1(60 * 24 * 12, 3));
  const cfg = mergeConfig({ minScore: 55 });
  const confirmedAt: number[] = [];
  for (let i = 900; i < set.M5!.length && confirmedAt.length < 5; i += 6) {
    const asOf = set.M5![i].time;
    if (analyze(set, snapshotAt(set, asOf), cfg, { asOf }).status === 'CONFIRMED') confirmedAt.push(asOf);
  }

  it('the same candles give WAIT when the market is closed or the price is stale', () => {
    expect(confirmedAt.length).toBeGreaterThan(0);
    for (const asOf of confirmedAt) {
      const closed = analyze(set, { ...snapshotAt(set, asOf), fresh: false, freshness: 'closed' }, cfg, { asOf });
      expect(closed.decision).toBe('WAIT');
      expect(closed.waitReasons.join(' ')).toMatch(/closed/);
      expect(closed.dataWarnings!.join(' ')).toMatch(/Market closed/);
      const stale = analyze(set, snapshotAt(set, asOf, false), cfg, { asOf });
      expect(stale.decision).toBe('WAIT');
      expect(stale.dataWarnings!.join(' ')).toMatch(/Stale/);
    }
  });
});

describe('SMC definitions', () => {
  const B = (i: number, o: number, h: number, l: number, c: number): Bar => ({ time: 1_700_000_000 + i * 300, open: o, high: h, low: l, close: c });

  it('finds untaken equal highs', () => {
    const bars = [B(0, 100, 101, 99, 100), B(1, 100, 105, 100, 104), B(2, 104, 104.5, 101, 102), B(3, 102, 103, 100, 101), B(4, 101, 105.05, 101, 104), B(5, 104, 104.2, 101, 102), B(6, 102, 103, 100.5, 101)];
    const sw = findSwings(bars, 1);
    const eq = equalLevels(bars, sw, 1, 1);
    expect(eq.find((e) => e.kind === 'EQH')).toMatchObject({ taken: false });
    expect(eq.find((e) => e.kind === 'EQH')!.price).toBeCloseTo(105.05);
  });

  it('detects a demand base before a bullish displacement and an inducement after a bullish break', () => {
    const bars = [B(0, 100, 100.6, 99.6, 100.2), B(1, 100.2, 100.7, 99.8, 100.1), B(2, 100.1, 103.5, 100, 103.4), B(3, 103.4, 103.8, 103, 103.5)];
    const z = supplyDemand(bars, [1, 1, 1, 1]);
    expect(z[0]).toMatchObject({ kind: 'SD', direction: 'bullish', bottom: 99.6, top: 100.7, mitigated: false });
    const zz = [100, 110, 104, 115, 111, 114, 112, 113.5];
    const path: Bar[] = [];
    let i = 0;
    for (let p = 0; p < zz.length - 1; p++) for (let k = 0; k < 4; k++) {
      const a = zz[p] + ((zz[p + 1] - zz[p]) * k) / 4, b = zz[p] + ((zz[p + 1] - zz[p]) * (k + 1)) / 4;
      path.push(B(i++, a, Math.max(a, b) + 0.05, Math.min(a, b) - 0.05, b));
    }
    const sw = findSwings(path, 2);
    const ev = structureEvents(path, sw, 2);
    const idm = inducement(path, ev, sw);
    expect(idm?.direction).toBe('bullish');
    expect(idm!.price).toBeGreaterThan(idm!.protectedLevel);
  });
});
