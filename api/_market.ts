/**
 * Server-side market-data helpers shared by api/market.ts and api/pyth-stream.ts.
 * Provider API keys live ONLY in the server environment and are never sent to the browser.
 * Every value returned comes from the upstream provider — nothing is interpolated or simulated.
 */

export interface ServerBar { time: number; open: number; high: number; low: number; close: number; volume?: number }

export const PYTH_XAU_FEED_ID = '765d2ba906dbc32ca17cc11f5310a89e9ee1f6420508c63861f2f8ba4ee34bb2';
export const PYTH_XAU_SYMBOL = 'Metal.XAU/USD';

export const env = (k: string) => (process.env[k] ?? '').trim();
export const hermesUrl = () => (env('PYTH_HERMES_URL') || 'https://hermes.pyth.network').replace(/\/$/, '');
export const pythProUrl = () => (env('PYTH_PRO_URL') || 'https://pyth.dourolabs.app/v1').replace(/\/$/, '');
export const pythChannel = () => env('PYTH_CHANNEL') || 'fixed_rate@200ms';

export const configured = () => ({ pyth: Boolean(env('PYTH_API_KEY')), twelvedata: Boolean(env('TWELVEDATA_API_KEY')) });

export class UpstreamError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// ---------------- Twelve Data ----------------
export const TD_INTERVAL: Record<string, string> = {
  M1: '1min', M5: '5min', M15: '15min', M30: '30min', H1: '1h', H2: '2h', H4: '4h', H8: '8h', D1: '1day', W1: '1week', MN1: '1month',
};

const isoOk = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/.test(v) ? v : null);
const fmt = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 19).replace('T', ' ');

export async function tdHistory(tf: string, opts: { outputsize: number; start?: number; end?: number }): Promise<ServerBar[]> {
  const key = env('TWELVEDATA_API_KEY');
  if (!key) throw new UpstreamError(503, 'TWELVEDATA_API_KEY is not set on the server.');
  const interval = TD_INTERVAL[tf];
  if (!interval) throw new UpstreamError(400, `Twelve Data has no native ${tf}`);
  const params = new URLSearchParams({
    symbol: 'XAU/USD', interval, outputsize: String(Math.min(5000, Math.max(1, opts.outputsize))), timezone: 'UTC', order: 'ASC', format: 'JSON', apikey: key,
  });
  if (opts.start) params.set('start_date', isoOk(fmt(opts.start))!);
  if (opts.end) params.set('end_date', isoOk(fmt(opts.end))!);
  const r = await fetch(`https://api.twelvedata.com/time_series?${params}`, { signal: AbortSignal.timeout(15000) });
  const j: any = await r.json().catch(() => ({}));
  if (j.status === 'error' || !Array.isArray(j.values)) {
    const code = Number(j.code) || r.status || 502;
    // "No data is available on the specified dates" is an empty range, not a failure.
    if (code === 400 && /no data/i.test(String(j.message))) return [];
    throw new UpstreamError(code === 429 ? 429 : code >= 400 && code < 600 ? code : 502, j.message ?? 'Twelve Data error');
  }
  return j.values.map((v: any) => ({
    time: Math.floor(Date.parse(v.datetime.length === 10 ? `${v.datetime}T00:00:00Z` : `${v.datetime.replace(' ', 'T')}Z`) / 1000),
    open: Number(v.open), high: Number(v.high), low: Number(v.low), close: Number(v.close),
    ...(v.volume != null && Number(v.volume) > 0 ? { volume: Number(v.volume) } : {}),
  })).filter((b: ServerBar) => Number.isFinite(b.time) && Number.isFinite(b.close));
}

// ---------------- Pyth ----------------
/** TradingView-UDF resolutions on the Pyth Pro history endpoint. H4 is built from H1 by the client. */
export const PYTH_RESOLUTION: Record<string, string> = { M1: '1', M5: '5', M15: '15', M30: '30', H1: '60', D1: 'D', W1: 'W', MN1: 'M' };

const pythHeaders = () => ({ Authorization: `Bearer ${env('PYTH_API_KEY')}`, Accept: 'application/json' });

export async function pythHistory(tf: string, from: number, to: number): Promise<ServerBar[]> {
  if (!env('PYTH_API_KEY')) throw new UpstreamError(503, 'PYTH_API_KEY is not set on the server.');
  const resolution = PYTH_RESOLUTION[tf];
  if (!resolution) throw new UpstreamError(400, `Pyth has no native ${tf}`);
  const q = new URLSearchParams({ symbol: PYTH_XAU_SYMBOL, resolution, from: String(Math.floor(from)), to: String(Math.floor(to)) });
  const r = await fetch(`${pythProUrl()}/${encodeURIComponent(pythChannel())}/history?${q}`, { headers: pythHeaders(), signal: AbortSignal.timeout(15000) });
  if (r.status === 401 || r.status === 403) throw new UpstreamError(r.status, 'Pyth rejected the API key (plan may not include history).');
  const j: any = await r.json().catch(() => null);
  if (!r.ok || !j) throw new UpstreamError(r.status || 502, `Pyth history HTTP ${r.status}`);
  if (j.s === 'no_data') return [];
  if (j.s !== 'ok' || !Array.isArray(j.t)) throw new UpstreamError(502, j.errmsg ?? 'Unexpected Pyth history response');
  const out: ServerBar[] = [];
  for (let i = 0; i < j.t.length; i++) {
    const b: ServerBar = { time: Number(j.t[i]), open: Number(j.o[i]), high: Number(j.h[i]), low: Number(j.l[i]), close: Number(j.c[i]) };
    const v = Number(j.v?.[i]);
    if (v > 0) b.volume = v;
    if (Number.isFinite(b.time) && Number.isFinite(b.close)) out.push(b);
  }
  return out;
}

export interface PythQuote { price: number; conf: number; publishTime: number }

export function parsePythPrice(p: any): PythQuote | null {
  const px = p?.price;
  if (!px || px.price == null || px.expo == null) return null;
  const scale = 10 ** Number(px.expo);
  return { price: Number(px.price) * scale, conf: Number(px.conf) * scale, publishTime: Number(px.publish_time) };
}

export async function pythLatest(): Promise<PythQuote> {
  if (!env('PYTH_API_KEY')) throw new UpstreamError(503, 'PYTH_API_KEY is not set on the server.');
  const r = await fetch(`${hermesUrl()}/v2/updates/price/latest?ids[]=${PYTH_XAU_FEED_ID}&parsed=true&encoding=hex`, { headers: pythHeaders(), signal: AbortSignal.timeout(10000) });
  if (r.status === 401 || r.status === 403) throw new UpstreamError(r.status, 'Pyth rejected the API key.');
  const j: any = await r.json().catch(() => null);
  const q = parsePythPrice(j?.parsed?.[0]);
  if (!r.ok || !q) throw new UpstreamError(r.status || 502, 'Unexpected Pyth price response');
  return q;
}
