import { providerLabel } from '../market/providers/labels';
import { dialog } from '../components/dialogs';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3, CandlestickChart, Camera, ChevronDown, Columns2, FlaskConical, LayoutGrid, LineChart, Maximize, Minimize, PencilRuler, Rewind, Rows2, Save, Square, AreaChart, Trash2, Plus,
} from 'lucide-react';
import { ChartPane, type PaneApi } from '../chart/ChartPane';
import { DrawingProps, DrawingToolbar, HiddenDrawingsNotice } from '../chart/DrawingToolbar';
import { AddIndicatorDialog, EditIndicatorDialog } from '../chart/IndicatorDialogs';
import { PositionDialog } from '../chart/PositionDialog';
import { MobileChartBar } from '../chart/MobileChartBar';
import { AiLayersMenu } from '../chart/AiLayersMenu';
import { useAiOverlay } from '../ai/ui/overlayStore';
import { runLocalAnalysis, useAiConfig } from '../ai/client';
import { Sparkles } from 'lucide-react';
import { FeedBadge, PriceTicker, StatusBar } from '../components/FeedStatus';
import { Modal } from '../components/ui';
import { TIMEFRAMES, customTimeframe } from '../market/timeframes';
import { useSettings, type ChartType, type LayoutMode } from '../store/settings';
import { useDrawings } from '../chart/drawings/model';
import { newId } from '../lib/db';
import { useFeed } from '../market/feed';

const FAVORITE_TFS = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'];
const CHART_TYPES: { id: ChartType; label: string; icon: any }[] = [
  { id: 'candles', label: 'Candles', icon: CandlestickChart },
  { id: 'heikin', label: 'Heikin Ashi', icon: CandlestickChart },
  { id: 'bars', label: 'Bars', icon: BarChart3 },
  { id: 'line', label: 'Line', icon: LineChart },
  { id: 'area', label: 'Area', icon: AreaChart },
];
const LAYOUTS: { id: LayoutMode; icon: any; n: number; label: string }[] = [
  { id: '1', icon: Square, n: 1, label: 'Single chart' },
  { id: '2h', icon: Columns2, n: 2, label: 'Two side by side' },
  { id: '2v', icon: Rows2, n: 2, label: 'Two stacked' },
  { id: '4', icon: LayoutGrid, n: 4, label: 'Four charts' },
];

export default function ChartPage() {
  const layout = useSettings((x) => x.layout);
  const charts = useSettings((x) => x.charts);
  const activeChart = useSettings((x) => x.activeChart);
  const set = useSettings((x) => x.set);
  const updateChart = useSettings((x) => x.updateChart);
  const customTimeframes = useSettings((x) => x.customTimeframes);
  const source = useFeed((x) => x.source);
  const cfg = charts[activeChart] ?? charts[0];
  const [indOpen, setIndOpen] = useState(false);
  const [editInd, setEditInd] = useState<{ chart: number; uid: string } | null>(null);
  const [tfMenu, setTfMenu] = useState(false);
  const [typeMenu, setTypeMenu] = useState(false);
  const [layoutsOpen, setLayoutsOpen] = useState(false);
  const [showTools] = useState(true);
  const [isMobile, setIsMobile] = useState(() => window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const h = () => setIsMobile(mq.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, []);
  useEffect(() => { if (isMobile && activeChart !== 0) set({ activeChart: 0 }); }, [isMobile, activeChart, set]);
  const [fullscreen, setFullscreen] = useState(false);
  const [customMin, setCustomMin] = useState('');
  const areaRef = useRef<HTMLDivElement>(null);
  const apis = useRef<(PaneApi | null)[]>([]);
  const loadDrawings = useDrawings((d) => d.load);
  const aiVisible = useAiOverlay((x) => x.visible);
  const [aiBusy, setAiBusy] = useState(false);
  const toggleAi = async () => {
    const ov = useAiOverlay.getState();
    if (ov.visible) { ov.setVisible(false); return; }
    setAiBusy(true);
    try {
      const st = useAiConfig.getState();
      if (!st.loaded) await st.load();
      ov.show(await runLocalAnalysis(useAiConfig.getState().cfg));
    } catch (e: any) { dialog.alert({ title: 'Analysis unavailable', message: e.message ?? String(e) }); } finally { setAiBusy(false); }
  };

  useEffect(() => { loadDrawings(); }, [loadDrawings]);
  useEffect(() => {
    const h = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', h);
    return () => document.removeEventListener('fullscreenchange', h);
  }, []);

  // Phones always show one large chart; multi-chart layouts are a desktop feature.
  const n = isMobile ? 1 : LAYOUTS.find((l) => l.id === layout)!.n;
  const gridClass = isMobile || layout === '1' ? 'grid-cols-1' : layout === '2h' ? 'grid-cols-1 md:grid-cols-2' : layout === '2v' ? 'grid-rows-2' : 'grid-cols-2 grid-rows-2';

  const toggleFull = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else areaRef.current?.requestFullscreen?.().catch(() => setFullscreen((f) => !f));
  };

  const screenshot = async () => {
    const blob = await apis.current[activeChart]?.screenshot();
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `XAUUSD-${cfg.tf}-${new Date().toISOString().slice(0, 16).replace(':', '')}.png`;
    a.click();
  };

  const register = useCallback((i: number) => (api: PaneApi | null) => { apis.current[i] = api; }, []);
  const allTfs = [...TIMEFRAMES, ...customTimeframes.map(customTimeframe)];
  const currentType = CHART_TYPES.find((t) => t.id === cfg.chartType)!;

  const tfLabel = (id: string) => allTfs.find((t) => t.id === id)?.label ?? id;
  const moreActive = !FAVORITE_TFS.includes(cfg.tf);
  const sep = <div className="mx-1 h-5 w-px shrink-0 bg-white/[0.08]" />;

  return (
    <div ref={areaRef} className={`flex h-full min-w-0 flex-col overflow-hidden bg-ink-950 ${fullscreen ? 'fixed inset-0 z-50 pl-safe pr-safe pt-safe md:pb-safe' : ''}`}>
      {/* Top toolbar */}
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-white/[0.06] bg-ink-900 px-1.5 md:h-11 md:px-2">
        <div className="mr-1 hidden shrink-0 items-center gap-2 pr-1 md:flex">
          <span className="font-display text-sm font-semibold tracking-wide text-gold-300">XAU/USD</span>
          <span className="hidden text-[11px] text-ink-400 2xl:inline">{providerLabel(source)} · spot</span>
        </div>
        {/* Timeframes: M1–D1 always visible, the rest in an overflow menu */}
        <div className="flex min-w-0 flex-1 items-center gap-0.5 rounded-lg md:flex-none md:bg-white/[0.03] md:p-0.5" role="group" aria-label="Timeframe">
          <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none] md:overflow-visible [&::-webkit-scrollbar]:hidden">
            {FAVORITE_TFS.map((id) => (
              <button
                key={id}
                aria-pressed={cfg.tf === id}
                className={`h-10 min-w-[42px] flex-1 shrink-0 rounded-lg px-1.5 font-mono text-[13px] font-medium transition-colors active:scale-95 md:h-8 md:min-w-[34px] md:flex-none md:rounded-md md:px-1.5 md:text-xs ${cfg.tf === id ? 'bg-gold-400/15 text-gold-300 shadow-[inset_0_0_0_1px_rgb(var(--gold-400)/0.35)]' : 'text-ink-300 hover:bg-white/[0.05] hover:text-ink-100'}`}
                onClick={() => updateChart(activeChart, { tf: id })}
              >{id}</button>
            ))}
          </div>
          <div className="relative shrink-0">
            <button
              className={`flex h-10 min-w-[40px] items-center justify-center gap-0.5 whitespace-nowrap rounded-lg px-1.5 font-mono text-[13px] transition-colors active:scale-95 md:h-8 md:min-w-[30px] md:rounded-md md:text-xs ${moreActive || tfMenu ? 'bg-gold-400/15 text-gold-300' : 'text-ink-300 hover:bg-white/[0.05]'}`}
              onClick={() => setTfMenu(!tfMenu)} aria-label="More timeframes" aria-expanded={tfMenu}
            >
              {moreActive ? tfLabel(cfg.tf) : ''}<ChevronDown size={15} className={`transition-transform duration-200 ${tfMenu ? 'rotate-180' : ''}`} />
            </button>
            {tfMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setTfMenu(false)} />
                <div className="animate-in fixed inset-x-3 top-[calc(var(--safe-top)+100px)] z-50 max-h-[calc(100dvh-var(--safe-top)-var(--safe-bottom)-180px)] overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-ink-850/95 p-3 shadow-pop backdrop-blur-xl md:inset-x-auto md:top-auto md:mt-1 md:max-h-[70vh] md:w-64 md:p-2">
                  <div className="eyebrow mb-1.5 px-0.5">Timeframe</div>
                  <div className="grid grid-cols-4 gap-1.5 md:gap-1">
                    {allTfs.map((t) => (
                      <button key={t.id} className={`chip h-10 justify-center font-mono text-sm md:h-8 md:text-xs ${cfg.tf === t.id ? 'on' : 'bg-white/[0.03]'}`} onClick={() => { updateChart(activeChart, { tf: t.id }); setTfMenu(false); }}>{t.label}</button>
                    ))}
                  </div>
                  <div className="mt-2 flex gap-1.5 border-t border-white/[0.06] pt-2">
                    <input className="input min-w-0 py-1 text-base md:text-xs" inputMode="numeric" placeholder="Custom minutes e.g. 45" value={customMin} onChange={(e) => setCustomMin(e.target.value.replace(/\D/g, ''))} />
                    <button className="btn h-11 shrink-0 px-3 md:h-[38px]" aria-label="Add custom timeframe" onClick={() => {
                      const m = Number(customMin);
                      if (m >= 2 && m <= 10080 && !customTimeframes.includes(m)) set({ customTimeframes: [...customTimeframes, m].sort((a, b) => a - b) });
                      if (m >= 2) updateChart(activeChart, { tf: `C${m}` });
                      setCustomMin(''); setTfMenu(false);
                    }}><Plus size={14} /></button>
                  </div>
                  {customTimeframes.length > 0 && <button className="mt-1 min-h-[32px] text-[11px] text-ink-400 transition-colors hover:text-down" onClick={() => set({ customTimeframes: [] })}>Clear custom timeframes</button>}
                  <p className="mt-1 text-[11px] leading-snug text-ink-400">* custom = aggregated from real lower-timeframe candles</p>
                </div>
              </>
            )}
          </div>
        </div>
        <div className="hidden shrink-0 items-center gap-0.5 md:flex">
          {sep}
          <div className="relative shrink-0">
            <button className={`btn-icon ${typeMenu ? 'on' : ''}`} title={`Chart type: ${currentType.label}`} aria-expanded={typeMenu} onClick={() => setTypeMenu(!typeMenu)}><currentType.icon size={16} /></button>
            {typeMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setTypeMenu(false)} />
                <div className="animate-in fixed z-50 mt-1 w-48 rounded-2xl border border-white/10 bg-ink-850/95 p-1.5 shadow-pop backdrop-blur-xl">
                  {CHART_TYPES.map((t) => (
                    <button key={t.id} className={`flex min-h-[34px] w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition-colors hover:bg-white/[0.05] ${cfg.chartType === t.id ? 'bg-gold-400/10 text-gold-300' : 'text-ink-200'}`} onClick={() => { updateChart(activeChart, { chartType: t.id }); setTypeMenu(false); }}><t.icon size={14} />{t.label}</button>
                  ))}
                </div>
              </>
            )}
          </div>
          <button className="btn h-8 shrink-0 border-transparent bg-transparent px-2 text-xs" onClick={() => setIndOpen(true)}><FlaskConical size={14} /> <span className="hidden xl:inline">Indicators</span></button>
          <button className={`btn h-8 shrink-0 px-2 text-xs ${aiVisible ? 'border-gold-500/40 bg-gold-500/15 text-gold-300' : 'border-transparent bg-transparent'}`} onClick={toggleAi} disabled={aiBusy} aria-busy={aiBusy || undefined} title="AI analysis overlay" aria-pressed={aiVisible}>{aiBusy ? <span className="spinner !h-3.5 !w-3.5" /> : <Sparkles size={14} />} AI</button>
          <AiLayersMenu />
          <button className="btn-icon shrink-0" title="Bar replay" onClick={() => apis.current[activeChart]?.startReplay()}><Rewind size={16} /></button>
          {sep}
          <div className="hidden items-center gap-0.5 xl:flex">
            {LAYOUTS.map((l) => (
              <button key={l.id} className={`btn-icon shrink-0 ${layout === l.id ? 'on' : ''}`} title={l.label} onClick={() => set({ layout: l.id, activeChart: Math.min(activeChart, l.n - 1) })}><l.icon size={15} /></button>
            ))}
          </div>
          <button className="btn-icon shrink-0" title="Saved layouts" onClick={() => setLayoutsOpen(true)}><Save size={15} /></button>
          <button className="btn-icon shrink-0" title="Screenshot" onClick={screenshot}><Camera size={15} /></button>
          <button className="btn-icon shrink-0" title={fullscreen ? 'Exit full screen' : 'Full screen'} onClick={toggleFull}>{fullscreen ? <Minimize size={15} /> : <Maximize size={15} />}</button>
        </div>
        <div className="ml-auto hidden min-w-0 items-center justify-end gap-3 overflow-hidden whitespace-nowrap pl-3 lg:flex">
          <PriceTicker />
        </div>
      </div>
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] bg-ink-900 px-3 md:hidden">
        <span className="flex min-w-0 items-center gap-2 overflow-x-auto whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <span className="shrink-0 font-display text-[13px] font-semibold text-gold-300">XAU/USD</span>
          <PriceTicker />
        </span>
        <span className="shrink-0"><FeedBadge compact /></span>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1">
        {showTools && <div className="hidden md:flex"><DrawingToolbar /></div>}
        <div className={`relative grid min-h-0 min-w-0 flex-1 gap-px bg-white/[0.06] ${gridClass}`}>
          {Array.from({ length: n }, (_, i) => (
            <div key={i} className="relative min-h-0 min-w-0 bg-ink-950">
              <ChartPane index={i} active={i === activeChart} onActivate={() => i !== activeChart && set({ activeChart: i })} onEditIndicator={(chart, uid) => setEditInd({ chart, uid })} registerApi={register(i)} />
              {i === activeChart && <DrawingProps />}
              {i === activeChart && <HiddenDrawingsNotice />}
            </div>
          ))}
        </div>
      </div>
      {isMobile ? (
        <MobileChartBar
          chartTypes={CHART_TYPES}
          chartType={cfg.chartType}
          onChartType={(t) => updateChart(activeChart, { chartType: t })}
          onIndicators={() => setIndOpen(true)}
          onReplay={() => apis.current[activeChart]?.startReplay()}
          onScreenshot={screenshot}
          onLayouts={() => setLayoutsOpen(true)}
          onAi={toggleAi}
          aiActive={aiVisible}
          aiBusy={aiBusy}
          fullscreen={fullscreen}
          onFullscreen={toggleFull}
        />
      ) : <StatusBar />}

      <AddIndicatorDialog open={indOpen} onClose={() => setIndOpen(false)} chartIndex={activeChart} />
      <EditIndicatorDialog target={editInd} onClose={() => setEditInd(null)} />
      <LayoutsDialog open={layoutsOpen} onClose={() => setLayoutsOpen(false)} />
      <PositionDialog />
    </div>
  );
}

function LayoutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { savedLayouts, layout, charts, set } = useSettings();
  const [name, setName] = useState('');
  return (
    <Modal open={open} onClose={onClose} title="Chart layouts">
      <div className="mb-4 hidden grid-cols-4 gap-2 md:grid">
        {LAYOUTS.map((l) => (
          <button key={l.id} className={`flex min-h-[56px] flex-col items-center justify-center gap-1 rounded-xl px-1 text-center text-[11px] leading-tight transition-colors ${layout === l.id ? 'bg-gold-500/15 text-gold-300 ring-1 ring-gold-500/40' : 'bg-white/[0.04] text-ink-200 hover:bg-white/[0.07]'}`} onClick={() => set({ layout: l.id, activeChart: Math.min(useSettings.getState().activeChart, l.n - 1) })}><l.icon size={16} />{l.label}</button>
        ))}
      </div>
      <div className="flex gap-2">
        <input className="input min-w-0" placeholder="Layout name (e.g. Scalping M1/M5)" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn-gold h-11 shrink-0 md:h-[38px]" disabled={!name.trim()} onClick={() => { set({ savedLayouts: [...savedLayouts, { id: newId(), name: name.trim(), layout, charts }] }); setName(''); }}>Save current</button>
      </div>
      <div className="mt-4 space-y-1.5">
        {savedLayouts.map((l) => (
          <div key={l.id} className="card-quiet card-link flex min-h-[52px] items-center justify-between gap-2 pl-3.5 pr-1 text-sm">
            <button className="min-w-0 flex-1 break-words py-2.5 text-left leading-snug transition-colors hover:text-gold-300" onClick={() => { set({ layout: l.layout, charts: l.charts, activeChart: 0 }); onClose(); }}>
              {l.name} <span className="text-xs text-ink-400">· {l.charts.slice(0, LAYOUTS.find((x) => x.id === l.layout)!.n).map((c) => c.tf).join(' / ')}</span>
            </button>
            <button className="btn-icon hover:text-down" title="Delete layout" aria-label={`Delete ${l.name}`} onClick={() => set({ savedLayouts: savedLayouts.filter((x) => x.id !== l.id) })}><Trash2 size={14} /></button>
          </div>
        ))}
        {!savedLayouts.length && <p className="text-xs leading-relaxed text-ink-400">Saved layouts store the grid, each chart's timeframe, chart type and indicators. Drawings are shared across all layouts and timeframes.</p>}
      </div>
    </Modal>
  );
}
