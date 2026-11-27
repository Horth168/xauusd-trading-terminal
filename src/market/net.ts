/** Small networking helpers shared by the market-data providers: typed errors, timeouts, retry with backoff. */

export class ProviderError extends Error {
  constructor(public status: number, message: string, public retryAfterSec?: number) {
    super(message);
  }
  /** Not worth retrying: misconfiguration, bad request or missing entitlement. */
  get permanent() {
    return [400, 401, 402, 403, 404, 501].includes(this.status);
  }
  /** Network failure, rate limit or upstream 5xx (503 here means "provider not configured" → not transient). */
  get transient() {
    return this.status === 0 || this.status === 429 || (this.status >= 500 && this.status !== 501 && this.status !== 503);
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Exponential backoff with jitter: 1s, 2s, 4s … capped. */
export function backoffMs(attempt: number, capMs = 30_000, baseMs = 1000): number {
  const exp = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt));
  return Math.round(exp * (0.75 + Math.random() * 0.5));
}

export async function getJson<T>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const { timeoutMs = 12_000, ...rest } = init;
  let r: Response;
  try {
    r = await fetch(url, { cache: 'no-store', ...rest, signal: rest.signal ?? AbortSignal.timeout(timeoutMs) });
  } catch (e: any) {
    throw new ProviderError(0, e?.name === 'TimeoutError' ? 'request timed out' : 'network error');
  }
  const j: any = await r.json().catch(() => null);
  // A non-JSON body (e.g. the SPA's index.html when no API server is running) is a connectivity failure.
  if (j === null) throw new ProviderError(r.ok ? 0 : r.status, r.ok ? 'API returned a non-JSON response (API server not running?)' : `HTTP ${r.status}`);
  if (!r.ok) {
    const ra = Number(r.headers.get('retry-after')) || undefined;
    throw new ProviderError(r.status, j?.message ?? j?.error ?? `HTTP ${r.status}`, ra);
  }
  return j as T;
}

/** Retry transient failures (network, 429, 5xx) with backoff; permanent errors are thrown immediately. */
export async function withRetry<T>(fn: () => Promise<T>, opts: { attempts?: number; onRetry?: (e: ProviderError, waitMs: number) => void } = {}): Promise<T> {
  const attempts = opts.attempts ?? 3;
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const pe = e instanceof ProviderError ? e : new ProviderError(0, String((e as Error)?.message ?? e));
      if (!pe.transient || i === attempts - 1) throw pe;
      const wait = pe.retryAfterSec ? pe.retryAfterSec * 1000 : backoffMs(i);
      opts.onRetry?.(pe, wait);
      await sleep(wait);
    }
  }
  throw last;
}

/**
 * Client-side request budget (token bucket per minute). Twelve Data's free plan allows 8 requests/minute for the
 * whole key, so the app keeps itself well under that instead of discovering the limit through 429s.
 */
export class RateBudget {
  private stamps: number[] = [];
  constructor(private perMinute: number) {}
  setLimit(n: number) { this.perMinute = n; }
  /** ms to wait before the next request is allowed (0 = now). */
  waitMs(now = Date.now()): number {
    this.stamps = this.stamps.filter((t) => now - t < 60_000);
    if (this.stamps.length < this.perMinute) return 0;
    return 60_000 - (now - this.stamps[0]) + 50;
  }
  take(now = Date.now()) { this.stamps.push(now); }
  async acquire() {
    for (;;) {
      const w = this.waitMs();
      if (w <= 0) { this.take(); return; }
      await sleep(w);
    }
  }
  remaining(now = Date.now()) {
    this.stamps = this.stamps.filter((t) => now - t < 60_000);
    return Math.max(0, this.perMinute - this.stamps.length);
  }
}
