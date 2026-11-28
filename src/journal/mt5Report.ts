/**
 * Free, exact import of a MetaTrader trade-history report (no AI, nothing leaves the device).
 *  - MT5: Toolbox → History → right-click → Report → HTML ("Trade History Report": Positions / Deals / Results)
 *  - MT4: Account History → right-click → Save as (Detailed) Report ("Closed Transactions")
 * Columns are matched by their header names, so brokers that add/hide columns (Exness, GTC, …) still parse.
 * Pure string parsing (no DOM) so it is unit-tested in Node.
 */
import type { ExtractedTrade } from './screenshotParse';

export interface ReportCashflow {
  kind: 'deposit' | 'withdrawal' | 'cashback' | 'credit';
  amount: number; // absolute, USD (account currency)
  wallTime: string; // broker server time 'YYYY-MM-DD HH:MM:SS'
  dealId: string | null;
  comment: string;
}

export interface ReportSummary {
  format: 'mt5' | 'mt4';
  account: string | null;
  broker: string | null;
  currency: string | null;
  /** totals printed by the platform itself — used to prove the import is complete */
  totalNetProfit: number | null;
  grossProfit: number | null;
  grossLoss: number | null;
}

export interface ParsedReport { trades: ExtractedTrade[]; cashflows: ReportCashflow[]; openPositions: number; summary: ReportSummary; warnings: string[] }

/** MT reports are usually UTF-16LE with a BOM; fall back to UTF-8. */
export function decodeReport(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  // UTF-16 without BOM: every other byte is 0 in the ASCII markup
  if (b.length > 4 && b[1] === 0 && b[3] === 0) return new TextDecoder('utf-16le').decode(b);
  return new TextDecoder('utf-8').decode(b);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function text(htmlFrag: string): string {
  return htmlFrag
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

interface Cell { t: string; hidden: boolean }
function rowsOf(html: string): Cell[][] {
  const out: Cell[][] = [];
  for (const tr of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells: Cell[] = [];
    for (const td of tr[1].matchAll(/<t([dh])\b([^>]*)>([\s\S]*?)<\/t\1>/gi)) {
      cells.push({ t: text(td[3]), hidden: /class\s*=\s*["'][^"']*\bhidden\b/i.test(td[2]) });
    }
    out.push(cells);
  }
  return out;
}

/** "1 674.41" / "-1,244.64" / "" → number | null */
export function num(s: string | undefined): number | null {
  if (s == null) return null;
  const v = s.replace(/[\s  ]/g, '').replace(/,(?=\d{3}(\D|$))/g, '');
  if (v === '' || v === '-') return null;
  const n = Number(v.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** "2026.11.05 14:44:38" → "2026-11-05 14:44:38" (broker wall time, no zone) */
export function wall(s: string | undefined): string | null {
  const m = /^(\d{4})[.\-/](\d{2})[.\-/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec((s ?? '').trim());
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6] ?? '00'}` : null;
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z/]/g, '');

/** Finds a table header row containing all `need` names (normalised); returns its index and the column names. */
function findHeader(rows: Cell[][], from: number, need: string[], before = Infinity): { idx: number; cols: string[] } | null {
  for (let i = from; i < Math.min(rows.length, before); i++) {
    const cols = rows[i].filter((c) => !c.hidden).map((c) => norm(c.t));
    if (need.every((n) => cols.includes(n))) return { idx: i, cols };
  }
  return null;
}

/** Index of the n-th (0-based) occurrence of any of `names` in the header. */
function col(cols: string[], names: string[], nth = 0): number {
  let seen = 0;
  for (let i = 0; i < cols.length; i++) if (names.includes(cols[i])) { if (seen === nth) return i; seen++; }
  return -1;
}

function sectionIndex(rows: Cell[][], title: string, from = 0): number {
  const t = title.toLowerCase();
  for (let i = from; i < rows.length; i++) {
    const vis = rows[i].filter((c) => c.t !== '');
    if (vis.length === 1 && vis[0].t.toLowerCase().replace(/:$/, '') === t) return i;
  }
  return -1;
}

export function classifyCash(amount: number, comment: string): ReportCashflow['kind'] {
  if (/cash\s*back|rebate|EXD-CASHBACK|bonus/i.test(comment) && amount > 0) return 'cashback';
  if (/credit/i.test(comment)) return 'credit';
  return amount >= 0 ? 'deposit' : 'withdrawal';
}

function headerValue(rows: Cell[][], label: RegExp): string | null {
  for (const r of rows.slice(0, 12)) {
    const vis = r.map((c) => c.t).filter(Boolean);
    const i = vis.findIndex((t) => label.test(t));
    if (i >= 0 && vis[i + 1]) return vis[i + 1];
    const inline = vis.find((t) => label.test(t));
    if (inline && /:\s*\S/.test(inline)) return inline.split(/:\s*/).slice(1).join(':').trim();
  }
  return null;
}

function resultValue(rows: Cell[][], label: RegExp): number | null {
  for (const r of rows) {
    const vis = r.map((c) => c.t).filter(Boolean);
    const i = vis.findIndex((t) => label.test(t));
    if (i >= 0) return num(vis[i + 1]);
  }
  return null;
}

export function parseReport(html: string): ParsedReport {
  const rows = rowsOf(html);
  const warnings: string[] = [];
  const trades: ExtractedTrade[] = [];
  const cashflows: ReportCashflow[] = [];
  let openPositions = 0;
  const isMt5 = sectionIndex(rows, 'positions') >= 0;
  const mk = (cells: string[], c: Record<string, number>, kind: ExtractedTrade['kind']): ExtractedTrade | null => {
    const side = (cells[c.type] ?? '').toLowerCase();
    if (side !== 'buy' && side !== 'sell') return null;
    const g = (k: string) => (c[k] >= 0 ? cells[c[k]] : undefined);
    const taxes = num(g('taxes')) ?? 0;
    const commission = num(g('commission'));
    return {
      ticket: g('ticket') || null, symbol: g('symbol') || null, side, lots: num(g('lots')),
      openPrice: num(g('open')), closePrice: num(g('close')), sl: num(g('sl')) || null, tp: num(g('tp')) || null,
      openTime: wall(g('openTime')), openTimeText: g('openTime') || null, closeTime: wall(g('closeTime')), closeTimeText: g('closeTime') || null,
      profit: num(g('profit')), commission: commission == null && !taxes ? null : (commission ?? 0) + taxes, swap: num(g('swap')),
      kind, uncertain: [], rowText: cells.filter(Boolean).join(' · '), imageIndexes: [],
    };
  };

  if (isMt5) {
    // ---- Positions (one row per closed position)
    const pStart = sectionIndex(rows, 'positions');
    const oStart = sectionIndex(rows, 'orders', pStart + 1);
    const h = findHeader(rows, pStart, ['time', 'position', 'symbol', 'type', 'volume', 'price', 'profit'], oStart > 0 ? oStart : Infinity);
    if (!h) warnings.push('Could not find the Positions table header.');
    else {
      const c = {
        openTime: col(h.cols, ['time'], 0), closeTime: col(h.cols, ['time'], 1), ticket: col(h.cols, ['position']), symbol: col(h.cols, ['symbol']),
        type: col(h.cols, ['type']), lots: col(h.cols, ['volume']), open: col(h.cols, ['price'], 0), close: col(h.cols, ['price'], 1),
        sl: col(h.cols, ['s/l']), tp: col(h.cols, ['t/p']), commission: col(h.cols, ['commission']), swap: col(h.cols, ['swap']), profit: col(h.cols, ['profit']), taxes: -1,
      };
      for (let i = h.idx + 1; i < (oStart > 0 ? oStart : rows.length); i++) {
        const cells = rows[i].filter((x) => !x.hidden).map((x) => x.t);
        if (!wall(cells[0])) continue;
        const t = mk(cells, c, 'closed_position');
        if (t) trades.push(t);
      }
    }
    // ---- Deals: balance operations (deposits, withdrawals, cashback) + how each position was closed
    const dStart = sectionIndex(rows, 'deals');
    const dEnd = sectionIndex(rows, 'open positions', dStart + 1);
    const dh = dStart >= 0 ? findHeader(rows, dStart, ['time', 'deal', 'type', 'profit'], dEnd > 0 ? dEnd : Infinity) : null;
    if (dh) {
      const ti = col(dh.cols, ['time']), di = col(dh.cols, ['deal']), ty = col(dh.cols, ['type']), pi = col(dh.cols, ['profit']), ci = col(dh.cols, ['comment']);
      const dir = col(dh.cols, ['direction']), si = col(dh.cols, ['symbol']), vi = col(dh.cols, ['volume']), pr = col(dh.cols, ['price']);
      const exits = new Map<string, ('tp' | 'sl' | 'so' | 'manual')[]>();
      for (let i = dh.idx + 1; i < (dEnd > 0 ? dEnd : rows.length); i++) {
        const cells = rows[i].filter((x) => !x.hidden).map((x) => x.t);
        if (dir >= 0 && /^(out|out by|in\/out)$/i.test(cells[dir] ?? '') && wall(cells[ti])) {
          const tag = /^\[(tp|sl|so)\b/i.exec(ci >= 0 ? cells[ci] ?? '' : '')?.[1]?.toLowerCase() as 'tp' | 'sl' | 'so' | undefined;
          const key = `${wall(cells[ti])}|${cells[si]}|${num(cells[pr])}`;
          exits.set(key, [...(exits.get(key) ?? []), tag ?? 'manual']);
          continue;
        }
        const type = (cells[ty] ?? '').toLowerCase();
        if (!['balance', 'credit', 'bonus'].includes(type) || !wall(cells[ti])) continue;
        const amount = num(cells[pi]);
        if (amount == null || amount === 0) continue;
        const comment = ci >= 0 ? cells[ci] ?? '' : '';
        cashflows.push({ kind: type === 'credit' ? 'credit' : classifyCash(amount, comment), amount: Math.abs(amount), wallTime: wall(cells[ti])!, dealId: cells[di] || null, comment });
      }
      // Link each closed position to its closing deal (same close time, symbol and price). Several positions closed in
      // the same instant at the same price share the reasons in order (e.g. one SL hitting two positions).
      for (const t of trades) {
        const key = `${t.closeTime}|${t.symbol}|${t.closePrice}`;
        const list = exits.get(key);
        if (list?.length) t.exitReason = list.shift();
      }
    }
    // ---- Open positions are counted (not imported: they have no close yet)
    const opStart = sectionIndex(rows, 'open positions');
    if (opStart >= 0) for (let i = opStart + 1; i < rows.length; i++) {
      const cells = rows[i].filter((x) => !x.hidden).map((x) => x.t);
      if (cells.length === 1 && cells[0]) break;
      if (wall(cells[0]) && /^(buy|sell)$/i.test(cells[3] ?? '')) openPositions++;
    }
  } else {
    // ---- MT4 "Closed Transactions": Ticket | Open Time | Type | Size | Item | Price | S / L | T / P | Close Time | Price | Commission | Taxes | Swap | Profit
    const h = findHeader(rows, 0, ['ticket', 'opentime', 'type', 'size', 'item', 'profit']);
    if (!h) warnings.push('This does not look like an MT5 "Trade History Report" or an MT4 statement.');
    else {
      const c = {
        ticket: col(h.cols, ['ticket']), openTime: col(h.cols, ['opentime']), closeTime: col(h.cols, ['closetime']), type: col(h.cols, ['type']),
        lots: col(h.cols, ['size']), symbol: col(h.cols, ['item']), open: col(h.cols, ['price'], 0), close: col(h.cols, ['price'], 1),
        sl: col(h.cols, ['s/l']), tp: col(h.cols, ['t/p']), commission: col(h.cols, ['commission']), taxes: col(h.cols, ['taxes']), swap: col(h.cols, ['swap']), profit: col(h.cols, ['profit']),
      };
      let section: 'closed' | 'open' | 'other' = 'closed';
      for (let i = h.idx + 1; i < rows.length; i++) {
        const cells = rows[i].filter((x) => !x.hidden).map((x) => x.t);
        const vis = cells.filter(Boolean);
        if (vis.length === 1 && /open trades|working orders|summary/i.test(vis[0])) section = /open trades/i.test(vis[0]) ? 'open' : 'other';
        if (section === 'other') continue;
        const type = (cells[c.type] ?? '').toLowerCase();
        if (type === 'balance' || type === 'credit') {
          const amount = num(cells[cells.length - 1]);
          const comment = cells.slice(c.type + 1, -1).filter(Boolean).join(' ');
          if (amount && wall(cells[c.openTime])) cashflows.push({ kind: type === 'credit' ? 'credit' : classifyCash(amount, comment), amount: Math.abs(amount), wallTime: wall(cells[c.openTime])!, dealId: cells[c.ticket] || null, comment });
          continue;
        }
        if (section === 'open') { if (type === 'buy' || type === 'sell') openPositions++; continue; }
        const t = mk(cells, c, 'closed_position');
        if (t && t.closeTime) trades.push(t);
      }
    }
  }

  const summary: ReportSummary = {
    format: isMt5 ? 'mt5' : 'mt4',
    account: headerValue(rows, /^account:?$/i) ?? null,
    broker: headerValue(rows, /^company:?$/i) ?? null,
    currency: /\b(USD|USC|EUR|GBP|JPY|AUD)\b/.exec(headerValue(rows, /^account:?$/i) ?? '')?.[1] ?? null,
    totalNetProfit: resultValue(rows, /^total net profit:?$/i),
    grossProfit: resultValue(rows, /^gross profit:?$/i),
    grossLoss: resultValue(rows, /^gross loss:?$/i),
  };
  if (!trades.length && !warnings.length) warnings.push('No closed positions were found in this report.');
  if (summary.currency && summary.currency !== 'USD') warnings.push(`The account currency is ${summary.currency}; AUREX records amounts as USD.`);
  return { trades, cashflows, openPositions, summary, warnings };
}

/** Net trading result of the parsed trades (profit + commission + swap as signed by the broker). */
export function reportNet(trades: ExtractedTrade[]): number {
  let n = 0;
  for (const t of trades) n += (t.profit ?? 0) + (t.commission ?? 0) + (t.swap ?? 0);
  return Math.round(n * 100) / 100;
}

/** Broker symbols carry suffixes (XAUUSDm, XAUUSD.r, XAUUSDc, GOLD#): normalise for the journal. */
export function normaliseSymbol(s: string | null): string {
  const raw = (s ?? 'XAUUSD').trim();
  if (/^gold/i.test(raw)) return 'XAUUSD';
  // drop a separated suffix ("xauusd.gtc", "XAUUSD#", "XAUUSD_i"), then a trailing lowercase tag after an upper-case
  // core ("XAUUSDm", "BTCUSDc")
  let base = raw.split(/[.#_\-+]/)[0] || raw;
  base = base.replace(/^([A-Z0-9]{3,})[a-z]+$/, '$1');
  return base.toUpperCase();
}

/** Units per 1.0 lot by instrument (broker standard specs); the broker's own profit is still what gets saved. */
export function contractSizeFor(symbol: string, goldDefault: number): number {
  const s = normaliseSymbol(symbol);
  if (s.startsWith('XAU')) return goldDefault;
  if (s.startsWith('XAG')) return 5000;
  if (/^(BTC|ETH|LTC|XRP|SOL|BNB|ADA|DOT|DOGE)/.test(s)) return 1;
  if (/^[A-Z]{6}$/.test(s)) return 100000;
  return 1;
}
