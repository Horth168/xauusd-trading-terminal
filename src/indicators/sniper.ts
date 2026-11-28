/**
 * AURUM AI SNIPER V1 — Smart-Money scalping engine for XAUUSD (M1 main, M5 / M15 confirmation).
 *
 * BUY (SELL is the mirror):
 *  1. Sell-side liquidity is swept: price trades below a confirmed swing low, equal lows, the previous day low or the
 *     Asian-session low, and the same candle closes back above it (rejection).
 *  2. Within `sweepLookback` candles, a candle CLOSES above the last confirmed swing high (bullish CHoCH, or BOS when
 *     structure was already bullish).
 *  3. Displacement: a strong bullish candle (body ≥ dispAtr × ATR, body ≥ dispBody of its range) since the sweep.
 *  4. If a bullish FVG formed since the sweep, wait (up to fvgWait candles) for price to retrace into it and close
 *     bullish there; otherwise enter at the structure-shift close. A retrace below the sweep low cancels the setup.
 *  5. Grade from: M15 trend (or a confirmed reversal), M5 momentum, EMA 50/200, displacement, FVG retrace, momentum
 *     (RSI 14, EMA 20, volume when real). A+ = all six, A = M15 OK + 4 of 6, B = 3 of 6.
 *  Mandatory: allowed session, not choppy (efficiency ratio, ATR vs its average), SL within maxSlAtr.
 *  SL below the sweep extreme − buffer (at least minSlAtr × ATR); TP1/TP2/TP3 = 1R / 2R / 3R by default.
 *
 * Swings are confirmed `swingLen` candles after the high/low, so structure shifts are known with that delay; signals
 * are on candle closes only and never change afterwards.
 */
import type { Bar } from '../market/types';
import { atr as atrF, ema, rsi as rsiF, sma } from './ta';
import { confirmedPivots, htfOnChart, inSession, momentumSeries, SESSIONS_UTC7, trendSeries, type Grade, type SessionDef, type Side, type TradeIdea } from './smcCore';

export interface SniperParams {
  chartSec: number;
  swingLen: number;
  sweepLookback: number;
  trendMode: 'strict' | 'reversal' | 'off';
  trendSec: number;
  momSec: number;
  useMomTf: boolean;
  useEma: boolean;
  htfSwing: number;
  eqTolAtr: number;
  usePrevDay: boolean;
  useAsia: boolean;
  dispAtr: number;
  dispBody: number;
  useFvgEntry: boolean;
  fvgMinAtr: number;
  fvgWait: number;
  rsiMid: number;
  rsiOB: number;
  rsiOS: number;
  useVolume: boolean;
  erLen: number;
  minEr: number;
  minAtrRatio: number;
  slBufAtr: number;
  minSlAtr: number;
  maxSlAtr: number;
  tpR: [number, number, number];
  grades: Record<Grade, boolean>;
  useSessions: boolean;
  sessions: Record<SessionDef['id'], boolean>;
  tzOffsetH: number;
}

export const DEFAULT_SNIPER: Omit<SniperParams, 'chartSec'> = {
  swingLen: 5, sweepLookback: 30, trendMode: 'reversal', trendSec: 900, momSec: 300, useMomTf: true, useEma: true, htfSwing: 3,
  eqTolAtr: 0.1, usePrevDay: true, useAsia: true, dispAtr: 1.0, dispBody: 0.6, useFvgEntry: true, fvgMinAtr: 0.1, fvgWait: 20,
  rsiMid: 50, rsiOB: 78, rsiOS: 22, useVolume: true, erLen: 20, minEr: 0.15, minAtrRatio: 0.6,
  slBufAtr: 0.2, minSlAtr: 0.5, maxSlAtr: 4, tpR: [1, 2, 3], grades: { 'A+': true, A: true, B: false },
  useSessions: true, sessions: { asia: false, london: true, newyork: true, overlap: true }, tzOffsetH: 7,
};

export interface SniperState {
  ideas: TradeIdea[];
  /** per candle */
  trend: number[]; m15: number[]; m5: number[]; structDir: number[];
  sweeps: { index: number; side: 'sell-side' | 'buy-side'; level: number; name: string }[];
  breaks: { index: number; from: number; level: number; dir: 1 | -1; kind: 'BOS' | 'CHoCH' }[];
  /** setup currently waiting for an FVG retrace (last candle) */
  waiting: { side: Side; top: number; bottom: number; since: number } | null;
  last: { rsi: number; session: string; liquidity: string; structure: string };
}

type Pool = { price: number; name: string };

export function sniperScan(bars: Bar[], p: SniperParams): SniperState {
  const n = bars.length;
  const st: SniperState = { ideas: [], trend: [], m15: [], m5: [], structDir: new Array(n).fill(0), sweeps: [], breaks: [], waiting: null, last: { rsi: NaN, session: '', liquidity: 'No fresh sweep', structure: '—' } };
  if (n < 60) return st;
  const c = bars.map((b) => b.close);
  const A = atrF(bars, 14), e20 = ema(c, 20), e50 = ema(c, 50), e200 = ema(c, 200), R = rsiF(c, 14);
  const vol = bars.map((b) => b.volume ?? 0);
  const volAvg = sma(vol, 20);
  const atrAvg = sma(A, 100);
  st.m15 = htfOnChart(bars, p.chartSec, p.trendSec, (b) => trendSeries(b, p.htfSwing));
  st.m5 = htfOnChart(bars, p.chartSec, p.momSec, momentumSeries);

  const ph = new Map(confirmedPivots(bars.map((b) => b.high), p.swingLen, 'high').map((x) => [x.at, x]));
  const pl = new Map(confirmedPivots(bars.map((b) => b.low), p.swingLen, 'low').map((x) => [x.at, x]));
  const bsl: Pool[] = [], ssl: Pool[] = [];
  const push = (arr: Pool[], price: number, name: string) => { arr.push({ price, name }); if (arr.length > 40) arr.shift(); };

  let lastSH = NaN, lastSHBar = -1, shBroken = true, lastSL = NaN, lastSLBar = -1, slBroken = true, structDir = 0;
  let ssBar = -1, ssExt = NaN, ssName = '', bsBar = -1, bsExt = NaN, bsName = '';
  let lastBullDisp = -1, lastBearDisp = -1;
  let fvgUp = { top: NaN, bot: NaN, bar: -1 }, fvgDn = { top: NaN, bot: NaN, bar: -1 };
  type Wait = { state: number; bar: number; top: number; bot: number; ext: number; liq: string; choch: boolean; disp: boolean };
  const bw: Wait = { state: 0, bar: -1, top: NaN, bot: NaN, ext: NaN, liq: '', choch: false, disp: false };
  const sw: Wait = { ...bw };
  // previous UTC day high / low and Asian-session high / low
  let dayKey = -1, dayHi = NaN, dayLo = NaN, asOn = false, asHi = NaN, asLo = NaN;
  const asia = SESSIONS_UTC7[0];
  let structTxt = '—';

  for (let i = 0; i < n; i++) {
    const b = bars[i], atr = A[i];
    // ---- liquidity pools ----
    const d = Math.floor(b.time / 86400);
    if (d !== dayKey) {
      if (dayKey >= 0 && p.usePrevDay) { push(bsl, dayHi, 'Previous day high'); push(ssl, dayLo, 'Previous day low'); }
      dayKey = d; dayHi = b.high; dayLo = b.low;
    } else { dayHi = Math.max(dayHi, b.high); dayLo = Math.min(dayLo, b.low); }
    const inAs = inSession(b.time, asia, p.tzOffsetH);
    if (inAs && !asOn) { asHi = b.high; asLo = b.low; } else if (inAs) { asHi = Math.max(asHi, b.high); asLo = Math.min(asLo, b.low); }
    if (!inAs && asOn && p.useAsia && Number.isFinite(asHi)) { push(bsl, asHi, 'Asian high'); push(ssl, asLo, 'Asian low'); }
    asOn = inAs;
    const hp = ph.get(i), lp = pl.get(i);
    if (hp) {
      const eq = Number.isFinite(lastSH) && Math.abs(hp.price - lastSH) <= p.eqTolAtr * atr;
      push(bsl, hp.price, eq ? 'Equal highs' : 'Swing high');
      lastSH = hp.price; lastSHBar = hp.index; shBroken = false;
    }
    if (lp) {
      const eq = Number.isFinite(lastSL) && Math.abs(lp.price - lastSL) <= p.eqTolAtr * atr;
      push(ssl, lp.price, eq ? 'Equal lows' : 'Swing low');
      lastSL = lp.price; lastSLBar = lp.index; slBroken = false;
    }
    // ---- sweeps: level traded through; the candle closes back on the other side ----
    const scan = (arr: Pool[], sell: boolean): Pool | null => {
      let hit: Pool | null = null;
      for (let k = arr.length - 1; k >= 0; k--) {
        const lv = arr[k];
        if (sell ? b.low < lv.price : b.high > lv.price) {
          if (!hit && (sell ? b.close > lv.price : b.close < lv.price)) hit = lv;
          arr.splice(k, 1);
        }
      }
      return hit;
    };
    const sSw = scan(ssl, true), bSw = scan(bsl, false);
    if (sSw) { ssBar = i; ssExt = b.low; ssName = sSw.name; st.sweeps.push({ index: i, side: 'sell-side', level: sSw.price, name: sSw.name }); }
    else if (ssBar >= 0) ssExt = Math.min(ssExt, b.low);
    if (bSw) { bsBar = i; bsExt = b.high; bsName = bSw.name; st.sweeps.push({ index: i, side: 'buy-side', level: bSw.price, name: bSw.name }); }
    else if (bsBar >= 0) bsExt = Math.max(bsExt, b.high);
    if (ssBar >= 0 && i - ssBar > p.sweepLookback) ssBar = -1;
    if (bsBar >= 0 && i - bsBar > p.sweepLookback) bsBar = -1;

    // ---- displacement and FVG ----
    const body = Math.abs(b.close - b.open), rng = b.high - b.low, br = rng > 0 ? body / rng : 0;
    if (b.close > b.open && body >= p.dispAtr * atr && br >= p.dispBody) lastBullDisp = i;
    if (b.close < b.open && body >= p.dispAtr * atr && br >= p.dispBody) lastBearDisp = i;
    if (i >= 2) {
      const b2 = bars[i - 2], b1 = bars[i - 1];
      if (b.low > b2.high && b.low - b2.high >= p.fvgMinAtr * atr && b1.close > b1.open) fvgUp = { top: b.low, bot: b2.high, bar: i };
      if (b.high < b2.low && b2.low - b.high >= p.fvgMinAtr * atr && b1.close < b1.open) fvgDn = { top: b2.low, bot: b.high, bar: i };
    }

    // ---- structure (candle close beyond a confirmed swing) ----
    const bullBreak = Number.isFinite(lastSH) && !shBroken && b.close > lastSH;
    const bearBreak = Number.isFinite(lastSL) && !slBroken && b.close < lastSL;
    let bullChoch = false, bearChoch = false;
    if (bullBreak) { bullChoch = structDir === -1; structDir = 1; shBroken = true; structTxt = bullChoch ? 'Bullish CHoCH' : 'Bullish BOS'; st.breaks.push({ index: i, from: lastSHBar, level: lastSH, dir: 1, kind: bullChoch ? 'CHoCH' : 'BOS' }); }
    if (bearBreak) { bearChoch = structDir === 1; structDir = -1; slBroken = true; structTxt = bearChoch ? 'Bearish CHoCH' : 'Bearish BOS'; st.breaks.push({ index: i, from: lastSLBar, level: lastSL, dir: -1, kind: bearChoch ? 'CHoCH' : 'BOS' }); }
    st.structDir[i] = structDir;

    // ---- setup state machines ----
    let buyTrig = false, buyFvg = false, sellTrig = false, sellFvg = false;
    if (bw.state === 1 && i > bw.bar) {
      if (b.low < bw.ext || bearBreak) bw.state = 0;
      else if (i - bw.bar > p.fvgWait) bw.state = 0;
      else if (b.low <= bw.top && b.close > bw.bot && b.close > b.open) { buyTrig = true; buyFvg = true; bw.state = 0; }
    }
    if (sw.state === 1 && i > sw.bar) {
      if (b.high > sw.ext || bullBreak) sw.state = 0;
      else if (i - sw.bar > p.fvgWait) sw.state = 0;
      else if (b.high >= sw.bot && b.close < sw.top && b.close < b.open) { sellTrig = true; sellFvg = true; sw.state = 0; }
    }
    if (bullBreak && ssBar >= 0) {
      const fvgOk = fvgUp.bar >= ssBar && fvgUp.bot > ssExt;
      Object.assign(bw, { ext: ssExt, liq: ssName, choch: bullChoch, disp: lastBullDisp >= ssBar });
      if (p.useFvgEntry && fvgOk) Object.assign(bw, { state: 1, bar: i, top: fvgUp.top, bot: fvgUp.bot });
      else { buyTrig = true; buyFvg = fvgOk; bw.state = 0; }
      ssBar = -1; sw.state = 0;
    }
    if (bearBreak && bsBar >= 0) {
      const fvgOk = fvgDn.bar >= bsBar && fvgDn.top < bsExt;
      Object.assign(sw, { ext: bsExt, liq: bsName, choch: bearChoch, disp: lastBearDisp >= bsBar });
      if (p.useFvgEntry && fvgOk) Object.assign(sw, { state: 1, bar: i, top: fvgDn.top, bot: fvgDn.bot });
      else { sellTrig = true; sellFvg = fvgOk; sw.state = 0; }
      bsBar = -1; bw.state = 0;
    }

    // ---- filters shared by both sides ----
    let den = 0;
    for (let k = Math.max(1, i - p.erLen + 1); k <= i; k++) den += Math.abs(c[k] - c[k - 1]);
    const er = i >= p.erLen && den > 0 ? Math.abs(c[i] - c[i - p.erLen]) / den : 0;
    const atrRatio = atrAvg[i] > 0 ? atr / atrAvg[i] : 1;
    const notChoppy = (p.minEr <= 0 || er >= p.minEr) && (p.minAtrRatio <= 0 || atrRatio >= p.minAtrRatio);
    const sessOk = !p.useSessions || SESSIONS_UTC7.some((s) => p.sessions[s.id] && inSession(b.time, s, p.tzOffsetH));
    const realVol = volAvg[i] > 0;
    const volOk = !p.useVolume || !realVol || vol[i] >= volAvg[i];
    const m15 = st.m15[i], m5 = st.m5[i];

    const make = (side: Side, w: Wait, fvg: boolean) => {
      const buy = side === 'BUY', dir = buy ? 1 : -1;
      const entry = b.close;
      const raw = buy ? Math.min(w.ext, b.low) - p.slBufAtr * atr : Math.max(w.ext, b.high) + p.slBufAtr * atr;
      const sl = buy ? Math.min(raw, entry - p.minSlAtr * atr) : Math.max(raw, entry + p.minSlAtr * atr);
      const risk = Math.abs(entry - sl);
      if (!(risk > 0) || risk > p.maxSlAtr * atr) return;
      const htfOk = p.trendMode === 'off' || m15 === dir || (p.trendMode === 'reversal' && w.choch && w.disp && m5 === dir);
      const momTfOk = !p.useMomTf || m5 === dir;
      const emaOk = !p.useEma || (buy ? b.close > e50[i] && e50[i] > e200[i] : b.close < e50[i] && e50[i] < e200[i]);
      const momOk = (buy ? R[i] > p.rsiMid && R[i] < p.rsiOB && b.close > e20[i] : R[i] < p.rsiMid && R[i] > p.rsiOS && b.close < e20[i]) && volOk;
      const cnt = [htfOk, momTfOk, emaOk, w.disp, fvg, momOk].filter(Boolean).length;
      const grade: Grade | null = cnt === 6 ? 'A+' : htfOk && cnt >= 4 ? 'A' : cnt >= 3 ? 'B' : null;
      if (!grade || !p.grades[grade]) return;
      st.ideas.push({
        index: i, side, grade, entry, sl,
        tps: p.tpR.map((k) => entry + dir * k * risk),
        why: `${w.liq} sweep → ${w.choch ? 'CHoCH' : 'BOS'}${w.disp ? ' + displacement' : ''}${fvg ? ' → FVG retrace' : ''}`,
      });
    };
    if (buyTrig && !sellTrig && sessOk && notChoppy) make('BUY', bw, buyFvg);
    if (sellTrig && !buyTrig && sessOk && notChoppy) make('SELL', sw, sellFvg);

    if (i === n - 1) {
      st.last = {
        rsi: R[i],
        session: SESSIONS_UTC7.filter((s) => inSession(b.time, s, p.tzOffsetH)).map((s) => s.label).pop() ?? 'Off-session',
        liquidity: ssBar >= 0 ? `Sell-side swept (${ssName}) ${i - ssBar} bars ago` : bsBar >= 0 ? `Buy-side swept (${bsName}) ${i - bsBar} bars ago` : 'No fresh sweep',
        structure: structTxt,
      };
      st.waiting = bw.state === 1 ? { side: 'BUY', top: bw.top, bottom: bw.bot, since: bw.bar } : sw.state === 1 ? { side: 'SELL', top: sw.top, bottom: sw.bot, since: sw.bar } : null;
    }
  }
  st.trend = st.structDir.map((d, i) => (d === 1 && c[i] > e50[i] ? 1 : d === -1 && c[i] < e50[i] ? -1 : 0));
  return st;
}
