/** Pure planning helpers for the feed (no browser/Firebase imports — unit-tested). */
import type { FeedKind, FeedMode } from './types';
import { getTimeframe, TIMEFRAMES, type Timeframe } from './timeframes';
import { providerLabel } from './providers/labels';

/** Native timeframes each provider genuinely serves; everything else is aggregated from real lower-TF candles. */
export const NATIVES: Record<FeedKind, string[]> = {
  pyth: ['M1', 'M5', 'M15', 'M30', 'H1', 'D1', 'W1', 'MN1'],
  twelvedata: ['M1', 'M5', 'M15', 'M30', 'H1', 'H2', 'H4', 'H8', 'D1', 'W1', 'MN1'],
  goldapi: [],
};

/** Auto-mode priority: streaming candles first, then polled candles, then a quote-only fallback. */
export const PRIORITY: FeedKind[] = ['pyth', 'twelvedata', 'goldapi'];

/** Pick the native timeframe a (possibly derived/custom) timeframe is aggregated from. */
export function basePlan(tfId: string, kind: FeedKind | { id: FeedKind; natives: string[] }): { base: Timeframe; target: Timeframe; derived: boolean } {
  const id = typeof kind === 'string' ? kind : kind.id;
  const natives = new Set(typeof kind === 'string' ? NATIVES[kind] : kind.natives);
  const target = getTimeframe(tfId);
  if (natives.has(tfId)) return { base: target, target, derived: false };
  const candidates = TIMEFRAMES.filter((t) => natives.has(t.id) && !t.calendar && target.seconds % t.seconds === 0 && t.seconds < target.seconds);
  const base = candidates.sort((a, b) => b.seconds - a.seconds)[0];
  if (!base) throw new Error(`${providerLabel(id)} cannot provide ${tfId} candles`);
  return { base, target, derived: true };
}

/**
 * Providers to try, in order. Auto: streaming Pyth → polled Twelve Data → quote-only gold-api.com, skipping
 * providers whose server key is missing. A fixed mode tries only that provider (and reports why it fails).
 */
export function providerOrder(mode: FeedMode, st: { pyth: boolean; twelvedata: boolean }): FeedKind[] {
  if (mode !== 'auto') return [mode];
  return PRIORITY.filter((k) => k === 'goldapi' || (k === 'pyth' ? st.pyth : st.twelvedata));
}
