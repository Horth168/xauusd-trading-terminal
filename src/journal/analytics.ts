/**
 * Journal analytics: grouping, calendar aggregation, distributions and performance KPIs.
 * Pure functions over the user's own journal records — nothing here invents data.
 */
import { dayKey, tzOffset } from '../lib/time';
import { plannedRR, realizedR } from './calc';
import { cashSummary, dailyPnl, isCashMovement, netOf, resultOf, summarize, type CashFlow, type JournalTrade, type JournalSummary, type Period } from './stats';

// ---------------------------------------------------------------- primitives

/** Max drawdown (peak-to-trough) of a cumulative P&L path that starts at 0. Returns a positive number. */
export function maxDrawdown(pnls: number[]): { amount: number; peak: number; trough: number } {
  let cum = 0, peak = 0, amount = 0, atPeak = 0, trough = 0;
  for (const v of pnls) {
    cum += v;
    if (cum > peak) peak = cum;
    if (peak - cum > amount) { amount = peak - cum; atPeak = peak; trough = cum; }
  }
  return { amount, peak: atPeak, trough };
}

/** Gross winning net P&L ÷ gross losing net P&L. Infinity with wins and no losses, 0 with no wins. */
export function profitFactor(nets: number[]): number {
  const w = nets.filter((v) => v > 0).reduce((a, v) => a + v, 0);
  const l = -nets.filter((v) => v < 0).reduce((a, v) => a + v, 0);
  return l ? w / l : w > 0 ? Infinity : 0;
}

// ---------------------------------------------------------------- sessions & weekdays

export type Session = 'Asia' | 'London' | 'New York';
/**
 * Trading sessions by ENTRY time in UTC (fixed hours, non-overlapping so each trade counts once):
 * Asia 21:00–07:00 UTC (Sydney/Tokyo, incl. the daily rollover), London 07:00–12:00 UTC,
 * New York 12:00–21:00 UTC (the London/NY overlap is attributed to New York).
 */
export const SESSION_HOURS: { id: Session; fromUtc: number; toUtc: number }[] = [
  { id: 'Asia', fromUtc: 21, toUtc: 7 },
  { id: 'London', fromUtc: 7, toUtc: 12 },
  { id: 'New York', fromUtc: 12, toUtc: 21 },
];

export function sessionOf(sec: number): Session {
  const h = new Date(sec * 1000).getUTCHours();
  if (h >= 7 && h < 12) return 'London';
  if (h >= 12 && h < 21) return 'New York';
  return 'Asia';
}

/** Entry time of a trade (legacy records without openTime fall back to the close time). */
export const entryTime = (t: JournalTrade) => (typeof t.openTime === 'number' && t.openTime > 0 ? t.openTime : t.date);

/** Session hours shown in a timezone, e.g. "04:00–14:00" for London in Phnom Penh. */
export function sessionLabelInTz(s: { fromUtc: number; toUtc: number }, tz: string, now = Date.now() / 1000) {
  const off = Math.round(tzOffset(tz, now) / 60);
  const f = (h: number) => { const m = (((h * 60 + off) % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
  return `${f(s.fromUtc)}–${f(s.toUtc)}`;
}

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
/** Monday = 0 … Sunday = 6 of a local day key. */
export const weekdayOfKey = (key: string) => (new Date(`${key}T00:00:00Z`).getUTCDay() + 6) % 7;

export interface Group { key: string; pnl: number; count: number; wins: number; losses: number; winRate: number }

export function groupTrades(trades: JournalTrade[], keyOf: (t: JournalTrade) => string, order?: readonly string[]): Group[] {
  const map = new Map<string, Group>();
  for (const k of order ?? []) map.set(k, { key: k, pnl: 0, count: 0, wins: 0, losses: 0, winRate: 0 });
  for (const t of trades) {
    const k = keyOf(t);
    const g = map.get(k) ?? { key: k, pnl: 0, count: 0, wins: 0, losses: 0, winRate: 0 };
    g.pnl += netOf(t); g.count++;
    const r = resultOf(t);
    if (r === 'win') g.wins++; else if (r === 'loss') g.losses++;
    map.set(k, g);
  }
  return [...map.values()].map((g) => ({ ...g, pnl: Math.round(g.pnl * 100) / 100, winRate: g.count ? (g.wins / g.count) * 100 : 0 }));
}

/** Net P&L by weekday of the CLOSE date in the user's timezone (same attribution as the calendar). */
export const byWeekday = (trades: JournalTrade[], tz: string) => groupTrades(trades, (t) => WEEKDAYS[weekdayOfKey(dayKey(t.date, tz))], WEEKDAYS);
/** Net P&L by session of the ENTRY time. */
export const bySession = (trades: JournalTrade[]) => groupTrades(trades, (t) => sessionOf(entryTime(t)), SESSION_HOURS.map((s) => s.id));
export const NO_STRATEGY = '(no strategy)';
export const byStrategy = (trades: JournalTrade[]) => groupTrades(trades, (t) => t.strategy?.trim() || NO_STRATEGY).sort((a, b) => b.pnl - a.pnl);

/** Best and worst group by net P&L among groups that have trades. */
export function bestWorst(groups: Group[], exclude: string[] = []): { best: Group | null; worst: Group | null } {
  const g = groups.filter((x) => x.count > 0 && !exclude.includes(x.key));
  if (!g.length) return { best: null, worst: null };
  const sorted = [...g].sort((a, b) => b.pnl - a.pnl);
  return { best: sorted[0], worst: sorted.length > 1 ? sorted[sorted.length - 1] : null };
}

// ---------------------------------------------------------------- distribution

export interface Bucket { label: string; from: number; to: number; count: number }

const niceStep = (raw: number) => {
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
};

/** Histogram of per-trade net P&L with "nice" equal-width buckets aligned on 0 (so wins and losses never share a bucket). */
export function pnlHistogram(nets: number[], targetBuckets = 12): Bucket[] {
  if (!nets.length) return [];
  const min = Math.min(...nets), max = Math.max(...nets);
  const step = niceStep((max - min || Math.abs(max) || 1) / targetBuckets);
  const lo = Math.floor(min / step) * step;
  const hi = Math.floor(max / step) * step + step; // buckets are [from, to)
  const n = Math.max(1, Math.round((hi - lo) / step));
  const out: Bucket[] = Array.from({ length: n }, (_, i) => ({ from: lo + i * step, to: lo + (i + 1) * step, count: 0, label: '' }));
  for (const v of nets) {
    let i = Math.floor((v - lo) / step);
    if (i >= n) i = n - 1;
    if (i < 0) i = 0;
    out[i].count++;
  }
  const f = (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(Math.abs(v) % 1000 ? 1 : 0)}k` : `${Math.round(v)}`);
  return out.map((b) => ({ ...b, label: `${f(b.from)}…${f(b.to)}` }));
}

// ---------------------------------------------------------------- holding time & R

export function avgHoldingSeconds(trades: JournalTrade[]): { avg: number | null; n: number } {
  const d = trades.filter((t) => typeof t.openTime === 'number' && t.openTime > 0 && t.date >= t.openTime).map((t) => t.date - t.openTime!);
  return { avg: d.length ? d.reduce((a, v) => a + v, 0) / d.length : null, n: d.length };
}

export function fmtDuration(sec: number | null): string {
  if (sec == null) return '—';
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export function rStats(trades: JournalTrade[]): { avgR: number | null; nR: number; avgPlanned: number | null; nPlanned: number } {
  const r = trades.map(realizedR).filter((v): v is number => v != null && Number.isFinite(v));
  const p = trades.map(plannedRR).filter((v): v is number => v != null && Number.isFinite(v));
  return { avgR: r.length ? r.reduce((a, v) => a + v, 0) / r.length : null, nR: r.length, avgPlanned: p.length ? p.reduce((a, v) => a + v, 0) / p.length : null, nPlanned: p.length };
}

// ---------------------------------------------------------------- calendar

export interface DayAgg { day: string; pnl: number; count: number; wins: number }

/** Weeks (Mon–Sun) of YYYY-MM-DD keys for a YYYY-MM month; null = padding outside the month. */
export function monthGrid(ym: string): (string | null)[][] {
  const [y, m] = ym.split('-').map(Number);
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: dim }, (_, i) => `${ym}-${String(i + 1).padStart(2, '0')}`)];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

export const shiftMonth = (ym: string, k: number) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + k, 1)).toISOString().slice(0, 7);
};

export interface MonthSummary {
  month: string;
  days: Map<string, DayAgg>;
  netProfit: number; // sum of winning days' net P&L
  netLoss: number; // sum of losing days' net P&L (negative or 0)
  totalNet: number;
  winningDays: number; losingDays: number; breakevenDays: number; tradingDays: number;
  totalTrades: number; wins: number; losses: number; winRate: number; // trade win rate, %
  bestDay: DayAgg | null; worstDay: DayAgg | null;
  avgDaily: number; // total net ÷ trading days
  maxAbs: number; // largest |daily P&L| this month, for heat-map scaling
}

/** Month statistics; trades are attributed to the local day (in tz) of their close time. */
export function monthSummary(trades: JournalTrade[], ym: string, tz: string): MonthSummary {
  const list = dailyPnl(trades.filter((t) => dayKey(t.date, tz).startsWith(ym)), tz).map((d) => ({ ...d, pnl: Math.round(d.pnl * 100) / 100 }));
  const days = new Map(list.map((d) => [d.day, d]));
  const win = list.filter((d) => d.pnl > 0), loss = list.filter((d) => d.pnl < 0);
  const netProfit = win.reduce((a, d) => a + d.pnl, 0), netLoss = loss.reduce((a, d) => a + d.pnl, 0);
  const monthTrades = trades.filter((t) => dayKey(t.date, tz).startsWith(ym));
  const res = monthTrades.map(resultOf);
  const wins = res.filter((r) => r === 'win').length, losses = res.filter((r) => r === 'loss').length;
  let best: DayAgg | null = null, worst: DayAgg | null = null;
  for (const d of list) { if (!best || d.pnl > best.pnl) best = d; if (!worst || d.pnl < worst.pnl) worst = d; }
  const totalNet = Math.round((netProfit + netLoss) * 100) / 100;
  return {
    month: ym, days, netProfit, netLoss, totalNet,
    winningDays: win.length, losingDays: loss.length, breakevenDays: list.length - win.length - loss.length, tradingDays: list.length,
    totalTrades: monthTrades.length, wins, losses, winRate: monthTrades.length ? (wins / monthTrades.length) * 100 : 0,
    bestDay: best && best.pnl > 0 ? best : null, worstDay: worst && worst.pnl < 0 ? worst : null,
    avgDaily: list.length ? totalNet / list.length : 0,
    maxAbs: Math.max(0, ...list.map((d) => Math.abs(d.pnl))),
  };
}

/** Heat-map opacity 0.12…0.7 scaled by |pnl| relative to the month's largest day; 0 for no-trade / flat days. */
export const heatAlpha = (pnl: number, maxAbs: number) => (!pnl || !maxAbs ? 0 : 0.12 + 0.58 * Math.min(1, Math.abs(pnl) / maxAbs));

/** Compact signed money for small cells: +85, −1.2k, +12k. */
export function compactSigned(v: number): string {
  const s = v > 0 ? '+' : v < 0 ? '−' : '';
  const a = Math.abs(v);
  if (a >= 100000) return `${s}${Math.round(a / 1000)}k`;
  if (a >= 1000) return `${s}${(a / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${s}${a >= 10 ? Math.round(a) : a.toFixed(a % 1 ? 1 : 0)}`;
}

// ---------------------------------------------------------------- performance dashboard

export const ANALYTICS_PERIODS: Period[] = ['today', 'thisWeek', 'thisMonth', 'lastMonth', '3m', '6m', 'thisYear', 'all', 'custom'];

export interface Performance {
  summary: JournalSummary;
  drawdown: ReturnType<typeof maxDrawdown>;
  profitFactor: number;
  r: ReturnType<typeof rStats>;
  holding: ReturnType<typeof avgHoldingSeconds>;
  strategies: Group[]; bestStrategy: Group | null; worstStrategy: Group | null;
  weekdays: Group[]; bestWeekday: Group | null; worstWeekday: Group | null;
  sessions: Group[]; bestSession: Group | null;
  /** estimated equity (net cash contribution + earlier trading P&L) at the period start; null without deposits */
  startEquity: number | null;
  /** period net trading P&L ÷ start equity × 100; null when start equity ≤ 0 */
  equityGrowthPct: number | null;
  curve: { time: number; cum: number }[];
}

/**
 * KPIs for trades in [from, to). Equity growth uses the user's recorded deposits/withdrawals:
 * start equity = net cash contribution before `from` + net trading P&L before `from`.
 */
export function performance(all: JournalTrade[], flows: CashFlow[], tz: string, from: number, to: number): Performance {
  const trades = all.filter((t) => t.date >= from && t.date < to).sort((a, b) => a.date - b.date);
  const nets = trades.map(netOf);
  const strategies = byStrategy(trades);
  const weekdays = byWeekday(trades, tz);
  const sessions = bySession(trades);
  const bs = bestWorst(strategies, [NO_STRATEGY]);
  const bw = bestWorst(weekdays);
  const prior = all.filter((t) => t.date < from).reduce((a, t) => a + netOf(t), 0);
  const priorFlows = flows.filter((f) => isCashMovement(f) && f.date < from);
  const startEquity = priorFlows.length ? cashSummary(priorFlows).netContribution + prior : null;
  const summary = summarize(trades, tz);
  let cum = 0;
  return {
    summary, drawdown: maxDrawdown(nets), profitFactor: profitFactor(nets), r: rStats(trades), holding: avgHoldingSeconds(trades),
    strategies, bestStrategy: bs.best, worstStrategy: bs.worst,
    weekdays, bestWeekday: bw.best, worstWeekday: bw.worst,
    sessions, bestSession: bestWorst(sessions).best,
    startEquity, equityGrowthPct: startEquity != null && startEquity > 0 ? (summary.netPnl / startEquity) * 100 : null,
    curve: trades.map((t) => ({ time: t.date, cum: (cum += netOf(t)) })),
  };
}
