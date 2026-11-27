/** Pyth Network XAU/USD price feed id (verified against hermes.pyth.network/v2/price_feeds, Nov 2026). */
export const PYTH_XAU_FEED_ID = '765d2ba906dbc32ca17cc11f5310a89e9ee1f6420508c63861f2f8ba4ee34bb2';

/** A streamed price older than this is no longer called LIVE. */
export const LIVE_MAX_AGE_SEC = 15;

/** Freshness classification shared by the UI, the AI analyst and notifications (pure, tested). */
export function classifyAge(ageSec: number, expectedIntervalSec: number, streaming: boolean): 'live' | 'delayed' | 'stale' {
  if (streaming && ageSec <= LIVE_MAX_AGE_SEC) return 'live';
  // A polled source is "delayed" while the price is within ~2 poll intervals (+ provider lag); beyond that it is stale.
  return ageSec <= Math.max(2 * expectedIntervalSec + 30, 90) ? 'delayed' : 'stale';
}

export function fmtAge(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '—';
  if (sec < 60) return `${Math.round(sec)}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
  return `${Math.floor(sec / 86400)}d ${Math.floor((sec % 86400) / 3600)}h`;
}
