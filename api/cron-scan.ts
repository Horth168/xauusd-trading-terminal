import type { VercelRequest, VercelResponse } from '@vercel/node';
import { runCloudScan } from './_lib/cloud-scan.mjs';

/**
 * AUREX cloud scanner — runs one analysis pass and sends Web Push for new events. Call it every 5 minutes from a
 * free scheduler (e.g. cron-job.org) with the header `Authorization: Bearer <CRON_SECRET>`; Vercel Cron also works.
 * No PC needs to stay on. Analysis only: it never places, modifies or closes trades.
 */
export const config = { maxDuration: 60 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  const secret = (process.env.CRON_SECRET ?? '').trim();
  if (!secret) { res.status(503).json({ ok: false, error: 'not_configured', missing: ['CRON_SECRET'] }); return; }
  const auth = String(req.headers.authorization ?? '');
  const given = auth.startsWith('Bearer ') ? auth.slice(7).trim() : String(req.query.key ?? '');
  if (given !== secret) { res.status(401).json({ ok: false, error: 'unauthorized' }); return; }

  const t0 = Date.now();
  try {
    const r = await runCloudScan(process.env);
    if ('missing' in r) { res.status(503).json({ ok: false, error: 'not_configured', missing: r.missing }); return; }
    res.status(r.ok ? 200 : 502).json({ ...r, ms: Date.now() - t0 });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: String(e?.message ?? e).slice(0, 300) });
  }
}
