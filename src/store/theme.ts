import { useEffect } from 'react';
import { create } from 'zustand';
import { useSettings } from './settings';

/** Resolved theme ('system' follows the OS). Charts subscribe to this to recolour without reloading. */
export const useResolvedTheme = create<{ theme: 'dark' | 'light' }>(() => ({
  theme: (document.documentElement.dataset.theme as 'dark' | 'light') || 'dark',
}));

function resolve(pref: 'dark' | 'light' | 'system'): 'dark' | 'light' {
  if (pref === 'system') return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  return pref;
}

function apply(theme: 'dark' | 'light') {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute('content', theme === 'light' ? '#F4F3EF' : '#090B0F');
  useResolvedTheme.setState({ theme });
}

export function useThemeEffect() {
  const pref = useSettings((s) => s.theme ?? 'dark');
  useEffect(() => {
    apply(resolve(pref));
    if (pref !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const h = () => apply(resolve('system'));
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, [pref]);
}

/** Read a design token as a CSS colour string, e.g. token('gold-400') → 'rgb(214 182 109)'. */
export function token(name: string, alpha?: number): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
  if (!v) return '#888';
  return alpha == null ? `rgb(${v})` : `rgb(${v} / ${alpha})`;
}
