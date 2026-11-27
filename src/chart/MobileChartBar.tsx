import { useState, type ComponentType, type ReactNode } from 'react';
import type { LucideIcon, LucideProps } from 'lucide-react';
import {
  Camera, Eye, EyeOff, FlaskConical, Layers, Lock, LockOpen, Magnet, Maximize, Minimize, MoreHorizontal, PencilRuler, Pin, Redo2, Rewind, Save,
  SlidersHorizontal, Sparkles, Trash2, Undo2, X,
} from 'lucide-react';
import { Modal } from '../components/ui';
import { TOOLS, TOOL_MAP, useDrawings, type ToolSpec } from './drawings/model';
import { ICONS } from './DrawingToolbar';
import { AiLayersList } from './AiLayersMenu';
import { useSettings, type ChartType } from '../store/settings';

type Icon = LucideIcon | ComponentType<LucideProps>;

interface Props {
  chartTypes: { id: ChartType; label: string; icon: Icon }[];
  chartType: ChartType;
  onChartType: (t: ChartType) => void;
  onIndicators: () => void;
  onReplay: () => void;
  onScreenshot: () => void;
  onLayouts: () => void;
  onAi: () => void;
  aiActive: boolean;
  aiBusy?: boolean;
  fullscreen?: boolean;
  onFullscreen?: () => void;
}

const GROUPS: ToolSpec['group'][] = ['Lines', 'Fibonacci', 'Shapes', 'Trading'];

function BarButton({ icon: I, label, onClick, active, pulse }: { icon: Icon; label: string; onClick: () => void; active?: boolean; pulse?: boolean }) {
  return (
    <button onClick={onClick} aria-pressed={active} className={`flex min-h-[48px] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-xl py-1.5 transition-all active:scale-95 active:bg-white/5 ${active ? 'text-gold-300' : 'text-ink-200'}`}>
      <I size={21} strokeWidth={1.8} className={pulse ? 'animate-pulse' : ''} />
      <span className="max-w-full truncate text-[11px] font-medium">{label}</span>
    </button>
  );
}

function Tile({ icon: I, label, onClick, active, tone }: { icon: Icon; label: string; onClick: () => void; active?: boolean; tone?: string }) {
  return (
    <button onClick={onClick} aria-pressed={active} className={`flex min-h-[72px] flex-col items-center justify-center gap-2 rounded-2xl px-1 py-3 text-center transition-all active:scale-95 ${active ? 'bg-gold-500/15 text-gold-300 ring-1 ring-gold-500/40' : 'bg-white/[0.04] text-ink-100'}`}>
      <I size={23} strokeWidth={1.7} className={tone} />
      <span className="text-[11.5px] font-medium leading-tight">{label}</span>
    </button>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="mb-2 mt-4 text-[11px] font-semibold uppercase tracking-wider text-ink-400 first:mt-0">{children}</h3>;
}

/** Phone-only chart controls: a compact 5-button bar; advanced tools live in bottom sheets (≥ 40px touch targets). */
export function MobileChartBar(p: Props) {
  const tool = useDrawings((s) => s.tool);
  const setTool = useDrawings((s) => s.setTool);
  const undo = useDrawings((s) => s.undo);
  const redo = useDrawings((s) => s.redo);
  const canUndo = useDrawings((s) => s.past.length > 0);
  const canRedo = useDrawings((s) => s.future.length > 0);
  const items = useDrawings((s) => s.items);
  const commit = useDrawings((s) => s.commit);
  const stayInTool = useDrawings((s) => s.stayInTool);
  const magnet = useSettings((s) => s.magnet);
  const drawingsVisible = useSettings((s) => s.drawingsVisible);
  const set = useSettings((s) => s.set);
  const [sheet, setSheet] = useState<'draw' | 'type' | 'more' | 'ai' | null>(null);
  const close = () => setSheet(null);
  const TypeIcon = p.chartTypes.find((t) => t.id === p.chartType)?.icon ?? Rewind;
  const allLocked = items.length > 0 && items.every((d) => d.locked);
  const active = tool !== 'cursor' ? TOOL_MAP.get(tool) : null;
  const barCls = `flex shrink-0 border-t border-white/[0.06] bg-ink-900 ${p.fullscreen ? 'pb-safe' : ''}`;

  return (
    <>
      {active ? (
        // While a drawing tool is selected: clear instructions + big Done button.
        <div className={barCls}>
          <div className="flex h-[60px] w-full items-center gap-3 px-4">
            {(() => { const I = ICONS[active.id]; return <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gold-500/15 text-gold-300"><I size={20} /></span>; })()}
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-ink-100">{active.label}</div>
              <div className="truncate text-xs text-ink-400">{active.points === 0 ? 'Drag on the chart to draw' : `Tap the chart ${active.points === 1 ? 'once' : `${active.points} times`} to place it`}</div>
            </div>
            <button onClick={() => setTool('cursor')} className="h-10 shrink-0 rounded-xl bg-white/[0.08] px-4 text-sm font-semibold text-ink-100 active:scale-95">Done</button>
          </div>
        </div>
      ) : (
        <div className={barCls}>
          <div className="flex h-[60px] w-full items-stretch gap-1 px-2">
            <BarButton icon={PencilRuler} label="Draw" onClick={() => setSheet('draw')} />
            <BarButton icon={FlaskConical} label="Indicators" onClick={p.onIndicators} />
            <BarButton icon={TypeIcon} label="Type" onClick={() => setSheet('type')} />
            <BarButton icon={Sparkles} label="AI" onClick={() => setSheet('ai')} active={p.aiActive} pulse={p.aiBusy} />
            <BarButton icon={MoreHorizontal} label="More" onClick={() => setSheet('more')} />
          </div>
        </div>
      )}

      <Modal open={sheet === 'draw'} onClose={close} title="Drawing tools">
        {GROUPS.map((g) => (
          <div key={g}>
            <SectionTitle>{g}</SectionTitle>
            <div className="grid grid-cols-4 gap-2">
              {TOOLS.filter((t) => t.group === g).map((t) => (
                <Tile key={t.id} icon={ICONS[t.id]} label={t.label.replace('Trend-Based ', '').replace('Support / Resistance Zone', 'S/R Zone')} active={tool === t.id} onClick={() => { setTool(t.id); close(); }} />
              ))}
            </div>
          </div>
        ))}
        <SectionTitle>Position with exact prices</SectionTitle>
        <div className="grid grid-cols-2 gap-2">
          {(['long', 'short'] as const).map((side) => (
            <button key={side} onClick={() => { close(); useDrawings.setState({ positionDialog: { side } }); }}
              className={`flex h-12 items-center justify-center gap-2 rounded-2xl text-sm font-semibold active:scale-[0.98] ${side === 'long' ? 'bg-up/15 text-up' : 'bg-down/15 text-down'}`}>
              <SlidersHorizontal size={17} /> {side === 'long' ? 'Long' : 'Short'} — enter prices
            </button>
          ))}
        </div>
        <SectionTitle>Options</SectionTitle>
        <div className="grid grid-cols-4 gap-2">
          <Tile icon={Magnet} label="Magnet" active={magnet} onClick={() => set({ magnet: !magnet })} />
          <Tile icon={Pin} label="Keep tool" active={stayInTool} onClick={() => useDrawings.setState({ stayInTool: !stayInTool })} />
          <Tile icon={drawingsVisible ? Eye : EyeOff} label={drawingsVisible ? 'Hide all' : 'Show all'} onClick={() => set({ drawingsVisible: !drawingsVisible })} />
          <Tile icon={allLocked ? Lock : LockOpen} label={allLocked ? 'Unlock all' : 'Lock all'} onClick={() => commit(items.map((d) => ({ ...d, locked: !allLocked })))} />
        </div>
      </Modal>

      <Modal open={sheet === 'type'} onClose={close} title="Chart type">
        <div className="space-y-1.5">
          {p.chartTypes.map((t) => (
            <button key={t.id} onClick={() => { p.onChartType(t.id); close(); }}
              className={`flex h-14 w-full items-center gap-4 rounded-2xl px-4 text-left text-[15px] font-medium transition-all active:scale-[0.99] ${p.chartType === t.id ? 'bg-gold-500/15 text-gold-300' : 'bg-white/[0.04] text-ink-100'}`}>
              <t.icon size={22} /> {t.label}
              {p.chartType === t.id && <span className="ml-auto text-xs">Selected</span>}
            </button>
          ))}
        </div>
      </Modal>

      <Modal open={sheet === 'ai'} onClose={close} title="AI analysis on chart">
        <button onClick={() => { p.onAi(); if (p.aiActive) close(); }}
          className={`flex h-12 w-full items-center justify-center gap-2 rounded-2xl text-sm font-semibold active:scale-[0.98] ${p.aiActive ? 'bg-white/[0.06] text-ink-100' : 'bg-gold-400 text-obsidian'}`}>
          <Sparkles size={17} className={p.aiBusy ? 'animate-pulse' : ''} /> {p.aiActive ? 'Hide AI overlay' : p.aiBusy ? 'Analysing…' : 'Run analysis & show overlay'}
        </button>
        <SectionTitle><span className="inline-flex items-center gap-1.5"><Layers size={12} /> Layers</span></SectionTitle>
        <AiLayersList large />
        <p className="mt-3 text-[11px] text-ink-400">Analysis only — AUREX never places trades.</p>
      </Modal>

      <Modal open={sheet === 'more'} onClose={close} title="Tools">
        <div className="grid grid-cols-4 gap-2">
          <Tile icon={Undo2} label="Undo" onClick={undo} tone={canUndo ? '' : 'opacity-30'} />
          <Tile icon={Redo2} label="Redo" onClick={redo} tone={canRedo ? '' : 'opacity-30'} />
          <Tile icon={Camera} label="Screenshot" onClick={() => { close(); p.onScreenshot(); }} />
          <Tile icon={Save} label="Layouts" onClick={() => { close(); p.onLayouts(); }} />
          <Tile icon={Rewind} label="Replay" onClick={() => { close(); p.onReplay(); }} />
          {p.onFullscreen && <Tile icon={p.fullscreen ? Minimize : Maximize} label={p.fullscreen ? 'Exit full' : 'Full screen'} active={p.fullscreen} onClick={() => { close(); p.onFullscreen?.(); }} />}
        </div>
        <button onClick={() => { if (items.length && confirm(`Delete all ${items.length} drawings? You can undo this.`)) { commit([]); close(); } }}
          className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-down/10 text-sm font-semibold text-down active:scale-[0.98]">
          <Trash2 size={17} /> Delete all drawings ({items.length})
        </button>
        <button onClick={close} className="mt-2 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-white/[0.04] text-sm font-medium text-ink-300"><X size={16} /> Close</button>
      </Modal>
    </>
  );
}
