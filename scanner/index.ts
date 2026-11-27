/**
 * AUREX background scanner (optional) — runs 24/5 on any always-on machine (PC, VPS, Raspberry Pi). No broker,
 * no MT5 terminal:
 *
 *   Twelve Data / Pyth (read-only)  →  src/ai engine (same code as app & backtester)  →  Firestore  →  Web Push
 *
 * It works without any browser open. It NEVER places, modifies or closes orders: it only reads prices and writes
 * analysis records/notifications.
 */
import { readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cert, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import webpush from 'web-push';
import { scanStep, shouldNotify, type ScanEvent } from '../src/ai/monitor';
import { marketClient, type ScannerProvider } from './market';
import { mergeConfig, type AiConfig } from '../src/ai/config';
import { notificationText, lifecycleText, reportSummary } from '../src/ai/explain';
import { scriptStrategy, type StrategyDef } from '../src/ai/strategies';
import { isActive } from '../src/ai/signals';
import { notifyEvent, sendToAll as coreSendToAll } from './core';
import type { SignalRecord } from '../src/ai/types';

const here = dirname(fileURLToPath(import.meta.url));
const VERSION = '2.0.0';

// ---------------- env ----------------
function loadEnv(file: string) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] == null) process.env[m[1]] = m[2];
  }
}
loadEnv(resolve(here, '.env'));
const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (v == null || v === '') throw new Error(`Missing ${k} in scanner/.env (see scanner/.env.example)`);
  return v;
};

const PROVIDER = (process.env.MARKET_PROVIDER === 'pyth' ? 'pyth' : 'twelvedata') as ScannerProvider;
const TD_KEY = PROVIDER === 'twelvedata' ? env('TWELVEDATA_API_KEY') : undefined;
const PYTH_KEY = PROVIDER === 'pyth' ? env('PYTH_API_KEY') : undefined;
const UID = env('SCANNER_UID');
const APP_URL = env('APP_URL', 'https://xauusd-trading-terminal.vercel.app');
const HEALTH_PORT = Number(env('HEALTH_PORT', '8770'));

// ---------------- Firebase (service account stays on this machine) ----------------
const saPath = resolve(here, env('FIREBASE_SERVICE_ACCOUNT', './service-account.json'));
if (!existsSync(saPath)) throw new Error(`Service account file not found at ${saPath}. Download it from Firebase Console → Project settings → Service accounts.`);
const sa = JSON.parse(readFileSync(saPath, 'utf8'));
initializeApp({ credential: cert(sa), projectId: sa.project_id });
const db = getFirestore();
const userDoc = db.collection('xau_users').doc(UID);
const col = (name: string) => userDoc.collection(name);

webpush.setVapidDetails(env('VAPID_SUBJECT', 'mailto:alerts@example.com'), env('VAPID_PUBLIC_KEY'), env('VAPID_PRIVATE_KEY'));

// ---------------- market data (read-only) ----------------
const { loadCandles, loadMarket } = marketClient({ provider: PROVIDER, tdKey: TD_KEY, pythKey: PYTH_KEY, assumedSpread: 0.25, entryTf: () => cfg.entryTf });

// ---------------- state ----------------
let cfg: AiConfig = mergeConfig(null);
let extra: StrategyDef[] = [];
let active: SignalRecord[] = [];
const status: Record<string, unknown> = { version: VERSION, startedAt: Date.now(), online: true, mode: 'pc', expectEverySec: 60, provider: PROVIDER, bridge: 'unknown', lastScan: null, lastError: null, lastDecision: null };
let lastReportKey = '';
let lastHeartbeat = 0;
let busy = false;

const clean = <T>(v: T): T => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'number' && !Number.isFinite(x) ? null : x === undefined ? null : x)));
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

// live config + custom strategies from the app
userDoc.collection('settings').doc('ai').onSnapshot((s) => {
  cfg = mergeConfig((s.data()?.data as Partial<AiConfig>) ?? null);
  log('config loaded', `minScore=${cfg.minScore} minRR=${cfg.minRR} entryTf=${cfg.entryTf}`);
}, (e) => log('config listener error', e.message));
col('indicators').onSnapshot((snap) => {
  extra = snap.docs.map((d) => d.data()).filter((d) => d.kind === 'strategy' && cfg.strategies[`custom:${d.id}`]?.enabled)
    .map((d) => scriptStrategy(d.id, d.name, d.code));
}, (e) => log('scripts listener error', e.message));

async function loadActive() {
  const snap = await col('ai_signals').where('outcome', 'in', ['PENDING_ENTRY', 'OPEN', 'TP1_HIT', 'TP2_HIT']).get();
  active = snap.docs.map((d) => d.data() as SignalRecord).filter(isActive);
  log(`tracking ${active.length} active signal(s)`);
}

// ---------------- push ----------------
const sendToAll = (payload: { title: string; body: string; url: string; tag: string }) => coreSendToAll(db, UID, webpush, payload);
const notify = (e: ScanEvent) => notifyEvent(db, UID, webpush, cfg, e, APP_URL, log);

// test notifications requested from the app (Notifications page → "Send test")
col('push_requests').where('status', '==', 'pending').onSnapshot(async (snap) => {
  for (const d of snap.docs) {
    await d.ref.update({ status: 'sending' });
    const r = await sendToAll({ title: 'AUREX — test', body: 'Background notifications are working. This was sent by your scanner, not the browser.', url: `${APP_URL}/notifications`, tag: `test-${d.id}` });
    await d.ref.update(clean({ status: 'done', results: r.results, devices: r.devices, doneAt: Math.floor(Date.now() / 1000) }));
  }
}, (e) => log('push request listener error', e.message));

// ---------------- scan loop ----------------
async function heartbeat(extraFields: Record<string, unknown> = {}) {
  Object.assign(status, extraFields);
  if (Date.now() - lastHeartbeat < 20_000 && !extraFields.force) return;
  lastHeartbeat = Date.now();
  await col('ai_status').doc('scanner').set(clean({ id: 'scanner', createdAt: Math.floor(Date.now() / 1000), ...status, updatedAt: Math.floor(Date.now() / 1000) }), { merge: true });
}

async function scan() {
  if (busy) return;
  busy = true;
  try {
    const set = await loadCandles();
    const { market, ageSec: tickAge, open } = await loadMarket(set);
    if (!open) { await heartbeat({ bridge: 'market closed', live: false, fresh: false }); return; }
    const now = market.updatedAt;
    const r = scanStep(set, market, cfg, active, { asOf: now, extraStrategies: extra });
    // persist signal changes
    const batch = db.batch();
    for (const c of r.changed) batch.set(col('ai_signals').doc(c.id), clean(c), { merge: true });
    if (r.created) batch.set(col('ai_signals').doc(r.created.id), clean(r.created));
    // latest report (only when something meaningful changed) + archive of confirmed reports
    const key = `${r.report.barTime}|${r.report.status}|${r.report.decision}|${r.report.strategy}`;
    if (key !== lastReportKey) {
      lastReportKey = key;
      const doc = clean({ ...r.report, id: 'latest', reportId: r.report.id, summary: reportSummary(r.report) });
      batch.set(col('ai_reports').doc('latest'), doc);
      if (r.report.status === 'CONFIRMED') batch.set(col('ai_reports').doc(r.report.id), clean({ ...r.report, summary: reportSummary(r.report) }));
    }
    await batch.commit();
    active = active.map((s) => r.changed.find((c) => c.id === s.id) ?? s).filter(isActive);
    if (r.created) active.push(r.created);
    for (const e of r.events) await notify(e);
    await heartbeat({ bridge: `${PROVIDER} ok`, live: false, fresh: market.fresh, server: PROVIDER, lastScan: now, lastDecision: r.report.decision, lastStatus: r.report.status, lastBarTime: r.report.barTime, lastError: null, activeSignals: active.length, tickAgeSec: tickAge });
    if (r.created) log(`CONFIRMED ${r.created.side} ${r.created.strategyName} score ${r.created.score.total}`);
  } catch (e: any) {
    log('scan error:', e.message);
    await heartbeat({ bridge: `${PROVIDER} error`, lastError: String(e.message).slice(0, 300), live: false, fresh: false }).catch(() => {});
  } finally {
    busy = false;
  }
}

// ---------------- health endpoint (local only) ----------------
createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ ok: true, ...status, active: active.length }));
}).listen(HEALTH_PORT, '127.0.0.1');

async function main() {
  if (process.argv.includes('--test-push')) {
    const r = await sendToAll({ title: 'AUREX — test', body: 'Test from the scanner command line.', url: `${APP_URL}/notifications`, tag: 'cli-test' });
    log('test push', JSON.stringify(r));
    process.exit(0);
  }
  log(`AUREX scanner ${VERSION} — provider ${PROVIDER}, user ${UID.slice(0, 6)}…, health http://127.0.0.1:${HEALTH_PORT}/health`);
  log('Analysis only: this service never places, modifies or closes trades.');
  await loadActive();
  await heartbeat({ force: true, online: true });
  await scan();
  const loop = async () => { await scan(); setTimeout(loop, Math.max(60, cfg.scanIntervalSec) * 1000); };
  setTimeout(loop, Math.max(60, cfg.scanIntervalSec) * 1000);
}
process.on('SIGINT', async () => { await heartbeat({ force: true, online: false }).catch(() => {}); process.exit(0); });
main().catch((e) => { console.error(e); process.exit(1); });

