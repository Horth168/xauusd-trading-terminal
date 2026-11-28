/**
 * Position-size maths (pure, no React). AUREX never places trades: this only tells the user what lot size keeps a
 * trade inside their chosen risk so they can enter it on their broker themselves.
 *
 *   stop distance (price)      = |entry − sl|
 *   effective stop distance    = stop distance + assumed spread   (conservative: the spread is paid on top of the stop)
 *   $ risk at L lots           = effective stop distance × L × contractSize
 *   lots                       = floor( riskBudget / (effective stop distance × contractSize) / lotStep ) × lotStep
 *   $ reward at TPn            = |TPn − entry| × lots × contractSize
 *   R multiple at TPn          = $ reward / actual $ risk
 */

export type PositionSide = 'buy' | 'sell';

export interface PositionInput {
  side: PositionSide;
  /** account balance in USD (required for % risk; optional for $ risk, then only used to show the % of balance) */
  balance?: number | null;
  /** risk as % of balance (e.g. 1 = 1 %). Used when riskUsd is not given. */
  riskPct?: number | null;
  /** fixed $ risk. Takes precedence over riskPct when given. */
  riskUsd?: number | null;
  entry: number;
  sl: number;
  tp1?: number | null;
  tp2?: number | null;
  tp3?: number | null;
  /** ounces per lot (XAUUSD standard lot = 100 oz) */
  contractSize: number;
  /** assumed spread in price units, added to the stop distance (default 0) */
  spread?: number | null;
  lotStep?: number;
  minLot?: number;
  maxLot?: number | null;
  /** price value of one point (XAUUSD with 2 decimals: 0.01) */
  pointSize?: number;
}

export interface TargetResult {
  label: 'TP1' | 'TP2' | 'TP3';
  price: number;
  /** price distance from entry */
  distance: number;
  /** $ reward at the calculated lot size */
  rewardUsd: number;
  /** reward / actual $ risk (null when no lots) */
  r: number | null;
  /** false when the TP is on the wrong side of entry */
  valid: boolean;
}

export interface PositionResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  /** lot size rounded DOWN to lotStep (0 when even the minimum lot exceeds the risk) */
  lots: number;
  /** unrounded lot size */
  rawLots: number;
  /** $ the user allowed to risk */
  riskBudget: number;
  /** actual $ risk at `lots`, incl. the assumed spread */
  riskUsd: number;
  /** actual $ risk at `lots` from the stop distance alone (no spread) */
  riskUsdNoSpread: number;
  /** actual risk as % of balance (null without a balance) */
  riskPctActual: number | null;
  /** |entry − sl| */
  stopDistance: number;
  /** stop distance + spread */
  effectiveDistance: number;
  /** stop distance in points */
  stopPoints: number;
  spread: number;
  /** $ risk of one minimum lot (incl. spread) */
  minLotRiskUsd: number;
  /** true when even the minimum lot risks more than the budget */
  belowMinLot: boolean;
  /** true when the lot size was capped at maxLot */
  cappedAtMax: boolean;
  targets: TargetResult[];
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const decimalsOf = (step: number) => {
  const s = String(step);
  if (s.includes('e-')) return Number(s.split('e-')[1]);
  return s.includes('.') ? s.split('.')[1].length : 0;
};
const roundTo = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

/** Rounds a lot size DOWN to the broker's lot step (tolerates float noise such as 0.019999999 → 0.02). */
export function floorToStep(lots: number, step: number): number {
  if (!(step > 0) || !fin(lots) || lots <= 0) return 0;
  const n = Math.floor(lots / step + 1e-9);
  return roundTo(n * step, decimalsOf(step));
}

export function calcPosition(input: PositionInput): PositionResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const lotStep = input.lotStep ?? 0.01;
  const minLot = input.minLot ?? lotStep;
  const pointSize = input.pointSize ?? 0.01;
  const spread = fin(input.spread) && input.spread > 0 ? input.spread : 0;
  const { side, entry, sl, contractSize } = input;
  const balance = fin(input.balance) ? input.balance : null;
  const usdMode = fin(input.riskUsd);

  if (fin(input.spread) && input.spread < 0) errors.push('Spread cannot be negative.');
  if (!fin(entry) || entry <= 0) errors.push('Entry price must be greater than 0.');
  if (!fin(sl) || sl <= 0) errors.push('Stop loss must be greater than 0.');
  if (!fin(contractSize) || contractSize <= 0) errors.push('Contract size must be greater than 0.');
  if (!(lotStep > 0)) errors.push('Lot step must be greater than 0.');
  if (!(minLot > 0)) errors.push('Minimum lot must be greater than 0.');
  if (input.maxLot != null && !(input.maxLot > 0)) errors.push('Maximum lot must be greater than 0.');

  let riskBudget = 0;
  if (usdMode) {
    if (input.riskUsd! <= 0) errors.push('Risk amount must be greater than 0.');
    else riskBudget = input.riskUsd!;
    if (balance != null && balance <= 0) errors.push('Balance must be greater than 0.');
  } else {
    if (balance == null || balance <= 0) errors.push('Balance must be greater than 0.');
    if (!fin(input.riskPct) || input.riskPct <= 0) errors.push('Risk % must be greater than 0.');
    else if (input.riskPct > 100) errors.push('Risk % cannot exceed 100 %.');
    if (balance != null && balance > 0 && fin(input.riskPct) && input.riskPct > 0) riskBudget = (balance * input.riskPct) / 100;
  }

  if (fin(entry) && fin(sl) && entry > 0 && sl > 0) {
    if (entry === sl) errors.push('Stop loss cannot equal the entry price (zero distance).');
    else if (side === 'buy' && sl > entry) errors.push('For a BUY the stop loss must be below the entry.');
    else if (side === 'sell' && sl < entry) errors.push('For a SELL the stop loss must be above the entry.');
  }
  if (balance != null && riskBudget > balance && balance > 0) warnings.push('Risk is larger than the account balance.');

  const stopDistance = fin(entry) && fin(sl) ? Math.abs(entry - sl) : 0;
  const effectiveDistance = stopDistance + spread;

  // Targets (validated independently: a TP on the wrong side is an error but still listed)
  const tps: [TargetResult['label'], number | null | undefined][] = [['TP1', input.tp1], ['TP2', input.tp2], ['TP3', input.tp3]];
  const tpChecks = tps.filter(([, p]) => fin(p) && p! > 0).map(([label, p]) => {
    const price = p as number;
    const valid = side === 'buy' ? price > entry : price < entry;
    if (fin(entry) && entry > 0 && !valid) errors.push(`${label} must be ${side === 'buy' ? 'above' : 'below'} the entry for a ${side.toUpperCase()}.`);
    return { label, price, valid };
  });

  const base: PositionResult = {
    ok: false, errors, warnings, lots: 0, rawLots: 0, riskBudget: roundTo(riskBudget, 2), riskUsd: 0, riskUsdNoSpread: 0, riskPctActual: null,
    stopDistance: roundTo(stopDistance, 5), effectiveDistance: roundTo(effectiveDistance, 5), stopPoints: Math.round(stopDistance / pointSize),
    spread, minLotRiskUsd: 0, belowMinLot: false, cappedAtMax: false,
    targets: tpChecks.map((t) => ({ ...t, distance: fin(entry) ? roundTo(Math.abs(t.price - entry), 5) : 0, rewardUsd: 0, r: null })),
  };
  if (errors.length) return base;

  const perLot = effectiveDistance * contractSize; // $ risk of 1.00 lot
  const rawLots = riskBudget / perLot;
  let lots = floorToStep(rawLots, lotStep);
  const minLotRiskUsd = roundTo(minLot * perLot, 2);
  let belowMinLot = false;
  let cappedAtMax = false;
  if (lots < minLot - 1e-12) {
    belowMinLot = true;
    lots = 0;
    const pctTxt = balance && balance > 0 ? ` (${roundTo((minLot * perLot * 100) / balance, 2)} % of balance)` : '';
    warnings.push(`Even the minimum ${minLot} lot risks $${minLotRiskUsd.toFixed(2)}${pctTxt}, more than your $${riskBudget.toFixed(2)} risk. Widen your risk, tighten the stop, or skip the trade.`);
  }
  if (input.maxLot != null && lots > input.maxLot) {
    lots = floorToStep(input.maxLot, lotStep);
    cappedAtMax = true;
    warnings.push(`Lot size capped at the maximum of ${input.maxLot} lots.`);
  }

  const riskUsd = roundTo(lots * perLot, 2);
  const riskUsdNoSpread = roundTo(lots * stopDistance * contractSize, 2);
  const targets = base.targets.map((t) => {
    const rewardUsd = t.valid ? roundTo(t.distance * lots * contractSize, 2) : 0;
    return { ...t, rewardUsd, r: t.valid && riskUsd > 0 ? roundTo(rewardUsd / riskUsd, 2) : null };
  });

  return {
    ...base,
    ok: true,
    lots,
    rawLots,
    riskUsd,
    riskUsdNoSpread,
    riskPctActual: balance && balance > 0 ? roundTo((riskUsd * 100) / balance, 2) : null,
    minLotRiskUsd,
    belowMinLot,
    cappedAtMax,
    targets,
  };
}
