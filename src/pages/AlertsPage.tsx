import { useState } from 'react';
import { Bell, BellOff, Plus, Trash2 } from 'lucide-react';
import { Button, Checkbox, Empty, Field, Modal, PageHeader, Segmented, Select, type SelectOption } from '../components/ui';
import { removeDoc, saveDoc } from '../lib/db';
import { requestNotificationPermission, useAlerts, type AlertDoc } from '../alerts/engine';
import { BUILTINS, defaultParams } from '../indicators/builtins';
import { STRATEGIES } from '../backtest/strategies';
import { useScripts } from '../indicators/registry';
import { InputControl } from '../chart/IndicatorDialogs';
import { TIMEFRAMES } from '../market/timeframes';
import { useFeed } from '../market/feed';
import { useSettings } from '../store/settings';
import { fmtDateTime } from '../lib/time';

export default function AlertsPage() {
  const { alerts, log, drawingAlerts, setDrawingAlerts } = useAlerts();
  const tz = useSettings((s) => s.timezone);
  const [editing, setEditing] = useState<Partial<AlertDoc> | null>(null);
  const [perm, setPerm] = useState(typeof Notification !== 'undefined' ? Notification.permission : 'unsupported');
  const [asking, setAsking] = useState(false);

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Alerts" subtitle="Notifications only — this app never places or executes trades"
        actions={<button className="btn-gold" onClick={() => setEditing({ kind: 'price', condition: 'above', once: true, active: true })}><Plus size={14} /> New alert</button>} />

      <div className="card mb-4 space-y-3 p-4 text-xs text-ink-300 md:p-5">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm">Browser notifications: <b className={perm === 'granted' ? 'text-up' : 'text-gold-300'}>{perm}</b></span>
          {perm !== 'granted' && perm !== 'unsupported' && <Button loading={asking} onClick={async () => { setAsking(true); try { setPerm(await requestNotificationPermission() as any); } finally { setAsking(false); } }}>Enable notifications</Button>}
        </div>
        <Checkbox checked={drawingAlerts} onChange={setDrawingAlerts} label="Alert when price crosses my Entry / Stop Loss / Take Profit / position drawings" />
        <p className="leading-relaxed text-ink-400">Alerts are evaluated by this app while it is open (in a tab or the installed PWA) and connected to a live feed. Indicator and strategy alerts trigger only on <b>closed</b> candles. On iPhone, web push requires iOS 16.4+ with the app installed to the Home Screen; alerts do not fire while the app is fully closed because there is no always-on server.</p>
      </div>

      {!alerts.length ? <Empty>No alerts yet. Create one here, or use the alarm-clock tool on the chart to click a price level.</Empty> : (
        <div className="card overflow-x-auto overscroll-x-contain">
          <table className="table-x text-xs">
            <thead><tr><th>Status</th><th>Type</th><th>Condition</th><th>Message</th><th>Last triggered</th><th /></tr></thead>
            <tbody>{alerts.map((a) => (
              <tr key={a.id}>
                <td className="!py-1"><button className={`btn-icon ${a.active ? 'text-up' : 'text-ink-500'}`} title={a.active ? 'Active — click to pause' : 'Paused — click to activate'} aria-label={a.active ? 'Pause alert' : 'Activate alert'} onClick={() => saveDoc<AlertDoc>('alerts', { ...a, active: !a.active })}>{a.active ? <Bell size={14} /> : <BellOff size={14} />}</button></td>
                <td>{a.kind}</td>
                <td className="cursor-pointer hover:text-gold-300" onClick={() => setEditing(a)}>{describe(a)}</td>
                <td className="max-w-[240px] truncate" title={a.message}>{a.message}</td>
                <td>{a.lastTriggered ? fmtDateTime(a.lastTriggered / 1000, tz) : '—'} {a.triggerCount ? `(${a.triggerCount}×)` : ''}</td>
                <td className="!py-1"><button className="btn-icon hover:text-down" title="Delete alert" aria-label="Delete alert" onClick={() => removeDoc('alerts', a.id)}><Trash2 size={14} /></button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}

      {log.length > 0 && (
        <div className="card mt-4 p-4 md:p-5">
          <h3 className="mb-2 text-sm font-semibold text-ink-100">Triggered this session</h3>
          <div className="stagger">{log.map((l) => <div key={l.id} className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 border-b border-white/[0.05] py-2 text-xs last:border-0"><span className="shrink-0 text-ink-400">{fmtDateTime(l.time / 1000, tz)}</span><span className="min-w-0 break-words text-gold-300">{l.title}</span><span className="min-w-0 break-words">{l.body}</span></div>)}</div>
        </div>
      )}
      {editing && <AlertForm a={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function describe(a: AlertDoc) {
  if (a.kind === 'price') return `Price ${a.condition} ${a.price}`;
  if (a.kind === 'indicator') return `${a.indicator?.type} ${a.plotId ?? ''} ${a.condition} ${a.level} on ${a.tf} close`;
  return `${a.indicator?.type} ${a.signal} signal on ${a.tf} close`;
}

function AlertForm({ a, onClose }: { a: Partial<AlertDoc>; onClose: () => void }) {
  const scripts = useScripts((s) => s.scripts);
  const bid = useFeed((s) => s.tick?.bid);
  const [f, setF] = useState<Partial<AlertDoc>>({ tf: 'M15', message: '', price: bid ? Math.round(bid) : undefined, ...a });
  const p = (x: Partial<AlertDoc>) => setF((o) => ({ ...o, ...x }));
  const sources = [
    ...BUILTINS.filter((b) => !b.transformsCandles).map((b) => ({ id: b.id, name: b.name, inputs: b.inputs, group: 'Indicators' })),
    ...STRATEGIES.map((s) => ({ id: s.id, name: `Strategy: ${s.name}`, inputs: s.inputs, group: 'Strategies' })),
    ...scripts.map((s) => ({ id: `custom:${s.id}`, name: `My: ${s.name}`, inputs: s.inputs, group: 'My scripts' })),
  ];
  const sourceOptions: SelectOption<string>[] = sources.map((s) => ({ value: s.id, label: s.name, group: s.group }));
  const [saving, setSaving] = useState(false);
  const src = sources.find((s) => s.id === f.indicator?.type);
  const pickSource = (id: string) => { const s = sources.find((x) => x.id === id)!; p({ indicator: { type: id, params: defaultParams(s) } }); };
  const save = async () => {
    if (f.kind === 'price' && !Number.isFinite(f.price)) return;
    if (f.kind !== 'price' && !f.indicator) return;
    setSaving(true);
    try {
      await saveDoc<AlertDoc>('alerts', { active: true, once: false, ...f } as AlertDoc);
      await requestNotificationPermission();
      onClose();
    } finally { setSaving(false); }
  };
  return (
    <Modal open onClose={onClose} title={f.id ? 'Edit alert' : 'New alert'} footer={<><button className="btn" onClick={onClose}>Cancel</button><Button variant="gold" onClick={save} loading={saving}>Save alert</Button></>}>
      <div className="space-y-3">
        <Segmented full value={f.kind ?? 'price'} onChange={(v) => p({ kind: v, ...(v !== 'price' && !f.indicator ? { indicator: { type: 'rsi', params: defaultParams(BUILTINS.find((b) => b.id === 'rsi')!) }, level: 70, condition: 'cross', signal: 'any' } : {}) })}
          options={[{ value: 'price', label: 'Price' }, { value: 'indicator', label: 'Indicator level' }, { value: 'signal', label: 'Entry signal' }]} />
        {f.kind === 'price' ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Condition"><Select<NonNullable<AlertDoc['condition']>> value={f.condition} onChange={(v) => p({ condition: v })} title="Condition" options={[{ value: 'above', label: 'Crosses above' }, { value: 'below', label: 'Crosses below' }, { value: 'cross', label: 'Crosses (either way)' }]} /></Field>
            <Field label="Price" hint={bid ? `current ${bid.toFixed(2)}` : undefined}><input type="number" step="0.01" className="input" value={f.price ?? ''} onChange={(e) => p({ price: Number(e.target.value) })} /></Field>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Indicator / strategy" className="col-span-2 sm:col-span-1"><Select value={f.indicator?.type} onChange={pickSource} options={sourceOptions} title="Indicator or strategy" /></Field>
              <Field label="Timeframe"><Select value={f.tf} onChange={(v) => p({ tf: v })} options={TIMEFRAMES.map((t) => ({ value: t.id, label: t.id }))} title="Timeframe" /></Field>
              {src?.inputs.map((d) => <Field key={d.id} label={d.label}><InputControl def={d} value={f.indicator?.params[d.id] ?? d.default} onChange={(v) => p({ indicator: { ...f.indicator!, params: { ...f.indicator!.params, [d.id]: v } } })} /></Field>)}
            </div>
            {f.kind === 'indicator' ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Field label="Plot id" hint="e.g. rsi, macd, k, adx" className="col-span-2 sm:col-span-1"><input className="input" value={f.plotId ?? ''} onChange={(e) => p({ plotId: e.target.value })} placeholder="first plot" /></Field>
                <Field label="Condition"><Select<NonNullable<AlertDoc['condition']>> value={f.condition} onChange={(v) => p({ condition: v })} title="Condition" options={[{ value: 'above', label: 'Crosses above' }, { value: 'below', label: 'Crosses below' }, { value: 'cross', label: 'Crosses' }]} /></Field>
                <Field label="Level"><input type="number" className="input" value={f.level ?? ''} onChange={(e) => p({ level: Number(e.target.value) })} /></Field>
              </div>
            ) : (
              <Field label="Trigger on"><Select<NonNullable<AlertDoc['signal']>> value={f.signal} onChange={(v) => p({ signal: v })} title="Trigger on" options={[{ value: 'any', label: 'Any entry signal' }, { value: 'long', label: 'Long entry' }, { value: 'short', label: 'Short entry' }, { value: 'script-alert', label: 'Script alert() call' }]} /></Field>
            )}
          </>
        )}
        <Field label="Message (optional)"><input className="input" value={f.message ?? ''} onChange={(e) => p({ message: e.target.value })} /></Field>
        <Checkbox checked={f.once ?? false} onChange={(v) => p({ once: v })} label="Trigger once, then pause" />
      </div>
    </Modal>
  );
}
