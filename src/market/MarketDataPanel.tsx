import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, CircleDashed, Loader2, PlugZap, RefreshCw, XCircle } from 'lucide-react';
import { Button, Field, Segmented } from '../components/ui';
import { FeedBadge } from '../components/FeedStatus';
import { useSettings } from '../store/settings';
import { feed, useFeed } from './feed';
import { PROVIDERS, serverStatus, type ServerStatus } from './providers';
import { fmtAge } from './constants';
import type { FeedKind, FeedMode } from './types';

const SETUP: Record<FeedKind, { env?: string; how: string; limits: string }> = {
  pyth: {
    env: 'PYTH_API_KEY',
    how: 'Create a Pyth Terminal account at app.pyth.com → "View your API key". Add it on Vercel as PYTH_API_KEY (server-side). Sign in to AUREX to use it.',
    limits: 'Since the Aug 2026 Pyth Core upgrade every Hermes request needs a key; ongoing use is a paid plan (trial included). Streams aggregate oracle prices (no bid/ask, no volume). H4 candles are built from H1.',
  },
  twelvedata: {
    env: 'TWELVEDATA_API_KEY',
    how: 'Get a free key at twelvedata.com → add it on Vercel as TWELVEDATA_API_KEY (server-side, never VITE_).',
    limits: 'Free plan: 8 requests/minute and 800/day for the whole key; WebSocket is trial-only, so prices are polled. No bid/ask or volume for XAU/USD.',
  },
  goldapi: {
    how: 'No key needed.',
    limits: 'Latest spot price only — no candles, so charts, AI analysis and backtests need Twelve Data or Pyth.',
  },
};

function Dot({ ok }: { ok: boolean | null }) {
  if (ok == null) return <CircleDashed size={14} className="text-ink-400" />;
  return ok ? <CheckCircle2 size={14} className="text-up" /> : <XCircle size={14} className="text-down" />;
}

export function MarketDataPanel() {
  const s = useSettings();
  const providers = useFeed((f) => f.providers);
  const source = useFeed((f) => f.source);
  const tick = useFeed((f) => f.tick);
  const age = useFeed((f) => f.ageSec);
  const hours = useFeed((f) => f.hours);
  const [server, setServer] = useState<ServerStatus | null>(null);
  const [testing, setTesting] = useState<FeedKind | null>(null);
  const [tests, setTests] = useState<Partial<Record<FeedKind, { ok: boolean; msg: string }>>>({});

  useEffect(() => { serverStatus(true).then(setServer); }, []);

  const test = async (k: FeedKind) => {
    setTesting(k);
    const p = PROVIDERS[k];
    const t0 = performance.now();
    try {
      let msg: string;
      if (p.caps.history) {
        const bars = await p.history!('M5', { count: 3 });
        if (!bars.length) throw new Error('no candles returned');
        const last = bars[bars.length - 1];
        msg = `OK · ${bars.length} M5 candles · last close ${last.close.toFixed(2)} at ${new Date(last.time * 1000).toISOString().slice(11, 16)} UTC`;
      } else {
        const q = await p.quote!();
        msg = `OK · price ${q.bid.toFixed(2)} · ${fmtAge((Date.now() - q.time) / 1000)} old`;
      }
      setTests((x) => ({ ...x, [k]: { ok: true, msg: `${msg} · ${Math.round(performance.now() - t0)} ms` } }));
    } catch (e: any) {
      setTests((x) => ({ ...x, [k]: { ok: false, msg: e?.status === 401 ? 'Unauthorized — sign in, and check the server key/plan.' : e?.message ?? String(e) } }));
    } finally { setTesting(null); }
  };

  const configured = (k: FeedKind): boolean | null => (k === 'goldapi' ? true : server ? (server.reachable ? server[k] : null) : null);

  return (
    <section className="card space-y-4 p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-ink-100">Market data</h2>
        <FeedBadge compact />
      </div>

      <div className="grid grid-cols-2 gap-3 rounded-xl border border-white/5 bg-ink-900/70 p-3.5 text-xs sm:grid-cols-4">
        <div><div className="text-ink-400">Current source</div><div className="mt-0.5 font-medium text-ink-100">{source ? PROVIDERS[source].label : '—'}</div></div>
        <div><div className="text-ink-400">Last price</div><div className="mt-0.5 font-mono text-ink-100">{tick ? tick.bid.toFixed(2) : '—'}</div></div>
        <div><div className="text-ink-400">Price age</div><div className="mt-0.5 font-mono text-ink-100">{age != null ? fmtAge(age) : '—'}</div></div>
        <div><div className="text-ink-400">Market</div><div className="mt-0.5 text-ink-100">{hours ? (hours.open ? 'Open' : 'Closed') : '—'}<span className="text-ink-400"> · {hours?.source === 'pyth-schedule' ? 'Pyth schedule' : 'local schedule'}</span></div></div>
      </div>

      <Field label="Provider" hint="Auto picks the best available: Pyth (streamed) → Twelve Data (polled) → gold-api.com (price only).">
        <Segmented<FeedMode> value={s.feedMode} onChange={(v) => s.set({ feedMode: v })} options={[
          { value: 'auto', label: 'Auto' }, { value: 'pyth', label: 'Pyth' }, { value: 'twelvedata', label: 'Twelve Data' }, { value: 'goldapi', label: 'Quote only' },
        ]} full />
      </Field>

      <div className="space-y-2">
        {(['pyth', 'twelvedata', 'goldapi'] as FeedKind[]).map((k) => {
          const p = PROVIDERS[k];
          const h = providers[k];
          const t = tests[k];
          return (
            <div key={k} className={`rounded-2xl border p-3.5 text-xs transition-colors duration-300 ${source === k ? 'border-gold-400/35 bg-[linear-gradient(160deg,rgb(var(--gold-400)/0.10),rgb(var(--ink-900)/0.6))]' : 'border-white/[0.06] bg-ink-900/60'}`}>
              <div className="flex flex-wrap items-center gap-2">
                <Dot ok={configured(k)} />
                <span className="font-semibold text-ink-100">{p.label}</span>
                <span className="text-ink-400">{p.description}</span>
                {source === k && <span className="rounded-full bg-gold-500/15 px-2 py-0.5 text-[10px] font-semibold text-gold-300">ACTIVE</span>}
                <Button className="ml-auto !h-9 px-3 text-xs" onClick={() => test(k)} loading={testing === k} disabled={configured(k) === false}>
                  {testing !== k && <PlugZap size={13} />} Test
                </Button>
              </div>
              <div className="mt-2 grid gap-1.5 text-ink-400 sm:grid-cols-3">
                <span>Key: {SETUP[k].env ? (configured(k) == null ? 'checking…' : configured(k) ? <b className="text-up">configured on server</b> : <b className="text-down">{SETUP[k].env} not set</b>) : 'not required'}</span>
                <span>Last success: {h.lastOk ? `${fmtAge((Date.now() - h.lastOk) / 1000)} ago` : 'never this session'}</span>
                <span>Latency: {h.latencyMs != null ? `${h.latencyMs} ms` : '—'}{h.failures ? ` · ${h.failures} failures` : ''}</span>
              </div>
              {h.lastError && <p className="mt-1 text-down">Last error: {h.lastError}</p>}
              {t && <p className={`mt-1 flex items-start gap-1.5 ${t.ok ? 'text-up' : 'text-down'}`}>{t.ok ? <CheckCircle2 size={13} className="mt-px shrink-0" /> : <XCircle size={13} className="mt-px shrink-0" />}{t.msg}</p>}
              <p className="mt-1.5 text-ink-400"><span className="text-ink-300">Setup:</span> {SETUP[k].how}</p>
              <p className="mt-0.5 text-ink-500">{SETUP[k].limits}</p>
            </div>
          );
        })}
      </div>

      <Field label="Polling interval for polled providers (seconds)" className="max-w-xs" hint="Twelve Data free plan: 8 requests/min for the whole key. 60 s leaves room for history loads.">
        <input type="number" min={30} className="input" value={s.pollSeconds} onChange={(e) => s.set({ pollSeconds: Math.max(30, Number(e.target.value) || 60) })} />
      </Field>

      <p className="flex items-start gap-2 rounded-xl bg-gold-500/10 p-3 text-xs text-gold-200">
        <AlertTriangle size={14} className="mt-0.5 shrink-0" />
        These are independent spot XAU/USD prices, not your broker's quote. A broker's XAUUSD CFD can differ by its spread,
        markup and server clock — always check the price on your trading platform before acting. AUREX never places trades.
      </p>
      <Button onClick={() => { serverStatus(true).then(setServer); feed.restart(); }}><RefreshCw size={14} /> Reconnect now</Button>
    </section>
  );
}
