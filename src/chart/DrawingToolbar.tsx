import { useState } from 'react';
import { dialog } from '../components/dialogs';
import {
  AlarmClock, ArrowDownRight, ArrowUpRight, Baseline, Brush, Circle, Copy, Eye, EyeOff, GitCommitHorizontal, Lock, LockOpen, Magnet,
  MousePointer2, MoveHorizontal, MoveVertical, PencilRuler, Redo2, Ruler, Square, Trash2, Triangle, Type, Undo2, TrendingUp, Spline,
  Rows3, Pin, RectangleHorizontal, CalendarRange, Target, ShieldAlert, Flag, Radius, Waypoints, ChevronsRight, Minus, SeparatorVertical, SlidersHorizontal,
} from 'lucide-react';
import { TOOLS, useDrawings, type Drawing, type ToolId, type ToolSpec } from './drawings/model';
import { useSettings } from '../store/settings';
import { Select } from '../components/ui';

export const ICONS: Record<ToolId, any> = {
  cursor: MousePointer2, trend: TrendingUp, hline: Minus, zone: RectangleHorizontal, vline: SeparatorVertical, ray: ChevronsRight, extended: MoveHorizontal,
  channel: Rows3, regression: Spline, fib: Baseline, fibext: Waypoints, fibchannel: GitCommitHorizontal, fibfan: Radius,
  rect: Square, circle: Circle, triangle: Triangle, brush: Brush, text: Type, pricerange: MoveVertical, daterange: CalendarRange,
  long: ArrowUpRight, short: ArrowDownRight, entry: Target, stoploss: ShieldAlert, takeprofit: Flag, alert: AlarmClock,
};

const GROUPS: ToolSpec['group'][] = ['Cursor', 'Lines', 'Fibonacci', 'Shapes', 'Trading'];

export function DrawingToolbar({ vertical = true }: { vertical?: boolean }) {
  const { tool, setTool, undo, redo, past, future, items, commit, stayInTool } = useDrawings();
  const magnet = useSettings((s) => s.magnet);
  const drawingsVisible = useSettings((s) => s.drawingsVisible);
  const set = useSettings((s) => s.set);
  const [open, setOpen] = useState<string | null>(null);
  const [lastByGroup, setLast] = useState<Record<string, ToolId>>({ Lines: 'trend', Fibonacci: 'fib', Shapes: 'rect', Trading: 'long' });
  const allLocked = items.length > 0 && items.every((d) => d.locked);

  const pick = (t: ToolSpec) => { setTool(t.id); setLast((l) => ({ ...l, [t.group]: t.id })); setOpen(null); };

  return (
    <div className={`relative z-30 flex shrink-0 gap-0.5 border-white/[0.06] bg-ink-950 p-1 ${vertical ? 'w-10 flex-col border-r' : 'h-10 flex-row overflow-x-auto border-t'}`}>
      {GROUPS.map((g) => {
        const tools = TOOLS.filter((t) => t.group === g);
        const current = g === 'Cursor' ? 'cursor' : lastByGroup[g];
        const Icon = ICONS[current];
        const isActive = tools.some((t) => t.id === tool);
        return (
          <div key={g} className="relative">
            <button
              className={`btn-icon ${isActive ? 'on' : ''}`}
              title={g === 'Cursor' ? 'Cursor' : `${g} — ${TOOLS.find((t) => t.id === current)?.label}`}
              onClick={() => (g === 'Cursor' ? setTool('cursor') : tool === current ? setOpen(open === g ? null : g) : setTool(current))}
              onContextMenu={(e) => { e.preventDefault(); setOpen(g); }}
            >
              <Icon size={16} />
            </button>
            {g !== 'Cursor' && (
              <button className="absolute -right-0.5 bottom-0 h-2.5 w-2.5 text-[8px] leading-none text-ink-400 hover:text-gold-300" onClick={() => setOpen(open === g ? null : g)} aria-label={`More ${g} tools`}>▸</button>
            )}
            {open === g && (
              <div className={`animate-in absolute z-40 max-h-[70vh] min-w-[220px] overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-ink-850/95 p-1.5 shadow-pop backdrop-blur-xl ${vertical ? 'left-10 top-0' : 'bottom-10 left-0'}`}>
                <div className="eyebrow px-2 pb-1 pt-0.5">{g}</div>
                {tools.map((t) => {
                  const I = ICONS[t.id];
                  return (
                    <button key={t.id} className={`flex min-h-[34px] w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-white/[0.06] ${tool === t.id ? 'bg-gold-400/10 text-gold-300' : 'text-ink-200'}`} onClick={() => pick(t)}>
                      <I size={14} className="shrink-0" /> <span className="min-w-0">{t.label}</span>
                    </button>
                  );
                })}
                {g === 'Trading' && (
                  <>
                    <div className="my-1 h-px bg-white/5" />
                    {(['long', 'short'] as const).map((side) => (
                      <button key={side} className="flex min-h-[34px] w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-ink-200 transition-colors hover:bg-white/[0.06]" onClick={() => { setOpen(null); useDrawings.setState({ positionDialog: { side } }); }}>
                        <SlidersHorizontal size={14} className="shrink-0" /> {side === 'long' ? 'Long' : 'Short'} at exact prices…
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
      <div className={vertical ? 'my-1 h-px bg-ink-700' : 'mx-1 w-px bg-ink-700'} />
      <button className={`btn-icon ${magnet ? 'on' : ''}`} title="Magnet: snap to OHLC" onClick={() => set({ magnet: !magnet })}><Magnet size={16} /></button>
      <button className={`btn-icon ${stayInTool ? 'on' : ''}`} title="Stay in drawing mode" onClick={() => useDrawings.setState({ stayInTool: !stayInTool })}><Pin size={16} /></button>
      <button className="btn-icon" title="Undo (Ctrl+Z)" disabled={!past.length} onClick={undo}><Undo2 size={16} className={past.length ? '' : 'opacity-30'} /></button>
      <button className="btn-icon" title="Redo (Ctrl+Y)" disabled={!future.length} onClick={redo}><Redo2 size={16} className={future.length ? '' : 'opacity-30'} /></button>
      <button className={`btn-icon ${!drawingsVisible ? 'on' : ''}`} title={drawingsVisible ? 'Hide all drawings' : 'Show all drawings'} onClick={() => set({ drawingsVisible: !drawingsVisible })}>{drawingsVisible ? <Eye size={16} /> : <EyeOff size={16} />}</button>
      <button className={`btn-icon ${allLocked ? 'on' : ''}`} title={allLocked ? 'Unlock all drawings' : 'Lock all drawings'} onClick={() => commit(items.map((d) => ({ ...d, locked: !allLocked })))}>{allLocked ? <Lock size={16} /> : <LockOpen size={16} />}</button>
      <button className="btn-icon hover:text-down" title="Delete all drawings" onClick={async () => { if (items.length && await dialog.confirm({ title: 'Delete all drawings?', message: `All ${items.length} drawings on this chart will be removed. You can undo this with Ctrl+Z.`, danger: true, confirmLabel: 'Delete all' })) commit([]); }}><Trash2 size={16} /></button>
    </div>
  );
}

const SWATCHES = ['#D6B66D', '#F0DDAA', '#F3F4F6', '#11151C', '#6b8afd', '#2f9bff', '#24B68A', '#E45D68', '#E59A4F', '#B58CE0'];

export function DrawingProps() {
  const { items, selected, update, remove, add, select } = useDrawings();
  const d = items.find((x) => x.id === selected);
  if (!d) return null;
  const p = (patch: Partial<Drawing>) => update(d.id, patch);
  return (
    <div className="animate-in absolute inset-x-2 top-2 z-30 mx-auto flex w-fit max-w-[calc(100%-16px)] items-center gap-1.5 overflow-x-auto rounded-xl border border-white/10 bg-ink-850/95 px-2 py-1.5 shadow-2xl backdrop-blur-xl [scrollbar-width:none] md:top-9 [&>*]:shrink-0">
      {SWATCHES.map((c) => (
        <button key={c} className={`h-6 w-6 rounded-full border-2 transition-transform active:scale-90 md:h-5 md:w-5 ${d.color === c ? 'border-white' : 'border-transparent'}`} style={{ background: c }} onClick={() => p({ color: c })} aria-label={`Color ${c}`} />
      ))}
      <input type="color" className="h-5 w-6 bg-transparent" value={d.color} onChange={(e) => p({ color: e.target.value })} />
      <div className="w-[68px]"><Select<number> size="sm" value={d.width} onChange={(v) => p({ width: v })} label="Line width" title="Line width" options={[1, 2, 3, 4].map((w) => ({ value: w, label: `${w}px` }))} /></div>
      <div className="w-[92px]"><Select<Drawing['style']> size="sm" value={d.style} onChange={(v) => p({ style: v })} label="Line style" title="Line style" options={[{ value: 'solid', label: 'Solid' }, { value: 'dashed', label: 'Dashed' }, { value: 'dotted', label: 'Dotted' }]} /></div>
      {['rect', 'zone', 'circle', 'triangle', 'channel', 'pricerange', 'daterange', 'regression'].includes(d.type) && (
        <input type="range" min={0} max={0.6} step={0.02} value={d.fill} onChange={(e) => p({ fill: Number(e.target.value) })} title="Fill opacity" className="w-16 accent-gold-500" />
      )}
      {(d.type === 'text' || d.type === 'zone') && <input placeholder={d.type === 'zone' ? 'Label (optional)' : undefined} className="w-32 rounded bg-ink-800 px-1 text-xs" value={d.text ?? ''} onChange={(e) => p({ text: e.target.value })} />}
      {(d.type === 'long' || d.type === 'short') && (
        <button className="order-first flex h-7 items-center gap-1.5 rounded-lg bg-gold-500/15 px-2.5 text-xs font-medium text-gold-300 hover:bg-gold-500/25" onClick={() => useDrawings.setState({ positionDialog: { id: d.id } })}>
          <SlidersHorizontal size={13} /> Entry / SL / TP
        </button>
      )}
      {['hline', 'entry', 'stoploss', 'takeprofit'].includes(d.type) && (
        <label className="order-first flex items-center gap-1 text-xs text-ink-300">price
          <input key={d.id + d.points[0].price} type="number" step="0.01" inputMode="decimal" className="w-24 rounded bg-ink-800 px-1.5 py-0.5 font-mono"
            defaultValue={d.points[0].price.toFixed(2)}
            onBlur={(e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) p({ points: [{ ...d.points[0], price: v }] }); }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
        </label>
      )}
      <button className="btn-icon" title={d.locked ? 'Unlock' : 'Lock'} onClick={() => p({ locked: !d.locked })}>{d.locked ? <Lock size={14} /> : <LockOpen size={14} />}</button>
      <button className="btn-icon" title="Hide" onClick={() => { p({ hidden: true }); select(null); }}><EyeOff size={14} /></button>
      <button className="btn-icon" title="Clone" onClick={() => { const { id, ...rest } = d; void id; const c = add({ ...rest, points: rest.points.map((q) => ({ ...q, price: q.price * 1.0005 })) }); select(c.id); }}><Copy size={14} /></button>
      <button className="btn-icon hover:text-down" title="Delete (Del)" onClick={() => remove(d.id)}><Trash2 size={14} /></button>
    </div>
  );
}

export function HiddenDrawingsNotice() {
  const { items, commit } = useDrawings();
  const hidden = items.filter((d) => d.hidden).length;
  if (!hidden) return null;
  return (
    <button className="absolute bottom-2 left-2 z-20 flex min-h-[32px] items-center gap-1 rounded-lg border border-white/[0.06] bg-ink-800/90 px-2.5 py-1 text-[11px] text-ink-300 backdrop-blur transition-colors hover:text-gold-300 active:scale-95" onClick={() => commit(items.map((d) => ({ ...d, hidden: false })))}>
      <PencilRuler size={12} /> {hidden} hidden drawing{hidden > 1 ? 's' : ''} · show <Ruler size={12} className="hidden" />
    </button>
  );
}
