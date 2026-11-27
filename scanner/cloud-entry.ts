/**
 * Serverless entry for the AUREX cloud scanner. Bundled by `npm run build:cloud-scan` into
 * api/_lib/cloud-scan.mjs (firebase-admin and web-push stay external Node dependencies).
 * All secrets come from server environment variables — never from the browser.
 */
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import webpush from 'web-push';
import { scanOnce, type CloudScanResult } from './core';

export interface CloudScanConfigError { ok: false; missing: string[] }

function parseServiceAccount(raw: string): any {
  const txt = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  const sa = JSON.parse(txt);
  if (typeof sa.private_key === 'string') sa.private_key = sa.private_key.replace(/\\n/g, '\n');
  return sa;
}

export async function runCloudScan(env: Record<string, string | undefined>): Promise<CloudScanResult | CloudScanConfigError> {
  const pyth = (env.PYTH_API_KEY ?? '').trim();
  const td = (env.TWELVEDATA_API_KEY ?? '').trim();
  const provider = env.SCAN_PROVIDER === 'twelvedata' || (!pyth && td) ? 'twelvedata' : 'pyth';
  const need: Record<string, string | undefined> = {
    FIREBASE_SERVICE_ACCOUNT: env.FIREBASE_SERVICE_ACCOUNT,
    SCANNER_UID: env.SCANNER_UID,
    VAPID_PUBLIC_KEY: env.VAPID_PUBLIC_KEY || env.VITE_VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY: env.VAPID_PRIVATE_KEY,
    [provider === 'pyth' ? 'PYTH_API_KEY' : 'TWELVEDATA_API_KEY']: provider === 'pyth' ? pyth : td,
  };
  const missing = Object.entries(need).filter(([, v]) => !v || !String(v).trim()).map(([k]) => k);
  if (missing.length) return { ok: false, missing };

  const sa = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT!);
  if (!getApps().length) initializeApp({ credential: cert(sa), projectId: sa.project_id });
  webpush.setVapidDetails(env.VAPID_SUBJECT || 'mailto:alerts@example.com', need.VAPID_PUBLIC_KEY!, env.VAPID_PRIVATE_KEY!);

  return scanOnce({
    db: getFirestore(),
    uid: env.SCANNER_UID!.trim(),
    push: webpush,
    appUrl: (env.APP_URL || 'https://xauusd-trading-terminal.vercel.app').replace(/\/$/, ''),
    provider,
    pythKey: pyth || undefined,
    tdKey: td || undefined,
    expectEverySec: Math.max(60, Number(env.SCAN_EVERY_SEC) || 300),
    mode: 'cloud',
    log: (...a) => console.log('[cloud-scan]', ...a),
  });
}
