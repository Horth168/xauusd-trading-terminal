/**
 * Signal lifecycle and outcome tracking, driven only by subsequent real candles.
 * CONFIRMED → (entry zone touched) OPEN → TP1_HIT → TP2_HIT → TP3_HIT, or SL_HIT / AMBIGUOUS
 *           → INVALIDATED (structure broken before entry) / EXPIRED (stale or missed entry)
 * If SL and a target are both inside one candle and tick order is unknown, the outcome is AMBIGUOUS.
 * The user-facing label comes from `displayStatus()` (WAITING … EXPIRED).
 */
import type { Bar } from '../market/types';
import type { AiConfig } from './config';
import { TF_SECONDS } from './config';
import type { AnalysisReport, AnalysisTf, DisplayStatus, SignalRecord, SignalStatus } from './types';

export const signalId = (r: Pick<AnalysisReport, 'strategy' | 'decision' | 'entryTf' | 'barTime'>) => `${r.strategy}-${r.decision}-${r.entryTf}-${r.barTime}`.replace(/[^A-Za-z0-9_-]/g, '_');

/** Entry must fill within `expiryBars` entry-TF candles after the signal candle closed. */
export const expiryOf = (barTime: number, tf: AnalysisTf, expiryBars: number) => barTime + TF_SECONDS[tf] + expiryBars * TF_SECONDS[tf];

export function toSignal(report: AnalysisReport, candles: Bar[], now = Math.floor(Date.now() / 1000), expiryBars = 6): SignalRecord {
  if (report.status !== 'CONFIRMED' || !report.plan || report.decision === 'WAIT') throw new Error('Only CONFIRMED reports become signals');
  return {
    id: signalId(report),
    createdAt: now,
    updatedAt: now,
    side: report.decision,
    status: 'CONFIRMED',
    outcome: 'PENDING_ENTRY',
    strategy: report.strategy!,
    strategyName: report.strategyName!,
    entryTf: report.entryTf,
    barTime: report.barTime,
    plan: report.plan,
    score: report.score,
    market: report.market,
    reasonsFor: report.reasonsFor.slice(0, 12),
    reasonsAgainst: report.reasonsAgainst.slice(0, 8),
    biases: report.biases,
    reportId: report.id,
    candles: candles.filter((b) => b.time <= report.barTime).slice(-150),
    filledAt: null, fillPrice: null, closedAt: null, exitPrice: null, mfe: 0, mae: 0, timeToTargetSec: null,
    statusReason: 'All mandatory rules met',
    expiresAt: report.expiresAt ?? expiryOf(report.barTime, report.entryTf, expiryBars),
    marketTime: report.market.updatedAt,
    htfDirection: report.htfDirection ?? 'neutral',
    confirmations: (report.confirmations ?? []).slice(0, 14),
    tp2At: null, tp3At: null,
  };
}

/** Still being tracked (entry pending, open, or a partial target hit with further targets to go). */
export function isActive(s: SignalRecord): boolean {
  if (s.status !== 'CONFIRMED' || s.closedAt) return false;
  if (s.outcome === 'PENDING_ENTRY' || s.outcome === 'OPEN' || s.outcome === 'TP1_HIT') return true;
  return s.outcome === 'TP2_HIT' && s.plan.tp3 != null;
}

/**
 * Map stored status/outcome to exactly one of the nine lifecycle labels. Works for legacy records.
 * AMBIGUOUS (SL and TP inside one candle, tick order unknown) is shown as CANCELLED: the result is undetermined
 * and excluded from statistics; `statusReason` explains it.
 */
export function displayStatus(s: Pick<SignalRecord, 'status' | 'outcome'>): DisplayStatus {
  if (s.status === 'INVALIDATED' || s.outcome === 'CANCELLED' || s.outcome === 'AMBIGUOUS') return 'CANCELLED';
  if (s.status === 'EXPIRED' || s.outcome === 'EXPIRED') return 'EXPIRED';
  switch (s.outcome) {
    case 'TP3_HIT': return 'TP3 HIT';
    case 'TP2_HIT': return 'TP2 HIT';
    case 'TP1_HIT': return 'TP1 HIT';
    case 'SL_HIT': return 'STOP LOSS HIT';
    case 'OPEN': return 'ACTIVE';
    default: return s.status === 'CONFIRMED' ? 'CONFIRMED' : 'WAITING';
  }
}

/** Lifecycle label for an analysis report (no signal record yet). */
export function reportDisplayStatus(r: Pick<AnalysisReport, 'status'>): DisplayStatus {
  const st: SignalStatus = r.status;
  return st === 'CONFIRMED' ? 'CONFIRMED' : st === 'EXPIRED' ? 'EXPIRED' : st === 'INVALIDATED' ? 'CANCELLED' : 'WAITING';
}

const active = isActive;

/**
 * Duplicate prevention: same id, or an active signal on the same side whose entry zone overlaps
 * (or lies within 0.5 R) of the new one.
 */
export function isDuplicate(candidate: SignalRecord, existing: SignalRecord[]): boolean {
  return existing.some((s) => {
    if (s.id === candidate.id) return true;
    if (!active(s) || s.side !== candidate.side) return false;
    const pad = 0.5 * Math.max(s.plan.risk, candidate.plan.risk);
    return candidate.plan.entryLow <= s.plan.entryHigh + pad && candidate.plan.entryHigh >= s.plan.entryLow - pad;
  });
}

/**
 * Advance a signal using candles that closed after its creation bar. `bars` may be M1 (finer) or the entry TF;
 * `spread` converts bid candles into ask prices for BUY fills and SELL stops. Re-running with more candles only
 * processes candles after the last recorded state change, so earlier candles are never re-interpreted.
 */
export function updateSignal(sig: SignalRecord, bars: Bar[], barTf: AnalysisTf, cfg: Pick<AiConfig, 'expiryBars'>, spread = sig.market.spread, maxHoldBars = 288): SignalRecord {
  if (!isActive(sig)) return sig;
  const s: SignalRecord = { ...sig };
  const p = s.plan;
  const buy = s.side === 'BUY';
  const entryTfSec = TF_SECONDS[s.entryTf];
  const sec = TF_SECONDS[barTf];
  // resume point: candles after the last state change
  let resumeAfter = s.barTime + entryTfSec - 1;
  if (s.outcome === 'OPEN' && s.filledAt) resumeAfter = s.filledAt - 1;
  if (s.outcome === 'TP1_HIT') resumeAfter = s.tp1At ?? (s.filledAt != null && s.timeToTargetSec != null ? s.filledAt + s.timeToTargetSec - sec : resumeAfter);
  if (s.outcome === 'TP2_HIT') resumeAfter = s.tp2At ?? resumeAfter;
  const after = bars.filter((b) => b.time > resumeAfter && b.time >= s.barTime + entryTfSec).sort((a, b) => a.time - b.time);
  const expiryAt = s.expiresAt ?? expiryOf(s.barTime, s.entryTf, cfg.expiryBars);
  // "Exit-side" prices: a long is closed at BID, a short at ASK (bid + spread).
  const hiX = (b: Bar) => (buy ? b.high : b.high + spread);
  const loX = (b: Bar) => (buy ? b.low : b.low + spread);
  // "Entry-side" prices: a long fills at ASK, a short at BID.
  const loE = (b: Bar) => (buy ? b.low + spread : b.low);
  const hiE = (b: Bar) => (buy ? b.high + spread : b.high);
  const reached = (b: Bar, level: number | undefined) => level != null && (buy ? hiX(b) >= level : loX(b) <= level);

  for (const b of after) {
    if (s.outcome === 'PENDING_ENTRY') {
      const filled = buy ? loE(b) <= p.entryHigh : hiE(b) >= p.entryLow;
      const tpReached = reached(b, p.tp1);
      const broke = buy ? b.close < p.sl : b.close > p.sl;
      if (!filled && tpReached) { s.status = 'EXPIRED'; s.outcome = 'EXPIRED'; s.statusReason = `Missed entry: price reached TP1 ${p.tp1} before the entry zone was filled`; s.closedAt = b.time + sec; break; }
      if (!filled && broke) { s.status = 'INVALIDATED'; s.outcome = 'CANCELLED'; s.statusReason = `Invalidated: candle closed ${buy ? 'below' : 'above'} ${p.sl} before entry`; s.closedAt = b.time + sec; break; }
      if (!filled && b.time + sec > expiryAt) { s.status = 'EXPIRED'; s.outcome = 'EXPIRED'; s.statusReason = `Expired: entry not reached within ${cfg.expiryBars} ${s.entryTf} candles`; s.closedAt = expiryAt; break; }
      if (!filled) continue;
      s.outcome = 'OPEN';
      s.filledAt = b.time;
      // fill at the zone edge, or at the open if the candle gapped through it
      s.exitPrice = null;
      s.fillPrice = buy ? Math.min(p.entryHigh, b.open + spread) : Math.max(p.entryLow, b.open);
    }
    // OPEN / TP1_HIT / TP2_HIT tracking (including the fill candle itself)
    const fill = s.fillPrice ?? p.entryRef;
    const fav = buy ? hiX(b) - fill : fill - loX(b);
    const adv = buy ? fill - loX(b) : hiX(b) - fill;
    s.mfe = Math.max(s.mfe ?? 0, fav);
    s.mae = Math.max(s.mae ?? 0, adv);
    const slHit = buy ? loX(b) <= p.sl : hiX(b) >= p.sl;
    const tp1Hit = reached(b, p.tp1), tp2Hit = reached(b, p.tp2), tp3Hit = reached(b, p.tp3);
    const end = (reason: string) => { s.closedAt = b.time + sec; s.statusReason = reason; };
    const markTp2 = () => {
      s.outcome = 'TP2_HIT'; s.exitPrice = p.tp2; s.tp2At = b.time;
      if (p.tp3 == null) end('TP2 hit');
      else s.statusReason = 'TP2 hit, tracking TP3';
    };
    if (s.outcome === 'OPEN') {
      if (slHit && tp1Hit) { s.outcome = 'AMBIGUOUS'; end('SL and TP1 inside the same candle, tick order unknown'); break; }
      if (slHit) { s.outcome = 'SL_HIT'; s.exitPrice = p.sl; end('Stop loss hit'); break; }
      if (tp1Hit) { s.timeToTargetSec = b.time + sec - (s.filledAt ?? b.time); s.tp1At = b.time; }
      if (tp3Hit && p.tp3 != null) { s.outcome = 'TP3_HIT'; s.exitPrice = p.tp3; s.tp2At = b.time; s.tp3At = b.time; end('TP3 hit'); break; }
      if (tp2Hit) { markTp2(); if (s.closedAt) break; continue; }
      if (tp1Hit) { s.outcome = 'TP1_HIT'; s.exitPrice = p.tp1; s.statusReason = 'TP1 hit, tracking TP2'; continue; }
    } else if (s.outcome === 'TP1_HIT' || s.outcome === 'TP2_HIT') {
      // After a target, the next one counts only if reached before price returns to the entry.
      const backToEntry = buy ? loX(b) <= fill : hiX(b) >= fill;
      const next = s.outcome === 'TP1_HIT' ? tp2Hit : tp3Hit;
      if (next && backToEntry) { end(`${s.outcome === 'TP1_HIT' ? 'TP1' : 'TP2'} hit; next target and return to entry in the same candle, kept ${s.outcome === 'TP1_HIT' ? 'TP1' : 'TP2'}`); break; }
      if (s.outcome === 'TP1_HIT' && tp3Hit && p.tp3 != null) { s.outcome = 'TP3_HIT'; s.exitPrice = p.tp3; s.tp2At = b.time; s.tp3At = b.time; end('TP3 hit'); break; }
      if (s.outcome === 'TP1_HIT' && tp2Hit) { markTp2(); if (s.closedAt) break; continue; }
      if (s.outcome === 'TP2_HIT' && tp3Hit) { s.outcome = 'TP3_HIT'; s.exitPrice = p.tp3!; s.tp3At = b.time; end('TP3 hit'); break; }
      if (backToEntry) { end(`${s.outcome === 'TP1_HIT' ? 'TP1' : 'TP2'} hit; price returned to entry before the next target`); break; }
    }
    if (s.filledAt && b.time - s.filledAt > maxHoldBars * sec) {
      if (s.outcome === 'OPEN') { s.outcome = 'EXPIRED'; end('Still open after the maximum tracking window'); break; }
      end('Tracking window ended after a partial target'); break;
    }
  }
  s.updatedAt = Math.floor(Date.now() / 1000);
  return s;
}

/** R result used for analytics: TP1 = +rr1, TP2 = +rr2, TP3 = +rr3, SL = −1. Ambiguous/expired/cancelled are excluded. */
export function signalR(s: SignalRecord): number | null {
  if (s.outcome === 'TP3_HIT') return s.plan.rr3 ?? s.plan.rr2;
  if (s.outcome === 'TP2_HIT' && (s.closedAt || s.plan.tp3 == null)) return s.plan.rr2;
  if ((s.outcome === 'TP1_HIT' || s.outcome === 'TP2_HIT') && s.closedAt) return s.outcome === 'TP1_HIT' ? s.plan.rr1 : s.plan.rr2;
  if (s.outcome === 'SL_HIT') return -1;
  return null;
}

export interface SignalStats {
  total: number; decided: number; wins: number; losses: number; ambiguous: number; expired: number; cancelled: number; open: number;
  winRate: number; avgR: number; totalR: number; maxDrawdownR: number; maxConsecWins: number; maxConsecLosses: number;
}

export function signalStats(list: SignalRecord[]): SignalStats {
  const sorted = [...list].sort((a, b) => a.createdAt - b.createdAt);
  const rs = sorted.map(signalR);
  const decided = rs.filter((r): r is number => r != null);
  let cum = 0, peak = 0, dd = 0, cw = 0, cl = 0, mcw = 0, mcl = 0;
  for (const r of decided) {
    cum += r; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum);
    if (r > 0) { cw++; cl = 0; } else { cl++; cw = 0; }
    mcw = Math.max(mcw, cw); mcl = Math.max(mcl, cl);
  }
  const wins = decided.filter((r) => r > 0).length;
  return {
    total: list.length, decided: decided.length, wins, losses: decided.length - wins,
    ambiguous: list.filter((s) => s.outcome === 'AMBIGUOUS').length,
    expired: list.filter((s) => s.outcome === 'EXPIRED').length,
    cancelled: list.filter((s) => s.outcome === 'CANCELLED').length,
    open: list.filter(isActive).length,
    winRate: decided.length ? (wins / decided.length) * 100 : 0,
    avgR: decided.length ? cum / decided.length : 0, totalR: cum, maxDrawdownR: dd, maxConsecWins: mcw, maxConsecLosses: mcl,
  };
}

export function groupSignals(list: SignalRecord[], key: (s: SignalRecord) => string) {
  const m = new Map<string, SignalRecord[]>();
  for (const s of list) { const k = key(s); if (!m.has(k)) m.set(k, []); m.get(k)!.push(s); }
  return [...m.entries()].map(([k, v]) => ({ key: k, stats: signalStats(v) })).sort((a, b) => a.key.localeCompare(b.key));
}
