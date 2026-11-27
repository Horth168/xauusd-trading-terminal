/**
 * Ready-to-use strategy library: human-readable metadata + sensible backtest defaults for each deterministic
 * strategy in strategies.ts. Metadata describes the rules only — it never claims any performance.
 */
import type { IndicatorDef } from '../indicators/types';
import { defaultParams } from '../indicators/builtins';
import { DEFAULT_CONFIG, type BacktestConfig } from './engine';
import { STRATEGY_MAP } from './strategies';

export type StrategyCategory = 'Trend following' | 'Mean reversion' | 'Breakout' | 'Momentum' | 'Price action';

export interface LibraryStrategy {
  id: string;
  name: string;
  category: StrategyCategory;
  description: string;
  entry: string[];
  exit: string[];
  timeframe: string;
  altTimeframes: string[];
  stopLoss: string;
  takeProfit: string;
  riskReward: string;
  indicators: string[];
  /** Backtest defaults applied when the strategy is opened from the library. */
  defaults: { tf: string; days: number; sl: BacktestConfig['sl']; tp: BacktestConfig['tp']; exitOnSignal: boolean };
}

const atrSl = (value: number): BacktestConfig['sl'] => ({ mode: 'atr', value, atrLength: 14 });
const signalSl: BacktestConfig['sl'] = { mode: 'signal', value: 0, atrLength: 14 };
const rr = (value: number): BacktestConfig['tp'] => ({ mode: 'rr', levels: [{ value, closePct: 100 }], atrLength: 14 });
const noTp: BacktestConfig['tp'] = { mode: 'none', levels: [{ value: 2, closePct: 100 }], atrLength: 14 };

export const LIBRARY: LibraryStrategy[] = [
  {
    id: 'ema_9_20', name: 'EMA 9/20 Crossover', category: 'Momentum',
    description: 'Short-term momentum: trades the moment the fast 9 EMA crosses the 20 EMA on a closed candle.',
    entry: ['Long: EMA 9 crosses above EMA 20 on candle close', 'Short: EMA 9 crosses below EMA 20 on candle close', 'Optional trend filter EMA (off by default)'],
    exit: ['Opposite crossover closes the trade', 'Stop loss or take profit, whichever is touched first'],
    timeframe: 'M15', altTimeframes: ['M5', 'H1'], stopLoss: '1.5 × ATR(14) from entry', takeProfit: '2R (2 × stop distance)', riskReward: '1 : 2',
    indicators: ['EMA 9', 'EMA 20', 'ATR 14'],
    defaults: { tf: 'M15', days: 90, sl: atrSl(1.5), tp: rr(2), exitOnSignal: true },
  },
  {
    id: 'ema_50_200', name: 'EMA 50/200 Trend Following', category: 'Trend following',
    description: 'Follows the dominant trend: enters on the 50/200 cross and re-enters on pullbacks through the 50 EMA while the trend holds.',
    entry: ['Long: EMA 50 crosses above EMA 200, or close crosses back above EMA 50 while EMA 50 > EMA 200', 'Short: mirror conditions'],
    exit: ['Opposite 50/200 crossover', 'Stop loss or 3R target'],
    timeframe: 'H1', altTimeframes: ['M30', 'H4'], stopLoss: '2 × ATR(14)', takeProfit: '3R', riskReward: '1 : 3',
    indicators: ['EMA 50', 'EMA 200', 'ATR 14'],
    defaults: { tf: 'H1', days: 180, sl: atrSl(2), tp: rr(3), exitOnSignal: true },
  },
  {
    id: 'rsi_reversion', name: 'RSI 30/70 Reversal', category: 'Mean reversion',
    description: 'Fades stretched moves: buys when RSI climbs back above 30, sells when it falls back below 70.',
    entry: ['Long: RSI(14) crosses up through 30', 'Short: RSI(14) crosses down through 70'],
    exit: ['RSI returns to 50 (mean)', 'Stop loss or 2R target'],
    timeframe: 'M15', altTimeframes: ['M5', 'H1'], stopLoss: '1.5 × ATR(14)', takeProfit: '2R, or exit at RSI 50', riskReward: '1 : 2 (often closed earlier at RSI 50)',
    indicators: ['RSI 14', 'ATR 14'],
    defaults: { tf: 'M15', days: 90, sl: atrSl(1.5), tp: rr(2), exitOnSignal: true },
  },
  {
    id: 'macd_cross', name: 'MACD Crossover', category: 'Momentum',
    description: 'MACD line / signal line cross, optionally only buying below and selling above the zero line (pullback in trend).',
    entry: ['Long: MACD crosses above signal (below zero when the filter is on)', 'Short: MACD crosses below signal (above zero when the filter is on)'],
    exit: ['Opposite MACD/signal cross', 'Stop loss or 2R target'],
    timeframe: 'H1', altTimeframes: ['M15', 'H4'], stopLoss: '1.5 × ATR(14)', takeProfit: '2R', riskReward: '1 : 2',
    indicators: ['MACD 12/26/9', 'ATR 14'],
    defaults: { tf: 'H1', days: 120, sl: atrSl(1.5), tp: rr(2), exitOnSignal: true },
  },
  {
    id: 'bb_reversion', name: 'Bollinger Band Reversion', category: 'Mean reversion',
    description: 'Buys a close back inside the lower band and sells a close back inside the upper band, targeting the middle band.',
    entry: ['Long: close crosses back above the lower band (20, 2σ)', 'Short: close crosses back below the upper band'],
    exit: ['Close crosses the basis (20 SMA)', 'Stop loss or 1.5R target'],
    timeframe: 'M15', altTimeframes: ['M5', 'H1'], stopLoss: '1.5 × ATR(14)', takeProfit: '1.5R, or exit at the basis', riskReward: '1 : 1.5',
    indicators: ['Bollinger Bands 20/2', 'ATR 14'],
    defaults: { tf: 'M15', days: 90, sl: atrSl(1.5), tp: rr(1.5), exitOnSignal: true },
  },
  {
    id: 'supertrend_follow', name: 'Supertrend Trend Following', category: 'Trend following',
    description: 'Stays with the Supertrend direction: enters on a flip and exits on the next opposite flip.',
    entry: ['Long: Supertrend (10, 3) flips bullish on close', 'Short: Supertrend flips bearish on close'],
    exit: ['Opposite Supertrend flip', 'Stop at the Supertrend line of the signal candle'],
    timeframe: 'H1', altTimeframes: ['M15', 'H4'], stopLoss: 'Supertrend line at the signal candle (structural)', takeProfit: 'None — exit on flip (trend riding)', riskReward: 'Open-ended',
    indicators: ['Supertrend 10/3 (ATR based)'],
    defaults: { tf: 'H1', days: 120, sl: signalSl, tp: noTp, exitOnSignal: true },
  },
  {
    id: 'stoch_cci', name: 'Stochastic + CCI Confirmation', category: 'Momentum',
    description: 'Two-oscillator confirmation: a Stochastic cross out of an extreme only counts if CCI also recovers through ±100.',
    entry: ['Long: %K crosses above %D after being below 20, and CCI(20) crossed above -100 within 3 bars', 'Short: %K crosses below %D after being above 80, and CCI crossed below +100 within 3 bars'],
    exit: ['Opposite Stochastic cross from the other extreme', 'Stop loss or 1.5R target'],
    timeframe: 'M15', altTimeframes: ['M5', 'H1'], stopLoss: '1.5 × ATR(14)', takeProfit: '1.5R', riskReward: '1 : 1.5',
    indicators: ['Stochastic 14/3/3', 'CCI 20', 'ATR 14'],
    defaults: { tf: 'M15', days: 90, sl: atrSl(1.5), tp: rr(1.5), exitOnSignal: true },
  },
  {
    id: 'atr_breakout', name: 'ATR Breakout', category: 'Breakout',
    description: 'Volatility breakout: trades a close outside an EMA ± 2 ATR envelope, exiting when price falls back to the EMA.',
    entry: ['Long: close crosses above EMA(20) + 2 × ATR(14)', 'Short: close crosses below EMA(20) − 2 × ATR(14)'],
    exit: ['Close crosses back through the EMA basis', 'Stop loss or 2R target'],
    timeframe: 'H1', altTimeframes: ['M15', 'H4'], stopLoss: '1.5 × ATR(14)', takeProfit: '2R', riskReward: '1 : 2',
    indicators: ['EMA 20', 'ATR 14'],
    defaults: { tf: 'H1', days: 120, sl: atrSl(1.5), tp: rr(2), exitOnSignal: true },
  },
  {
    id: 'donchian_breakout', name: 'Donchian Breakout', category: 'Breakout',
    description: 'Classic channel breakout: buys a close above the prior 20-bar high, sells a close below the prior 20-bar low.',
    entry: ['Long: close above the highest high of the previous 20 candles', 'Short: close below the lowest low of the previous 20 candles'],
    exit: ['Close through the opposite 10-bar channel', 'Stop at the 10-bar exit channel of the signal candle'],
    timeframe: 'H1', altTimeframes: ['H4', 'M30'], stopLoss: 'Opposite 10-bar Donchian channel (structural)', takeProfit: '2R', riskReward: '1 : 2',
    indicators: ['Donchian channel 20 / 10'],
    defaults: { tf: 'H1', days: 180, sl: signalSl, tp: rr(2), exitOnSignal: true },
  },
  {
    id: 'mtf_trend', name: 'Multi-Timeframe Trend Following', category: 'Trend following',
    description: 'Higher-timeframe bias (aggregated from the same real candles, CLOSED candles only) with pullback entries on the test timeframe.',
    entry: ['Bias: last closed H4 candle above a rising EMA 50 (bullish) or below a falling EMA 50 (bearish)', 'Long: bullish bias and close crosses above EMA 20 while above EMA 50', 'Short: mirror conditions'],
    exit: ['Higher-timeframe bias turns against the trade', 'Stop loss or 2R target'],
    timeframe: 'M15', altTimeframes: ['M30', 'H1 (with D1 bias)'], stopLoss: '1.5 × ATR(14)', takeProfit: '2R', riskReward: '1 : 2',
    indicators: ['EMA 50 (higher TF)', 'EMA 20 / 50 (entry TF)', 'ATR 14'],
    defaults: { tf: 'M15', days: 90, sl: atrSl(1.5), tp: rr(2), exitOnSignal: true },
  },
  {
    id: 'smc_bos_fvg', name: 'Smart Money Concepts (BOS + FVG/OB)', category: 'Price action',
    description: 'Break of structure on a confirmed swing, then a retrace into the fair value gap (or order block) that caused it. Pure OHLC price patterns — no order-flow data.',
    entry: ['A close breaks the last confirmed swing high (bullish BOS/CHoCH) or low (bearish)', 'Zone: newest FVG within 10 bars of the break, else the last opposite candle (order block)', 'Long: within 30 bars price trades into the zone and closes bullish without closing below it (short mirrored)'],
    exit: ['Opposite structure break', 'Stop beyond the zone / signal candle extreme, target 2R'],
    timeframe: 'M15', altTimeframes: ['M5', 'H1'], stopLoss: 'Beyond the FVG/OB and signal candle extreme + 0.2 ATR (structural)', takeProfit: '2R', riskReward: '1 : 2',
    indicators: ['Swing structure (3-bar fractals)', 'Fair value gaps', 'Order blocks', 'ATR 14'],
    defaults: { tf: 'M15', days: 90, sl: signalSl, tp: rr(2), exitOnSignal: true },
  },
  {
    id: 'liquidity_sweep', name: 'Liquidity Sweep Reversal', category: 'Price action',
    description: 'Fades stop runs: a wick through a confirmed swing high/low that closes back inside the range is treated as a liquidity sweep.',
    entry: ['Short: candle wicks above a confirmed, untouched swing high (≤ 100 bars old) and closes back below it in its lower half', 'Long: mirror below a swing low'],
    exit: ['Opposite sweep', 'Stop beyond the sweep wick + 0.1 ATR, target 2R'],
    timeframe: 'M15', altTimeframes: ['M5', 'H1'], stopLoss: 'Beyond the sweep candle extreme (structural)', takeProfit: '2R', riskReward: '1 : 2',
    indicators: ['Swing highs / lows (5-bar fractals)', 'ATR 14'],
    defaults: { tf: 'M15', days: 90, sl: signalSl, tp: rr(2), exitOnSignal: true },
  },
];

export const LIBRARY_MAP = new Map(LIBRARY.map((s) => [s.id, s]));

export function libraryDef(id: string): IndicatorDef | undefined {
  return STRATEGY_MAP.get(id);
}

export function libraryParams(id: string): Record<string, any> {
  const d = STRATEGY_MAP.get(id);
  return d ? defaultParams(d) : {};
}

/** Engine config for a library strategy: user costs/account settings kept, strategy SL/TP/exit defaults applied. */
export function libraryConfig(id: string, base: BacktestConfig = DEFAULT_CONFIG): BacktestConfig {
  const m = LIBRARY_MAP.get(id);
  if (!m) return base;
  return { ...base, sl: m.defaults.sl, tp: m.defaults.tp, exitOnSignal: m.defaults.exitOnSignal, reverseOnOpposite: false };
}
