/**
 * Provider-independent market-data adapters. Each provider declares exactly what it can deliver; the feed manager
 * never asks a provider for something it does not genuinely supply (e.g. no candles from a quote-only source,
 * no bid/ask from a spot aggregate).
 */
import type { Bar, FeedKind, ProviderCapabilities, Tick } from '../types';
import { getJson, ProviderError, RateBudget, withRetry } from '../net';
import { idToken } from '../../lib/db';
import { NATIVES } from '../plan';

export interface QuoteHandlers {
  onQuote: (t: Tick) => void;
  onOpen?: () => void;
  onClose: (reason: string) => void;
}

export interface MarketProvider {
  id: FeedKind;
  label: string;
  /** short line shown next to prices */
  description: string;
  caps: ProviderCapabilities;
  /** native timeframes; others are aggregated from real lower-TF candles */
  natives: string[];
  /** expected seconds between price updates (drives DELAYED/STALE classification) */
  expectedIntervalSec: (pollSec: number) => number;
  history?: (tf: string, opts: { count: number; end?: number; start?: number }) => Promise<Bar[]>;
  quote?: () => Promise<Tick>;
  /** optional streaming quotes; returns a close function */
  stream?: (h: QuoteHandlers) => () => void;
}

// ---------------- server status ----------------
export interface ServerStatus { pyth: boolean; twelvedata: boolean; ai: boolean; reachable: boolean }
let statusCache: { at: number; v: ServerStatus } | null = null;
export async function serverStatus(force = false): Promise<ServerStatus> {
  if (!force && statusCache && Date.now() - statusCache.at < 60_000) return statusCache.v;
  try {
    const j = await getJson<{ pyth: boolean; twelvedata: boolean; ai?: boolean }>('/api/market?op=status', { timeoutMs: 8000 });
    statusCache = { at: Date.now(), v: { pyth: !!j.pyth, twelvedata: !!j.twelvedata, ai: !!j.ai, reachable: true } };
  } catch {
    statusCache = { at: Date.now(), v: { pyth: false, twelvedata: false, ai: false, reachable: false } };
  }
  return statusCache.v;
}

async function authHeaders(): Promise<HeadersInit> {
  const t = await idToken().catch(() => null);
  return t ? { Authorization: `Bearer ${t}` } : {};
}

async function proxyHistory(provider: FeedKind, tf: string, opts: { count: number; end?: number; start?: number }): Promise<Bar[]> {
  const q = new URLSearchParams({ op: 'history', provider, tf, count: String(Math.min(5000, Math.max(1, Math.floor(opts.count)))) });
  if (opts.end) q.set('end', String(Math.floor(opts.end)));
  if (opts.start) q.set('start', String(Math.floor(opts.start)));
  const j = await getJson<{ bars: Bar[] }>(`/api/market?${q}`, { headers: await authHeaders(), timeoutMs: 20_000 });
  return j.bars;
}

// ---------------- Twelve Data (polled) ----------------
/** Free plan: 8 requests/minute for the whole key. Keep a margin for the background scanner / other tabs. */
export const tdBudget = new RateBudget(6);

export const twelveData: MarketProvider = {
  id: 'twelvedata',
  label: 'Twelve Data',
  description: 'Spot XAU/USD time series · polled',
  caps: { history: true, quote: true, stream: false, bidAsk: false, volume: false },
  natives: NATIVES.twelvedata,
  expectedIntervalSec: (poll) => poll,
  history: async (tf, opts) => {
    await tdBudget.acquire();
    return withRetry(() => proxyHistory('twelvedata', tf, opts), { attempts: 2 });
  },
};

// ---------------- Pyth (stream via server relay) ----------------
export const pyth: MarketProvider = {
  id: 'pyth',
  label: 'Pyth Network',
  description: 'XAU/USD aggregate oracle price · streamed',
  caps: { history: true, quote: true, stream: true, bidAsk: false, volume: false },
  natives: NATIVES.pyth,
  expectedIntervalSec: () => 2,
  history: (tf, opts) => withRetry(() => proxyHistory('pyth', tf, opts), { attempts: 2 }),
  quote: async () => {
    const j = await getJson<{ price: number; publishTime: number }>('/api/market?op=quote&provider=pyth', { headers: await authHeaders() });
    return { time: j.publishTime * 1000, bid: j.price };
  },
  stream: (h) => {
    const ctrl = new AbortController();
    let closed = false;
    (async () => {
      try {
        const r = await fetch('/api/pyth-stream', { headers: { ...(await authHeaders()), Accept: 'text/event-stream' }, signal: ctrl.signal });
        if (!r.ok || !r.body) throw new ProviderError(r.status, `stream HTTP ${r.status}`);
        h.onOpen?.();
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const ev = buf.slice(0, i);
            buf = buf.slice(i + 2);
            if (ev.startsWith('event:')) continue; // hello / end
            const data = ev.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
            try {
              const q = JSON.parse(data);
              if (Number.isFinite(q.price) && Number.isFinite(q.publishTime)) h.onQuote({ time: q.publishTime * 1000, bid: q.price });
            } catch { /* ignore */ }
          }
        }
        if (!closed) h.onClose('stream ended');
      } catch (e: any) {
        if (!closed) h.onClose(e?.message ?? 'stream failed');
      }
    })();
    return () => { closed = true; ctrl.abort(); };
  },
};

// ---------------- gold-api.com (keyless quote only) ----------------
export const goldApi: MarketProvider = {
  id: 'goldapi',
  label: 'gold-api.com',
  description: 'Spot gold quote only · no candles',
  caps: { history: false, quote: true, stream: false, bidAsk: false, volume: false },
  natives: [],
  expectedIntervalSec: (poll) => Math.max(15, Math.min(poll, 60)),
  quote: async () => {
    const j = await withRetry(() => getJson<{ price: number; updatedAt: string }>('https://api.gold-api.com/price/XAU', { timeoutMs: 8000 }), { attempts: 2 });
    const t = Date.parse(j.updatedAt);
    if (!Number.isFinite(j.price) || !Number.isFinite(t)) throw new ProviderError(502, 'Unexpected gold-api.com response');
    return { time: t, bid: j.price };
  },
};

export const PROVIDERS: Record<FeedKind, MarketProvider> = { pyth, twelvedata: twelveData, goldapi: goldApi };
export { PRIORITY } from '../plan';

export { providerLabel } from './labels';
