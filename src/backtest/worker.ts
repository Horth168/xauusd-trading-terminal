/// <reference lib="webworker" />
import type { Bar } from '../market/types';
import type { SignalOutput } from '../indicators/types';
import { runBacktest, type BacktestConfig } from './engine';
import { STRATEGY_MAP } from './strategies';
import { BUILTIN_MAP } from '../indicators/builtins';
import { runScript } from '../indicators/runtime';
import { AI_STRATEGY_PREFIX, aiSignals } from './aiStrategy';
import { lookAheadCheck, monteCarlo, outOfSample, overfittingWarnings, walkForward } from './validation';
import { sideBreakdown } from './analytics';

const signalsFor = (b: Bar[], strategy: { type: string; params: Record<string, any> }, config: BacktestConfig, code?: string, aiConfig?: any): SignalOutput => {
  if (code) return runScript(code, b, strategy.params).output.signals;
  if (String(strategy.type).startsWith(AI_STRATEGY_PREFIX)) return aiSignals(b, aiConfig ?? {}, strategy.type.slice(AI_STRATEGY_PREFIX.length), config.spread);
  const def = STRATEGY_MAP.get(strategy.type) ?? BUILTIN_MAP.get(strategy.type);
  if (!def) throw new Error(`Unknown strategy ${strategy.type}`);
  return def.compute(b, strategy.params, { tzOffsetSec: 0 }).signals;
};

const thin = <T,>(arr: T[], max: number): T[] => {
  if (arr.length <= max) return arr;
  const step = arr.length / max;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(arr[Math.floor(i * step)]);
  out.push(arr[arr.length - 1]);
  return out;
};

self.onmessage = (ev: MessageEvent) => {
  const { id, kind, bars, config, strategy, code, aiConfig, validate, split = 0.7, items } = ev.data;
  try {
    if (kind === 'compare') {
      // Run several strategies on the SAME real candles and costs, one after another, reporting progress.
      const rows: any[] = [];
      (items as { id: string; name: string; type: string; params: Record<string, any>; config: BacktestConfig }[]).forEach((it, k) => {
        (self as any).postMessage({ id, progress: { done: k, total: items.length, name: it.name } });
        try {
          const sig = signalsFor(bars, { type: it.type, params: it.params }, it.config);
          const r = runBacktest(bars, sig, it.config);
          const oos = outOfSample(bars, sig, it.config, split);
          rows.push({ id: it.id, name: it.name, ok: true, stats: r.stats, monthly: r.monthly, inSample: oos.inSample, outSample: oos.outSample, sides: sideBreakdown(r.trades), curve: thin(r.curve, 200).map((c) => ({ time: c.time, equity: c.equity })) });
        } catch (e: any) {
          rows.push({ id: it.id, name: it.name, ok: false, error: String(e?.message ?? e) });
        }
      });
      (self as any).postMessage({ id, ok: true, rows });
      return;
    }
    const compute = (b: Bar[]): SignalOutput => signalsFor(b, strategy, config, code, aiConfig);
    const signals = compute(bars);
    const nSignals = signals.long.filter(Boolean).length + signals.short.filter(Boolean).length;
    const result = runBacktest(bars, signals, config);
    if (!nSignals) result.warnings.push('The strategy produced no entry signals on this data.');
    const splitRes = bars.length >= 20 ? outOfSample(bars, signals, config, split) : null;
    let validation = null;
    if (validate) {
      const oos = splitRes ?? outOfSample(bars, signals, config, split);
      const wf = walkForward(bars, signals, config, 5);
      const mc = monteCarlo(result.trades, config.initialBalance);
      const la = lookAheadCheck(bars, compute, signals);
      validation = { oos, wf, mc, lookAhead: la, warnings: overfittingWarnings(result.stats, oos, wf, mc, config.initialBalance) };
    }
    (self as any).postMessage({ id, ok: true, result, validation, split: splitRes, sides: sideBreakdown(result.trades) });
  } catch (e: any) {
    (self as any).postMessage({ id, ok: false, error: String(e?.message ?? e) });
  }
};
