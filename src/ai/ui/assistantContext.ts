/**
 * Context pack for the AUREX AI Assistant. Built ONLY from real app data: the deterministic analysis report, the
 * active market-data snapshot, stored signals, the trade journal, cash movements, saved strategies and backtests.
 * Pure (no React/Firebase) so it is testable and identical for the model and for the rule-based fallback.
 * Everything is trimmed to a character budget; what was trimmed is listed in `trimmed`.
 */
import { accountOverview, groupPnl, netOf, periodRange, resultOf, splitCashflows, summarize, type AccountBalance, type CashFlow, type JournalTrade } from '../../journal/stats';
import { bySession, byStrategy, byWeekday } from '../../journal/analytics';
import { dayKey } from '../../lib/time';
import { displayStatus, signalR, signalStats } from '../signals';
import type { AnalysisReport, SignalRecord } from '../types';
import type { BacktestPack, JournalPack, StrategyPack } from '../assistantTypes';

export type { BacktestPack, JournalPack, StrategyPack } from '../assistantTypes';

const r2 = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const iso = (t: number | null | undefined) => (t ? new Date((t > 1e11 ? t : t * 1000)).toISOString().replace('.000', '') : null);

// ---------------------------------------------------------------- journal
function summaryRow(trades: JournalTrade[], tz: string) {
  const s = summarize(trades, tz);
  return {
    trades: s.totalTrades, wins: s.wins, losses: s.losses, breakeven: s.breakeven, winRatePct: r2(s.winRate),
    grossProfits: r2(s.tradingProfits), grossLosses: r2(s.tradingLosses), costs: r2(s.tradingCosts), netPnl: r2(s.netPnl),
    avgWin: r2(s.avgProfit), avgLoss: r2(s.avgLoss), avgWinToAvgLoss: r2(s.avgRR),
    profitFactor: Number.isFinite(s.profitFactor) ? r2(s.profitFactor) : s.profitFactor > 0 ? 'infinite (no losses)' : 0,
    maxDrawdown: r2(s.maxDrawdown), largestWin: r2(s.largestWin), largestLoss: r2(s.largestLoss), lots: r2(s.lots),
    bestDay: s.bestDay ? `${s.bestDay.day} ${r2(s.bestDay.pnl)}` : null, worstDay: s.worstDay ? `${s.worstDay.day} ${r2(s.worstDay.pnl)}` : null,
  };
}

export function buildJournalPack(trades: JournalTrade[], cashItems: (CashFlow | AccountBalance)[], tz: string, now = Date.now() / 1000): JournalPack | null {
  if (!trades.length && !cashItems.length) return null;
  const sorted = [...trades].sort((a, b) => a.date - b.date);
  const inRange = ([f, t]: [number, number]) => sorted.filter((x) => x.date >= f && x.date < t);
  const tm = inRange(periodRange('thisMonth', tz, now)), lm = inRange(periodRange('lastMonth', tz, now));
  const group = <K extends string>(key: (t: JournalTrade) => K) => {
    const m = new Map<K, JournalTrade[]>();
    for (const t of sorted) { const k = key(t); if (!m.has(k)) m.set(k, []); m.get(k)!.push(t); }
    return [...m.entries()];
  };
  const bySide = group((t) => t.side).map(([side, ts]) => ({ side, trades: ts.length, net: r2(ts.reduce((a, t) => a + netOf(t), 0)), winRate: r2((ts.filter((t) => resultOf(t) === 'win').length / ts.length) * 100) }));
  const byEmotion = group((t) => t.emotion ?? 'not recorded').map(([emotion, ts]) => ({ emotion, trades: ts.length, net: r2(ts.reduce((a, t) => a + netOf(t), 0)) }));
  const { flows } = splitCashflows(cashItems);
  const acct = accountOverview(sorted, cashItems, tz);

  // ---- deterministic observations ----
  const obs: string[] = [];
  const all = summarize(sorted, tz);
  if (sorted.length) {
    const noSl = sorted.filter((t) => t.sl == null || !Number.isFinite(t.sl)).length;
    if (noSl) obs.push(`${noSl} of ${sorted.length} trades (${Math.round((noSl / sorted.length) * 100)}%) have no stop loss recorded.`);
    if (all.losses && all.wins && all.avgLoss > all.avgProfit) obs.push(`Average loss (${r2(all.avgLoss)}) is larger than average win (${r2(all.avgProfit)}).`);
    if (all.tradingCosts > 0 && all.netPnl !== 0) obs.push(`Trading costs total ${r2(all.tradingCosts)} (${r2((all.tradingCosts / Math.max(1e-9, all.tradingProfits)) * 100)}% of gross profits).`);
    const perDay = new Map<string, number>();
    for (const t of sorted) { const k = dayKey(t.date, tz); perDay.set(k, (perDay.get(k) ?? 0) + 1); }
    const busy = [...perDay.entries()].filter(([, n]) => n >= 6);
    if (busy.length) obs.push(`${busy.length} day(s) with 6 or more trades (possible over-trading), e.g. ${busy.slice(-3).map(([d, n]) => `${d}: ${n}`).join(', ')}.`);
    let streak = 0, worst = 0;
    for (const t of sorted) { if (resultOf(t) === 'loss') { streak++; worst = Math.max(worst, streak); } else streak = 0; }
    if (worst >= 3) obs.push(`Longest losing streak: ${worst} trades.`);
    const emo = byEmotion.filter((e) => ['revenge', 'fomo', 'greedy', 'impatient', 'tired', 'fearful'].includes(e.emotion) && (e.net ?? 0) < 0);
    for (const e of emo) obs.push(`Trades tagged "${e.emotion}": ${e.trades}, net ${e.net}.`);
    const ses = bySession(sorted).filter((g) => g.count >= 3).sort((a, b) => a.pnl - b.pnl)[0];
    if (ses && ses.pnl < 0) obs.push(`Weakest session: ${ses.key} (${ses.count} trades, net ${r2(ses.pnl)}).`);
    const st = byStrategy(sorted).filter((g) => g.count >= 3).sort((a, b) => a.pnl - b.pnl)[0];
    if (st && st.pnl < 0) obs.push(`Weakest strategy tag: ${st.key} (${st.count} trades, net ${r2(st.pnl)}).`);
    const quick = sorted.filter((t, i) => i > 0 && resultOf(sorted[i - 1]) === 'loss' && t.openTime != null && t.openTime - sorted[i - 1].date < 600);
    if (quick.length >= 2) obs.push(`${quick.length} trades were opened within 10 minutes after a loss.`);
  }

  return {
    trades: sorted.length,
    firstTrade: iso(sorted[0]?.date), lastTrade: iso(sorted[sorted.length - 1]?.date),
    allTime: summaryRow(sorted, tz),
    thisMonth: tm.length ? summaryRow(tm, tz) : null,
    lastMonth: lm.length ? summaryRow(lm, tz) : null,
    monthly: groupPnl(sorted, tz, 'month').slice(-12).map((m) => ({ month: m.label, net: r2(m.pnl) })),
    byStrategy: byStrategy(sorted).slice(0, 10).map((g) => ({ ...g, pnl: r2(g.pnl) ?? 0, winRate: r2(g.winRate) ?? 0 })),
    bySession: bySession(sorted).map((g) => ({ ...g, pnl: r2(g.pnl) ?? 0, winRate: r2(g.winRate) ?? 0 })),
    byWeekday: byWeekday(sorted, tz).map((g) => ({ ...g, pnl: r2(g.pnl) ?? 0, winRate: r2(g.winRate) ?? 0 })),
    bySide, byEmotion,
    account: { deposits: r2(flows.filter((f) => f.type === 'deposit').reduce((a, f) => a + f.amountUsd, 0)), withdrawals: r2(flows.filter((f) => f.type === 'withdrawal').reduce((a, f) => a + f.amountUsd, 0)), netContribution: r2(acct.netContribution), netTradingPnl: r2(acct.netTradingPnl), estimatedEquity: r2(acct.estimatedEquity), reportedBalance: acct.reportedBalance == null ? null : r2(acct.reportedBalance) },
    observations: obs,
    recent: sorted.slice(-15).reverse().map((t) => ({ date: iso(t.date), side: t.side, entry: t.entry, exit: t.exit, lots: t.lots, sl: t.sl ?? null, tp: t.tp ?? null, net: r2(netOf(t)), result: resultOf(t), strategy: t.strategy ?? null, emotion: t.emotion ?? null })),
  };
}

// ---------------------------------------------------------------- strategies & backtests

export function buildStrategyPack(docs: any[]): StrategyPack[] {
  return docs.slice(0, 12).map((d) => ({
    name: String(d.name ?? 'unnamed'), timeframe: d.timeframe, entry: String(d.entry ?? '').slice(0, 400), exit: String(d.exit ?? '').slice(0, 300),
    indicators: String(d.indicators ?? '').slice(0, 200), rr: d.rr, description: String(d.description ?? '').slice(0, 300),
  }));
}

export function buildBacktestPack(docs: any[]): BacktestPack[] {
  return [...docs].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)).slice(0, 8).map((d) => {
    const stats: Record<string, number> = {};
    for (const [k, v] of Object.entries(d.stats ?? {})) if (typeof v === 'number' && Number.isFinite(v)) stats[k] = r2(v)!;
    return { name: String(d.name ?? 'backtest'), strategy: String(d.strategy?.name ?? d.strategy?.type ?? 'n/a'), params: d.strategy?.params ?? {}, tf: String(d.tf ?? ''), from: iso(d.from), to: iso(d.to), source: d.source, stats, months: Array.isArray(d.monthly) ? d.monthly.length : undefined };
  });
}

// ---------------------------------------------------------------- analysis report
export function compactReport(r: AnalysisReport, origin?: string | null) {
  const agent = (id: string) => r.agents.find((a) => a.agent === id);
  return {
    engine: 'AUREX deterministic rule engine (closed candles only)', origin: origin ?? null,
    reportId: r.id, createdAt: iso(r.createdAt), lastClosedCandle: iso(r.barTime), entryTf: r.entryTf,
    decision: r.decision, status: r.status, strategy: r.strategyName,
    confidenceScore: { ...r.score, minimum: r.minScore, note: 'rule-based evidence checklist, NOT a win probability' },
    plan: r.plan ? { ...r.plan, calc: r.plan.calc.slice(0, 10) } : null,
    expiresAt: iso(r.expiresAt ?? null),
    htfDirection: r.htfDirection ?? null,
    mtf: r.mtf ?? Object.entries(r.biases).map(([tf, bias]) => ({ tf, bias })),
    confirmations: (r.confirmations ?? []).slice(0, 12),
    waitReasons: r.waitReasons.slice(0, 8),
    reasonsFor: r.reasonsFor.slice(0, 10), reasonsAgainst: r.reasonsAgainst.slice(0, 8),
    invalidation: r.plan?.invalidation ?? null,
    candidates: r.candidates,
    agents: r.agents.filter((a) => a.agent !== 'reviewer').map((a) => ({ agent: a.title, verdict: a.verdict, score: a.score, summary: a.summary, evidence: a.evidence.slice(0, 14).map((e) => `${e.label}: ${e.detail}`), warnings: a.warnings.slice(0, 5) })),
    levels: r.overlay.levels, liquidityPools: r.overlay.pools.slice(0, 8), sweeps: r.overlay.sweeps.slice(-6), zones: r.overlay.zones.slice(-8),
    structureEvents: r.overlay.events.slice(-6),
    indicators: agent('indicators')?.data ?? null,
    dataWarnings: r.dataWarnings ?? [],
    intrabarUnconfirmed: r.intrabar ?? [],
    limitations: r.limitations,
  };
}

export function marketPack(r: AnalysisReport | null) {
  if (!r) return null;
  const m = r.market;
  return { source: m.source, fresh: m.fresh, freshness: m.freshness ?? null, priceAgeSec: m.ageSec ?? null, bid: m.bid, ask: m.ask, spread: m.spread, spreadAssumed: !!m.spreadAssumed, timestamp: iso(m.updatedAt), symbol: m.symbol ?? 'XAUUSD' };
}

export function signalsPack(signals: SignalRecord[]) {
  const st = signalStats(signals);
  return {
    stats: { total: st.total, decided: st.decided, wins: st.wins, losses: st.losses, winRatePct: r2(st.winRate), totalR: r2(st.totalR), avgR: r2(st.avgR), maxDrawdownR: r2(st.maxDrawdownR), open: st.open, expired: st.expired, cancelled: st.cancelled },
    recent: signals.slice(0, 10).map((s) => ({
      id: s.id, created: iso(s.createdAt), side: s.side, strategy: s.strategyName, tf: s.entryTf, status: displayStatus(s), reason: s.statusReason ?? null,
      entry: [s.plan.entryLow, s.plan.entryHigh], sl: s.plan.sl, tp1: s.plan.tp1, tp2: s.plan.tp2, tp3: s.plan.tp3 ?? null, rr: [s.plan.rr1, s.plan.rr2, s.plan.rr3 ?? null],
      confidenceScore: s.score.total, resultR: signalR(s), htfDirection: s.htfDirection ?? null, expiresAt: iso(s.expiresAt ?? null),
      confirmations: (s.confirmations ?? s.reasonsFor).slice(0, 6), invalidation: s.plan.invalidation,
    })),
  };
}

// ---------------------------------------------------------------- full pack
export interface ContextInput {
  report: AnalysisReport | null;
  origin?: string | null;
  analysisError?: string | null;
  signals: SignalRecord[];
  journal: JournalPack | null;
  strategies: StrategyPack[];
  backtests: BacktestPack[];
  timezone: string;
  now?: number;
}

export interface ContextPack { pack: Record<string, unknown>; chars: number; trimmed: string[] }

/** Assemble and trim to `budget` characters (largest, least essential parts are cut first). */
export function buildContextPack(input: ContextInput, budget = 48_000): ContextPack {
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const missing: string[] = [];
  if (!input.report) missing.push(`No analysis report available${input.analysisError ? ` (${input.analysisError})` : ''}.`);
  else if (!input.report.market.fresh) missing.push(`Market data is ${input.report.market.freshness ?? 'not fresh'}: no live entry can be confirmed.`);
  if (!input.signals.length) missing.push('No stored AI signals yet.');
  if (!input.journal?.trades) missing.push('No journal trades recorded.');
  if (!input.backtests.length) missing.push('No saved backtests.');
  if (!input.strategies.length) missing.push('No saved strategies.');
  const pack: Record<string, any> = {
    generatedAt: iso(now), timezone: input.timezone, instrument: 'XAUUSD (spot gold)',
    missingData: missing,
    market: marketPack(input.report),
    analysis: input.report ? compactReport(input.report, input.origin) : null,
    signals: signalsPack(input.signals),
    journal: input.journal,
    strategies: input.strategies,
    backtests: input.backtests,
  };
  const trimmed: string[] = [];
  const size = () => JSON.stringify(pack).length;
  const steps: [string, () => void][] = [
    ['journal.recent', () => { if (pack.journal) pack.journal.recent = pack.journal.recent.slice(0, 5); }],
    ['backtests (params)', () => { pack.backtests = pack.backtests.map((b: BacktestPack) => ({ ...b, params: {} })); }],
    ['analysis.agents evidence', () => { if (pack.analysis) pack.analysis.agents = pack.analysis.agents.map((a: any) => ({ ...a, evidence: a.evidence.slice(0, 5) })); }],
    ['analysis.zones/sweeps', () => { if (pack.analysis) { pack.analysis.zones = pack.analysis.zones.slice(-3); pack.analysis.sweeps = pack.analysis.sweeps.slice(-3); } }],
    ['signals.recent', () => { pack.signals.recent = pack.signals.recent.slice(0, 4); }],
    ['journal groups', () => { if (pack.journal) { pack.journal.byWeekday = []; pack.journal.byEmotion = pack.journal.byEmotion.slice(0, 4); } }],
    ['strategies text', () => { pack.strategies = pack.strategies.map((s: StrategyPack) => ({ name: s.name, timeframe: s.timeframe, rr: s.rr })); }],
    ['analysis.candidates', () => { if (pack.analysis) pack.analysis.candidates = pack.analysis.candidates.filter((c: any) => c.status !== 'WATCHING'); }],
  ];
  for (const [name, fn] of steps) { if (size() <= budget) break; fn(); trimmed.push(name); }
  return { pack, chars: size(), trimmed };
}
