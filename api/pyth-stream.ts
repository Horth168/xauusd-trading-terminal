import type { VercelRequest, VercelResponse } from '@vercel/node';
import { rateLimited, requireUser } from './_auth.js';
import { env, hermesUrl, parsePythPrice, PYTH_XAU_FEED_ID } from './_market.js';

/**
 * Relays the Pyth Hermes Server-Sent-Events stream for XAU/USD to a signed-in browser without exposing
 * PYTH_API_KEY. Serverless functions have a maximum duration, so the relay ends after ~50 s and the client
 * reconnects (with backoff). Forwarded at most every 500 ms to keep bandwidth low.
 */
export const config = { maxDuration: 60 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const uid = await requireUser(req, res);
  if (!uid) return;
  if (rateLimited(`pyth-stream:${uid}`, 6, 60_000)) { res.status(429).json({ error: 'rate_limited' }); return; }
  const key = env('PYTH_API_KEY');
  if (!key) { res.status(503).json({ error: 'not_configured', message: 'PYTH_API_KEY is not set on the server.' }); return; }

  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  req.on('close', stop);
  const timer = setTimeout(stop, 50_000);

  let upstream: Response;
  try {
    upstream = await fetch(`${hermesUrl()}/v2/updates/price/stream?ids[]=${PYTH_XAU_FEED_ID}&parsed=true&encoding=hex`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'text/event-stream' }, signal: ctrl.signal,
    });
  } catch (e: any) {
    clearTimeout(timer);
    res.status(502).json({ error: 'upstream', message: String(e?.message ?? e) });
    return;
  }
  if (!upstream.ok || !upstream.body) {
    clearTimeout(timer);
    res.status(upstream.status === 401 || upstream.status === 403 ? upstream.status : 502).json({ error: 'upstream', message: `Pyth stream HTTP ${upstream.status}` });
    return;
  }

  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(`event: hello\ndata: {"provider":"pyth"}\n\n`);
  const reader = upstream.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let lastSent = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const data = chunk.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
        if (!data) continue;
        let q = null;
        try { q = parsePythPrice(JSON.parse(data)?.parsed?.[0]); } catch { /* ignore malformed event */ }
        if (!q) continue;
        const now = Date.now();
        if (now - lastSent < 500) continue;
        lastSent = now;
        res.write(`data: ${JSON.stringify(q)}\n\n`);
      }
    }
  } catch {
    /* aborted (timeout or client closed) */
  } finally {
    clearTimeout(timer);
    res.write(`event: end\ndata: {}\n\n`);
    res.end();
  }
}
