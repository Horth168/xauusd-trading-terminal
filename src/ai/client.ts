/** Browser-side access to the AI analyst: settings (Firestore), on-demand analysis, stored reports/signals. */
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { feed, useFeed } from '../market/feed';
import { getOne, saveDoc, useAuth, useCollection, type BaseDoc } from '../lib/db';
import { analyze } from './analyze';
import { DEFAULT_AI_CONFIG, mergeConfig, TF_SECONDS, type AiConfig } from './config';
import { isActive, isDuplicate, toSignal, updateSignal } from './signals';
import { scriptStrategy } from './strategies';
import { useScripts } from '../indicators/registry';
import type { AnalysisReport, AnalysisTf, CandleSet, MarketSnapshot, SignalRecord } from './types';

// ---------------- settings ----------------
interface AiConfigState { cfg: AiConfig; loaded: boolean; save: (patch: Partial<AiConfig>) => Promise<void>; load: () => Promise<void> }
export const useAiConfig = create<AiConfigState>((set, get) => ({
  cfg: DEFAULT_AI_CONFIG,
  loaded: false,
  load: async () => {
    const d = await getOne<BaseDoc & { data?: Partial<AiConfig> }>('settings', 'ai').catch(() => null);
    set({ cfg: mergeConfig(d?.data ?? null), loaded: true });
  },
  save: async (patch) => {
    const cfg = mergeConfig({ ...get().cfg, ...patch });
    set({ cfg });
    await saveDoc('settings', { id: 'ai', data: cfg } as any);
  },
}));

export function useAiConfigLoaded() {
  const uid = useAuth((s) => s.user?.uid);
  const st = useAiConfig();
  useEffect(() => { st.load(); }, [uid]); // eslint-disable-line react-hooks/exhaustive-deps
  return st;
}

// ---------------- on-demand analysis in the app (same engine as the scanner) ----------------
export const COUNTS: Record<AnalysisTf, number> = { M1: 600, M5: 500, M15: 400, H1: 400, H4: 400, D1: 300 };

/**
 * Snapshot of the active feed for the analysis engine. Spot feeds have no bid/ask, so the user's assumed broker
 * spread (AI settings) is applied: BUY entries/SELL stops are then priced conservatively, and this is labelled.
 */
export function currentMarket(assumedSpread = useAiConfig.getState().cfg.assumedSpread): MarketSnapshot | null {
  const st = useFeed.getState();
  if (!st.source || !st.tick) return null;
  const state = st.status.state;
  const freshness = state === 'live' || state === 'delayed' || state === 'stale' || state === 'closed' ? state : 'stale';
  const bid = st.tick.bid;
  const hasBook = st.tick.ask != null;
  const ask = hasBook ? st.tick.ask! : bid + assumedSpread;
  return {
    source: st.source, fresh: freshness === 'live' || freshness === 'delayed', freshness, ageSec: st.ageSec ?? undefined,
    bid, ask, spread: Math.max(0, ask - bid), spreadAssumed: !hasBook, digits: st.symbol.digits,
    updatedAt: Math.floor(st.tick.time / 1000), symbol: 'XAUUSD',
  };
}

export async function runLocalAnalysis(cfg: AiConfig): Promise<AnalysisReport> {
  return (await runLocalAnalysisWithData(cfg)).report;
}

/** Same as runLocalAnalysis, also returning the candles used (for local signal tracking). */
export async function runLocalAnalysisWithData(cfg: AiConfig): Promise<{ report: AnalysisReport; set: CandleSet }> {
  const market = currentMarket();
  if (!market) throw new Error('No market data connected yet. Configure a provider in Settings → Market data, or wait for the feed.');
  if (!feed.hasCandles) throw new Error('The active source provides a quote only — the analyst needs real candles (Twelve Data or Pyth).');
  const generation = useFeed.getState().generation;
  const set: CandleSet = {};
  for (const tf of Object.keys(COUNTS) as AnalysisTf[]) {
    if (tf === 'M1' && cfg.entryTf !== 'M1') continue; // M1 only refines tracking; skip to save credits
    try { set[tf] = await feed.load(tf, COUNTS[tf]); }
    catch (e) {
      // D1 is optional context: some providers/plans cannot serve it. The report then flags it as missing.
      if (tf === 'D1') { set[tf] = []; continue; }
      throw e;
    }
  }
  // Never mix sources: if the feed switched while loading, start over.
  if (useFeed.getState().generation !== generation) throw new Error('Data source changed during analysis — please run it again.');
  const extra = useScripts.getState().scripts
    .filter((s) => s.kind === 'strategy' && cfg.strategies[`custom:${s.id}`]?.enabled)
    .map((s) => scriptStrategy(s.id, s.name, s.code));
  // asOf = now: only candles that have fully closed by now are used (no look-ahead, no repainting).
  return { report: analyze(set, market, cfg, { asOf: Math.floor(Date.now() / 1000), extraStrategies: extra }), set };
}

/**
 * When the background scanner is offline, the app records and tracks signals itself with the same rules:
 * advance active signals on closed candles, and store a new CONFIRMED report as a signal unless it duplicates one.
 * Ids match the scanner's, so the two never create the same signal twice.
 */
export async function syncLocalSignals(report: AnalysisReport, set: CandleSet, signals: SignalRecord[], cfg: AiConfig): Promise<{ created: SignalRecord | null; changed: SignalRecord[] }> {
  const now = Math.floor(Date.now() / 1000);
  const trackTf: AnalysisTf = set.M1?.length ? 'M1' : cfg.entryTf;
  const closed = (set[trackTf] ?? []).filter((b) => b.time + TF_SECONDS[trackTf] <= now);
  const changed: SignalRecord[] = [];
  for (const s of signals.filter(isActive)) {
    const u = updateSignal(s, closed, trackTf, cfg, report.market.spread);
    if (u.status !== s.status || u.outcome !== s.outcome || u.closedAt !== s.closedAt) { changed.push(u); await saveDoc('ai_signals', u as SignalRecord & BaseDoc); }
  }
  let created: SignalRecord | null = null;
  if (report.status === 'CONFIRMED' && report.market.fresh) {
    const sig = toSignal(report, set[cfg.entryTf] ?? [], now, cfg.expiryBars);
    const current = signals.map((s) => changed.find((c) => c.id === s.id) ?? s);
    if (!isDuplicate(sig, current)) { created = sig; await saveDoc('ai_signals', sig as SignalRecord & BaseDoc); }
  }
  return { created, changed };
}

// ---------------- stored data written by the scanner ----------------
export interface ScannerStatus extends BaseDoc {
  online?: boolean; bridge?: string; live?: boolean; server?: string; lastScan?: number | null; lastDecision?: string | null; lastStatus?: string;
  lastError?: string | null; activeSignals?: number; version?: string; updatedAt?: number; tickAgeSec?: number;
  mode?: 'cloud' | 'pc'; provider?: string; expectEverySec?: number;
}

export function useAiData() {
  const reports = useCollection<AnalysisReport & BaseDoc & { summary?: string; reportId?: string }>('ai_reports');
  const signals = useCollection<SignalRecord & BaseDoc>('ai_signals');
  const status = useCollection<ScannerStatus>('ai_status');
  return useMemo(() => {
    const latest = reports.items.find((r) => r.id === 'latest') ?? null;
    const scanner = status.items.find((s) => s.id === 'scanner') ?? null;
    const now = Date.now() / 1000;
    // online while heartbeats arrive on schedule: PC scanner ~every minute, cloud scanner every expectEverySec (5 min)
    const window = Math.max(120, (Number(scanner?.expectEverySec) || 0) * 2 + 60);
    const scannerOnline = !!scanner && scanner.online !== false && !!scanner.updatedAt && now - scanner.updatedAt < window;
    const sorted = [...signals.items].sort((a, b) => b.createdAt - a.createdAt);
    return { latest, reports: reports.items, signals: sorted, scanner, scannerOnline, loading: reports.loading || signals.loading };
  }, [reports, signals, status]);
}
