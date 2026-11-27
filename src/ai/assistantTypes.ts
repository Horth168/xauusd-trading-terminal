/**
 * Shapes of the assistant's context pack (built in ui/assistantContext.ts from real app data).
 * Kept dependency-free so the deterministic answers (answers.ts) and the scanner build can use them.
 */
export interface JournalGroup { key: string; pnl: number; count: number; wins: number; losses: number; winRate: number }

export interface JournalPack {
  trades: number;
  firstTrade: string | null;
  lastTrade: string | null;
  allTime: Record<string, number | string | null>;
  thisMonth: Record<string, number | string | null> | null;
  lastMonth: Record<string, number | string | null> | null;
  monthly: { month: string; net: number | null }[];
  byStrategy: JournalGroup[];
  bySession: JournalGroup[];
  byWeekday: JournalGroup[];
  bySide: { side: string; trades: number; net: number | null; winRate: number | null }[];
  byEmotion: { emotion: string; trades: number; net: number | null }[];
  account: Record<string, number | null>;
  /** deterministic observations computed from the journal (facts, not advice) */
  observations: string[];
  recent: Record<string, unknown>[];
}

export interface StrategyPack { name: string; timeframe?: string; entry?: string; exit?: string; indicators?: string; rr?: string; description?: string }

export interface BacktestPack {
  name: string; strategy: string; params: Record<string, unknown>; tf: string; from: string | null; to: string | null; source?: string;
  stats: Record<string, number>; months?: number;
}

/** Extra real data the rule-based answers can use besides the analysis report and signals. */
export interface LocalExtras { journal?: JournalPack | null; strategies?: StrategyPack[]; backtests?: BacktestPack[] }
