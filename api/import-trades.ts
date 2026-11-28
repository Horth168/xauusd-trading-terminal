import type { VercelRequest, VercelResponse } from '@vercel/node';
import Anthropic from '@anthropic-ai/sdk';
import { rateLimited, requireUser } from './_auth.js';

/**
 * POST /api/import-trades — reads closed trades from broker trade-history screenshots (MT5 mobile History → Positions /
 * Deals lists, or position detail screens) with Claude vision and returns them as structured JSON for the app's
 * REVIEW screen. Nothing is saved here: the client shows every row for review and the user decides what to save.
 * Analysis only — this endpoint never places, modifies or closes trades. ANTHROPIC_API_KEY stays server-side.
 *
 * Body: { images: [{ mediaType, data (base64, no data: prefix needed) }], timezoneHint?, brokerHint? }
 * Returns: { trades: ExtractedTrade[], cashflows: ExtractedCashflow[], warnings: string[], timezoneVisible, model }
 */
export const config = { maxDuration: 60 }; // Vercel caps request bodies at ~4.5 MB: the client compresses screenshots to fit.

const MAX_IMAGES = 6;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const SYSTEM = `You transcribe trade-history screenshots from a retail broker app (usually MetaTrader 5 mobile, broker often Exness) into JSON for a personal trading journal.

Your only job is faithful transcription. Rules:
- Transcribe ONLY what is visible in the images. Never guess, estimate, calculate or invent a number, date, ticket or symbol.
- If a value is not visible (SL/TP are often absent in list views, commission/swap are often only on detail screens), use null.
- If a value is visible but blurry, cut off or ambiguous, still give your best reading and list the field name in "uncertain".
- Copy numbers exactly as displayed, including the sign (MT5 shows commission and swap as negative when they are charges). Remove thousands separators and currency symbols. Use "." as the decimal separator.
- Times: put the text exactly as displayed in openTimeText/closeTimeText. In openTime/closeTime write the same wall-clock time normalised to "YYYY-MM-DD HH:MM:SS" (or "YYYY-MM-DD HH:MM" when seconds are not shown) — do NOT convert time zones. MT5 shows broker SERVER time. If the full date (with year) is not visible for a time, set the normalised field to null.
- timezoneVisible: an explicit time zone or UTC offset printed on screen (e.g. "GMT+2"), otherwise null.
- Side: "buy" or "sell" exactly as the row says (MT5 "buy"/"sell", also "buy limit" filled etc. → its direction). null if not visible.
- lots: the volume in lots (MT5 shows e.g. "0.10"; for "0.10 / 0.10" use the filled volume).
- MT5 Positions list rows usually look like: "XAUUSD, sell 0.10" / "2650.12 → 2645.80" / open & close time / profit. In that layout the first price is the open price and the second is the close price.
- kind: "closed_position" for a finished position with open and close; "open_position" for a position still running (no close); "deal" for a single in/out deal row from the Deals tab (fill only the price that is shown as openPrice for an "in" deal or closePrice for an "out" deal and mention it in rowText).
- profit: the position's profit figure as shown (in MT5 this excludes commission and swap). null if not visible.
- Balance operations — deposits, withdrawals, credit, bonus, transfers, "Balance" rows — are NOT trades. Put them in "cashflows" only, never in "trades".
- Overlapping screenshots: the same position may appear in more than one image (scrolled lists, list + detail screen). Output each position ONCE (same ticket/position id, or identical symbol + side + lots + open time + open price), merge the visible fields, and list every image index where it appears in imageIndexes.
- ticket: the position/order/deal number if visible (digits only), else null.
- rowText: the visible text of that row/screen region, compact, so the user can compare.
- imageIndex is 0-based in the order the images were given.
- If an image is not a trade history screen, or nothing is readable, return no trades for it and add a short warning.
- warnings: short plain-English notes about anything the user should check (cut-off rows, unreadable values, summary totals that you did not turn into trades, etc.).`;

const numOrNull = { anyOf: [{ type: 'number' }, { type: 'null' }] };
const strOrNull = { anyOf: [{ type: 'string' }, { type: 'null' }] };
const FIELDS = ['ticket', 'symbol', 'side', 'lots', 'openPrice', 'closePrice', 'sl', 'tp', 'openTime', 'closeTime', 'profit', 'commission', 'swap'] as const;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['trades', 'cashflows', 'warnings', 'timezoneVisible'],
  properties: {
    trades: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['ticket', 'symbol', 'side', 'lots', 'openPrice', 'closePrice', 'sl', 'tp', 'openTime', 'openTimeText', 'closeTime', 'closeTimeText', 'profit', 'commission', 'swap', 'kind', 'uncertain', 'rowText', 'imageIndexes'],
        properties: {
          ticket: strOrNull,
          symbol: strOrNull,
          side: { anyOf: [{ type: 'string', enum: ['buy', 'sell'] }, { type: 'null' }] },
          lots: numOrNull,
          openPrice: numOrNull,
          closePrice: numOrNull,
          sl: numOrNull,
          tp: numOrNull,
          openTime: strOrNull,
          openTimeText: strOrNull,
          closeTime: strOrNull,
          closeTimeText: strOrNull,
          profit: numOrNull,
          commission: numOrNull,
          swap: numOrNull,
          kind: { type: 'string', enum: ['closed_position', 'open_position', 'deal'] },
          uncertain: { type: 'array', items: { type: 'string', enum: [...FIELDS] } },
          rowText: { type: 'string' },
          imageIndexes: { type: 'array', items: { type: 'integer' } },
        },
      },
    },
    cashflows: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'amount', 'time', 'rowText', 'imageIndex'],
        properties: {
          type: { type: 'string', enum: ['deposit', 'withdrawal', 'credit', 'other'] },
          amount: numOrNull,
          time: strOrNull,
          rowText: { type: 'string' },
          imageIndex: { type: 'integer' },
        },
      },
    },
    warnings: { type: 'array', items: { type: 'string' } },
    timezoneVisible: strOrNull,
  },
};

const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown, max = 400): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Defensive re-validation of the model's JSON (structured outputs guarantee the shape; this guards values). */
function sanitize(raw: any, imageCount: number) {
  const idx = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < imageCount ? (v as number) : null);
  const trades = (Array.isArray(raw?.trades) ? raw.trades : []).slice(0, 200).map((t: any) => {
    const imageIndexes = [...new Set((Array.isArray(t?.imageIndexes) ? t.imageIndexes : []).map(idx).filter((i: number | null): i is number => i != null))];
    const lots = fin(t?.lots);
    return {
      ticket: str(t?.ticket, 40)?.replace(/[^\d]/g, '') || null,
      symbol: str(t?.symbol, 20)?.toUpperCase() ?? null,
      side: t?.side === 'buy' || t?.side === 'sell' ? t.side : null,
      lots: lots != null && lots > 0 ? lots : null,
      openPrice: fin(t?.openPrice), closePrice: fin(t?.closePrice), sl: fin(t?.sl), tp: fin(t?.tp),
      openTime: str(t?.openTime, 40), openTimeText: str(t?.openTimeText, 60),
      closeTime: str(t?.closeTime, 40), closeTimeText: str(t?.closeTimeText, 60),
      profit: fin(t?.profit), commission: fin(t?.commission), swap: fin(t?.swap),
      kind: ['closed_position', 'open_position', 'deal'].includes(t?.kind) ? t.kind : 'closed_position',
      uncertain: (Array.isArray(t?.uncertain) ? t.uncertain : []).filter((f: unknown) => (FIELDS as readonly unknown[]).includes(f)),
      rowText: str(t?.rowText, 600) ?? '',
      imageIndexes: imageIndexes.length ? imageIndexes : [0],
    };
  });
  const cashflows = (Array.isArray(raw?.cashflows) ? raw.cashflows : []).slice(0, 100).map((c: any) => ({
    type: ['deposit', 'withdrawal', 'credit', 'other'].includes(c?.type) ? c.type : 'other',
    amount: fin(c?.amount), time: str(c?.time, 60), rowText: str(c?.rowText, 400) ?? '', imageIndex: idx(c?.imageIndex) ?? 0,
  }));
  const warnings = (Array.isArray(raw?.warnings) ? raw.warnings : []).map((w: unknown) => str(w, 300)).filter(Boolean).slice(0, 30) as string[];
  return { trades, cashflows, warnings, timezoneVisible: str(raw?.timezoneVisible, 40) };
}

function readImages(raw: unknown): { ok: true; images: { mediaType: string; data: string }[] } | { ok: false; message: string } {
  if (!Array.isArray(raw) || !raw.length) return { ok: false, message: 'Add at least one screenshot.' };
  if (raw.length > MAX_IMAGES) return { ok: false, message: `At most ${MAX_IMAGES} screenshots per request.` };
  const images: { mediaType: string; data: string }[] = [];
  for (const [i, im] of raw.entries()) {
    let data = typeof im?.data === 'string' ? im.data : '';
    let mediaType = typeof im?.mediaType === 'string' ? im.mediaType.toLowerCase() : '';
    const m = /^data:([^;]+);base64,/.exec(data);
    if (m) { mediaType = mediaType || m[1].toLowerCase(); data = data.slice(m[0].length); }
    if (mediaType === 'image/jpg') mediaType = 'image/jpeg';
    if (!MEDIA_TYPES.has(mediaType)) return { ok: false, message: `Screenshot ${i + 1}: unsupported image type (${mediaType || 'unknown'}).` };
    if (!data || !/^[A-Za-z0-9+/=\s]+$/.test(data)) return { ok: false, message: `Screenshot ${i + 1}: image data is not base64.` };
    data = data.replace(/\s+/g, '');
    if (Math.floor((data.length * 3) / 4) > MAX_IMAGE_BYTES) return { ok: false, message: `Screenshot ${i + 1} is larger than 4 MB after compression.` };
    images.push({ mediaType, data });
  }
  return { ok: true, images };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }
  const uid = await requireUser(req, res);
  if (!uid) return;
  if (!process.env.ANTHROPIC_API_KEY) {
    res.status(501).json({ error: 'not_configured', message: 'Screenshot import needs ANTHROPIC_API_KEY on the server.' });
    return;
  }
  if (rateLimited(`import:${uid}`, 10, 60_000) || rateLimited(`import-day:${uid}`, 100, 86_400_000)) {
    res.status(429).json({ error: 'rate_limited', message: 'Too many screenshot imports — wait a minute and try again.' });
    return;
  }

  const parsed = readImages(req.body?.images);
  if (!parsed.ok) { res.status(400).json({ error: 'bad_request', message: parsed.message }); return; }
  const { images } = parsed;
  const timezoneHint = str(req.body?.timezoneHint, 60);
  const brokerHint = str(req.body?.brokerHint, 80);

  const model = String(process.env.AI_VISION_MODEL || 'claude-opus-5-5');
  const effort = (['low', 'medium', 'high'] as const).find((e) => e === process.env.AI_VISION_EFFORT) ?? 'medium';
  const client = new Anthropic({ timeout: 55_000, maxRetries: 1 });

  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  images.forEach((im, i) => {
    content.push({ type: 'text', text: `Image ${i}:` });
    content.push({ type: 'image', source: { type: 'base64', media_type: im.mediaType as 'image/jpeg', data: im.data } });
  });
  content.push({
    type: 'text',
    text: [
      `Transcribe every closed trade visible in these ${images.length} screenshot(s) into the JSON schema.`,
      brokerHint ? `Broker/app (from the user, may be wrong): ${brokerHint}.` : '',
      timezoneHint ? `The user's own time zone is ${timezoneHint}; do NOT convert times — report them exactly as shown.` : '',
    ].filter(Boolean).join('\n'),
  });

  try {
    const msg = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      output_config: { effort, format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{ role: 'user', content }],
    });

    if (msg.stop_reason === 'refusal') {
      res.status(422).json({ error: 'refused', message: 'The AI model declined to read these images. Try different screenshots, or import a CSV instead.', model: msg.model });
      return;
    }
    if (msg.stop_reason === 'max_tokens') {
      res.status(422).json({ error: 'truncated', message: 'Too many rows to read in one go — import fewer screenshots at a time.', model: msg.model });
      return;
    }
    const text = msg.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('');
    let json: unknown;
    try { json = JSON.parse(text); } catch {
      res.status(502).json({ error: 'model_error', message: 'The AI model returned unreadable output. Please retry.', model: msg.model });
      return;
    }
    const out = sanitize(json, images.length);
    const fellBack = msg.content.some((b) => b.type === 'fallback');
    if (fellBack) out.warnings.push(`Read by fallback model ${msg.model}.`);
    res.status(200).json({ ...out, model: msg.model });
  } catch (e: unknown) {
    if (e instanceof Anthropic.APIConnectionTimeoutError) { res.status(504).json({ error: 'timeout', message: 'Reading the screenshots took too long — try fewer screenshots at a time.' }); return; }
    if (e instanceof Anthropic.RateLimitError) { res.status(429).json({ error: 'upstream_rate_limited', message: 'The AI provider is busy (rate limit). Try again in a minute.' }); return; }
    if (e instanceof Anthropic.AuthenticationError) { res.status(500).json({ error: 'bad_key', message: 'ANTHROPIC_API_KEY on the server is invalid.' }); return; }
    if (e instanceof Anthropic.BadRequestError) { res.status(400).json({ error: 'model_bad_request', message: e.message }); return; }
    if (e instanceof Anthropic.APIError) { res.status(502).json({ error: 'model_error', message: `AI provider error ${e.status ?? ''}: ${e.message}`.trim() }); return; }
    res.status(502).json({ error: 'model_unreachable', message: String((e as Error)?.message ?? e) });
  }
}
