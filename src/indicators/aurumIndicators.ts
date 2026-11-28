/** Chart indicators for the AURUM gold engines (AI Sniper and MSNR Fibonacci Sniper). */
import type { Bar } from '../market/types';
import { emptyOutput, type IndicatorDef, type IndicatorOutput, type InputDef } from './types';
import { barSeconds, simulate, type SimStats, type SimTrade, type TradeIdea } from './smcCore';
import { DEFAULT_SNIPER, sniperScan } from './sniper';
import { DEFAULT_MSNR, FIB_LEVELS, msnrScan, type MsnrIdea } from './msnr';

const UP = '#24B68A', DOWN = '#E45D68', GOLD = '#D6B66D', INFO = '#6E96DC', MUTED = '#6E7584';
const int = (id: string, label: string, def: number, min = 1, max = 100): InputDef => ({ id, label, type: 'int', default: def, min, max, step: 1 });
const float = (id: string, label: string, def: number, step = 0.1): InputDef => ({ id, label, type: 'float', default: def, step });
const bool = (id: string, label: string, def: boolean): InputDef => ({ id, label, type: 'bool', default: def });
const select = (id: string, label: string, def: string, options: string[]): InputDef => ({ id, label, type: 'select', default: def, options });
const num = (v: unknown, d: number) => { const x = Number(v); return Number.isFinite(x) && x >= 0 ? x : d; };
const f2 = (v: number) => v.toFixed(2);

/** Step lines for every trade's levels (from signal to exit) + markers + open-trade price lines + stats note. */
function drawTrades(o: IndicatorOutput, bars: Bar[], trades: SimTrade[], stats: SimStats, tpNames: string[]) {
  const n = bars.length;
  const entry = new Array(n).fill(NaN), sl = new Array(n).fill(NaN);
  const tps = tpNames.map(() => new Array(n).fill(NaN));
  for (const t of trades) {
    const end = Math.min(n - 1, t.exitIndex ?? n - 1);
    for (let i = t.index; i <= end; i++) { entry[i] = t.entry; sl[i] = t.sl; t.tps.forEach((p, k) => { if (tps[k]) tps[k][i] = p; }); }
    const buy = t.side === 'BUY';
    o.markers.push({ index: t.index, position: buy ? 'belowBar' : 'aboveBar', shape: buy ? 'arrowUp' : 'arrowDown', color: buy ? UP : DOWN, text: `${t.side} ${t.grade}` });
    if (t.exitIndex != null) {
      const win = t.result === 'win';
      o.markers.push({ index: t.exitIndex, position: win === buy ? 'aboveBar' : 'belowBar', shape: 'circle', color: win ? UP : DOWN, text: win ? `${tpNames[t.target]} ${t.r! >= 0 ? '+' : ''}${t.r!.toFixed(1)}R` : `SL ${t.r!.toFixed(1)}R` });
    }
    (buy ? o.signals.long : o.signals.short)[t.index] = true;
    o.signals.sl[t.index] = t.sl; o.signals.tp[t.index] = t.tps[t.target];
    o.alerts.push({ index: t.index, message: `${t.side} ${t.grade} · entry ${f2(t.entry)} · SL ${f2(t.sl)} · ${t.tps.map((p, k) => `${tpNames[k]} ${f2(p)}`).join(' · ')} · RR 1:${t.targetR.toFixed(2)}` });
  }
  o.plots.push(
    { id: 'entry', title: 'Entry', values: entry, color: '', style: 'step', lineWidth: 2, pane: 'overlay' },
    { id: 'sl', title: 'Stop loss', values: sl, color: '', style: 'step', lineWidth: 2, pane: 'overlay' },
    ...tps.map((v, k) => ({ id: `tp${k + 1}`, title: tpNames[k], values: v, color: '', style: 'step' as const, lineWidth: 1, pane: 'overlay' as const })),
  );
  const live = trades[trades.length - 1];
  if (live && live.result === 'open') {
    o.hlines.push({ price: live.entry, title: `${live.side} ${live.grade} entry ${f2(live.entry)}`, color: GOLD }, { price: live.sl, title: `SL ${f2(live.sl)}`, color: DOWN });
    live.tps.forEach((p, k) => o.hlines.push({ price: p, title: `${tpNames[k]} ${f2(p)}`, color: UP }));
  }
  const s = stats;
  const pf = s.profitFactor == null ? '—' : Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : '∞';
  const statTxt = s.closed
    ? `${s.closed} closed (${s.buys}B/${s.sells}S) · win ${s.winRate!.toFixed(0)}% · ${tpNames.map((nm, k) => `${nm} ${s.tpRates[k]?.toFixed(0) ?? '—'}%`).join(' ')} · SL ${s.slRate?.toFixed(0) ?? '—'}% · PF ${pf} · net ${s.netR >= 0 ? '+' : ''}${s.netR.toFixed(1)}R · max losses in a row ${s.maxConsecLosses}`
    : 'no closed trades in the loaded candles yet';
  return { live: live && live.result === 'open' ? live : null, statTxt };
}

const trendWord = (d: number) => (d === 1 ? 'bullish' : d === -1 ? 'bearish' : 'neutral');

export const AURUM_INDICATORS: IndicatorDef[] = [
  {
    id: 'aurum_sniper', name: 'AURUM AI Sniper V1 (SMC · M1 + M5/M15)', shortName: 'AURUM Sniper', overlay: true,
    inputs: [
      bool('aplus', 'Show A+ signals', true), bool('a', 'Show A signals', true), bool('b', 'Show B signals (early)', false),
      select('trend', 'M15 trend filter', 'Allow confirmed reversals', ['Strict (must agree)', 'Allow confirmed reversals', 'Off']),
      bool('m5', 'Require M5 momentum', true), bool('ema', 'Require EMA 50/200 alignment', true),
      bool('fvg', 'Wait for FVG retrace when one exists', true), int('swing', 'Swing length', 5, 2, 20), int('sweepBars', 'Max bars sweep → structure shift', 30, 3, 300),
      bool('sessions', 'Only London / New York (Cambodia time)', true), bool('asia', 'Also trade the Asian session', false),
      select('target', 'Trade closes at', 'TP2', ['TP1', 'TP2', 'TP3']), float('slBuf', 'SL buffer (× ATR)', 0.2, 0.05), float('cost', 'Round-trip cost per trade (price)', 0.3, 0.05),
    ],
    colors: { entry: GOLD, sl: DOWN, tp1: UP, tp2: UP, tp3: UP },
    compute: (bars, p) => {
      const o = emptyOutput(bars.length);
      if (bars.length < 100) { o.notes!.push('needs more candles'); return o; }
      const chartSec = barSeconds(bars);
      if (chartSec > 3600) { o.notes!.push('built for M1–M15 charts'); return o; }
      const st = sniperScan(bars, {
        ...DEFAULT_SNIPER, chartSec,
        grades: { 'A+': p.aplus !== false, A: p.a !== false, B: p.b === true },
        trendMode: p.trend === 'Off' ? 'off' : String(p.trend).startsWith('Strict') ? 'strict' : 'reversal',
        useMomTf: p.m5 !== false, useEma: p.ema !== false, useFvgEntry: p.fvg !== false,
        swingLen: Math.round(num(p.swing, 5)) || 5, sweepLookback: Math.round(num(p.sweepBars, 30)) || 30,
        useSessions: p.sessions !== false, sessions: { asia: p.asia === true, london: true, newyork: true, overlap: true },
        slBufAtr: num(p.slBuf, 0.2),
      });
      const target = p.target === 'TP1' ? 0 : p.target === 'TP3' ? 2 : 1;
      const { trades, stats } = simulate(bars, st.ideas, { target, costPts: num(p.cost, 0.3) });
      const { live, statTxt } = drawTrades(o, bars, trades, stats, ['TP1', 'TP2', 'TP3']);
      for (const w of st.sweeps.slice(-60)) o.markers.push({ index: w.index, position: w.side === 'sell-side' ? 'belowBar' : 'aboveBar', shape: 'square', color: w.side === 'sell-side' ? UP : DOWN, text: '' });
      const i = bars.length - 1;
      const head = `M15 ${trendWord(st.m15[i])} · M5 ${trendWord(st.m5[i])} · ${st.last.structure} · ${st.last.liquidity} · RSI ${f2(st.last.rsi)} · ${st.last.session}`;
      const setup = live ? `${live.side} ${live.grade} open · entry ${f2(live.entry)} · SL ${f2(live.sl)} · TP ${live.tps.map(f2).join(' / ')} · ${live.why}`
        : st.waiting ? `${st.waiting.side} setup waiting for FVG retrace ${f2(st.waiting.bottom)}–${f2(st.waiting.top)}` : 'no active setup';
      o.notes!.push(`${setup} · ${head} · ${statTxt}`);
      return o;
    },
  },
  {
    id: 'aurum_msnr', name: 'AURUM MSNR Fibonacci Sniper (S/R + Fib 50%)', shortName: 'AURUM MSNR', overlay: true,
    inputs: [
      bool('aplus', 'Show A+ signals', true), bool('a', 'Show A signals', true), bool('b', 'Show B signals (early)', false),
      select('fib', 'Fibonacci 50% method', 'Retracement of the measured swing', ['Retracement of the measured swing', 'Projected measured move']),
      int('swing', 'Major swing length (S/R)', 10, 3, 50), int('minor', 'Minor swing length (structure)', 3, 2, 20),
      select('src', 'S/R levels from', 'Candle bodies (MSNR)', ['Candle bodies (MSNR)', 'Wicks']), float('zone', 'Zone half-width (× ATR)', 0.3, 0.05),
      float('minRR', 'Minimum reward : risk', 1.5, 0.1), float('slBuf', 'SL buffer (× ATR)', 0.2, 0.05),
      bool('m15', 'M15 trend confirmation', true), bool('m5', 'M5 structure confirmation', true),
      bool('showFib', 'Draw Fibonacci of the latest setup', true), bool('showZones', 'Nearest support / resistance', true),
      float('cost', 'Round-trip cost per trade (price)', 0.3, 0.05),
    ],
    colors: { entry: GOLD, sl: DOWN, tp1: UP, sup: UP, res: DOWN },
    compute: (bars, p) => {
      const o = emptyOutput(bars.length);
      if (bars.length < 100) { o.notes!.push('needs more candles'); return o; }
      const chartSec = barSeconds(bars);
      if (chartSec > 3600) { o.notes!.push('built for M1–M15 charts'); return o; }
      const method = String(p.fib).startsWith('Projected') ? 'projection' : 'retracement';
      const st = msnrScan(bars, {
        ...DEFAULT_MSNR, chartSec, fibMethod: method,
        grades: { 'A+': p.aplus !== false, A: p.a !== false, B: p.b === true },
        swingLen: Math.round(num(p.swing, 10)) || 10, minorLen: Math.round(num(p.minor, 3)) || 3,
        levelSource: p.src === 'Wicks' ? 'wick' : 'close', zoneAtr: num(p.zone, 0.3), minRR: num(p.minRR, 1.5), slBufAtr: num(p.slBuf, 0.2),
        useM15: p.m15 !== false, useM5: p.m5 !== false,
      });
      const { trades, stats } = simulate(bars, st.ideas, { target: 0, costPts: num(p.cost, 0.3) });
      if (p.showZones !== false) {
        o.plots.push(
          { id: 'sup', title: 'Nearest support', values: st.nearestSupport, color: '', style: 'step', lineWidth: 1, pane: 'overlay' },
          { id: 'res', title: 'Nearest resistance', values: st.nearestResistance, color: '', style: 'step', lineWidth: 1, pane: 'overlay' },
        );
      }
      const { live, statTxt } = drawTrades(o, bars, trades, stats, ['TP Fib 50%']);
      for (const b of st.breaks.filter((x) => x.kind === 'CHoCH').slice(-40)) o.markers.push({ index: b.index, position: b.dir === 1 ? 'belowBar' : 'aboveBar', shape: 'circle', color: b.dir === 1 ? INFO : MUTED, text: 'CHoCH' });
      const last = st.ideas[st.ideas.length - 1] as MsnrIdea | undefined;
      if (last && p.showFib !== false) {
        const { high, low } = last.fib;
        const buy = last.side === 'BUY';
        for (const r of FIB_LEVELS) {
          if (r === 0.5) continue;
          // same as the TradingView version: 0 % at the test extreme, 100 % at the swing origin
          const price = buy ? low + r * (high - low) : high - r * (high - low);
          o.hlines.push({ price, title: `Fib ${(r * 100).toFixed(1).replace('.0', '')}%`, color: MUTED });
        }
        o.hlines.push({ price: (high + low) / 2, title: `Fib 50% ${f2((high + low) / 2)}`, color: GOLD });
      }
      const i = bars.length - 1;
      const ns = st.nearestSupport[i], nr = st.nearestResistance[i];
      const head = `M15 ${trendWord(st.m15[i])} · M5 ${trendWord(st.m5[i])} · minor structure ${trendWord(st.minorDir[i])} · support ${Number.isFinite(ns) ? f2(ns) : '—'} · resistance ${Number.isFinite(nr) ? f2(nr) : '—'} · Fib method: ${method}`;
      const setup = live ? `${live.side} ${live.grade} open · entry ${f2(live.entry)} · SL ${f2(live.sl)} · TP (Fib 50%) ${f2(live.tps[0])} · RR 1:${live.targetR.toFixed(2)}` : 'no active setup';
      o.notes!.push(`${setup} · ${head} · ${statTxt}`);
      return o;
    },
  },
];

/** Shared by the backtest script and tests. */
export function runAurum(kind: 'sniper' | 'msnr', bars: Bar[], over: Record<string, unknown> = {}, target = 1, costPts = 0.3) {
  const chartSec = barSeconds(bars);
  const ideas: TradeIdea[] = kind === 'sniper'
    ? sniperScan(bars, { ...DEFAULT_SNIPER, chartSec, ...over } as any).ideas
    : msnrScan(bars, { ...DEFAULT_MSNR, chartSec, ...over } as any).ideas;
  return simulate(bars, ideas, { target: kind === 'msnr' ? 0 : target, costPts });
}
