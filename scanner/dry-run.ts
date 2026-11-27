/**
 * Dry run: market data → analysis engine, printed to the console. No Firebase, no notifications.
 *   npm run dry-run      (needs TWELVEDATA_API_KEY, or MARKET_PROVIDER=pyth + PYTH_API_KEY, in scanner/.env)
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { marketClient } from './market';
import { scanStep } from '../src/ai/monitor';
import { reportSummary } from '../src/ai/explain';

const here = dirname(fileURLToPath(import.meta.url));
const f = resolve(here, '.env');
if (existsSync(f)) for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
  const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
  if (m && !line.trim().startsWith('#') && process.env[m[1]] == null) process.env[m[1]] = m[2];
}
const provider = process.env.MARKET_PROVIDER === 'pyth' ? 'pyth' : 'twelvedata';
const tdKey = process.env.TWELVEDATA_API_KEY, pythKey = process.env.PYTH_API_KEY;
if (provider === 'twelvedata' && !tdKey) { console.error('TWELVEDATA_API_KEY missing in scanner/.env'); process.exit(1); }
if (provider === 'pyth' && !pythKey) { console.error('PYTH_API_KEY missing in scanner/.env'); process.exit(1); }
const client = marketClient({ provider, tdKey, pythKey, assumedSpread: 0.25, entryTf: () => 'M5' });
const set = await client.loadCandles();
const { market, open } = await client.loadMarket(set);
console.log(`market: ${provider} XAU/USD ${market.bid} (assumed spread ${market.spread}) · market ${open ? 'open' : 'closed'} · fresh=${market.fresh}`);
console.log('candles:', Object.entries(set).map(([tf, b]) => `${tf}=${b!.length}`).join(' '));
const t0 = performance.now();
const r = scanStep(set, market, {}, [], { asOf: market.updatedAt });
console.log(`analysis: ${(performance.now() - t0).toFixed(0)} ms`);
console.log('decision:', r.report.decision, '|', r.report.status, '| score', r.report.score.total);
console.log('summary :', reportSummary(r.report));
for (const a of r.report.agents) console.log(` - ${a.title}: ${a.summary}`);
for (const w of r.report.waitReasons.slice(0, 6)) console.log('   wait:', w);
console.log('dry run OK — nothing was written and no notification was sent.');
