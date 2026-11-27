export interface Bar {
  time: number; // unix seconds, UTC, bar open time
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number; // only when the provider genuinely supplies it (spot XAU/USD usually has none)
}

export interface Tick {
  /** unix ms of the price itself as reported by the provider (not when we received it) */
  time: number;
  /** price shown on the chart. For spot feeds without a book this is the provider's aggregate/last price. */
  bid: number;
  /** only present when the provider genuinely supplies bid/ask */
  ask?: number;
  last?: number;
}

/**
 * Independent XAU/USD spot providers. None of them is a broker: their prices can differ from a broker's
 * XAUUSD CFD quote (spread, markup, liquidity providers, server time).
 *  - pyth:       Pyth Network XAU/USD (Hermes stream + Pyth Pro history). Requires PYTH_API_KEY (server-side).
 *  - twelvedata: Twelve Data XAU/USD time series, polled. Requires TWELVEDATA_API_KEY (server-side, free plan exists).
 *  - goldapi:    gold-api.com spot quote. Keyless, quote only — no candles.
 */
export type FeedKind = 'pyth' | 'twelvedata' | 'goldapi';

export type FeedMode = 'auto' | FeedKind;

/**
 * Truthful connection state shown in the UI. Nothing is ever labelled LIVE unless a streaming source delivered a
 * price within the last few seconds.
 *  live      streaming source, price age ≤ LIVE_MAX_AGE
 *  delayed   polled source, or streaming source whose last price is a little old
 *  stale     last price is older than expected for this source (age shown)
 *  closed    the gold market is closed (weekend/holiday); last price shown with its age
 */
export type FeedState = 'connecting' | 'live' | 'delayed' | 'stale' | 'closed' | 'reconnecting' | 'offline' | 'error';

export type FeedStatus =
  | { state: 'connecting'; source: FeedKind | null; detail?: string }
  | { state: 'live' | 'delayed' | 'stale' | 'closed'; source: FeedKind; detail: string }
  | { state: 'reconnecting'; source: FeedKind | null; detail: string; attempt: number }
  | { state: 'offline' | 'error'; source: FeedKind | null; detail: string };

export interface SymbolInfo {
  symbol: string;
  digits: number;
  contractSize: number; // oz per 1.0 lot (journal default; the account's own value is configurable)
  point: number;
  description?: string;
  server?: string;
}

export interface ProviderCapabilities {
  history: boolean;
  quote: boolean;
  stream: boolean;
  bidAsk: boolean;
  volume: boolean;
}

export interface ProviderHealth {
  id: FeedKind;
  label: string;
  configured: boolean | null; // null = unknown yet
  /** short reason when not configured / failing */
  note?: string;
  lastOk: number | null; // unix ms of last successful request
  lastError: string | null;
  lastErrorAt: number | null;
  failures: number; // consecutive
  latencyMs: number | null;
}

export interface MarketHours {
  open: boolean;
  nextOpen: number | null; // unix s
  nextClose: number | null; // unix s
  source: 'pyth-schedule' | 'local-schedule';
  checkedAt: number; // unix ms
}
