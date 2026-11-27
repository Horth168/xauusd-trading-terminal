import { providerLabel } from '../market/providers/labels';
import { dialog } from '../components/dialogs';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BarChart3, CandlestickChart, Camera, ChevronDown, Columns2, FlaskConical, LayoutGrid, LineChart, Maximize, Minimize, MoreVertical, Rewind, Rows2, Save, Settings, Square, AreaChart, Trash2, Sparkles,
} from 'lucide-react';
import { ChartPane, type PaneApi } from '../chart/ChartPane';
import { DrawingProps, DrawingToolbar, HiddenDrawingsNotice } from '../chart/DrawingToolbar';
import { AddIndicatorDialog, EditIndicatorDialog } from '../chart/IndicatorDialogs';
import { PositionDialog } from '../chart/PositionDialog';
import { MobileChartBar } from '../chart/MobileChartBar';
import { AiLayersMenu } from '../chart/AiLayersMenu';
import { AskAurexBar } from '../chart/AskAurexBar';
import { ChartSettingsSheet, FAVORITE_TFS, TimeframeGrid, tfLabel } from '../chart/ChartSheets';
import { useAiOverlay } from '../ai/ui/overlayStore';
import { runLocalAnalysis, useAiConfig } from '../ai/client';
import { PriceTicker, StatusBar } from '../components/FeedStatus';
import { AurexMark } from '../components/Brand';
import { Modal } from '../components/ui';
import { useSettings, type ChartType, type LayoutMode } from '../store/settings';
import { useDrawings } from '../chart/drawings/model';
import { newId } from '../lib/db';
import { useFeed } from '../market/feed';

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

/** Small anchored popover for the desktop toolbar (closes on outside click / Escape). */
function Popover({ open, onClose, children, className = '' }: { open: boolean; onClose: () => void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: PointerEvent) => { if (!ref.current?.parentElement?.contains(e.target as Node)) onClose(); };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('pointerdown', h);
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('pointerdown', h); window.removeEventListener('keydown', k); };
  }, [open, onClose]);
  if (!open) return null;
  return <div ref={ref} className={`animate-in absolute top-full z-50 mt-1 max-h-[70vh] overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-ink-850/95 p-2 shadow-pop backdrop-blur-xl ${className}`}>{children}</div>;
}

const Sep = () => <span aria-hidden className="mx-1.5 h-5 w-px shrink-0 bg-white/[0.07]" />;

export default function ChartPage() {
  const layout = useSettings((x) => x.layout);
  const charts = useSettings((x) => x.charts);
  const activeChart = useSettings((x) => x.activeChart);
  const set = useSettings((x) => x.set);
  const updateChart = useSettings((x) => x.updateChart);
  const source = useFeed((x) => x.source);
  const cfg = charts[activeChart] ?? charts[0];
  const [indOpen, setIndOpen] = useState(false);
  const [editInd, setEditInd] = useState<{ chart: number; uid: string } | null>(null);
  const [tfMenu, setTfMenu] = useState(false);
  const [typeMenu, setTypeMenu] = useState(false);
  const [layoutsOpen, setLayoutsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(() => window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const h = () => setIsMobile(mq.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, []);
  useEffect(() => { if (isMobile && activeChart !== 0) set({ activeChart: 0 }); }, [isMobile, activeChart, set]);
  const [fullscreen, setFullscreen] = useState(false);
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
    else if (fullscreen) setFullscreen(false); // leaving the fallback layer
    else if (areaRef.current?.requestFullscreen) areaRef.current.requestFullscreen().catch(() => setFullscreen((f) => !f));
    else setFullscreen((f) => !f); // iOS Safari: no element full screen — fall back to a fixed full-viewport layer
  };

  const screenshot = async () => {
    const blob = await apis.current[activeChart]?.screenshot();
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `XAUUSD-${cfg.tf}-${new Date().toISOString().slice(0, 16).replace(':', '')}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const register = useCallback((i: number) => (api: PaneApi | null) => { apis.current[i] = api; }, []);
  const currentType = CHART_TYPES.find((t) => t.id === cfg.chartType)!;
  const moreActive = !FAVORITE_TFS.includes(cfg.tf);
  const setTf = (id: string) => updateChart(activeChart, { tf: id });
  const closeTf = useCallback(() => setTfMenu(false), []);
  const closeType = useCallback(() => setTypeMenu(false), []);
  const [moreMenu, setMoreMenu] = useState(false);
  const closeMore = useCallback(() => setMoreMenu(false), []);

  return (
    <div ref={areaRef} className={`flex h-full min-w-0 flex-col overflow-hidden bg-ink-950 ${fullscreen ? 'fixed inset-0 z-50 pb-safe pl-safe pr-safe pt-safe' : ''}`}>
      {/* Desktop toolbar: flat, same surface as the chart, hairline separators */}
      <div className="hidden h-11 shrink-0 items-stretch border-b border-white/[0.06] bg-ink-950 px-2 md:flex">
        <div className="mr-1 hidden shrink-0 items-center gap-2 pr-1 lg:flex">
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[radial-gradient(circle_at_35%_30%,#3A3222,#15130E)] ring-1 ring-gold-400/45"><AurexMark size={14} /></span>
          <span className="text-[13px] font-semibold tracking-wide text-ink-100">XAUUSD</span>
          <span className="hidden text-[11px] text-ink-400 2xl:inline">{providerLabel(source)} · spot</span>
          <Sep />
        </div>
        <div className="flex shrink-0 items-stretch" role="group" aria-label="Timeframe">
          {FAVORITE_TFS.map((id) => (
            <button key={id} aria-pressed={cfg.tf === id} onClick={() => setTf(id)} title={id}
              className={`relative min-w-[32px] px-1 font-mono lg:min-w-[36px] lg:px-1.5 text-[12.5px] font-medium transition-colors active:scale-95 ${cfg.tf === id ? 'text-gold-300' : 'text-ink-300 hover:text-ink-100'}`}>
              {tfLabel(id)}
              {cfg.tf === id && <span aria-hidden className="absolute inset-x-1.5 bottom-0 h-[2px] rounded-full bg-gold-400" />}
            </button>
          ))}
          <div className="relative flex items-stretch">
            <button onClick={() => setTfMenu((o) => !o)} aria-label="More timeframes" aria-expanded={tfMenu}
              className={`relative flex items-center gap-0.5 px-1.5 font-mono text-[12.5px] transition-colors ${moreActive || tfMenu ? 'text-gold-300' : 'text-ink-300 hover:text-ink-100'}`}>
              {moreActive ? tfLabel(cfg.tf) : ''}<ChevronDown size={14} className={`transition-transform duration-200 ${tfMenu ? 'rotate-180' : ''}`} />
              {moreActive && <span aria-hidden className="absolute inset-x-1.5 bottom-0 h-[2px] rounded-full bg-gold-400" />}
            </button>
            <Popover open={tfMenu} onClose={closeTf} className="left-0 w-72">
              <div className="eyebrow mb-1.5 px-0.5">Timeframe</div>
              <TimeframeGrid value={cfg.tf} onPick={(id) => { setTf(id); setTfMenu(false); }} />
            </Popover>
          </div>
        </div>
        <Sep />
        <div className="flex min-w-0 items-center gap-0.5">
          <div className="relative shrink-0">
            <button className={`btn-icon ${typeMenu ? 'on' : ''}`} title={`Chart type: ${currentType.label}`} aria-label="Chart type" aria-expanded={typeMenu} onClick={() => setTypeMenu((o) => !o)}><currentType.icon size={16} /></button>
            <Popover open={typeMenu} onClose={closeType} className="left-0 w-48 !p-1.5">
              {CHART_TYPES.map((t) => (
                <button key={t.id} className={`flex min-h-[34px] w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition-colors hover:bg-white/[0.05] ${cfg.chartType === t.id ? 'bg-gold-400/10 text-gold-300' : 'text-ink-200'}`} onClick={() => { updateChart(activeChart, { chartType: t.id }); setTypeMenu(false); }}><t.icon size={14} />{t.label}</button>
              ))}
            </Popover>
          </div>
          <button className="btn h-8 shrink-0 border-transparent bg-transparent px-2 text-xs shadow-none" onClick={() => setIndOpen(true)} title="Indicators">
            <FlaskConical size={15} /> <span className="hidden xl:inline">Indicators</span>
            {cfg.indicators.length > 0 && <span className="rounded bg-white/[0.06] px-1 font-mono text-[10px] text-ink-300">{cfg.indicators.length}</span>}
          </button>
          <button className={`btn h-8 shrink-0 px-2 text-xs shadow-none ${aiVisible ? 'border-gold-500/40 bg-gold-500/15 text-gold-300' : 'border-transparent bg-transparent'}`} onClick={toggleAi} disabled={aiBusy} aria-busy={aiBusy || undefined} title="AI analysis overlay" aria-pressed={aiVisible}>{aiBusy ? <span className="spinner !h-3.5 !w-3.5" /> : <Sparkles size={14} />} AI</button>
          <AiLayersMenu />
          <button className="btn-icon hidden shrink-0 lg:inline-flex" title="Bar replay" aria-label="Bar replay" onClick={() => apis.current[activeChart]?.startReplay()}><Rewind size={16} /></button>
          <Sep />
          <div className="hidden items-center gap-0.5 xl:flex">
            {LAYOUTS.map((l) => (
              <button key={l.id} className={`btn-icon shrink-0 ${layout === l.id ? 'on' : ''}`} title={l.label} aria-label={l.label} onClick={() => set({ layout: l.id, activeChart: Math.min(activeChart, l.n - 1) })}><l.icon size={15} /></button>
            ))}
          </div>
          <button className="btn-icon hidden shrink-0 lg:inline-flex" title="Saved layouts" aria-label="Saved layouts" onClick={() => setLayoutsOpen(true)}><Save size={15} /></button>
          <button className="btn-icon hidden shrink-0 lg:inline-flex" title="Screenshot" aria-label="Screenshot" onClick={screenshot}><Camera size={15} /></button>
          {/* Narrow desktop / tablet: the less-used actions fold into one menu */}
          <div className="relative shrink-0 lg:hidden">
            <button className={`btn-icon ${moreMenu ? 'on' : ''}`} title="More" aria-label="More chart actions" aria-expanded={moreMenu} onClick={() => setMoreMenu((o) => !o)}><MoreVertical size={16} /></button>
            <Popover open={moreMenu} onClose={closeMore} className="right-0 w-48 !p-1.5">
              {[
                { icon: Rewind, label: 'Bar replay', run: () => apis.current[activeChart]?.startReplay() },
                { icon: Save, label: 'Saved layouts', run: () => setLayoutsOpen(true) },
                { icon: Camera, label: 'Screenshot', run: screenshot },
              ].map((a) => (
                <button key={a.label} className="flex min-h-[36px] w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-ink-200 transition-colors hover:bg-white/[0.05]" onClick={() => { setMoreMenu(false); a.run(); }}><a.icon size={14} />{a.label}</button>
              ))}
            </Popover>
          </div>
          <button className="btn-icon shrink-0" title="Chart settings" aria-label="Chart settings" onClick={() => setSettingsOpen(true)}><Settings size={15} /></button>
          <button className="btn-icon shrink-0" title={fullscreen ? 'Exit full screen' : 'Full screen'} aria-label={fullscreen ? 'Exit full screen' : 'Full screen'} onClick={toggleFull}>{fullscreen ? <Minimize size={15} /> : <Maximize size={15} />}</button>
        </div>
        <div className="ml-auto hidden min-w-0 items-center justify-end gap-3 overflow-hidden whitespace-nowrap pl-3 lg:flex">
          <PriceTicker />
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1">
        <div className="hidden md:flex"><DrawingToolbar /></div>
        <div className={`relative grid min-h-0 min-w-0 flex-1 gap-px bg-white/[0.06] ${gridClass}`}>
          {Array.from({ length: n }, (_, i) => (
            <div key={i} className="relative min-h-0 min-w-0 bg-ink-950">
              <ChartPane index={i} active={i === activeChart} highlight={n > 1} onActivate={() => i !== activeChart && set({ activeChart: i })} onEditIndicator={(chart, uid) => setEditInd({ chart, uid })} registerApi={register(i)} />
              {i === activeChart && <DrawingProps />}
              {i === activeChart && <HiddenDrawingsNotice />}
            </div>
          ))}
        </div>
      </div>
      {isMobile ? (
        <>
          {!fullscreen && <AskAurexBar tf={cfg.tf} />}
          <MobileChartBar
            tf={cfg.tf}
            onTf={setTf}
            chartTypes={CHART_TYPES}
            chartType={cfg.chartType}
            onChartType={(t) => updateChart(activeChart, { chartType: t })}
            onIndicators={() => setIndOpen(true)}
            indicatorCount={cfg.indicators.length}
            onReplay={() => apis.current[activeChart]?.startReplay()}
            onScreenshot={screenshot}
            onLayouts={() => setLayoutsOpen(true)}
            onAi={toggleAi}
            aiActive={aiVisible}
            aiBusy={aiBusy}
            fullscreen={fullscreen}
            onFullscreen={toggleFull}
          />
        </>
      ) : <StatusBar />}

      <AddIndicatorDialog open={indOpen} onClose={() => setIndOpen(false)} chartIndex={activeChart} />
      <EditIndicatorDialog target={editInd} onClose={() => setEditInd(null)} />
      <LayoutsDialog open={layoutsOpen} onClose={() => setLayoutsOpen(false)} />
      <ChartSettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <PositionDialog />
    </div>
  );
}

function LayoutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const savedLayouts = useSettings((s) => s.savedLayouts);
  const layout = useSettings((s) => s.layout);
  const charts = useSettings((s) => s.charts);
  const set = useSettings((s) => s.set);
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
