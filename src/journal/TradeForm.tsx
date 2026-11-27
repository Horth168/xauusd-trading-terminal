import { useMemo, useState, type ReactNode } from 'react';
import { ImagePlus, Loader2, Trash2, X } from 'lucide-react';
import { Button, Checkbox, Field, Modal, Select } from '../components/ui';
import { saveDoc, uploadImage, useCollection, removeDoc } from '../lib/db';
import { useSettings } from '../store/settings';
import { dayKey, fromLocalInput, toLocalInput } from '../lib/time';
import { composeTradeTimes, grossFromNet, hasCostBreakdown, inferOverride, resolvePnl, round2 } from './calc';
import type { Emotion, JournalTrade } from './stats';
import { signedUsd, pnlClass } from '../lib/format';

export const EMOTIONS: { id: Emotion; label: string }[] = [
  { id: 'calm', label: '😌 Calm' }, { id: 'confident', label: '💪 Confident' }, { id: 'neutral', label: '😐 Neutral' }, { id: 'fearful', label: '😨 Fearful' },
  { id: 'greedy', label: '🤑 Greedy' }, { id: 'impatient', label: '⏱️ Impatient' }, { id: 'fomo', label: '🏃 FOMO' }, { id: 'revenge', label: '😤 Revenge' }, { id: 'tired', label: '🥱 Tired' },
];

export const TIMEFRAMES = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1'];
const MISTAKE_TAGS = ['No plan', 'FOMO entry', 'Moved SL', 'No SL', 'Early exit', 'Late entry', 'Oversized', 'Overtrading', 'Revenge trade', 'Ignored news'];

type Draft = Partial<JournalTrade> & { dateKey: string; entryHm: string; exitHm: string };

const hm = (sec: number, tz: string) => toLocalInput(sec, tz).slice(11, 16);

function initDraft(trade: Partial<JournalTrade>, tz: string, defaultContract: number): Draft {
  const isNew = !trade.id;
  const now = Math.floor(Date.now() / 1000);
  const t: Partial<JournalTrade> = isNew
    ? { instrument: 'XAUUSD', side: 'buy', lots: 0.1, emotion: 'neutral', source: 'manual', ...trade }
    : { ...trade };
  // Contract size: stored value, else settings default (legacy non-gold symbols were calculated with 1 unit/lot)
  if (t.contractSize == null) t.contractSize = isNew || (t.instrument ?? 'XAUUSD').toUpperCase().startsWith('XAU') ? defaultContract : 1;
  // Legacy records only have the combined `fees` → show it as "other fees" so the total is unchanged
  if (!hasCostBreakdown(t) && t.fees) t.otherFees = t.fees;
  t.pnlOverride = isNew ? Boolean(trade.pnlOverride) : inferOverride(t);
  const close = t.date ?? now;
  const open = typeof t.openTime === 'number' && t.openTime > 0 ? t.openTime : undefined;
  return {
    ...t,
    dateKey: dayKey(open ?? close, tz),
    entryHm: open ? hm(open, tz) : '',
    exitHm: isNew && trade.date == null ? hm(now, tz) : hm(close, tz),
  };
}

export function TradeForm({ trade, onClose }: { trade: Partial<JournalTrade> | null; onClose: () => void }) {
  const tz = useSettings((s) => s.timezone);
  const contract = useSettings((s) => s.contractSize);
  const strategies = useCollection<{ id: string; name: string }>('strategies');
  const [t, setT] = useState<Draft>(() => initDraft(trade ?? {}, tz, contract));
  const [uploading, setUploading] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [netText, setNetText] = useState<string | null>(null);
  const r = useMemo(() => resolvePnl(t), [t]);
  if (!trade) return null;
  const p = (patch: Partial<Draft>) => setT((x) => ({ ...x, ...patch }));
  const n = (v: string) => (v.trim() === '' ? undefined : Number(v.replace(',', '.')));

  const addShots = async (key: 'screenshotsBefore' | 'screenshotsAfter', files: FileList | null) => {
    if (!files?.length) return;
    setUploading(key); setErr(null);
    try {
      const urls: string[] = [];
      for (const f of Array.from(files)) urls.push((await uploadImage(f)).url);
      setT((x) => ({ ...x, [key]: [...(x[key] ?? []), ...urls] }));
    } catch (e: any) { setErr(`Upload failed: ${e?.message ?? e}`); } finally { setUploading(null); }
  };

  const save = async () => {
    if (t.entry == null || t.exit == null || !Number.isFinite(t.entry) || !Number.isFinite(t.exit)) { setErr('Entry and exit price are required.'); return; }
    if (!t.lots || t.lots <= 0) { setErr('Lot size must be greater than 0.'); return; }
    if (!t.contractSize || t.contractSize <= 0) { setErr('Contract size must be greater than 0.'); return; }
    if (r.pnl == null) { setErr('Enter the gross profit/loss.'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t.dateKey)) { setErr('Pick a trade date.'); return; }
    const times = composeTradeTimes(t.dateKey, t.entryHm || undefined, t.exitHm || undefined, (v) => fromLocalInput(v, tz));
    const { dateKey, entryHm, exitHm, ...rest } = t;
    void dateKey; void entryHm; void exitHm;
    setSaving(true);
    try {
      await saveDoc<JournalTrade>('trades', {
        ...(rest as JournalTrade),
        instrument: (t.instrument || 'XAUUSD').toUpperCase(),
        date: times.date, openTime: times.openTime,
        pnl: r.pnl, fees: r.fees, pnlOverride: r.manual,
        strategy: t.strategy?.trim() || undefined,
      });
      onClose();
    } catch (e: any) { setErr(e?.message ?? String(e)); } finally { setSaving(false); }
  };

  const remove = async () => {
    setDeleting(true); setErr(null);
    try { await removeDoc('trades', t.id!); onClose(); } catch (e: any) { setErr(e?.message ?? String(e)); setDeleting(false); }
  };

  const mistakes = (t.mistakes ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const toggleMistake = (m: string) => p({ mistakes: (mistakes.includes(m) ? mistakes.filter((x) => x !== m) : [...mistakes, m]).join(', ') });
  const rollsOver = Boolean(t.entryHm && t.exitHm && t.exitHm < t.entryHm);
  const num = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '' : v);

  return (
    <Modal open onClose={onClose} title={t.id ? 'Edit trade' : 'Record a trade'} wide
      footer={<>
        {t.id && (confirmDelete
          ? <Button variant="danger" className="mr-auto" loading={deleting} disabled={saving} onClick={remove}>{!deleting && <Trash2 size={14} />} Tap to confirm delete</Button>
          : <button className="btn-danger mr-auto" disabled={saving} onClick={() => setConfirmDelete(true)}><Trash2 size={14} /> Delete</button>)}
        <button className="btn" onClick={onClose}>Cancel</button>
        <Button variant="gold" onClick={save} loading={saving} disabled={!!uploading || deleting}>{saving ? 'Saving…' : 'Save trade'}</Button>
      </>}>
      <Section title="Trade">
        <Field label={`Trade date (${tz})`} className="col-span-2"><input type="date" className="input h-10" value={t.dateKey} onChange={(e) => p({ dateKey: e.target.value })} /></Field>
        <Field label="Entry time"><input type="time" className="input h-10" value={t.entryHm} onChange={(e) => p({ entryHm: e.target.value })} /></Field>
        <Field label="Exit time" hint={rollsOver ? 'closes next day' : undefined}><input type="time" className="input h-10" value={t.exitHm} onChange={(e) => p({ exitHm: e.target.value })} /></Field>
        <Field label="Instrument"><input className="input h-10" value={t.instrument ?? ''} onChange={(e) => p({ instrument: e.target.value.toUpperCase() })} /></Field>
        <div>
          <span className="label">Direction</span>
          <div className="flex gap-1 rounded-xl border border-white/[0.06] bg-ink-900/80 p-1" role="radiogroup" aria-label="Direction">
            <button type="button" role="radio" aria-checked={t.side === 'buy'} className={`h-10 flex-1 rounded-lg text-sm font-semibold transition-[background-color,color,transform] duration-200 active:scale-95 md:h-8 ${t.side === 'buy' ? 'bg-up text-obsidian shadow-[0_6px_16px_-8px_rgb(var(--up)/0.8)]' : 'text-ink-300 hover:bg-white/[0.05]'}`} onClick={() => p({ side: 'buy' })}>BUY</button>
            <button type="button" role="radio" aria-checked={t.side === 'sell'} className={`h-10 flex-1 rounded-lg text-sm font-semibold transition-[background-color,color,transform] duration-200 active:scale-95 md:h-8 ${t.side === 'sell' ? 'bg-down text-white shadow-[0_6px_16px_-8px_rgb(var(--down)/0.8)]' : 'text-ink-300 hover:bg-white/[0.05]'}`} onClick={() => p({ side: 'sell' })}>SELL</button>
          </div>
        </div>
        <Num label="Entry price" value={num(t.entry)} onChange={(v) => p({ entry: n(v) })} />
        <Num label="Exit price" value={num(t.exit)} onChange={(v) => p({ exit: n(v) })} />
        <Num label="Stop loss" value={num(t.sl)} onChange={(v) => p({ sl: n(v) ?? null })} />
        <Num label="Take profit" value={num(t.tp)} onChange={(v) => p({ tp: n(v) ?? null })} />
        <Num label="Lot size" value={num(t.lots)} onChange={(v) => p({ lots: n(v) })} />
        <Num label="Contract size" hint="units per lot (gold: 100 oz)" value={num(t.contractSize)} onChange={(v) => p({ contractSize: n(v) })} />
      </Section>

      <Section title="Result (USD)">
        <div className="col-span-2 md:col-span-4">
          <Checkbox checked={Boolean(t.pnlOverride)} onChange={(v) => p({ pnlOverride: v, pnl: v ? (t.pnl ?? r.calculated ?? undefined) : t.pnl })}
            label="Use my broker's actual result" hint="Manual P&L override — type the gross or net P&L your broker shows" />
        </div>
        {t.pnlOverride ? (
          <Num label="Gross P&L" hint={r.calculated != null ? <>calculated {signedUsd(r.calculated)}</> : 'before costs'} value={num(t.pnl)} onChange={(v) => p({ pnl: n(v) })} />
        ) : (
          <Field label="Gross P&L" hint="(exit − entry) × lots × contract">
            <div className={`input flex h-10 items-center font-mono ${pnlClass(r.calculated ?? 0)}`}>{r.calculated != null ? signedUsd(r.calculated) : '—'}</div>
          </Field>
        )}
        <Num label="Commission" hint="charge = positive" value={num(t.commission)} onChange={(v) => p({ commission: n(v) })} />
        <Num label="Swap" hint="charge +, credit −" value={num(t.swap)} onChange={(v) => p({ swap: n(v) })} />
        <Num label="Other fees" value={num(t.otherFees)} onChange={(v) => p({ otherFees: n(v) })} />
        {t.pnlOverride ? (
          <Field label="Net P&L" hint="sets gross = net + costs">
            <input type="number" inputMode="decimal" step="any" className="input h-10 font-mono" value={netText ?? (r.net ?? '')}
              onChange={(e) => { setNetText(e.target.value); const x = n(e.target.value); if (x != null && Number.isFinite(x)) p({ pnl: grossFromNet(x, t) }); }}
              onBlur={() => setNetText(null)} />
          </Field>
        ) : (
          <Field label="Net P&L" hint="gross − commission − swap − fees">
            <div className={`input flex h-10 items-center font-mono font-semibold ${pnlClass(r.net ?? 0)}`}>{r.net != null ? signedUsd(r.net) : '—'}</div>
          </Field>
        )}
        <Field label="Total costs"><div className="input flex h-10 items-center font-mono text-ink-300">{signedUsd(round2(r.fees))}</div></Field>
        <Field label="Trade result">
          <Select<'' | NonNullable<JournalTrade['result']>> label="Trade result" value={t.result ?? ''} onChange={(v) => p({ result: v || undefined })}
            options={[{ value: '', label: 'Auto', hint: 'from net P&L' }, { value: 'win', label: 'Win' }, { value: 'loss', label: 'Loss' }, { value: 'breakeven', label: 'Break-even' }]} />
        </Field>
      </Section>

      <Section title="Context">
        <Field label="Strategy" className="col-span-2">
          <input className="input h-10" list="strategy-list" value={t.strategy ?? ''} onChange={(e) => p({ strategy: e.target.value })} placeholder="e.g. London breakout" />
          <datalist id="strategy-list">{strategies.items.map((s) => <option key={s.id} value={s.name} />)}</datalist>
        </Field>
        <Field label="Timeframe">
          <input className="input h-10" list="tf-list" value={t.timeframe ?? ''} onChange={(e) => p({ timeframe: e.target.value.toUpperCase() })} placeholder="M15" />
          <datalist id="tf-list">{TIMEFRAMES.map((x) => <option key={x} value={x} />)}</datalist>
        </Field>
        <Field label="Emotional state">
          <Select<Emotion> label="Emotional state" value={t.emotion ?? 'neutral'} onChange={(v) => p({ emotion: v })} options={EMOTIONS.map((x) => ({ value: x.id, label: x.label }))} />
        </Field>
        <div className="col-span-2 md:col-span-4">
          <span className="label">Mistakes</span>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {MISTAKE_TAGS.map((m) => (
              <button key={m} type="button" aria-pressed={mistakes.includes(m)} onClick={() => toggleMistake(m)} className={`min-h-[40px] rounded-full border px-3.5 text-xs transition-[background-color,border-color,color,transform] duration-200 active:scale-95 md:min-h-[34px] ${mistakes.includes(m) ? 'border-down/50 bg-down/15 text-down' : 'border-white/10 text-ink-300 hover:border-white/20 hover:bg-white/[0.04]'}`}>{m}</button>
            ))}
          </div>
          <input className="input h-10" value={t.mistakes ?? ''} onChange={(e) => p({ mistakes: e.target.value })} placeholder="Comma-separated, or pick above" />
        </div>
        <Field label="Lessons learned" className="col-span-2"><textarea className="input min-h-[72px]" value={t.lessons ?? ''} onChange={(e) => p({ lessons: e.target.value })} placeholder="What will you do differently next time?" /></Field>
        <Field label="Notes" className="col-span-2"><textarea className="input min-h-[72px]" value={t.notes ?? ''} onChange={(e) => p({ notes: e.target.value })} placeholder="Why did you take it? What went well?" /></Field>
      </Section>

      <Section title="Screenshots">
        <div className="col-span-2 md:col-span-4 grid gap-3 md:grid-cols-2">
          <ShotGroup label="Before entry" urls={t.screenshotsBefore ?? []} busy={uploading === 'screenshotsBefore'} onAdd={(f) => addShots('screenshotsBefore', f)} onRemove={(i) => p({ screenshotsBefore: (t.screenshotsBefore ?? []).filter((_, k) => k !== i) })} />
          <ShotGroup label="After exit" urls={t.screenshotsAfter ?? []} busy={uploading === 'screenshotsAfter'} onAdd={(f) => addShots('screenshotsAfter', f)} onRemove={(i) => p({ screenshotsAfter: (t.screenshotsAfter ?? []).filter((_, k) => k !== i) })} />
          {(t.screenshots?.length ?? 0) > 0 && (
            <ShotGroup label="Other screenshots" urls={t.screenshots ?? []} onRemove={(i) => p({ screenshots: (t.screenshots ?? []).filter((_, k) => k !== i) })} />
          )}
        </div>
      </Section>
      {err && <p className="animate-in mt-3 break-words rounded-xl bg-down/10 px-3 py-2 text-sm text-down">{err}</p>}
    </Modal>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-5 last:mb-0">
      <h3 className="eyebrow mb-2">{title}</h3>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{children}</div>
    </section>
  );
}

function Num({ label, value, onChange, hint }: { label: string; value: number | string; onChange: (v: string) => void; hint?: ReactNode }) {
  return (
    <Field label={label} hint={hint}>
      <input type="number" inputMode="decimal" step="any" className="input h-10 font-mono" value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

function ShotGroup({ label, urls, busy, onAdd, onRemove }: { label: string; urls: string[]; busy?: boolean; onAdd?: (f: FileList | null) => void; onRemove: (i: number) => void }) {
  return (
    <div className="card-quiet p-3">
      <span className="label">{label}</span>
      <div className="flex flex-wrap gap-2">
        {urls.map((u, i) => (
          <div key={i} className="relative">
            <a href={u} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg transition-transform duration-200 hover:scale-[1.03] active:scale-95"><img src={u} alt={`${label} ${i + 1}`} className="h-20 w-28 rounded-lg border border-ink-700 object-cover" /></a>
            <button type="button" aria-label="Remove screenshot" className="absolute -right-2 -top-2 flex h-7 w-7 items-center justify-center rounded-full bg-down text-white shadow transition-transform active:scale-90" onClick={() => onRemove(i)}><X size={13} /></button>
          </div>
        ))}
        {onAdd && (
          <label className={`flex h-20 w-28 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-ink-500 text-xs text-ink-400 transition-[border-color,color,background-color,transform] duration-200 hover:border-gold-500 hover:bg-gold-500/[0.04] hover:text-gold-300 active:scale-95 ${busy ? 'pointer-events-none opacity-70' : ''}`} aria-busy={busy || undefined}>
            {busy ? <Loader2 size={16} className="animate-spin" /> : <ImagePlus size={16} />} {busy ? 'Uploading…' : 'Add image'}
            <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { onAdd(e.target.files); e.target.value = ''; }} />
          </label>
        )}
      </div>
    </div>
  );
}
