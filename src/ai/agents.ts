/**
 * The five specialist agents. Each is a deterministic function over calculated values that returns a structured,
 * storable report: verdict, evidence (with the direction it supports), warnings and a 0–20 score for the proposed side.
 * (Agent roles follow the "investment committee" pattern of HKUDS/Vibe-Trading, re-implemented for XAUUSD.)
 */
import type { AnalysisContext } from './context';
import { fairValueGaps, inducement, isDisplacement, orderBlocks, premiumDiscount, supplyDemand } from './smc';
import { equalLevels } from './structure';
import type { AgentReport, AnalysisTf, Bias, Evidence, MarketSnapshot, Side, TradePlan } from './types';

const f = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : 'n/a');
const sideBias = (s: Side): Bias => (s === 'BUY' ? 'bullish' : 'bearish');
const clamp = (v: number) => Math.max(0, Math.min(20, Math.round(v)));

export function structureAgent(ctx: AnalysisContext, side: Side | null): AgentReport {
  const tf = ctx.entryTf;
  const st = ctx.structure[tf], m15 = ctx.structure.M15;
  const ev: Evidence[] = [];
  const warnings: string[] = [];
  if (!st) return { agent: 'structure', title: 'Market Structure Analyst', verdict: 'neutral', score: 0, maxScore: 20, summary: 'Not enough closed candles to read structure.', evidence: [], warnings: ['insufficient data'] };
  const i = (ctx.bars[tf]?.length ?? 1) - 1;
  ev.push({ label: `${tf} structure`, detail: st.trendLabel, supports: st.bias === 'bullish' ? 'BUY' : st.bias === 'bearish' ? 'SELL' : 'neutral' });
  if (m15) ev.push({ label: 'M15 structure', detail: m15.trendLabel, supports: m15.bias === 'bullish' ? 'BUY' : m15.bias === 'bearish' ? 'SELL' : 'neutral' });
  const lastEv = st.events[st.events.length - 1];
  if (lastEv) ev.push({ label: `Latest ${lastEv.kind}`, detail: `${lastEv.direction} through ${f(lastEv.level)} (${i - lastEv.index} bars ago)`, supports: lastEv.direction === 'bullish' ? 'BUY' : 'SELL' });
  const sup = st.levels.filter((l) => l.kind === 'support')[0], res = st.levels.filter((l) => l.kind === 'resistance')[0];
  if (sup) ev.push({ label: 'Nearest support', detail: `${f(sup.price)} (${sup.touches} touch${sup.touches > 1 ? 'es' : ''})`, supports: 'neutral' });
  if (res) ev.push({ label: 'Nearest resistance', detail: `${f(res.price)} (${res.touches} touch${res.touches > 1 ? 'es' : ''})`, supports: 'neutral' });
  for (const p of st.pools.slice(0, 3)) ev.push({ label: `${p.side === 'buy' ? 'Buy' : 'Sell'}-side liquidity`, detail: `equal ${p.side === 'buy' ? 'highs' : 'lows'} at ${f(p.price)}`, supports: 'neutral' });
  let score = 0;
  if (side) {
    const want = sideBias(side);
    if (st.bias === want) score += 10; else if (st.bias !== 'neutral') warnings.push(`${tf} structure is ${st.bias}, against a ${side}`);
    if (lastEv && lastEv.direction === want && i - lastEv.index <= 20) score += 5;
    const atrNow = ctx.ind[tf]?.atr ?? 0;
    const opp = side === 'BUY' ? res : sup;
    if (!opp || Math.abs(opp.price - st.lastClose) > 0.5 * atrNow) score += 5; else warnings.push(`price is within 0.5 ATR of ${side === 'BUY' ? 'resistance' : 'support'} ${f(opp.price)}`);
  }
  return { agent: 'structure', title: 'Market Structure Analyst', verdict: st.bias, score: clamp(score), maxScore: 20, summary: `${tf}: ${st.trendLabel}.`, evidence: ev, warnings, data: { bias: st.bias, events: st.events.slice(-5) } };
}

export function indicatorAgent(ctx: AnalysisContext, side: Side | null): AgentReport {
  const x = ctx.ind[ctx.entryTf];
  if (!x) return { agent: 'indicators', title: 'Technical Indicator Analyst', verdict: 'neutral', score: 0, maxScore: 20, summary: 'Indicators need more history.', evidence: [], warnings: ['insufficient data'] };
  const p = ctx.cfg.periods;
  const ev: Evidence[] = [
    { label: `EMA ${p.emaFast}/${p.emaSlow}`, detail: `${f(x.ema12)} / ${f(x.ema26)}`, supports: x.ema12 > x.ema26 ? 'BUY' : 'SELL' },
    { label: `Stochastic ${p.stochK},${p.stochSmooth},${p.stochD}`, detail: `K ${f(x.stochK, 1)}, D ${f(x.stochD, 1)}${x.stochK < 20 ? ' (oversold)' : x.stochK > 80 ? ' (overbought)' : ''}`, supports: x.stochK > x.stochD ? 'BUY' : 'SELL' },
    { label: `CCI ${p.cci}`, detail: f(x.cci, 1), supports: x.cci > 0 ? 'BUY' : 'SELL' },
    { label: `RSI ${p.rsi}`, detail: f(x.rsi, 1), supports: x.rsi > 50 ? 'BUY' : 'SELL' },
    { label: `ADX ${p.adx}`, detail: `${f(x.adx, 1)} (+DI ${f(x.plusDI, 1)} / −DI ${f(x.minusDI, 1)})${x.adx < 20 ? ' — weak trend' : ''}`, supports: x.plusDI > x.minusDI ? 'BUY' : 'SELL' },
    { label: `ATR ${p.atr}`, detail: f(x.atr), supports: 'neutral' },
  ];
  if (x.volume != null && x.volumeAvg != null) ev.push({ label: 'Tick volume', detail: `${x.volume} vs 20-bar avg ${f(x.volumeAvg, 0)}`, supports: 'neutral' });
  // Extended coverage: informational evidence. The score below keeps its original, documented rules.
  const ext: Evidence[] = [];
  if (x.ema9 != null && x.ema20 != null && x.ema50 != null) {
    const stack = [x.ema9, x.ema20, x.ema50, x.ema100 ?? NaN, x.ema200 ?? NaN].filter((v) => Number.isFinite(v));
    const up = stack.every((v, k) => k === 0 || stack[k - 1] > v), dn = stack.every((v, k) => k === 0 || stack[k - 1] < v);
    ext.push({ label: 'EMA 9/20/50/100/200', detail: `${f(x.ema9)} / ${f(x.ema20)} / ${f(x.ema50)} / ${x.ema100 != null ? f(x.ema100) : 'n/a'} / ${x.ema200 != null ? f(x.ema200) : 'n/a'}${up ? ' (bullish stack)' : dn ? ' (bearish stack)' : ' (mixed)'}`, supports: up ? 'BUY' : dn ? 'SELL' : 'neutral' });
  }
  if (x.macd != null && x.macdSignal != null && x.macdHist != null) ext.push({ label: 'MACD 12,26,9', detail: `${f(x.macd, 3)} / signal ${f(x.macdSignal, 3)} / hist ${f(x.macdHist, 3)}`, supports: x.macdHist > 0 ? 'BUY' : x.macdHist < 0 ? 'SELL' : 'neutral' });
  if (x.bbUpper != null && x.bbLower != null && x.bbMid != null) ext.push({ label: 'Bollinger 20,2', detail: `${f(x.bbLower)} / ${f(x.bbMid)} / ${f(x.bbUpper)}${x.close > x.bbUpper ? ' (close above upper band)' : x.close < x.bbLower ? ' (close below lower band)' : ''}`, supports: 'neutral' });
  if (x.supertrend != null && x.supertrendDir != null) ext.push({ label: 'Supertrend 10,3', detail: `${x.supertrendDir === 1 ? 'up' : 'down'} at ${f(x.supertrend)}`, supports: x.supertrendDir === 1 ? 'BUY' : 'SELL' });
  ext.push({ label: 'VWAP', detail: x.vwap != null ? f(x.vwap) : 'not available: this data source has no real volume', supports: x.vwap != null ? (x.close > x.vwap ? 'BUY' : 'SELL') : 'neutral' });
  const bullVotes = ev.filter((e) => e.supports === 'BUY').length, bearVotes = ev.filter((e) => e.supports === 'SELL').length;
  const verdict: Bias = bullVotes >= bearVotes + 2 ? 'bullish' : bearVotes >= bullVotes + 2 ? 'bearish' : 'neutral';
  const warnings: string[] = [];
  let score = 0;
  if (side) {
    const buy = side === 'BUY';
    if (buy ? x.ema12 > x.ema26 : x.ema12 < x.ema26) score += 5; else warnings.push('EMA alignment contradicts the trade');
    if (buy ? x.stochK > x.stochD : x.stochK < x.stochD) score += 5;
    if (buy ? x.cci > -100 : x.cci < 100) score += 4;
    if (buy ? x.rsi < 70 : x.rsi > 30) score += 3; else warnings.push(`RSI ${f(x.rsi, 1)} is stretched in the trade direction`);
    if (x.adx >= 20) score += 3; else warnings.push(`ADX ${f(x.adx, 1)} — weak trend strength`);
  }
  return { agent: 'indicators', title: 'Technical Indicator Analyst', verdict, score: clamp(score), maxScore: 20, summary: `${bullVotes} bullish vs ${bearVotes} bearish core readings on ${ctx.entryTf}.`, evidence: [...ev, ...ext], warnings, data: { ...x } };
}

export function smcAgent(ctx: AnalysisContext, side: Side | null): AgentReport {
  const tf = ctx.entryTf;
  const st = ctx.structure[tf];
  const bars = ctx.bars[tf] ?? [];
  if (!st || bars.length < 30) return { agent: 'smc', title: 'Smart Money Concepts Analyst', verdict: 'neutral', score: 0, maxScore: 20, summary: 'Not enough data.', evidence: [], warnings: ['insufficient data'] };
  const atrArr = ctx.entry.atr;
  const i = bars.length - 1;
  const fvgs = fairValueGaps(bars, atrArr).filter((z) => !z.mitigated);
  const obs = orderBlocks(bars, st.events).filter((z) => !z.mitigated);
  const sweeps = st.sweeps.filter((s) => s.index >= i - 30);
  let disp: { dir: 'bullish' | 'bearish'; ago: number } | null = null;
  for (let k = i; k >= Math.max(0, i - 15); k--) { const d = isDisplacement(bars[k], atrArr[k]); if (d) { disp = { dir: d, ago: i - k }; break; } }
  const pd = premiumDiscount(st.swings, bars[i].close);
  const eq = equalLevels(bars, st.swings, atrArr[i] || 0, ctx.cfg.swingLookback).filter((e) => !e.taken).slice(-4);
  const sd = supplyDemand(bars, atrArr).filter((z) => !z.mitigated).slice(-3);
  const idm = inducement(bars, st.events, st.swings);
  const ev: Evidence[] = [];
  for (const s of sweeps.slice(-2)) ev.push({ label: `${s.side === 'buy' ? 'Buy' : 'Sell'}-side sweep`, detail: `wick ${f(s.extreme)} beyond ${f(s.level)}, closed back inside (${i - s.index} bars ago)`, supports: s.side === 'buy' ? 'SELL' : 'BUY' });
  for (const z of [...fvgs.slice(-2), ...obs.slice(-2)]) ev.push({ label: `${z.direction} ${z.kind}`, detail: `${f(z.bottom)}–${f(z.top)} (unmitigated)`, supports: z.direction === 'bullish' ? 'BUY' : 'SELL' });
  if (disp) ev.push({ label: 'Displacement', detail: `${disp.dir} candle ${disp.ago} bars ago (body ≥ 1.2 ATR)`, supports: disp.dir === 'bullish' ? 'BUY' : 'SELL' });
  ev.push({ label: 'Premium / discount', detail: Number.isFinite(pd.pct) ? `${pd.zone} (${(pd.pct * 100).toFixed(0)}% of dealing range ${f(pd.low)}–${f(pd.high)}, equilibrium ${f((pd.low + pd.high) / 2)})` : 'range unknown', supports: pd.zone === 'discount' ? 'BUY' : pd.zone === 'premium' ? 'SELL' : 'neutral' });
  for (const e of eq) ev.push({ label: e.kind === 'EQH' ? 'Equal highs (buy-side liquidity)' : 'Equal lows (sell-side liquidity)', detail: `${f(e.price)}, not yet taken`, supports: 'neutral' });
  for (const z of sd) ev.push({ label: z.direction === 'bullish' ? 'Demand zone' : 'Supply zone', detail: `${f(z.bottom)}–${f(z.top)} (fresh)`, supports: 'neutral' });
  if (idm) ev.push({ label: 'Inducement', detail: `internal ${idm.direction === 'bullish' ? 'low' : 'high'} ${f(idm.price)} after the last ${idm.direction} break, ${idm.swept ? 'swept' : 'not swept yet'}; protected level ${f(idm.protectedLevel)}`, supports: 'neutral' });
  const b = ev.filter((e) => e.supports === 'BUY').length, s = ev.filter((e) => e.supports === 'SELL').length;
  let score = 0;
  const warnings: string[] = [];
  if (side) {
    const buy = side === 'BUY';
    if (sweeps.some((w) => w.side === (buy ? 'sell' : 'buy'))) score += 6;
    if ([...fvgs, ...obs].some((z) => z.direction === (buy ? 'bullish' : 'bearish'))) score += 6;
    if (disp?.dir === (buy ? 'bullish' : 'bearish')) score += 4;
    if (buy ? pd.zone !== 'premium' : pd.zone !== 'discount') score += 4; else warnings.push(`${side} from ${pd.zone} — poor location`);
  }
  return {
    agent: 'smc', title: 'Smart Money Concepts Analyst', verdict: b > s ? 'bullish' : s > b ? 'bearish' : 'neutral', score: clamp(score), maxScore: 20,
    summary: `${sweeps.length} recent sweep(s), ${fvgs.length} open FVG, ${obs.length} active order block(s); price in ${pd.zone}. Patterns are read from OHLC only — no order-flow data.`,
    evidence: ev, warnings, data: { fvgs, obs, sweeps, pd, equal: eq, supplyDemand: sd, inducement: idm },
  };
}

/** MTF weights by role (sum 20). Timeframes without data are excluded and the score is re-normalised, with a warning. */
export const MTF_WEIGHTS = { direction: 3, structure: 5, bias: 5, setup: 4, entry: 3 } as const;

export function mtfAgent(ctx: AnalysisContext, side: Side | null): AgentReport {
  const m = ctx.cfg.mtf;
  const roles: [keyof typeof MTF_WEIGHTS, AnalysisTf, string][] = [
    ['direction', m.direction, 'overall direction'], ['structure', m.structure, 'major structure'], ['bias', m.bias, 'trading bias'],
    ['setup', m.setup, 'setup'], ['entry', ctx.entryTf, 'entry'],
  ];
  const ev: Evidence[] = [];
  const biases: Partial<Record<AnalysisTf, Bias>> = {};
  const weightOf: Partial<Record<AnalysisTf, number>> = {};
  const missing: AnalysisTf[] = [];
  for (const [role, tf, label] of roles) {
    if (weightOf[tf] != null) { weightOf[tf] = weightOf[tf]! + MTF_WEIGHTS[role]; continue; }
    if (missing.includes(tf)) continue;
    const st = ctx.structure[tf];
    const ind = ctx.ind[tf];
    if (!st && !ind) { missing.push(tf); ev.push({ label: `${tf} (${label})`, detail: 'no data / not enough closed candles', supports: 'neutral' }); continue; }
    weightOf[tf] = MTF_WEIGHTS[role];
    let bias: Bias = st?.bias ?? 'neutral';
    // Tie-break a neutral structure with EMA alignment.
    if (bias === 'neutral' && ind) bias = ind.ema12 > ind.ema26 && ind.close > ind.ema26 ? 'bullish' : ind.ema12 < ind.ema26 && ind.close < ind.ema26 ? 'bearish' : 'neutral';
    biases[tf] = bias;
    ev.push({ label: `${tf} (${label})`, detail: st ? `${bias}: ${st.trendLabel}` : `${bias}: EMA alignment only`, supports: bias === 'bullish' ? 'BUY' : bias === 'bearish' ? 'SELL' : 'neutral' });
  }
  const vals = Object.values(biases);
  const agree = vals.length > 0 && vals.every((v) => v === vals[0]) && vals[0] !== 'neutral';
  let score = 0;
  const warnings: string[] = [];
  if (missing.length) warnings.push(`no usable data for ${missing.join(', ')}; its weight is excluded`);
  if (side) {
    const want = sideBias(side);
    let got = 0, avail = 0;
    for (const [tf, b] of Object.entries(biases) as [AnalysisTf, Bias][]) {
      const w = weightOf[tf] ?? 0;
      avail += w;
      if (b === want) got += w;
      else if (b !== 'neutral') warnings.push(`${tf} is ${b}, conflicts with ${side}`);
    }
    score = avail > 0 ? (got * 20) / avail : 0;
  }
  const verdict: Bias = agree ? vals[0] : (biases[m.bias] === biases[m.structure] ? biases[m.bias] ?? 'neutral' : 'neutral');
  return {
    agent: 'mtf', title: 'Multi-Timeframe Analyst', verdict, score: clamp(score), maxScore: 20,
    summary: agree ? `All timeframes ${vals[0]}.` : `Timeframes are not fully aligned (${m.direction} direction: ${biases[m.direction] ?? 'n/a'}).`,
    evidence: ev, warnings, data: { biases, missing, weights: weightOf },
  };
}

export function riskAgent(ctx: AnalysisContext, side: Side | null, plan: TradePlan | null, mkt: MarketSnapshot): AgentReport {
  const cfg = ctx.cfg;
  const ev: Evidence[] = [];
  const warnings: string[] = [];
  const atrNow = ctx.ind[ctx.entryTf]?.atr ?? NaN;
  ev.push({ label: 'Spread', detail: `${f(mkt.spread, mkt.digits)} (max ${f(cfg.maxSpread)})`, supports: 'neutral' });
  ev.push({ label: 'Data', detail: `${mkt.source}${mkt.freshness ? ` · ${mkt.freshness.toUpperCase()}` : ''}${mkt.ageSec != null ? ` · price age ${Math.round(mkt.ageSec)}s` : ''}${mkt.spreadAssumed ? ' · spread assumed' : ''}`, supports: 'neutral' });
  if (!side || !plan) return { agent: 'risk', title: 'Risk Analyst', verdict: 'fail', score: 0, maxScore: 20, summary: 'No trade plan to evaluate.', evidence: ev, warnings };
  let score = 0;
  const fails: string[] = [];
  ev.push({ label: 'Risk : reward', detail: `1 : ${plan.rr1.toFixed(2)} (TP1), 1 : ${plan.rr2.toFixed(2)} (TP2)${plan.rr3 != null ? `, 1 : ${plan.rr3.toFixed(2)} (TP3)` : ''}`, supports: 'neutral' });
  ev.push({ label: 'Stop distance', detail: `${f(plan.risk)} = ${(plan.risk / atrNow).toFixed(2)} ATR — ${plan.slMethod}`, supports: 'neutral' });
  if (plan.rr1 >= cfg.minRR - 1e-9) score += 6; else fails.push(`RR ${plan.rr1.toFixed(2)} below minimum ${cfg.minRR}`);
  if (plan.blockingLevel == null) score += 2; else {
    const room = Math.abs(plan.blockingLevel - plan.entryRef) / plan.risk;
    if (room < cfg.minRR) fails.push(`target blocked by ${side === 'BUY' ? 'resistance' : 'support'} ${f(plan.blockingLevel)} at ${room.toFixed(2)}R`);
    else warnings.push(`level ${f(plan.blockingLevel)} before TP1`);
  }
  if (mkt.spread <= cfg.maxSpread) score += 4; else fails.push(`spread ${f(mkt.spread)} above maximum ${f(cfg.maxSpread)}`);
  const slAtr = plan.risk / atrNow;
  if (slAtr <= cfg.maxSlAtr) score += 4; else fails.push(`stop ${slAtr.toFixed(2)} ATR wider than ${cfg.maxSlAtr} ATR`);
  // Late entry: current price already moved > 0.5R past the worst entry price toward the target.
  const cur = side === 'BUY' ? mkt.ask : mkt.bid;
  const run = (cur - plan.entryRef) * (side === 'BUY' ? 1 : -1);
  if (run <= 0.5 * plan.risk) score += 4; else fails.push(`late entry: price is ${(run / plan.risk).toFixed(2)}R beyond the entry`);
  if (!mkt.fresh) fails.push(`market data is not fresh (${mkt.freshness ?? 'unknown'}${mkt.ageSec != null ? `, ${Math.round(mkt.ageSec)}s old` : ''})`);
  for (const x of fails) warnings.push(x);
  return { agent: 'risk', title: 'Risk Analyst', verdict: fails.length ? 'fail' : 'pass', score: fails.length ? Math.min(clamp(score), 10) : clamp(score), maxScore: 20, summary: fails.length ? `Rejected: ${fails.join('; ')}.` : 'Risk parameters acceptable.', evidence: ev, warnings, data: { fails } };
}
