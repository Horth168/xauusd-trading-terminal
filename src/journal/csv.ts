/** Pure CSV export/import mapping for journal trades (no storage access, unit tested). */
import { parseCsv, toCsv } from '../lib/format';
import { resolvePnl, round2 } from './calc';
import { netOf, resultOf, type Emotion, type JournalTrade } from './stats';

const EMOTION_IDS: Emotion[] = ['calm', 'confident', 'fearful', 'greedy', 'impatient', 'revenge', 'tired', 'fomo', 'neutral'];

/** Columns written by exportCsvRows — importCsv reads them back (round trip), plus common broker headers. */
export const EXPORT_COLUMNS = [
  'close_time_utc', 'open_time_utc', 'instrument', 'side', 'entry', 'exit', 'sl', 'tp', 'lots', 'contract_size',
  'gross_pnl', 'commission_cost', 'swap_cost', 'other_fees', 'total_costs', 'net_pnl', 'pnl_override', 'result',
  'strategy', 'timeframe', 'emotion', 'mistakes', 'lessons', 'notes', 'screenshots_before', 'screenshots_after', 'screenshots', 'source',
] as const;

const iso = (sec?: number) => (typeof sec === 'number' && sec > 0 ? new Date(sec * 1000).toISOString() : '');
/** inline (data:) images are too large for a CSV cell — only hosted URLs are exported */
const urls = (a?: string[]) => (a ?? []).filter((u) => /^https?:/i.test(u)).join(' ');

export function exportCsvRows(trades: JournalTrade[]): Record<string, unknown>[] {
  return [...trades].sort((a, b) => a.date - b.date).map((t) => ({
    close_time_utc: iso(t.date), open_time_utc: iso(t.openTime), instrument: t.instrument, side: t.side,
    entry: t.entry, exit: t.exit, sl: t.sl ?? '', tp: t.tp ?? '', lots: t.lots, contract_size: t.contractSize ?? '',
    gross_pnl: t.pnl, commission_cost: t.commission ?? '', swap_cost: t.swap ?? '', other_fees: t.otherFees ?? '',
    total_costs: t.fees ?? 0, net_pnl: round2(netOf(t)), pnl_override: t.pnlOverride == null ? '' : t.pnlOverride ? 'yes' : 'no', result: resultOf(t),
    strategy: t.strategy ?? '', timeframe: t.timeframe ?? '', emotion: t.emotion ?? '', mistakes: t.mistakes ?? '', lessons: t.lessons ?? '', notes: t.notes ?? '',
    screenshots_before: urls(t.screenshotsBefore), screenshots_after: urls(t.screenshotsAfter), screenshots: urls(t.screenshots), source: t.source ?? '',
  }));
}

export const exportCsv = (trades: JournalTrade[]) => (trades.length ? toCsv(exportCsvRows(trades)) : EXPORT_COLUMNS.join(','));

const parseDate = (v: string): number | null => {
  if (!v) return null;
  if (/^\d{9,11}$/.test(v)) return Number(v); // unix seconds
  const s = v.trim().replace(/^(\d{4})\.(\d{2})\.(\d{2})/, '$1-$2-$3').replace(' ', 'T');
  const ms = Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(s) ? s : `${s}Z`); // no offset → UTC
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
};

/**
 * Parses a trade CSV. Accepts this app's export (see EXPORT_COLUMNS) and generic broker exports with headers like
 * date/close time, side/type, entry/open price, exit/close price, lots/volume, profit, commission, swap.
 * Generic broker `commission` is taken as a cost (absolute value) and broker `swap` is signed (negative = charge),
 * so it is converted to a cost by negating it. Dates without an offset are read as UTC.
 */
export function parseTradeCsv(text: string, defaultContractSize = 100): { trades: Omit<JournalTrade, 'id'>[]; skipped: number } {
  const rows = parseCsv(text);
  const trades: Omit<JournalTrade, 'id'>[] = [];
  let skipped = 0;
  for (const r of rows) {
    const lower = new Map(Object.entries(r).map(([k, v]) => [k.toLowerCase().trim(), v]));
    const g = (...keys: string[]) => { for (const k of keys) { const v = lower.get(k); if (v != null && v !== '') return v; } return ''; };
    const has = (k: string) => lower.has(k);
    const num = (v: string) => { if (v === '') return undefined; const n = Number(v.replace(/[,$\s]/g, '')); return Number.isFinite(n) ? n : undefined; };

    const date = parseDate(g('close_time_utc', 'date', 'close time', 'close_time', 'time'));
    const openTime = parseDate(g('open_time_utc', 'open time', 'open_time', 'entry time')) ?? undefined;
    const entry = num(g('entry', 'open price', 'open_price', 'price'));
    const exit = num(g('exit', 'close price', 'close_price'));
    const lots = num(g('lots', 'volume', 'size')) ?? 0;
    const side: 'buy' | 'sell' = g('side', 'type', 'direction').toLowerCase().startsWith('s') ? 'sell' : 'buy';
    const contractSize = num(g('contract_size', 'contract size')) ?? (has('contract_size') ? undefined : defaultContractSize);

    let commission: number | undefined, swap: number | undefined, otherFees: number | undefined;
    if (has('commission_cost') || has('swap_cost') || has('other_fees')) {
      commission = num(g('commission_cost')); swap = num(g('swap_cost')); otherFees = num(g('other_fees'));
    } else {
      const c = num(g('commission', 'fees')), sw = num(g('swap'));
      commission = c == null ? undefined : Math.abs(c);
      swap = sw == null ? undefined : -sw;
    }
    const legacyFees = num(g('total_costs'));
    const grossCol = num(g('gross_pnl', 'pnl', 'profit', 'profit/loss', 'p&l'));
    const overrideCol = g('pnl_override').toLowerCase();
    // Rows from a broker carry the broker's actual profit → keep it as an override; our own export says explicitly.
    const pnlOverride = overrideCol ? overrideCol === 'yes' || overrideCol === 'true' : grossCol != null;
    const resolved = resolvePnl({ side, entry, exit, lots, contractSize, pnl: grossCol, pnlOverride, commission, swap, otherFees, fees: legacyFees });

    if (date == null || entry == null || exit == null || resolved.pnl == null) { skipped++; continue; }
    const emotion = g('emotion').toLowerCase() as Emotion;
    const list = (v: string) => (v ? v.split(/\s+/).filter(Boolean) : undefined);
    trades.push({
      date, openTime, instrument: (g('instrument', 'symbol') || 'XAUUSD').toUpperCase(), side, entry, exit, lots,
      sl: num(g('sl', 's/l', 'stop loss')) ?? null, tp: num(g('tp', 't/p', 'take profit')) ?? null,
      contractSize, commission, swap, otherFees, pnl: resolved.pnl, fees: resolved.fees, pnlOverride: resolved.manual,
      strategy: g('strategy') || undefined, timeframe: g('timeframe', 'tf') || undefined,
      emotion: EMOTION_IDS.includes(emotion) ? emotion : undefined,
      mistakes: g('mistakes') || undefined, lessons: g('lessons', 'lessons learned') || undefined, notes: g('notes', 'comment') || undefined,
      screenshotsBefore: list(g('screenshots_before')), screenshotsAfter: list(g('screenshots_after')), screenshots: list(g('screenshots')),
      source: 'csv',
    });
  }
  return { trades, skipped };
}

