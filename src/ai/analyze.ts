/**
 * Orchestrates the multi-agent analysis and the Final Signal Reviewer.
 * Pure and deterministic: same candles + market snapshot + config ⇒ same report. Used by the app, the background
 * scanner and the backtester, so live signals and backtests follow identical rules. Analysis only — never trades.
 */
import { sessionState } from '../lib/time';
import { agentsFor } from './agentSet';
import { hashConfig, mergeConfig, MTF_ROLES, TF_SECONDS, type AiConfig } from './config';
import { buildContext, type AnalysisContext } from './context';
import { buildPlan } from './levels';
import { fairValueGaps, orderBlocks, supplyDemand } from './smc';
import { BUILTIN_AI_STRATEGIES, type StrategyDef } from './strategies';
import type { AgentReport, AiOverlay, AnalysisReport, AnalysisTf, Candidate, CandleSet, MarketSnapshot, MtfRow, ScoreBreakdown, Side, SignalStatus, TradePlan } from './types';

export interface AnalyzeOptions {
  /** analysis time (unix s). Defaults to the market snapshot time. Bars must have closed by then. */
  asOf?: number;
  /** extra strategies (custom scripts) */
  extraStrategies?: StrategyDef[];
}

interface Evaluated { cand: Candidate; met: number; total: number; mandatoryMet: boolean; plan: TradePlan | null; agents: AgentReport[]; score: ScoreBreakdown }

/** number of mandatory conditions still missing */
const missing = (e: Evaluated) => e.cand.conditions.filter((c) => c.mandatory && !c.met).length;

const ZERO: ScoreBreakdown = { trend: 0, structure: 0, indicators: 0, liquidity: 0, risk: 0, total: 0 };

function scoreOf(agents: AgentReport[]): ScoreBreakdown {
  const g = (a: AgentReport['agent']) => agents.find((x) => x.agent === a)?.score ?? 0;
  const s = { trend: g('mtf'), structure: g('structure'), indicators: g('indicators'), liquidity: g('smc'), risk: g('risk') };
  return { ...s, total: s.trend + s.structure + s.indicators + s.liquidity + s.risk };
}

export function enabledStrategies(cfg: AiConfig, extra: StrategyDef[] = []): StrategyDef[] {
  return [...BUILTIN_AI_STRATEGIES, ...extra].filter((s) => cfg.strategies[s.id]?.enabled !== false);
}

export function sessionOpen(cfg: AiConfig, t: number): { open: boolean; names: string[] } {
  const ss = sessionState(t).filter((s) => s.isOpen).map((s) => s.name);
  const ok = (cfg.sessions.asia && (ss.includes('Tokyo') || ss.includes('Sydney'))) || (cfg.sessions.london && ss.includes('London')) || (cfg.sessions.newyork && ss.includes('New York'));
  return { open: ok, names: ss };
}

function overlayFor(ctx: AnalysisContext, plan: TradePlan | null): AiOverlay {
  const tf = ctx.entryTf;
  const st = ctx.structure[tf];
  const bars = ctx.bars[tf] ?? [];
  const zones = st && bars.length > 30 ? [...fairValueGaps(bars, ctx.entry.atr), ...orderBlocks(bars, st.events), ...supplyDemand(bars, ctx.entry.atr).slice(-3)].filter((z) => !z.mitigated).slice(-10) : [];
  return { tf, levels: st?.levels ?? [], events: (st?.events ?? []).slice(-8), sweeps: (st?.sweeps ?? []).slice(-6), zones, pools: st?.pools ?? [], plan };
}

/** Minimum closed candles per timeframe for a reliable read (structure needs 30, indicators ~35, EMA 200 needs 200). */
const MIN_BARS = 60;

/** D1 → entry TF table, from closed candles only. */
export function mtfTable(ctx: AnalysisContext, biases: Partial<Record<AnalysisTf, AnalysisReport['biases'][AnalysisTf]>>): MtfRow[] {
  const rows: MtfRow[] = [];
  const seen = new Set<AnalysisTf>();
  for (const { key } of MTF_ROLES) {
    const tf = key === 'entry' ? ctx.entryTf : ctx.cfg.mtf[key];
    if (seen.has(tf)) continue;
    seen.add(tf);
    const st = ctx.structure[tf], ind = ctx.ind[tf], bars = ctx.bars[tf] ?? [];
    const last = bars[bars.length - 1];
    const ev = st?.events[st.events.length - 1];
    const sup = st?.levels.find((l) => l.kind === 'support'), res = st?.levels.find((l) => l.kind === 'resistance');
    let emaStack: MtfRow['emaStack'] = 'n/a';
    if (ind?.ema20 != null && ind.ema50 != null) {
      const e200 = ind.ema200 ?? NaN;
      emaStack = ind.close > ind.ema20 && ind.ema20 > ind.ema50 && (!Number.isFinite(e200) || ind.ema50 > e200) ? 'bullish'
        : ind.close < ind.ema20 && ind.ema20 < ind.ema50 && (!Number.isFinite(e200) || ind.ema50 < e200) ? 'bearish' : 'mixed';
    }
    rows.push({
      tf, role: key, bias: biases[tf] ?? st?.bias ?? 'neutral', trendLabel: st?.trendLabel ?? (bars.length ? 'Not enough closed candles' : 'No data'),
      bars: bars.length, lastClose: last?.close ?? null, lastTime: last?.time ?? null,
      lastEvent: ev ? { kind: ev.kind, direction: ev.direction, level: ev.level, time: ev.time } : null,
      support: sup?.price ?? null, resistance: res?.price ?? null, emaStack,
      rsi: ind && Number.isFinite(ind.rsi) ? ind.rsi : null, adx: ind && Number.isFinite(ind.adx) ? ind.adx : null, atr: ind && Number.isFinite(ind.atr) ? ind.atr : null,
      insufficient: bars.length < MIN_BARS,
    });
  }
  return rows;
}

export function analyze(set: CandleSet, market: MarketSnapshot, cfgIn: Partial<AiConfig> | AiConfig, opts: AnalyzeOptions = {}): AnalysisReport {
  const cfg = mergeConfig(cfgIn);
  let asOf = opts.asOf ?? market.updatedAt ?? Math.floor(Date.now() / 1000);
  if (cfg.allowFormingCandle) asOf += TF_SECONDS[cfg.entryTf];
  const ctx = buildContext(set, asOf, cfg);
  const entryBars = ctx.entry.bars;
  const barTime = entryBars[entryBars.length - 1]?.time ?? 0;
  const configHash = hashConfig(cfg);
  const limitations = [
    'Candle-based analysis: tick order inside a candle is unknown.',
    'Smart Money Concepts are price-pattern definitions from OHLC data; no institutional order-flow data is used.',
    'The confidence score is a rule-based evidence checklist (0–100), NOT a win probability or a statistically verified chance of success.',
  ];
  limitations.push("Independent spot XAU/USD data — your broker's XAUUSD CFD price can differ (spread, markup, server time).");
  if (market.spreadAssumed) limitations.push(`The source has no bid/ask: an assumed broker spread of ${market.spread.toFixed(2)} is applied to BUY entries and SELL stops.`);
  if (!market.fresh) limitations.push(`Market data is ${market.freshness ?? 'not fresh'}${market.ageSec != null ? ` (${Math.round(market.ageSec)}s old)` : ''} — no entry can be confirmed from it.`);

  const evaluated: Evaluated[] = [];
  for (const strat of enabledStrategies(cfg, opts.extraStrategies)) {
    for (const side of ['BUY', 'SELL'] as Side[]) {
      let cand: Candidate | null = null;
      try { cand = strat.evaluate(ctx, side); } catch (e) { cand = null; }
      if (!cand) continue;
      const mand = cand.conditions.filter((c) => c.mandatory);
      const mandatoryMet = mand.every((c) => c.met);
      const met = cand.conditions.filter((c) => c.met).length;
      const plan = mandatoryMet ? buildPlan(ctx, cand, market) : null;
      const agents = mandatoryMet ? agentsFor(ctx, side, plan, market) : [];
      evaluated.push({ cand, met, total: cand.conditions.length, mandatoryMet, plan, agents, score: mandatoryMet ? scoreOf(agents) : ZERO });
    }
  }

  const sess = sessionOpen(cfg, asOf);
  const gates: string[] = [];
  if (!market.fresh) gates.push(market.freshness === 'closed' ? 'The gold market is closed.' : `Market data is ${market.freshness ?? 'stale'}${market.ageSec != null ? ` (${Math.round(market.ageSec)}s old)` : ''}.`);
  if (!sess.open) gates.push(`Outside your preferred sessions (open now: ${sess.names.join(', ') || 'none'}).`);
  if (entryBars.length < 60) gates.push(`Insufficient data: only ${entryBars.length} closed ${cfg.entryTf} candles available.`);

  const passes = (e: Evaluated) => e.mandatoryMet && !!e.plan && e.agents.find((a) => a.agent === 'risk')?.verdict === 'pass' && e.score.total >= cfg.minScore;
  const confirmed = evaluated.filter(passes).sort((a, b) => b.score.total - a.score.total);
  const sides = new Set(confirmed.map((e) => e.cand.side));

  let status: SignalStatus = 'WAIT';
  let chosen: Evaluated | null = null;
  const waitReasons: string[] = [...gates];
  if (confirmed.length && sides.size === 1 && gates.length === 0) {
    chosen = confirmed[0];
    status = 'CONFIRMED';
  } else {
    if (sides.size > 1) waitReasons.push('BUY and SELL setups conflict — waiting for clarity.');
    // best partial setup → SETUP_FORMING with the list of what is missing
    const ranked = [...evaluated].sort((a, b) => (b.mandatoryMet ? 1 : 0) - (a.mandatoryMet ? 1 : 0) || b.score.total - a.score.total || missing(a) - missing(b));
    const best = ranked[0];
    if (best && missing(best) <= 1) {
      chosen = best;
      status = 'SETUP_FORMING';
      for (const c of best.cand.conditions.filter((x) => !x.met && x.mandatory)) waitReasons.push(`${best.cand.strategyName} ${best.cand.side}: needs "${c.label}" (${c.detail}).`);
      const risk = best.agents.find((a) => a.agent === 'risk');
      if (risk?.verdict === 'fail') waitReasons.push(`${best.cand.strategyName} ${best.cand.side}: ${risk.summary}`);
      if (best.mandatoryMet && best.score.total < cfg.minScore) waitReasons.push(`Evidence score ${best.score.total} is below your minimum ${cfg.minScore}.`);
    } else {
      status = evaluated.length ? 'WATCHING' : 'WAIT';
      if (!waitReasons.length) waitReasons.push('No strategy has its core conditions in place. Waiting is the default.');
    }
  }

  const decisionSide: Side | null = status === 'CONFIRMED' && chosen ? chosen.cand.side : null;
  const agents = chosen?.agents.length ? chosen.agents : agentsFor(ctx, chosen?.cand.side ?? null, chosen?.plan ?? null, market);
  const score = chosen?.agents.length ? chosen.score : scoreOf(agents);

  // Final Signal Reviewer
  const lean = chosen?.cand.side ?? null;
  const reasonsFor: string[] = [];
  const reasonsAgainst: string[] = [];
  for (const a of agents) {
    for (const e of a.evidence) {
      if (!lean || e.supports === 'neutral') continue;
      (e.supports === lean ? reasonsFor : reasonsAgainst).push(`${a.title.replace(' Analyst', '')}: ${e.label} — ${e.detail}`);
    }
    for (const w of a.warnings) reasonsAgainst.push(`${a.title.replace(' Analyst', '')}: ${w}`);
  }
  if (chosen) for (const c of chosen.cand.conditions.filter((x) => x.met)) reasonsFor.unshift(`${chosen.cand.strategyName}: ${c.label} — ${c.detail}`);
  const reviewer: AgentReport = {
    agent: 'reviewer', title: 'Final Signal Reviewer',
    verdict: decisionSide ? (decisionSide === 'BUY' ? 'bullish' : 'bearish') : 'neutral',
    score: score.total, maxScore: 100,
    summary: decisionSide
      ? `${decisionSide} confirmed by ${chosen!.cand.strategyName}: all mandatory rules met, RR 1:${chosen!.plan!.rr1.toFixed(2)}, evidence ${score.total}/100 (min ${cfg.minScore}).`
      : `WAIT — ${waitReasons[0] ?? 'no valid setup.'}`,
    evidence: [], warnings: decisionSide ? [] : waitReasons,
  };

  const biases = (agents.find((a) => a.agent === 'mtf')?.data?.biases ?? {}) as AnalysisReport['biases'];
  const mtf = mtfTable(ctx, biases);
  const dataWarnings: string[] = [];
  if (!market.fresh) dataWarnings.push(market.freshness === 'closed' ? 'Market closed: prices are the last available, no signal can be confirmed.' : `Stale data: price is ${market.freshness ?? 'not fresh'}${market.ageSec != null ? ` (${Math.round(market.ageSec)}s old)` : ''}.`);
  for (const row of mtf) if (row.insufficient) dataWarnings.push(`Insufficient ${row.tf} data: ${row.bars} closed candles (needs ${MIN_BARS}).`);
  const confirmations = chosen
    ? [
      ...chosen.cand.conditions.filter((c) => c.met).map((c) => `${c.label}: ${c.detail}`),
      ...agents.flatMap((a) => a.evidence.filter((e) => lean && e.supports === lean).map((e) => `${a.title.replace(' Analyst', '')}: ${e.label} (${e.detail})`)).slice(0, 8),
    ]
    : [];
  const sec = TF_SECONDS[cfg.entryTf];
  const expiresAt = status === 'CONFIRMED' && barTime ? barTime + sec + cfg.expiryBars * sec : null;
  const lastClose = entryBars[entryBars.length - 1]?.close;
  const intrabar = lastClose != null && market.bid > 0
    ? [{ unconfirmed: true as const, note: `Forming ${cfg.entryTf} candle (unconfirmed, not used by any rule): live bid ${market.bid.toFixed(2)} vs last closed ${lastClose.toFixed(2)} (${market.bid >= lastClose ? '+' : ''}${(market.bid - lastClose).toFixed(2)}).` }]
    : [];
  return {
    id: `${cfg.entryTf}-${barTime}-${configHash}`,
    createdAt: Math.floor(Date.now() / 1000),
    symbol: market.symbol ?? 'XAUUSD',
    market,
    entryTf: cfg.entryTf,
    barTime,
    decision: decisionSide ?? 'WAIT',
    status,
    strategy: chosen?.cand.strategy ?? null,
    strategyName: chosen?.cand.strategyName ?? null,
    plan: status === 'CONFIRMED' || status === 'SETUP_FORMING' ? chosen?.plan ?? null : null,
    score,
    minScore: cfg.minScore,
    biases,
    agents: [...agents, reviewer],
    candidates: evaluated.map((e) => ({ strategy: e.cand.strategyName, side: e.cand.side, met: e.met, total: e.total, status: passes(e) ? 'CONFIRMED' : missing(e) <= 1 ? 'SETUP_FORMING' : 'WATCHING' })),
    reasonsFor,
    reasonsAgainst,
    waitReasons: decisionSide ? [] : waitReasons,
    configHash,
    limitations,
    overlay: overlayFor(ctx, chosen?.plan ?? null),
    mtf,
    htfDirection: biases[cfg.mtf.direction] ?? 'neutral',
    confirmations,
    expiresAt,
    dataWarnings,
    intrabar,
  };
}
