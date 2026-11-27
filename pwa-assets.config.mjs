import { defineConfig, minimal2023Preset } from '@vite-pwa/assets-generator/config';

// AUREX icons. Transparent/rounded icon for favicons & "any" purpose; full-bleed obsidian background for the
// iOS home-screen icon and the Android maskable icon (the OS applies its own mask, so no white corners).
export default defineConfig({
  preset: {
    ...minimal2023Preset,
    maskable: { ...minimal2023Preset.maskable, padding: 0.32, resizeOptions: { background: '#090B0F', fit: 'contain' } },
    apple: { ...minimal2023Preset.apple, padding: 0.26, resizeOptions: { background: '#090B0F', fit: 'contain' } },
  },
  images: ['public/brand/aurex-mark.svg'],
});
