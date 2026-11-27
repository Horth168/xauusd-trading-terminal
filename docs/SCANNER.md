# Optional background scanner & Web Push

AUREX works fully in the browser: while the app is open it analyses XAU/USD, tracks signals and shows in-app /
browser notifications. The **scanner** is optional — run it only if you want BUY/SELL push notifications on your
phone **while the app is closed**. It is analysis-only and can never place, modify or close a trade.

```
Twelve Data / Pyth (read-only) ──► scanner (this folder) ──► Firestore + Web Push ──► iPhone / Android
```

No broker, no MT5 terminal. It runs on any always-on machine with Node.js 22 (home PC, cheap Linux VPS,
Raspberry Pi). Serverless cron on Vercel's free plan runs at most daily, which is too slow for signals.

## Setup (≈10 minutes)

1. `cd scanner && npm install`
2. Copy `.env.example` to `.env` and fill in:
   * `MARKET_PROVIDER=twelvedata` + `TWELVEDATA_API_KEY` (free) — or `MARKET_PROVIDER=pyth` + `PYTH_API_KEY` (paid).
   * `SCANNER_UID` — AUREX → Notifications → *Background scanner* shows your user id.
   * `FIREBASE_SERVICE_ACCOUNT=./service-account.json` — Firebase Console → Project settings → Service accounts →
     *Generate new private key*. Keep it private (git-ignored).
   * `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` — `npm run vapid`. Set the public key on Vercel as `VITE_VAPID_PUBLIC_KEY`.
3. Check without writing anything: `npm run dry-run` (prints price, candle counts and the current decision).
4. Start: `npm start` (use pm2, systemd or Windows Task Scheduler to keep it running).

## Request budget
Each timeframe is re-downloaded only after its current candle closes (~420 Twelve Data requests/day for an M5 entry
timeframe). The free plan allows 800/day **for the whole key**, shared with the web app — use a separate free key
for the scanner if you keep the app open all day.

## Behaviour
* Uses the same deterministic engine as the app and backtester (closed candles only — no look-ahead).
* Market closed (Pyth schedule) or stale data ⇒ no signals and no notifications.
* Each notification is sent once: the event key is the `notification_log` document id.
* Spot XAU/USD has no bid/ask: an assumed spread of $0.25 is applied to BUY entries and SELL stops.
