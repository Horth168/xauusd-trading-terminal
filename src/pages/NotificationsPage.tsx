import { useEffect, useState } from 'react';
import { Bell, BellOff, Check, CheckCircle2, Copy, Send, Server, Smartphone, Trash2, XCircle } from 'lucide-react';
import { Button, PageHeader, SwitchRow, TimeField } from '../components/ui';
import { currentSubscription, disablePush, enablePush, isIOS, isStandalone, pushSupport, testPushDirect, testPushViaScanner } from '../lib/push';
import { useAiConfigLoaded, useAiData } from '../ai/client';
import { removeDoc, useAuth, useCollection, type BaseDoc } from '../lib/db';
import { fmtDateTime } from '../lib/time';
import { useSettings } from '../store/settings';
import type { AnalysisTf } from '../ai/types';
import { BUILTIN_AI_STRATEGIES } from '../ai/strategies';

interface LogDoc extends BaseDoc { title: string; body: string; status: string; type: string; sentAt?: number }
interface DeviceDoc extends BaseDoc { device?: string; endpoint: string }

function Toggle({ on, onChange, label, sub }: { on: boolean; onChange: (v: boolean) => void; label: string; sub?: string }) {
  return <SwitchRow checked={on} onChange={onChange} label={label} hint={sub} />;
}

/** A registered push device; removing it needs a second tap to confirm. */
/** "iPhone · iOS 18.7 · Home Screen app" instead of a raw user-agent string. */
function deviceLabel(raw: string, endpoint: string): string {
  const ios = /OS (\d+)[._](\d+)/.exec(raw);
  const android = /Android (\d+(?:\.\d+)?)/.exec(raw);
  const kind = /iPad/.test(raw) ? 'iPad' : /iPhone/.test(raw) ? 'iPhone' : /Android/.test(raw) ? 'Android phone' : /Mac OS X|Macintosh/.test(raw) ? 'Mac' : /Windows/.test(raw) ? 'Windows PC' : 'Device';
  const os = ios && /iPhone|iPad/.test(raw) ? `iOS ${ios[1]}.${ios[2]}` : android ? `Android ${android[1]}` : '';
  const app = /iPhone|iPad/.test(raw) ? 'Home Screen app' : /Edg\//.test(raw) ? 'Edge' : /Chrome\//.test(raw) ? 'Chrome' : /Firefox\//.test(raw) ? 'Firefox' : /Safari\//.test(raw) ? 'Safari' : '';
  void endpoint;
  return [kind, os, app].filter(Boolean).join(' · ') || 'Device';
}

function DeviceRow({ d }: { d: DeviceDoc }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const name = deviceLabel(d.device ?? '', d.endpoint);
  useEffect(() => { if (!confirm) return; const t = setTimeout(() => setConfirm(false), 4000); return () => clearTimeout(t); }, [confirm]);
  const remove = async () => { setBusy(true); try { await removeDoc('push_subscriptions', d.id); } catch { setBusy(false); setConfirm(false); } };
  return (
    <div className="flex min-h-[52px] items-center gap-3 border-b border-white/5 py-2 text-sm last:border-0">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.05] text-ink-300"><Smartphone size={15} /></span>
      <span className="min-w-0 flex-1 break-words leading-snug text-ink-200 [overflow-wrap:anywhere]" title={d.endpoint}>{name}</span>
      {confirm
        ? <Button variant="danger" className="h-10 shrink-0 px-3 text-xs md:h-8" loading={busy} onClick={remove}>{!busy && <Trash2 size={13} />} Remove</Button>
        : <button className="btn-icon shrink-0 hover:bg-down/10 hover:text-down active:scale-90" onClick={() => setConfirm(true)} title="Remove device" aria-label={`Remove ${name}`}><Trash2 size={15} /></button>}
    </div>
  );
}

export default function NotificationsPage() {
  const tz = useSettings((s) => s.timezone);
  const uid = useAuth((s) => s.user?.uid);
  const { cfg, save } = useAiConfigLoaded();
  const { scanner, scannerOnline } = useAiData();
  const devices = useCollection<DeviceDoc>('push_subscriptions');
  const logs = useCollection<LogDoc>('notification_log');
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const sup = pushSupport();
  const n = cfg.notify;
  const prefs = useSettings((s) => s.notifications);
  const setSettings = useSettings((s) => s.set);
  /** in-app/browser toggles live in Settings; BUY/SELL/TP/SL are mirrored to the scanner config for Web Push */
  const setPref = (patch: Partial<typeof prefs>) => {
    setSettings({ notifications: { ...prefs, ...patch } });
    const mirror: Partial<typeof n> = {};
    if (patch.buy != null) mirror.buy = patch.buy;
    if (patch.sell != null) mirror.sell = patch.sell;
    if (patch.tpHit != null) mirror.tpHit = patch.tpHit;
    if (patch.slHit != null) mirror.slHit = patch.slHit;
    if (Object.keys(mirror).length) setN(mirror);
  };

  useEffect(() => { currentSubscription().then((s) => setSubscribed(!!s)).catch(() => setSubscribed(false)); }, []);
  const act = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key); setMsg(null);
    // iPhone cuts network requests when you leave the app; for the "app closed" test that is expected, not an error.
    let leftApp = false;
    const onHide = () => { if (document.visibilityState === 'hidden') leftApp = true; };
    document.addEventListener('visibilitychange', onHide);
    if (key === 'test10') setMsg({ ok: true, text: 'Close or lock the app now — the test arrives in about 15 seconds.' });
    try { await fn(); setMsg({ ok: true, text: ok }); }
    catch (e: any) {
      const cut = leftApp && /load failed|failed to fetch|network|aborted/i.test(String(e?.message ?? e));
      setMsg(cut ? { ok: true, text: 'You left the app while the test was being sent (that is expected). If the notification appeared, push works on this device.' } : { ok: false, text: String(e.message ?? e) });
    } finally { setBusy(''); document.removeEventListener('visibilitychange', onHide); }
  };
  const setN = (patch: Partial<typeof n>) => save({ notify: { ...n, ...patch } });
  const toggleTf = (tf: AnalysisTf) => setN({ timeframes: n.timeframes.includes(tf) ? n.timeframes.filter((x) => x !== tf) : [...n.timeframes, tf] });

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title="Notifications" subtitle="Get BUY/SELL alerts on your phone even when the app is closed. Alerts never place trades." />

      <section className={`${subscribed ? 'card' : 'card-gold'} p-4 md:p-5`}>
        <div className="flex items-start gap-4">
          <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${subscribed ? 'bg-up/15 text-up' : 'bg-white/[0.05] text-ink-300'}`}>{subscribed ? <Bell size={22} /> : <BellOff size={22} />}</span>
          <div className="min-w-0 flex-1">
            <h2 className="break-words font-semibold text-ink-100">{subscribed ? 'This device receives notifications' : 'Notifications are off on this device'}</h2>
            <p className="mt-0.5 break-words text-sm leading-relaxed text-ink-400">{sup.ok ? (subscribed ? 'Signals from the background scanner will arrive here.' : 'Tap Enable and allow notifications when asked.') : sup.reason}</p>
          </div>
        </div>
        {isIOS() && !isStandalone() && (
          <ol className="mt-4 list-decimal space-y-1 rounded-2xl bg-white/[0.03] p-4 pl-8 text-sm text-ink-300">
            <li>Open this site in <b>Safari</b> (iOS 16.4 or newer).</li><li>Tap <b>Share</b> → <b>Add to Home Screen</b>.</li><li>Open AUREX from the Home Screen icon.</li><li>Come back to this page and tap <b>Enable notifications</b>.</li>
          </ol>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {!subscribed
            ? <Button variant="gold" className="h-11 px-5" disabled={!sup.ok || (!!busy && busy !== 'enable')} loading={busy === 'enable'} onClick={() => act('enable', async () => { await enablePush(); setSubscribed(true); }, 'Notifications enabled on this device.')}>{busy !== 'enable' && <Bell size={16} />} {busy === 'enable' ? 'Enabling…' : 'Enable notifications'}</Button>
            : <Button className="h-11" disabled={!!busy && busy !== 'disable'} loading={busy === 'disable'} onClick={() => act('disable', async () => { await disablePush(); setSubscribed(false); }, 'Notifications disabled on this device.')}>{busy !== 'disable' && <BellOff size={16} />} Disable on this device</Button>}
          {subscribed && <Button className="h-11" disabled={!!busy && busy !== 'test'} loading={busy === 'test'} onClick={() => act('test', () => testPushDirect(), 'Test sent — it should appear within a few seconds.')}>{busy !== 'test' && <Send size={16} />} Send test</Button>}
          {subscribed && <Button className="h-11" disabled={!!busy && busy !== 'test10'} loading={busy === 'test10'} onClick={() => act('test10', () => testPushDirect(15), 'Test sent. If you closed the app, it should already be on your lock screen.')}>{busy !== 'test10' && <Smartphone size={16} />} Test with app closed (15 s)</Button>}
          {subscribed && <Button className="h-11" disabled={(!!busy && busy !== 'scan') || !scannerOnline} loading={busy === 'scan'} title={scannerOnline ? '' : 'Scanner is offline'} onClick={() => act('scan', testPushViaScanner, scanner?.mode === 'cloud' ? 'Requested — the cloud scanner sends it on its next run (within 5 minutes).' : 'Requested — the scanner will send it within seconds.')}>{busy !== 'scan' && <Server size={16} />} Test via scanner</Button>}
        </div>
        {msg && <p className={`animate-in mt-3 flex items-start gap-2 rounded-xl px-3 py-2 text-sm ${msg.ok ? 'bg-up/10 text-up' : 'bg-down/10 text-down'}`}>{msg.ok ? <CheckCircle2 size={16} className="mt-0.5 shrink-0" /> : <XCircle size={16} className="mt-0.5 shrink-0" />}<span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{msg.text}</span></p>}
      </section>

      <section className="card p-4 md:p-5">
        <h2 className="mb-1 font-semibold text-ink-100">What to notify</h2>
        <div className="divide-y divide-white/5">
          <Toggle on={prefs.buy} onChange={(v) => setPref({ buy: v })} label="Confirmed BUY signals" />
          <Toggle on={prefs.sell} onChange={(v) => setPref({ sell: v })} label="Confirmed SELL signals" />
          <Toggle on={prefs.tpHit} onChange={(v) => setPref({ tpHit: v })} label="Take profit hit" sub="TP1, TP2 and TP3" />
          <Toggle on={prefs.slHit} onChange={(v) => setPref({ slHit: v })} label="Stop loss hit" />
          <Toggle on={prefs.priceAlerts} onChange={(v) => setPref({ priceAlerts: v })} label="Price alerts" sub="your price alerts and drawing levels (in the app)" />
          <Toggle on={prefs.analysisUpdates} onChange={(v) => setPref({ analysisUpdates: v })} label="AI analysis updates" sub="when the decision or status changes (in the app)" />
          <Toggle on={n.invalidation} onChange={(v) => setN({ invalidation: v })} label="Signal invalidated" sub="when structure breaks before entry" />
          <Toggle on={n.expiry} onChange={(v) => setN({ expiry: v })} label="Signal expired / missed entry" />
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block"><span className="label">Minimum evidence score: <b className="text-gold-300">{n.minScore}</b></span><input type="range" min={50} max={95} step={5} value={n.minScore} onChange={(e) => setN({ minScore: Number(e.target.value) })} className="h-10 w-full cursor-pointer accent-gold-500 md:h-6" /></label>
          <div><span className="label">Timeframes</span><div className="flex flex-wrap gap-1.5">{(['M1', 'M5', 'M15'] as AnalysisTf[]).map((tf) => <button key={tf} aria-pressed={n.timeframes.includes(tf)} onClick={() => toggleTf(tf)} className={`chip h-10 border border-white/5 px-3.5 hover:bg-white/[0.05] active:scale-95 md:h-9 ${n.timeframes.includes(tf) ? 'on' : ''}`}>{tf}</button>)}</div></div>
          <div className="sm:col-span-2"><span className="label">Strategies</span><div className="flex flex-wrap gap-1.5">
            <button aria-pressed={n.strategies === 'all'} onClick={() => setN({ strategies: 'all' })} className={`chip h-10 border border-white/5 px-3.5 hover:bg-white/[0.05] active:scale-95 md:h-9 ${n.strategies === 'all' ? 'on' : ''}`}>All</button>
            {BUILTIN_AI_STRATEGIES.map((s) => { const sel = n.strategies !== 'all' && n.strategies.includes(s.id); return <button key={s.id} onClick={() => setN({ strategies: sel ? (n.strategies as string[]).filter((x) => x !== s.id) : [...(n.strategies === 'all' ? [] : n.strategies), s.id] })} aria-pressed={sel} className={`chip h-auto min-h-[40px] border border-white/5 px-3.5 py-1.5 text-left leading-snug hover:bg-white/[0.05] active:scale-95 md:min-h-[36px] ${sel ? 'on' : ''}`}>{s.name}</button>; })}
          </div></div>
          <div><span className="label">Quiet from</span><TimeField label="Quiet hours from" placeholder="Off" value={n.quietStart ?? ''} onChange={(v) => setN({ quietStart: v || null })} /></div>
          <div><span className="label">Quiet until</span><TimeField label="Quiet hours until" placeholder="Off" value={n.quietEnd ?? ''} onChange={(v) => setN({ quietEnd: v || null })} /></div>
        </div>
        <p className="mt-4 text-[11px] leading-relaxed text-ink-400">Each signal event is announced once (sent events are remembered). Nothing is sent from stale or closed-market data, or for expired/invalidated signals. In-app and browser notifications use the toggles above; BUY/SELL/TP/SL toggles also sync to the background scanner for Web Push.</p>
      </section>

      <section className="card p-4 md:p-5">
        <h2 className="mb-1 flex items-center gap-2 font-semibold text-ink-100"><Server size={17} /> Cloud scanner — signals while the app is closed</h2>
        <p className="mb-3 text-xs leading-relaxed text-ink-400">Runs the same AI engine on Vercel every 5 minutes (called by a free scheduler) and pushes BUY/SELL, TP and SL events to this phone. No PC needs to stay on. It never places trades.</p>
        <div className={`break-words rounded-2xl p-3 text-sm leading-relaxed [overflow-wrap:anywhere] ${scannerOnline ? 'bg-up/10 text-up' : 'bg-white/[0.03] text-ink-300'}`}>
          {scannerOnline ? `Online · ${scanner?.mode === 'cloud' ? 'cloud' : 'PC'} · ${scanner?.provider ?? scanner?.server ?? ''} · last scan ${scanner?.lastScan ? fmtDateTime(scanner.lastScan, tz) : '—'} · tracking ${scanner?.activeSignals ?? 0} signal(s)` : `Offline${scanner?.updatedAt ? ` since ${fmtDateTime(scanner.updatedAt, tz)}` : ' — not set up yet'}${scanner?.lastError ? ` · ${scanner.lastError}` : ''}`}
        </div>
        {!scannerOnline && (
          <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-ink-300">
            <li>Firebase Console → ⚙ Project settings → Service accounts → <b>Generate new private key</b> → save as <code>scanner/service-account.json</code> on your PC.</li>
            <li>On your PC run <code>npm run push:env -- {uid ?? '<user id>'}</code> — it writes <code>vercel-env.local.txt</code> with every value.</li>
            <li>Vercel → Project → Settings → Environment Variables: add each line from that file, then <b>Redeploy</b>.</li>
            <li>cron-job.org (free): new job → URL and header from the bottom of that file → every 5 minutes.</li>
            <li>Come back here: the status turns <b>Online</b>; tap <b>Test via scanner</b> (arrives within 5 minutes).</li>
          </ol>
        )}
        <p className="mt-3 text-xs leading-relaxed text-ink-400">Your user id (SCANNER_UID):</p>
        <div className="mt-1.5 flex items-center gap-2"><code className="min-w-0 flex-1 break-all rounded-lg bg-ink-900 px-2.5 py-2 text-xs text-ink-200">{uid ?? 'sign in first'}</code>{uid && <button className={`btn-icon hover:bg-white/[0.06] active:scale-90 ${copied ? 'text-up' : ''}`} onClick={() => { navigator.clipboard?.writeText(uid).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {}); }} title={copied ? 'Copied' : 'Copy'} aria-label="Copy scanner user id">{copied ? <Check size={14} /> : <Copy size={14} />}</button>}</div>
      </section>

      <section className="card p-4 md:p-5">
        <h2 className="mb-2 font-semibold text-ink-100">Devices ({devices.items.length})</h2>
        {devices.items.map((d) => <DeviceRow key={d.id} d={d} />)}
        {!devices.items.length && <p className="text-sm leading-relaxed text-ink-400">No devices registered yet. {sup.ok && !subscribed ? 'Enable notifications above to add this one.' : ''}</p>}
      </section>

      <section className="card p-4 md:p-5">
        <h2 className="mb-2 font-semibold text-ink-100">Notification log</h2>
        {logs.items.slice(0, 30).map((l) => (
          <div key={l.id} className="border-b border-white/5 py-2.5 last:border-0">
            <div className="flex items-start gap-2 text-sm"><span className="min-w-0 flex-1 break-words font-medium leading-snug text-ink-100">{l.title}</span><span className="shrink-0 text-[11px] text-ink-400">{fmtDateTime(l.createdAt ?? 0, tz)}</span></div>
            <div className="break-words text-xs text-ink-400">{l.status}</div>
          </div>
        ))}
        {!logs.items.length && <p className="text-sm text-ink-400">Nothing sent yet.</p>}
      </section>
    </div>
  );
}
