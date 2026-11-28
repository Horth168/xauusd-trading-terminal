import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BarChart3, CalendarDays, ChevronRight, Download, FileUp, Image as ImageIcon, Landmark, Plus, ScanText, Search, SlidersHorizontal, X } from 'lucide-react';
import { Button, Empty, Modal, PageHeader, Select, Skeleton, Stat } from '../components/ui';
import { EquityChart } from '../components/charts';
import { useCollection } from '../lib/db';
import { useSettings } from '../store/settings';
import { accountOverview, netOf, periodRange, resultOf, summarize, type AccountBalance, type CashFlow, type JournalTrade, type Period } from '../journal/stats';
import { TradeForm, EMOTIONS } from '../journal/TradeForm';
import { exportCsv, importCsvDetailed } from '../journal/importers';
import { ScreenshotImport } from '../journal/ScreenshotImport';
import { realizedR } from '../journal/calc';
import { exitReasonOf, exitStats, previousRange, type ExitStats } from '../journal/exits';
import { PeriodPicker, defaultCustomRange } from '../journal/PeriodPicker';
import { fmtDate, fmtDateTime } from '../lib/time';
import { downloadText, num, pct, pnlClass, signedUsd, usd } from '../lib/format';

type SideF = '' | 'buy' | 'sell';
type ResultF = '' | 'win' | 'loss' | 'breakeven';

export default function JourneyPage() {
  const tz = useSettings((s) => s.timezone);
  const trades = useCollection<JournalTrade>('trades');
  const flows = useCollection<CashFlow | AccountBalance>('cashflows');
  const [period, setPeriod] = useState<Period>('thisMonth');
  const [custom, setCustom] = useState(defaultCustomRange);
  const [editing, setEditing] = useState<Partial<JournalTrade> | null>(null);
  const [q, setQ] = useState('');
  const [stratFilter, setStratFilter] = useState('');
  const [sideFilter, setSideFilter] = useState<SideF>('');
  const [resultFilter, setResultFilter] = useState<ResultF>('');
  const [showFilters, setShowFilters] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [shotImportOpen, setShotImportOpen] = useState(false);

  const [from, to] = periodRange(period, tz, Date.now() / 1000, custom);
  const inPeriod = useMemo(() => trades.items.filter((t) => t.date >= from && t.date < to), [trades.items, from, to]);
  const applyFilters = useMemo(() => (list: JournalTrade[]) => {
    const needle = q.trim().toLowerCase();
    return list
      .filter((t) => !stratFilter || (t.strategy ?? '') === stratFilter)
      .filter((t) => !sideFilter || t.side === sideFilter)
      .filter((t) => !resultFilter || resultOf(t) === resultFilter)
      .filter((t) => !needle || `${t.instrument} ${t.strategy ?? ''} ${t.notes ?? ''} ${t.mistakes ?? ''} ${t.lessons ?? ''} ${t.timeframe ?? ''} ${t.side}`.toLowerCase().includes(needle))
      .sort((a, b) => b.date - a.date);
  }, [q, stratFilter, sideFilter, resultFilter]);
  const filtered = useMemo(() => applyFilters(inPeriod), [applyFilters, inPeriod]);
  const prev = previousRange(period, from, to, tz);
  const [pFrom, pTo] = prev?.range ?? [0, 0];
  const exits = useMemo(() => exitStats(filtered), [filtered]);
  const prevExits = useMemo(() => prev ? exitStats(applyFilters(trades.items.filter((t) => t.date >= pFrom && t.date < pTo))) : null, [applyFilters, trades.items, pFrom, pTo, !!prev]);
  const s = useMemo(() => summarize(filtered, tz), [filtered, tz]);
  const account = useMemo(() => accountOverview(trades.items, flows.items, tz), [trades.items, flows.items, tz]);
  const strategies = useMemo(() => [...new Set(trades.items.map((t) => t.strategy).filter(Boolean))].sort() as string[], [trades.items]);
  const activeFilters = [stratFilter, sideFilter, resultFilter, q.trim()].filter(Boolean).length;

  const curve = useMemo(() => {
    let cum = 0;
    return [...filtered].sort((a, b) => a.date - b.date).map((t) => { cum += netOf(t); return { label: fmtDate(t.date, tz), equity: cum }; });
  }, [filtered, tz]);

  const byEmotion = useMemo(() => EMOTIONS.map((e) => {
    const ts = filtered.filter((t) => (t.emotion ?? 'neutral') === e.id);
    return { ...e, n: ts.length, pnl: ts.reduce((a, t) => a + netOf(t), 0), wr: ts.length ? (ts.filter((t) => resultOf(t) === 'win').length / ts.length) * 100 : 0 };
  }).filter((e) => e.n).sort((a, b) => b.pnl - a.pnl), [filtered]);

  const doExport = () => downloadText(`trading-journal-${new Date().toISOString().slice(0, 10)}.csv`, exportCsv(filtered));
  const clearFilters = () => { setQ(''); setStratFilter(''); setSideFilter(''); setResultFilter(''); };

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="My Trading Journey" subtitle="Trades you executed and recorded yourself — deposits and withdrawals are tracked separately"
        actions={<>
          <button className="btn h-11 md:h-9" onClick={() => setImportOpen(true)}><FileUp size={14} /> Import</button>
          <button className="btn h-11 md:h-9" onClick={() => setShotImportOpen(true)}><ScanText size={14} /> From screenshot</button>
          <button className="btn h-11 md:h-9" onClick={doExport} disabled={!filtered.length}><Download size={14} /> Export</button>
          <button className="btn-gold h-11 md:h-9" onClick={() => setEditing({})}><Plus size={14} /> Record trade</button>
        </>} />

      <div className="stagger mb-4 grid grid-cols-3 gap-2">
        <QuickLink to="/calendar" icon={<CalendarDays size={16} />} title="P&L Calendar" sub="Daily results" />
        <QuickLink to="/analytics" icon={<BarChart3 size={16} />} title="Performance" sub="Analytics" />
        <QuickLink to="/cashflow" icon={<Landmark size={16} />} title="Funds" sub="Deposits & balance" />
      </div>

      <div className="mb-4"><PeriodPicker value={period} onChange={setPeriod} custom={custom} onCustom={setCustom} tz={tz} /></div>

      <div className="stagger grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Net trading P&L" value={signedUsd(s.netPnl)} tone={s.netPnl > 0 ? 'up' : s.netPnl < 0 ? 'down' : null} sub="profits − losses − costs" />
        <Stat label="Win rate" value={s.totalTrades ? pct(s.winRate) : '—'} sub={`${s.wins} W · ${s.losses} L · ${s.breakeven} BE`} />
        <Stat label="Trades" value={s.totalTrades} sub={`${num(s.lots)} lots`} />
        <Stat label="Profit factor" value={!s.totalTrades ? '—' : Number.isFinite(s.profitFactor) ? num(s.profitFactor) : '∞'} sub="gross win ÷ gross loss" />
        <Stat label="Avg win / loss" value={<span><span className="text-up">{usd(s.avgProfit)}</span> <span className="text-ink-500">/</span> <span className="text-down">{usd(-s.avgLoss)}</span></span>} />
        <Stat label="Trading costs" value={usd(s.tradingCosts)} sub="commission, swap, fees" />
      </div>
      <ExitCompare cur={exits} prev={prevExits} prevLabel={prev?.label ?? ''} />
      {activeFilters > 0 && <p className="mt-2 text-[11px] text-ink-400">Stats reflect the active filters.</p>}

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <div className="card min-w-0 p-4 md:p-5 lg:col-span-2">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink-100">Cumulative net P&L (this view)</h3>
            <Link to="/analytics" className="flex min-h-[40px] items-center gap-0.5 text-xs text-gold-300">More charts <ChevronRight size={13} /></Link>
          </div>
          {curve.length ? <EquityChart data={curve} showBalance={false} height={200} /> : <p className="py-14 text-center text-sm text-ink-400">No trades in this view.</p>}
        </div>
        <div className="card min-w-0 space-y-2 p-4 text-sm md:p-5">
          <h3 className="font-semibold text-ink-100">Account (all time)</h3>
          <Row l="Net trading P&L" v={signedUsd(account.netTradingPnl)} cls={pnlClass(account.netTradingPnl)} />
          <Row l="Net cash contribution" v={usd(account.netContribution)} />
          <div className="border-t border-white/5 pt-2"><Row l="Estimated equity" v={usd(account.estimatedEquity)} cls="font-semibold text-gold-300" /></div>
          {account.reportedBalance != null && <Row l="Balance you reported" v={usd(account.reportedBalance)} />}
          <p className="text-[11px] text-ink-400">Estimated equity = net cash contribution + net trading P&L. <Link to="/cashflow" className="text-gold-300">Manage funds</Link></p>
          {byEmotion.length > 0 && <>
            <h4 className="pt-2 text-xs font-semibold text-ink-300">By emotion (this view)</h4>
            {byEmotion.map((e) => <Row key={e.id} l={`${e.label} · ${e.n} · ${pct(e.wr, 0)}`} v={signedUsd(e.pnl)} cls={pnlClass(e.pnl)} />)}
          </>}
        </div>
      </div>

      <div className="card mt-4 overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 p-3">
          <h3 className="text-sm font-semibold text-ink-100">Trades ({filtered.length})</h3>
          <div className="relative order-last w-full sm:order-none sm:ml-auto sm:w-56">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
            <input className="input h-11 pl-8 md:h-9" placeholder="Search notes, strategy, mistakes…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <button className={`btn ml-auto h-11 sm:ml-0 md:h-9 ${activeFilters ? 'border-gold-500/60 text-gold-300' : ''}`} onClick={() => setShowFilters((v) => !v)}>
            <SlidersHorizontal size={14} /> Filters{activeFilters ? ` (${activeFilters})` : ''}
          </button>
        </div>
        {showFilters && (
          <div className="grid grid-cols-2 gap-2 border-t border-white/5 p-3 sm:grid-cols-4">
            <Select<string> label="Strategy" title="Filter by strategy" value={stratFilter} onChange={setStratFilter}
              options={[{ value: '', label: 'All strategies' }, ...strategies.map((x) => ({ value: x, label: x }))]} />
            <Select<SideF> label="Direction" title="Filter by direction" value={sideFilter} onChange={setSideFilter}
              options={[{ value: '', label: 'Buy & sell' }, { value: 'buy', label: 'Buy only' }, { value: 'sell', label: 'Sell only' }]} />
            <Select<ResultF> label="Result" title="Filter by result" value={resultFilter} onChange={setResultFilter}
              options={[{ value: '', label: 'All results' }, { value: 'win', label: 'Wins' }, { value: 'loss', label: 'Losses' }, { value: 'breakeven', label: 'Break-even' }]} />
            <button className="btn h-11 md:h-9" onClick={clearFilters} disabled={!activeFilters}><X size={14} /> Clear</button>
          </div>
        )}
        {trades.loading ? <div className="space-y-2 p-4" aria-busy="true">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div> : trades.error ? <p className="p-6 text-center text-sm text-down">{trades.error}</p> : !filtered.length ? (
          <div className="p-4"><Empty>{inPeriod.length ? <>No trades match these filters.<button className="btn mt-1 h-11 md:h-9" onClick={clearFilters}><X size={14} /> Clear filters</button></> : <>No trades in this period yet.<span className="mt-1 flex flex-wrap justify-center gap-2"><button className="btn-gold h-11 md:h-9" onClick={() => setEditing({})}><Plus size={14} /> Record a trade</button><button className="btn h-11 md:h-9" onClick={() => setImportOpen(true)}><FileUp size={14} /> Import CSV</button></span></>}</Empty></div>
        ) : (
          <>
            {/* Phone: tappable cards */}
            <div className="divide-y divide-white/5 md:hidden">
              {filtered.map((t) => <TradeCard key={t.id} t={t} tz={tz} onClick={() => setEditing(t)} />)}
            </div>
            {/* Desktop: table scrolls inside its own container */}
            <div className="hidden max-h-[620px] overflow-auto overscroll-x-contain md:block">
              <table className="table-x text-xs">
                <thead><tr><th>Closed</th><th>Symbol</th><th>Side</th><th>Lots</th><th>Entry</th><th>Exit</th><th>SL</th><th>TP</th><th>Gross</th><th>Costs</th><th>Net</th><th>R</th><th>Strategy</th><th>TF</th><th>Emotion</th><th /></tr></thead>
                <tbody>
                  {filtered.map((t) => {
                    const r = realizedR(t);
                    return (
                      <tr key={t.id} className="cursor-pointer" onClick={() => setEditing(t)}>
                        <td>{fmtDateTime(t.date, tz)}</td><td>{t.instrument}</td>
                        <td className={t.side === 'buy' ? 'text-up' : 'text-down'}>{t.side.toUpperCase()}</td>
                        <td className="num">{t.lots}</td><td className="num">{num(t.entry)}</td><td className="num">{num(t.exit)}</td>
                        <td className="num text-ink-400">{t.sl ? num(t.sl) : '—'}</td><td className="num text-ink-400">{t.tp ? num(t.tp) : '—'}</td>
                        <td className={`num ${pnlClass(t.pnl)}`}>{signedUsd(t.pnl)}{t.pnlOverride && <span className="ml-1 text-[9px] text-ink-400" title="Manual broker result">M</span>}</td>
                        <td className="num text-ink-400">{usd(t.fees || 0)}</td>
                        <td className={`num font-semibold ${pnlClass(netOf(t))}`}>{signedUsd(netOf(t))}</td>
                        <td className={`num ${r == null ? 'text-ink-500' : pnlClass(r)}`}>{r == null ? '—' : `${r.toFixed(2)}R`}</td>
                        <td className="max-w-[160px] truncate" title={t.strategy}>{t.strategy}</td><td className="text-ink-400">{t.timeframe}</td>
                        <td>{EMOTIONS.find((e) => e.id === t.emotion)?.label}</td>
                        <td className="whitespace-nowrap">
                          {(t.screenshots?.length || t.screenshotsBefore?.length || t.screenshotsAfter?.length) ? <ImageIcon size={13} className="inline text-ink-400" /> : null}
                          <SourceBadge t={t} /><ExitBadge t={t} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {editing && <TradeForm trade={editing} onClose={() => setEditing(null)} />}
      <ImportDialog open={importOpen} onClose={() => setImportOpen(false)} />
      {shotImportOpen && <ScreenshotImport open onClose={() => setShotImportOpen(false)} onUseCsv={() => setImportOpen(true)} />}
    </div>
  );
}

function TradeCard({ t, tz, onClick }: { t: JournalTrade; tz: string; onClick: () => void }) {
  const net = netOf(t);
  const r = realizedR(t);
  const shots = (t.screenshots?.length ?? 0) + (t.screenshotsBefore?.length ?? 0) + (t.screenshotsAfter?.length ?? 0);
  return (
    <button className="flex w-full items-center gap-3 px-4 py-3 text-left transition-[background-color,transform] duration-150 hover:bg-white/[0.04] active:scale-[0.99] active:bg-white/[0.06]" onClick={onClick}>
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[10px] font-bold ${t.side === 'buy' ? 'bg-up/15 text-up' : 'bg-down/15 text-down'}`}>{t.side === 'buy' ? 'BUY' : 'SELL'}</span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-start gap-1 text-sm font-medium leading-snug text-ink-100">
          <span className="min-w-0 break-words">{t.instrument} · {t.lots} lot{t.strategy ? ` · ${t.strategy}` : ''}</span>
          {shots > 0 && <ImageIcon size={12} className="mt-1 shrink-0 text-ink-400" />}<SourceBadge t={t} /><ExitBadge t={t} />
        </span>
        <span className="block break-words text-xs leading-snug text-ink-400">{fmtDateTime(t.date, tz)} · {num(t.entry)} → {num(t.exit)}{t.timeframe ? ` · ${t.timeframe}` : ''}</span>
        {t.mistakes && <span className="mt-0.5 line-clamp-2 break-words text-[11px] leading-snug text-down/80">{t.mistakes}</span>}
      </span>
      <span className="shrink-0 text-right">
        <span className={`block text-sm font-semibold tabular-nums ${pnlClass(net)}`}>{signedUsd(net)}</span>
        {r != null && <span className="block text-[11px] tabular-nums text-ink-400">{r.toFixed(2)}R</span>}
      </span>
    </button>
  );
}

function SourceBadge({ t }: { t: JournalTrade }) {
  if (t.source === 'mt5') return <span className="ml-1 shrink-0 rounded bg-ink-700 px-1 text-[9px] text-ink-300">MT5</span>;
  if (t.source === 'csv') return <span className="ml-1 shrink-0 rounded bg-ink-700 px-1 text-[9px] text-ink-300">CSV</span>;
  if (t.source === 'screenshot') return <span className="ml-1 shrink-0 rounded bg-gold-400/15 px-1 text-[9px] text-gold-300">SHOT</span>;
  return null;
}

/** Green TP / red SL next to the source badge; nothing for trades closed by hand. */
function ExitBadge({ t }: { t: JournalTrade }) {
  const r = exitReasonOf(t);
  if (r === 'tp') return <span className="ml-1 mt-px shrink-0 rounded bg-up/15 px-1 text-[9px] font-bold leading-[15px] text-up ring-1 ring-inset ring-up/30" title="Closed by take-profit">TP</span>;
  if (r === 'sl') return <span className="ml-1 mt-px shrink-0 rounded bg-down/15 px-1 text-[9px] font-bold leading-[15px] text-down ring-1 ring-inset ring-down/30" title="Closed by stop-loss">SL</span>;
  return null;
}

/** TP vs SL hits in this view, compared with the period before (e.g. this month vs last month). */
function ExitCompare({ cur, prev, prevLabel }: { cur: ExitStats; prev: ExitStats | null; prevLabel: string }) {
  if (!cur.tp && !cur.sl && !prev?.tp && !prev?.sl) return null;
  const hit = cur.tp + cur.sl;
  const tpW = hit ? (cur.tp / hit) * 100 : 0;
  return (
    <div className="card mt-3 p-4 md:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold text-ink-100">Take-profit vs stop-loss hits</h3>
        <span className="text-[11px] text-ink-400">{cur.other + cur.so} closed by hand{cur.so ? ` (incl. ${cur.so} stop-out)` : ''}</span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <ExitTile label="TP hit" n={cur.tp} prev={prev?.tp} prevLabel={prevLabel} tone="up" goodWhenUp />
        <ExitTile label="SL hit" n={cur.sl} prev={prev?.sl} prevLabel={prevLabel} tone="down" goodWhenUp={false} />
      </div>
      {hit > 0 && (
        <div className="mt-3">
          <div className="flex h-2 overflow-hidden rounded-full bg-ink-800">
            <div className="h-full bg-up transition-[width] duration-500" style={{ width: `${tpW}%` }} />
            <div className="h-full flex-1 bg-down" />
          </div>
          <p className="mt-1.5 text-[11.5px] text-ink-400">
            TP rate <b className="num text-ink-200">{pct(cur.tpRate ?? 0, 0)}</b> of trades that hit a level
            {prev?.tpRate != null && cur.tpRate != null && <> · {prevLabel} <span className="num">{pct(prev.tpRate, 0)}</span> <Delta d={cur.tpRate - prev.tpRate} goodWhenUp suffix=" pts" /></>}
          </p>
        </div>
      )}
    </div>
  );
}

function ExitTile({ label, n, prev, prevLabel, tone, goodWhenUp }: { label: string; n: number; prev?: number; prevLabel: string; tone: 'up' | 'down'; goodWhenUp: boolean }) {
  return (
    <div className={`rounded-2xl border p-3 ${tone === 'up' ? 'border-up/25 bg-up/[0.06]' : 'border-down/25 bg-down/[0.06]'}`}>
      <div className={`text-[11px] font-semibold uppercase tracking-wide ${tone === 'up' ? 'text-up' : 'text-down'}`}>{label}</div>
      <div className={`num mt-1 text-2xl font-semibold leading-none ${tone === 'up' ? 'text-up' : 'text-down'}`}>{n}</div>
      {prev != null && <div className="mt-1.5 text-[11.5px] leading-snug text-ink-400">{prevLabel}: <span className="num text-ink-300">{prev}</span> <Delta d={n - prev} goodWhenUp={goodWhenUp} /></div>}
    </div>
  );
}

function Delta({ d, goodWhenUp, suffix = '' }: { d: number; goodWhenUp: boolean; suffix?: string }) {
  const r = Math.round(d);
  if (!r) return <span className="text-ink-500">(same)</span>;
  const good = goodWhenUp ? r > 0 : r < 0;
  return <span className={`num font-semibold ${good ? 'text-up' : 'text-down'}`}>({r > 0 ? '+' : '−'}{Math.abs(r)}{suffix})</span>;
}

function QuickLink({ to, icon, title, sub }: { to: string; icon: ReactNode; title: string; sub: string }) {
  return (
    <Link to={to} className="card-quiet card-link flex min-h-[56px] min-w-0 items-center gap-2 p-2.5 hover:border-gold-500/40 hover:bg-white/[0.04] active:scale-[0.98] sm:p-3">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gold-500/10 text-gold-300">{icon}</span>
      <span className="min-w-0">
        <span className="block break-words text-xs font-semibold leading-tight text-ink-100 sm:text-sm">{title}</span>
        <span className="hidden break-words text-[11px] text-ink-400 sm:block">{sub}</span>
      </span>
    </Link>
  );
}

function Row({ l, v, cls = '' }: { l: string; v: string; cls?: string }) {
  return <div className="flex justify-between gap-2 text-xs"><span className="min-w-0 break-words text-ink-400">{l}</span><span className={`num shrink-0 ${cls}`}>{v}</span></div>;
}

function ImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const contract = useSettings((s) => s.contractSize);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const runCsv = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true); setMsg('');
    try {
      const r = await importCsvDetailed(await f.text(), contract);
      setMsg(`Imported ${r.imported} trade${r.imported === 1 ? '' : 's'}${r.skipped ? ` · skipped ${r.skipped} row${r.skipped === 1 ? '' : 's'} without date, prices or P&L` : ''}.`);
    } catch (e: any) { setMsg(`CSV import failed: ${e?.message ?? e}`); } finally { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  };
  return (
    <Modal open={open} onClose={onClose} title="Import trades">
      <div className="space-y-4 text-sm">
        <p className="text-xs text-ink-400">
          Accepts this app's CSV export (all fields round-trip) or a broker CSV with columns such as date / close time, side / type, entry / open price,
          exit / close price, lots / volume and optionally profit, commission, swap, sl, tp, symbol, strategy, notes, emotion.
        </p>
        <ul className="list-disc space-y-1 pl-4 text-xs text-ink-400">
          <li>Dates without a UTC offset are read as UTC.</li>
          <li>A broker <span className="num">profit</span> column is kept as the trade's gross P&L (manual override); without it, gross is calculated from prices × lots × contract size ({contract}).</li>
          <li>Broker <span className="num">swap</span> is signed (negative = charge); <span className="num">commission</span> is treated as a cost.</li>
          <li>Importing the same file twice creates duplicates.</li>
        </ul>
        <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => runCsv(e.target.files?.[0])} />
        <Button variant="gold" className="h-11 md:h-9" loading={busy} onClick={() => fileRef.current?.click()}>{!busy && <FileUp size={14} />} {busy ? 'Importing…' : 'Choose CSV file'}</Button>
        {msg && <p className="rounded-lg bg-ink-800 p-2 text-xs text-ink-200">{msg}</p>}
      </div>
    </Modal>
  );
}
