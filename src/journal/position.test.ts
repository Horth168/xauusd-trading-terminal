import { describe, expect, it } from 'vitest';
import { calcPosition, floorToStep, type PositionInput } from './position';

const base: PositionInput = { side: 'buy', balance: 1000, riskPct: 1, entry: 3650, sl: 3645, contractSize: 100, spread: 0 };

describe('floorToStep', () => {
  it('rounds down, never up', () => {
    expect(floorToStep(0.019047, 0.01)).toBe(0.01);
    expect(floorToStep(0.02, 0.01)).toBe(0.02);
    expect(floorToStep(0.0199999999999, 0.01)).toBe(0.02); // float noise
    expect(floorToStep(1.239, 0.1)).toBe(1.2);
    expect(floorToStep(0, 0.01)).toBe(0);
  });
});

describe('calcPosition', () => {
  it('1 % of $1000 with a $5 stop on 100 oz → 0.02 lots, $10.00 risk', () => {
    const r = calcPosition(base);
    expect(r.ok).toBe(true);
    expect(r.riskBudget).toBe(10);
    expect(r.stopDistance).toBe(5);
    expect(r.stopPoints).toBe(500);
    expect(r.lots).toBe(0.02);
    expect(r.riskUsd).toBe(10);
    expect(r.riskPctActual).toBe(1);
  });

  it('adds the assumed spread to the stop: 10 / (5.25 × 100) = 0.019 → 0.01 lots, real risk $5.25', () => {
    const r = calcPosition({ ...base, spread: 0.25 });
    expect(r.effectiveDistance).toBe(5.25);
    expect(r.lots).toBe(0.01);
    expect(r.riskUsd).toBe(5.25);
    expect(r.riskUsdNoSpread).toBe(5);
    expect(r.riskUsd).toBeLessThanOrEqual(r.riskBudget);
  });

  it('fixed $ risk mode', () => {
    const r = calcPosition({ ...base, riskPct: null, riskUsd: 50, sl: 3640 }); // 50 / (10 × 100) = 0.05
    expect(r.lots).toBe(0.05);
    expect(r.riskUsd).toBe(50);
    expect(r.riskPctActual).toBe(5);
  });

  it('TP rewards and R multiples', () => {
    const r = calcPosition({ ...base, tp1: 3660, tp2: 3665, tp3: 3675 });
    expect(r.targets.map((t) => t.rewardUsd)).toEqual([20, 30, 50]); // 10/15/25 × 0.02 × 100
    expect(r.targets.map((t) => t.r)).toEqual([2, 3, 5]);
    const s = calcPosition({ ...base, spread: 0.25, tp1: 3660 }); // $10 reward / $5.25 risk
    expect(s.targets[0].rewardUsd).toBe(10);
    expect(s.targets[0].r).toBe(1.9);
  });

  it('SELL: SL must be above entry; valid SELL computes', () => {
    const bad = calcPosition({ ...base, side: 'sell' });
    expect(bad.ok).toBe(false);
    expect(bad.errors.join(' ')).toMatch(/SELL the stop loss must be above/);
    const good = calcPosition({ ...base, side: 'sell', sl: 3655, tp1: 3640 });
    expect(good.ok).toBe(true);
    expect(good.lots).toBe(0.02);
    expect(good.targets[0].r).toBe(2);
  });

  it('BUY with SL above entry, zero distance and TP on the wrong side are errors', () => {
    expect(calcPosition({ ...base, sl: 3655 }).errors.join(' ')).toMatch(/BUY the stop loss must be below/);
    expect(calcPosition({ ...base, sl: 3650 }).errors.join(' ')).toMatch(/zero distance/);
    expect(calcPosition({ ...base, tp1: 3640 }).errors.join(' ')).toMatch(/TP1 must be above/);
  });

  it('rejects non-positive inputs', () => {
    expect(calcPosition({ ...base, balance: 0 }).ok).toBe(false);
    expect(calcPosition({ ...base, riskPct: -1 }).ok).toBe(false);
    expect(calcPosition({ ...base, entry: 0 }).ok).toBe(false);
    expect(calcPosition({ ...base, contractSize: 0 }).ok).toBe(false);
    expect(calcPosition({ ...base, riskPct: null, riskUsd: 0 }).ok).toBe(false);
    expect(calcPosition({ ...base, spread: -0.1 }).ok).toBe(false);
  });

  it('warns when even the minimum lot exceeds the risk and shows its real risk', () => {
    // 0.5 % of 1000 = $5; 0.01 lot × 10.25 × 100 = $10.25
    const r = calcPosition({ ...base, riskPct: 0.5, sl: 3640, spread: 0.25 });
    expect(r.ok).toBe(true);
    expect(r.belowMinLot).toBe(true);
    expect(r.lots).toBe(0);
    expect(r.riskUsd).toBe(0);
    expect(r.minLotRiskUsd).toBe(10.25);
    expect(r.warnings[0]).toMatch(/\$10\.25 \(1\.0[23] % of balance\)/); // 1.025 % (float rounding)
  });

  it('caps at the maximum lot', () => {
    const r = calcPosition({ ...base, balance: 1_000_000, maxLot: 5 }); // 10000 / 500 = 20 lots → 5
    expect(r.lots).toBe(5);
    expect(r.cappedAtMax).toBe(true);
    expect(r.riskUsd).toBe(2500);
  });
});
