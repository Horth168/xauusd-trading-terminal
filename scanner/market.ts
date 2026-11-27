/**
 * Read-only market-data client for the background scanner. Talks directly to Twelve Data (or Pyth, if a paid key
 * is set) from the machine the scanner runs on — no broker, no MT5 terminal. Nothing here can trade.
 *
 * Credit budget (Twelve Data free plan: 8 req/min, 800/day for the key — shared with the web app):
 * each timeframe is re-fetched only after its current candle has closed, so a typical M5 setup uses ~420 requests/day.
 */
import type { AnalysisTf, CandleSet, MarketSnapshot } from '../src/ai/types';
import type { Bar } from '../src/market/types';
import { aggregate, mergeBars } from '../src/market/aggregate';
import { getTimeframe } from '../src/market/timeframes';
import { PYTH_XAU_FEED_ID } from '../src/market/constants';

export const COUNTS: Record<AnalysisTf, number> = { M1: 600, M5: 500, M15: 400, H1: 400, H4: 400, D1: 300 };
const TF_SEC: Record<AnalysisTf, number> = { M1: 60, M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 };
const TD_INTERVAL: Record<AnalysisTf, string> = { M1: '1min', M5: '5min', M15: '15min', H1: '1h', H4: '4h', D1: '1day' };
const PYTH_RES: Partial<Record<AnalysisTf, string>> = { M1: '1', M5: '5', M15: '15', H1: '60' };

export type ScannerProvider = 'twelvedata' | 'pyth';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Serializable candle cache so a stateless (serverless) scan can resume without re-downloading everything. */
export interface CandleCache { bars: Partial<Record<AnalysisTf, Bar[]>>; fetchedAt: Partial<Record<AnalysisTf, number>> }

export function marketClient(opts: { provider: ScannerProvider; tdKey?: string; pythKey?: string; assumedSpread: number; entryTf: () => AnalysisTf; initial?: CandleCache; perMinute?: number }) {
  const cache = new Map<AnalysisTf, Bar[]>();
  const fetchedAt = new Map<AnalysisTf, number>();
  const stamps: number[] = [];
  let lastPriceAt = 0;
  for (const [tf, b] of Object.entries(opts.initial?.bars ?? {}) as [AnalysisTf, Bar[]][]) if (b?.length) cache.set(tf, b);
  for (const [tf, t] of Object.entries(opts.initial?.fetchedAt ?? {}) as [AnalysisTf, number][]) if (t) fetchedAt.set(tf, t);
  // a restored cache still knows when the entry-TF price was last fetched (price age stays truthful)
  lastPriceAt = ((fetchedAt.get(opts.entryTf()) ?? fetchedAt.get('M5') ?? 0) * 1000) || 0;

  async function budget() {
    // stay at ≤ 4 requests/minute so the web app keeps its share of the free plan
    for (;;) {
      const now = Date.now();
      while (stamps.length && now - stamps[0] > 60_000) stamps.shift();
      if (stamps.length < (opts.perMinute ?? 4)) { stamps.push(now); return; }
      await sleep(60_000 - (now - stamps[0]) + 100);
    }
  }

  async function tdFetch(tf: AnalysisTf, count: number): Promise<Bar[]> {
    await budget();
    const q = new URLSearchParams({ symbol: 'XAU/USD', interval: TD_INTERVAL[tf], outputsize: String(count), timezone: 'UTC', order: 'ASC', apikey: opts.tdKey! });
    const r = await fetch(`https://api.twelvedata.com/time_series?${q}`, { signal: AbortSignal.timeout(15000) });
    const j: any = await r.json();
    if (j.status === 'error' || !Array.isArray(j.values)) throw new Error(`Twelve Data ${tf}: ${j.message ?? r.status}`);
    // daily candles come as "YYYY-MM-DD" (no time part)
    const iso = (d: string) => (d.length <= 10 ? `${d}T00:00:00Z` : `${d.replace(' ', 'T')}Z`);
    return j.values.map((v: any) => ({ time: Math.floor(Date.parse(iso(String(v.datetime))) / 1000), open: +v.open, high: +v.high, low: +v.low, close: +v.close }));
  }

  async function pythFetch(tf: AnalysisTf, count: number): Promise<Bar[]> {
    if (tf === 'H4') return aggregate(await pythFetch('H1', count * 4), getTimeframe('H4')).slice(-count);
    // D1 from H4-sized history is too short; aggregate ~120 days of H1 into daily candles (no extra provider needed)
    if (tf === 'D1') return aggregate(await pythFetch('H1', Math.min(count, 120) * 24), getTimeframe('D1')).slice(-count);
    const to = Math.floor(Date.now() / 1000);
    const from = to - Math.ceil(count * TF_SEC[tf] * 1.45);
    const base = (process.env.PYTH_PRO_URL || 'https://pyth.dourolabs.app/v1').replace(/\/$/, '');
    const ch = encodeURIComponent(process.env.PYTH_CHANNEL || 'fixed_rate@200ms');
    const r = await fetch(`${base}/${ch}/history?symbol=${encodeURIComponent('Metal.XAU/USD')}&resolution=${PYTH_RES[tf]}&from=${from}&to=${to}`, { headers: { Authorization: `Bearer ${opts.pythKey}` }, signal: AbortSignal.timeout(15000) });
    const j: any = await r.json().catch(() => null);
    if (!r.ok || !j || j.s === 'error') throw new Error(`Pyth ${tf}: HTTP ${r.status}`);
    if (j.s === 'no_data') return [];
    return j.t.map((t: number, i: number) => ({ time: t, open: +j.o[i], high: +j.h[i], low: +j.l[i], close: +j.c[i] })).slice(-count);
  }

  const fetchTf = (tf: AnalysisTf, count: number) => (opts.provider === 'pyth' ? pythFetch(tf, count) : tdFetch(tf, count));

  /** Refresh only timeframes whose candle has closed since the last fetch. */
  async function loadCandles(): Promise<CandleSet> {
    const now = Date.now() / 1000;
    const tfs = (Object.keys(COUNTS) as AnalysisTf[]).filter((tf) => tf !== 'M1' || opts.entryTf() === 'M1');
    for (const tf of tfs) {
      const have = cache.get(tf);
      const last = have?.[have.length - 1];
      const due = !have || !last || last.time + 2 * TF_SEC[tf] <= now || (fetchedAt.get(tf) ?? 0) < last.time + TF_SEC[tf];
      if (!due) continue;
      const count = have?.length ? Math.min(COUNTS[tf], Math.ceil((now - last!.time) / TF_SEC[tf]) + 3) : COUNTS[tf];
      const bars = await fetchTf(tf, count);
      cache.set(tf, mergeBars(have ?? [], bars).slice(-COUNTS[tf] - 50));
      fetchedAt.set(tf, now);
      if (tf === opts.entryTf() || tf === 'M5') lastPriceAt = Date.now();
    }
    const set: CandleSet = {};
    for (const [tf, b] of cache) set[tf] = b;
    return set;
  }

  /** Market snapshot from the newest entry-TF candle. Spot data has no bid/ask: the assumed spread is applied. */
  async function loadMarket(set: CandleSet): Promise<{ market: MarketSnapshot; ageSec: number; open: boolean }> {
    const open = await marketOpen();
    const bars = set[opts.entryTf()] ?? set.M5 ?? [];
    const last = bars[bars.length - 1];
    if (!last) throw new Error('no candles');
    const now = Math.floor(Date.now() / 1000);
    const ageSec = Math.round((Date.now() - lastPriceAt) / 1000);
    const current = last.time + 2 * TF_SEC[opts.entryTf()] > now; // the provider is still producing candles
    const fresh = open && current && ageSec < 15 * 60;
    const bid = last.close;
    return {
      ageSec, open,
      market: { source: opts.provider, fresh, freshness: !open ? 'closed' : fresh ? 'delayed' : 'stale', ageSec, bid, ask: bid + opts.assumedSpread, spread: opts.assumedSpread, spreadAssumed: true, digits: 2, updatedAt: now, symbol: 'XAUUSD' },
    };
  }

  let hours: { open: boolean; at: number } | null = null;
  async function marketOpen(): Promise<boolean> {
    if (hours && Date.now() - hours.at < 5 * 60_000) return hours.open;
    try {
      const r = await fetch('https://hermes.pyth.network/v2/price_feeds?query=XAU%2FUSD&asset_type=metal', { signal: AbortSignal.timeout(8000) });
      const arr: any[] = await r.json();
      const f = arr.find((x) => String(x.id).replace(/^0x/, '') === PYTH_XAU_FEED_ID);
      hours = { open: Boolean(f?.market_hours?.is_open), at: Date.now() };
    } catch {
      const d = new Date();
      const dow = d.getUTCDay(), h = d.getUTCHours();
      hours = { open: !(dow === 6 || (dow === 0 && h < 23) || (dow === 5 && h >= 21)), at: Date.now() };
    }
    return hours.open;
  }

  /** Plain-object copy of the cache for persistence (Firestore). */
  function snapshot(): CandleCache {
    return { bars: Object.fromEntries(cache), fetchedAt: Object.fromEntries(fetchedAt) };
  }

  return { loadCandles, loadMarket, marketOpen, snapshot };
}
