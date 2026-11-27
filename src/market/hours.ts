import type { MarketHours } from './types';
import { goldMarketLikelyOpen } from '../lib/time';
import { PYTH_XAU_FEED_ID } from './constants';

/**
 * Gold market open/closed status. Uses Pyth's public (keyless) feed metadata, which publishes the XAU/USD
 * trading schedule including holidays; falls back to a local approximation of the OTC gold week.
 */
let cache: MarketHours | null = null;

export async function marketHours(force = false): Promise<MarketHours> {
  const now = Date.now();
  if (!force && cache && now - cache.checkedAt < 5 * 60_000) return refresh(cache);
  try {
    const r = await fetch('https://hermes.pyth.network/v2/price_feeds?query=XAU%2FUSD&asset_type=metal', { signal: AbortSignal.timeout(8000) });
    const arr: any[] = await r.json();
    const f = arr.find((x) => String(x.id).replace(/^0x/, '') === PYTH_XAU_FEED_ID);
    if (!f?.market_hours) throw new Error('no schedule');
    cache = {
      open: Boolean(f.market_hours.is_open),
      nextOpen: Number(f.market_hours.next_open) || null,
      nextClose: Number(f.market_hours.next_close) || null,
      source: 'pyth-schedule',
      checkedAt: now,
    };
  } catch {
    cache = { open: goldMarketLikelyOpen(now / 1000), nextOpen: null, nextClose: null, source: 'local-schedule', checkedAt: now };
  }
  return cache;
}

/** Between fetches, roll the cached state forward when a known open/close time has passed. */
function refresh(h: MarketHours): MarketHours {
  const t = Date.now() / 1000;
  if (h.source === 'local-schedule') return { ...h, open: goldMarketLikelyOpen(t) };
  if (h.open && h.nextClose && t >= h.nextClose) return { ...h, open: false };
  if (!h.open && h.nextOpen && t >= h.nextOpen) return { ...h, open: true };
  return h;
}

export function marketHoursNow(): MarketHours | null {
  return cache ? refresh(cache) : null;
}
