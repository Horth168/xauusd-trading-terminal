import { useEffect, useState, type ReactNode } from 'react';
import { signOut } from 'firebase/auth';
import { Bell, Bot, CandlestickChart, CloudUpload, Database, Download, Globe2, LogOut, Moon, Palette, ShieldCheck, Sun, SunMoon, User, Wifi } from 'lucide-react';
import { Field, PageHeader, Segmented } from '../components/ui';
import { useSettings, type NotificationPrefs } from '../store/settings';
import { TIMEZONES } from '../lib/time';
import { TIMEFRAMES } from '../market/timeframes';
import { auth, firebaseConfig, firebaseEnabled } from '../lib/firebase';
import { cloudActive, EXPORTABLE, localCounts, migrateLocalToCloud, readAll, useAuth } from '../lib/db';
import { AiSettingsPanel } from '../ai/ui/AiSettingsPanel';
import { MarketDataPanel } from '../market/MarketDataPanel';
import { serverStatus, type ServerStatus } from '../market/providers';

const SECTIONS = [
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'regional', label: 'Region & currency', icon: Globe2 },
  { id: 'trading', label: 'Trading & chart', icon: CandlestickChart },
  { id: 'market', label: 'Market data', icon: Wifi },
  { id: 'ai', label: 'AI configuration', icon: Bot },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'account', label: 'Account', icon: User },
  { id: 'data', label: 'Data export', icon: Database },
  { id: 'privacy', label: 'Privacy & security', icon: ShieldCheck },
] as const;

function Section({ id, title, desc, children }: { id: string; title: string; desc?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="card scroll-mt-6 p-4 md:p-5">
      <h2 className="font-semibold text-ink-100">{title}</h2>
      {desc && <p className="mt-0.5 text-xs text-ink-400">{desc}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-4 py-1.5">
      <span><span className="block text-sm text-ink-100">{label}</span>{hint && <span className="block text-xs text-ink-400">{hint}</span>}</span>
      <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
        className={`relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200 ${checked ? 'bg-gold-400' : 'bg-ink-600'}`}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-[#fff] shadow transition-transform duration-200 ${checked ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
      </button>
    </label>
  );
}

const NOTIFY: { key: keyof NotificationPrefs; label: string; hint: string }[] = [
  { key: 'buy', label: 'Confirmed BUY signals', hint: 'Only when every mandatory rule is met on fresh data' },
  { key: 'sell', label: 'Confirmed SELL signals', hint: 'Only when every mandatory rule is met on fresh data' },
  { key: 'tpHit', label: 'Take-profit hit', hint: 'TP1 / TP2 / TP3 reached by a tracked signal' },
  { key: 'slHit', label: 'Stop-loss hit', hint: 'A tracked signal reached its stop' },
  { key: 'priceAlerts', label: 'Price alerts', hint: 'Alerts you create on the Alerts page or chart' },
  { key: 'analysisUpdates', label: 'AI analysis updates', hint: 'When the analyst decision changes (e.g. WAIT → BUY setup forming)' },
];

export default function SettingsPage() {
  const s = useSettings();
  const user = useAuth((a) => a.user);
  const [mig, setMig] = useState('');
  const [exporting, setExporting] = useState(false);
  const [server, setServer] = useState<ServerStatus | null>(null);
  const counts = localCounts();
  const localTotal = Object.values(counts).reduce((a, b) => a + b, 0);
  const notifPerm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';

  useEffect(() => { serverStatus().then(setServer); }, []);

  const exportData = async () => {
    setExporting(true);
    try {
      const out: Record<string, unknown> = { app: 'AUREX', exportedAt: new Date().toISOString(), account: user?.email ?? 'local mode' };
      for (const name of EXPORTABLE) out[name] = await readAll(name).catch((e) => ({ error: String(e.message ?? e) }));
      const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `aurex-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } finally { setExporting(false); }
  };

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Settings" subtitle="Preferences sync to your account across devices. Provider keys stay on the server." />
      <div className="grid gap-6 lg:grid-cols-[200px_1fr]">
        <nav className="sticky top-4 hidden self-start lg:block" aria-label="Settings sections">
          {SECTIONS.map((x) => (
            <a key={x.id} href={`#${x.id}`} className="flex h-9 items-center gap-2.5 rounded-lg px-3 text-sm text-ink-300 transition-colors hover:bg-white/[0.04] hover:text-ink-100"><x.icon size={15} /> {x.label}</a>
          ))}
        </nav>

        <div className="min-w-0 space-y-4">
          <Section id="appearance" title="Appearance">
            <Field label="Theme">
              <Segmented value={s.theme ?? 'dark'} onChange={(v) => s.set({ theme: v })} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'System' }]} />
            </Field>
            <p className="mt-2 flex items-center gap-1.5 text-xs text-ink-400">{s.theme === 'light' ? <Sun size={13} /> : s.theme === 'system' ? <SunMoon size={13} /> : <Moon size={13} />} Charts recolour instantly; nothing reloads.</p>
          </Section>

          <Section id="regional" title="Region & currency" desc="Timezone drives chart labels, sessions, journal days and the P&L calendar.">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Timezone"><select className="input" value={s.timezone} onChange={(e) => s.set({ timezone: e.target.value })}>{TIMEZONES.map((z) => <option key={z.id} value={z.id}>{z.label} ({z.id})</option>)}</select></Field>
              <Field label="Display currency" hint="Trades are recorded in USD; other currencies are display conversions.">
                <select className="input" value={s.currency ?? 'USD'} onChange={(e) => s.set({ currency: e.target.value as typeof s.currency })}>
                  {['USD', 'KHR', 'EUR', 'THB'].map((c) => <option key={c}>{c}</option>)}
                </select>
              </Field>
              <Field label="KHR per USD" hint="Used for riel amounts in cashflows"><input type="number" className="input" value={s.khrPerUsd} onChange={(e) => s.set({ khrPerUsd: Number(e.target.value) || 4100 })} /></Field>
            </div>
          </Section>

          <Section id="trading" title="Trading & chart defaults">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Default instrument" hint="AUREX analyses XAU/USD spot"><input className="input" value={s.instrument ?? 'XAUUSD'} onChange={(e) => s.set({ instrument: e.target.value.toUpperCase().slice(0, 12) || 'XAUUSD' })} /></Field>
              <Field label="Default timeframe">
                <select className="input" value={s.defaultTf ?? 'M15'} onChange={(e) => { s.set({ defaultTf: e.target.value }); s.updateChart(0, { tf: e.target.value }); }}>
                  {TIMEFRAMES.filter((t) => ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'].includes(t.id)).map((t) => <option key={t.id} value={t.id}>{t.id}</option>)}
                </select>
              </Field>
              <Field label="Default chart layout">
                <Segmented value={s.layout} onChange={(v) => s.set({ layout: v })} options={[{ value: '1', label: '1 chart' }, { value: '2h', label: '2 side' }, { value: '2v', label: '2 stacked' }, { value: '4', label: '4 charts' }]} />
              </Field>
              <Field label="Contract size (oz per 1.0 lot)" hint="Journal P&L default; check your broker's XAUUSD specification"><input type="number" className="input" value={s.contractSize} onChange={(e) => s.set({ contractSize: Number(e.target.value) || 100 })} /></Field>
            </div>
            <div className="mt-3 border-t border-white/5 pt-2">
              <Toggle checked={s.showSessions} onChange={(v) => s.set({ showSessions: v })} label="Show trading sessions on the chart" />
              <Toggle checked={s.magnet} onChange={(v) => s.set({ magnet: v })} label="Magnet drawings to OHLC" />
              <p className="text-xs text-ink-400">Indicator preferences and saved presets are managed from the chart's indicator panel ({s.indicatorTemplates.length} saved).</p>
            </div>
          </Section>

          <div id="market" className="scroll-mt-6"><MarketDataPanel /></div>

          <div id="ai" className="scroll-mt-6 space-y-3">
            <div className="card flex flex-wrap items-center gap-2 p-4 text-sm">
              <Bot size={16} className="text-gold-400" />
              <span className="text-ink-100">AI language model</span>
              <span className={`ml-auto rounded-full px-2.5 py-0.5 text-xs font-medium ${server?.ai ? 'bg-up/15 text-up' : 'bg-ink-700 text-ink-300'}`}>{server == null ? 'checking…' : server.ai ? 'ANTHROPIC_API_KEY configured' : 'not configured'}</span>
              {server && !server.ai && <p className="w-full text-xs text-ink-400">Without a key the analyst and assistant still work with deterministic, rule-based answers. To enable AI explanations, add ANTHROPIC_API_KEY (and optionally AI_MODEL) in Vercel → Project → Settings → Environment Variables. Keys are never sent to the browser.</p>}
            </div>
            <AiSettingsPanel />
          </div>

          <Section id="notifications" title="Notifications" desc="Never sent twice for the same signal, and never for stale data or expired/invalid signals.">
            <p className="mb-2 text-xs text-ink-400">Browser permission: <b className="text-ink-200">{notifPerm}</b>{notifPerm === 'default' && <button className="ml-2 text-gold-300 underline" onClick={() => Notification.requestPermission()}>Allow</button>}{notifPerm === 'denied' && ' — re-enable it in your browser/site settings.'}</p>
            <div className="divide-y divide-white/5">
              {NOTIFY.map((n) => (
                <Toggle key={n.key} checked={!!s.notifications?.[n.key]} onChange={(v) => s.set({ notifications: { ...s.notifications, [n.key]: v } })} label={n.label} hint={n.hint} />
              ))}
            </div>
          </Section>

          <Section id="account" title="Account & cloud storage">
            {!firebaseEnabled ? (
              <p className="text-xs text-gold-300">Local mode: Firebase web config is not set, so records are stored only in this browser. Add the VITE_FIREBASE_* variables on Vercel to enable sign-in, sync and screenshot storage.</p>
            ) : (
              <div className="space-y-3 text-sm">
                <p className="text-ink-300">Signed in as <b className="text-ink-100">{user?.email}</b><br /><span className="text-xs text-ink-400">Project {firebaseConfig.projectId} · {cloudActive() ? 'syncing with Firestore (offline cache on)' : 'not syncing'}</span></p>
                {localTotal > 0 && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-ink-400">{localTotal} records exist in local mode on this device.</span>
                    <button className="btn h-8 text-xs" onClick={async () => { try { setMig(`Uploaded ${await migrateLocalToCloud()} records.`); } catch (e: any) { setMig(e.message); } }}><CloudUpload size={14} /> Upload to cloud</button>
                    {mig && <span>{mig}</span>}
                  </div>
                )}
                <button className="btn" onClick={() => signOut(auth!)}><LogOut size={14} /> Sign out</button>
              </div>
            )}
          </Section>

          <Section id="data" title="Data export" desc="Download everything you have stored: journal, cashflows, strategies, backtests, scripts, alerts, drawings, signals, conversations and settings.">
            <button className="btn-gold" onClick={exportData} disabled={exporting}><Download size={15} /> {exporting ? 'Preparing…' : 'Export all data (JSON)'}</button>
            <p className="mt-2 text-xs text-ink-400">Journal CSV export is also available on the Journal page.</p>
          </Section>

          <Section id="privacy" title="Privacy & security">
            <ul className="list-disc space-y-1.5 pl-5 text-xs text-ink-300">
              <li>Your journal, cashflows, conversations, strategies, drawings and settings are stored under your own user id and are readable only by you (Firestore security rules).</li>
              <li>Market-data and AI keys live only in the server environment; the browser never receives them.</li>
              <li>AUREX is analysis-only. It has no broker connection and cannot place, modify or close trades.</li>
              <li>AI assistant requests send only the summarised data needed to answer (analysis report, journal aggregates) to the configured AI provider.</li>
            </ul>
          </Section>
        </div>
      </div>
    </div>
  );
}
