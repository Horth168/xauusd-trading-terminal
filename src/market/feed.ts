import { create } from 'zustand';
import { get as idbGet, set as idbSet } from 'idb-keyval';
import type { Bar, FeedKind, FeedStatus, MarketHours, ProviderHealth, SymbolInfo, Tick } from './types';
import { bucketStart, getTimeframe } from './timeframes';
import { basePlan, providerOrder, PRIORITY } from './plan';
import { aggregate, mergeBars, upsertBar } from './aggregate';
import { PROVIDERS, providerLabel, serverStatus, tdBudget, type MarketProvider } from './providers';

export { basePlan } from './plan';
import { backoffMs, ProviderError, sleep } from './net';
import { classifyAge } from './constants';
import { marketHours, marketHoursNow } from './hours';
import { getSettings, useSettings } from '../store/settings';

/**
 * Feed manager: one active XAU/USD source at a time, chosen from independent providers (never a broker).
 *  - Auto mode: Pyth (streaming) → Twelve Data (polled candles) → gold-api.com (quote only) → OFFLINE.
 *  - Sources are never mixed: switching source bumps `generation`, clears caches and charts reload.
 *  - Status is derived from the real age of the last price; nothing is called LIVE unless it streams.
 *  - Analysis only: this module reads prices; nothing in the app can place, modify or close trades.
 */
interface FeedState {
  status: FeedStatus;
  source: FeedKind | null;
  tick: Tick | null;
  prevBid: number | null;
  symbol: SymbolInfo;
  /** increments when the data source changes; charts and analyses reload on change */
  generation: number;
  /** unix ms when the app last received a price */
  lastUpdate: number | null;
  /** age of the last price in seconds (updated every second) */
  ageSec: number | null;
  providers: Record<FeedKind, ProviderHealth>;
  hours: MarketHours | null;
  /** previous daily close from the active source, for the daily change */
  dayRef: { close: number; time: number } | null;
}

const DEFAULT_SYMBOL: SymbolInfo = { symbol: 'XAU/USD', digits: 2, contractSize: 100, point: 0.01, description: 'Gold spot / US dollar' };

const health = (id: FeedKind): ProviderHealth => ({ id, label: providerLabel(id), configured: id === 'goldapi' ? true : null, lastOk: null, lastError: null, lastErrorAt: null, failures: 0, latencyMs: null });

export const useFeed = create<FeedState>(() => ({
  status: { state: 'connecting', source: null },
  source: null,
  tick: null,
  prevBid: null,
  symbol: DEFAULT_SYMBOL,
  generation: 0,
  lastUpdate: null,
  ageSec: null,
  providers: { pyth: health('pyth'), twelvedata: health('twelvedata'), goldapi: health('goldapi') },
  hours: null,
  dayRef: null,
}));

type BarListener = (bar: Bar) => void;

function markHealth(id: FeedKind, patch: Partial<ProviderHealth>) {
  useFeed.setState((s) => ({ providers: { ...s.providers, [id]: { ...s.providers[id], ...patch } } }));
}

/** Time a provider call and record its health. */
async function tracked<T>(id: FeedKind, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  try {
    const v = await fn();
    markHealth(id, { lastOk: Date.now(), failures: 0, latencyMs: Math.round(performance.now() - t0), lastError: null });
    return v;
  } catch (e: any) {
    const prev = useFeed.getState().providers[id];
    markHealth(id, { lastError: e?.message ?? String(e), lastErrorAt: Date.now(), failures: prev.failures + 1, ...(e instanceof ProviderError && e.status === 503 ? { configured: false } : {}) });
    throw e;
  }
}

class NoCandlesError extends Error {}

class FeedManager {
  private kind: FeedKind | null = null;
  private closeStream: (() => void) | null = null;
  private base = new Map<string, Bar[]>(); // native tf -> bars (memory)
  private listeners = new Map<string, Set<BarListener>>(); // target tf -> listeners
  private pollTimers = new Map<string, number>();
  private quoteTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private probeTimer: number | null = null;
  private clock: number | null = null;
  private hoursTimer: number | null = null;
  private streamFailures = 0;
  /** a better provider answered 429 (rate limit) during this connection attempt — retry it soon, not in 10 min */
  private rateLimited = new Set<FeedKind>();
  private started = false;
  private runId = 0;
  private exhausted = new Set<string>();

  start() {
    if (this.started) return;
    this.started = true;
    window.addEventListener('online', () => this.restart());
    window.addEventListener('offline', () => {
      this.teardown();
      useFeed.setState({ status: { state: 'offline', source: this.kind, detail: 'Device is offline — no prices. Charts show the last loaded history.' } });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.kind && !this.closeStream) this.pollAllNow();
    });
    let prev = getSettings();
    useSettings.subscribe((s) => {
      if (s.feedMode !== prev.feedMode || s.pollSeconds !== prev.pollSeconds) {
        prev = s;
        this.restart();
      }
    });
    this.clock = window.setInterval(() => this.updateFreshness(), 1000);
    const refreshHours = () => marketHours().then((h) => { useFeed.setState({ hours: h }); this.updateFreshness(); });
    refreshHours();
    this.hoursTimer = window.setInterval(refreshHours, 5 * 60_000);
    this.restart();
  }

  private teardown() {
    this.closeStream?.();
    this.closeStream = null;
    for (const t of this.pollTimers.values()) clearInterval(t);
    this.pollTimers.clear();
    if (this.quoteTimer) clearInterval(this.quoteTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.probeTimer) clearInterval(this.probeTimer);
    this.quoteTimer = this.reconnectTimer = this.probeTimer = null;
  }

  private provider(): MarketProvider | null {
    return this.kind ? PROVIDERS[this.kind] : null;
  }

  /** Candidates in priority order for the current mode, with server-side configuration taken into account. */
  private async candidates(): Promise<FeedKind[]> {
    const mode = getSettings().feedMode;
    const st = await serverStatus(true);
    markHealth('pyth', { configured: st.reachable ? st.pyth : null, note: st.reachable ? (st.pyth ? undefined : 'PYTH_API_KEY not set on the server (paid Pyth plan required)') : 'API server unreachable' });
    markHealth('twelvedata', { configured: st.reachable ? st.twelvedata : null, note: st.reachable ? (st.twelvedata ? undefined : 'TWELVEDATA_API_KEY not set on the server') : 'API server unreachable' });
    return providerOrder(mode, st);
  }

  async restart() {
    const run = ++this.runId;
    this.teardown();
    if (!navigator.onLine) {
      useFeed.setState({ status: { state: 'offline', source: null, detail: 'Device is offline — no prices.' } });
      return;
    }
    useFeed.setState({ status: { state: 'connecting', source: null, detail: 'Selecting a market-data provider…' } });
    const list = await this.candidates();
    this.rateLimited.clear();
    for (const k of list) {
      if (run !== this.runId) return;
      if (await this.tryProvider(k, run)) {
        this.scheduleProbe(list, k);
        // A rate limit is temporary: if a better provider was only throttled, try it again in ~1 minute.
        if (PRIORITY.slice(0, PRIORITY.indexOf(k)).some((b) => this.rateLimited.has(b))) {
          this.reconnectTimer = window.setTimeout(() => this.restart(), 65_000);
        }
        return;
      }
    }
    if (run !== this.runId) return;
    this.switchSource(null);
    const mode = getSettings().feedMode;
    useFeed.setState({
      status: {
        state: 'offline', source: null,
        detail: mode === 'auto'
          ? 'No market-data provider is reachable. Set TWELVEDATA_API_KEY (free) or PYTH_API_KEY on the server — see Settings → Market data.'
          : `${providerLabel(mode)} is not available: ${useFeed.getState().providers[mode].lastError ?? useFeed.getState().providers[mode].note ?? 'not configured'}`,
      },
    });
    // keep retrying with backoff
    this.reconnectTimer = window.setTimeout(() => this.restart(), 60_000);
  }

  /** Connect to one provider. Returns false (and records why) if it fails its first real request. */
  private async tryProvider(k: FeedKind, run: number): Promise<boolean> {
    const p = PROVIDERS[k];
    try {
      if (p.caps.history) {
        // a real 2-candle request proves the key, entitlement and symbol coverage
        const bars = await tracked(k, () => p.history!(p.natives.includes('M5') ? 'M5' : p.natives[0], { count: 2 }));
        if (!bars.length) throw new Error('provider returned no candles');
        if (run !== this.runId) return false;
        this.switchSource(k);
        const last = bars[bars.length - 1];
        this.setTick({ time: k === 'twelvedata' ? Date.now() : last.time * 1000, bid: last.close });
      } else {
        const t = await tracked(k, () => p.quote!());
        if (run !== this.runId) return false;
        this.switchSource(k);
        this.setTick(t);
      }
      markHealth(k, { configured: true });
    } catch (e) {
      if (e instanceof ProviderError && e.status === 429) this.rateLimited.add(k);
      return false;
    }
    this.streamFailures = 0;
    if (p.caps.stream) this.openStream(run);
    else if (p.caps.history) for (const tf of this.subscribedBases()) this.startPoll(tf);
    else this.startQuotePoll();
    this.loadDayRef();
    this.updateFreshness(true);
    return true;
  }

  /** In auto mode, periodically check whether a higher-priority provider became available. */
  private scheduleProbe(list: FeedKind[], current: FeedKind) {
    if (getSettings().feedMode !== 'auto') return;
    const better = PRIORITY.slice(0, PRIORITY.indexOf(current));
    if (!better.length) return;
    // Twelve Data probes cost credits, so probe rarely.
    const every = better.includes('twelvedata') && !better.includes('pyth') ? 10 * 60_000 : 2 * 60_000;
    void list;
    this.probeTimer = window.setInterval(async () => {
      const st = await serverStatus(true);
      if (better.some((k) => (k === 'pyth' ? st.pyth : st.twelvedata))) this.restart();
    }, every);
  }

  private openStream(run: number) {
    const p = this.provider();
    if (!p?.stream) return;
    let got = false;
    this.closeStream = p.stream({
      onOpen: () => markHealth(p.id, { lastOk: Date.now(), failures: 0 }),
      onQuote: (t) => {
        got = true;
        this.streamFailures = 0;
        this.setTick(t);
        this.ingestTick(t);
      },
      onClose: (reason) => {
        this.closeStream = null;
        if (run !== this.runId) return;
        if (!got) {
          this.streamFailures++;
          markHealth(p.id, { lastError: reason, lastErrorAt: Date.now(), failures: this.streamFailures });
        }
        if (this.streamFailures >= 3 && getSettings().feedMode === 'auto') {
          // stream keeps failing — fall back to the next provider; the probe brings us back later.
          this.restartFrom(p.id);
          return;
        }
        // Normal end of a relay window: reconnect quickly. Failures back off exponentially.
        const delay = got ? 250 : backoffMs(this.streamFailures);
        if (!got) useFeed.setState({ status: { state: 'reconnecting', source: p.id, attempt: this.streamFailures, detail: `${p.label} stream: ${reason}. Retrying in ${Math.round(delay / 1000)}s` } });
        this.reconnectTimer = window.setTimeout(() => this.openStream(run), delay);
      },
    });
  }

  /** Skip `failed` and connect to the next provider in priority order. */
  private async restartFrom(failed: FeedKind) {
    const run = ++this.runId;
    this.teardown();
    const list = (await this.candidates()).filter((k) => PRIORITY.indexOf(k) > PRIORITY.indexOf(failed));
    for (const k of list) if (await this.tryProvider(k, run)) { this.scheduleProbe(list, k); return; }
    this.restart();
  }

  private setTick(t: Tick) {
    const prev = useFeed.getState().tick;
    useFeed.setState({ tick: t, prevBid: prev?.bid ?? null, lastUpdate: Date.now() });
  }

  /** Streamed prices update the forming candle of the SAME source (never another provider's candles). */
  private ingestTick(t: Tick) {
    const sec = Math.floor(t.time / 1000);
    for (const tf of this.subscribedBases()) {
      const series = this.base.get(tf);
      if (!series?.length) continue;
      const target = getTimeframe(tf);
      const start = bucketStart(sec, target);
      const last = series[series.length - 1];
      if (start < last.time) continue; // late tick for an older bar — ignore
      const bar: Bar = start === last.time
        ? { ...last, high: Math.max(last.high, t.bid), low: Math.min(last.low, t.bid), close: t.bid }
        : { time: start, open: t.bid, high: t.bid, low: t.bid, close: t.bid };
      this.ingest(tf, bar);
    }
  }

  private updateFreshness(force = false) {
    const st = useFeed.getState();
    const p = this.provider();
    const hours = marketHoursNow() ?? st.hours;
    if (!p || !st.tick) {
      if (st.ageSec !== null) useFeed.setState({ ageSec: null });
      return;
    }
    // For polled sources the price time is when we received it; for streams it is the publish time.
    const age = Math.max(0, (Date.now() - st.tick.time) / 1000);
    const cur = st.status.state;
    if (!force && (cur === 'reconnecting' || cur === 'offline' || cur === 'error' || cur === 'connecting')) {
      useFeed.setState({ ageSec: age });
      return;
    }
    const poll = getSettings().pollSeconds;
    let next: FeedStatus;
    const what = p.caps.history ? '' : ' · quote only, no candles';
    if (hours && !hours.open) {
      next = { state: 'closed', source: p.id, detail: `Gold market closed · ${p.label}${what}` };
    } else {
      const cls = classifyAge(age, p.expectedIntervalSec(poll), !!this.closeStream);
      const how = this.closeStream ? 'streamed' : `polled every ${p.caps.history ? poll : p.expectedIntervalSec(poll)}s`;
      next = { state: cls, source: p.id, detail: `${p.label} · spot XAU/USD · ${how}${what}` };
    }
    const changed = next.state !== cur || ('detail' in st.status && st.status.detail !== next.detail) || st.status.source !== next.source;
    useFeed.setState(changed ? { status: next, ageSec: age, hours } : { ageSec: age });
  }

  private switchSource(kind: FeedKind | null) {
    if (kind !== this.kind) {
      this.kind = kind;
      this.base.clear();
      this.exhausted.clear();
      useFeed.setState((st) => ({ source: kind, generation: st.generation + 1, tick: null, prevBid: null, dayRef: null }));
    }
  }

  private async loadDayRef() {
    const p = this.provider();
    if (!p?.caps.history) return;
    try {
      const k = p.id;
      const bars = await this.fetchNative('D1', { count: 3 });
      if (this.kind !== k || bars.length < 2) return;
      const today = bucketStart(Date.now() / 1000, getTimeframe('D1'));
      const prev = [...bars].reverse().find((b) => b.time < today);
      if (prev) useFeed.setState({ dayRef: { close: prev.close, time: prev.time } });
    } catch { /* optional */ }
  }

  private subscribedBases(): string[] {
    const p = this.provider();
    if (!p?.caps.history) return [];
    const set = new Set<string>();
    for (const [tf, ls] of this.listeners) {
      if (!ls.size) continue;
      try { set.add(basePlan(tf, p).base.id); } catch { /* unsupported */ }
    }
    return [...set];
  }

  private refreshSubscriptions() {
    const p = this.provider();
    if (!p?.caps.history || p.caps.stream) return;
    const bases = this.subscribedBases();
    for (const [tf, t] of this.pollTimers) if (!bases.includes(tf)) { clearInterval(t); this.pollTimers.delete(tf); }
    for (const tf of bases) if (!this.pollTimers.has(tf)) this.startPoll(tf);
  }

  /**
   * Poll candles. The smallest subscribed timeframe is polled at the configured interval and drives the price;
   * higher timeframes are refreshed less often to stay inside free-plan request budgets.
   */
  private startPoll(tf: string) {
    const kind = this.kind!;
    const p = PROVIDERS[kind];
    const poll = Math.max(15, getSettings().pollSeconds);
    const sec = getTimeframe(tf).seconds;
    const run = async () => {
      if (document.visibilityState !== 'visible' || this.kind !== kind) return;
      const bases = this.subscribedBases();
      const smallest = bases.sort((a, b) => getTimeframe(a).seconds - getTimeframe(b).seconds)[0];
      if (tf !== smallest && tdBudget.remaining() < 3) return; // keep budget for the price driver
      try {
        const bars = await tracked(kind, () => p.history!(tf, { count: 2 }));
        if (this.kind !== kind) return;
        for (const b of bars) this.ingest(tf, b);
        const last = bars[bars.length - 1];
        if (last && tf === smallest) this.setTick({ time: Date.now(), bid: last.close });
      } catch (e) {
        const h = useFeed.getState().providers[kind];
        if (h.failures >= 3 && !(e instanceof ProviderError && e.status === 429) && getSettings().feedMode === 'auto') this.restartFrom(kind);
      }
    };
    // M1/M5 at the poll interval; higher timeframes every quarter-candle (max 15 min), never faster than the poll.
    const every = sec <= 300 ? poll : Math.max(poll, Math.min(sec / 4, 900));
    this.pollTimers.set(tf, window.setInterval(run, every * 1000));
  }

  private startQuotePoll() {
    const p = this.provider();
    if (!p?.quote) return;
    const kind = p.id;
    const every = p.expectedIntervalSec(getSettings().pollSeconds);
    this.quoteTimer = window.setInterval(async () => {
      if (document.visibilityState !== 'visible' || this.kind !== kind) return;
      try {
        const t = await tracked(kind, () => p.quote!());
        if (this.kind === kind) this.setTick(t);
      } catch { /* health recorded; freshness timer turns the badge STALE */ }
    }, every * 1000);
  }

  private pollAllNow() {
    const p = this.provider();
    if (!p) return;
    if (!p.caps.history && p.quote) { p.quote().then((t) => this.kind === p.id && this.setTick(t)).catch(() => {}); return; }
    const tfs = this.subscribedBases().sort((a, b) => getTimeframe(a).seconds - getTimeframe(b).seconds).slice(0, 1);
    for (const tf of tfs) p.history!(tf, { count: 2 }).then((bars) => {
      if (this.kind !== p.id) return;
      bars.forEach((b) => this.ingest(tf, b));
      const last = bars[bars.length - 1];
      if (last) this.setTick({ time: Date.now(), bid: last.close });
    }).catch(() => {});
  }

  /** Apply a native bar update and notify listeners of every timeframe derived from it. */
  private ingest(baseTf: string, bar: Bar) {
    const series = this.base.get(baseTf);
    if (series) upsertBar(series, bar);
    const p = this.provider();
    if (!p) return;
    for (const [tfId, ls] of this.listeners) {
      if (!ls.size) continue;
      let plan;
      try { plan = basePlan(tfId, p); } catch { continue; }
      if (plan.base.id !== baseTf) continue;
      let out = bar;
      if (plan.derived) {
        const start = bucketStart(bar.time, plan.target);
        const src = (series ?? [bar]).filter((b) => b.time >= start && b.time < start + plan.target.seconds);
        out = aggregate(src, plan.target)[0] ?? bar;
      }
      ls.forEach((l) => l(out));
    }
  }

  subscribe(tfId: string, l: BarListener): () => void {
    if (!this.listeners.has(tfId)) this.listeners.set(tfId, new Set());
    this.listeners.get(tfId)!.add(l);
    this.refreshSubscriptions();
    return () => {
      this.listeners.get(tfId)?.delete(l);
      this.refreshSubscriptions();
    };
  }

  get currentKind() {
    return this.kind;
  }

  /** True when the active source can supply candles (quote-only sources cannot). */
  get hasCandles() {
    return !!this.provider()?.caps.history;
  }

  private async fetchNative(tf: string, opts: { count: number; end?: number; start?: number }): Promise<Bar[]> {
    const p = this.provider();
    if (!p) throw new Error('No market-data provider connected. Configure one in Settings → Market data.');
    if (!p.caps.history) throw new NoCandlesError(`${p.label} provides a live quote only — no candles. Configure Twelve Data (free key) or Pyth for charts, analysis and backtests.`);
    return tracked(p.id, () => p.history!(tf, opts));
  }

  /** Initial chart data: the most recent `count` bars of the requested timeframe. Falls back to cached candles. */
  async load(tfId: string, count = 1500): Promise<Bar[]> {
    const p = this.provider();
    if (!p) throw new Error('No market-data provider connected. Configure one in Settings → Market data.');
    const kind = p.id;
    const { base, target, derived } = basePlan(tfId, p);
    const ratio = derived ? Math.ceil(target.seconds / base.seconds) : 1;
    const needed = Math.min(5000, count * ratio);
    let series = this.base.get(base.id);
    if (!series || series.length < Math.min(needed, 200)) {
      const cacheKey = `recent:${kind}:${base.id}`;
      try {
        const fetched = await this.fetchNative(base.id, { count: needed });
        if (this.kind !== kind) throw new Error('Data source changed while loading — reloading.');
        series = mergeBars(series ?? [], fetched);
        idbSet(cacheKey, series.slice(-5000)).catch(() => {});
      } catch (e) {
        if (e instanceof NoCandlesError) throw e;
        const cached: Bar[] | undefined = await idbGet(cacheKey).catch(() => undefined);
        if (!cached?.length) throw e;
        series = mergeBars(series ?? [], cached);
        console.warn(`Using cached ${kind} ${base.id} candles:`, (e as Error).message);
      }
      this.base.set(base.id, series);
    } else {
      // Cached in memory but possibly not polled since: fetch the missing tail so analysis never uses old candles.
      const last = series[series.length - 1];
      const nowSec = Date.now() / 1000;
      if (last.time + 2 * base.seconds < nowSec && (marketHoursNow()?.open ?? true) && !this.pollTimers.has(base.id) && !this.closeStream) {
        const missing = Math.min(5000, Math.ceil((nowSec - last.time) / base.seconds) + 2);
        try {
          const tail = await this.fetchNative(base.id, { count: missing });
          if (this.kind === kind) { series = mergeBars(series, tail); this.base.set(base.id, series); }
        } catch (e) { console.warn(`Could not refresh ${base.id} tail:`, (e as Error).message); }
      }
    }
    return derived ? aggregate(series, target) : series.slice();
  }

  /** Load older history (scrolling left). Returns the full series for the timeframe. */
  async loadOlder(tfId: string, count = 1500): Promise<Bar[] | null> {
    const p = this.provider();
    if (!p?.caps.history) return null;
    const { base, target, derived } = basePlan(tfId, p);
    if (this.exhausted.has(base.id)) return null;
    const series = this.base.get(base.id);
    if (!series?.length) return null;
    const ratio = derived ? Math.ceil(target.seconds / base.seconds) : 1;
    const older = await this.fetchNative(base.id, { count: Math.min(5000, count * ratio), end: series[0].time - 1 });
    const fresh = older.filter((b) => b.time < series[0].time);
    if (!fresh.length) {
      this.exhausted.add(base.id);
      return null;
    }
    const merged = mergeBars(fresh, series);
    this.base.set(base.id, merged);
    return derived ? aggregate(merged, target) : merged.slice();
  }

  /**
   * Historical range for backtests. Cached in IndexedDB per source/timeframe so repeated runs are fast and stay
   * within free-plan quotas. onProgress reports human-readable progress.
   */
  async range(tfId: string, from: number, to: number, onProgress?: (msg: string) => void): Promise<{ bars: Bar[]; source: FeedKind }> {
    const p = this.provider();
    if (!p) throw new Error('No market-data provider connected. Configure Twelve Data or Pyth in Settings → Market data.');
    if (!p.caps.history) throw new NoCandlesError(`${p.label} provides quotes only — historical candles need Twelve Data or Pyth.`);
    const kind = p.id;
    const { base, target, derived } = basePlan(tfId, p);
    const key = `bars:${kind}:${base.id}`;
    let cached: Bar[] = (await idbGet(key).catch(() => undefined)) ?? [];
    const have = (t0: number, t1: number) => cached.length > 0 && cached[0].time <= t0 + base.seconds * 3 && cached[cached.length - 1].time >= t1 - base.seconds * 3;
    const nowSec = Date.now() / 1000;
    if (!have(from, Math.min(to, nowSec - base.seconds))) {
      let end = Math.min(to, Math.floor(nowSec));
      let page = 0;
      let rateWaits = 0;
      while (end > from) {
        page++;
        onProgress?.(`Downloading ${base.id} candles from ${p.label} (page ${page})…`);
        let bars: Bar[];
        try {
          bars = await this.fetchNative(base.id, { count: 5000, start: from, end });
        } catch (e) {
          if (e instanceof ProviderError && e.status === 429 && rateWaits < 5) {
            rateWaits++;
            onProgress?.(`${p.label} rate limit reached — waiting 60 s before continuing (free plans allow few requests per minute)…`);
            await sleep(61_000);
            continue;
          }
          throw e;
        }
        if (this.kind !== kind) throw new Error('Data source changed during download — please run the backtest again.');
        if (!bars.length) break;
        cached = mergeBars(cached, bars);
        if (bars[0].time <= from || bars.length < 4000) break;
        end = bars[0].time - 1;
      }
      await idbSet(key, cached.slice(-400000)).catch(() => {});
    }
    const slice = cached.filter((b) => b.time >= from && b.time <= to);
    return { bars: derived ? aggregate(slice, target) : slice, source: kind };
  }
}

export const feed = new FeedManager();
