import type { Bar } from '../market/types';
import { adx, atr, bollinger, cci, ema, macd, rsi, sma, stoch, supertrend, vwap } from '../indicators/ta';
import type { AiConfig } from './config';
import { ALL_TFS, TF_SECONDS } from './config';
import type { AnalysisTf, CandleSet, IndicatorSnapshot, TfStructure } from './types';
import { analyzeStructure } from './structure';

export const WINDOW: Record<AnalysisTf, number> = { M1: 300, M5: 400, M15: 300, H1: 300, H4: 300, D1: 300 };

/** Fixed parameters for the extended indicator set (shown in the report so every value is reproducible). */
export const EXT = { emas: [9, 20, 50, 100, 200] as const, macd: [12, 26, 9] as const, bb: [20, 2] as const, supertrend: [10, 3] as const };

/** Real volume only: spot XAU/USD feeds have none, and VWAP must not be faked with unit weights. */
export function realVolume(bars: Bar[]): boolean {
  let n = 0;
  for (let i = Math.max(0, bars.length - 50); i < bars.length; i++) if ((bars[i].volume ?? 0) > 0) n++;
  return n >= Math.min(20, bars.length);
}

const fin = (v: number | undefined) => (v != null && Number.isFinite(v) ? v : undefined);

/**
 * Candles that had fully CLOSED by `asOf` (unix seconds). This single rule is what keeps live analysis,
 * the background scanner and backtests free of look-ahead: a bar is usable only after open + tfSeconds.
 */
export function closedBars(bars: Bar[] | undefined, tf: AnalysisTf, asOf: number, window = WINDOW[tf]): Bar[] {
  if (!bars?.length) return [];
  const sec = TF_SECONDS[tf];
  let lo = 0, hi = bars.length - 1, end = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time + sec <= asOf) { end = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (end < 0) return [];
  return bars.slice(Math.max(0, end - window + 1), end + 1);
}

export function indicatorSnapshot(tf: AnalysisTf, bars: Bar[], cfg: AiConfig): IndicatorSnapshot | null {
  const n = bars.length;
  if (n < Math.max(cfg.periods.emaSlow, cfg.periods.adx * 2) + 5) return null;
  const c = bars.map((b) => b.close);
  const p = cfg.periods;
  const e1 = ema(c, p.emaFast), e2 = ema(c, p.emaSlow);
  const st = stoch(bars, p.stochK, p.stochSmooth, p.stochD);
  const cc = cci(bars, p.cci);
  const at = atr(bars, p.atr);
  const rs = rsi(c, p.rsi);
  const ad = adx(bars, p.adx);
  const vols = bars.map((b) => (b.volume == null ? NaN : b.volume));
  const hasVol = vols.slice(-20).every((v) => Number.isFinite(v));
  const va = hasVol ? sma(vols, 20) : null;
  const i = n - 1;
  const emas = EXT.emas.map((len) => ema(c, len)[i]);
  const md = macd(c, EXT.macd[0], EXT.macd[1], EXT.macd[2]);
  const bb = bollinger(c, EXT.bb[0], EXT.bb[1]);
  const stt = supertrend(bars, EXT.supertrend[0], EXT.supertrend[1]);
  const vw = realVolume(bars) ? vwap(bars)[i] : NaN;
  const sd = stt.dir[i];
  return {
    tf, time: bars[i].time, close: c[i],
    ema9: fin(emas[0]), ema20: fin(emas[1]), ema50: fin(emas[2]), ema100: fin(emas[3]), ema200: fin(emas[4]),
    macd: fin(md.line[i]), macdSignal: fin(md.signal[i]), macdHist: fin(md.hist[i]),
    bbUpper: fin(bb.upper[i]), bbMid: fin(bb.basis[i]), bbLower: fin(bb.lower[i]),
    supertrend: fin(stt.line[i]), supertrendDir: sd === 1 ? 1 : sd === -1 ? -1 : null,
    vwap: Number.isFinite(vw) ? vw : null,
    ema12: e1[i], ema26: e2[i],
    stochK: st.k[i], stochD: st.d[i], stochKPrev: st.k[i - 1], stochDPrev: st.d[i - 1],
    cci: cc[i], cciPrev: cc[i - 1],
    atr: at[i], rsi: rs[i], adx: ad.adx[i], plusDI: ad.plusDI[i], minusDI: ad.minusDI[i],
    volume: hasVol ? vols[i] : null, volumeAvg: va ? va[i] : null,
  };
}

/** Per-bar series for the entry timeframe (strategies need recent crosses, not just the last value). */
export interface EntrySeries {
  bars: Bar[];
  ema12: number[]; ema26: number[]; k: number[]; d: number[]; cci: number[]; atr: number[]; rsi: number[];
  ema9: number[]; ema20: number[]; ema50: number[]; ema200: number[]; macdHist: number[]; stDir: number[]; adx: number[];
}

export function entrySeries(bars: Bar[], cfg: AiConfig): EntrySeries {
  const c = bars.map((b) => b.close);
  const p = cfg.periods;
  const st = stoch(bars, p.stochK, p.stochSmooth, p.stochD);
  return {
    bars, ema12: ema(c, p.emaFast), ema26: ema(c, p.emaSlow), k: st.k, d: st.d, cci: cci(bars, p.cci), atr: atr(bars, p.atr), rsi: rsi(c, p.rsi),
    ema9: ema(c, 9), ema20: ema(c, 20), ema50: ema(c, 50), ema200: ema(c, 200),
    macdHist: macd(c, EXT.macd[0], EXT.macd[1], EXT.macd[2]).hist, stDir: supertrend(bars, EXT.supertrend[0], EXT.supertrend[1]).dir, adx: adx(bars, p.adx).adx,
  };
}

export interface AnalysisContext {
  asOf: number;
  cfg: AiConfig;
  entryTf: AnalysisTf;
  bars: Partial<Record<AnalysisTf, Bar[]>>; // closed only
  structure: Partial<Record<AnalysisTf, TfStructure>>;
  ind: Partial<Record<AnalysisTf, IndicatorSnapshot>>;
  entry: EntrySeries;
}

export function buildContext(set: CandleSet, asOf: number, cfg: AiConfig): AnalysisContext {
  const tfs: AnalysisTf[] = ALL_TFS;
  const bars: AnalysisContext['bars'] = {};
  const structure: AnalysisContext['structure'] = {};
  const ind: AnalysisContext['ind'] = {};
  for (const tf of tfs) {
    const b = closedBars(set[tf], tf, asOf);
    if (!b.length) continue;
    bars[tf] = b;
    if (b.length >= 30) structure[tf] = analyzeStructure(tf, b, cfg.swingLookback, cfg.periods.atr);
    const snap = indicatorSnapshot(tf, b, cfg);
    if (snap) ind[tf] = snap;
  }
  const eb = bars[cfg.entryTf] ?? [];
  return { asOf, cfg, entryTf: cfg.entryTf, bars, structure, ind, entry: entrySeries(eb, cfg) };
}
