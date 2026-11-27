import type { Bar } from '../market/types';
import type { BacktestConfig, BacktestResult, Stats } from './engine';
import type { MonteCarloResult, WindowResult } from './validation';
import type { SideStats } from './analytics';
import type { AiConfig } from '../ai/config';

export interface ValidationResult {
  oos: { inSample: WindowResult; outSample: WindowResult };
  wf: WindowResult[];
  mc: MonteCarloResult | null;
  lookAhead: { passed: boolean; checked: number; mismatches: number[] };
  warnings: string[];
}

export interface SplitResult { inSample: WindowResult; outSample: WindowResult }

export type WorkerRunResult = BacktestResult & { validation?: ValidationResult | null; split?: SplitResult | null; sides?: { long: SideStats; short: SideStats } };

export function runBacktestInWorker(bars: Bar[], config: BacktestConfig, strategy: { type: string; params: Record<string, any> }, code?: string, extra: { aiConfig?: AiConfig; validate?: boolean; split?: number } = {}): Promise<WorkerRunResult> {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const timeoutMs = strategy.type.startsWith('ai:') || extra.validate ? 600000 : 120000;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { worker.terminate(); reject(new Error(`Backtest timed out after ${timeoutMs / 1000} s`)); }, timeoutMs);
    worker.onmessage = (ev) => {
      clearTimeout(timer);
      worker.terminate();
      if (ev.data.ok) resolve({ ...ev.data.result, validation: ev.data.validation, split: ev.data.split, sides: ev.data.sides });
      else reject(new Error(ev.data.error));
    };
    worker.onerror = (e) => { clearTimeout(timer); worker.terminate(); reject(new Error(e.message)); };
    worker.postMessage({ id: 1, bars, config, strategy, code, aiConfig: extra.aiConfig, validate: extra.validate, split: extra.split ?? 0.7 });
  });
}

export interface CompareItem { id: string; name: string; type: string; params: Record<string, any>; config: BacktestConfig }

export type CompareRow =
  | { id: string; name: string; ok: true; stats: Stats; monthly: BacktestResult['monthly']; inSample: WindowResult; outSample: WindowResult; sides: { long: SideStats; short: SideStats }; curve: { time: number; equity: number }[] }
  | { id: string; name: string; ok: false; error: string };

/** Run several strategies on the same candles in the background worker (UI stays responsive). */
export function runComparisonInWorker(bars: Bar[], items: CompareItem[], split: number, onProgress?: (done: number, total: number, name: string) => void): Promise<CompareRow[]> {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const timeoutMs = 600000;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { worker.terminate(); reject(new Error(`Comparison timed out after ${timeoutMs / 1000} s`)); }, timeoutMs);
    worker.onmessage = (ev) => {
      if (ev.data.progress) { onProgress?.(ev.data.progress.done, ev.data.progress.total, ev.data.progress.name); return; }
      clearTimeout(timer);
      worker.terminate();
      if (ev.data.ok) resolve(ev.data.rows);
      else reject(new Error(ev.data.error));
    };
    worker.onerror = (e) => { clearTimeout(timer); worker.terminate(); reject(new Error(e.message)); };
    worker.postMessage({ id: 1, kind: 'compare', bars, items, split });
  });
}
