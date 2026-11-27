import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { FeedMode } from '../market/types';

export type ChartType = 'candles' | 'heikin' | 'bars' | 'line' | 'area';
export type LayoutMode = '1' | '2h' | '2v' | '4';

export interface IndicatorInstance {
  uid: string;
  type: string; // builtin id or 'custom:<id>'
  params: Record<string, number | string | boolean>;
  colors: Record<string, string>;
  lineWidth: number;
  visible: boolean;
}

export interface ChartConfig {
  tf: string;
  chartType: ChartType;
  indicators: IndicatorInstance[];
}

export interface SavedLayout {
  id: string;
  name: string;
  layout: LayoutMode;
  charts: ChartConfig[];
}

export interface IndicatorTemplate {
  id: string;
  name: string;
  indicators: IndicatorInstance[];
}

export interface Settings {
  timezone: string;
  /** market-data provider: auto = Pyth → Twelve Data → gold-api.com (quote only) */
  feedMode: FeedMode;
  /** polling interval for polled providers (Twelve Data free plan: 8 requests/min for the whole key) */
  pollSeconds: number;
  theme: 'dark' | 'light' | 'system';
  /** display currency for the journal/cashflow (trades themselves are recorded in USD) */
  currency: 'USD' | 'KHR' | 'EUR' | 'THB';
  defaultTf: string;
  instrument: string;
  notifications: NotificationPrefs;
  layout: LayoutMode;
  charts: ChartConfig[];
  activeChart: number;
  savedLayouts: SavedLayout[];
  indicatorTemplates: IndicatorTemplate[];
  drawingsVisible: boolean;
  magnet: boolean;
  khrPerUsd: number;
  showSessions: boolean;
  sidebarCollapsed: boolean;
  contractSize: number;
  customTimeframes: number[]; // minutes
}

export interface NotificationPrefs {
  buy: boolean;
  sell: boolean;
  tpHit: boolean;
  slHit: boolean;
  priceAlerts: boolean;
  analysisUpdates: boolean;
}

const defaultChart = (tf: string): ChartConfig => ({ tf, chartType: 'candles', indicators: [] });

export const DEFAULT_SETTINGS: Settings = {
  timezone: 'Asia/Phnom_Penh',
  feedMode: 'auto',
  pollSeconds: 60,
  theme: 'dark',
  currency: 'USD',
  defaultTf: 'M15',
  instrument: 'XAUUSD',
  notifications: { buy: true, sell: true, tpHit: true, slHit: true, priceAlerts: true, analysisUpdates: false },
  layout: '1',
  charts: [defaultChart('M15'), defaultChart('H1'), defaultChart('H4'), defaultChart('D1')],
  activeChart: 0,
  savedLayouts: [],
  indicatorTemplates: [],
  drawingsVisible: true,
  magnet: false,
  khrPerUsd: 4100,
  showSessions: true,
  sidebarCollapsed: false,
  contractSize: 100,
  customTimeframes: [],
};

interface SettingsStore extends Settings {
  set: (patch: Partial<Settings>) => void;
  updateChart: (index: number, patch: Partial<ChartConfig>) => void;
}

export const useSettings = create<SettingsStore>()(
  persist(
    (set) => ({
      ...DEFAULT_SETTINGS,
      set: (patch) => set(patch),
      updateChart: (index, patch) =>
        set((s) => ({ charts: s.charts.map((c, i) => (i === index ? { ...c, ...patch } : c)) })),
    }),
    {
      name: 'xau-settings',
      version: 2,
      // v1 → v2: MT5/Exness bridge removed. Keep every other preference; old bridge fields are dropped.
      migrate: (old: any) => {
        const { bridgeUrl, bridgeToken, ...rest } = old ?? {};
        void bridgeUrl; void bridgeToken;
        const feedMode = ['pyth', 'twelvedata', 'goldapi'].includes(rest.feedMode) ? rest.feedMode : 'auto';
        return { ...DEFAULT_SETTINGS, ...rest, feedMode, pollSeconds: Math.max(30, Number(rest.pollSeconds) || 60), notifications: { ...DEFAULT_SETTINGS.notifications, ...(rest.notifications ?? {}) } };
      },
    },
  ),
);

export const getSettings = () => useSettings.getState();

/** Settings worth syncing to the cloud (no secrets are kept in settings; provider keys live on the server). */
export function syncableSettings(s: Settings): Partial<Settings> {
  return { ...s };
}
