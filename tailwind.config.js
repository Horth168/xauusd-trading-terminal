/** @type {import('tailwindcss').Config} */
// AUREX design tokens. Every color is a CSS variable (see src/index.css) so dark/light themes switch at runtime.
const v = (name) => `rgb(var(--${name}) / <alpha-value>)`;
const scale = (prefix, steps) => Object.fromEntries(steps.map((s) => [s, v(`${prefix}-${s}`)]));

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: scale('ink', [950, 900, 850, 800, 700, 600, 500, 400, 300, 200, 100]),
        gold: scale('gold', [200, 300, 400, 500, 600]),
        up: v('up'),
        down: v('down'),
        info: v('info'),
        // "white" is the contrast colour: white on dark, near-black on light, so hairlines (border-white/5) and
        // hover tints (bg-white/[0.04]) work in both themes.
        white: v('contrast'),
        // fixed near-black for text on gold surfaces (never inverts)
        obsidian: '#090B0F',
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        display: ['"Space Grotesk"', 'Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      boxShadow: {
        card: '0 1px 0 rgb(var(--contrast) / 0.03) inset, 0 10px 30px -16px rgb(0 0 0 / var(--shadow-alpha))',
        pop: '0 24px 60px -20px rgb(0 0 0 / var(--shadow-alpha))',
      },
    },
  },
  plugins: [],
};
