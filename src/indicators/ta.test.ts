import { describe, expect, it } from 'vitest';
import type { Bar } from '../market/types';
import {
  adx, atr, bollinger, cci, donchian, ema, fibRetracement, heikinAshi, hasVolume, ichimoku, macd, pivotPeriodKey, pivots, rsi, sma, stoch, supertrend, vwap,
} from './ta';
import { BUILTINS, defaultParams } from './builtins';

const close = (a: number, b: number, d = 6) => expect(a).toBeCloseTo(b, d);
const nan = (v: number) => expect(Number.isNaN(v)).toBe(true);

/** Small hand-checked data set (expected values below were computed by hand). */
const B: Bar[] = [
  { time: 0, open: 9, high: 10, low: 8, close: 9 },
  { time: 60, open: 9, high: 11, low: 9, close: 10 },
  { time: 120, open: 10, high: 12, low: 9, close: 11 },
  { time: 180, open: 11, high: 12, low: 10, close: 10 },
  { time: 240, open: 10, high: 11, low: 8, close: 8 },
];

describe('moving averages', () => {
  it('SMA', () => {
    const s = sma([1, 2, 3, 4, 5], 3);
    nan(s[0]); nan(s[1]);
    expect(s.slice(2)).toEqual([2, 3, 4]);
  });
  it('EMA is seeded with the SMA, then k = 2/(n+1)', () => {
    const e = ema([2, 4, 6, 8, 4], 3);
    nan(e[1]);
    close(e[2], 4); // (2+4+6)/3
    close(e[3], 6); // 8*0.5 + 4*0.5
    close(e[4], 5); // 4*0.5 + 6*0.5
  });
});

describe('oscillators', () => {
  it('RSI uses Wilder smoothing', () => {
    const r = rsi([1, 2, 3, 2, 3, 4], 2);
    nan(r[1]);
    close(r[2], 100); // no losses yet
    close(r[3], 50); // up 0.5 / down 0.5
    close(r[4], 75); // 0.75 / 0.25
    close(r[5], 87.5); // 0.875 / 0.125
  });
  it('MACD line / signal / histogram', () => {
    const m = macd([1, 2, 3, 4, 5, 6], 2, 3, 2);
    nan(m.line[1]);
    close(m.line[2], 0.5); // EMA2 = 2.5, EMA3 = 2
    close(m.line[5], 0.5);
    nan(m.signal[2]);
    close(m.signal[3], 0.5);
    close(m.hist[3], 0);
  });
  it('Stochastic %K / %D', () => {
    const s = stoch(B, 3, 1, 2);
    nan(s.k[1]);
    close(s.k[2], 75); // (11-8)/(12-8)
    close(s.k[3], 100 / 3); // (10-9)/(12-9)
    close(s.d[3], (75 + 100 / 3) / 2);
  });
  it('CCI', () => {
    const c = cci(B, 3);
    nan(c[1]);
    close(c[2], 87.5);
  });
  it('ATR (Wilder)', () => {
    const a = atr(B, 2);
    nan(a[0]);
    close(a[1], 2); // TR 2, 2
    close(a[2], 2.5); // TR 3
    close(a[3], 2.25); // TR 2
    close(a[4], 2.625); // TR 3
  });
  it('ADX / DMI', () => {
    const a = adx(B, 2);
    close(a.plusDI[2], 40);
    close(a.plusDI[3], 100 * 0.5 / 2.25);
    close(a.minusDI[3], 0);
    close(a.adx[3], 100);
    close(a.plusDI[4], 100 * 0.25 / 2.625);
    close(a.minusDI[4], 100 / 2.625);
    close(a.adx[4], 80); // DX = 60
  });
});

describe('bands and channels', () => {
  it('Bollinger uses population standard deviation', () => {
    const b = bollinger([1, 2, 3, 4, 5], 5, 2);
    close(b.basis[4], 3);
    close(b.upper[4], 3 + 2 * Math.SQRT2);
    close(b.lower[4], 3 - 2 * Math.SQRT2);
  });
  it('Supertrend', () => {
    const st = supertrend(B, 2, 1);
    nan(st.line[0]);
    expect(st.line.slice(1)).toEqual([8, 8, 8.75, 12]);
    expect(st.dir.slice(1)).toEqual([1, 1, 1, -1]);
  });
  it('Donchian', () => {
    const d = donchian(B, 3);
    nan(d.upper[1]);
    expect([d.upper[2], d.lower[2], d.basis[2]]).toEqual([12, 8, 10]);
    expect([d.upper[4], d.lower[4]]).toEqual([12, 8]);
  });
  it('Ichimoku basics', () => {
    const ic = ichimoku(B, 2, 3, 4, 26);
    close(ic.tenkan[1], 9.5);
    close(ic.kijun[2], 10);
    close(ic.spanA[2], 10.25);
    nan(ic.spanB[2]);
    close(ic.spanB[3], 10);
    expect(ic.chikou).toEqual(B.map((b) => b.close));
  });
  it('Heikin Ashi', () => {
    const ha = heikinAshi(B);
    expect(ha[0]).toMatchObject({ open: 9, close: 9, high: 10, low: 8 });
    expect(ha[1]).toMatchObject({ open: 9, close: 9.75, high: 11, low: 9 });
  });
  it('Fibonacci retracement over the lookback swing', () => {
    const f = fibRetracement(B, 3);
    const k50 = f.ratios.indexOf(0.5), k618 = f.ratios.indexOf(0.618);
    nan(f.values[k50][1]);
    expect(f.up[2]).toBe(true); // low (bar 0) then high (bar 2)
    close(f.values[k50][2], 10);
    close(f.values[k618][2], 12 - 4 * 0.618);
    expect(f.up[4]).toBe(false); // high (bar 3) then low (bar 4)
    close(f.values[k618][4], 8 + 4 * 0.618);
  });
});

describe('pivot points', () => {
  const TUE = 1704153600; // 2024-01-02 00:00 UTC (Tuesday)
  const bars: Bar[] = [
    { time: TUE, open: 2000, high: 2010, low: 1990, close: 2000 },
    { time: TUE + 3600, open: 2000, high: 2030, low: 2000, close: 2020 },
    { time: TUE + 7200, open: 2020, high: 2025, low: 2005, close: 2015 },
    { time: TUE + 86400, open: 2015, high: 2040, low: 2010, close: 2035 },
    { time: TUE + 86400 + 3600, open: 2035, high: 2036, low: 2030, close: 2031 },
  ];
  it('classic levels from the previous completed day only', () => {
    const pv = pivots(bars, 'D');
    for (let i = 0; i < 3; i++) nan(pv.p[i]);
    const P = (2030 + 1990 + 2015) / 3;
    close(pv.p[3], P);
    close(pv.r1[3], 2 * P - 1990);
    close(pv.s1[3], 2 * P - 2030);
    close(pv.r2[3], P + 40);
    close(pv.s2[3], P - 40);
    close(pv.r3[3], 2030 + 2 * (P - 1990));
    close(pv.s3[3], 1990 - 2 * (2030 - P));
    // the current day's own bars (high 2040) never leak into its pivot
    close(pv.p[4], P);
  });
  it('merges the Sunday-evening session into Monday; weeks start on Sunday', () => {
    const FRI = 1704412800 + 20 * 3600; // 2024-01-05 20:00
    const SUN = 1704585600 + 22 * 3600; // 2024-01-07 22:00
    const MON = 1704672000 + 3600; // 2024-01-08 01:00
    expect(pivotPeriodKey(SUN, 'D')).toBe(pivotPeriodKey(MON, 'D'));
    expect(pivotPeriodKey(FRI, 'D')).not.toBe(pivotPeriodKey(MON, 'D'));
    expect(pivotPeriodKey(SUN, 'W')).toBe(pivotPeriodKey(MON, 'W'));
    expect(pivotPeriodKey(FRI, 'W')).not.toBe(pivotPeriodKey(SUN, 'W'));
  });
});

describe('VWAP', () => {
  it('is undefined without volume (never faked)', () => {
    expect(hasVolume(B)).toBe(false);
    expect(vwap(B).every(Number.isNaN)).toBe(true);
  });
  it('volume-weights the typical price within a session', () => {
    const v = vwap([{ ...B[0], volume: 1 }, { ...B[1], volume: 3 }]);
    close(v[0], 9);
    close(v[1], (9 * 1 + 10 * 3) / 4);
  });
});

/** Deterministic pseudo-random walk (LCG) so the test never depends on Math.random. */
function walk(n: number, withVolume = false): Bar[] {
  let seed = 42, price = 2000;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const out: Bar[] = [];
  for (let i = 0; i < n; i++) {
    const open = price;
    const c = open + (rnd() - 0.5) * 8;
    const high = Math.max(open, c) + rnd() * 3, low = Math.min(open, c) - rnd() * 3;
    out.push({ time: 1704153600 + i * 3600, open, high, low, close: c, ...(withVolume ? { volume: Math.round(100 + rnd() * 900) } : {}) });
    price = c;
  }
  return out;
}

describe('no repaint', () => {
  const full = walk(400, true);
  const cut = 250;
  const part = full.slice(0, cut);
  const same = (a: number[], b: number[], label: string) => {
    for (let i = 0; i < cut; i++) {
      const x = a[i], y = b[i];
      if (Number.isNaN(x) || Number.isNaN(y)) expect(Number.isNaN(x) && Number.isNaN(y), `${label}[${i}]`).toBe(true);
      else expect(Math.abs(x - y), `${label}[${i}]`).toBeLessThan(1e-9);
    }
  };

  it('every builtin keeps values of closed bars when later bars are appended', () => {
    for (const def of BUILTINS) {
      const params = { ...defaultParams(def), ...(def.id === 'fib' ? { mode: 'Rolling' } : {}) };
      const a = def.compute(part, params, { tzOffsetSec: 0 });
      const b = def.compute(full, params, { tzOffsetSec: 0 });
      a.plots.forEach((p, k) => same(p.values, b.plots[k].values, `${def.id}.${p.id}`));
      for (const key of ['long', 'short'] as const) expect(b.signals[key].slice(0, cut), `${def.id}.${key}`).toEqual(a.signals[key]);
    }
  });

  it('ta primitives are causal', () => {
    same(rsi(part.map((b) => b.close), 14), rsi(full.map((b) => b.close), 14), 'rsi');
    same(adx(part, 14).adx, adx(full, 14).adx, 'adx');
    same(supertrend(part, 10, 3).line, supertrend(full, 10, 3).line, 'supertrend');
    same(pivots(part, 'W').p, pivots(full, 'W').p, 'pivots W');
    same(heikinAshi(part).map((b) => b.open), heikinAshi(full).map((b) => b.open), 'ha');
    same(vwap(part), vwap(full), 'vwap');
  });

  it('volume-dependent builtins add a note instead of values on spot feeds', () => {
    const spot = walk(50);
    for (const id of ['vwap', 'volume']) {
      const def = BUILTINS.find((d) => d.id === id)!;
      const o = def.compute(spot, defaultParams(def), { tzOffsetSec: 0 });
      expect(o.notes?.length, id).toBeGreaterThan(0);
      expect(o.plots[0].values.every(Number.isNaN), id).toBe(true);
    }
  });
});
