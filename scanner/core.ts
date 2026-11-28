/**
 * Shared scanner core used by BOTH the always-on PC scanner (scanner/index.ts) and the serverless cloud scan
 * (api/cron-scan.ts, bundled into api/_lib/cloud-scan.mjs). One scan pass:
 *   candles (Twelve Data / Pyth) → same deterministic engine as the app → Firestore → Web Push.
 * Analysis only: nothing here can place, modify or close a trade.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { scanStep, shouldNotify, type ScanEvent } from '../src/ai/monitor';
import { mergeConfig, type AiConfig } from '../src/ai/config';
import { notificationText, lifecycleText, reportSummary } from '../src/ai/explain';
import { scriptStrategy, type StrategyDef } from '../src/ai/strategies';
import { isActive } from '../src/ai/signals';
import type { SignalRecord } from '../src/ai/types';
import { marketClient, type CandleCache, type ScannerProvider } from './market';

export interface PushApi {
  sendNotification(sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string, opts: Record<string, unknown>): Promise<{ statusCode: number }>;
}

export const clean = <T>(v: T): T => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'number' && !Number.isFinite(x) ? null : x === undefined ? null : x)));

export function userCollections(db: Firestore, uid: string) {
  const userDoc = db.collection('xau_users').doc(uid);
  return { userDoc, col: (name: string) => userDoc.collection(name) };
}

interface SubDoc { id: string; endpoint: string; keys: { p256dh: string; auth: string } }

/** Sends one payload to every registered device; removes subscriptions the push service reports as gone. */
/**
 * How long the push service (Apple/Google) keeps a notification for a phone that is offline (night, airplane mode).
 * 12 h so signals confirmed while you sleep still arrive when the phone reconnects; the text carries the confirm time
 * and expiry so a late delivery is never mistaken for a fresh setup. Tests are short-lived.
 */
export const PUSH_TTL_SEC = { signal: 12 * 3600, test: 15 * 60 } as const;

export async function sendToAll(db: Firestore, uid: string, push: PushApi, payload: { title: string; body: string; url: string; tag: string }, ttlSec: number = PUSH_TTL_SEC.signal) {
  const { col } = userCollections(db, uid);
  const subs = (await col('push_subscriptions').get()).docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SubDoc, 'id'>) }));
  const results: { device: string; status: number | string }[] = [];
  for (const s of subs) {
    if (!s.endpoint || !s.keys) continue;
    let attempt = 0, done = false;
    while (!done && attempt < 3) {
      attempt++;
      try {
        const r = await push.sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify(payload), { TTL: ttlSec, urgency: 'high', topic: payload.tag.slice(0, 32).replace(/[^A-Za-z0-9_-]/g, '') });
        results.push({ device: s.id.slice(0, 8), status: r.statusCode }); done = true;
      } catch (e: any) {
        const code = e?.statusCode ?? 'error';
        if (code === 404 || code === 410) { await col('push_subscriptions').doc(s.id).delete(); results.push({ device: s.id.slice(0, 8), status: `${code} removed` }); done = true; }
        else if (attempt >= 3) results.push({ device: s.id.slice(0, 8), status: String(code) });
        else await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      }
    }
  }
  return { results, devices: subs.length };
}

/** Sends a notification for a scan event exactly once (the notification_log doc id is the event key). */
export async function notifyEvent(db: Firestore, uid: string, push: PushApi, cfg: AiConfig, e: ScanEvent, appUrl: string, log: (...a: unknown[]) => void = () => {}) {
  const { col } = userCollections(db, uid);
  const decision = shouldNotify(e, cfg);
  const logRef = col('notification_log').doc(e.key);
  const base = e.type === 'confirmed' ? notificationText(e.signal) : lifecycleText(e.signal);
  const text = { title: base.title, body: `${timeLine(e, cfg.timezone)}
${base.body}` };
  try {
    await logRef.create(clean({ id: e.key, key: e.key, type: e.type, signalId: e.signal.id, title: text.title, body: text.body, createdAt: Math.floor(Date.now() / 1000), status: decision.ok ? 'sending' : `skipped: ${decision.reason}` }));
  } catch { return; } // already handled by an earlier run
  if (!decision.ok) return;
  const { results, devices } = await sendToAll(db, uid, push, { ...text, url: `${appUrl}/signals/${encodeURIComponent(e.signal.id)}`, tag: e.signal.id });
  await logRef.update(clean({ status: devices ? 'sent' : 'no devices', results, sentAt: Math.floor(Date.now() / 1000) }));
  if (e.type === 'confirmed') await col('ai_signals').doc(e.signal.id).set({ notified: true }, { merge: true });
  log(`push ${e.type} ${e.signal.id} → ${devices} device(s)`, JSON.stringify(results));
}

const clock = (secIn: number | undefined, tz: string) => {
  // never let a missing/invalid timestamp stop a notification from being sent
  const sec = Number.isFinite(secIn) && (secIn as number) > 0 ? (secIn as number) : Math.floor(Date.now() / 1000);
  try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(sec * 1000)); }
  catch { return new Date(sec * 1000).toISOString().slice(5, 16).replace('T', ' ') + ' UTC'; }
};

/** First line of every notification: when it happened (user's timezone) and, for new signals, until when it is valid. */
export function timeLine(e: ScanEvent, tz: string): string {
  const s = e.signal;
  if (e.type === 'confirmed') {
    const exp = Number.isFinite(s.expiresAt) && (s.expiresAt as number) > 0 ? ` · entry valid until ${clock(s.expiresAt, tz).split(' ').pop()}` : '';
    return `Confirmed ${clock(s.createdAt, tz)}${exp}`;
  }
  return `Updated ${clock(s.updatedAt || Math.floor(Date.now() / 1000), tz)}`;
}

export interface PriceAlertDoc {
  id: string; kind: string; active: boolean; once: boolean; price?: number; condition?: 'above' | 'below' | 'cross';
  message?: string; createdAt?: number; lastTriggered?: number; triggerCount?: number;
  /** cloud state: which side of the level price was on at the last check, and when that was (unix s) */
  cloudSide?: 'above' | 'below'; cloudCheckedAt?: number;
}

export interface AlertHit { id: string; barTime: number; direction: 'up' | 'down' }

/**
 * Pure crossing check over real candles (oldest first). A hit needs price to move from one side of the level to the
 * other — so a "rises above" alert fires once on the cross, not on every check while price stays above it.
 * Wicks count (high/low), so a spike between scans is not missed.
 */
export function evaluatePriceAlert(a: PriceAlertDoc, bars: { time: number; open: number; high: number; low: number; close: number }[], sinceSec: number): { hit: AlertHit | null; side: 'above' | 'below' | undefined } {
  const level = a.price;
  if (level == null || !Number.isFinite(level)) return { hit: null, side: a.cloudSide };
  const win = bars.filter((b) => b.time >= sinceSec);
  if (!win.length) return { hit: null, side: a.cloudSide };
  const sideOf = (p: number): 'above' | 'below' => (p >= level ? 'above' : 'below');
  let prev = a.cloudSide ?? sideOf(win[0].open);
  for (const b of win) {
    const up = prev === 'below' && b.high >= level;
    const down = prev === 'above' && b.low <= level;
    const want = a.condition ?? 'cross';
    if ((up && (want === 'above' || want === 'cross')) || (down && (want === 'below' || want === 'cross'))) {
      return { hit: { id: a.id, barTime: b.time, direction: up ? 'up' : 'down' }, side: sideOf(b.close) };
    }
    prev = sideOf(b.close);
  }
  return { hit: null, side: prev };
}

/** Checks the user's active price alerts against the candles fetched by this scan and pushes the ones that fire. */
export async function checkPriceAlerts(db: Firestore, uid: string, push: PushApi, bars: { time: number; open: number; high: number; low: number; close: number }[], tz: string, appUrl: string, nowSec = Math.floor(Date.now() / 1000)) {
  const { col } = userCollections(db, uid);
  const settings = (await col('settings').doc('main').get()).data()?.data as { notifications?: { priceAlerts?: boolean } } | undefined;
  const pushOn = settings?.notifications?.priceAlerts !== false;
  const snap = await col('alerts').where('active', '==', true).get();
  let fired = 0;
  for (const d of snap.docs) {
    const a = { ...(d.data() as PriceAlertDoc), id: d.id };
    if (a.kind !== 'price') continue;
    const createdSec = a.createdAt ? Math.floor(a.createdAt > 1e12 ? a.createdAt / 1000 : a.createdAt) : nowSec - 3600;
    const triggeredSec = a.lastTriggered ? Math.floor(a.lastTriggered > 1e12 ? a.lastTriggered / 1000 : a.lastTriggered) : 0;
    // start after: creation, the previous cloud check, and anything the open app already fired
    const since = Math.max(createdSec, a.cloudCheckedAt ?? 0, triggeredSec) - 300; // include the candle that was forming
    const { hit, side } = evaluatePriceAlert(a, bars, since);
    const patch: Record<string, unknown> = { cloudSide: side ?? null, cloudCheckedAt: nowSec };
    if (hit && (!triggeredSec || hit.barTime + 300 > triggeredSec)) {
      const key = `alert-${a.id}-${hit.barTime}`;
      let first = true;
      try { await col('notification_log').doc(key).create(clean({ id: key, key, type: 'price_alert', alertId: a.id, createdAt: nowSec, status: pushOn ? 'sending' : 'skipped: price alerts off' })); } catch { first = false; }
      if (first) {
        const lvl = a.price!.toFixed(2);
        const body = `${hit.direction === 'up' ? 'Rose above' : 'Fell below'} ${lvl} · ${clock(hit.barTime, tz)}${a.message ? `
${a.message}` : ''}`;
        if (pushOn) {
          const r = await sendToAll(db, uid, push, { title: 'XAUUSD price alert', body, url: `${appUrl}/alerts`, tag: key }, 2 * 3600);
          await col('notification_log').doc(key).update(clean({ status: r.devices ? 'sent' : 'no devices', title: 'XAUUSD price alert', body, results: r.results, sentAt: nowSec }));
        }
        Object.assign(patch, { lastTriggered: Date.now(), triggerCount: (a.triggerCount ?? 0) + 1, active: a.once ? false : a.active });
        fired++;
      }
    }
    await d.ref.set(clean(patch), { merge: true });
  }
  return fired;
}

/** "Send test via scanner" requests created by the app. */
export async function processPushRequests(db: Firestore, uid: string, push: PushApi, appUrl: string) {
  const { col } = userCollections(db, uid);
  const snap = await col('push_requests').where('status', '==', 'pending').get();
  for (const d of snap.docs) {
    await d.ref.update({ status: 'sending' });
    const r = await sendToAll(db, uid, push, { title: 'AUREX — test', body: 'Background notifications are working. This was sent by your AUREX scanner, not the browser.', url: `${appUrl}/notifications`, tag: `test-${d.id}` }, PUSH_TTL_SEC.test);
    await d.ref.update(clean({ status: 'done', results: r.results, devices: r.devices, doneAt: Math.floor(Date.now() / 1000) }));
  }
  return snap.size;
}

export async function loadConfig(db: Firestore, uid: string): Promise<{ cfg: AiConfig; extra: StrategyDef[] }> {
  const { col } = userCollections(db, uid);
  const s = await col('settings').doc('ai').get();
  const cfg = mergeConfig((s.data()?.data as Partial<AiConfig>) ?? null);
  const scripts = await col('indicators').get();
  const extra = scripts.docs.map((d) => d.data()).filter((d) => d.kind === 'strategy' && cfg.strategies[`custom:${d.id}`]?.enabled).map((d) => scriptStrategy(d.id, d.name, d.code));
  return { cfg, extra };
}

export async function loadActiveSignals(db: Firestore, uid: string): Promise<SignalRecord[]> {
  const { col } = userCollections(db, uid);
  const snap = await col('ai_signals').where('outcome', 'in', ['PENDING_ENTRY', 'OPEN', 'TP1_HIT', 'TP2_HIT']).get();
  return snap.docs.map((d) => d.data() as SignalRecord).filter(isActive);
}

export interface CloudScanEnv {
  db: Firestore; uid: string; push: PushApi; appUrl: string;
  provider: ScannerProvider; tdKey?: string; pythKey?: string;
  /** how often the scheduler calls us — lets the app show the scanner as online between runs */
  expectEverySec: number;
  mode: 'cloud' | 'pc';
  log?: (...a: unknown[]) => void;
}

export interface CloudScanResult { ok: boolean; marketOpen: boolean; decision?: string; status?: string; created?: string | null; events: number; tests: number; alerts?: number; error?: string }

/**
 * One complete, stateless scan pass (used by the cloud scheduler). Candle cache and the last report key are kept in
 * Firestore (ai_status/scan_cache) so free-plan request budgets are respected between runs.
 */
export async function scanOnce(env: CloudScanEnv): Promise<CloudScanResult> {
  const log = env.log ?? (() => {});
  const { col } = userCollections(env.db, env.uid);
  const now = () => Math.floor(Date.now() / 1000);
  const heartbeat = (fields: Record<string, unknown>) => col('ai_status').doc('scanner').set(clean({
    id: 'scanner', online: true, mode: env.mode, provider: env.provider, expectEverySec: env.expectEverySec, version: '2.1.0', updatedAt: now(), ...fields,
  }), { merge: true });

  const tests = await processPushRequests(env.db, env.uid, env.push, env.appUrl).catch(() => 0);
  const { cfg, extra } = await loadConfig(env.db, env.uid);
  const cacheRef = col('ai_status').doc('scan_cache');
  const cacheSnap = await cacheRef.get();
  const cached = (cacheSnap.data() ?? {}) as { cache?: CandleCache; lastReportKey?: string };
  const client = marketClient({ provider: env.provider, tdKey: env.tdKey, pythKey: env.pythKey, assumedSpread: cfg.assumedSpread ?? 0.25, entryTf: () => cfg.entryTf, initial: cached.cache, perMinute: 8 });
  try {
    // Check the gold schedule first: weekends/holidays cost no provider requests at all.
    if (!(await client.marketOpen())) {
      await cacheRef.set(clean({ id: 'scan_cache', cache: client.snapshot(), lastReportKey: cached.lastReportKey ?? '', updatedAt: now() }));
      await heartbeat({ bridge: 'market closed', fresh: false, lastScan: now(), lastError: null });
      return { ok: true, marketOpen: false, events: 0, tests };
    }
    const set = await client.loadCandles();
    const { market, ageSec } = await client.loadMarket(set);
    const alertsFired = await checkPriceAlerts(env.db, env.uid, env.push, set.M5 ?? set[cfg.entryTf] ?? [], cfg.timezone, env.appUrl).catch((e) => { log('price alerts failed', e?.message); return 0; });
    const active = await loadActiveSignals(env.db, env.uid);
    const r = scanStep(set, market, cfg, active, { asOf: market.updatedAt, extraStrategies: extra });
    const batch = env.db.batch();
    for (const c of r.changed) batch.set(col('ai_signals').doc(c.id), clean(c), { merge: true });
    if (r.created) batch.set(col('ai_signals').doc(r.created.id), clean(r.created));
    const key = `${r.report.barTime}|${r.report.status}|${r.report.decision}|${r.report.strategy}`;
    if (key !== cached.lastReportKey) {
      batch.set(col('ai_reports').doc('latest'), clean({ ...r.report, id: 'latest', reportId: r.report.id, summary: reportSummary(r.report) }));
      if (r.report.status === 'CONFIRMED') batch.set(col('ai_reports').doc(r.report.id), clean({ ...r.report, summary: reportSummary(r.report) }));
    }
    batch.set(cacheRef, clean({ id: 'scan_cache', cache: client.snapshot(), lastReportKey: key, updatedAt: now() }));
    await batch.commit();
    for (const e of r.events) await notifyEvent(env.db, env.uid, env.push, cfg, e, env.appUrl, log);
    const stillActive = active.map((s) => r.changed.find((c) => c.id === s.id) ?? s).filter(isActive).length + (r.created ? 1 : 0);
    await heartbeat({ bridge: `${env.provider} ok`, fresh: market.fresh, lastScan: market.updatedAt, lastDecision: r.report.decision, lastStatus: r.report.status, lastBarTime: r.report.barTime, lastError: null, activeSignals: stillActive, tickAgeSec: ageSec });
    return { ok: true, marketOpen: true, decision: r.report.decision, status: r.report.status, created: r.created?.id ?? null, events: r.events.length, tests, alerts: alertsFired };
  } catch (e: any) {
    const msg = String(e?.message ?? e).slice(0, 300);
    await heartbeat({ bridge: `${env.provider} error`, fresh: false, lastError: msg }).catch(() => {});
    return { ok: false, marketOpen: true, events: 0, tests, error: msg };
  }
}
