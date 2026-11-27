import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type PriceScaleModeId = 'normal' | 'log' | 'percent';

/**
 * Chart-only display preferences (device-local, theme-independent). Kept separate from the synced app settings so
 * the chart can evolve without touching the settings schema. `showSessions` / `magnet` stay in useSettings.
 */
export interface ChartPrefs {
  /** crosshair snaps to OHLC of the hovered candle */
  crosshairMagnet: boolean;
  priceScaleMode: PriceScaleModeId;
  /** countdown to candle close under the last-price label */
  showCountdown: boolean;
  showWatermark: boolean;
  showGrid: boolean;
  /** shade London / New York hours behind intraday candles (off by default: keeps the background clean) */
  sessionShading: boolean;
  /** volume histogram — only ever drawn when the provider really supplies volume */
  showVolume: boolean;
  /** indicator rows in the top-left legend */
  legendIndicatorsOpen: boolean;
}

interface ChartPrefsStore extends ChartPrefs {
  setPrefs: (patch: Partial<ChartPrefs>) => void;
}

export const DEFAULT_CHART_PREFS: ChartPrefs = {
  crosshairMagnet: true,
  priceScaleMode: 'normal',
  showCountdown: true,
  showWatermark: true,
  showGrid: true,
  sessionShading: false,
  showVolume: true,
  legendIndicatorsOpen: true,
};

export const useChartPrefs = create<ChartPrefsStore>()(
  persist(
    (set) => ({ ...DEFAULT_CHART_PREFS, setPrefs: (patch) => set(patch) }),
    { name: 'xau-chart-prefs', version: 1, merge: (persisted, current) => ({ ...current, ...(persisted as Partial<ChartPrefs>) }) },
  ),
);
