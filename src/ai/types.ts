/**
 * Shared types for the AI Gold Analyst. Every number in a report comes from deterministic code in src/ai;
 * the optional LLM only explains these structures. Analysis-only: nothing here can place or modify orders.
 */
import type { Bar } from '../market/types';

export type Side = 'BUY' | 'SELL';
export type Decision = Side | 'WAIT';
export type Bias = 'bullish' | 'bearish' | 'neutral';
export type AnalysisTf = 'M1' | 'M5' | 'M15' | 'H1' | 'H4' | 'D1';

export type SignalStatus = 'WATCHING' | 'SETUP_FORMING' | 'CONFIRMED' | 'WAIT' | 'INVALIDATED' | 'EXPIRED';
export type SignalOutcome = 'OPEN' | 'PENDING_ENTRY' | 'TP1_HIT' | 'TP2_HIT' | 'TP3_HIT' | 'SL_HIT' | 'EXPIRED' | 'CANCELLED' | 'AMBIGUOUS';

/**
 * The nine lifecycle labels shown to the user. Derived (never stored) from status + outcome by `displayStatus()`
 * in signals.ts, so legacy records render too.
 */
export type DisplayStatus = 'WAITING' | 'CONFIRMED' | 'ACTIVE' | 'TP1 HIT' | 'TP2 HIT' | 'TP3 HIT' | 'STOP LOSS HIT' | 'CANCELLED' | 'EXPIRED';

/** 'mt5' only appears in records created before the MT5 bridge was removed. */
export type DataSourceKind = 'pyth' | 'twelvedata' | 'goldapi' | 'mt5';

export interface MarketSnapshot {
  source: DataSourceKind;
  /**
   * The price is fresh enough to act on (streamed, or polled within its expected interval) AND the gold market is
   * open. Only fresh data may produce CONFIRMED signals; stale/closed data gives WAIT with the reason.
   */
  fresh: boolean;
  /** @deprecated legacy field from MT5 records; read `fresh` */
  live?: boolean;
  freshness?: 'live' | 'delayed' | 'stale' | 'closed';
  /** age of the price in seconds when the snapshot was taken */
  ageSec?: number;
  bid: number;
  ask: number;
  spread: number; // price units
  /** true when the source has no bid/ask and `spread` is the user's assumed broker spread */
  spreadAssumed?: boolean;
  digits: number;
  /** unix seconds of the last market update */
  updatedAt: number;
  server?: string;
  symbol?: string;
}

/** Candles per timeframe, oldest first. May include the forming bar; the engine drops it. */
export type CandleSet = Partial<Record<AnalysisTf, Bar[]>>;

export interface Evidence {
  label: string;
  detail: string;
  /** which direction this evidence supports */
  supports: 'BUY' | 'SELL' | 'neutral';
  weight?: number;
}

export interface Swing { index: number; time: number; price: number; kind: 'high' | 'low' }

export interface StructureEvent {
  kind: 'BOS' | 'CHOCH';
  direction: 'bullish' | 'bearish';
  index: number;
  time: number;
  level: number; // broken swing level
}

export interface Level { price: number; kind: 'support' | 'resistance'; touches: number; lastTime: number }

export interface LiquidityPool { price: number; side: 'buy' | 'sell'; touches: number; firstTime: number; lastTime: number }

export interface Sweep {
  time: number; index: number; side: 'buy' | 'sell'; level: number; extreme: number;
  /** true when the swept level was resting liquidity (equal highs/lows), not just a single swing */
  pool?: boolean;
}

/** Equal highs (EQH) / equal lows (EQL): two confirmed swings within 0.1 ATR. `taken` = traded through since. */
export interface EqualLevel { kind: 'EQH' | 'EQL'; price: number; firstTime: number; lastTime: number; lastIndex: number; taken: boolean }

/**
 * Inducement (deterministic definition): after the latest BOS/CHOCH, the most recent INTERNAL swing (1-bar pivot)
 * against the break direction that formed after the break and lies between the protected swing and price —
 * e.g. for a bullish break, the last internal swing low after the break that is above the protected swing low.
 * It is `swept` once a later closed candle trades beyond it (low below it for bullish).
 */
export interface Inducement { direction: 'bullish' | 'bearish'; price: number; index: number; time: number; protectedLevel: number; swept: boolean; sweptIndex: number | null }

/** Dealing range = last confirmed swing high & swing low; premium above 55 %, discount below 45 %. */
export interface DealingRange { high: number; low: number; equilibrium: number; pct: number; zone: 'premium' | 'discount' | 'equilibrium' | 'unknown' }

export interface Zone {
  /** FVG = fair value gap, OB = order block, SD = supply (bearish) / demand (bullish) base before a displacement */
  kind: 'FVG' | 'OB' | 'SD';
  direction: 'bullish' | 'bearish';
  top: number;
  bottom: number;
  time: number; // creation candle time
  index: number;
  mitigated: boolean;
}

export interface TfStructure {
  tf: AnalysisTf;
  bias: Bias;
  trendLabel: string; // e.g. "HH + HL (bullish)"
  swings: Swing[];
  events: StructureEvent[];
  levels: Level[];
  pools: LiquidityPool[];
  sweeps: Sweep[];
  lastClose: number;
  lastTime: number;
}

export interface IndicatorSnapshot {
  tf: AnalysisTf;
  time: number;
  close: number;
  ema12: number;
  ema26: number;
  stochK: number;
  stochD: number;
  stochKPrev: number;
  stochDPrev: number;
  cci: number;
  cciPrev: number;
  atr: number;
  rsi: number;
  adx: number;
  plusDI: number;
  minusDI: number;
  volume: number | null;
  volumeAvg: number | null;
  // ---- extended coverage (optional: reports stored before AUREX lack them) ----
  ema9?: number; ema20?: number; ema50?: number; ema100?: number; ema200?: number;
  macd?: number; macdSignal?: number; macdHist?: number;
  bbUpper?: number; bbMid?: number; bbLower?: number;
  supertrend?: number; supertrendDir?: 1 | -1 | null;
  /** session VWAP — null when the source carries no real volume (spot XAU/USD feeds) */
  vwap?: number | null;
}

/** One row of the multi-timeframe table (D1 → entry TF). Role names come from AiConfig.mtf. */
export interface MtfRow {
  tf: AnalysisTf;
  role: 'direction' | 'structure' | 'bias' | 'setup' | 'entry' | 'context';
  bias: Bias;
  trendLabel: string;
  bars: number;
  lastClose: number | null;
  lastTime: number | null;
  lastEvent: { kind: 'BOS' | 'CHOCH'; direction: 'bullish' | 'bearish'; level: number; time: number } | null;
  support: number | null;
  resistance: number | null;
  emaStack: 'bullish' | 'bearish' | 'mixed' | 'n/a';
  rsi: number | null;
  adx: number | null;
  atr: number | null;
  /** fewer closed candles than the analysis needs */
  insufficient: boolean;
}

export interface AgentReport {
  agent: 'structure' | 'indicators' | 'smc' | 'mtf' | 'risk' | 'reviewer';
  title: string;
  verdict: Bias | 'pass' | 'fail';
  /** 0..20 contribution to the evidence score for the proposed side */
  score: number;
  maxScore: number;
  summary: string;
  evidence: Evidence[];
  warnings: string[];
  data?: Record<string, unknown>;
}

export interface Candidate {
  side: Side;
  strategy: string; // strategy id
  strategyName: string;
  entryType: 'market' | 'limit' | 'breakout' | 'retest';
  /** conditions checked by the strategy */
  conditions: { label: string; met: boolean; mandatory: boolean; detail: string }[];
  /** preferred entry zone from the strategy (e.g. OB/FVG), optional */
  zone?: { low: number; high: number; source: string };
  /** script/explicit stop/target if provided */
  sl?: number;
  tp?: number;
  triggerTime: number;
}

export interface TradePlan {
  side: Side;
  entryType: Candidate['entryType'];
  entryLow: number;
  entryHigh: number;
  entryRef: number; // price used for R calculations (worst side of zone incl. spread)
  sl: number;
  slMethod: string;
  tp1: number;
  tp2: number;
  /** third target (records created before AUREX have none) */
  tp3?: number;
  tpMethod: string;
  risk: number; // price distance
  rr1: number;
  rr2: number;
  rr3?: number;
  blockingLevel: number | null;
  invalidation: string;
  calc: string[]; // human-readable calculation steps
}

export interface ScoreBreakdown { trend: number; structure: number; indicators: number; liquidity: number; risk: number; total: number }

export interface AnalysisReport {
  id: string;
  createdAt: number; // unix seconds
  symbol: string;
  market: MarketSnapshot;
  entryTf: AnalysisTf;
  barTime: number; // close-time anchor: open time of last CLOSED entry-TF bar
  decision: Decision;
  status: SignalStatus;
  strategy: string | null;
  strategyName: string | null;
  plan: TradePlan | null;
  score: ScoreBreakdown;
  minScore: number;
  biases: Partial<Record<AnalysisTf, Bias>>;
  agents: AgentReport[];
  candidates: { strategy: string; side: Side | null; met: number; total: number; status: SignalStatus }[];
  reasonsFor: string[];
  reasonsAgainst: string[];
  waitReasons: string[];
  configHash: string;
  limitations: string[];
  overlay: AiOverlay;
  // ---- AUREX additions (optional: older stored reports lack them) ----
  /** D1 → entry TF table */
  mtf?: MtfRow[];
  /** bias of the configured direction timeframe (D1 by default) */
  htfDirection?: Bias;
  /** met conditions of the chosen strategy + supporting evidence, as short lines */
  confirmations?: string[];
  /** when a CONFIRMED setup stops being actionable if not filled (unix s) */
  expiresAt?: number | null;
  /** data warnings (stale, closed, insufficient candles on a timeframe) */
  dataWarnings?: string[];
  /** Observations from the still-forming candle. Never used by rules; always flagged unconfirmed. */
  intrabar?: { unconfirmed: true; note: string }[];
}

/** Everything the chart needs to draw the AI analysis. */
export interface AiOverlay {
  tf: AnalysisTf;
  levels: Level[];
  events: StructureEvent[];
  sweeps: Sweep[];
  zones: Zone[];
  pools: LiquidityPool[];
  plan: TradePlan | null;
}

export interface SignalRecord {
  id: string;
  createdAt: number;
  updatedAt: number;
  side: Side;
  status: SignalStatus;
  outcome: SignalOutcome;
  strategy: string;
  strategyName: string;
  entryTf: AnalysisTf;
  barTime: number;
  plan: TradePlan;
  score: ScoreBreakdown;
  market: MarketSnapshot;
  reasonsFor: string[];
  reasonsAgainst: string[];
  biases: Partial<Record<AnalysisTf, Bias>>;
  reportId: string;
  /** recent entry-TF candles stored with the signal so its chart is reproducible */
  candles: Bar[];
  filledAt?: number | null;
  fillPrice?: number | null;
  closedAt?: number | null;
  exitPrice?: number | null;
  mfe?: number; // price units
  mae?: number;
  timeToTargetSec?: number | null;
  statusReason?: string;
  notified?: boolean;
  // ---- AUREX additions (optional for legacy records) ----
  /** entry must fill before this time (unix s) or the signal expires */
  expiresAt?: number;
  /** timestamp of the market data the signal was generated from (unix s) */
  marketTime?: number;
  /** bias of the direction timeframe (D1 by default) at signal time */
  htfDirection?: Bias;
  /** technical confirmations that were met */
  confirmations?: string[];
  /** candle times at which TP1/TP2/TP3 were reached (resume points for tracking) */
  tp1At?: number | null;
  tp2At?: number | null;
  tp3At?: number | null;
}
