import type { AnalysisTf } from './types';

/** All tunables in one serialisable object, stored in Firestore (settings/ai) and read by the app and the scanner. */
/**
 * Multi-timeframe roles. Defaults: D1 overall direction, H4 major structure, H1 trading bias, M15 setup, M5 entry.
 * `entry` mirrors `entryTf` (kept in sync by mergeConfig) so older stored configs keep working.
 */
export interface MtfRoles { direction: AnalysisTf; structure: AnalysisTf; bias: AnalysisTf; setup: AnalysisTf; entry: AnalysisTf }

export interface AiConfig {
  entryTf: AnalysisTf; // main trading timeframe
  mtf: MtfRoles;
  strategies: Record<string, { enabled: boolean }>;
  periods: { emaFast: number; emaSlow: number; stochK: number; stochSmooth: number; stochD: number; cci: number; atr: number; rsi: number; adx: number };
  swingLookback: number; // bars each side to confirm a swing (no repaint)
  minScore: number; // 0..100
  minRR: number; // e.g. 2
  atrSlMult: number; // ATR stop distance multiplier
  slBufferAtr: number; // extra buffer beyond structure, in ATR
  maxSpread: number; // price units ($)
  /** broker spread assumed when the data source has no bid/ask (spot feeds) */
  assumedSpread: number;
  maxSlAtr: number; // reject stops wider than this many ATR
  triggerLookback: number; // closed bars a trigger cross remains valid
  expiryBars: number; // signal expires if entry not reached within N entry-TF bars
  sessions: { asia: boolean; london: boolean; newyork: boolean };
  allowFormingCandle: boolean;
  timezone: string;
  notify: {
    buy: boolean; sell: boolean; minScore: number; timeframes: AnalysisTf[]; strategies: string[] | 'all';
    quietStart: string | null; quietEnd: string | null; invalidation: boolean; expiry: boolean;
    /** push TP1/TP2/TP3 hits (scanner Web Push; mirrors Settings → notifications.tpHit) */
    tpHit: boolean;
    /** push stop-loss hits (mirrors notifications.slHit) */
    slHit: boolean;
  };
  ai: { provider: 'none' | 'anthropic'; model: string };
  scanIntervalSec: number;
}

export const DEFAULT_AI_CONFIG: AiConfig = {
  entryTf: 'M5',
  mtf: { direction: 'D1', structure: 'H4', bias: 'H1', setup: 'M15', entry: 'M5' },
  strategies: {
    ema_stoch_cci: { enabled: true }, smc: { enabled: true }, mtf_trend: { enabled: true },
    trend_continuation: { enabled: true }, reversal: { enabled: true }, breakout: { enabled: true }, breakout_retest: { enabled: true },
    sweep_reversal: { enabled: true }, sr_rejection: { enabled: true }, ema_pullback: { enabled: true }, rsi_divergence: { enabled: true },
    crt_tbs: { enabled: true }, crt_tws: { enabled: true },
  },
  periods: { emaFast: 12, emaSlow: 26, stochK: 5, stochSmooth: 3, stochD: 3, cci: 14, atr: 14, rsi: 14, adx: 14 },
  swingLookback: 3,
  minScore: 70,
  minRR: 2,
  atrSlMult: 1.5,
  slBufferAtr: 0.15,
  maxSpread: 0.4,
  assumedSpread: 0.25,
  maxSlAtr: 3,
  triggerLookback: 3,
  expiryBars: 6,
  sessions: { asia: true, london: true, newyork: true },
  allowFormingCandle: false,
  timezone: 'Asia/Phnom_Penh',
  notify: { buy: true, sell: true, minScore: 70, timeframes: ['M5', 'M15'], strategies: 'all', quietStart: null, quietEnd: null, invalidation: true, expiry: false, tpHit: true, slHit: true },
  ai: { provider: 'none', model: 'claude-sonnet-5-5' },
  scanIntervalSec: 15,
};

export function mergeConfig(partial?: Partial<AiConfig> | null): AiConfig {
  const p = partial ?? {};
  const entryTf = (p.entryTf ?? DEFAULT_AI_CONFIG.entryTf) as AnalysisTf;
  const mtf: MtfRoles = { ...DEFAULT_AI_CONFIG.mtf, ...(p.mtf ?? {}), entry: entryTf };
  for (const k of Object.keys(mtf) as (keyof MtfRoles)[]) if (!(mtf[k] in TF_SECONDS)) mtf[k] = DEFAULT_AI_CONFIG.mtf[k];
  return {
    ...DEFAULT_AI_CONFIG,
    ...p,
    entryTf,
    mtf,
    strategies: { ...DEFAULT_AI_CONFIG.strategies, ...(p.strategies ?? {}) },
    periods: { ...DEFAULT_AI_CONFIG.periods, ...(p.periods ?? {}) },
    sessions: { ...DEFAULT_AI_CONFIG.sessions, ...(p.sessions ?? {}) },
    notify: { ...DEFAULT_AI_CONFIG.notify, ...(p.notify ?? {}) },
    ai: { ...DEFAULT_AI_CONFIG.ai, ...(p.ai ?? {}) },
  };
}

/** Stable short hash so every report records exactly which settings produced it (reproducibility). */
export function hashConfig(c: AiConfig): string {
  const s = JSON.stringify(c, Object.keys(c).sort());
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export const TF_SECONDS: Record<AnalysisTf, number> = { M1: 60, M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 };
export const HIGHER_TFS: AnalysisTf[] = ['D1', 'H4', 'H1', 'M15'];
/** every analysis timeframe, highest first */
export const ALL_TFS: AnalysisTf[] = ['D1', 'H4', 'H1', 'M15', 'M5', 'M1'];
/** ordered MTF roles (direction → entry) with their display names */
export const MTF_ROLES: { key: keyof MtfRoles; label: string }[] = [
  { key: 'direction', label: 'Overall direction' }, { key: 'structure', label: 'Major structure' }, { key: 'bias', label: 'Trading bias' },
  { key: 'setup', label: 'Setup' }, { key: 'entry', label: 'Entry' },
];
