/**
 * Pure logic for "Import from broker screenshot" (no storage, no React; unit tested in screenshotParse.test.ts).
 *
 * Flow: /api/import-trades returns rows transcribed from the screenshots (ExtractedTrade, values exactly as the broker
 * shows them) → dedupeExtracted merges the same position seen in overlapping screenshots → makeDrafts builds editable
 * review drafts (broker server time → unix, P&L check, duplicate check against the journal) → draftToTrade maps a
 * reviewed draft to a JournalTrade using the same sign conventions as csv.ts:
 *   - broker commission is a cost (absolute value),
 *   - broker swap is signed (negative = charge) → cost = −swap,
 *   - the broker's profit is kept as `pnlOverride` when it differs from the price calculation by more than $0.05.
 */
import { grossPnl, round2, tradeCosts } from './calc';
import type { JournalTrade } from './stats';
import { tzOffset } from '../lib/time';

export type ExtractField = 'ticket' | 'symbol' | 'side' | 'lots' | 'openPrice' | 'closePrice' | 'sl' | 'tp' | 'openTime' | 'closeTime' | 'profit' | 'commission' | 'swap';

/** One row as returned by /api/import-trades (values as displayed by the broker; times are broker wall-clock). */
export interface ExtractedTrade {
  ticket: string | null;
  symbol: string | null;
  side: 'buy' | 'sell' | null;
  lots: number | null;
  openPrice: number | null;
  closePrice: number | null;
  sl: number | null;
  tp: number | null;
  /** normalised broker wall time 'YYYY-MM-DD HH:MM[:SS]' (no zone) */
  openTime: string | null;
  openTimeText: string | null;
  closeTime: string | null;
  closeTimeText: string | null;
  profit: number | null;
  /** as shown by the broker (MT5: negative = charge) */
  commission: number | null;
  /** as shown by the broker (negative = charge, positive = credit) */
  swap: number | null;
  kind: 'closed_position' | 'open_position' | 'deal';
  /** from an MT5 report's closing deal; screenshots leave it undefined */
  exitReason?: 'tp' | 'sl' | 'so' | 'manual';
  uncertain: ExtractField[];
  rowText: string;
  imageIndexes: number[];
}

export interface ExtractedCashflow { type: 'deposit' | 'withdrawal' | 'credit' | 'other'; amount: number | null; time: string | null; rowText: string; imageIndex: number }

export interface ExtractResponse { trades: ExtractedTrade[]; cashflows: ExtractedCashflow[]; warnings: string[]; timezoneVisible: string | null; model: string }

export const PNL_TOLERANCE = 0.05;
export const DUP_TIME_TOLERANCE = 60;

/** Broker server-time zones. Exness MT5 server time is UTC+0; many other MT5 brokers use EET with DST (UTC+2/+3). */
export const BROKER_TIMEZONES: { value: string; label: string }[] = [
  { value: 'UTC', label: 'UTC+0 (Exness server time)' },
  { value: 'Europe/Athens', label: 'UTC+2 / +3 with DST (most MT5 brokers)' },
  { value: 'Etc/GMT-1', label: 'UTC+1 (fixed)' },
  { value: 'Etc/GMT-2', label: 'UTC+2 (fixed)' },
  { value: 'Etc/GMT-3', label: 'UTC+3 (fixed)' },
  { value: 'Europe/London', label: 'UK time (UTC+0 / +1)' },
  { value: 'America/New_York', label: 'New York (UTC−5 / −4)' },
  { value: 'Asia/Bangkok', label: 'UTC+7 (Bangkok / Phnom Penh)' },
];

// ---------------------------------------------------------------- times

/** Parses a broker wall time: '2024.11.28 14:03:22', '2024-11-28 14:03', '2024/11/28T14:03:22'. Null if invalid. */
export function parseWallTime(s: string | null | undefined): { y: number; mo: number; d: number; h: number; mi: number; s: number } | null {
  if (!s) return null;
  const m = /^\s*(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/.exec(s);
  if (!m) return null;
  const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || sec > 59) return null;
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCDate() !== d) return null; // e.g. 2024-02-30
  return { y, mo, d, h, mi, s: sec };
}

/** Broker wall time in IANA zone `tz` → unix seconds (DST-correct, two-pass offset resolution). */
export function brokerTimeToUnix(wall: string | null | undefined, tz: string): number | null {
  const p = parseWallTime(wall);
  if (!p) return null;
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) / 1000;
  let t = asUtc - tzOffset(tz, asUtc);
  t = asUtc - tzOffset(tz, t);
  return t;
}

// ---------------------------------------------------------------- duplicates inside one batch

const close = (a: number | null, b: number | null, tol: number) => a != null && b != null && Math.abs(a - b) <= tol;
const timeKey = (w: string | null) => { const p = parseWallTime(w); return p ? Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) / 1000 : null; };

/** Same position seen twice (overlapping screenshots, list + detail view)? */
export function samePosition(a: ExtractedTrade, b: ExtractedTrade): boolean {
  if (a.ticket && b.ticket) return a.ticket === b.ticket;
  if ((a.symbol && b.symbol && a.symbol !== b.symbol) || (a.side && b.side && a.side !== b.side)) return false;
  const ta = timeKey(a.openTime), tb = timeKey(b.openTime);
  return ta != null && ta === tb && close(a.openPrice, b.openPrice, 0.0001) && close(a.lots, b.lots, 1e-9);
}

const MERGE_FIELDS: ExtractField[] = ['ticket', 'symbol', 'side', 'lots', 'openPrice', 'closePrice', 'sl', 'tp', 'openTime', 'closeTime', 'profit', 'commission', 'swap'];

/** Merges duplicates: fills missing fields from the other copy; conflicting values are marked uncertain. */
export function dedupeExtracted(rows: ExtractedTrade[]): { trades: ExtractedTrade[]; merged: number; warnings: string[] } {
  const out: ExtractedTrade[] = [];
  const warnings: string[] = [];
  let merged = 0;
  for (const r of rows) {
    const hit = out.find((o) => samePosition(o, r));
    if (!hit) { out.push({ ...r, uncertain: [...r.uncertain], imageIndexes: [...r.imageIndexes] }); continue; }
    merged++;
    const conflicts: ExtractField[] = [];
    for (const f of MERGE_FIELDS) {
      const a = hit[f], b = r[f];
      if (a == null && b != null) (hit as any)[f] = b;
      else if (a != null && b != null && a !== b) conflicts.push(f);
    }
    if (!hit.openTimeText) hit.openTimeText = r.openTimeText;
    if (!hit.closeTimeText) hit.closeTimeText = r.closeTimeText;
    if (hit.kind !== 'closed_position' && r.kind === 'closed_position') hit.kind = 'closed_position';
    hit.uncertain = [...new Set([...hit.uncertain, ...r.uncertain, ...conflicts])];
    hit.imageIndexes = [...new Set([...hit.imageIndexes, ...r.imageIndexes])].sort((x, y) => x - y);
    if (r.rowText && !hit.rowText.includes(r.rowText)) hit.rowText = hit.rowText ? `${hit.rowText} | ${r.rowText}` : r.rowText;
    if (conflicts.length) warnings.push(`${hit.ticket ? `#${hit.ticket}` : 'A position'} appears in several screenshots with different ${conflicts.join(', ')} — check it.`);
  }
  return { trades: out, merged, warnings };
}

// ---------------------------------------------------------------- duplicates against the journal

export interface DupCandidate { openTime: number | null; closeTime: number | null; entry: number | null; lots: number | null; side?: 'buy' | 'sell' | null; ticket?: string | null }

/** Existing journal trade with the same open/close time (±60 s) and the same entry and lots, or the same MT5 position id. */
export function findExistingDuplicate(c: DupCandidate, existing: Pick<JournalTrade, 'id' | 'date' | 'openTime' | 'entry' | 'lots' | 'side' | 'mt5PositionId'>[]): string | null {
  const ticketNum = c.ticket && /^\d+$/.test(c.ticket) ? Number(c.ticket) : null;
  for (const t of existing) {
    if (ticketNum != null && t.mt5PositionId === ticketNum) return t.id;
    if (c.closeTime == null || c.entry == null || c.lots == null) continue;
    if (c.side && t.side !== c.side) continue;
    if (Math.abs(t.date - c.closeTime) > DUP_TIME_TOLERANCE) continue;
    if (c.openTime != null && typeof t.openTime === 'number' && Math.abs(t.openTime - c.openTime) > DUP_TIME_TOLERANCE) continue;
    if (Math.abs(t.entry - c.entry) > 0.005 || Math.abs(t.lots - c.lots) > 1e-9) continue;
    return t.id;
  }
  return null;
}

// ---------------------------------------------------------------- P&L and costs

export interface PnlCheck { calculated: number | null; mismatch: boolean; diff: number | null }

/** Compares the price-based gross with the broker's profit; mismatch when they differ by more than $0.05. */
export function pnlCheck(t: { side: 'buy' | 'sell' | null; entry: number | null; exit: number | null; lots: number | null; profit: number | null }, contractSize: number): PnlCheck {
  const calculated = grossPnl({ side: t.side ?? undefined, entry: t.entry, exit: t.exit, lots: t.lots, contractSize });
  if (calculated == null || t.profit == null) return { calculated, mismatch: false, diff: null };
  const diff = round2(t.profit - calculated);
  return { calculated, mismatch: Math.abs(diff) > PNL_TOLERANCE, diff };
}

/** Broker-displayed commission/swap → journal costs (positive = charge). Mirrors csv.ts. */
export function brokerCosts(commission: number | null | undefined, swap: number | null | undefined): { commission?: number; swap?: number } {
  const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  return {
    commission: fin(commission) ? round2(Math.abs(commission)) : undefined,
    swap: fin(swap) ? (swap === 0 ? 0 : round2(-swap)) : undefined,
  };
}

// ---------------------------------------------------------------- review drafts

export interface ReviewDraft {
  key: string;
  ticket: string | null;
  symbol: string;
  side: 'buy' | 'sell' | null;
  lots: number | null;
  entry: number | null;
  exit: number | null;
  sl: number | null;
  tp: number | null;
  /** broker wall times as transcribed (used to recompute when the broker time zone changes) */
  openWall: string | null;
  closeWall: string | null;
  openTimeText: string | null;
  closeTimeText: string | null;
  openTime: number | null;
  closeTime: number | null;
  /** user edited the times by hand → don't recompute from the broker time zone */
  timesEdited: boolean;
  profit: number | null;
  /** broker-signed, as displayed */
  commission: number | null;
  swap: number | null;
  /** true = save the broker's profit as gross P&L (pnlOverride) */
  useBrokerProfit: boolean;
  kind: ExtractedTrade['kind'];
  uncertain: ExtractField[];
  rowText: string;
  imageIndexes: number[];
  duplicateOf: string | null;
  selected: boolean;
  /** per-trade units per lot (report import: gold 100, BTC 1 …); falls back to the import's default */
  contractSize?: number;
  /** journal source label; screenshot import by default */
  source?: JournalTrade['source'];
  exitReason?: JournalTrade['exitReason'];
}

export function draftProblems(d: Pick<ReviewDraft, 'side' | 'lots' | 'entry' | 'exit' | 'closeTime' | 'kind' | 'profit' | 'useBrokerProfit'>, contractSize: number): string[] {
  const p: string[] = [];
  if (d.kind === 'open_position') p.push('still open — no close');
  if (!d.side) p.push('side missing');
  if (d.lots == null || !(d.lots > 0)) p.push('lots missing');
  if (d.entry == null) p.push('open price missing');
  if (d.exit == null) p.push('close price missing');
  if (d.closeTime == null) p.push('close time missing');
  const gross = d.useBrokerProfit ? d.profit : grossPnl({ side: d.side ?? undefined, entry: d.entry, exit: d.exit, lots: d.lots, contractSize: (d as ReviewDraft).contractSize ?? contractSize });
  if (gross == null) p.push('profit missing');
  return p;
}

export function makeDrafts(rows: ExtractedTrade[], opts: { brokerTz: string; contractSize: number; existing: Parameters<typeof findExistingDuplicate>[1] }): ReviewDraft[] {
  return rows.map((r, i) => {
    const openTime = brokerTimeToUnix(r.openTime, opts.brokerTz);
    const closeTime = brokerTimeToUnix(r.closeTime, opts.brokerTz);
    const check = pnlCheck({ side: r.side, entry: r.openPrice, exit: r.closePrice, lots: r.lots, profit: r.profit }, opts.contractSize);
    const useBrokerProfit = r.profit != null && (check.calculated == null || check.mismatch);
    const d: ReviewDraft = {
      key: `${i}-${r.ticket ?? ''}-${r.openTime ?? ''}`,
      ticket: r.ticket, symbol: (r.symbol || 'XAUUSD').toUpperCase(), side: r.side, lots: r.lots,
      entry: r.openPrice, exit: r.closePrice, sl: r.sl, tp: r.tp,
      openWall: r.openTime, closeWall: r.closeTime, openTimeText: r.openTimeText, closeTimeText: r.closeTimeText,
      openTime, closeTime, timesEdited: false,
      profit: r.profit, commission: r.commission, swap: r.swap, useBrokerProfit,
      kind: r.kind, uncertain: r.uncertain, rowText: r.rowText, imageIndexes: r.imageIndexes, exitReason: r.exitReason,
      duplicateOf: findExistingDuplicate({ openTime, closeTime, entry: r.openPrice, lots: r.lots, side: r.side, ticket: r.ticket }, opts.existing),
      selected: false,
    };
    d.selected = !d.duplicateOf && draftProblems(d, opts.contractSize).length === 0;
    return d;
  });
}

/** Recomputes unix times of drafts the user has not edited by hand after the broker time zone changes. */
export function applyBrokerTz(drafts: ReviewDraft[], brokerTz: string, existing: Parameters<typeof findExistingDuplicate>[1]): ReviewDraft[] {
  return drafts.map((d) => {
    if (d.timesEdited) return d;
    const openTime = brokerTimeToUnix(d.openWall, brokerTz);
    const closeTime = brokerTimeToUnix(d.closeWall, brokerTz);
    const wasDup = Boolean(d.duplicateOf);
    const duplicateOf = findExistingDuplicate({ openTime, closeTime, entry: d.entry, lots: d.lots, side: d.side, ticket: d.ticket }, existing);
    return { ...d, openTime, closeTime, duplicateOf, selected: duplicateOf && !wasDup ? false : d.selected };
  });
}

/** Net P&L of a draft as it would be saved (null if not computable). */
export function draftNet(d: ReviewDraft, contractSizeIn: number): number | null {
  const contractSize = d.contractSize ?? contractSizeIn;
  const gross = d.useBrokerProfit ? d.profit : grossPnl({ side: d.side ?? undefined, entry: d.entry, exit: d.exit, lots: d.lots, contractSize });
  if (gross == null) return null;
  return round2(gross - tradeCosts(brokerCosts(d.commission, d.swap)));
}

export type NewTrade = Omit<JournalTrade, 'id'>;

/** Maps a reviewed draft to a journal trade. Throws when required values are missing (callers check draftProblems first). */
export function draftToTrade(d: ReviewDraft, contractSizeIn: number, screenshotUrls: string[] = []): NewTrade {
  const contractSize = d.contractSize ?? contractSizeIn;
  const problems = draftProblems(d, contractSize);
  if (problems.length) throw new Error(problems.join(', '));
  const { commission, swap } = brokerCosts(d.commission, d.swap);
  const calculated = grossPnl({ side: d.side!, entry: d.entry, exit: d.exit, lots: d.lots, contractSize })!;
  const pnlOverride = d.useBrokerProfit && d.profit != null;
  const pnl = pnlOverride ? d.profit! : calculated;
  const fees = tradeCosts({ commission, swap });
  const ticketNum = d.ticket && /^\d{1,15}$/.test(d.ticket) ? Number(d.ticket) : undefined;
  return {
    date: d.closeTime!, openTime: d.openTime ?? undefined, instrument: d.symbol || 'XAUUSD', side: d.side!,
    entry: d.entry!, exit: d.exit!, lots: d.lots!, sl: d.sl ?? null, tp: d.tp ?? null,
    contractSize, commission, swap, pnl, fees, pnlOverride,
    mt5PositionId: ticketNum,
    screenshotsAfter: screenshotUrls.length ? screenshotUrls : undefined,
    source: d.source ?? 'screenshot',
    exitReason: d.exitReason,
  };
}

export function draftTotals(drafts: ReviewDraft[], contractSize: number) {
  let net = 0, wins = 0, losses = 0, count = 0;
  for (const d of drafts) {
    if (!d.selected) continue;
    const n = draftNet(d, contractSize);
    if (n == null) continue;
    count++; net += n;
    if (n > 0) wins++; else if (n < 0) losses++;
  }
  return { count, net: round2(net), wins, losses };
}
