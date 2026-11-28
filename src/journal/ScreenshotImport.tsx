import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Camera, CheckCircle2, Copy, FileSpreadsheet, ImagePlus, RotateCcw, ScanText, Trash2, X } from 'lucide-react';
import { Button, Checkbox, Modal, Segmented, Select } from '../components/ui';
import { dialog } from '../components/dialogs';
import { cloudActive, idToken, saveDoc, uploadImage, useCollection } from '../lib/db';
import { useSettings } from '../store/settings';
import { fmtDateTime, tzOffset } from '../lib/time';
import { num, pnlClass, signedUsd } from '../lib/format';
import { grossPnl } from './calc';
import { isCashMovement, type CashFlow, type JournalTrade } from './stats';
import { contractSizeFor, decodeReport, normaliseSymbol, parseReport, reportNet, type ReportCashflow, type ReportSummary } from './mt5Report';
import {
  BROKER_TIMEZONES, applyBrokerTz, brokerTimeToUnix, dedupeExtracted, draftNet, draftProblems, draftToTrade, draftTotals, findExistingDuplicate,
  makeDrafts, pnlCheck, type ExtractField, type ExtractResponse, type ExtractedCashflow, type ReviewDraft,
} from './screenshotParse';

/**
 * "Import from broker screenshot": the user picks MT5 trade-history screenshots, the server (/api/import-trades)
 * transcribes them with Claude vision, and every row lands in a REVIEW list. Nothing is saved until the user
 * reviews and taps "Save N trades". Analysis only — nothing here talks to the broker.
 */

const MAX_IMAGES = 6;
const MAX_DIM = 2000;
/** Vercel rejects request bodies over ~4.5 MB; keep the base64 payload under this. */
const MAX_PAYLOAD = 4_000_000;

interface Shot { id: string; blob: Blob; url: string; base64: string }
type ErrState = { kind: 'not_configured' | 'signin' | 'retry' | 'fatal'; message: string } | null;

async function compress(file: Blob, maxDim: number, quality: number): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff'; // transparent PNGs → white, not black, in JPEG
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode image'))), 'image/jpeg', quality));
}

const toBase64 = (b: Blob) => new Promise<string>((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).replace(/^data:[^;]+;base64,/, ''));
  r.onerror = () => rej(r.error);
  r.readAsDataURL(b);
});

async function makeShot(file: Blob, maxDim = MAX_DIM, quality = 0.85): Promise<Shot> {
  const blob = await compress(file, maxDim, quality);
  return { id: Math.random().toString(36).slice(2), blob, url: URL.createObjectURL(blob), base64: await toBase64(blob) };
}

/** Wall time with seconds in the user's zone for <input type="datetime-local" step="1">. */
const toLocalSec = (sec: number, tz: string) => new Date((sec + tzOffset(tz, sec)) * 1000).toISOString().slice(0, 19);

export function ScreenshotImport({ open, onClose, onUseCsv }: { open: boolean; onClose: () => void; onUseCsv?: () => void }) {
  const tz = useSettings((s) => s.timezone);
  const contract = useSettings((s) => s.contractSize) || 100;
  const trades = useCollection<JournalTrade>('trades');
  const [shots, setShots] = useState<Shot[]>([]);
  const [shotOrder, setShotOrder] = useState<Shot[]>([]); // images as sent (indexes used by drafts)
  const [preparing, setPreparing] = useState(false);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<ErrState>(null);
  const [brokerTz, setBrokerTz] = useState('UTC');
  const [drafts, setDrafts] = useState<ReviewDraft[] | null>(null);
  const [meta, setMeta] = useState<{ warnings: string[]; cashflows: ExtractedCashflow[]; model: string; timezoneVisible: string | null } | null>(null);
  const [attach, setAttach] = useState(true);
  const pickRef = useRef<HTMLInputElement>(null);
  const reportRef = useRef<HTMLInputElement>(null);
  const flows = useCollection<CashFlow>('cashflows');
  /** free MT5/MT4 report import: platform totals (for verification) + deposits/withdrawals/cashback rows */
  const [report, setReport] = useState<ReportState | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const camRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    shots.forEach((s) => URL.revokeObjectURL(s.url));
    setShots([]); setShotOrder([]); setDrafts(null); setMeta(null); setErr(null); setReport(null);
  };

  /** Reads an MT5 "Trade History Report" / MT4 statement (HTML) on this device: free and exact, no AI. */
  const loadReport = async (file: File | undefined) => {
    if (!file) return;
    setLoadingReport(true); setErr(null);
    try {
      const parsed = parseReport(decodeReport(await file.arrayBuffer()));
      if (!parsed.trades.length && !parsed.cashflows.length) {
        setErr({ kind: 'fatal', message: parsed.warnings[0] ?? 'No trades found in that file. Export it from MT5: History, right-click, Report, HTML.' });
        return;
      }
      // normalise broker symbols (XAUUSDm → XAUUSD) before drafting, which upper-cases them
      const rows = parsed.trades.map((t) => ({ ...t, symbol: normaliseSymbol(t.symbol) }));
      const ds = makeDrafts(rows, { brokerTz, contractSize: contract, existing: trades.items }).map((d) => {
        const n: ReviewDraft = { ...d, contractSize: contractSizeFor(d.symbol, contract), source: 'mt5', useBrokerProfit: d.profit != null };
        n.selected = !n.duplicateOf && draftProblems(n, contract).length === 0;
        return n;
      });
      const known = new Set(flows.items.filter(isCashMovement).flatMap((f) => [f.mt5DealId ? String(f.mt5DealId) : '', f.reference ?? '']).filter(Boolean));
      const cash = parsed.cashflows.map((c, i) => {
        const duplicate = (!!c.dealId && known.has(c.dealId)) || (!!c.comment && known.has(c.comment));
        return { ...c, key: `c${i}`, duplicate, selected: !duplicate && c.kind !== 'credit' };
      });
      const warnings = [...parsed.warnings];
      if (parsed.openPositions) warnings.push(`${parsed.openPositions} position${parsed.openPositions === 1 ? ' is' : 's are'} still open in the report: import them after they close.`);
      if (parsed.summary.broker && !/exness/i.test(parsed.summary.broker)) warnings.push(`Broker: ${parsed.summary.broker}. Set its server time zone below before saving (many brokers use UTC+2 / UTC+3).`);
      setDrafts(ds);
      setMeta({ warnings, cashflows: [], model: 'report', timezoneVisible: null });
      setReport({ summary: parsed.summary, fileName: file.name, reportNet: reportNet(parsed.trades), openPositions: parsed.openPositions, cash });
    } catch (e: any) {
      setErr({ kind: 'fatal', message: `Could not read that file (${e?.message ?? e}). Use the HTML report from MT5/MT4.` });
    } finally {
      setLoadingReport(false);
      if (reportRef.current) reportRef.current.value = '';
    }
  };
  useEffect(() => { if (open) setAttach(cloudActive()); }, [open]);
  useEffect(() => () => shots.forEach((s) => URL.revokeObjectURL(s.url)), []); // eslint-disable-line react-hooks/exhaustive-deps

  const close = async () => {
    if (drafts?.some((d) => d.selected) && !(await dialog.confirm({ title: 'Discard this import?', message: 'The trades read from your screenshots have not been saved.', confirmLabel: 'Discard', danger: true }))) return;
    reset(); onClose();
  };

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setPreparing(true); setErr(null);
    try {
      const room = MAX_IMAGES - shots.length;
      const list = [...files].filter((f) => f.type.startsWith('image/')).slice(0, Math.max(0, room));
      if (files.length > room) setErr({ kind: 'fatal', message: `At most ${MAX_IMAGES} screenshots per import — the extra ones were skipped.` });
      const next = [...shots];
      for (const f of list) next.push(await makeShot(f));
      setShots(next);
    } catch (e: any) {
      setErr({ kind: 'fatal', message: `Could not read that image (${e?.message ?? e}).` });
    } finally {
      setPreparing(false);
      if (pickRef.current) pickRef.current.value = '';
      if (camRef.current) camRef.current.value = '';
    }
  };

  /** Shrinks the batch until it fits the server's request-size limit. */
  const fitPayload = async (list: Shot[]): Promise<Shot[]> => {
    const size = (l: Shot[]) => l.reduce((a, s) => a + s.base64.length, 0);
    let out = list;
    for (const [dim, q] of [[1700, 0.78], [1400, 0.7]] as const) {
      if (size(out) <= MAX_PAYLOAD) break;
      out = await Promise.all(out.map((s) => makeShot(s.blob, dim, q)));
    }
    if (size(out) > MAX_PAYLOAD) throw Object.assign(new Error('Those screenshots are too large to send together — import fewer at a time.'), { kind: 'fatal' });
    return out;
  };

  const read = async () => {
    if (!shots.length) return;
    setReading(true); setErr(null);
    try {
      const token = await idToken();
      if (!token) { setErr({ kind: 'signin', message: 'Sign in to use screenshot import — the AI reader runs on the server and needs your account.' }); return; }
      const batch = await fitPayload(shots);
      const res = await fetch('/api/import-trades', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ images: batch.map((s) => ({ mediaType: 'image/jpeg', data: s.base64 })), timezoneHint: tz, brokerHint: 'Exness, MetaTrader 5 mobile' }),
      });
      const j: Partial<ExtractResponse> & { error?: string; message?: string } = await res.json().catch(() => ({}));
      if (res.status === 501 || j.error === 'not_configured') { setErr({ kind: 'not_configured', message: j.message ?? 'Not configured' }); return; }
      if (res.status === 401) { setErr({ kind: 'signin', message: 'Your session expired — sign in again and retry.' }); return; }
      if (res.status === 413) { setErr({ kind: 'retry', message: 'The screenshots are too large to send together — remove some and retry.' }); return; }
      if (!res.ok || !Array.isArray(j.trades)) {
        setErr({ kind: 'retry', message: j.message || (res.status === 429 ? 'Rate limit reached — wait a minute.' : `The screenshot reader failed (${j.error ?? `HTTP ${res.status}`}).`) });
        return;
      }
      const dd = dedupeExtracted(j.trades);
      setShotOrder(shots);
      setDrafts(makeDrafts(dd.trades, { brokerTz, contractSize: contract, existing: trades.items }));
      const warnings = [...(j.warnings ?? []), ...dd.warnings];
      if (dd.merged) warnings.unshift(`${dd.merged} duplicate row${dd.merged === 1 ? '' : 's'} from overlapping screenshots merged.`);
      if (j.timezoneVisible) warnings.push(`The screenshot shows a time zone (${j.timezoneVisible}) — check the broker time zone below.`);
      setMeta({ warnings, cashflows: j.cashflows ?? [], model: j.model ?? '', timezoneVisible: j.timezoneVisible ?? null });
    } catch (e: any) {
      setErr({ kind: e?.kind === 'fatal' ? 'fatal' : 'retry', message: e?.kind === 'fatal' ? e.message : `Could not reach the server (${String(e?.message ?? e).slice(0, 100)}).` });
    } finally {
      setReading(false);
    }
  };

  const changeTz = (v: string) => {
    setBrokerTz(v);
    if (drafts) setDrafts(applyBrokerTz(drafts, v, trades.items));
  };
  const update = (key: string, patch: Partial<ReviewDraft>) => setDrafts((ds) => ds && ds.map((d) => {
    if (d.key !== key) return d;
    const n = { ...d, ...patch };
    n.duplicateOf = findExistingDuplicate({ openTime: n.openTime, closeTime: n.closeTime, entry: n.entry, lots: n.lots, side: n.side, ticket: n.ticket }, trades.items);
    return n;
  }));

  const totals = useMemo(() => draftTotals(drafts ?? [], contract), [drafts, contract]);

  const save = async () => {
    if (!drafts) return;
    const chosen = drafts.filter((d) => d.selected);
    const bad = chosen.filter((d) => draftProblems(d, contract).length);
    if (bad.length) { await dialog.alert({ title: 'Some trades are incomplete', message: `${bad.length} selected trade${bad.length === 1 ? ' is' : 's are'} missing values (marked in red). Fill them in or untick them.` }); return; }
    const cashChosen = report?.cash.filter((c) => c.selected) ?? [];
    if (!chosen.length && !cashChosen.length) return;
    setSaving(true);
    let saved = 0;
    let savedCash = 0;
    try {
      const urls = new Map<number, string>();
      if (attach) {
        const used = [...new Set(chosen.flatMap((d) => d.imageIndexes))].filter((i) => shotOrder[i]);
        for (const i of used) urls.set(i, (await uploadImage(shotOrder[i].blob)).url);
      }
      for (const d of chosen) {
        const shotsFor = d.imageIndexes.map((i) => urls.get(i)).filter((u): u is string => Boolean(u));
        await saveDoc<JournalTrade>('trades', draftToTrade(d, contract, shotsFor) as JournalTrade);
        saved++;
        setDrafts((ds) => ds && ds.map((x) => (x.key === d.key ? { ...x, selected: false, duplicateOf: 'saved' } : x)));
      }
      for (const c of cashChosen) {
        const date = brokerTimeToUnix(c.wallTime, brokerTz);
        if (date == null) continue;
        const dealNum = c.dealId && /^\d{1,15}$/.test(c.dealId) ? Number(c.dealId) : undefined;
        await saveDoc<CashFlow>('cashflows', {
          type: c.kind === 'withdrawal' ? 'withdrawal' : 'deposit', date, amount: c.amount, currency: 'USD', amountUsd: c.amount,
          method: c.kind === 'cashback' ? 'Broker cashback' : 'Broker transfer', reference: c.comment || c.dealId || undefined,
          notes: `Imported from ${report?.summary.broker ?? 'MT'} report`, source: 'mt5', mt5DealId: dealNum,
        } as CashFlow);
        savedCash++;
      }
      await dialog.alert({
        title: `Saved ${saved} trade${saved === 1 ? '' : 's'}${savedCash ? ` and ${savedCash} cash entr${savedCash === 1 ? 'y' : 'ies'}` : ''}`,
        message: report ? 'Trades are in your journal; deposits, withdrawals and cashback are on the Funds page (never counted as trading profit).' : 'They are now in your journal (source: MT5 screenshot). You can edit them there.',
      });
      reset(); onClose();
    } catch (e: any) {
      await dialog.alert({ title: 'Saving stopped', message: `${saved} trade${saved === 1 ? '' : 's'} saved before an error: ${e?.message ?? e}. The rest are still ticked — retry to save them.` });
    } finally {
      setSaving(false);
    }
  };

  const selectedCount = drafts?.filter((d) => d.selected).length ?? 0;
  const cashSelected = report?.cash.filter((c) => c.selected).length ?? 0;
  const footer = drafts ? (
    <>
      <div className="mr-auto min-w-0 self-center text-xs text-ink-400">
        {totals.count} selected · net <span className={`num font-semibold ${pnlClass(totals.net)}`}>{signedUsd(totals.net)}</span> · <span className="text-up">{totals.wins}W</span> / <span className="text-down">{totals.losses}L</span>
      </div>
      <Button variant="gold" className="h-11 md:h-9" loading={saving} disabled={!selectedCount && !cashSelected} onClick={save}>
        {saving ? 'Saving…' : `Save ${selectedCount} trade${selectedCount === 1 ? '' : 's'}${cashSelected ? ` + ${cashSelected} cash` : ''}`}
      </Button>
    </>
  ) : undefined;

  return (
    <Modal open={open} onClose={close} title={report ? 'Import MT5 report' : 'Import trades'} wide footer={footer}>
      {!drafts ? (
        <div className="space-y-4 text-sm">
          <div className="card-gold p-4">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gold-400/15 text-gold-300"><FileSpreadsheet size={19} /></span>
              <div className="min-w-0 flex-1">
                <h3 className="font-semibold text-ink-100">MT5 / MT4 report file <span className="ml-1 rounded-full bg-up/15 px-2 py-0.5 text-[11px] font-semibold text-up">Free · exact</span></h3>
                <p className="mt-1 text-xs leading-relaxed text-ink-400">MT5 on PC: <b className="text-ink-200">History</b>, right-click, <b className="text-ink-200">Report → HTML</b>. A whole month in one file, read on this device with no AI and no cost.</p>
              </div>
            </div>
            <input ref={reportRef} type="file" accept=".html,.htm,text/html" className="hidden" onChange={(e) => loadReport(e.target.files?.[0])} />
            <Button variant="gold" className="mt-3 h-11 w-full md:h-9 md:w-auto" loading={loadingReport} disabled={trades.loading || flows.loading} onClick={() => reportRef.current?.click()}>{!loadingReport && <FileSpreadsheet size={14} />} Choose report file</Button>
          </div>
          <div className="flex items-center gap-3 text-[11px] uppercase tracking-[0.14em] text-ink-500"><span className="h-px flex-1 bg-white/10" />or read screenshots with AI<span className="h-px flex-1 bg-white/10" /></div>
          <p className="text-xs leading-relaxed text-ink-400">
            Add screenshots of MT5 <b className="text-ink-200">History → Positions</b> (or position detail screens). AUREX AI reads side, lots, prices, SL/TP, times, profit,
            commission and swap — you review every trade before anything is saved. Deposits and withdrawals are never turned into trades.
          </p>
          <div className="flex flex-wrap gap-2">
            <input ref={pickRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => addFiles(e.target.files)} />
            <input ref={camRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => addFiles(e.target.files)} />
            <Button className="h-11 md:h-9" loading={preparing} disabled={shots.length >= MAX_IMAGES} onClick={() => pickRef.current?.click()}>{!preparing && <ImagePlus size={14} />} Choose screenshots</Button>
            <Button className="h-11 md:h-9" disabled={preparing || shots.length >= MAX_IMAGES} onClick={() => camRef.current?.click()}><Camera size={14} /> Take photo</Button>
          </div>
          {shots.length > 0 && (
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              {shots.map((s, i) => (
                <div key={s.id} className="relative overflow-hidden rounded-xl border border-white/10 bg-ink-900">
                  <img src={s.url} alt={`Screenshot ${i + 1}`} className="aspect-[9/16] w-full object-cover object-top" />
                  <span className="absolute left-1 top-1 rounded bg-black/70 px-1.5 text-[10px] text-ink-100">{i + 1}</span>
                  <button className="absolute right-1 top-1 flex h-8 w-8 items-center justify-center rounded-full bg-black/70 text-ink-100" aria-label={`Remove screenshot ${i + 1}`}
                    onClick={() => { URL.revokeObjectURL(s.url); setShots(shots.filter((x) => x.id !== s.id)); }} disabled={reading}><X size={14} /></button>
                </div>
              ))}
            </div>
          )}
          <div className="max-w-xs">
            <span className="label">Broker time zone (times shown in the app)</span>
            <Select value={brokerTz} onChange={changeTz} options={BROKER_TIMEZONES} title="Broker time zone" />
            <span className="mt-1.5 block text-[11.5px] leading-snug text-ink-400">MT5 shows broker server time. Exness = UTC+0. Displayed in your zone ({tz}).</span>
          </div>
          {reading && (
            <div className="space-y-2" aria-busy="true">
              <div className="skeleton h-16 rounded-2xl" /><div className="skeleton h-16 rounded-2xl" />
              <p className="text-xs text-ink-400">Reading {shots.length} screenshot{shots.length === 1 ? '' : 's'}… this can take 10–40 seconds.</p>
            </div>
          )}
          <ErrorBox err={err} onRetry={read} onUseCsv={onUseCsv ? () => { reset(); onClose(); onUseCsv(); } : undefined} />
          <Button variant="gold" className="h-11 w-full md:h-9 md:w-auto" loading={reading} disabled={!shots.length || preparing || trades.loading} onClick={read}>
            {!reading && <ScanText size={14} />} {reading ? 'Reading trades…' : `Read trades${shots.length ? ` (${shots.length})` : ''}`}
          </Button>
        </div>
      ) : (
        <>
        {report && <ReportPanel report={report} drafts={drafts} contract={contract} tz={tz} brokerTz={brokerTz}
          onToggleCash={(k, v) => setReport((r) => r && { ...r, cash: r.cash.map((c) => (c.key === k ? { ...c, selected: v } : c)) })} />}
        <Review drafts={drafts} meta={meta} shots={shotOrder} tz={tz} brokerTz={brokerTz} contract={contract} attach={attach}
          onAttach={setAttach} onTz={changeTz} onUpdate={update} onRemove={(k) => setDrafts(drafts.filter((d) => d.key !== k))}
          onBack={() => { setDrafts(null); setMeta(null); setReport(null); }} />
        </>
      )}
    </Modal>
  );
}

function ErrorBox({ err, onRetry, onUseCsv }: { err: ErrState; onRetry: () => void; onUseCsv?: () => void }) {
  if (!err) return null;
  if (err.kind === 'not_configured') {
    return (
      <div className="rounded-xl border border-gold-500/30 bg-gold-500/[0.06] p-3 text-xs leading-relaxed text-ink-300">
        <p className="font-semibold text-gold-300">Screenshot reading is not set up on the server yet</p>
        <ol className="mt-1.5 list-decimal space-y-1 pl-4">
          <li>Create an API key at console.anthropic.com.</li>
          <li>Vercel → your project → Settings → Environment Variables: add <span className="num text-ink-100">ANTHROPIC_API_KEY</span> (optional: <span className="num text-ink-100">AI_VISION_MODEL</span>, default claude-opus-5-5).</li>
          <li>Redeploy, then try again.</li>
        </ol>
        <p className="mt-1.5">Approximate cost: about $0.01–0.05 per screenshot with Claude Opus 5.5. Until then, use CSV import (MT5 desktop → History → right-click → Report, or this app's CSV format).</p>
        {onUseCsv && <button className="btn mt-2 h-11 md:h-9" onClick={onUseCsv}>Import a CSV instead</button>}
      </div>
    );
  }
  return (
    <div className={`flex flex-wrap items-start gap-2 rounded-xl border p-3 text-xs ${err.kind === 'fatal' ? 'border-white/10 bg-ink-800 text-ink-200' : 'border-down/30 bg-down/[0.06] text-ink-200'}`}>
      <AlertTriangle size={14} className="mt-0.5 shrink-0 text-down" />
      <span className="min-w-0 flex-1">{err.message}</span>
      {(err.kind === 'retry' || err.kind === 'signin') && <button className="btn h-9" onClick={onRetry}><RotateCcw size={13} /> Retry</button>}
    </div>
  );
}

function Review({ drafts, meta, shots, tz, brokerTz, contract, attach, onAttach, onTz, onUpdate, onRemove, onBack }: {
  drafts: ReviewDraft[]; meta: { warnings: string[]; cashflows: ExtractedCashflow[]; model: string } | null; shots: Shot[]; tz: string; brokerTz: string; contract: number;
  attach: boolean; onAttach: (v: boolean) => void; onTz: (v: string) => void; onUpdate: (key: string, p: Partial<ReviewDraft>) => void; onRemove: (key: string) => void; onBack: () => void;
}) {
  const allSel = drafts.length > 0 && drafts.every((d) => d.selected || d.duplicateOf || draftProblems(d, contract).length);
  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[220px] flex-1">
          <span className="label">Broker time zone</span>
          <Select value={brokerTz} onChange={onTz} options={BROKER_TIMEZONES} title="Broker time zone" />
        </div>
        <button className="btn h-11 md:h-9" onClick={onBack}><RotateCcw size={13} /> Back to screenshots</button>
      </div>
      <p className="text-xs text-ink-400">
        Check every value against your screenshot. <span className="rounded bg-gold-500/15 px-1 text-gold-300">Gold fields</span> were hard to read; times are shown in your zone ({tz}).
        {meta?.model && <> Read by {meta.model}.</>}
      </p>
      {!!meta?.warnings.length && (
        <ul className="space-y-1 rounded-xl border border-white/10 bg-ink-800/70 p-3 text-xs text-ink-300">
          {meta.warnings.map((w, i) => <li key={i} className="flex gap-1.5"><AlertTriangle size={12} className="mt-0.5 shrink-0 text-gold-400" />{w}</li>)}
        </ul>
      )}
      {!!meta?.cashflows.length && (
        <div className="rounded-xl border border-white/10 bg-ink-800/70 p-3 text-xs text-ink-300">
          <p className="font-medium text-ink-200">Ignored {meta.cashflows.length} balance row{meta.cashflows.length === 1 ? '' : 's'} (not trades)</p>
          <ul className="mt-1 space-y-0.5">{meta.cashflows.map((c, i) => <li key={i} className="break-words">{c.type}{c.amount != null ? ` ${num(c.amount)}` : ''}{c.time ? ` · ${c.time}` : ''} — record deposits/withdrawals under Cash flows.</li>)}</ul>
        </div>
      )}
      {!drafts.length && <div className="card p-6 text-center text-ink-400">No trades were found in these screenshots.</div>}
      {drafts.length > 1 && (
        <Checkbox checked={allSel} label="Select all importable trades" onChange={(v) => drafts.forEach((d) => onUpdate(d.key, { selected: v && !d.duplicateOf && !draftProblems(d, contract).length }))} />
      )}
      {drafts.map((d) => <DraftCard key={d.key} d={d} tz={tz} contract={contract} shots={shots} onUpdate={(p) => onUpdate(d.key, p)} onRemove={() => onRemove(d.key)} />)}
      {drafts.length > 0 && (
        <Checkbox checked={attach} onChange={onAttach} label="Attach the source screenshot to each trade"
          hint={cloudActive() ? 'Stored in your Firebase Storage, shown under "screenshots after".' : 'Local mode: stored inline in this browser (uses storage space).'} />
      )}
    </div>
  );
}

function DraftCard({ d, tz, contract, shots, onUpdate, onRemove }: { d: ReviewDraft; tz: string; contract: number; shots: Shot[]; onUpdate: (p: Partial<ReviewDraft>) => void; onRemove: () => void }) {
  const problems = draftProblems(d, contract);
  const u = (f: ExtractField) => d.uncertain.includes(f);
  const check = pnlCheck({ side: d.side, entry: d.entry, exit: d.exit, lots: d.lots, profit: d.profit }, contract);
  const calc = grossPnl({ side: d.side ?? undefined, entry: d.entry, exit: d.exit, lots: d.lots, contractSize: contract });
  const net = draftNet(d, contract);
  const saved = d.duplicateOf === 'saved';
  const setTime = (field: 'openTime' | 'closeTime', v: string) => onUpdate({ [field]: v ? brokerTimeToUnix(v.replace('T', ' '), tz) : null, timesEdited: true });
  return (
    <div className={`card p-3 ${d.selected ? 'border-gold-500/40' : 'opacity-90'}`}>
      <div className="flex items-start gap-2">
        <Checkbox checked={d.selected} disabled={saved} onChange={(v) => onUpdate({ selected: v })}
          label={<span className="font-medium text-ink-100">{d.symbol}{d.ticket ? <span className="num ml-1 text-ink-400">#{d.ticket}</span> : null}</span>}
          hint={d.closeTime ? `Closed ${fmtDateTime(d.closeTime, tz)}` : undefined} />
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {net != null && <span className={`num text-sm font-semibold ${pnlClass(net)}`}>{signedUsd(net)}</span>}
          <button className="btn-icon" aria-label="Remove row" onClick={onRemove}><Trash2 size={15} /></button>
        </span>
      </div>
      <div className="mt-1 flex flex-wrap gap-1.5 text-[11px]">
        {saved && <Tag tone="up">Saved</Tag>}
        {d.duplicateOf && !saved && <Tag tone="gold"><Copy size={11} /> Already in journal — unticked</Tag>}
        {d.kind !== 'closed_position' && <Tag tone="down">{d.kind === 'open_position' ? 'Open position' : 'Single deal'}</Tag>}
        {problems.map((p) => <Tag key={p} tone="down">{p}</Tag>)}
        {d.imageIndexes.map((i) => shots[i] && <a key={i} href={shots[i].url} target="_blank" rel="noreferrer" className="rounded bg-ink-700 px-1.5 py-0.5 text-ink-300 underline-offset-2 hover:underline">Screenshot {i + 1}</a>)}
      </div>
      <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="col-span-2 sm:col-span-1">
          <span className="label">Side</span>
          <Segmented full value={d.side ?? ('' as any)} options={[{ value: 'buy', label: 'Buy' }, { value: 'sell', label: 'Sell' }]} onChange={(v) => onUpdate({ side: v as 'buy' | 'sell' })} />
          {u('side') && <span className="mt-1 block text-[11px] text-gold-300">check side</span>}
        </div>
        <NumField label="Lots" value={d.lots} onChange={(lots) => onUpdate({ lots })} uncertain={u('lots')} missing={d.lots == null} />
        <NumField label="Open price" value={d.entry} onChange={(entry) => onUpdate({ entry })} uncertain={u('openPrice')} missing={d.entry == null} />
        <NumField label="Close price" value={d.exit} onChange={(exit) => onUpdate({ exit })} uncertain={u('closePrice')} missing={d.exit == null} />
        <NumField label="SL" value={d.sl} onChange={(sl) => onUpdate({ sl })} uncertain={u('sl')} />
        <NumField label="TP" value={d.tp} onChange={(tp) => onUpdate({ tp })} uncertain={u('tp')} />
        <TimeField label={`Open (${tz})`} sec={d.openTime} raw={d.openTimeText} tz={tz} uncertain={u('openTime')} onChange={(v) => setTime('openTime', v)} />
        <TimeField label={`Close (${tz})`} sec={d.closeTime} raw={d.closeTimeText} tz={tz} uncertain={u('closeTime')} missing={d.closeTime == null} onChange={(v) => setTime('closeTime', v)} />
        <NumField label="Broker profit" value={d.profit} onChange={(profit) => onUpdate({ profit, useBrokerProfit: profit != null && d.useBrokerProfit })} uncertain={u('profit')} />
        <NumField label="Commission (as shown)" value={d.commission} onChange={(commission) => onUpdate({ commission })} uncertain={u('commission')} />
        <NumField label="Swap (as shown, − = charge)" value={d.swap} onChange={(swap) => onUpdate({ swap })} uncertain={u('swap')} />
      </div>
      <div className={`mt-2.5 rounded-xl p-2.5 text-xs ${check.mismatch ? 'border border-gold-500/40 bg-gold-500/[0.07]' : 'bg-ink-900/70'}`}>
        <div className="flex flex-wrap justify-between gap-2">
          <span className="text-ink-400">Calculated from prices ({contract}/lot)</span>
          <span className="num text-ink-200">{calc != null ? signedUsd(calc) : '—'}</span>
        </div>
        {check.mismatch && <p className="mt-1 text-gold-300">Broker profit differs by {signedUsd(check.diff ?? 0)} (rounding, partial close or a misread digit?). The broker's figure is used by default.</p>}
        {d.profit != null && (
          <Checkbox className="mt-1" checked={d.useBrokerProfit} onChange={(v) => onUpdate({ useBrokerProfit: v })}
            label={<span className="text-xs">Use broker profit <span className="num">{signedUsd(d.profit)}</span> as gross P&L</span>} />
        )}
      </div>
      {d.rowText && (
        <details className="mt-2 text-[11px] text-ink-400">
          <summary className="cursor-pointer select-none py-1">Text read from the screenshot</summary>
          <p className="num whitespace-pre-wrap break-words rounded-lg bg-ink-900/70 p-2 text-ink-300">{d.rowText}</p>
        </details>
      )}
    </div>
  );
}

function Tag({ tone, children }: { tone: 'up' | 'down' | 'gold'; children: ReactNode }) {
  const cls = tone === 'up' ? 'bg-up/15 text-up' : tone === 'down' ? 'bg-down/15 text-down' : 'bg-gold-500/15 text-gold-300';
  return <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${cls}`}>{children}</span>;
}

const fieldCls = (uncertain?: boolean, missing?: boolean) =>
  `input num ${missing ? '!border-down/60' : uncertain ? '!border-gold-400/70 !bg-gold-500/[0.08]' : ''}`;

function NumField({ label, value, onChange, uncertain, missing }: { label: string; value: number | null; onChange: (v: number | null) => void; uncertain?: boolean; missing?: boolean }) {
  const [text, setText] = useState(value == null ? '' : String(value));
  useEffect(() => {
    const parsed = text.trim() === '' ? null : Number(text.replace(',', '.'));
    if (parsed !== value) setText(value == null ? '' : String(value));
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <label className="block min-w-0">
      <span className="label truncate">{label}{uncertain && <span className="ml-1 text-gold-300">?</span>}</span>
      <input className={fieldCls(uncertain, missing)} inputMode="decimal" value={text} placeholder="—"
        onChange={(e) => {
          const t = e.target.value;
          setText(t);
          const s = t.trim().replace(',', '.');
          if (s === '') onChange(null);
          else if (Number.isFinite(Number(s))) onChange(Number(s));
        }} />
    </label>
  );
}

function TimeField({ label, sec, raw, tz, uncertain, missing, onChange }: { label: string; sec: number | null; raw: string | null; tz: string; uncertain?: boolean; missing?: boolean; onChange: (v: string) => void }) {
  return (
    <label className="col-span-2 block min-w-0">
      <span className="label truncate">{label}{uncertain && <span className="ml-1 text-gold-300">?</span>}</span>
      <input type="datetime-local" step={1} className={fieldCls(uncertain, missing)} value={sec != null ? toLocalSec(sec, tz) : ''} onChange={(e) => onChange(e.target.value)} />
      {raw && <span className="mt-1 block truncate text-[11px] text-ink-400">Shown: {raw}</span>}
    </label>
  );
}

type ReportState = { summary: ReportSummary; fileName: string; reportNet: number; openPositions: number; cash: (ReportCashflow & { key: string; selected: boolean; duplicate: boolean })[] };

/** Report verification + cash rows. The imported total must equal the platform's own "Total Net Profit". */
function ReportPanel({ report, drafts, contract, tz, brokerTz, onToggleCash }: {
  report: ReportState; drafts: ReviewDraft[]; contract: number; tz: string; brokerTz: string; onToggleCash: (key: string, v: boolean) => void;
}) {
  const all = draftTotals(drafts.map((d) => ({ ...d, selected: true })), contract);
  const platform = report.summary.totalNetProfit;
  const matches = platform != null && Math.abs(all.net - platform) < 0.005;
  const dupes = drafts.filter((d) => d.duplicateOf).length;
  const label = { deposit: 'Deposit', withdrawal: 'Withdrawal', cashback: 'Cashback', credit: 'Credit (not money)' } as const;
  return (
    <div className="mb-4 space-y-3">
      <div className={`rounded-2xl border p-3.5 text-sm ${matches ? 'border-up/30 bg-up/[0.06]' : 'border-gold-400/30 bg-gold-400/[0.06]'}`}>
        <div className="flex items-start gap-2.5">
          {matches ? <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-up" /> : <AlertTriangle size={18} className="mt-0.5 shrink-0 text-gold-300" />}
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-ink-100">{drafts.length} closed trades · net <span className={`num ${pnlClass(all.net)}`}>{signedUsd(all.net)}</span></p>
            <p className="mt-0.5 text-xs leading-relaxed text-ink-400">
              {platform != null
                ? <>MT{report.summary.format === 'mt5' ? 5 : 4} report total: <b className="num text-ink-200">{signedUsd(platform)}</b>, {matches ? 'matches exactly.' : 'does not match; check the warnings.'}</>
                : 'The report has no printed total to compare with.'}
              {dupes ? ` ${dupes} already in your journal (unticked).` : ''} {report.summary.broker ? `Broker: ${report.summary.broker}.` : ''}
            </p>
          </div>
        </div>
      </div>
      {report.cash.length > 0 && (
        <div className="rounded-2xl border border-white/[0.07] bg-ink-900/60 p-3.5">
          <p className="text-sm font-semibold text-ink-100">Deposits, withdrawals &amp; cashback</p>
          <p className="mb-2 text-xs text-ink-400">Saved to the Funds page, never counted as trading profit. Times converted from broker time ({brokerTz}) to {tz}.</p>
          <div className="divide-y divide-white/[0.05]">
            {report.cash.map((c) => (
              <Checkbox key={c.key} checked={c.selected} disabled={c.duplicate} onChange={(v) => onToggleCash(c.key, v)}
                label={<span className="flex flex-wrap items-baseline gap-x-2"><span className="font-medium">{label[c.kind]}</span><span className={`num ${c.kind === 'withdrawal' ? 'text-down' : 'text-up'}`}>{c.kind === 'withdrawal' ? '−' : '+'}{num(c.amount)}</span><span className="text-xs text-ink-400">{c.wallTime.slice(0, 16)}</span></span>}
                hint={c.duplicate ? 'Already on your Funds page' : c.comment || undefined} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
