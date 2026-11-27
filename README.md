# AUREX · AI Gold Analytics

A personal, professional XAU/USD workspace: independent market data, a deterministic AI gold analyst with an AI
assistant, a strategy library with an honest candle-based tester, and a private trading journal with P&L calendar,
performance analytics and deposit/withdrawal tracking. Installable as a PWA on iPhone and Android.

> **Analysis only.** AUREX has no broker connection and can never place, modify or close a trade. It produces
> analysis and trade ideas; you decide and execute manually on your own trading platform.

**Stack:** React 18 + TypeScript + Vite · Tailwind (CSS-variable design tokens, dark & light) · TradingView
Lightweight Charts v5 · Recharts · Zustand · Firebase (Auth, Firestore, Storage) · Vercel (static + serverless).

## Market data — read this first

AUREX no longer uses Exness or MetaTrader 5. Prices come from independent spot XAU/USD providers through a
server-side proxy (`api/market.ts`), so keys never reach the browser.

| Provider | Access (verified Nov 2026) | What AUREX gets | Status label |
|---|---|---|---|
| **Pyth Network** (optional primary) | Every Hermes/Pyth Pro request needs a key since the Aug 2026 Pyth Core upgrade; ongoing use is a paid plan. Key: app.pyth.com | Streamed aggregate price (SSE relay `api/pyth-stream.ts`), OHLC history (H4 built from H1). No bid/ask, no volume | **LIVE** while a streamed price is ≤ 15 s old |
| **Twelve Data** (default) | Free key, 8 requests/min and 800/day per key; WebSocket is trial-only on the free plan | XAU/USD candles M1…MN1, polled (default 60 s). No bid/ask, no volume | **DELAYED** (with age) |
| **gold-api.com** (fallback) | Keyless | Latest spot quote only — **no candles** | **DELAYED** (quote only) |

* **Auto mode:** Pyth (if `PYTH_API_KEY`) → Twelve Data (if `TWELVEDATA_API_KEY`) → gold-api.com quote → **OFFLINE**.
  Failing providers are skipped after 3 consecutive errors and re-probed later; sources are never mixed (charts reload
  when the source changes).
* **Truthful status:** LIVE only for a streamed price ≤ 15 s old; DELAYED for polled data; **STALE** with the real age
  when a price is older than expected; **MARKET CLOSED** from Pyth's published XAU/USD trading schedule (keyless
  metadata); **OFFLINE** when nothing is reachable. Prices and candles are never simulated.
* **Spot ≠ your broker:** independent XAU/USD spot can differ from a broker's XAUUSD CFD quote (spread, markup,
  server clock). Spot feeds have no bid/ask, so the AI applies a configurable *assumed* broker spread (default $0.25)
  and labels it.
* Reliability: retry with exponential backoff, automatic reconnection, client-side request budget for the free
  Twelve Data plan, IndexedDB candle cache (also used if a provider is briefly unreachable), provider health
  (last success, latency, last error) in **Settings → Market data**, with a *Test* button per provider.

## Features

* **Dashboard** — gold price & daily change, market/feed status, today/month/total trading P&L, win rate, best
  strategy, equity curve, monthly P&L, calendar preview, recent AI signals, market trend summary, alerts, recent trades.
* **Chart** — Lightweight Charts with M1 M5 M15 M30 H1 H4 D1 (more in the overflow menu), crosshair OHLC legend,
  live price line, zoom/scroll with lazy history, full screen, theme-aware colours, mobile toolbar with bottom sheets.
  Drawing tools (horizontal line, trendline, rectangle, S/R zone, Fib retracement/extension, long/short R:R, text …)
  saved per account. Toggleable AI overlays: entry, SL, TP1–TP3, S/R, supply/demand, liquidity, FVG, BOS, CHoCH.
* **Indicators** — EMA, SMA, RSI, MACD, Bollinger Bands, Stochastic, CCI, ATR, ADX, Supertrend, VWAP (only with real
  volume), Fibonacci levels, pivot points, Donchian, Heikin Ashi, Ichimoku; parameters, colours, width, overlay/pane,
  presets — plus the JavaScript custom indicator/strategy editor ([docs/INDICATORS.md](docs/INDICATORS.md)).
* **AI Gold Analyst** — deterministic, closed-candle multi-timeframe engine (D1 direction → H4 structure → H1 bias →
  M15 setup → M5 entry, configurable): market structure (HH/HL/LH/LL, BOS, CHoCH, ranges), Smart Money Concepts
  (sweeps, equal highs/lows, order blocks, FVGs, premium/discount, supply/demand, inducement, liquidity pools) and
  indicators. BUY/SELL only when every mandatory rule is met on fresh data, otherwise **WAIT**. Entry, SL, TP1–TP3
  are calculated from structure/ATR with every step shown; the score is a rule-based confidence checklist, **not** a
  win probability. Signal lifecycle: WAITING → CONFIRMED → ACTIVE → TP1/TP2/TP3 HIT or STOP LOSS HIT, CANCELLED, EXPIRED.
* **AUREX AI Assistant** — chat grounded on real app data (analysis report, price/freshness, signals, journal and
  backtest summaries); conversation history, suggestions, markdown tables/code. Every price in an AI answer is
  audited against the data it was given. Without `ANTHROPIC_API_KEY` it shows setup steps and still answers with
  deterministic rule-based analysis.
* **Strategy library & tester** — 12 ready strategies with one-click **Backtest**; spread/slippage/commission,
  long/short/both, risk % or fixed lots, full statistics, equity/balance curves, monthly and long/short breakdowns,
  trade list, CSV, saved runs, comparison, trade markers and replay, in-sample/out-of-sample split and robustness
  view (the highest return is never automatically "best"). [docs/BACKTESTING.md](docs/BACKTESTING.md)
* **My Trading Journey** — manual trade records with all fields (screenshots, emotions, mistakes, lessons),
  automatic P&L from configurable contract size, manual P&L override, CSV import/export.
* **P&L calendar** — profit/loss heat map, daily P&L and trade counts, monthly statistics, click a day for its trades.
* **Performance analytics** — any period; P&L, win rate, profit factor, R:R, drawdown, best/worst strategy, weekday
  and session, holding time, and charts.
* **Deposits & withdrawals** — kept separate from trading P&L: `Net Trading P&L`, `Net Cash Contribution`,
  manually maintained account balance.
* **Notifications** — confirmed BUY/SELL, TP/SL hit, price alerts, analysis updates; each toggleable, de-duplicated,
  suppressed on stale data. Optional always-on scanner for Web Push while the app is closed ([docs/SCANNER.md](docs/SCANNER.md)).
* **Settings** — theme, timezone (default Asia/Phnom_Penh), currency, default timeframe/layout, contract size,
  market-data provider, AI configuration, notifications, account, full JSON data export, privacy.

## Develop

```bash
npm install
npm run dev          # http://localhost:5173 — /api routes need `vercel dev` (or a deployment)
npm test             # market data, indicators, AI engine & signals, backtester, journal maths
npm run typecheck
npm run build
```

Local UI without Firebase: `npm run dev -- --mode localtest` with a `.env.localtest` that blanks
`VITE_FIREBASE_API_KEY` (local mode stores records in the browser only).

## Deploy (Vercel)

The repository is deployed as-is (static Vite build + `api/` serverless functions). Set environment variables in
Vercel → Project → Settings → Environment Variables (see [.env.example](.env.example) — names only):

| Variable | Where | Required |
|---|---|---|
| `VITE_FIREBASE_*` | browser (public config) | yes, for sign-in & sync |
| `TWELVEDATA_API_KEY` | server | yes (free) — candles, analysis, backtests |
| `PYTH_API_KEY` | server | optional (paid) — streaming primary |
| `ANTHROPIC_API_KEY`, `AI_MODEL` | server | optional — AI explanations & assistant |
| `FIREBASE_PROJECT_ID` | server | recommended — verifies ID tokens on protected routes |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `VITE_VAPID_PUBLIC_KEY` | server/browser | only for Web Push |

Firestore/Storage rules: this project shares a Firebase project with another app — merge the `xau_users` blocks
from `firestore.rules` / `storage.rules` instead of overwriting ([docs/FIREBASE.md](docs/FIREBASE.md)).

## Install on iPhone / Android

Open the site in Safari (iPhone) or Chrome (Android) → **Add to Home Screen**. AUREX runs full-screen with
safe-area spacing for the Dynamic Island and home indicator. For push notifications on iPhone: iOS 16.4+, open the
installed app → Notifications → *Enable*.

## Project layout

```
api/                 Vercel functions: market-data proxy, Pyth stream relay, AI analyst & assistant, push test
scanner/             optional always-on scanner (Twelve Data/Pyth → engine → Firestore → Web Push)
src/market/          providers, feed manager, market hours, aggregation, freshness
src/chart/           chart pane, drawing layer & tools, indicator dialogs
src/indicators/      TA library, built-ins, script runtime + worker
src/ai/              deterministic analysis engine, signals, assistant client
src/backtest/        engine, strategy library, validation, worker
src/journal/         journal / calendar / analytics / cashflow maths
src/components/      brand, UI primitives, status
firestore.rules, storage.rules, firestore.indexes.json
```

## Known limitations

* Free Twelve Data data is polled (not streamed) and shared by everything using the key (8 req/min, 800/day).
* Pyth streaming requires a paid Pyth API key.
* No bid/ask or volume for spot XAU/USD from these providers: VWAP/volume tools stay empty rather than fake values.
* Backtests are OHLC-candle based: no tick data, intrabar order unknown (resolved conservatively), constant spread, no swap.
* Price alerts and in-app notifications run while the app is open; background push needs the optional scanner.
