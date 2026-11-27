import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BellPlus, Check, Plus } from 'lucide-react';
import { Modal, Segmented, SwitchRow, Button } from '../components/ui';
import { AurexMark } from '../components/Brand';
import { FeedBadge, PriceTicker } from '../components/FeedStatus';
import { TIMEFRAMES, customTimeframe, getTimeframe } from '../market/timeframes';
import { useFeed } from '../market/feed';
import { providerLabel } from '../market/providers/labels';
import { useSettings } from '../store/settings';
import { createPriceAlert } from '../alerts/engine';
import { num } from '../lib/format';
import { DEFAULT_CHART_PREFS, useChartPrefs, type PriceScaleModeId } from './chartPrefs';

export const FAVORITE_TFS = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'];

/** Short display label for a timeframe id ('M15' → '15m', 'H4' → '4H', 'C45' → '45m*'). */
export function tfLabel(id: string): string {
  try { return getTimeframe(id).label; } catch { return id; }
}

/** Question pre-filled on the assistant page for the chart's current timeframe. */
export function chartQuestion(tfId: string): string {
  const m = /^C(\d+)$/.exec(tfId);
  return `Analyze the XAUUSD ${m ? `${m[1]}-minute` : tfId} chart`;
}

/** Every timeframe (built-in + custom) as a grid, plus "add a custom timeframe". Shared by desktop popover and phone sheet. */
export function TimeframeGrid({ value, onPick, large = false, exclude = [] }: { value: string; onPick: (id: string) => void; large?: boolean; exclude?: string[] }) {
  const customTimeframes = useSettings((s) => s.customTimeframes);
  const set = useSettings((s) => s.set);
  const [customMin, setCustomMin] = useState('');
  const all = [...TIMEFRAMES, ...customTimeframes.map(customTimeframe)].filter((t) => !exclude.includes(t.id));
  const add = () => {
    const m = Number(customMin);
    if (m >= 2 && m <= 10080 && !customTimeframes.includes(m)) set({ customTimeframes: [...customTimeframes, m].sort((a, b) => a - b) });
    setCustomMin('');
    if (m >= 2 && m <= 10080) onPick(`C${m}`);
  };
  return (
    <div>
      <div className={`grid gap-1.5 ${large ? 'grid-cols-4' : 'grid-cols-4 gap-1'}`}>
        {all.map((t) => (
          <button key={t.id} aria-pressed={value === t.id}
            className={`flex items-center justify-center rounded-xl font-mono font-medium transition-all active:scale-95 ${large ? 'h-12 text-[15px]' : 'h-8 text-xs'} ${value === t.id ? 'bg-gold-400/15 text-gold-300 ring-1 ring-gold-400/40' : 'bg-white/[0.04] text-ink-200 hover:bg-white/[0.07]'}`}
            onClick={() => onPick(t.id)}>{t.label}</button>
        ))}
      </div>
      <div className="mt-3 flex gap-1.5 border-t border-white/[0.06] pt-3">
        <input className={`input min-w-0 ${large ? 'text-base' : 'py-1 text-xs'}`} inputMode="numeric" placeholder="Custom minutes, e.g. 45" aria-label="Custom timeframe in minutes"
          value={customMin} onChange={(e) => setCustomMin(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className={`btn shrink-0 px-3 ${large ? 'h-11' : 'h-[38px]'}`} aria-label="Add custom timeframe" disabled={Number(customMin) < 2} onClick={add}><Plus size={15} /></button>
      </div>
      {customTimeframes.length > 0 && <button className="mt-1 min-h-[36px] text-[11.5px] text-ink-400 transition-colors hover:text-down" onClick={() => set({ customTimeframes: [] })}>Clear custom timeframes</button>}
      <p className="mt-1 text-[11px] leading-snug text-ink-400">* custom = aggregated from real lower-timeframe candles</p>
    </div>
  );
}

/** Phone bottom sheet: the seven favourite timeframes as big buttons, then everything else. */
export function TimeframeSheet({ open, onClose, value, onPick }: { open: boolean; onClose: () => void; value: string; onPick: (id: string) => void }) {
  const pick = (id: string) => { onPick(id); onClose(); };
  return (
    <Modal open={open} onClose={onClose} title="Timeframe">
      <div className="grid grid-cols-4 gap-2">
        {FAVORITE_TFS.map((id) => (
          <button key={id} aria-pressed={value === id} onClick={() => pick(id)}
            className={`flex h-14 flex-col items-center justify-center rounded-2xl transition-all active:scale-95 ${value === id ? 'bg-gold-400/15 text-gold-300 ring-1 ring-gold-400/45' : 'bg-white/[0.045] text-ink-100'}`}>
            <span className="font-mono text-[17px] font-semibold leading-none">{tfLabel(id)}</span>
            <span className="mt-1 text-[10px] font-medium text-ink-400">{id}</span>
          </button>
        ))}
      </div>
      <h3 className="mb-2 mt-5 text-[11px] font-semibold uppercase tracking-wider text-ink-400">More timeframes</h3>
      <TimeframeGrid value={value} onPick={pick} large exclude={FAVORITE_TFS} />
    </Modal>
  );
}

/** Instrument sheet: AUREX charts a single instrument — spot XAU/USD from the active independent provider. */
export function SymbolSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const source = useFeed((s) => s.source);
  const description = useFeed((s) => s.symbol.description);
  return (
    <Modal open={open} onClose={onClose} title="Instrument">
      <div className="flex min-h-[64px] items-center gap-3 rounded-2xl bg-gold-400/[0.08] px-4 py-3 ring-1 ring-gold-400/30">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[radial-gradient(circle_at_35%_30%,#3A3222,#15130E)] ring-1 ring-gold-400/45"><AurexMark size={22} /></span>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold text-ink-100">XAUUSD <span className="text-xs font-medium text-ink-400">· SPOT</span></div>
          <div className="text-xs leading-snug text-ink-400">{description}</div>
        </div>
        <Check size={18} className="shrink-0 text-gold-300" />
      </div>
      <div className="mt-4 space-y-2.5 text-sm">
        <div className="flex items-center justify-between gap-3"><span className="text-ink-400">Data source</span><span className="text-right text-ink-100">{providerLabel(source)}</span></div>
        <div className="flex items-center justify-between gap-3"><span className="shrink-0 text-ink-400">Feed</span><span className="min-w-0"><FeedBadge compact /></span></div>
        <div className="flex items-center justify-between gap-3"><span className="shrink-0 text-ink-400">Price</span><span className="min-w-0 overflow-hidden"><PriceTicker /></span></div>
      </div>
      <p className="mt-4 text-[12px] leading-relaxed text-ink-400">AUREX analyses one instrument: spot gold against the US dollar from independent market-data providers (never a broker feed). Change the provider in Settings → Market data.</p>
    </Modal>
  );
}

const SCALE_OPTIONS: { value: PriceScaleModeId; label: string }[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'log', label: 'Log' },
  { value: 'percent', label: 'Percent' },
];

/** Chart display settings (independent of the app theme). */
export function ChartSettingsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const prefs = {
    priceScaleMode: useChartPrefs((s) => s.priceScaleMode),
    crosshairMagnet: useChartPrefs((s) => s.crosshairMagnet),
    showCountdown: useChartPrefs((s) => s.showCountdown),
    showVolume: useChartPrefs((s) => s.showVolume),
    showGrid: useChartPrefs((s) => s.showGrid),
    showWatermark: useChartPrefs((s) => s.showWatermark),
    sessionShading: useChartPrefs((s) => s.sessionShading),
    setPrefs: useChartPrefs((s) => s.setPrefs),
  };
  const showSessions = useSettings((s) => s.showSessions);
  const magnet = useSettings((s) => s.magnet);
  const set = useSettings((s) => s.set);
  return (
    <Modal open={open} onClose={onClose} title="Chart settings">
      <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-400">Price scale</h3>
      <Segmented full value={prefs.priceScaleMode} options={SCALE_OPTIONS} onChange={(v) => prefs.setPrefs({ priceScaleMode: v })} />
      <div className="mt-4 divide-y divide-white/[0.05]">
        <SwitchRow checked={prefs.crosshairMagnet} onChange={(v) => prefs.setPrefs({ crosshairMagnet: v })} label="Crosshair magnet" hint="Snap the crosshair to the candle's open, high, low or close" />
        <SwitchRow checked={magnet} onChange={(v) => set({ magnet: v })} label="Drawing magnet" hint="Snap drawing anchors to OHLC" />
        <SwitchRow checked={prefs.sessionShading} onChange={(v) => prefs.setPrefs({ sessionShading: v })} label="Session shading" hint="Shade London and New York hours behind intraday candles" />
        <SwitchRow checked={prefs.showCountdown} onChange={(v) => prefs.setPrefs({ showCountdown: v })} label="Candle countdown" hint="Time left until the current candle closes, under the price label" />
        <SwitchRow checked={prefs.showVolume} onChange={(v) => prefs.setPrefs({ showVolume: v })} label="Volume" hint="Only drawn when the data source supplies real volume — spot XAU/USD usually has none" />
        <SwitchRow checked={prefs.showGrid} onChange={(v) => prefs.setPrefs({ showGrid: v })} label="Grid lines" />
        <SwitchRow checked={prefs.showWatermark} onChange={(v) => prefs.setPrefs({ showWatermark: v })} label="Symbol watermark" />
      </div>
      <button className="btn-ghost mt-3 h-11 w-full rounded-2xl bg-white/[0.04] text-sm" onClick={() => prefs.setPrefs(DEFAULT_CHART_PREFS)}>Reset chart settings</button>
    </Modal>
  );
}

/** Quick price alert at (or near) the current price; links to the full alerts page. */
export function QuickAlertSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const bid = useFeed((s) => s.tick?.bid);
  const digits = useFeed((s) => s.symbol.digits);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setDone(null); setErr(null);
    const b = useFeed.getState().tick?.bid;
    setValue(b != null ? b.toFixed(digits) : '');
  }, [open, digits]);
  const price = Number(value);
  const valid = value.trim() !== '' && Number.isFinite(price) && price > 0;
  const create = async () => {
    if (!valid) return;
    setBusy(true); setErr(null);
    try {
      await createPriceAlert(price, bid);
      setDone(`Alert set at ${num(price, digits)}`);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const nudge = (d: number) => { const base = Number.isFinite(price) && price > 0 ? price : bid ?? 0; if (base) setValue((base + d).toFixed(digits)); };
  return (
    <Modal open={open} onClose={onClose} title="Price alert">
      <div className="mb-3 flex items-center justify-between gap-3 text-sm">
        <span className="text-ink-400">Current price</span>
        <span className="font-mono font-semibold text-ink-100">{bid != null ? num(bid, digits) : '—'}</span>
      </div>
      <label className="label" htmlFor="quick-alert-price">Alert when XAUUSD reaches</label>
      <div className="flex gap-1.5">
        <button className="btn h-11 shrink-0 px-3 font-mono" onClick={() => nudge(-5)} aria-label="Lower by 5">−5</button>
        <input id="quick-alert-price" className="input min-w-0 text-center font-mono text-base" inputMode="decimal" value={value} onChange={(e) => { setValue(e.target.value.replace(/[^\d.]/g, '')); setDone(null); }} placeholder={bid == null ? 'No live price yet' : ''} />
        <button className="btn h-11 shrink-0 px-3 font-mono" onClick={() => nudge(5)} aria-label="Raise by 5">+5</button>
      </div>
      {bid != null && valid && <p className="mt-1.5 text-[11.5px] text-ink-400">Triggers when price {price > bid ? 'rises above' : price < bid ? 'falls below' : 'crosses'} {num(price, digits)}.</p>}
      {done && <p className="mt-3 flex items-center gap-1.5 text-sm text-up"><Check size={15} /> {done}</p>}
      {err && <p className="mt-3 text-sm text-down">{err}</p>}
      <div className="mt-4 grid grid-cols-2 gap-2">
        <button className="btn h-12 rounded-2xl" onClick={() => { onClose(); navigate('/alerts'); }}>Manage alerts</button>
        <Button variant="gold" className="h-12 rounded-2xl" loading={busy} disabled={!valid} onClick={create}>{!busy && <BellPlus size={16} />} Create alert</Button>
      </div>
    </Modal>
  );
}
