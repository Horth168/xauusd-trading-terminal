import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Calculator, Check, NotebookPen } from 'lucide-react';
import { Field, Modal, Segmented } from './ui';
import { readAll, useCollection } from '../lib/db';
import { useSettings } from '../store/settings';
import { num, usd } from '../lib/format';
import { calcPosition, type PositionSide } from '../journal/position';
import { splitCashflows, type AccountBalance, type CashFlow, type JournalTrade } from '../journal/stats';
import { TradeForm } from '../journal/TradeForm';
import { displayStatus } from '../ai/signals';
import type { AnalysisReport, SignalRecord, TradePlan } from '../ai/types';

/* ------------------------------------------------------------------------------------------------
 * Position-size calculator (bottom sheet) + "Position size" / "Log this trade" actions for AI signals.
 * Analysis only: AUREX never places trades.
 * ---------------------------------------------------------------------------------------------- */

export interface CalcInitial { side?: PositionSide; entry?: number; sl?: number; tp1?: number; tp2?: number; tp3?: number }

const PREF_KEY = 'aurex.positionCalc';
const loadPrefs = (): { riskPct?: string; spread?: string; mode?: 'pct' | 'usd'; riskUsd?: string } => {
  try { return JSON.parse(localStorage.getItem(PREF_KEY) ?? '{}'); } catch { return {}; }
};
const savePrefs = (p: object) => { try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch { /* private mode */ } };

const parse = (v: string): number | null => {
  const t = v.trim().replace(',', '.');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
};
const str = (v: number | undefined | null) => (v != null && Number.isFinite(v) ? String(v) : '');

function NumInput({ value, onChange, placeholder, className = '', ariaLabel }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string; ariaLabel?: string }) {
  return (
    <input className={`input num h-12 min-h-[48px] text-base md:h-11 ${className}`} inputMode="decimal" autoComplete="off" enterKeyHint="next"
      value={value} placeholder={placeholder} aria-label={ariaLabel} onChange={(e) => onChange(e.target.value)} />
  );
}

function CalcBody({ initial, onResult }: { initial?: CalcInitial; onResult?: (lots: number | null) => void }) {
  const defaultContract = useSettings((s) => s.contractSize);
  const cash = useCollection<CashFlow | AccountBalance>('cashflows');
  const docBalance = useMemo(() => {
    const b = splitCashflows(cash.items).balance;
    return b && Number.isFinite(b.amount) && b.amount > 0 ? b.amount : null;
  }, [cash.items]);
  const prefs = useRef(loadPrefs()).current;

  const [side, setSide] = useState<PositionSide>(initial?.side ?? 'buy');
  const [balance, setBalance] = useState('');
  const balanceTouched = useRef(false);
  const [mode, setMode] = useState<'pct' | 'usd'>(prefs.mode ?? 'pct');
  const [riskPct, setRiskPct] = useState(prefs.riskPct ?? '1');
  const [riskUsd, setRiskUsd] = useState(prefs.riskUsd ?? '');
  const [entry, setEntry] = useState(str(initial?.entry));
  const [sl, setSl] = useState(str(initial?.sl));
  const [tp1, setTp1] = useState(str(initial?.tp1));
  const [tp2, setTp2] = useState(str(initial?.tp2));
  const [tp3, setTp3] = useState(str(initial?.tp3));
  const [contract, setContract] = useState(str(defaultContract || 100));
  const [spread, setSpread] = useState(prefs.spread ?? '0.25');

  // Default balance = the manually entered account balance (cashflows/balance), until the user edits it
  useEffect(() => { if (!balanceTouched.current && docBalance != null) setBalance(String(docBalance)); }, [docBalance]);
  useEffect(() => { savePrefs({ riskPct, spread, mode, riskUsd }); }, [riskPct, spread, mode, riskUsd]);

  const entryN = parse(entry), slN = parse(sl);
  const ready = entryN != null && slN != null;
  const res = useMemo(() => calcPosition({
    side,
    balance: parse(balance),
    riskPct: mode === 'pct' ? parse(riskPct) : null,
    riskUsd: mode === 'usd' ? (parse(riskUsd) ?? NaN) : null,
    entry: entryN ?? NaN, sl: slN ?? NaN,
    tp1: parse(tp1), tp2: parse(tp2), tp3: parse(tp3),
    contractSize: parse(contract) ?? NaN,
    spread: parse(spread) ?? 0,
  }), [side, balance, mode, riskPct, riskUsd, entryN, slN, tp1, tp2, tp3, contract, spread]);

  const lotsOut = ready && res.ok && res.lots > 0 ? res.lots : null;
  useEffect(() => { onResult?.(lotsOut); }, [lotsOut]); // eslint-disable-line react-hooks/exhaustive-deps

  const chip = (v: string) => (
    <button key={v} type="button" onClick={() => setRiskPct(v)}
      className={`min-h-[44px] flex-1 rounded-xl border text-sm font-semibold transition-[background-color,color,transform] duration-150 active:scale-[0.97] ${riskPct === v ? 'border-gold-500/50 bg-gold-400/15 text-gold-300' : 'border-white/[0.08] bg-white/[0.03] text-ink-300'}`}>{v} %</button>
  );

  return (
    <div className="space-y-4 pb-1">
      <Segmented full value={side} onChange={setSide} options={[{ value: 'buy', label: 'BUY' }, { value: 'sell', label: 'SELL' }]} />

      <div className="grid grid-cols-2 gap-3">
        <Field label="Balance (USD)" hint={docBalance != null && !balanceTouched.current ? 'From your account balance' : undefined}>
          <NumInput value={balance} placeholder="1000" ariaLabel="Balance" onChange={(v) => { balanceTouched.current = true; setBalance(v); }} />
        </Field>
        <div className="min-w-0">
          <span className="label">Risk by</span>
          <Segmented full value={mode} onChange={setMode} options={[{ value: 'pct', label: '% risk' }, { value: 'usd', label: '$ risk' }]} />
        </div>
      </div>

      {mode === 'pct' ? (
        <div>
          <span className="label">Risk per trade (%)</span>
          <div className="flex gap-2">
            {['0.5', '1', '2'].map(chip)}
            <NumInput value={riskPct} onChange={setRiskPct} ariaLabel="Risk percent" className="!w-[30%] shrink-0 text-center" />
          </div>
        </div>
      ) : (
        <Field label="Risk per trade ($)"><NumInput value={riskUsd} onChange={setRiskUsd} placeholder="10" ariaLabel="Risk in dollars" /></Field>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Field label="Entry"><NumInput value={entry} onChange={setEntry} placeholder="3650.00" ariaLabel="Entry price" /></Field>
        <Field label="Stop loss"><NumInput value={sl} onChange={setSl} placeholder={side === 'buy' ? 'below entry' : 'above entry'} ariaLabel="Stop loss" /></Field>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Field label="TP1"><NumInput value={tp1} onChange={setTp1} className="px-2.5" ariaLabel="Take profit 1" /></Field>
        <Field label="TP2"><NumInput value={tp2} onChange={setTp2} className="px-2.5" ariaLabel="Take profit 2" /></Field>
        <Field label="TP3"><NumInput value={tp3} onChange={setTp3} className="px-2.5" ariaLabel="Take profit 3" /></Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Contract (oz / lot)"><NumInput value={contract} onChange={setContract} ariaLabel="Contract size" /></Field>
        <Field label="Assumed spread" hint="Added to the stop for a conservative risk"><NumInput value={spread} onChange={setSpread} ariaLabel="Assumed spread" /></Field>
      </div>

      {/* Result */}
      <div className="rounded-2xl border border-gold-500/30 bg-gold-500/[0.06] p-4" aria-live="polite">
        {!ready ? (
          <p className="text-sm text-ink-400">Enter an entry and a stop loss to size the position.</p>
        ) : !res.ok ? (
          <ul className="space-y-1.5">{res.errors.map((e) => <li key={e} className="flex items-start gap-2 text-sm text-down"><AlertTriangle size={15} className="mt-0.5 shrink-0" /><span className="min-w-0 break-words">{e}</span></li>)}</ul>
        ) : (
          <>
            <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
              <div className="min-w-0">
                <div className="eyebrow">Lot size</div>
                <div className={`num text-[40px] font-semibold leading-none ${res.lots > 0 ? 'text-gold-300' : 'text-down'}`}>{num(res.lots, 2)}</div>
              </div>
              <div className="min-w-0 text-right">
                <div className="eyebrow">Risk</div>
                <div className="num text-xl font-semibold text-down">{usd(res.riskUsd)}</div>
                <div className="text-[11.5px] text-ink-400">{res.riskPctActual != null ? `${num(res.riskPctActual)} % of balance · ` : ''}budget {usd(res.riskBudget)}</div>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
              <div className="min-w-0 rounded-xl bg-white/[0.04] p-2.5"><div className="text-ink-400">Stop distance</div><div className="num text-ink-100">{num(res.stopDistance)} · {res.stopPoints.toLocaleString('en-US')} pts</div></div>
              <div className="min-w-0 rounded-xl bg-white/[0.04] p-2.5"><div className="text-ink-400">Incl. spread {num(res.spread)}</div><div className="num text-ink-100">{num(res.effectiveDistance)} · w/o spread {usd(res.riskUsdNoSpread)}</div></div>
            </div>
            {res.targets.length > 0 && (
              <div className="mt-3 divide-y divide-white/5">
                {res.targets.map((t) => (
                  <div key={t.label} className="flex items-baseline justify-between gap-3 py-2">
                    <span className="shrink-0 text-sm text-ink-400">{t.label} <span className="num text-ink-300">{num(t.price)}</span></span>
                    <span className="num min-w-0 text-right text-[15px] font-semibold text-up">{usd(t.rewardUsd)}{t.r != null && <span className="ml-1.5 text-xs text-ink-300">{t.r.toFixed(2)}R</span>}</span>
                  </div>
                ))}
              </div>
            )}
            {res.warnings.map((w) => <p key={w} className="mt-3 flex items-start gap-2 rounded-xl border border-gold-500/30 bg-gold-500/[0.08] px-3 py-2 text-xs leading-relaxed text-gold-200"><AlertTriangle size={14} className="mt-0.5 shrink-0" /><span className="min-w-0 break-words">{w}</span></p>)}
          </>
        )}
      </div>
      <p className="text-[11.5px] leading-relaxed text-ink-400">Risk = (|entry − SL| + spread) × lots × contract size. Lots are rounded down to 0.01 so the risk is never exceeded. AUREX never places trades — enter this size on your broker yourself.</p>
    </div>
  );
}

export function PositionCalculator({ open, onClose, initial, onResult }: { open: boolean; onClose: () => void; initial?: CalcInitial; onResult?: (lots: number | null) => void }) {
  return (
    <Modal open={open} onClose={onClose} title={<span className="flex items-center gap-2"><Calculator size={17} className="text-gold-300" /> Position size</span>}
      footer={<button className="btn-gold h-11 active:scale-[0.97] md:h-9" onClick={onClose}>Done</button>}>
      <CalcBody initial={initial} onResult={onResult} />
    </Modal>
  );
}

/* ---------------------------------------- signal → trade ---------------------------------------- */

export interface TradeSource {
  /** signal / report id; written into the trade notes */
  refId: string;
  kind: 'signal' | 'analysis';
  status: string;
  plan: TradePlan;
  strategyName?: string | null;
  entryTf?: string;
  fillPrice?: number | null;
  filledAt?: number | null;
}

export const sourceFromSignal = (s: SignalRecord): TradeSource => ({
  refId: s.id, kind: 'signal', status: displayStatus(s), plan: s.plan, strategyName: s.strategyName, entryTf: s.entryTf, fillPrice: s.fillPrice, filledAt: s.filledAt,
});
export const sourceFromReport = (r: AnalysisReport): TradeSource | null =>
  r.plan && r.decision !== 'WAIT' ? { refId: r.id, kind: 'analysis', status: r.status, plan: r.plan, strategyName: r.strategyName, entryTf: r.entryTf } : null;

const tag = (src: TradeSource) => `From AUREX ${src.kind} ${src.refId}`;

export function calcInitialFrom(plan: TradePlan, fillPrice?: number | null): CalcInitial {
  return { side: plan.side === 'BUY' ? 'buy' : 'sell', entry: fillPrice ?? plan.entryRef, sl: plan.sl, tp1: plan.tp1, tp2: plan.tp2, tp3: plan.tp3 };
}

export function tradeFromSource(src: TradeSource, lots?: number | null): Partial<JournalTrade> {
  const t: Partial<JournalTrade> = {
    instrument: 'XAUUSD',
    side: src.plan.side === 'BUY' ? 'buy' : 'sell',
    entry: src.fillPrice ?? src.plan.entryRef,
    sl: src.plan.sl,
    tp: src.plan.tp1,
    strategy: src.strategyName ?? undefined,
    timeframe: src.entryTf,
    notes: `${tag(src)} (${src.status})`,
    source: 'manual',
  };
  if (lots && lots > 0) t.lots = lots;
  if (src.filledAt) t.openTime = src.filledAt;
  return t;
}

const countLogged = async (src: TradeSource) => {
  try { return (await readAll<JournalTrade>('trades')).filter((t) => t.notes?.includes(tag(src))).length; } catch { return null; }
};

/** "Position size" + "Log this trade" buttons with their sheets. `compact` = small pill buttons for list rows. */
export function SignalTradeActions({ source, compact, className = '' }: { source: TradeSource; compact?: boolean; className?: string }) {
  const [calcOpen, setCalcOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [lots, setLots] = useState<number | null>(null);
  const [logged, setLogged] = useState(false);
  const before = useRef<Promise<number | null> | null>(null);

  const openLog = () => { before.current = countLogged(source); setLogged(false); setLogOpen(true); };
  const closeLog = async () => {
    setLogOpen(false);
    const [b, a] = await Promise.all([before.current, countLogged(source)]);
    if (a != null && b != null && a > b) setLogged(true);
  };

  const btn = compact
    ? 'inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 text-xs font-medium text-ink-200 transition-[background-color,transform] duration-150 hover:bg-white/[0.06] active:scale-[0.97] md:min-h-[34px]'
    : 'btn h-11 flex-1 text-sm active:scale-[0.97] md:h-9 md:flex-none';
  const btnGold = compact ? btn.replace('text-ink-200', 'text-gold-300') : 'btn-gold h-11 flex-1 text-sm active:scale-[0.97] md:h-9 md:flex-none';

  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      <button type="button" className={btn} onClick={() => setCalcOpen(true)}><Calculator size={14} /> Position size</button>
      <button type="button" className={btnGold} onClick={openLog}><NotebookPen size={14} /> Log this trade</button>
      {logged && <span className="animate-in inline-flex items-center gap-1 text-xs font-medium text-up"><Check size={14} /> Logged to journal</span>}
      {lots != null && !compact && <span className="w-full text-[11.5px] text-ink-400">Last size: <b className="num text-ink-200">{num(lots)}</b> lots — used when you log this trade.</span>}
      <PositionCalculator open={calcOpen} onClose={() => setCalcOpen(false)} initial={calcInitialFrom(source.plan, source.fillPrice)} onResult={(l) => { if (l != null) setLots(l); }} />
      {logOpen && <TradeForm trade={tradeFromSource(source, lots)} onClose={closeLog} />}
    </div>
  );
}
