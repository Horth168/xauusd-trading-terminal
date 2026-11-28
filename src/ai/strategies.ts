/**
 * Strategy rule sets. Each evaluates the last CLOSED entry-timeframe bar and reports every condition (met or not),
 * so the app can show exactly what is missing before an entry. Strategies only propose candidates; the
 * level engine, risk agent and final reviewer decide whether a signal is CONFIRMED.
 */
import { crossover, crossunder } from '../indicators/ta';
import { runScript } from '../indicators/runtime';
import { DEFAULT_CRT, autoRangeSec, crtScan, type CrtModel } from '../indicators/crt';
import { TF_SECONDS } from './config';
import type { AnalysisContext } from './context';
import { fairValueGaps, inZone, inducement, isDisplacement, orderBlocks, premiumDiscount, supplyDemand } from './smc';
import type { AnalysisTf, Bias, Candidate, Level, Side, Zone } from './types';

type Cond = Candidate['conditions'][number];

export interface StrategyDef {
  id: string;
  name: string;
  description: string;
  evaluate: (ctx: AnalysisContext, side: Side) => Candidate | null;
}

const fmt = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : 'n/a');

/** Did a cross happen within the last `n` closed bars (ending at the last bar)? Returns bars ago or -1. */
function recentCross(a: number[], b: number[] | number, n: number, dir: 'up' | 'down'): number {
  const last = a.length - 1;
  for (let k = 0; k < n; k++) {
    const i = last - k;
    if (i < 1) break;
    if (dir === 'up' ? crossover(a, b, i) : crossunder(a, b, i)) return k;
  }
  return -1;
}

function mk(side: Side, id: string, name: string, ctx: AnalysisContext, conditions: Cond[], extra: Partial<Candidate> = {}): Candidate {
  const last = ctx.entry.bars[ctx.entry.bars.length - 1];
  return { side, strategy: id, strategyName: name, entryType: 'market', conditions, triggerTime: last?.time ?? 0, ...extra };
}

export const emaStochCci: StrategyDef = {
  id: 'ema_stoch_cci',
  name: 'EMA + Stochastic + CCI',
  description: 'EMA 12/26 trend, Stochastic 5,3,3 cross from extreme, CCI ±100 cross, bullish/bearish candle and structure support.',
  evaluate(ctx, side) {
    const s = ctx.entry, n = s.bars.length, i = n - 1;
    if (n < 60) return null;
    const st = ctx.structure[ctx.entryTf];
    const buy = side === 'BUY';
    const lb = ctx.cfg.triggerLookback;
    const bar = s.bars[i];
    const recentEvent = st?.events.filter((e) => e.index >= i - 10).pop();
    const emaOk = buy ? s.ema12[i] > s.ema26[i] : s.ema12[i] < s.ema26[i];
    const transition = recentEvent && recentEvent.direction === (buy ? 'bullish' : 'bearish');
    const kx = recentCross(s.k, s.d, lb, buy ? 'up' : 'down');
    const kxOk = kx >= 0 && (buy ? s.d[i - kx] < 20 || s.k[i - kx - 1] < 20 : s.d[i - kx] > 80 || s.k[i - kx - 1] > 80);
    const cx = recentCross(s.cci, buy ? -100 : 100, lb, buy ? 'up' : 'down');
    const momentum = buy ? bar.close > bar.open && bar.close > s.ema12[i] : bar.close < bar.open && bar.close < s.ema12[i];
    const swingsKnown = (st?.swings ?? []).filter((w) => w.kind === (buy ? 'low' : 'high'));
    const lastSwing = swingsKnown[swingsKnown.length - 1];
    const structOk = !!lastSwing && (buy ? bar.close > lastSwing.price && st!.bias !== 'bearish' : bar.close < lastSwing.price && st!.bias !== 'bullish');
    return mk(side, this.id, this.name, ctx, [
      { label: `EMA 12 ${buy ? 'above' : 'below'} EMA 26 or confirmed ${buy ? 'bullish' : 'bearish'} transition`, met: emaOk || !!transition, mandatory: true, detail: `EMA12 ${fmt(s.ema12[i])} vs EMA26 ${fmt(s.ema26[i])}${transition ? `; ${recentEvent!.kind} ${recentEvent!.direction} at ${fmt(recentEvent!.level)}` : ''}` },
      { label: `Stochastic K crosses ${buy ? 'above' : 'below'} D ${buy ? 'below 20' : 'above 80'}`, met: kxOk, mandatory: true, detail: kx >= 0 ? `cross ${kx} bar(s) ago, K ${fmt(s.k[i - kx], 1)} / D ${fmt(s.d[i - kx], 1)}` : `no cross in last ${lb} bars (K ${fmt(s.k[i], 1)}, D ${fmt(s.d[i], 1)})` },
      { label: `CCI crosses ${buy ? 'above -100' : 'below +100'}`, met: cx >= 0, mandatory: true, detail: cx >= 0 ? `cross ${cx} bar(s) ago, CCI now ${fmt(s.cci[i], 1)}` : `CCI ${fmt(s.cci[i], 1)}, no cross in last ${lb} bars` },
      { label: `${buy ? 'Bullish' : 'Bearish'} momentum candle beyond EMA 12`, met: momentum, mandatory: true, detail: `last close ${fmt(bar.close)} (open ${fmt(bar.open)}), EMA12 ${fmt(s.ema12[i])}` },
      { label: `Entry supported by market structure`, met: structOk, mandatory: true, detail: lastSwing ? `last confirmed swing ${buy ? 'low' : 'high'} ${fmt(lastSwing.price)}, ${ctx.entryTf} bias ${st?.bias}` : 'no confirmed swing yet' },
    ]);
  },
};

export const smcStrategy: StrategyDef = {
  id: 'smc',
  name: 'Smart Money Concepts',
  description: 'Liquidity sweep → CHOCH/BOS → displacement → FVG or order-block retest with confirmation.',
  evaluate(ctx, side) {
    const s = ctx.entry, n = s.bars.length, i = n - 1;
    const st = ctx.structure[ctx.entryTf];
    if (n < 60 || !st) return null;
    const buy = side === 'BUY';
    const atrNow = s.atr[i];
    const sweep = [...st.sweeps].reverse().find((w) => w.side === (buy ? 'sell' : 'buy') && w.index >= i - 25);
    const brk = sweep ? st.events.find((e) => e.index > sweep.index && e.direction === (buy ? 'bullish' : 'bearish')) : undefined;
    let disp = -1;
    if (sweep) for (let k = sweep.index; k <= i; k++) if (isDisplacement(s.bars[k], s.atr[k]) === (buy ? 'bullish' : 'bearish')) { disp = k; break; }
    const zones: Zone[] = [...fairValueGaps(s.bars, s.atr), ...orderBlocks(s.bars, st.events)]
      .filter((z) => z.direction === (buy ? 'bullish' : 'bearish') && !z.mitigated && (!sweep || z.index >= sweep.index - 3));
    const zone = zones.sort((a, b) => b.index - a.index)[0];
    const bar = s.bars[i];
    const retest = !!zone && (inZone(bar.low, zone, 0.2 * atrNow) || inZone(bar.close, zone, 0.2 * atrNow)) && (buy ? bar.close > zone.bottom && bar.close > bar.open : bar.close < zone.top && bar.close < bar.open);
    const pd = premiumDiscount(st.swings, bar.close);
    const pdOk = buy ? pd.zone === 'discount' || pd.zone === 'equilibrium' : pd.zone === 'premium' || pd.zone === 'equilibrium';
    const idm = inducement(s.bars, st.events, st.swings);
    const idmOk = !!idm && idm.direction === (buy ? 'bullish' : 'bearish') && idm.swept;
    const sd = supplyDemand(s.bars, s.atr).filter((z) => z.direction === (buy ? 'bullish' : 'bearish') && !z.mitigated && inZone(bar.low, z, 0.2 * atrNow));
    return mk(side, this.id, this.name, ctx, [
      { label: `${buy ? 'Sell-side' : 'Buy-side'} liquidity sweep`, met: !!sweep, mandatory: true, detail: sweep ? `swept ${fmt(sweep.level)} (wick to ${fmt(sweep.extreme)}) ${i - sweep.index} bars ago` : 'no recent sweep' },
      { label: `${buy ? 'Bullish' : 'Bearish'} CHOCH/BOS after the sweep`, met: !!brk, mandatory: true, detail: brk ? `${brk.kind} through ${fmt(brk.level)}` : 'no structure break yet' },
      { label: 'Displacement candle (body ≥ 1.2 ATR)', met: disp >= 0, mandatory: true, detail: disp >= 0 ? `${i - disp} bars ago` : 'none since the sweep' },
      { label: `Unmitigated ${buy ? 'bullish' : 'bearish'} FVG / order block`, met: !!zone, mandatory: true, detail: zone ? `${zone.kind} ${fmt(zone.bottom)}–${fmt(zone.top)}` : 'no fresh zone' },
      { label: 'Retest of the zone with confirmation candle', met: retest, mandatory: true, detail: zone ? `last bar L ${fmt(bar.low)} C ${fmt(bar.close)}` : '—' },
      { label: `Price in ${buy ? 'discount' : 'premium'} of the dealing range`, met: pdOk, mandatory: false, detail: Number.isFinite(pd.pct) ? `${(pd.pct * 100).toFixed(0)}% of ${fmt(pd.low)}–${fmt(pd.high)}` : 'range unknown' },
      { label: 'Inducement swept before the entry', met: idmOk, mandatory: false, detail: idm ? `internal ${buy ? 'low' : 'high'} ${fmt(idm.price)} ${idm.swept ? 'swept' : 'not swept yet'} (protected ${fmt(idm.protectedLevel)})` : 'no inducement after the last break' },
      { label: `Retest inside a fresh ${buy ? 'demand' : 'supply'} base`, met: sd.length > 0, mandatory: false, detail: sd.length ? `${fmt(sd[sd.length - 1].bottom)}–${fmt(sd[sd.length - 1].top)}` : 'none' },
    ], zone ? { entryType: 'retest', zone: { low: zone.bottom, high: zone.top, source: zone.kind } } : {});
  },
};

export const mtfTrend: StrategyDef = {
  id: 'mtf_trend',
  name: 'Multi-Timeframe Trend',
  description: 'H4 + H1 directional bias, M15 pullback setup, M5 entry confirmation.',
  evaluate(ctx, side) {
    const s = ctx.entry, n = s.bars.length, i = n - 1;
    if (n < 60) return null;
    const want = side === 'BUY' ? 'bullish' : 'bearish';
    const buy = side === 'BUY';
    const { structure: sTf, bias: bTf, setup: uTf } = ctx.cfg.mtf;
    const h4 = ctx.structure[sTf]?.bias, h1 = ctx.structure[bTf]?.bias;
    const m15 = ctx.bars[uTf] ?? [];
    const m15i = ctx.ind[uTf];
    let pullback = false, pbDetail = `no ${ctx.cfg.mtf.setup} data`;
    if (m15.length > 30 && m15i) {
      const recent = m15.slice(-6);
      const touchedEma = recent.some((b) => (buy ? b.low <= m15i.ema26 : b.high >= m15i.ema26));
      const rsiPull = buy ? m15i.rsi < 55 : m15i.rsi > 45;
      pullback = touchedEma || rsiPull;
      pbDetail = `${uTf} EMA${ctx.cfg.periods.emaSlow} ${fmt(m15i.ema26)}${touchedEma ? ' touched' : ''}, RSI ${fmt(m15i.rsi, 1)}`;
    }
    const ex = recentCross(s.ema12, s.ema26, ctx.cfg.triggerLookback, buy ? 'up' : 'down');
    const kx = recentCross(s.k, s.d, ctx.cfg.triggerLookback, buy ? 'up' : 'down');
    const close = s.bars[i].close;
    return mk(side, this.id, this.name, ctx, [
      { label: `${sTf} bias ${want}`, met: h4 === want, mandatory: true, detail: `${sTf} ${h4 ?? 'n/a'}` },
      { label: `${bTf} bias ${want}`, met: h1 === want, mandatory: true, detail: `${bTf} ${h1 ?? 'n/a'}` },
      { label: `${uTf} pullback into value`, met: pullback, mandatory: true, detail: pbDetail },
      { label: `${ctx.entryTf} confirmation (EMA or Stochastic ${buy ? 'bullish' : 'bearish'} cross)`, met: ex >= 0 || kx >= 0, mandatory: true, detail: ex >= 0 ? `EMA cross ${ex} bars ago` : kx >= 0 ? `Stoch cross ${kx} bars ago` : 'no trigger' },
      { label: `${ctx.entryTf} close ${buy ? 'above' : 'below'} EMA ${ctx.cfg.periods.emaFast}`, met: buy ? close > s.ema12[i] : close < s.ema12[i], mandatory: true, detail: `close ${fmt(close)}, EMA${ctx.cfg.periods.emaFast} ${fmt(s.ema12[i])}` },
      { label: `${ctx.cfg.mtf.direction} overall direction not against the trade`, met: notAgainst(ctx.structure[ctx.cfg.mtf.direction]?.bias, side), mandatory: false, detail: `${ctx.cfg.mtf.direction} ${ctx.structure[ctx.cfg.mtf.direction]?.bias ?? 'n/a'}` },
    ]);
  },
};

// ---------------------------------------------------------------------------------------------------------------
// AUREX setup library. Every condition marked mandatory must be met on CLOSED candles, otherwise the engine WAITs.
// ---------------------------------------------------------------------------------------------------------------

const want = (side: Side): Bias => (side === 'BUY' ? 'bullish' : 'bearish');
/** bias is known and does not oppose the side (neutral is allowed) */
function notAgainst(b: Bias | undefined, side: Side): boolean {
  return b != null && b !== (side === 'BUY' ? 'bearish' : 'bullish');
}
const tfBias = (ctx: AnalysisContext, tf: AnalysisTf) => ctx.structure[tf]?.bias;
const biasCond = (ctx: AnalysisContext, side: Side, role: 'direction' | 'structure' | 'bias', strict: boolean, mandatory = true): Cond => {
  const tf = ctx.cfg.mtf[role];
  const b = tfBias(ctx, tf);
  const roleName = role === 'direction' ? 'overall direction' : role === 'structure' ? 'major structure' : 'trading bias';
  return strict
    ? { label: `${tf} ${roleName} ${want(side)}`, met: b === want(side), mandatory, detail: `${tf} ${b ?? 'no data'}` }
    : { label: `${tf} ${roleName} not against the ${side}`, met: notAgainst(b, side), mandatory, detail: `${tf} ${b ?? 'no data'}` };
};

/** Significant levels: tested ≥ 2 times on the entry or setup timeframe. */
function keyLevels(ctx: AnalysisContext): Level[] {
  const out = [...(ctx.structure[ctx.entryTf]?.levels ?? []), ...(ctx.structure[ctx.cfg.mtf.setup]?.levels ?? [])].filter((l) => l.touches >= 2);
  return out;
}

const bodyDir = (b: { open: number; close: number }) => (b.close > b.open ? 1 : b.close < b.open ? -1 : 0);

export const trendContinuation: StrategyDef = {
  id: 'trend_continuation',
  name: 'Trend continuation',
  description: 'Higher timeframes aligned, fresh entry-TF break of structure in the trend, EMA 20 > 50 stack and ADX ≥ 20.',
  evaluate(ctx, side) {
    const s = ctx.entry, n = s.bars.length, i = n - 1;
    const st = ctx.structure[ctx.entryTf];
    if (n < 60 || !st) return null;
    const buy = side === 'BUY', dir = buy ? 1 : -1;
    const bos = [...st.events].reverse().find((e) => e.kind === 'BOS' && e.direction === want(side) && e.index >= i - 12);
    const c = s.bars[i].close;
    const emaOk = (s.ema20[i] - s.ema50[i]) * dir > 0 && (c - s.ema20[i]) * dir > 0;
    return mk(side, this.id, this.name, ctx, [
      biasCond(ctx, side, 'direction', false),
      biasCond(ctx, side, 'structure', true),
      biasCond(ctx, side, 'bias', true),
      { label: `${ctx.entryTf} break of structure ${want(side)} within 12 candles`, met: !!bos, mandatory: true, detail: bos ? `BOS through ${fmt(bos.level)} ${i - bos.index} bars ago` : 'no fresh BOS' },
      { label: `EMA 20 ${buy ? 'above' : 'below'} EMA 50 and close ${buy ? 'above' : 'below'} EMA 20`, met: emaOk, mandatory: true, detail: `close ${fmt(c)}, EMA20 ${fmt(s.ema20[i])}, EMA50 ${fmt(s.ema50[i])}` },
      { label: 'ADX ≥ 20 (trend strength)', met: s.adx[i] >= 20, mandatory: true, detail: `ADX ${fmt(s.adx[i], 1)}` },
      { label: `MACD histogram ${buy ? 'positive' : 'negative'}`, met: s.macdHist[i] * dir > 0, mandatory: false, detail: `hist ${fmt(s.macdHist[i], 3)}` },
    ]);
  },
};

export const reversalStrategy: StrategyDef = {
  id: 'reversal',
  name: 'Reversal at higher-timeframe level',
  description: 'Price reaches a trading-bias-TF support/resistance, RSI was stretched, then an entry-TF CHOCH and a close back over EMA 20.',
  evaluate(ctx, side) {
    const s = ctx.entry, n = s.bars.length, i = n - 1;
    const st = ctx.structure[ctx.entryTf];
    const htf = ctx.structure[ctx.cfg.mtf.bias];
    const htfAtr = ctx.ind[ctx.cfg.mtf.bias]?.atr ?? NaN;
    if (n < 60 || !st) return null;
    const buy = side === 'BUY', dir = buy ? 1 : -1;
    const recent = s.bars.slice(-10);
    const extreme = buy ? Math.min(...recent.map((b) => b.low)) : Math.max(...recent.map((b) => b.high));
    const c = s.bars[i].close;
    const lvl = (htf?.levels ?? []).filter((l) => Math.abs(l.price - extreme) <= 0.3 * htfAtr && (c - l.price) * dir > 0).sort((a, b) => Math.abs(a.price - extreme) - Math.abs(b.price - extreme))[0];
    const choch = [...st.events].reverse().find((e) => e.kind === 'CHOCH' && e.direction === want(side) && e.index >= i - 10);
    let stretched = false;
    for (let k = Math.max(0, i - 15); k <= i; k++) if (buy ? s.rsi[k] <= 30 : s.rsi[k] >= 70) stretched = true;
    const rsiBack = buy ? s.rsi[i] > 40 : s.rsi[i] < 60;
    return mk(side, this.id, this.name, ctx, [
      { label: `Price tested ${ctx.cfg.mtf.bias} ${buy ? 'support' : 'resistance'}`, met: !!lvl, mandatory: true, detail: lvl ? `${buy ? 'low' : 'high'} ${fmt(extreme)} vs level ${fmt(lvl.price)} (${lvl.touches} touches)` : `no ${ctx.cfg.mtf.bias} level within 0.3 ATR of ${fmt(extreme)}` },
      { label: `${ctx.entryTf} change of character ${want(side)}`, met: !!choch, mandatory: true, detail: choch ? `CHOCH through ${fmt(choch.level)} ${i - choch.index} bars ago` : 'no CHOCH in the last 10 candles' },
      { label: `RSI was ${buy ? 'oversold (≤ 30)' : 'overbought (≥ 70)'} and has recovered`, met: stretched && rsiBack, mandatory: true, detail: `RSI now ${fmt(s.rsi[i], 1)}${stretched ? '' : ', no extreme in 15 candles'}` },
      { label: `${buy ? 'Bullish' : 'Bearish'} close ${buy ? 'above' : 'below'} EMA 20`, met: (c - s.ema20[i]) * dir > 0 && bodyDir(s.bars[i]) === dir, mandatory: true, detail: `close ${fmt(c)}, EMA20 ${fmt(s.ema20[i])}` },
      biasCond(ctx, side, 'direction', false, false),
    ]);
  },
};

function lastBreak(ctx: AnalysisContext, side: Side, from: number, to: number): { level: Level; index: number } | null {
  const s = ctx.entry;
  const dir = side === 'BUY' ? 1 : -1;
  const levels = keyLevels(ctx);
  for (let k = to; k >= Math.max(1, from); k--) {
    const prev = s.bars[k - 1].close, cur = s.bars[k].close;
    const l = levels.find((x) => (prev - x.price) * dir <= 0 && (cur - x.price) * dir > 0);
    if (l) return { level: l, index: k };
  }
  return null;
}

export const breakoutStrategy: StrategyDef = {
  id: 'breakout',
  name: 'Breakout',
  description: 'A closed candle with a ≥ 1 ATR body breaks a level tested at least twice, in line with the trading bias.',
  evaluate(ctx, side) {
    const s = ctx.entry, n = s.bars.length, i = n - 1;
    if (n < 60) return null;
    const buy = side === 'BUY', dir = buy ? 1 : -1;
    const lb = ctx.cfg.triggerLookback;
    const brk = lastBreak(ctx, side, i - lb + 1, i);
    const bar = brk ? s.bars[brk.index] : null;
    const body = bar ? (bar.close - bar.open) * dir : 0;
    const c = s.bars[i].close;
    return mk(side, this.id, this.name, ctx, [
      { label: `Close ${buy ? 'above resistance' : 'below support'} tested ≥ 2 times (last ${lb} candles)`, met: !!brk, mandatory: true, detail: brk ? `${fmt(brk.level.price)} (${brk.level.touches} touches) broken ${i - brk.index} bars ago` : 'no level broken' },
      { label: 'Breakout candle body ≥ 1 ATR', met: !!brk && !!bar && body >= s.atr[brk.index], mandatory: true, detail: brk && bar ? `body ${fmt(body)} vs ATR ${fmt(s.atr[brk.index])}` : '—' },
      { label: 'Price still beyond the broken level', met: !!brk && (c - brk.level.price) * dir > 0, mandatory: true, detail: `close ${fmt(c)}` },
      biasCond(ctx, side, 'bias', false),
      { label: 'ADX ≥ 18', met: s.adx[i] >= 18, mandatory: true, detail: `ADX ${fmt(s.adx[i], 1)}` },
    ], { entryType: 'breakout' });
  },
};

export const breakoutRetest: StrategyDef = {
  id: 'breakout_retest',
  name: 'Breakout & retest',
  description: 'A level tested twice is broken 3–20 candles ago, price returns to it without closing back through, then a confirmation candle.',
  evaluate(ctx, side) {
    const s = ctx.entry, n = s.bars.length, i = n - 1;
    if (n < 60) return null;
    const buy = side === 'BUY', dir = buy ? 1 : -1;
    const brk = lastBreak(ctx, side, i - 20, i - 3);
    const atrNow = s.atr[i];
    let retest = -1, failed = false;
    if (brk) {
      const L = brk.level.price;
      for (let k = brk.index + 1; k <= i; k++) {
        const b = s.bars[k];
        if ((b.close - L) * dir < -0.2 * atrNow) failed = true;
        if (buy ? b.low <= L + 0.2 * atrNow : b.high >= L - 0.2 * atrNow) retest = k;
      }
    }
    const bar = s.bars[i];
    const confirm = !!brk && retest >= i - 2 && bodyDir(bar) === dir && (bar.close - brk.level.price) * dir > 0;
    return mk(side, this.id, this.name, ctx, [
      { label: 'Breakout of a level tested ≥ 2 times 3–20 candles ago', met: !!brk, mandatory: true, detail: brk ? `${fmt(brk.level.price)} broken ${i - brk.index} bars ago` : 'no qualifying breakout' },
      { label: 'Retest of the broken level (within 0.2 ATR)', met: retest >= 0, mandatory: true, detail: retest >= 0 ? `retest ${i - retest} bars ago` : 'price has not returned to the level' },
      { label: 'No close back through the level', met: !!brk && !failed, mandatory: true, detail: failed ? 'a candle closed back through — breakout failed' : 'level held' },
      { label: `${buy ? 'Bullish' : 'Bearish'} confirmation candle after the retest`, met: confirm, mandatory: true, detail: `last close ${fmt(bar.close)} (open ${fmt(bar.open)})` },
      biasCond(ctx, side, 'bias', false),
    ], { entryType: 'retest' });
  },
};

export const sweepReversal: StrategyDef = {
  id: 'sweep_reversal',
  name: 'Liquidity-sweep reversal',
  description: 'Equal lows/highs (or a tested level) are swept, the candle closes back inside, and a later candle confirms beyond the sweep candle.',
  evaluate(ctx, side) {
    const s = ctx.entry, n = s.bars.length, i = n - 1;
    const st = ctx.structure[ctx.entryTf];
    if (n < 60 || !st) return null;
    const buy = side === 'BUY', dir = buy ? 1 : -1;
    const atrNow = s.atr[i];
    const sw = [...st.sweeps].reverse().find((w) => w.side === (buy ? 'sell' : 'buy') && w.index >= i - (ctx.cfg.triggerLookback + 2) && w.index < i);
    const tested = !!sw && (sw.pool === true || keyLevels(ctx).some((l) => Math.abs(l.price - sw.level) <= 0.1 * atrNow));
    const sb = sw ? s.bars[sw.index] : null;
    const bar = s.bars[i];
    const confirm = !!sb && (buy ? bar.close > sb.high : bar.close < sb.low) && bodyDir(bar) === dir;
    const pd = premiumDiscount(st.swings, bar.close);
    return mk(side, this.id, this.name, ctx, [
      { label: `${buy ? 'Sell-side' : 'Buy-side'} sweep in the last ${ctx.cfg.triggerLookback + 2} candles`, met: !!sw, mandatory: true, detail: sw ? `wick ${fmt(sw.extreme)} beyond ${fmt(sw.level)}, closed back inside` : 'no recent sweep' },
      { label: 'Swept level was resting liquidity (equal highs/lows or a tested level)', met: tested, mandatory: true, detail: sw ? (sw.pool ? 'equal swings swept' : tested ? 'tested S/R level swept' : 'single swing only') : '—' },
      { label: `Close ${buy ? 'above the sweep candle high' : 'below the sweep candle low'}`, met: confirm, mandatory: true, detail: sb ? `close ${fmt(bar.close)} vs ${fmt(buy ? sb.high : sb.low)}` : '—' },
      { label: `Not in ${buy ? 'premium' : 'discount'} of the dealing range`, met: buy ? pd.zone !== 'premium' && pd.zone !== 'unknown' : pd.zone !== 'discount' && pd.zone !== 'unknown', mandatory: true, detail: Number.isFinite(pd.pct) ? `${pd.zone} (${(pd.pct * 100).toFixed(0)}%)` : 'range unknown' },
      biasCond(ctx, side, 'structure', false, false),
    ]);
  },
};

export const srRejection: StrategyDef = {
  id: 'sr_rejection',
  name: 'Support / resistance rejection',
  description: 'The last closed candle wicks into a level tested ≥ 2 times and rejects it (wick ≥ 50 % of range, close in the outer third).',
  evaluate(ctx, side) {
    const s = ctx.entry, n = s.bars.length, i = n - 1;
    if (n < 60) return null;
    const buy = side === 'BUY';
    const bar = s.bars[i];
    const atrNow = s.atr[i];
    const lvl = keyLevels(ctx).find((l) => (buy
      ? bar.low <= l.price + 0.1 * atrNow && bar.low >= l.price - 0.5 * atrNow && bar.close > l.price
      : bar.high >= l.price - 0.1 * atrNow && bar.high <= l.price + 0.5 * atrNow && bar.close < l.price));
    const range = bar.high - bar.low;
    const wick = buy ? Math.min(bar.open, bar.close) - bar.low : bar.high - Math.max(bar.open, bar.close);
    const pos = range > 0 ? (bar.close - bar.low) / range : 0.5;
    return mk(side, this.id, this.name, ctx, [
      { label: `Wick into ${buy ? 'support' : 'resistance'} tested ≥ 2 times, close back ${buy ? 'above' : 'below'}`, met: !!lvl, mandatory: true, detail: lvl ? `${fmt(lvl.price)} (${lvl.touches} touches), ${buy ? 'low' : 'high'} ${fmt(buy ? bar.low : bar.high)}` : 'no tested level touched by the last candle' },
      { label: 'Rejection wick ≥ 50 % of a candle ≥ 0.6 ATR', met: range >= 0.6 * atrNow && wick >= 0.5 * range, mandatory: true, detail: `wick ${fmt(wick)} of range ${fmt(range)} (ATR ${fmt(atrNow)})` },
      { label: `Close in the ${buy ? 'upper' : 'lower'} third of the candle`, met: buy ? pos >= 2 / 3 : pos <= 1 / 3, mandatory: true, detail: `close at ${(pos * 100).toFixed(0)}% of the range` },
      biasCond(ctx, side, 'bias', false),
      { label: `RSI ${buy ? 'below' : 'above'} 50 at the touch`, met: buy ? s.rsi[i] < 50 : s.rsi[i] > 50, mandatory: false, detail: `RSI ${fmt(s.rsi[i], 1)}` },
    ]);
  },
};

export const emaPullback: StrategyDef = {
  id: 'ema_pullback',
  name: 'EMA pullback',
  description: 'Trading bias in trend, EMA 20/50/200 stacked, pullback to EMA 20 without a close beyond EMA 50, close back beyond EMA 20; RSI in range.',
  evaluate(ctx, side) {
    const s = ctx.entry, n = s.bars.length, i = n - 1;
    if (n < 210) return null;
    const buy = side === 'BUY', dir = buy ? 1 : -1;
    const stack = (s.ema20[i] - s.ema50[i]) * dir > 0 && (s.ema50[i] - s.ema200[i]) * dir > 0;
    let touched = false, broke = false;
    for (let k = i - 3; k <= i; k++) {
      const b = s.bars[k];
      if (buy ? b.low <= s.ema20[k] : b.high >= s.ema20[k]) touched = true;
      if ((b.close - s.ema50[k]) * dir < 0) broke = true;
    }
    const bar = s.bars[i];
    const r = s.rsi[i];
    return mk(side, this.id, this.name, ctx, [
      biasCond(ctx, side, 'bias', true),
      { label: `EMA 20 ${buy ? '>' : '<'} EMA 50 ${buy ? '>' : '<'} EMA 200`, met: stack, mandatory: true, detail: `${fmt(s.ema20[i])} / ${fmt(s.ema50[i])} / ${fmt(s.ema200[i])}` },
      { label: 'Pullback touched EMA 20 without closing beyond EMA 50 (last 4 candles)', met: touched && !broke, mandatory: true, detail: `${touched ? 'touched' : 'no touch'}${broke ? ', closed through EMA 50' : ''}` },
      { label: `${buy ? 'Bullish' : 'Bearish'} close back ${buy ? 'above' : 'below'} EMA 20`, met: (bar.close - s.ema20[i]) * dir > 0 && bodyDir(bar) === dir, mandatory: true, detail: `close ${fmt(bar.close)}, EMA20 ${fmt(s.ema20[i])}` },
      { label: buy ? 'RSI between 40 and 70' : 'RSI between 30 and 60', met: buy ? r >= 40 && r <= 70 : r >= 30 && r <= 60, mandatory: true, detail: `RSI ${fmt(r, 1)}` },
    ]);
  },
};

export const rsiDivergence: StrategyDef = {
  id: 'rsi_divergence',
  name: 'RSI divergence',
  description: 'Regular divergence between the last two confirmed swings (lower low with higher RSI low, or the mirror), confirmed by a close beyond EMA 9.',
  evaluate(ctx, side) {
    const s = ctx.entry, n = s.bars.length, i = n - 1;
    const st = ctx.structure[ctx.entryTf];
    if (n < 60 || !st) return null;
    const buy = side === 'BUY', dir = buy ? 1 : -1;
    const sw = st.swings.filter((w) => w.kind === (buy ? 'low' : 'high')).slice(-2);
    const a = sw.length === 2 ? sw[0] : undefined, b = sw.length === 2 ? sw[1] : undefined;
    const div = !!a && !!b && b.index - a.index <= 40 && (buy ? b.price < a.price && s.rsi[b.index] > s.rsi[a.index] + 2 : b.price > a.price && s.rsi[b.index] < s.rsi[a.index] - 2);
    const fresh = !!b && b.index >= i - 12;
    const ext = !!a && (buy ? s.rsi[a.index] < 40 : s.rsi[a.index] > 60);
    const bar = s.bars[i];
    const pd = premiumDiscount(st.swings, bar.close);
    return mk(side, this.id, this.name, ctx, [
      { label: `Regular ${buy ? 'bullish' : 'bearish'} RSI divergence on confirmed swings`, met: div, mandatory: true, detail: a && b ? `price ${fmt(a.price)} → ${fmt(b.price)}, RSI ${fmt(s.rsi[a.index], 1)} → ${fmt(s.rsi[b.index], 1)}` : 'fewer than two confirmed swings' },
      { label: 'Second swing confirmed within the last 12 candles', met: fresh, mandatory: true, detail: b ? `${i - b.index} bars ago` : '—' },
      { label: `First swing RSI ${buy ? '< 40' : '> 60'}`, met: ext, mandatory: true, detail: a ? `RSI ${fmt(s.rsi[a.index], 1)}` : '—' },
      { label: `${buy ? 'Bullish' : 'Bearish'} close ${buy ? 'above' : 'below'} EMA 9`, met: (bar.close - s.ema9[i]) * dir > 0 && bodyDir(bar) === dir, mandatory: true, detail: `close ${fmt(bar.close)}, EMA9 ${fmt(s.ema9[i])}` },
      { label: `Not in ${buy ? 'premium' : 'discount'}`, met: buy ? pd.zone !== 'premium' : pd.zone !== 'discount', mandatory: true, detail: pd.zone },
      biasCond(ctx, side, 'structure', false, false),
    ]);
  },
};

/**
 * CRT + TBS / TWS: 4H and 1H bias, CRT range = previous 1H candle (5m entries) or 4H candle (15m entries),
 * entry when the range low/high is swept and price closes back inside (body sweep = TBS, wick sweep = TWS).
 * SL beyond the sweep, TP at the other side of the range; only setups with reward : risk >= the configured minimum.
 */
function crtStrategy(model: CrtModel): StrategyDef {
  const word = model === 'TBS' ? 'body' : 'wick';
  return {
    id: `crt_${model.toLowerCase()}`,
    name: `CRT + ${model}`,
    description: `4H + 1H bias; previous 1H (5m) or 4H (15m) candle range; ${word} sweep of the range ${model === 'TBS' ? 'then a close back inside' : 'with the body closing inside'}; SL beyond the sweep, TP at the opposite side of the range, RR ≥ minimum.`,
    evaluate(ctx, side) {
      const bars = ctx.entry.bars, n = bars.length, i = n - 1;
      if (n < 60) return null;
      const tfSec = TF_SECONDS[ctx.entryTf];
      if (tfSec > 900) return null;
      const rangeSec = autoRangeSec(tfSec);
      const r = crtScan(bars, { ...DEFAULT_CRT, tfSec, rangeSec, models: [model], bias: 'H1+H4', minRR: ctx.cfg.minRR, slBufferAtr: Math.max(0.05, ctx.cfg.slBufferAtr) }, { h1: ctx.bars.H1, h4: ctx.bars.H4 });
      const buy = side === 'BUY';
      const want = buy ? 'bullish' : 'bearish';
      const lb = ctx.cfg.triggerLookback;
      const sig = [...r.signals].reverse().find((x) => x.side === side && x.index >= i - lb + 1);
      const rangeName = rangeSec === 3600 ? '1H' : '4H';
      const hi = r.rangeHigh[i], lo = r.rangeLow[i];
      const level = buy ? lo : hi;
      // was the level taken during the current range period?
      let swept = false;
      if (Number.isFinite(level)) for (let q = i; q >= 0 && r.rangeHigh[q] === hi && r.rangeLow[q] === lo; q--) if (buy ? bars[q].low < level : bars[q].high > level) { swept = true; break; }
      return mk(side, this.id, this.name, ctx, [
        { label: `4H bias ${want}`, met: r.biasH4[i] === want, mandatory: true, detail: `4H ${r.biasH4[i]} (CRT sweep / breakout of the previous 4H candle, else side of the 4H EMA 20)` },
        { label: `1H bias ${want}`, met: r.biasH1[i] === want, mandatory: true, detail: `1H ${r.biasH1[i]}` },
        { label: `Previous ${rangeName} candle ${buy ? 'low' : 'high'} swept`, met: swept || !!sig, mandatory: true, detail: Number.isFinite(level) ? `CRT range ${fmt(lo)} – ${fmt(hi)}; ${buy ? 'low' : 'high'} ${fmt(level)}` : `no closed ${rangeName} range yet` },
        { label: model === 'TBS' ? 'TBS: body closed beyond, then a close back inside the range' : 'TWS: wick beyond the level, body closed inside the range', met: !!sig, mandatory: true, detail: sig ? `${sig.model} on the candle closing ${fmt(sig.entry)}` : `no ${model} confirmation in the last ${lb} candle(s)` },
        { label: `Reward : risk to the opposite side of the range ≥ ${ctx.cfg.minRR}`, met: !!sig, mandatory: true, detail: sig ? `entry ${fmt(sig.entry)}, SL ${fmt(sig.sl)}, TP ${fmt(sig.tp)} → 1:${fmt(sig.rr)}` : 'no qualifying setup' },
      ], sig ? { sl: sig.sl, tp: sig.tp, triggerTime: sig.time } : {});
    },
  };
}

export const crtTbs = crtStrategy('TBS');
export const crtTws = crtStrategy('TWS');

export const BUILTIN_AI_STRATEGIES: StrategyDef[] = [emaStochCci, smcStrategy, mtfTrend, trendContinuation, reversalStrategy, breakoutStrategy, breakoutRetest, sweepReversal, srRejection, emaPullback, rsiDivergence, crtTbs, crtTws];


/** Strategy D: a saved XTS strategy script (existing runtime) evaluated on the entry timeframe. */
export function scriptStrategy(id: string, name: string, code: string, params: Record<string, unknown> = {}): StrategyDef {
  return {
    id: `custom:${id}`,
    name,
    description: 'Custom XTS strategy script',
    evaluate(ctx, side) {
      const bars = ctx.entry.bars;
      if (bars.length < 30) return null;
      const out = runScript(code, bars, params).output;
      const i = bars.length - 1;
      const lb = ctx.cfg.triggerLookback;
      let at = -1;
      for (let k = 0; k < lb && i - k >= 0; k++) if ((side === 'BUY' ? out.signals.long : out.signals.short)[i - k]) { at = i - k; break; }
      return mk(side, `custom:${id}`, name, ctx, [
        { label: `Script ${side === 'BUY' ? 'long' : 'short'} signal on a closed bar`, met: at >= 0, mandatory: true, detail: at >= 0 ? `${i - at} bars ago` : 'no signal' },
      ], { sl: at >= 0 && Number.isFinite(out.signals.sl[at]) ? out.signals.sl[at] : undefined, tp: at >= 0 && Number.isFinite(out.signals.tp[at]) ? out.signals.tp[at] : undefined });
    },
  };
}
