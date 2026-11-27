import { sessionState } from '../lib/time';

const cache = new Map<number, string | null>();

/**
 * Background tint for a candle opened at `time`: London and New York (the sessions that drive gold) are shaded,
 * New York wins during the overlap; Asian hours stay unshaded. Pure clock maths (DST-aware), no market data.
 */
export function sessionTint(time: number, light: boolean): string | null {
  const slot = Math.floor(time / 900);
  const key = light ? -slot - 1 : slot;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const st = sessionState(slot * 900);
  const ny = st.find((s) => s.name === 'New York')?.isOpen;
  const ldn = st.find((s) => s.name === 'London')?.isOpen;
  const a = light ? 0.07 : 0.055;
  const v = ny ? `rgba(232, 194, 90, ${a})` : ldn ? `rgba(34, 176, 125, ${a})` : null;
  if (cache.size > 20000) cache.clear();
  cache.set(key, v);
  return v;
}
