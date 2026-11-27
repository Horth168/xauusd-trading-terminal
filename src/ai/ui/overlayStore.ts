import { create } from 'zustand';
import type { AiOverlay, AnalysisReport } from '../types';

/** Individually toggleable AI chart layers. */
export type AiLayer = 'entry' | 'sl' | 'tp' | 'sr' | 'ob' | 'fvg' | 'liquidity' | 'bos' | 'choch';

export const AI_LAYERS: { id: AiLayer; label: string; tag: string }[] = [
  { id: 'entry', label: 'Entry (BUY / SELL)', tag: 'ENTRY' },
  { id: 'sl', label: 'Stop-loss', tag: 'SL' },
  { id: 'tp', label: 'Targets TP1 / TP2 / TP3', tag: 'TP' },
  { id: 'sr', label: 'Support / resistance zones', tag: 'S/R' },
  { id: 'ob', label: 'Supply / demand (order blocks)', tag: 'OB' },
  { id: 'fvg', label: 'Fair value gaps', tag: 'FVG' },
  { id: 'liquidity', label: 'Liquidity pools & sweeps', tag: 'LIQ' },
  { id: 'bos', label: 'Break of structure', tag: 'BOS' },
  { id: 'choch', label: 'Change of character', tag: 'CHoCH' },
];

export type AiLayers = Record<AiLayer, boolean>;
export const ALL_AI_LAYERS: AiLayers = Object.fromEntries(AI_LAYERS.map((l) => [l.id, true])) as AiLayers;

const KEY = 'aurex-ai-layers';
function loadLayers(): AiLayers {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...ALL_AI_LAYERS };
    const v = JSON.parse(raw) as Partial<AiLayers>;
    return Object.fromEntries(AI_LAYERS.map((l) => [l.id, typeof v[l.id] === 'boolean' ? v[l.id] : true])) as AiLayers;
  } catch { return { ...ALL_AI_LAYERS }; }
}
function saveLayers(l: AiLayers) { try { localStorage.setItem(KEY, JSON.stringify(l)); } catch { /* private mode */ } }

/** The AI analysis currently projected onto the main chart (toggle on the chart toolbar). */
interface OverlayState {
  visible: boolean;
  report: AnalysisReport | null;
  overlay: AiOverlay | null;
  layers: AiLayers;
  show: (report: AnalysisReport) => void;
  setVisible: (v: boolean) => void;
  toggleLayer: (l: AiLayer) => void;
  setAllLayers: (on: boolean) => void;
}

export const useAiOverlay = create<OverlayState>((set, get) => ({
  visible: false,
  report: null,
  overlay: null,
  layers: loadLayers(),
  show: (report) => set({ report, overlay: report.overlay, visible: true }),
  setVisible: (visible) => set({ visible }),
  toggleLayer: (l) => { const layers = { ...get().layers, [l]: !get().layers[l] }; saveLayers(layers); set({ layers }); },
  setAllLayers: (on) => { const layers = Object.fromEntries(AI_LAYERS.map((x) => [x.id, on])) as AiLayers; saveLayers(layers); set({ layers }); },
}));
