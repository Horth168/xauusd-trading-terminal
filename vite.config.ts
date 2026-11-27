import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// Dev only: AUREX_API_PROXY=https://<deployment> in a git-ignored .env.<mode> file lets `vite dev` use a deployed
// /api (real candles) without running `vercel dev`. Never used in production builds.
export default defineConfig(({ mode }) => ({
  server: (() => {
    const target = loadEnv(mode, process.cwd(), '').AUREX_API_PROXY;
    return target ? { proxy: { '/api': { target, changeOrigin: true, secure: true } } } : {};
  })(),
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.ico', 'favicon.svg', 'apple-touch-icon-180x180.png', 'icon.svg', 'brand/*.svg', 'push-sw.js'],
      manifest: {
        id: '/',
        name: 'AUREX — AI Gold Analytics',
        short_name: 'AUREX',
        description: 'XAU/USD analysis, AI signals, backtesting and a private trading journal. Analysis only — never places trades.',
        theme_color: '#090B0F',
        background_color: '#090B0F',
        categories: ['finance', 'productivity'],
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        scope: '/',
        icons: [
          { src: 'pwa-64x64.png', sizes: '64x64', type: 'image/png' },
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'favicon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
        shortcuts: [
          { name: 'Chart', url: '/chart', icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }] },
          { name: 'AI Assistant', url: '/assistant', icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }] },
          { name: 'Journal', url: '/journey', icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }] },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        // Market data is never served from the SW cache: live/delayed status must be truthful.
        runtimeCaching: [],
        // Web Push: notifications from the background scanner work while the app is closed.
        importScripts: ['push-sw.js'],
      },
    }),
  ],
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks: {
          firebase: ['firebase/app', 'firebase/auth', 'firebase/firestore', 'firebase/storage'],
          charts: ['lightweight-charts'],
          recharts: ['recharts'],
        },
      },
    },
  },
  test: { environment: 'node' },
}) as any);
