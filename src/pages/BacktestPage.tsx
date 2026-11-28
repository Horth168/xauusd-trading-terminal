import { providerLabel } from '../market/providers/labels';
import { dialog } from '../components/dialogs';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, BarChart2, BookOpen, Download, Eye, GitCompare, History, Info, Layers, Loader2, Play, Plus, RotateCcw, Save, Trash2, X } from 'lucide-react';
import { Button, Checkbox, DateField, Field, Modal, PageHeader, Segmented, Select, Skeleton, Stat, type SelectOption } from '../components/ui';
import { InputControl } from '../chart/IndicatorDialogs';
import { STRATEGIES } from '../backtest/strategies';
import { LIBRARY, LIBRARY_MAP, libraryConfig, libraryParams } from '../backtest/library';
import { DEFAULT_CONFIG, type BacktestConfig, type BacktestResult, type Stats, type Trade } from '../backtest/engine';
import { runBacktestInWorker, runComparisonInWorker, type CompareRow, type SplitResult } from '../backtest/client';
import type { SideStats } from '../backtest/analytics';
import { CurveChart, MonthlyBars, MultiCurve } from '../backtest/charts';
import { ComparisonPanel, OhlcLimitations, SidePanel, SplitPanel } from '../backtest/RobustnessPanel';
import { TradeReplay } from '../backtest/TradeReplay';
import { useScripts } from '../indicators/registry';
import { useAiConfig } from '../ai/client';
import { ValidationPanel } from '../backtest/ValidationPanel';
import type { ValidationResult } from '../backtest/client';
import { defaultParams } from '../indicators/builtins';
import { feed, useFeed } from '../market/feed';
import type { Bar } from '../market/types';
import { TIMEFRAMES, getTimeframe } from '../market/timeframes';
import { useSettings } from '../store/settings';
import { useChartMarks } from '../store/chartMarks';
import { removeDoc, saveDoc, useCollection, type BaseDoc } from '../lib/db';
import { fmtDate, fmtDateTime, fromLocalInput, toLocalInput } from '../lib/time';
import { downloadText, num, pct, pnlClass, signedUsd, toCsv, usd } from '../lib/format';

export interface SavedBacktest extends BaseDoc {
  name: string;
  strategy: { type: string; params: Record<string, any>; name: string };
  tf: string;
  from: number;
  to: number;
  source: string;
  config: BacktestConfig;
  stats: Stats;
  monthly: BacktestResult['monthly'];
  curve: { time: number; equity: number; balance: number }[];
  trades: Trade[];
  barsCount: number;
  split?: SplitResult | null;
  splitRatio?: number;
}

type RunResult = BacktestResult & {
  source: string; barsCount: number; firstBar: number; lastBar: number;
  validation?: ValidationResult | null; split?: SplitResult | null; sides?: { long: SideStats; short: SideStats };
  strategyName: string; tf: string; splitRatio: number;
};

interface SessionRun { key: number; name: string; tf: string; from: number; to: number; stats: Stats; result: RunResult; cfg: BacktestConfig; stratType: string; params: Record<string, any> }

const DAY = 86400;
const nowSec = () => Math.floor(Date.now() / 1000);

export default function BacktestPage() {
  const nav = useNavigate();
  const [search, setSearch] = useSearchParams();
  const tz = useSettings((s) => s.timezone);
  const contractSize = useSettings((s) => s.contractSize);
  const source = useFeed((s) => s.source);
  const scripts = useScripts((s) => s.scripts);
  const saved = useCollection<SavedBacktest>('backtests');

  const [tf, setTf] = useState('M15');
  const [from, setFrom] = useState(() => nowSec() - 90 * DAY);
  const [to, setTo] = useState(() => nowSec());
  const [stratType, setStratType] = useState(LIBRARY[0].id);
  const [params, setParams] = useState<Record<string, any>>(() => libraryParams(LIBRARY[0].id));
  const [cfg, setCfg] = useState<BacktestConfig>(() => libraryConfig(LIBRARY[0].id, { ...DEFAULT_CONFIG, contractSize: contractSize || 100 }));
  const [splitRatio, setSplitRatio] = useState(0.7);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const [bars, setBars] = useState<Bar[] | null>(null);
  const [validate, setValidate] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [sort, setSort] = useState<{ key: keyof Trade; dir: 1 | -1 }>({ key: 'id', dir: 1 });
  const [autoRun, setAutoRun] = useState(false);
  const [cmp, setCmp] = useState<{ rows: CompareRow[]; tf: string; from: number; to: number; bars: number; ratio: number } | null>(null);
  const [cmpProgress, setCmpProgress] = useState<string | null>(null);
  const [sessionRuns, setSessionRuns] = useState<SessionRun[]>([]);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const barsCache = useRef<{ key: string; bars: Bar[]; source: string } | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  const strategyOptions = useMemo(() => [
    ...STRATEGIES.filter((s) => LIBRARY_MAP.has(s.id)).map((s) => ({ id: s.id, name: s.name, inputs: s.inputs, code: undefined as string | undefined, group: 'library' })),
    // AI analyst strategies: exactly the deterministic rules used for live signals.
    { id: 'ai:all', name: 'AI Analyst — all enabled AI strategies', inputs: [] as any[], code: undefined, group: 'ai' },
    { id: 'ai:ema_stoch_cci', name: 'AI: EMA + Stochastic + CCI', inputs: [] as any[], code: undefined, group: 'ai' },
    { id: 'ai:smc', name: 'AI: Smart Money Concepts', inputs: [] as any[], code: undefined, group: 'ai' },
    { id: 'ai:mtf_trend', name: 'AI: Multi-Timeframe Trend', inputs: [] as any[], code: undefined, group: 'ai' },
    ...STRATEGIES.filter((s) => !LIBRARY_MAP.has(s.id)).map((s) => ({ id: s.id, name: s.name, inputs: s.inputs, code: undefined as string | undefined, group: 'other' })),
    { id: 'supertrend', name: 'Supertrend indicator signals', inputs: [{ id: 'length', label: 'ATR length', type: 'int' as const, default: 10 }, { id: 'mult', label: 'Factor', type: 'float' as const, default: 3 }], code: undefined, group: 'other' },
    ...scripts.map((s) => ({ id: `custom:${s.id}`, name: `${s.name} (my ${s.kind})`, inputs: s.inputs, code: s.code, group: 'mine' })),
  ], [scripts]);
  const strategySelectOptions = useMemo<SelectOption<string>[]>(() => {
    const groups = { library: `Strategy library (${LIBRARY.length})`, ai: 'AI analyst', other: 'Other built-in', mine: 'My scripts' } as const;
    return (Object.keys(groups) as (keyof typeof groups)[]).flatMap((g) => strategyOptions.filter((s) => s.group === g).map((s) => ({
      value: s.id, label: s.name, group: groups[g], hint: LIBRARY_MAP.get(s.id)?.category,
    })));
  }, [strategyOptions]);
  const strat = strategyOptions.find((s) => s.id === stratType) ?? strategyOptions[0];
  const lib = LIBRARY_MAP.get(strat.id);

  const c = (patch: Partial<BacktestConfig>) => setCfg((x) => ({ ...x, ...patch }));

  /** Select a strategy; library strategies also load their stop/target defaults (and optionally TF + period). */
  const pickStrategy = (id: string, withTfAndPeriod = false) => {
    const s = strategyOptions.find((x) => x.id === id);
    setStratType(id);
    setParams(s ? defaultParams(s) : {});
    const m = LIBRARY_MAP.get(id);
    if (m) {
      setCfg((x) => libraryConfig(id, x));
      if (withTfAndPeriod) { setTf(m.defaults.tf); setTo(nowSec()); setFrom(nowSec() - m.defaults.days * DAY); }
    }
    // AI strategies supply their own structural stop; TP1/TP2 = 2R/3R with half closed at each.
    if (id.startsWith('ai:')) { setCfg((x) => ({ ...x, sl: { ...x.sl, mode: 'signal' }, tp: { ...x.tp, mode: 'rr', levels: [{ value: 2, closePct: 50 }, { value: 3, closePct: 50 }] }, exitOnSignal: false })); setTf((t) => (t === 'M15' ? t : 'M5')); }
  };

  // Deep link from the Strategy Library: /backtest?strategy=<id>&run=1
  const qStrategy = search.get('strategy'), qRun = search.get('run');
  useEffect(() => {
    if (!qStrategy) return;
    if (!strategyOptions.some((s) => s.id === qStrategy)) {
      if (!qStrategy.startsWith('custom:')) setError(`Unknown strategy "${qStrategy}". Pick one from the list.`);
      return;
    }
    pickStrategy(qStrategy, true);
    setResult(null); setError(null);
    if (qRun === '1') setAutoRun(true);
    const next = new URLSearchParams(search);
    next.delete('run');
    setSearch(next, { replace: true });
  }, [qStrategy, qRun, strategyOptions.length]);

  /** Real candles for the chosen range; only fully CLOSED candles are kept. Re-used between runs of the same range. */
  const loadBars = async (): Promise<{ bars: Bar[]; source: string }> => {
    const key = `${source}|${tf}|${from}|${to}`;
    if (barsCache.current?.key === key) return barsCache.current;
    setProgress('Loading historical candles…');
    const r = await feed.range(tf, from, to, setProgress);
    const sec = getTimeframe(tf).seconds;
    const closed = r.bars.filter((b) => b.time + sec <= nowSec());
    barsCache.current = { key, bars: closed, source: r.source };
    return barsCache.current;
  };

  const run = async () => {
    setRunning(true); setError(null); setResult(null);
    try {
      if (!(to > from)) throw new Error('The end date must be after the start date.');
      const { bars: data, source: src } = await loadBars();
      if (data.length < 50) throw new Error(`Only ${data.length} closed ${tf} candles are available for this range — choose a longer range or another timeframe.`);
      const isAi = strat.id.startsWith('ai:');
      if (isAi && tf !== 'M5' && tf !== 'M15') throw new Error('AI strategies run on M5 or M15 (their entry timeframes).');
      const st = useAiConfig.getState();
      if (isAi && !st.loaded) await st.load();
      setProgress(isAi ? `AI analysis on ${data.length.toLocaleString()} candles (about ${Math.ceil(data.length / 4000)} s)…` : `Simulating ${data.length.toLocaleString()} candles…`);
      const r = await runBacktestInWorker(data, cfg, { type: strat.id, params }, strat.code, { aiConfig: { ...useAiConfig.getState().cfg, entryTf: tf as 'M5' | 'M15' }, validate, split: splitRatio });
      const full: RunResult = { ...r, source: src, barsCount: data.length, firstBar: data[0].time, lastBar: data[data.length - 1].time, strategyName: strat.name, tf, splitRatio };
      setBars(data);
      setResult(full);
      setSessionRuns((xs) => [{ key: Date.now(), name: strat.name, tf, from, to, stats: r.stats, result: full, cfg, stratType: strat.id, params }, ...xs].slice(0, 12));
      setTimeout(() => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    } catch (e: any) {
      setError(String(e?.message ?? e));
      setTimeout(() => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    } finally {
      setRunning(false); setProgress('');
    }
  };

  useEffect(() => {
    if (!autoRun || running) return;
    if (source) { setAutoRun(false); run(); return; }
    // give the feed a moment to connect, then run anyway so the real reason is shown
    const h = setTimeout(() => { setAutoRun(false); run(); }, 8000);
    return () => clearTimeout(h);
  }, [autoRun, source]);

  const compareAll = async () => {
    setCmpProgress('Loading historical candles…'); setError(null);
    try {
      const { bars: data } = await loadBars();
      if (data.length < 50) throw new Error(`Only ${data.length} closed ${tf} candles are available for this range.`);
      const items = LIBRARY.map((m) => ({ id: m.id, name: m.name, type: m.id, params: libraryParams(m.id), config: libraryConfig(m.id, cfg) }));
      const rows = await runComparisonInWorker(data, items, splitRatio, (d, n, name) => setCmpProgress(`Testing ${name} (${d + 1}/${n})…`));
      setCmp({ rows, tf, from: data[0].time, to: data[data.length - 1].time, bars: data.length, ratio: splitRatio });
    } catch (e: any) {
      setError(String(e?.message ?? e));
    } finally {
      setCmpProgress(null);
    }
  };

  const marksFor = (r: RunResult) => r.trades.map((t) => ({ id: t.id, side: t.side, entryTime: t.entryTime, entryPrice: t.entryPrice, exitTime: t.exitTime, exitPrice: t.exitPrice, sl: t.initialSl, tp: t.tps[0] ?? 0, pnl: t.pnl }));
  const showOnChart = (focus?: Trade) => {
    if (!result) return;
    const marks = marksFor(result);
    useChartMarks.getState().set({ label: result.strategyName, tf: result.tf, trades: marks, focus: focus ? marks.find((m) => m.id === focus.id) ?? null : null });
    const s = useSettings.getState();
    s.updateChart(s.activeChart, { tf: result.tf });
    nav('/chart');
  };

  const save = async () => {
    if (!result) return;
    const name = await dialog.prompt({ title: 'Save backtest', label: 'Name', defaultValue: `${result.strategyName} ${result.tf} ${fmtDate(result.firstBar, tz)}–${fmtDate(result.lastBar, tz)}`, confirmLabel: 'Save' });
    if (!name) return;
    await saveDoc<SavedBacktest>('backtests', {
      name, strategy: { type: strat.id, params, name: result.strategyName }, tf: result.tf, from, to, source: result.source, config: cfg, stats: sanitize(result.stats), monthly: result.monthly,
      curve: thin(result.curve, 400), trades: result.trades.slice(0, 2000).map((t) => ({ ...t, fills: t.fills.slice(0, 6) })), barsCount: result.barsCount,
      split: result.split ? { inSample: { ...result.split.inSample, stats: sanitize(result.split.inSample.stats) }, outSample: { ...result.split.outSample, stats: sanitize(result.split.outSample.stats) } } : null,
      splitRatio: result.splitRatio,
    });
  };

  const exportCsv = () => {
    if (!result) return;
    downloadText(`backtest-${strat.id.replace(/[^a-z0-9_-]/gi, '_')}-${result.tf}.csv`, toCsv(result.trades.map((t) => ({
      id: t.id, side: t.side, signal_time: iso(t.signalTime), entry_time: iso(t.entryTime), entry_price: t.entryPrice.toFixed(2), lots: t.lots,
      stop_loss: Number.isFinite(t.initialSl) ? t.initialSl.toFixed(2) : '', take_profits: t.tps.map((x) => x.toFixed(2)).join(' '), exit_time: iso(t.exitTime),
      exit_price: t.exitPrice.toFixed(2), exit_reason: t.fills.map((f) => f.reason).join('+') || t.exitReason, gross_pnl: t.grossPnl.toFixed(2), commission: t.commission.toFixed(2), net_pnl: t.pnl.toFixed(2),
      r_multiple: Number.isFinite(t.rMultiple) ? t.rMultiple.toFixed(2) : '', bars: t.bars, mfe: t.mfe.toFixed(2), mae: t.mae.toFixed(2), balance_after: t.balanceAfter.toFixed(2),
    }))));
  };

  const doSave = async () => { setSaving(true); try { await save(); } finally { setSaving(false); } };
  const doExport = () => { setExporting(true); setTimeout(() => { try { exportCsv(); } finally { setExporting(false); } }, 30); };

  const sortedTrades = useMemo(() => {
    if (!result) return [];
    return [...result.trades].sort((a, b) => ((a[sort.key] as number) - (b[sort.key] as number)) * sort.dir);
  }, [result, sort]);

  const st = result?.stats;
  const range = (d: number) => { setTo(nowSec()); setFrom(nowSec() - d * DAY); };
  const curveRows = useMemo(() => (result ? thin(result.curve, 1200) : []), [result]);
  const noSource = !source;

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Strategy Tester" subtitle="Real historical candles · signals on candle close · fills on next candle open · analysis only, never places trades"
        actions={<>
          <button className="btn" onClick={() => nav('/strategies')}><BookOpen size={14} /> Library</button>
          <button className="btn" onClick={() => setCompareOpen(true)}><GitCompare size={14} /> Compare saved ({saved.items.length})</button>
        </>} />

      <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
        {/* Config */}
        <div className="card min-w-0 space-y-5 p-4 md:p-5 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto">
          <Section title="Strategy">
            <Select value={stratType} onChange={(v) => pickStrategy(v)} options={strategySelectOptions} label="Strategy" title="Choose strategy" />
            {lib && (
              <div className="card-gold mt-2 p-3 text-xs leading-relaxed text-ink-400">
                <p className="text-ink-300">{lib.description}</p>
                <p className="mt-1.5">Recommended <b className="text-ink-200">{lib.timeframe}</b> · SL {lib.stopLoss} · TP {lib.takeProfit}</p>
                <div className="mt-2 flex flex-wrap gap-1">
                  <button className="chip h-auto bg-white/[0.04] text-left" onClick={() => pickStrategy(lib.id, true)}><RotateCcw size={12} className="mr-1 inline shrink-0" /> Reset to defaults ({lib.defaults.tf}, {lib.defaults.days} d)</button>
                </div>
              </div>
            )}
            {strat.inputs.length > 0 && (
              <div className="mt-2 grid grid-cols-2 gap-2">
                {strat.inputs.map((d) => <Field key={d.id} label={d.label}><InputControl def={d} value={params[d.id] ?? d.default} onChange={(v) => setParams((p) => ({ ...p, [d.id]: v }))} /></Field>)}
              </div>
            )}
            <Field label="Direction" className="mt-2"><Segmented full value={cfg.direction} onChange={(v) => c({ direction: v })} options={[{ value: 'both', label: 'Long & Short' }, { value: 'long', label: 'Long only' }, { value: 'short', label: 'Short only' }]} /></Field>
            <Checkbox className="mt-2" checked={cfg.exitOnSignal} onChange={(v) => c({ exitOnSignal: v })} label="Exit on strategy exit/opposite signal" />
            <Checkbox checked={cfg.reverseOnOpposite} onChange={(v) => c({ reverseOnOpposite: v })} label="Reverse position on opposite signal" />
          </Section>

          <Section title="Market & period">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Symbol"><input className="input" value={`XAU/USD spot${source ? ` (${providerLabel(source)})` : ''}`} disabled /></Field>
              <Field label="Timeframe">
                <Select value={tf} onChange={setTf} options={TIMEFRAMES.map((t) => ({ value: t.id, label: t.id }))} title="Timeframe" />
              </Field>
              <Field label="Start date"><DateField label="Start date" value={toLocalInput(from, tz).slice(0, 10)} onChange={(v) => v && setFrom(fromLocalInput(`${v}T00:00`, tz))} /></Field>
              <Field label="End date"><DateField label="End date" value={toLocalInput(to, tz).slice(0, 10)} onChange={(v) => v && setTo(Math.min(nowSec(), fromLocalInput(`${v}T23:59`, tz)))} /></Field>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">{[[30, '1M'], [90, '3M'], [180, '6M'], [365, '1Y'], [730, '2Y']].map(([d, l]) => <button key={l} className="chip" onClick={() => range(d as number)}>{l}</button>)}</div>
            {lib && tf !== lib.defaults.tf && <p className="mt-1 text-[11px] text-ink-400">Library default timeframe for this strategy is {lib.defaults.tf}.</p>}
          </Section>

          <Section title="Account & costs">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Initial balance ($)"><Num v={cfg.initialBalance} on={(v) => c({ initialBalance: v })} /></Field>
              <Field label="Leverage (1:x)"><Num v={cfg.leverage} on={(v) => c({ leverage: v })} /></Field>
              <Field label="Sizing">
                <Select value={cfg.sizing.mode} onChange={(v) => c({ sizing: v === 'fixed' ? { mode: 'fixed', lots: 0.1 } : { mode: 'risk', riskPct: 1 } })} title="Position sizing"
                  options={[{ value: 'risk', label: '% risk per trade' }, { value: 'fixed', label: 'Fixed lot' }]} />
              </Field>
              {cfg.sizing.mode === 'fixed'
                ? <Field label="Lots"><Num v={cfg.sizing.lots} step={0.01} on={(v) => c({ sizing: { mode: 'fixed', lots: v } })} /></Field>
                : <Field label="Risk %"><Num v={cfg.sizing.riskPct} step={0.1} on={(v) => c({ sizing: { mode: 'risk', riskPct: v } })} /></Field>}
              <Field label="Spread ($)" hint="Your assumption — spot data has no bid/ask"><Num v={cfg.spread} step={0.01} on={(v) => c({ spread: v })} /></Field>
              <Field label="Slippage ($)" hint="Per market/stop fill"><Num v={cfg.slippage} step={0.01} on={(v) => c({ slippage: v })} /></Field>
              <Field label="Commission $/lot" hint="Round turn"><Num v={cfg.commissionPerLot} step={0.5} on={(v) => c({ commissionPerLot: v })} /></Field>
              <Field label="Contract (oz/lot)" hint="Standard: 100"><Num v={cfg.contractSize} on={(v) => c({ contractSize: v })} /></Field>
            </div>
          </Section>

          <Section title="Stop loss">
            <div className="grid grid-cols-2 gap-2">
              <div className={cfg.sl.mode === 'atr' || cfg.sl.mode === 'points' ? 'min-w-0' : 'col-span-2 min-w-0'}>
                <Select<BacktestConfig['sl']['mode']> value={cfg.sl.mode} onChange={(v) => c({ sl: { ...cfg.sl, mode: v } })} label="Stop-loss method" title="Stop-loss method"
                  options={[{ value: 'atr', label: 'ATR multiple' }, { value: 'points', label: 'Fixed $ distance' }, { value: 'signal', label: 'From strategy (structural)' }, { value: 'none', label: 'None' }]} />
              </div>
              {(cfg.sl.mode === 'atr' || cfg.sl.mode === 'points') && <Num v={cfg.sl.value} step={0.1} on={(v) => c({ sl: { ...cfg.sl, value: v } })} />}
            </div>
            {cfg.sl.mode === 'signal' && !strat.id.startsWith('ai:') && !strat.code && !['supertrend_follow', 'donchian_breakout', 'smc_bos_fvg', 'liquidity_sweep'].includes(strat.id) && <p className="mt-1.5 text-xs leading-snug text-gold-300">This strategy does not define a structural stop — its signals will be skipped. Choose ATR or fixed distance.</p>}
          </Section>

          <Section title="Take profit">
            <Select<BacktestConfig['tp']['mode']> value={cfg.tp.mode} onChange={(v) => c({ tp: { ...cfg.tp, mode: v } })} label="Take-profit method" title="Take-profit method"
              options={[{ value: 'rr', label: 'Risk:Reward multiple' }, { value: 'atr', label: 'ATR multiple' }, { value: 'points', label: 'Fixed $ distance' }, { value: 'signal', label: 'From strategy' }, { value: 'none', label: 'None (exit on signal)' }]} />
            {['rr', 'atr', 'points'].includes(cfg.tp.mode) && (
              <div className="mt-2 space-y-1">
                {cfg.tp.levels.map((lv, i) => (
                  <div key={i} className="flex min-w-0 items-center gap-1.5 text-xs">
                    <span className="w-8 shrink-0 text-ink-400">TP{i + 1}</span>
                    <Num v={lv.value} step={0.1} on={(v) => c({ tp: { ...cfg.tp, levels: cfg.tp.levels.map((x, k) => (k === i ? { ...x, value: v } : x)) } })} />
                    <span className="text-ink-400">close</span>
                    <Num v={lv.closePct} step={5} on={(v) => c({ tp: { ...cfg.tp, levels: cfg.tp.levels.map((x, k) => (k === i ? { ...x, closePct: v } : x)) } })} />
                    <span className="text-ink-400">%</span>
                    {cfg.tp.levels.length > 1 && <button className="btn-icon" aria-label="Remove level" onClick={() => c({ tp: { ...cfg.tp, levels: cfg.tp.levels.filter((_, k) => k !== i) } })}><X size={12} /></button>}
                  </div>
                ))}
                {cfg.tp.levels.length < 4 && <button className="chip" onClick={() => c({ tp: { ...cfg.tp, levels: [...cfg.tp.levels.map((l) => ({ ...l, closePct: 50 })), { value: (cfg.tp.levels.at(-1)?.value ?? 1) + 1, closePct: 50 }] } })}><Plus size={12} className="inline" /> add level</button>}
                <p className="text-[11px] text-ink-400">The last level closes whatever remains.</p>
              </div>
            )}
          </Section>

          <Section title="Trade management">
            <Checkbox checked={cfg.breakeven.enabled} onChange={(v) => c({ breakeven: { ...cfg.breakeven, enabled: v } })} label="Move SL to break-even" />
            {cfg.breakeven.enabled && (
              <div className="mt-1 grid grid-cols-2 gap-2">
                <Field label="Trigger at R"><Num v={cfg.breakeven.triggerR} step={0.1} on={(v) => c({ breakeven: { ...cfg.breakeven, triggerR: v } })} /></Field>
                <Field label="Offset ($)"><Num v={cfg.breakeven.offset} step={0.05} on={(v) => c({ breakeven: { ...cfg.breakeven, offset: v } })} /></Field>
              </div>
            )}
            <Checkbox className="mt-1" checked={cfg.trailing.enabled} onChange={(v) => c({ trailing: { ...cfg.trailing, enabled: v } })} label="Trailing stop (updated at candle close)" />
            {cfg.trailing.enabled && (
              <div className="mt-1 grid grid-cols-3 gap-2">
                <Field label="Mode"><Select<'atr' | 'points'> value={cfg.trailing.mode} onChange={(v) => c({ trailing: { ...cfg.trailing, mode: v } })} title="Trailing mode" options={[{ value: 'atr', label: 'ATR×' }, { value: 'points', label: '$' }]} /></Field>
                <Field label="Distance"><Num v={cfg.trailing.distance} step={0.1} on={(v) => c({ trailing: { ...cfg.trailing, distance: v } })} /></Field>
                <Field label="Start at R"><Num v={cfg.trailing.activateR} step={0.1} on={(v) => c({ trailing: { ...cfg.trailing, activateR: v } })} /></Field>
              </div>
            )}
            <Field label="Intrabar assumption (SL & TP in same candle)" className="mt-2">
              <Select<BacktestConfig['intrabar']> value={cfg.intrabar} onChange={(v) => c({ intrabar: v })} title="Intrabar assumption"
                options={[{ value: 'pessimistic', label: 'Conservative — stop loss first (default)' }, { value: 'ohlc', label: 'OHLC path — O→L→H→C if bullish candle' }, { value: 'optimistic', label: 'Optimistic — target first' }]} />
            </Field>
          </Section>

          <Section title="Robustness">
            <Field label={`In-sample / out-of-sample split: ${Math.round(splitRatio * 100)} / ${Math.round((1 - splitRatio) * 100)}`}>
              <input type="range" min={50} max={90} step={5} value={Math.round(splitRatio * 100)} onChange={(e) => setSplitRatio(Number(e.target.value) / 100)} className="w-full accent-gold-500" />
            </Field>
            <Checkbox className="card-quiet mt-2 px-3 py-2.5" checked={validate} onChange={setValidate} label={<b className="text-ink-100">Extra checks</b>}
              hint="Walk-forward windows, Monte Carlo resampling, automated look-ahead check and overfitting warnings." />
          </Section>

          {strat.id.startsWith('ai:') && <p className="text-xs leading-snug text-ink-400">AI strategies use your AI settings (Settings → AI analyst) and the same rules as live signals. Stop = strategy's structural stop; TP1/TP2 = 2R/3R.</p>}
          <div className="space-y-2">
            <Button variant="gold" className="!h-auto min-h-[48px] w-full whitespace-normal py-2.5 text-center md:min-h-[42px]" onClick={run} loading={running} disabled={!!cmpProgress}>
              {running ? <span className="min-w-0">{progress || 'Running…'}</span> : <><Play size={15} className="shrink-0" /> {result ? 'Re-run backtest' : 'Run backtest'}</>}
            </Button>
            <Button className="!h-auto min-h-[44px] w-full whitespace-normal py-2 text-center md:min-h-[38px]" onClick={compareAll} loading={!!cmpProgress} disabled={running}>
              {cmpProgress ? <span className="min-w-0">{cmpProgress}</span> : <><Layers size={14} className="shrink-0" /> Compare all {LIBRARY.length} library strategies</>}
            </Button>
          </div>
          {autoRun && noSource && <p className="flex items-center gap-2 text-xs text-ink-400"><span className="spinner !h-3 !w-3" />Waiting for the market-data connection…</p>}
          {noSource && !autoRun && <p className="text-xs leading-snug text-down">No candle source connected. Configure Twelve Data (free key) or Pyth in Settings → Market data.</p>}
        </div>

        {/* Results */}
        <div ref={resultsRef} className="min-w-0 scroll-mt-4 space-y-4">
          {error && (
            <div className="card flex flex-wrap items-start gap-3 border-down/40 p-4 text-sm text-down">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <div className="min-w-0 flex-1"><div className="font-semibold">Backtest could not run</div><div className="mt-0.5 break-words text-ink-300">{error}</div></div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={run} loading={running}>{!running && <RotateCcw size={14} />} Retry</Button>
                {noSource && <button className="btn" onClick={() => nav('/settings')}>Settings</button>}
              </div>
            </div>
          )}
          {!result && !error && !running && !cmp && (
            <div className="card p-4 text-sm text-ink-300 md:p-6">
              <h3 className="mb-2 flex items-center gap-2 font-semibold text-ink-100"><Info size={16} className="text-gold-400" /> How this tester works</h3>
              <ul className="list-disc space-y-1.5 pl-5 leading-relaxed text-ink-400">
                <li>Uses real OHLC candles from your active feed ({source ? `${providerLabel(source)} spot XAU/USD — can differ from your broker's CFD prices` : 'none connected'}). Nothing is simulated or randomised. Free data plans download in pages with pauses; candles are cached on this device.</li>
                <li>Signals are computed on the candle close with causal indicators; orders fill at the next candle's open. Only closed candles are used — no look-ahead, no repainting.</li>
                <li>Pick a strategy from the library (or open one from the Strategy Library page) and press Run.</li>
              </ul>
            </div>
          )}
          {running && !result && (
            <div className="card space-y-3 p-4 md:p-6" aria-busy="true">
              <div className="flex items-center gap-3 text-sm text-ink-300"><Loader2 size={18} className="shrink-0 animate-spin text-gold-400" /> <span className="min-w-0">{progress || 'Running…'}</span></div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-20 rounded-2xl" />)}</div>
              <Skeleton className="h-48 rounded-2xl" />
            </div>
          )}
          {result && st && (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs text-ink-400">
                <span className="max-w-full rounded-lg bg-ink-800 px-2 py-1 font-medium text-ink-100">{result.strategyName}</span>
                <span className="max-w-full rounded-lg bg-ink-800 px-2 py-1">Data: {providerLabel(result.source)} (spot)</span>
                <span className="max-w-full rounded-lg bg-ink-800 px-2 py-1">{result.barsCount.toLocaleString()} {result.tf} candles · {fmtDate(result.firstBar, tz)} → {fmtDate(result.lastBar, tz)}</span>
                <span className="max-w-full rounded-lg bg-ink-800 px-2 py-1">Spread {usd(cfg.spread)} · slip {usd(cfg.slippage)} · comm {usd(cfg.commissionPerLot)}/lot</span>
                <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
                  <button className="btn" onClick={() => showOnChart()} disabled={!result.trades.length}><Eye size={14} /> Show on chart</button>
                  <Button onClick={doExport} loading={exporting} disabled={!result.trades.length}>{!exporting && <Download size={14} />} CSV</Button>
                  <Button variant="gold" onClick={doSave} loading={saving}>{!saving && <Save size={14} />} Save</Button>
                </div>
              </div>
              {[...result.warnings, ...(result.skipped.length ? [`${result.skipped.length} signals skipped (e.g. "${result.skipped[0].reason}")`] : []), ...(st.totalTrades > 0 && st.totalTrades < 30 ? [`Only ${st.totalTrades} trades — statistically weak. Test a longer period before drawing conclusions.`] : [])].map((w) => (
                <div key={w} className="flex items-start gap-2 rounded-xl border border-gold-600/30 bg-gold-500/5 px-3 py-2 text-xs leading-snug text-gold-300"><AlertTriangle size={14} className="mt-px shrink-0" /><span className="min-w-0 break-words">{w}</span></div>
              ))}
              <StatsGrid st={st} initial={cfg.initialBalance} />
              {result.split && <SplitPanel split={result.split} tz={tz} ratio={result.splitRatio} />}
              {result.validation && <ValidationPanel v={result.validation} initial={cfg.initialBalance} tz={tz} />}
              <div className="grid gap-4 xl:grid-cols-2">
                <div className="card min-w-0 p-3 md:p-4">
                  <h3 className="mb-2 text-sm font-semibold text-ink-100">Equity curve <span className="font-normal text-ink-400">(incl. open trades, marked at close)</span></h3>
                  <CurveChart kind="equity" data={curveRows.map((p) => ({ label: fmtDate(p.time, tz), value: p.equity }))} />
                </div>
                <div className="card min-w-0 p-3 md:p-4">
                  <h3 className="mb-2 text-sm font-semibold text-ink-100">Balance curve <span className="font-normal text-ink-400">(closed trades)</span></h3>
                  <CurveChart kind="balance" data={curveRows.map((p) => ({ label: fmtDate(p.time, tz), value: p.balance }))} />
                </div>
              </div>
              <div className="grid gap-4 xl:grid-cols-2">
                <div className="card min-w-0 p-3 md:p-4">
                  <h3 className="mb-2 text-sm font-semibold text-ink-100">Monthly performance</h3>
                  {result.monthly.length ? <MonthlyBars data={result.monthly.map((m) => ({ label: m.month, pnl: m.pnl }))} /> : <p className="text-xs text-ink-400">No closed trades.</p>}
                </div>
                <div className="card max-h-[300px] min-w-0 overflow-auto overscroll-contain">
                  <table className="table-x text-xs">
                    <thead><tr><th>Month</th><th>Trades</th><th>Win %</th><th>P&L</th><th>Return</th></tr></thead>
                    <tbody>{result.monthly.map((m) => <tr key={m.month}><td>{m.month}</td><td>{m.trades}</td><td>{pct(m.winRate)}</td><td className={`num ${pnlClass(m.pnl)}`}>{signedUsd(m.pnl)}</td><td className={`num ${pnlClass(m.pnl)}`}>{pct(m.returnPct, 2)}</td></tr>)}</tbody>
                  </table>
                </div>
              </div>
              {result.sides && <SidePanel sides={result.sides} />}
              <TradeReplay bars={bars} trades={result.trades} tz={tz} onInspect={(t) => showOnChart(t)} />
              <div className="card overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2.5 md:px-4"><h3 className="text-sm font-semibold text-ink-100">Trade history ({result.trades.length})</h3><span className="text-[11px] leading-snug text-ink-400">tap a column to sort · eye = inspect on main chart</span></div>
                <div className="max-h-[480px] overflow-auto overscroll-contain">
                  <table className="table-x font-mono text-xs">
                    <thead><tr>
                      {([['id', '#'], ['entryTime', 'Entry'], ['entryPrice', 'Price'], ['lots', 'Lots'], ['initialSl', 'SL'], ['exitTime', 'Exit'], ['exitPrice', 'Exit px'], ['commission', 'Comm.'], ['pnl', 'Net P&L'], ['rMultiple', 'R'], ['bars', 'Bars']] as [keyof Trade, string][]).map(([k, l]) => (
                        <th key={k} className="cursor-pointer hover:text-gold-300" onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (-s.dir as 1 | -1) : 1 }))}>{l}{sort.key === k ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</th>
                      ))}
                      <th>Side</th><th>Reason</th><th />
                    </tr></thead>
                    <tbody>
                      {sortedTrades.map((t) => (
                        <tr key={t.id}>
                          <td>{t.id}</td><td>{fmtDateTime(t.entryTime, tz)}</td><td>{num(t.entryPrice)}</td><td>{t.lots.toFixed(2)}</td>
                          <td>{Number.isFinite(t.initialSl) ? num(t.initialSl) : '—'}</td><td>{fmtDateTime(t.exitTime, tz)}</td><td>{num(t.exitPrice)}</td><td>{usd(t.commission)}</td>
                          <td className={pnlClass(t.pnl)}>{signedUsd(t.pnl)}</td><td className={pnlClass(t.rMultiple)}>{Number.isFinite(t.rMultiple) ? t.rMultiple.toFixed(2) : '—'}</td><td>{t.bars}</td>
                          <td className={t.side === 'long' ? 'text-up' : 'text-down'}>{t.side}</td><td>{t.fills.map((f) => f.reason).join('+')}</td>
                          <td className="!py-1"><button className="btn-icon" title="Inspect on chart" aria-label="Inspect on chart" onClick={() => showOnChart(t)}><Eye size={13} /></button></td>
                        </tr>
                      ))}
                      {!sortedTrades.length && <tr><td colSpan={14} className="py-6 text-center text-ink-400">No trades in this period.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {cmp && <ComparisonPanel rows={cmp.rows} meta={{ tf: cmp.tf, from: cmp.from, to: cmp.to, bars: cmp.bars, tz, ratio: cmp.ratio }} onOpen={(id) => { pickStrategy(id); setAutoRun(true); }} />}

          {(result || cmp) && <OhlcLimitations />}

          {sessionRuns.length > 0 && (
            <div className="card overflow-hidden">
              <h3 className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2.5 text-sm font-semibold text-ink-100 md:px-4"><History size={14} className="shrink-0 text-gold-400" /> This session&apos;s runs <span className="text-xs font-normal text-ink-400">(not saved — use Save to keep one)</span></h3>
              <div className="max-h-60 overflow-auto overscroll-contain">
                <table className="table-x text-xs">
                  <thead><tr><th>Strategy</th><th>TF</th><th>Period</th><th>Trades</th><th>PF</th><th>Net</th><th>Max DD</th><th /></tr></thead>
                  <tbody>{sessionRuns.map((r) => (
                    <tr key={r.key}>
                      <td className="max-w-[200px] truncate" title={r.name}>{r.name}</td><td>{r.tf}</td><td className="text-ink-400">{fmtDate(r.from, tz)} → {fmtDate(r.to, tz)}</td><td>{r.stats.totalTrades}</td>
                      <td>{Number.isFinite(r.stats.profitFactor) ? num(r.stats.profitFactor) : '∞'}</td><td className={pnlClass(r.stats.netProfit)}>{signedUsd(r.stats.netProfit)}</td><td>{pct(r.stats.maxDrawdownPct)}</td>
                      <td className="!py-1"><button className="btn-icon" title="Show this result" aria-label="Show this result" onClick={() => { setStratType(r.stratType); setParams(r.params); setCfg(r.cfg); setTf(r.tf); setFrom(r.from); setTo(r.to); setResult(r.result); setBars(barsCache.current?.key.endsWith(`|${r.tf}|${r.from}|${r.to}`) ? barsCache.current.bars : null); }}><BarChart2 size={13} /></button></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </div>
          )}

          {saved.items.length > 0 && (
            <div className="card overflow-hidden">
              <h3 className="flex items-center gap-2 px-3 py-2.5 text-sm font-semibold text-ink-100 md:px-4"><Save size={14} className="shrink-0 text-gold-400" /> Backtest history (saved)</h3>
              <div className="max-h-72 overflow-auto overscroll-contain">
                <table className="table-x text-xs">
                  <thead><tr><th>Name</th><th>TF</th><th>Trades</th><th>Win %</th><th>Net</th><th>PF</th><th>Max DD</th><th>Data</th><th /></tr></thead>
                  <tbody>{[...saved.items].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)).map((b) => (
                    <tr key={b.id}>
                      <td className="max-w-[240px] truncate" title={b.name}>{b.name}</td><td>{b.tf}</td><td>{b.stats.totalTrades}</td><td>{pct(b.stats.winRate)}</td>
                      <td className={pnlClass(b.stats.netProfit)}>{signedUsd(b.stats.netProfit)}</td><td>{num(b.stats.profitFactor)}</td><td>{pct(b.stats.maxDrawdownPct)}</td><td>{b.source}</td>
                      <td className="!py-1"><div className="flex gap-1">
                        <button className="btn-icon" title="Load result" aria-label="Load result" onClick={() => {
                          setTf(b.tf); setFrom(b.from); setTo(b.to); setCfg(b.config); setStratType(b.strategy.type); setParams(b.strategy.params); setBars(null);
                          setResult({ trades: b.trades, curve: b.curve, stats: b.stats, monthly: b.monthly, skipped: [], warnings: ['Loaded from saved result (trade list may be truncated to 2,000). Re-run to replay trades on candles.'], source: b.source, barsCount: b.barsCount, firstBar: b.from, lastBar: b.to, split: b.split ?? null, strategyName: b.strategy.name, tf: b.tf, splitRatio: b.splitRatio ?? 0.7 });
                        }}><BarChart2 size={13} /></button>
                        <button className="btn-icon hover:text-down" title="Delete" aria-label="Delete" onClick={async () => { if (await dialog.confirm({ title: 'Delete backtest?', message: `"${b.name}" will be deleted.`, danger: true })) removeDoc('backtests', b.id); }}><Trash2 size={13} /></button>
                      </div></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
      <CompareDialog open={compareOpen} onClose={() => setCompareOpen(false)} items={saved.items} />
    </div>
  );
}

function StatsGrid({ st, initial }: { st: Stats; initial: number }) {
  return (
    <div className="stagger grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
      <Stat label="Net profit" value={signedUsd(st.netProfit)} sub={pct(st.returnPct, 2)} tone={st.netProfit >= 0 ? 'up' : 'down'} />
      <Stat label="Total trades" value={st.totalTrades} sub={`${st.longTrades} long · ${st.shortTrades} short`} />
      <Stat label="Win rate" value={pct(st.winRate)} sub={`${st.wins} W · ${st.losses} L${st.breakeven ? ` · ${st.breakeven} BE` : ''}`} />
      <Stat label="Profit factor" value={Number.isFinite(st.profitFactor) ? num(st.profitFactor) : '∞'} />
      <Stat label="Max drawdown" value={usd(st.maxDrawdown)} sub={pct(st.maxDrawdownPct, 2) + ' of equity peak'} tone="down" />
      <Stat label="Final balance" value={usd(st.finalBalance)} sub={`from ${usd(initial)}`} tone="gold" />
      <Stat label="Gross profit" value={usd(st.grossProfit)} tone="up" />
      <Stat label="Gross loss" value={usd(-st.grossLoss)} tone="down" />
      <Stat label="Avg win" value={usd(st.avgWin)} tone="up" />
      <Stat label="Avg loss" value={usd(-st.avgLoss)} tone="down" />
      <Stat label="Avg R" value={Number.isFinite(st.avgR) ? num(st.avgR) : '—'} sub={`avg win / avg loss ${num(st.avgRR)}`} />
      <Stat label="Expected payoff" value={signedUsd(st.expectedPayoff)} sub="per trade" />
      <Stat label="Largest win" value={usd(st.largestWin)} tone="up" />
      <Stat label="Largest loss" value={usd(st.largestLoss)} tone="down" />
      <Stat label="Max consec. wins" value={st.maxConsecWins} />
      <Stat label="Max consec. losses" value={st.maxConsecLosses} />
      <Stat label="Commission" value={usd(st.commission)} />
      <Stat label="Recovery factor" value={num(st.recoveryFactor)} sub={`avg ${st.avgBars.toFixed(1)} candles/trade`} />
    </div>
  );
}

function CompareDialog({ open, onClose, items }: { open: boolean; onClose: () => void; items: SavedBacktest[] }) {
  const [sel, setSel] = useState<string[]>([]);
  const chosen = items.filter((i) => sel.includes(i.id));
  const curveData = useMemo(() => {
    // Normalise each equity curve to % return on its own initial balance, sampled on a shared index.
    const N = 200;
    return Array.from({ length: N }, (_, k) => {
      const row: Record<string, any> = { label: `${Math.round((k / (N - 1)) * 100)}%` };
      chosen.forEach((b) => {
        const p = b.curve[Math.floor((k / (N - 1)) * (b.curve.length - 1))];
        if (p) row[b.id] = ((p.equity - b.config.initialBalance) / b.config.initialBalance) * 100;
      });
      return row;
    });
  }, [chosen]);
  const rows: [string, (s: Stats) => string][] = [
    ['Trades', (s) => `${s.totalTrades}${s.totalTrades < 30 ? ' (weak)' : ''}`], ['Profit factor', (s) => num(s.profitFactor)], ['Max DD %', (s) => pct(s.maxDrawdownPct, 2)],
    ['Expected payoff', (s) => signedUsd(s.expectedPayoff)], ['Win rate', (s) => pct(s.winRate)], ['Avg win/loss', (s) => num(s.avgRR)],
    ['Max consec. losses', (s) => String(s.maxConsecLosses)], ['Recovery factor', (s) => num(s.recoveryFactor)], ['Net profit', (s) => signedUsd(s.netProfit)], ['Return', (s) => pct(s.returnPct, 2)],
  ];
  const best = (f: (s: Stats) => number, hi = true) => { if (!chosen.length) return null; const v = chosen.map((c) => f(c.stats)); const m = hi ? Math.max(...v) : Math.min(...v); return chosen[v.indexOf(m)]?.id; };
  // Highlights reward robustness metrics, not raw return.
  const winners: Record<string, string | null> = { 'Profit factor': best((s) => s.profitFactor), 'Max DD %': best((s) => s.maxDrawdownPct, false), 'Expected payoff': best((s) => s.expectedPayoff), 'Recovery factor': best((s) => s.recoveryFactor) };
  return (
    <Modal open={open} onClose={onClose} title="Compare saved backtests" wide>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {items.map((b) => <button key={b.id} className={`chip h-auto max-w-full text-left ${sel.includes(b.id) ? 'on' : 'bg-white/[0.04]'}`} onClick={() => setSel((s) => (s.includes(b.id) ? s.filter((x) => x !== b.id) : [...s, b.id]))}>{b.name}</button>)}
        {!items.length && <p className="text-sm text-ink-400">Save a few backtests first.</p>}
      </div>
      {chosen.length > 0 && (
        <>
          <MultiCurve data={curveData} series={chosen.map((b) => ({ key: b.id, name: b.name }))} />
          <p className="mb-3 text-[11px] leading-snug text-ink-400">Equity as % return, x-axis = share of each test's period (tests may cover different dates). Highlighted = best on that robustness metric; net profit is not highlighted on purpose.</p>
          <div className="-mx-5 overflow-x-auto px-5 sm:mx-0 sm:px-0">
            <table className="table-x text-xs">
              <thead><tr><th />{chosen.map((b) => <th key={b.id} className="max-w-[180px] !whitespace-normal">{b.name}<div className="font-normal text-ink-400">{b.tf} · {b.source}</div></th>)}</tr></thead>
              <tbody>{rows.map(([l, f]) => <tr key={l}><td className="text-ink-400">{l}</td>{chosen.map((b) => <td key={b.id} className={winners[l] === b.id ? 'font-semibold text-gold-300' : ''}>{f(b.stats)}</td>)}</tr>)}</tbody>
            </table>
          </div>
        </>
      )}
    </Modal>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="min-w-0"><h3 className="eyebrow mb-2 !text-gold-400">{title}</h3>{children}</div>;
}

function Num({ v, on, step = 1 }: { v: number; on: (v: number) => void; step?: number }) {
  return <input type="number" inputMode="decimal" className="input" value={Number.isFinite(v) ? v : ''} step={step} onChange={(e) => on(parseFloat(e.target.value || '0'))} />;
}

function thin<T>(arr: T[], max: number): T[] {
  if (arr.length <= max) return arr;
  const step = arr.length / max;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(arr[Math.floor(i * step)]);
  out.push(arr[arr.length - 1]);
  return out;
}

const iso = (s: number) => new Date(s * 1000).toISOString().replace('T', ' ').slice(0, 19);
function sanitize(s: Stats): Stats {
  return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Number.isFinite(v) ? v : v === Infinity ? 999999 : 0])) as unknown as Stats;
}
