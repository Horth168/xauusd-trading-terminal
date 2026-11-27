// Prepares the Vercel environment variables for AUREX phone notifications (cloud scanner) and writes them to
// vercel-env.local.txt (git-ignored) so you can copy-paste them into Vercel. Nothing is uploaded anywhere.
//
//   npm run push:env
//
// Reads: scanner/.env (VAPID keys), scanner/service-account.json (Firebase Admin key you download),
// optional SCANNER_UID argument:  npm run push:env -- <your-user-id>
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
const envFile = Object.fromEntries(read('scanner/.env').split(/\r?\n/).map((l) => /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]));
const out = [];
const problems = [];

const vapidPub = envFile.VAPID_PUBLIC_KEY, vapidPriv = envFile.VAPID_PRIVATE_KEY;
if (!vapidPub || !vapidPriv) problems.push('VAPID keys not found in scanner/.env — run:  cd scanner && npm run vapid  and paste them into scanner/.env');

const saPath = ['scanner/service-account.json', 'service-account.json'].find(existsSync);
let saB64 = '';
if (!saPath) problems.push('Firebase key file missing: Firebase Console → ⚙ Project settings → Service accounts → "Generate new private key" → save it as scanner/service-account.json');
else {
  try { const sa = JSON.parse(readFileSync(saPath, 'utf8')); if (!sa.private_key || !sa.client_email) throw new Error('not a service-account key'); saB64 = Buffer.from(JSON.stringify(sa)).toString('base64'); }
  catch (e) { problems.push(`${saPath} is not a valid service-account JSON (${e.message})`); }
}

const uid = (process.argv[2] || envFile.SCANNER_UID || '').trim();
if (!uid) problems.push('Your AUREX user id is missing: open AUREX → Notifications → "Cloud scanner" → copy your user id, then run:  npm run push:env -- <user-id>');

const cron = randomBytes(24).toString('base64url');
out.push('# AUREX — Vercel → Project → Settings → Environment Variables (Production). Add each NAME = VALUE, then Redeploy.');
out.push('# This file contains secrets: it is git-ignored. Delete it after you have pasted the values.');
out.push('');
if (vapidPub) out.push(`VAPID_PUBLIC_KEY=${vapidPub}`);
if (vapidPriv) out.push(`VAPID_PRIVATE_KEY=${vapidPriv}`);
out.push(`VAPID_SUBJECT=${envFile.VAPID_SUBJECT || 'mailto:you@example.com'}`);
if (saB64) out.push(`FIREBASE_SERVICE_ACCOUNT=${saB64}`);
if (uid) out.push(`SCANNER_UID=${uid}`);
out.push(`CRON_SECRET=${cron}`);
out.push('');
out.push('# cron-job.org job (every 5 minutes):');
out.push('#   URL:    https://xauusd-trading-terminal.vercel.app/api/cron-scan');
out.push(`#   Header: Authorization: Bearer ${cron}`);
writeFileSync('vercel-env.local.txt', out.join('\n') + '\n');

console.log(`\nWrote vercel-env.local.txt (${out.filter((l) => /^[A-Z]/.test(l)).length} variables). It is git-ignored — never commit or share it.`);
if (problems.length) { console.log('\nStill needed:'); for (const p of problems) console.log(`  • ${p}`); console.log('\nFix the items above and run  npm run push:env  again.'); }
else console.log('\nAll values found. Paste them into Vercel, redeploy, then create the cron-job.org job shown at the bottom of the file.');
