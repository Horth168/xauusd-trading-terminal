import type { VercelRequest, VercelResponse } from '@vercel/node';
import { rateLimited, requireUser } from './_auth.js';
import { configured, pythHistory, pythLatest, tdHistory, UpstreamError } from './_market.js';

/**
 * Market-data proxy (read-only). The browser never sees provider keys.
 *   GET /api/market?op=status
 *   GET /api/market?op=history&provider=twelvedata|pyth&tf=M5&count=500[&end=unix][&start=unix]
 *   GET /api/market?op=quote&provider=pyth
 * Every data route requires a signed-in AUREX user (Firebase ID token): the provider keys are paid or quota-limited
 * and must not be usable by anyone who finds the URL. Requests are also rate-limited per IP.
 */
const ip = (req: VercelRequest) => String(req.headers['x-forwarded-for'] ?? req.socket?.remoteAddress ?? 'unknown').split(',')[0].trim();

const TF_SEC: Record<string, number> = { M1: 60, M5: 300, M15: 900, M30: 1800, H1: 3600, H2: 7200, H4: 14400, H8: 28800, D1: 86400, W1: 604800, MN1: 2592000 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const op = String(req.query.op ?? 'status');
  const provider = String(req.query.provider ?? '');
  res.setHeader('Cache-Control', 'no-store');

  if (op === 'status') {
    res.status(200).json({ ...configured(), ai: Boolean(process.env.ANTHROPIC_API_KEY), time: Date.now() });
    return;
  }
  if (rateLimited(`mkt:${ip(req)}`, 90, 60_000)) { res.status(429).json({ error: 'rate_limited', message: 'Too many market-data requests — slow down.' }); return; }

  try {
    const uid = await requireUser(req, res);
    if (!uid) return;
    if (rateLimited(`mkt-user:${uid}`, 120, 60_000)) { res.status(429).json({ error: 'rate_limited', message: 'Too many market-data requests — slow down.' }); return; }
    if (op === 'history') {
      const tf = String(req.query.tf ?? '');
      const sec = TF_SEC[tf];
      if (!sec) { res.status(400).json({ error: 'bad_tf' }); return; }
      const count = Math.min(5000, Math.max(1, Number(req.query.count ?? 500) || 500));
      const end = Number(req.query.end) || undefined;
      const start = Number(req.query.start) || undefined;
      let bars;
      if (provider === 'twelvedata') bars = await tdHistory(tf, { outputsize: count, start, end });
      else if (provider === 'pyth') {
        const to = end ?? Math.floor(Date.now() / 1000);
        // ~1.45× covers weekends/closures so `count` real candles are usually returned.
        const from = start ?? to - Math.ceil(count * sec * 1.45);
        bars = (await pythHistory(tf, from, to)).slice(-count);
      } else { res.status(400).json({ error: 'bad_provider' }); return; }
      // Ranges that end in the past never change and can be cached at the edge.
      if (end && end < Date.now() / 1000 - 2 * sec) res.setHeader('Cache-Control', 's-maxage=86400');
      res.status(200).json({ provider, tf, bars });
      return;
    }
    if (op === 'quote' && provider === 'pyth') {
      res.status(200).json({ provider, ...(await pythLatest()) });
      return;
    }
    res.status(400).json({ error: 'bad_request' });
  } catch (e: any) {
    const status = e instanceof UpstreamError ? e.status : 502;
    res.status(status >= 400 && status < 600 ? status : 502).json({ error: 'upstream', message: String(e?.message ?? e) });
  }
}
