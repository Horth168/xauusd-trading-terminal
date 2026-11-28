import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownCircle, ArrowUpCircle, Pencil, Plus, Trash2, Wallet } from 'lucide-react';
import { Button, ChoiceChips, DateField, Empty, Field, Modal, PageHeader, Segmented, Select, Skeleton, Stat, TimeField } from '../components/ui';
import { removeDoc, saveDoc, useCollection } from '../lib/db';
import { useSettings } from '../store/settings';
import { accountOverview, BALANCE_ID, cashSummary, monthlyCashflows, splitCashflows, toUsd, type AccountBalance, type CashFlow, type JournalTrade } from '../journal/stats';
import { dayKey, fmtDate, fmtDateTime, fromLocalInput, toLocalInput } from '../lib/time';
import { khr, pnlClass, signedUsd, usd } from '../lib/format';

const METHODS = ['Bank transfer', 'ABA Bank', 'ACLEDA', 'Wing', 'Card', 'USDT (crypto)', 'Bitcoin', 'Skrill', 'Neteller', 'Perfect Money', 'Other'];

const monthLabel = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });

export default function CashflowPage() {
  const tz = useSettings((s) => s.timezone);
  const khrPerUsd = useSettings((s) => s.khrPerUsd);
  const items = useCollection<CashFlow | AccountBalance>('cashflows');
  const trades = useCollection<JournalTrade>('trades');
  const [editing, setEditing] = useState<Partial<CashFlow> | null>(null);
  const [editingBalance, setEditingBalance] = useState(false);
  const [filter, setFilter] = useState<'all' | 'deposit' | 'withdrawal'>('all');
  const [showKhr, setShowKhr] = useState(false);

  const { flows, balance } = useMemo(() => splitCashflows(items.items), [items.items]);
  const cash = useMemo(() => cashSummary(flows), [flows]);
  const overview = useMemo(() => accountOverview(trades.items, items.items, tz), [trades.items, items.items, tz]);
  const monthly = useMemo(() => monthlyCashflows(flows, tz), [flows, tz]);
  const list = flows.filter((f) => filter === 'all' || f.type === filter).sort((a, b) => b.date - a.date);
  const fx = (v: number) => (showKhr ? khr(v * khrPerUsd) : usd(v));
  const fxSigned = (v: number) => (showKhr ? `${v > 0 ? '+' : ''}${khr(v * khrPerUsd)}` : signedUsd(v));

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Deposits & Withdrawals" subtitle="Money moving in and out of your account — never counted as trading profit or loss"
        actions={<>
          <Segmented value={showKhr ? 'KHR' : 'USD'} onChange={(v) => setShowKhr(v === 'KHR')} options={[{ value: 'USD', label: 'USD' }, { value: 'KHR', label: 'KHR' }]} />
          <button className="btn h-11 md:h-9" onClick={() => setEditing({ type: 'withdrawal' })}><ArrowUpCircle size={14} /> Withdrawal</button>
          <button className="btn-gold h-11 md:h-9" onClick={() => setEditing({ type: 'deposit' })}><ArrowDownCircle size={14} /> Deposit</button>
        </>} />

      <h2 className="eyebrow mb-2">Cash movements</h2>
      <div className="stagger grid grid-cols-2 gap-3 md:grid-cols-3">
        <Stat label="Total deposits" value={fx(cash.totalDeposited)} tone="up" sub={`${flows.filter((f) => f.type === 'deposit').length} transactions`} />
        <Stat label="Total withdrawals" value={fx(cash.totalWithdrawn)} tone="down" sub={`${flows.filter((f) => f.type === 'withdrawal').length} transactions`} />
        <Stat label="Net cashflow" value={fxSigned(cash.netContribution)} sub="deposits − withdrawals" />
      </div>

      <h2 className="eyebrow mb-2 mt-5">Account</h2>
      <div className="stagger grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Realized trading P&L" value={fxSigned(overview.netTradingPnl)} tone={overview.netTradingPnl > 0 ? 'up' : overview.netTradingPnl < 0 ? 'down' : null} sub={<Link to="/journey" className="text-gold-300">from your journal</Link>} />
        <Stat label="Estimated equity" value={fx(overview.estimatedEquity)} tone="gold" sub="net cashflow + trading P&L" />
        <button className="card-link min-w-0 rounded-2xl text-left hover:-translate-y-0.5 active:scale-[0.98] [&>.card]:h-full [&>.card]:transition-colors [&:hover>.card]:border-gold-500/40" onClick={() => setEditingBalance(true)} aria-label="Edit current account balance">
          <Stat label="Current balance" value={overview.reportedBalance == null ? 'Set balance' : fx(overview.reportedBalance)}
            sub={balance ? <span className="inline-flex items-center gap-1">as of {fmtDate(balance.asOf, tz)} <Pencil size={10} /></span> : 'entered by you from your broker'} />
        </button>
        <Stat label="Difference" value={overview.unexplained == null ? '—' : fxSigned(overview.unexplained)} tone={overview.unexplained == null || Math.abs(overview.unexplained) < 0.005 ? null : overview.unexplained > 0 ? 'up' : 'down'}
          sub="balance − estimated equity" />
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-ink-400">
        Net Trading P&L = profits − losses − costs (journal only) · Net Cash Contribution = deposits − withdrawals · Estimated Equity = contribution + net trading P&L.
        The difference to your broker balance comes from trades not recorded here, open positions or broker adjustments.
        KHR amounts are converted at the rate saved with each transaction; KHR display uses your current rate ({khrPerUsd.toLocaleString()} ៛/$).
      </p>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="card min-w-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            <h3 className="text-sm font-semibold text-ink-100">History</h3>
            <Segmented value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, { value: 'deposit', label: 'Deposits' }, { value: 'withdrawal', label: 'Withdrawals' }]} />
          </div>
          {items.loading ? <div className="space-y-2 p-4" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div> : items.error ? <p className="p-6 text-center text-sm text-down">{items.error}</p> : !list.length ? (
            <div className="p-4"><Empty>No {filter === 'all' ? 'transactions' : `${filter}s`} yet.<button className="btn-gold mt-1 h-11 md:h-9" onClick={() => setEditing({ type: filter === 'withdrawal' ? 'withdrawal' : 'deposit' })}><Plus size={14} /> Add {filter === 'withdrawal' ? 'withdrawal' : 'deposit'}</button></Empty></div>
          ) : (
            <>
              <div className="divide-y divide-white/5 md:hidden">
                {list.map((f) => (
                  <button key={f.id} className="flex w-full items-center gap-3 px-4 py-3 text-left transition-[background-color,transform] duration-150 hover:bg-white/[0.04] active:scale-[0.99] active:bg-white/[0.06]" onClick={() => setEditing(f)}>
                    <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${f.type === 'deposit' ? 'bg-up/15 text-up' : 'bg-down/15 text-down'}`}>{f.type === 'deposit' ? <ArrowDownCircle size={16} /> : <ArrowUpCircle size={16} />}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm font-medium leading-snug text-ink-100">{f.type === 'deposit' ? 'Deposit' : 'Withdrawal'}{f.method ? ` · ${f.method}` : ''}{f.source === 'mt5' ? ' · MT5' : ''}</span>
                      <span className="block break-words text-xs leading-snug text-ink-400">{fmtDate(f.date, tz)}{f.reference ? ` · ${f.reference}` : ''}{f.notes ? ` · ${f.notes}` : ''}</span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className={`num block text-sm font-semibold ${pnlClass(f.type === 'deposit' ? 1 : -1)}`}>{f.type === 'deposit' ? '+' : '−'}{usd(f.amountUsd)}</span>
                      {f.currency === 'KHR' && <span className="num block text-[11px] text-ink-400">{khr(f.amount)}</span>}
                    </span>
                  </button>
                ))}
              </div>
              <div className="hidden max-h-[560px] overflow-auto md:block">
                <table className="table-x text-xs">
                  <thead><tr><th>Date</th><th>Type</th><th>Amount</th><th>USD value</th><th>Method</th><th>Reference</th><th>Notes</th><th /></tr></thead>
                  <tbody>{list.map((f) => (
                    <tr key={f.id} className="cursor-pointer" onClick={() => setEditing(f)}>
                      <td>{fmtDate(f.date, tz)}</td>
                      <td className={f.type === 'deposit' ? 'text-up' : 'text-down'}>{f.type === 'deposit' ? 'Deposit' : 'Withdrawal'}</td>
                      <td className="num">{f.currency === 'KHR' ? khr(f.amount) : usd(f.amount)}</td>
                      <td className={`num ${pnlClass(f.type === 'deposit' ? 1 : -1)}`}>{f.type === 'deposit' ? '+' : '−'}{usd(f.amountUsd)}</td>
                      <td>{f.method}</td><td className="num text-ink-400">{f.reference}</td><td className="max-w-[220px] truncate text-ink-400" title={f.notes}>{f.notes}</td>
                      <td>{f.source === 'mt5' && <span className="rounded bg-ink-700 px-1 text-[9px]">MT5</span>}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </>
          )}
        </div>

        <div className="card min-w-0 p-4 md:p-5">
          <h3 className="mb-2 text-sm font-semibold text-ink-100">Monthly summary</h3>
          {!monthly.length ? <p className="text-xs text-ink-400">No deposits or withdrawals recorded.</p> : (
            <div className="max-h-[520px] overflow-auto">
              <table className="table-x text-xs">
                <thead><tr><th>Month</th><th className="text-right">In</th><th className="text-right">Out</th><th className="text-right">Net</th></tr></thead>
                <tbody>{monthly.map((m) => (
                  <tr key={m.month}>
                    <td>{monthLabel(m.month)}</td>
                    <td className="num text-right text-up">{m.deposits ? fx(m.deposits) : '—'}</td>
                    <td className="num text-right text-down">{m.withdrawals ? fx(m.withdrawals) : '—'}</td>
                    <td className={`num text-right ${pnlClass(m.net)}`}>{fxSigned(m.net)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </div>
      </div>
      {editing && <CashForm flow={editing} onClose={() => setEditing(null)} />}
      {editingBalance && <BalanceForm balance={balance} onClose={() => setEditingBalance(false)} />}
    </div>
  );
}

function CashForm({ flow, onClose }: { flow: Partial<CashFlow>; onClose: () => void }) {
  const tz = useSettings((s) => s.timezone);
  const khrPerUsd = useSettings((s) => s.khrPerUsd);
  const [f, setF] = useState<Partial<CashFlow>>({ date: Math.floor(Date.now() / 1000), currency: 'USD', khrPerUsd, method: 'Bank transfer', ...flow });
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const p = (x: Partial<CashFlow>) => setF((o) => ({ ...o, ...x }));
  const remove = async () => {
    setDeleting(true);
    try { await removeDoc('cashflows', f.id!); onClose(); } catch (e: any) { setErr(e?.message ?? String(e)); setDeleting(false); }
  };
  const usdValue = f.amount ? toUsd(f.amount, f.currency === 'KHR' ? 'KHR' : 'USD', f.khrPerUsd ?? khrPerUsd) : 0;
  const save = async () => {
    if (!f.amount || !(f.amount > 0)) { setErr('Enter a positive amount.'); return; }
    if (f.type !== 'deposit' && f.type !== 'withdrawal') { setErr('Choose deposit or withdrawal.'); return; }
    setSaving(true);
    try {
      await saveDoc<CashFlow>('cashflows', { ...(f as CashFlow), amountUsd: Math.round(usdValue * 100) / 100 });
      onClose();
    } catch (e: any) { setErr(e?.message ?? String(e)); } finally { setSaving(false); }
  };
  return (
    <Modal open onClose={onClose} title={`${f.id ? 'Edit' : 'Add'} ${f.type === 'deposit' ? 'deposit' : 'withdrawal'}`}
      footer={<>
        {f.id && (confirmDelete
          ? <Button variant="danger" className="mr-auto" loading={deleting} disabled={saving} onClick={remove}>{!deleting && <Trash2 size={14} />} Confirm delete</Button>
          : <button className="btn-danger mr-auto" disabled={saving} onClick={() => setConfirmDelete(true)}><Trash2 size={14} /> Delete</button>)}
        <button className="btn" onClick={onClose}>Cancel</button><Button variant="gold" loading={saving} disabled={deleting} onClick={save}>{!saving && <Plus size={14} />} {saving ? 'Saving…' : 'Save'}</Button>
      </>}>
      <div className="space-y-5">
        <Segmented full value={f.type === 'withdrawal' ? 'withdrawal' : 'deposit'} onChange={(v) => p({ type: v })} options={[{ value: 'deposit', label: 'Deposit' }, { value: 'withdrawal', label: 'Withdrawal' }]} />
        <div>
          <span className="label">Amount</span>
          <div className="relative">
            <span className={`pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-2xl font-bold ${f.type === 'withdrawal' ? 'text-down' : 'text-up'}`}>{f.currency === 'KHR' ? '៛' : '$'}</span>
            <input type="number" inputMode="decimal" step="any" placeholder="0.00" aria-label={`Amount in ${f.currency}`}
              className={`input num !min-h-[64px] !rounded-2xl pl-11 text-center !text-[28px] font-bold ${f.type === 'withdrawal' ? 'text-down' : 'text-up'}`}
              value={f.amount ?? ''} onChange={(e) => p({ amount: e.target.value === '' ? undefined : Number(e.target.value) })} />
          </div>
          {f.currency === 'KHR' && f.amount ? <p className="mt-1.5 text-center text-xs text-ink-400">= {usd(usdValue)} at {f.khrPerUsd ?? khrPerUsd} ៛ per $1</p> : null}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date" hint={tz.replace('_', ' ')}><DateField label="Date" value={toLocalInput(f.date!, tz).slice(0, 10)} onChange={(v) => v && p({ date: fromLocalInput(v + 'T12:00', tz) })} /></Field>
          <div>
            <span className="label">Currency</span>
            <ChoiceChips<CashFlow['currency']> cols={2} value={f.currency} onChange={(v) => p({ currency: v })} options={[{ value: 'USD', label: 'USD' }, { value: 'KHR', label: 'KHR' }]} />
          </div>
        </div>
        {f.currency === 'KHR' && (
          <Field label="Rate (៛ per $1)"><input type="number" inputMode="decimal" className="input num" value={f.khrPerUsd ?? khrPerUsd} onChange={(e) => p({ khrPerUsd: Number(e.target.value) })} /></Field>
        )}
        <div>
          <span className="label">Payment method</span>
          <ChoiceChips<string> value={METHODS.includes(f.method ?? '') ? f.method : f.method ? 'Other' : null}
            onChange={(v) => p({ method: v === 'Other' ? (METHODS.includes(f.method ?? '') ? '' : f.method) || 'Other' : v })}
            options={METHODS.map((m) => ({ value: m, label: m }))} />
          {(f.method === 'Other' || (f.method && !METHODS.includes(f.method))) && (
            <input className="input mt-2" placeholder="Type the method (e.g. Exness wallet)" value={f.method === 'Other' ? '' : f.method ?? ''} onChange={(e) => p({ method: e.target.value || 'Other' })} />
          )}
        </div>
        <Field label="Transaction reference" hint="optional"><input className="input" value={f.reference ?? ''} onChange={(e) => p({ reference: e.target.value })} placeholder="e.g. bank or wallet transaction ID" /></Field>
        <Field label="Notes" hint="optional"><textarea className="input min-h-[80px]" value={f.notes ?? ''} onChange={(e) => p({ notes: e.target.value })} /></Field>
      </div>
      {err && <p className="mt-2 text-sm text-down">{err}</p>}
    </Modal>
  );
}

function BalanceForm({ balance, onClose }: { balance: AccountBalance | null; onClose: () => void }) {
  const tz = useSettings((s) => s.timezone);
  const [amount, setAmount] = useState<string>(balance ? String(balance.amount) : '');
  const [asOf, setAsOf] = useState(() => toLocalInput(balance?.asOf ?? Date.now() / 1000, tz));
  const [notes, setNotes] = useState(balance?.notes ?? '');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState<'' | 'save' | 'clear'>('');
  const save = async () => {
    const v = Number(amount);
    if (amount.trim() === '' || !Number.isFinite(v)) { setErr('Enter your current account balance in USD.'); return; }
    setBusy('save');
    try {
      await saveDoc<AccountBalance>('cashflows', { ...(balance ?? {}), id: BALANCE_ID, type: 'balance', amount: Math.round(v * 100) / 100, asOf: fromLocalInput(asOf, tz), notes: notes || undefined });
      onClose();
    } catch (e: any) { setErr(e?.message ?? String(e)); setBusy(''); }
  };
  const [confirmClear, setConfirmClear] = useState(false);
  const clear = async () => {
    setBusy('clear');
    try { await removeDoc('cashflows', BALANCE_ID); onClose(); } catch (e: any) { setErr(e?.message ?? String(e)); setBusy(''); }
  };
  return (
    <Modal open onClose={onClose} title="Current account balance"
      footer={<>
        {balance && (confirmClear
          ? <Button variant="danger" className="mr-auto" loading={busy === 'clear'} disabled={busy === 'save'} onClick={clear}>{busy !== 'clear' && <Trash2 size={14} />} Confirm clear</Button>
          : <button className="btn-danger mr-auto" disabled={!!busy} onClick={() => setConfirmClear(true)}><Trash2 size={14} /> Clear</button>)}
        <button className="btn" onClick={onClose}>Cancel</button><Button variant="gold" loading={busy === 'save'} disabled={busy === 'clear'} onClick={save}>{busy !== 'save' && <Wallet size={14} />} {busy === 'save' ? 'Saving…' : 'Save balance'}</Button>
      </>}>
      <p className="mb-3 text-xs text-ink-400">Copy the balance shown by your broker. It is stored for reference only — it is not a deposit and does not change your trading P&L.</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Balance (USD)" className="col-span-2 sm:col-span-1"><input type="number" inputMode="decimal" step="any" className="input h-10 font-mono" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="As of date" hint={tz.replace('_', ' ')}><DateField label="As of date" value={asOf.slice(0, 10)} onChange={(v) => v && setAsOf(`${v}T${asOf.slice(11, 16) || '12:00'}`)} /></Field>
        <Field label="Time"><TimeField label="As of time" value={asOf.slice(11, 16)} onChange={(v) => v && setAsOf(`${asOf.slice(0, 10)}T${v}`)} /></Field>
        <Field label="Notes" className="col-span-2"><input className="input h-10" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. after closing all positions" /></Field>
      </div>
      {balance?.updatedAt && <p className="mt-2 text-[11px] text-ink-400">Last updated {fmtDateTime(balance.updatedAt / 1000, tz)} · day {dayKey(balance.asOf, tz)}</p>}
      {err && <p className="mt-2 text-sm text-down">{err}</p>}
    </Modal>
  );
}
