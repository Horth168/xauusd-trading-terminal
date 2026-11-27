import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notifyEvent, scanOnce, type PushApi } from './core';
import { syntheticM1 } from '../src/ai/testdata';
import { aggregate } from '../src/market/aggregate';
import { getTimeframe } from '../src/market/timeframes';
import { PYTH_XAU_FEED_ID } from '../src/market/constants';
import { mergeConfig } from '../src/ai/config';
import type { ScanEvent } from '../src/ai/monitor';

/* ---------- minimal in-memory Firestore (only what scanner/core.ts uses) ---------- */
type Data = Record<string, any>;
function fakeDb() {
  const store = new Map<string, Data>(); // full path -> data
  const docRef = (path: string): any => ({
    path,
    id: path.split('/').pop(),
    get: async () => ({ exists: store.has(path), data: () => store.get(path), id: path.split('/').pop(), ref: docRef(path) }),
    set: async (d: Data, o?: { merge?: boolean }) => { store.set(path, o?.merge ? { ...(store.get(path) ?? {}), ...d } : { ...d }); },
    create: async (d: Data) => { if (store.has(path)) throw new Error('ALREADY_EXISTS'); store.set(path, { ...d }); },
    update: async (d: Data) => { if (!store.has(path)) throw new Error('NOT_FOUND'); store.set(path, { ...store.get(path), ...d }); },
    delete: async () => { store.delete(path); },
    collection: (name: string) => colRef(`${path}/${name}`),
  });
  const docsUnder = (path: string) => [...store.entries()].filter(([k]) => k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes('/'))
    .map(([k, v]) => ({ id: k.split('/').pop(), data: () => v, ref: docRef(k) }));
  const colRef = (path: string): any => ({
    doc: (id: string) => docRef(`${path}/${id}`),
    get: async () => { const docs = docsUnder(path); return { docs, size: docs.length }; },
    where: (f: string, op: string, v: any) => ({
      get: async () => {
        const docs = docsUnder(path).filter((d) => (op === 'in' ? v.includes(d.data()[f]) : d.data()[f] === v));
        return { docs, size: docs.length };
      },
    }),
  });
  const db: any = {
    collection: (name: string) => colRef(name),
    batch: () => { const ops: (() => Promise<void>)[] = []; return { set: (ref: any, d: Data, o?: any) => ops.push(() => ref.set(d, o)), commit: async () => { for (const op of ops) await op(); } }; },
  };
  return { db, store };
}

/* ---------- stubbed market data: real-shaped Pyth responses built from deterministic synthetic candles ---------- */
const NOW = Date.UTC(2026, 10, 25, 14, 0, 30); // Wednesday, market open
const m1 = syntheticM1(60 * 24 * 130, 11, Math.floor(NOW / 1000) - 60 * 60 * 24 * 130);
const byRes: Record<string, string> = { '1': 'M1', '5': 'M5', '15': 'M15', '60': 'H1' };
let fetchCalls: string[] = [];
function stubFetch() {
  fetchCalls = [];
  vi.stubGlobal('fetch', async (url: string) => {
    fetchCalls.push(url);
    if (url.includes('/v2/price_feeds')) return new Response(JSON.stringify([{ id: PYTH_XAU_FEED_ID, market_hours: { is_open: true } }]));
    const u = new URL(url);
    const tf = byRes[u.searchParams.get('resolution')!];
    const from = Number(u.searchParams.get('from')), to = Number(u.searchParams.get('to'));
    const bars = aggregate(m1, getTimeframe(tf)).filter((b) => b.time >= from && b.time <= to);
    return new Response(JSON.stringify({ s: 'ok', t: bars.map((b) => b.time), o: bars.map((b) => b.open), h: bars.map((b) => b.high), l: bars.map((b) => b.low), c: bars.map((b) => b.close) }));
  });
}

const pushes: string[] = [];
const push: PushApi = { sendNotification: async (_s, payload) => { pushes.push(JSON.parse(payload).title); return { statusCode: 201 }; } };

describe('cloud scanner (stateless scan pass)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); stubFetch(); pushes.length = 0; });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('runs the engine, writes heartbeat + latest report + candle cache, and answers test requests', async () => {
    const { db, store } = fakeDb();
    const uid = 'u1';
    await db.collection('xau_users').doc(uid).collection('push_subscriptions').doc('dev1').set({ endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } });
    await db.collection('xau_users').doc(uid).collection('push_requests').doc('req1').set({ status: 'pending' });

    const r = await scanOnce({ db, uid, push, appUrl: 'https://app', provider: 'pyth', pythKey: 'k', expectEverySec: 300, mode: 'cloud' });
    expect(r.ok).toBe(true);
    expect(r.marketOpen).toBe(true);
    expect(['BUY', 'SELL', 'WAIT']).toContain(r.decision);
    expect(r.tests).toBe(1);
    expect(pushes).toContain('AUREX — test');
    const hb = store.get(`xau_users/${uid}/ai_status/scanner`)!;
    expect(hb).toMatchObject({ online: true, mode: 'cloud', expectEverySec: 300, provider: 'pyth', lastError: null });
    expect(store.get(`xau_users/${uid}/ai_reports/latest`)?.decision).toBe(r.decision);
    const cache = store.get(`xau_users/${uid}/ai_status/scan_cache`)!;
    expect(Object.keys(cache.cache.bars)).toEqual(expect.arrayContaining(['M5', 'M15', 'H1', 'H4', 'D1']));
    expect(store.get(`xau_users/${uid}/push_requests/req1`)?.status).toBe('done');
  });

  it('reuses the persisted candle cache on the next run (fewer provider requests)', async () => {
    const { db } = fakeDb();
    await scanOnce({ db, uid: 'u2', push, appUrl: 'https://app', provider: 'pyth', pythKey: 'k', expectEverySec: 300, mode: 'cloud' });
    const first = fetchCalls.filter((u) => u.includes('/history')).length;
    fetchCalls = [];
    vi.setSystemTime(NOW + 20_000); // same M5 candle still forming → nothing is due
    const r = await scanOnce({ db, uid: 'u2', push, appUrl: 'https://app', provider: 'pyth', pythKey: 'k', expectEverySec: 300, mode: 'cloud' });
    expect(r.ok).toBe(true);
    expect(fetchCalls.filter((u) => u.includes('/history')).length).toBeLessThan(first);
  });

  it('never sends the same event twice', async () => {
    const { db } = fakeDb();
    await db.collection('xau_users').doc('u3').collection('push_subscriptions').doc('d').set({ endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } });
    const signal: any = { id: 'sig1', side: 'BUY', status: 'CONFIRMED', outcome: 'PENDING_ENTRY', strategy: 'smc', strategyName: 'SMC', entryTf: 'M5', score: { total: 90 }, plan: { entryLow: 1, entryHigh: 2, entryRef: 2, sl: 0.5, tp1: 4, tp2: 5, rr1: 2, rr2: 3 }, market: { digits: 2 } };
    const e: ScanEvent = { type: 'confirmed', signal, key: 'sig1:confirmed' };
    const cfg = mergeConfig({ notify: { ...mergeConfig(null).notify, timeframes: [], quietStart: null, quietEnd: null } });
    await notifyEvent(db, 'u3', push, cfg, e, 'https://app');
    await notifyEvent(db, 'u3', push, cfg, e, 'https://app');
    expect(pushes.length).toBe(1);
  });

  it('does nothing but report when the market is closed', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.includes('/v2/price_feeds')) return new Response(JSON.stringify([{ id: PYTH_XAU_FEED_ID, market_hours: { is_open: false } }]));
      return new Response(JSON.stringify({ s: 'no_data' }));
    });
    const { db, store } = fakeDb();
    const r = await scanOnce({ db, uid: 'u4', push, appUrl: 'https://app', provider: 'pyth', pythKey: 'k', expectEverySec: 300, mode: 'cloud' });
    expect(r).toMatchObject({ ok: true, marketOpen: false, events: 0 });
    expect(store.get('xau_users/u4/ai_status/scanner')?.bridge).toBe('market closed');
  });
});
