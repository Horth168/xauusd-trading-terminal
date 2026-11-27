import type { VercelRequest, VercelResponse } from '@vercel/node';
import { rateLimited, requireUser } from './_auth.js';
import { auditNumbers } from './_audit.js';

/**
 * AUREX AI Assistant chat. The model receives the user's recent conversation plus a context pack the app built
 * from REAL data (deterministic analysis report, market snapshot, signals, journal, strategies, backtests).
 * It has no tools: it cannot fetch prices, see charts or trade. Every price-like number in the answer is audited
 * against the context and the user's own messages; unknown numbers are returned as `flagged`.
 * ANTHROPIC_API_KEY stays server-side.
 */
export const config = { maxDuration: 60 };

const SYSTEM = `You are AUREX AI, the assistant inside AUREX, a personal analysis-only app for XAUUSD (spot gold).

Scope and safety:
- Discuss XAUUSD/gold trading, the user's own journal, strategies and backtests only. Politely decline unrelated requests.
- AUREX never places, modifies or closes trades, and neither do you. Never claim you executed anything. The user decides and acts.
- You are not a licensed financial adviser. Do not promise profits or certainty.

Grounding (most important):
- Use ONLY the APP DATA JSON provided in this conversation and what the user wrote. Never invent prices, levels, indicator values, signals, results, news, order flow or institutional activity.
- You have no live feed and cannot see any chart. Never claim to see a chart or a live price that is not in APP DATA.
- If APP DATA lacks what is needed, or "missingData" lists it, say so plainly and say what the user can do (e.g. connect market data, save a backtest, log trades).
- If market.fresh is false or freshness is "stale"/"closed", state that the data is stale/closed and that no entry can be confirmed from it.
- Quote prices exactly as given. Do not compute new price levels yourself; if you derive a simple figure (e.g. a difference), show the calculation.

Deterministic engine vs. you:
- "analysis" is the output of the deterministic AUREX rule engine (closed candles only). Its decision (BUY/SELL/WAIT), plan, levels and status are authoritative. Label them as "AUREX engine" output.
- Your own explanations, interpretations or suggestions must be clearly marked as your explanation, never presented as engine output. Never override a WAIT into a trade idea.
- The "confidenceScore" is a rule-based evidence checklist (0-100). It is NOT a win probability; never describe it as a chance or likelihood of winning.
- Journal and backtest figures are historical; past results do not guarantee future results.

Style:
- Be concise and structured. Use short paragraphs, bullet lists and markdown tables where helpful. No HTML.
- When you cite the market, include the data source and timestamp from APP DATA.`;

interface ChatMsg { role: 'user' | 'assistant'; content: string }

function sanitize(raw: unknown): ChatMsg[] {
  if (!Array.isArray(raw)) return [];
  const msgs: ChatMsg[] = [];
  for (const m of raw.slice(-12)) {
    const role = m?.role === 'assistant' ? 'assistant' : m?.role === 'user' ? 'user' : null;
    const content = typeof m?.content === 'string' ? m.content.slice(0, 4000).trim() : '';
    if (!role || !content) continue;
    const last = msgs[msgs.length - 1];
    if (last && last.role === role) last.content += `\n\n${content}`; // keep strict alternation
    else msgs.push({ role, content });
  }
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  return msgs;
}

/** Models that accept the server-side refusal fallback (`fallbacks: "default"`). */
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }
  const uid = await requireUser(req, res);
  if (!uid) return;
  if (rateLimited(`chat:${uid}`, 15, 60_000) || rateLimited(`chat-day:${uid}`, 300, 86_400_000)) {
    res.status(429).json({ error: 'rate_limited', message: 'Too many questions — please wait a minute.' });
    return;
  }
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) { res.status(501).json({ error: 'not_configured', message: 'No AI model is configured on the server (ANTHROPIC_API_KEY is not set).' }); return; }

  const messages = sanitize(req.body?.messages);
  const context = req.body?.context;
  if (!messages.length || messages[messages.length - 1].role !== 'user') { res.status(400).json({ error: 'bad_request', message: 'The last message must be from the user.' }); return; }
  if (!context || typeof context !== 'object') { res.status(400).json({ error: 'bad_request', message: 'context is required' }); return; }
  const contextJson = JSON.stringify(context).slice(0, 80_000);
  const model = String(process.env.AI_MODEL || 'claude-sonnet-5-5');
  const fallback = FALLBACK_MODELS.has(model);

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json',
        ...(fallback ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
      },
      body: JSON.stringify({
        model,
        max_tokens: 2500,
        system: [
          { type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } },
          { type: 'text', text: `APP DATA (JSON, built by the app from the user's real data at request time):\n${contextJson}` },
        ],
        messages,
        ...(fallback ? { fallbacks: 'default' } : {}),
      }),
      signal: AbortSignal.timeout(55_000),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) {
      const status = r.status === 429 ? 429 : 502;
      res.status(status).json({ error: r.status === 429 ? 'rate_limited' : 'model_error', message: j?.error?.message ?? `HTTP ${r.status}` });
      return;
    }
    if (j.stop_reason === 'refusal') { res.status(200).json({ answer: 'I can’t help with that request. I can analyse XAUUSD, your signals, journal, strategies and backtests.', model: j.model ?? model, flagged: [], stopReason: 'refusal' }); return; }
    const answer = (j.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n').trim();
    if (!answer) { res.status(502).json({ error: 'model_error', message: 'Empty answer from the model.' }); return; }
    const userText = messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
    res.status(200).json({
      answer: j.stop_reason === 'max_tokens' ? `${answer}\n\n_(answer truncated)_` : answer,
      model: j.model ?? model,
      flagged: auditNumbers(answer, { context, userText }),
      stopReason: j.stop_reason ?? null,
    });
  } catch (e: any) {
    res.status(502).json({ error: 'model_unreachable', message: String(e?.message ?? e) });
  }
}
