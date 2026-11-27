// Regenerates AUREX icons: rounded app icon (favicons, PWA "any") from public/icon.svg, and full-bleed
// iOS/maskable icons from the brand mark (see pwa-assets.config.mjs).
import { execSync } from 'node:child_process';
import { readdirSync, renameSync, unlinkSync } from 'node:fs';

execSync('npx pwa-assets-generator --preset minimal-2023 public/icon.svg', { stdio: 'inherit' });
execSync('npx pwa-assets-generator --config pwa-assets.config.mjs', { stdio: 'inherit' });
for (const n of ['apple-touch-icon-180x180.png', 'maskable-icon-512x512.png']) renameSync(`public/brand/${n}`, `public/${n}`);
for (const n of readdirSync('public/brand')) if (/\.(png|ico)$/.test(n)) unlinkSync(`public/brand/${n}`);
