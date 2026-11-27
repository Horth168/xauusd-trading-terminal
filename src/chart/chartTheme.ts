import { token } from '../store/theme';

/**
 * Theme token as a comma-separated rgba() string. lightweight-charts' colour parser expects the classic syntax,
 * so the space-separated `rgb(r g b / a)` returned by token() is converted.
 */
export function tok(name: string, alpha = 1): string {
  const m = /rgb\((\d+)\s+(\d+)\s+(\d+)/.exec(token(name));
  return m ? `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${alpha})` : alpha === 1 ? '#888888' : `rgba(136, 136, 136, ${alpha})`;
}

const isLight = () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';

/**
 * Chart colours. Background / text / grid follow the theme tokens; candles use high-saturation teal-green and red
 * (tuned per theme for contrast) so up and down bars are unmistakable at a glance.
 */
export function chartColors() {
  const light = isLight();
  const up = light ? '#089981' : '#26A69A';
  const down = light ? '#F23645' : '#EF5350';
  return {
    light,
    bg: tok('ink-950'), text: tok('ink-300'), grid: tok('contrast', 0.05), border: tok('contrast', 0.08),
    cross: tok('contrast', 0.38), crossLabel: light ? '#131722' : '#2A2F3A', up, down,
    upFill: light ? 'rgba(8, 153, 129, 0.45)' : 'rgba(38, 166, 154, 0.5)', downFill: light ? 'rgba(242, 54, 69, 0.45)' : 'rgba(239, 83, 80, 0.5)',
    gold: tok('gold-400'), goldTop: tok('gold-400', 0.28), goldBottom: tok('gold-400', 0), info: tok('info'),
    alert: '#E59A4F', fg: tok('ink-100'), sep: tok('contrast', 0.06), sepHover: tok('contrast', 0.12),
    watermark: tok('contrast', light ? 0.06 : 0.045),
  };
}
export type ChartColors = ReturnType<typeof chartColors>;
