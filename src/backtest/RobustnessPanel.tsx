import { useMemo } from 'react';
import { AlertTriangle, CheckCircle2, Info, Play, Scale, XCircle } from 'lucide-react';
import type { Stats } from './engine';
import type { SideStats } from './analytics';
import { MIN_TRADES, rankRobustness, robustnessRow, type RobustnessRow } from './analytics';
import type { CompareRow, SplitResult } from './client';
import { MultiCurve } from './charts';
import { fmtDate } from '../lib/time';
import { num, pct, pnlClass, signedUsd } from '../lib/format';

const pf = (v: number) => (Number.isFinite(v) ? num(v) : v > 0 ? '∞' : '—');

/** OHLC data limitations, always visible next to results. */
export function OhlcLimitations({ compact = false }: { compact?: boolean }) {
  return (
    <div className="card p-4 text-xs text-ink-300 md:p-5">
      <h3 className="mb-2 flex items-start gap-2 text-sm font-semibold leading-snug text-ink-100"><Info size={15} className="mt-0.5 shrink-0 text-gold-400" /> What this backtest can and cannot know</h3>
      <ul className={`list-disc space-y-1.5 pl-5 leading-relaxed text-ink-400 ${compact ? '' : 'sm:columns-2 sm:gap-8'}`}>
        <li><b className="text-ink-200">OHLC candles only — no tick data.</b> The path price took inside a candle is unknown.</li>
        <li><b className="text-ink-200">Intrabar ambiguity:</b> if a candle touches both SL and TP, the default assumption is the conservative one — <b className="text-ink-200">stop loss first</b>.</li>
        <li><b className="text-ink-200">Spread is a constant you choose.</b> Spot XAU/USD feeds carry no bid/ask or volume, so real spread widening (news, rollover, Asian session) is not modelled.</li>
        <li><b className="text-ink-200">No swap / overnight financing</b> and no broker-specific execution (requotes, stop levels, partial fills).</li>
        <li>Signals are evaluated on candle close and filled at the next candle&apos;s open, plus your slippage. Gaps through stops fill at the open.</li>
        <li>Spot prices can differ from your broker&apos;s XAUUSD CFD quotes. Past results never guarantee future performance.</li>
      </ul>
    </div>
  );
}

/** In-sample vs out-of-sample results of the current run. */
export function SplitPanel({ split, tz, ratio }: { split: SplitResult; tz: string; ratio: number }) {
  const is = split.inSample.stats, os = split.outSample.stats;
  const deg = is.expectedPayoff > 0 ? ((is.expectedPayoff - os.expectedPayoff) / is.expectedPayoff) * 100 : NaN;
  const rows: [string, (s: Stats) => string, (s: Stats) => string][] = [
    ['Trades', (s) => String(s.totalTrades), () => ''],
    ['Win rate', (s) => pct(s.winRate), () => ''],
    ['Net profit', (s) => signedUsd(s.netProfit), (s) => pnlClass(s.netProfit)],
    ['Profit factor', (s) => pf(s.profitFactor), () => ''],
    ['Expected payoff', (s) => signedUsd(s.expectedPayoff), (s) => pnlClass(s.expectedPayoff)],
    ['Avg R', (s) => (Number.isFinite(s.avgR) ? num(s.avgR) : '—'), () => ''],
    ['Max drawdown', (s) => pct(s.maxDrawdownPct, 2), () => 'text-down'],
  ];
  return (
    <div className="card p-4 md:p-5">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="flex items-start gap-2 text-sm font-semibold leading-snug text-ink-100"><Scale size={15} className="mt-0.5 shrink-0 text-gold-400" /> In-sample vs out-of-sample ({Math.round(ratio * 100)} / {Math.round((1 - ratio) * 100)})</h3>
        {Number.isFinite(deg) && <span className={`rounded-lg px-2 py-0.5 text-[11px] leading-snug ${deg > 50 ? 'bg-down/10 text-down' : deg > 25 ? 'bg-gold-500/10 text-gold-300' : 'bg-up/10 text-up'}`}>OOS expectancy {deg > 0 ? `−${deg.toFixed(0)}%` : `+${(-deg).toFixed(0)}%`} vs in-sample</span>}
      </div>
      <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
        <table className="table-x text-xs">
          <thead><tr><th /><th>{split.inSample.label}<div className="font-normal">{fmtDate(split.inSample.from, tz)} → {fmtDate(split.inSample.to, tz)}</div></th><th>{split.outSample.label}<div className="font-normal">{fmtDate(split.outSample.from, tz)} → {fmtDate(split.outSample.to, tz)}</div></th></tr></thead>
          <tbody>{rows.map(([l, f, cls]) => <tr key={l}><td className="text-ink-400">{l}</td><td className={`num ${cls(is)}`}>{f(is)}</td><td className={`num ${cls(os)}`}>{f(os)}</td></tr>)}</tbody>
        </table>
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-ink-400">
        Both parts start from the initial balance; a position open at the boundary is closed there. Indicators in the out-of-sample part are warmed up with earlier real candles (no look-ahead).
        {(is.totalTrades < MIN_TRADES || os.totalTrades < MIN_TRADES) && <span className="text-gold-300"> Fewer than {MIN_TRADES} trades in a part makes it statistically weak.</span>}
      </p>
    </div>
  );
}

export function SidePanel({ sides }: { sides: { long: SideStats; short: SideStats } }) {
  const rows: [string, (s: SideStats) => string, (s: SideStats) => string][] = [
    ['Trades', (s) => String(s.trades), () => ''], ['Win rate', (s) => pct(s.winRate), () => ''],
    ['Net profit', (s) => signedUsd(s.net), (s) => pnlClass(s.net)], ['Gross profit', (s) => signedUsd(s.grossProfit), () => 'text-up'], ['Gross loss', (s) => signedUsd(-s.grossLoss), () => 'text-down'],
    ['Profit factor', (s) => pf(s.profitFactor), () => ''], ['Expectancy / trade', (s) => signedUsd(s.expectancy), (s) => pnlClass(s.expectancy)], ['Avg R', (s) => (Number.isFinite(s.avgR) ? num(s.avgR) : '—'), () => ''],
  ];
  return (
    <div className="card p-4 md:p-5">
      <h3 className="mb-2 text-sm font-semibold text-ink-100">Long vs short</h3>
      <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
      <table className="table-x text-xs">
        <thead><tr><th /><th className="!text-up">Long</th><th className="!text-down">Short</th></tr></thead>
        <tbody>{rows.map(([l, f, cls]) => <tr key={l}><td className="text-ink-400">{l}</td><td className={`num ${cls(sides.long)}`}>{f(sides.long)}</td><td className={`num ${cls(sides.short)}`}>{f(sides.short)}</td></tr>)}</tbody>
      </table>
      </div>
    </div>
  );
}

/** Strategy comparison + robustness ranking. Never ranks by net profit. */
export function ComparisonPanel({ rows, meta, onOpen }: { rows: CompareRow[]; meta: { tf: string; from: number; to: number; bars: number; tz: string; ratio: number }; onOpen: (id: string) => void }) {
  const ok = rows.filter((r): r is Extract<CompareRow, { ok: true }> => r.ok);
  const failed = rows.filter((r): r is Extract<CompareRow, { ok: false }> => !r.ok);
  const ranked: RobustnessRow[] = useMemo(() => rankRobustness(ok.map((r) => robustnessRow({ id: r.id, name: r.name, stats: r.stats, monthly: r.monthly, inSample: r.inSample.stats, outSample: r.outSample.stats }))), [rows]);
  const curveData = useMemo(() => {
    const N = 160;
    return Array.from({ length: N }, (_, k) => {
      const row: Record<string, any> = { label: `${Math.round((k / (N - 1)) * 100)}%` };
      for (const r of ok) {
        const p = r.curve[Math.floor((k / (N - 1)) * (r.curve.length - 1))];
        const start = r.curve[0]?.equity;
        if (p && start) row[r.id] = ((p.equity - start) / start) * 100;
      }
      return row;
    });
  }, [rows]);

  return (
    <div className="space-y-4">
      <div className="card-gold p-4 md:p-5">
        <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-ink-100"><Scale size={15} className="shrink-0 text-gold-400" /> Robustness comparison</h3>
          <span className="text-[11px] leading-snug text-ink-400">{ok.length} strategies · same {meta.bars.toLocaleString()} {meta.tf} candles ({fmtDate(meta.from, meta.tz)} → {fmtDate(meta.to, meta.tz)}) · same costs · IS/OOS {Math.round(meta.ratio * 100)}/{Math.round((1 - meta.ratio) * 100)}</span>
        </div>
        <p className="mb-3 text-[11px] leading-relaxed text-ink-400">Ranked by robustness checks passed, then out-of-sample profit factor, then lower drawdown. <b className="text-ink-200">Net return is shown but never used to rank</b> — the highest-return strategy is often the least reliable. Each strategy uses its library defaults for stop, target and parameters.</p>
        <div className="-mx-4 overflow-x-auto overscroll-x-contain px-4 md:mx-0 md:px-0">
          <table className="table-x text-xs">
            <thead><tr><th>#</th><th>Strategy</th><th>Checks</th><th>Trades</th><th>PF</th><th>Max DD</th><th>Profitable months</th><th>IS PF</th><th>OOS PF</th><th>OOS degradation</th><th>Net (info)</th><th /></tr></thead>
            <tbody>
              {ranked.map((r, i) => (
                <tr key={r.id}>
                  <td className="text-ink-400">{i + 1}</td>
                  <td className="font-medium text-ink-100">{r.name}</td>
                  <td>
                    <div className="flex items-center gap-1" title={r.checks.map((c) => `${c.pass ? '✓' : '✗'} ${c.label}`).join('\n')}>
                      <span className={`num font-semibold ${r.score >= 5 ? 'text-up' : r.score >= 3 ? 'text-gold-300' : 'text-down'}`}>{r.score}/{r.checks.length}</span>
                      <span className="flex gap-0.5">{r.checks.map((c) => <span key={c.label} className={`h-2 w-2 rounded-full ${c.pass ? 'bg-up' : 'bg-down/60'}`} />)}</span>
                    </div>
                  </td>
                  <td className={r.weak ? 'text-gold-300' : ''}>{r.trades}{r.weak && <span className="ml-1 inline-flex items-center gap-0.5 rounded bg-gold-500/10 px-1 text-[10px]"><AlertTriangle size={10} /> weak</span>}</td>
                  <td className="num">{pf(r.profitFactor)}</td>
                  <td className="num text-down">{pct(r.maxDrawdownPct, 1)}</td>
                  <td className="num">{r.months ? `${r.profitableMonths}/${r.months} (${pct(r.monthlyConsistency, 0)})` : '—'}</td>
                  <td className="num">{pf(r.isPf)}</td>
                  <td className="num">{pf(r.oosPf)}</td>
                  <td className={`num ${Number.isFinite(r.oosDegradation) ? (r.oosDegradation > 50 ? 'text-down' : r.oosDegradation > 25 ? 'text-gold-300' : 'text-up') : 'text-ink-400'}`}>{Number.isFinite(r.oosDegradation) ? `${r.oosDegradation > 0 ? '−' : '+'}${Math.abs(r.oosDegradation).toFixed(0)}%` : 'n/a'}</td>
                  <td className={`num ${pnlClass(r.netProfit)}`}>{signedUsd(r.netProfit)}</td>
                  <td className="!py-1"><button className="btn h-9 px-3 text-xs md:h-7 md:px-2" onClick={() => onOpen(r.id)}><Play size={12} /> Open</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 grid gap-1.5 text-[11px] leading-snug text-ink-400 sm:grid-cols-2">
          <span className="flex items-start gap-1.5"><CheckCircle2 size={12} className="mt-px shrink-0 text-up" /> Checks: ≥ {MIN_TRADES} trades · PF ≥ 1.2 · max DD ≤ 20% · ≥ 55% profitable months · OOS PF &gt; 1 · OOS expectancy ≥ 50% of in-sample.</span>
          <span className="flex items-start gap-1.5"><AlertTriangle size={12} className="mt-px shrink-0 text-gold-300" /> “weak” = fewer than {MIN_TRADES} trades: results are statistically unreliable whatever the profit.</span>
          <span>OOS degradation = drop in expectancy per trade from in-sample to out-of-sample (n/a when in-sample expectancy is not positive).</span>
        </div>
        {failed.map((f) => <div key={f.id} className="mt-2 flex items-start gap-2 text-xs leading-snug text-down"><XCircle size={13} className="mt-px shrink-0" /> <span className="min-w-0 break-words">{f.name}: {f.error}</span></div>)}
      </div>
      {ok.length > 0 && (
        <div className="card min-w-0 p-3 md:p-4">
          <h3 className="mb-2 text-sm font-semibold text-ink-100">Equity curves (% return)</h3>
          <MultiCurve data={curveData} series={ok.map((r) => ({ key: r.id, name: r.name }))} />
        </div>
      )}
    </div>
  );
}
