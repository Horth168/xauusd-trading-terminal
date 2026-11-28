# AURUM gold indicators for TradingView (Pine Script v6)

| File | What it is |
|---|---|
| `aurum-ai-sniper-v1.pine` | **AURUM AI SNIPER V1**: Smart-Money indicator (liquidity sweep → CHoCH/BOS → displacement → FVG), TP1/TP2/TP3 |
| `aurum-ai-sniper-v1-strategy.pine` | Same engine for the Strategy Tester |
| `aurum-msnr-fibonacci-sniper.pine` | **AURUM MSNR FIBONACCI SNIPER**: support/resistance + structure, Fibonacci 50% target |
| `aurum-msnr-fibonacci-sniper-strategy.pine` | Same engine for the Strategy Tester |

All four compiled without errors in TradingView (Pine Script v6) on OANDA:XAUUSD.
They are built from `src/` by `python build.py`: each indicator and its strategy share one engine file, so their entries
and exits are identical. Edit `src/*.pine`, not the built files.

The same two engines are also built into the AUREX app (Chart → Indicators → "AURUM AI Sniper V1" / "AURUM MSNR
Fibonacci Sniper").

> Not financial advice. Nothing here guarantees a win rate or profit. Test before using real money.

## Install

1. TradingView → open a XAUUSD chart (e.g. OANDA:XAUUSD), timeframe **1m** (5m and 15m also work).
2. Open **Pine Editor** (bottom panel) → select everything → paste the whole file → **Add to chart**.
3. Optional: **Save** to keep it in your account. The free Basic plan allows only 1 saved script and 2 indicators per
   chart; unsaved scripts work until you reload the page.

## AURUM AI SNIPER V1: how it decides

**BUY** (SELL is the mirror):
1. **Liquidity sweep**: price trades below a confirmed swing low, equal lows, the previous (UTC) day low or the Asian
   session low, and the same candle closes back above it.
2. **Structure shift**: within 30 candles, a candle **closes** above the last confirmed swing high (CHoCH if the
   structure was bearish, otherwise BOS).
3. **Displacement**: a strong candle since the sweep (body ≥ 1 × ATR and ≥ 60% of its range).
4. **FVG**: if a bullish FVG formed after the sweep, wait up to 20 candles for price to come back into it and close
   bullish there. If price breaks below the sweep low first, the setup is cancelled. Without an FVG the entry is the
   structure-shift close.
5. **Grade** from six confirmations: M15 trend (or a confirmed reversal), M5 momentum, EMA 50/200, displacement, FVG
   retrace, momentum (RSI 14 + EMA 20 + volume when real). **A+** = all 6 · **A** = M15 OK and 4 of 6 ·
   **B** = 3 of 6 (off by default).
6. Required on top: an allowed session (London, New York and the overlap by default, Cambodia time), not choppy
   (efficiency ratio and ATR filters), and an SL no wider than 4 × ATR.

**Levels**: SL = beyond the sweep extreme + 0.2 × ATR (never closer than 0.5 × ATR). TP1/TP2/TP3 = 1R/2R/3R
(configurable). "Trade closes at" (default TP2) decides when a trade counts as a win.

## AURUM MSNR FIBONACCI SNIPER: how it decides

**MSNR levels**: support and resistance come from confirmed major swings on **candle bodies** (the line-chart peaks
and valleys MSNR uses; switch to wicks in settings), widened into zones of ± 0.3 × ATR. Each zone counts its
reactions. A support closed through becomes resistance (and the reverse, shown as S→R / R→S); a zone broken a second
time is removed.

**BUY** (SELL is the mirror):
1. Price comes down into a support zone (zone test; "price entering support" alert).
2. **Rejection**: a candle with a lower wick ≥ 45% of its range closing above the zone middle, or a bullish engulfing.
3. **Structure**: within 20 candles a candle **closes** above the last confirmed minor swing high (CHoCH/BOS) and
   above the zone. That close is the entry.
4. **Fibonacci**: the measured swing runs from the most recent confirmed major swing high **above the confirmation
   level** (where the drop into support started) to the lowest low of the test.
   * **Retracement** (default): TP = test low + 50% × (swing high − test low)
   * **Projected measured move**: TP = entry + 50% × (swing high − test low)

   If the TP is not above the entry, or reward : risk is below the minimum (1.5), **there is no trade**. No other
   Fibonacci level is used instead. "50%" is a price level, not a probability.
5. SL = below the zone / test low − 0.2 × ATR (never closer than 0.5 × ATR).
6. **Grade**: A+ = strong zone (2+ reactions or flipped) + strong rejection + M15 trend + M5 structure ·
   A = at least one of M15 / M5 agrees · B = neither (off by default).

## No repainting

* Signals are only on **confirmed candle closes** (`barstate.isconfirmed`); levels never move afterwards.
* Swing points are confirmed `swing length` candles after they form (AI Sniper 5, MSNR 10 major / 3 minor). Structure
  breaks and zones therefore appear with that delay, and signals never use an unconfirmed swing.
* Higher timeframes use `request.security(..., lookahead = barmerge.lookahead_off)` with TradingView's
  confirmed-bar indexing, so only the last **closed** M5 / M15 candle is used, in history and in real time alike.

## Statistics (dashboard)

* One trade at a time; every signal is counted once and losing trades are never removed.
* A trade wins only when its TP is actually reached. If the SL and TP are both touched in the same candle, it counts as
  a **loss** (the order inside a candle is unknown).
* "Round-trip cost" (default 0.30 in price) is subtracted from every trade's R. Open trades are not counted.
* TP1/TP2/TP3 hit rates follow price until the SL, TP3 or the next trade. "SL hit (before TP3)" includes trades that
  first reached the target and then came back to the stop.
* Statistics only cover the candles loaded on your chart (about 5–20k candles, depending on your plan).

## Backtest in TradingView

1. Add the **strategy** file to the chart. Settings → Properties: set commission and slippage to what your broker
   charges (defaults: 2 ticks slippage, 1% margin, $100 risk per trade).
2. Position size = risk per trade ÷ SL distance, so **net profit ÷ 100 = net R**.
3. Test on **1m, 5m and 15m**, in trending and in ranging weeks, with different swing lengths, Fibonacci methods and
   SL buffers.
4. When SL and TP are inside the same candle, TradingView's broker emulator guesses the order from the candle's open.
   The indicator always counts that case as a loss, so the indicator's numbers can be slightly worse than the
   strategy's.

## Backtest done in the AUREX app (honest results)

Real XAUUSD candles from the app's data feed; costs 0.30 per trade; default settings (A+ and A only):

| Engine | M1 (18–28 Nov, 15,000 candles) | M5 (14 Oct – 28 Nov) | M15 (12 Aug – 28 Nov) |
|---|---|---|---|
| AI Sniper (TP2) | 7 trades · 14% win · −4.2R | 4 trades · 50% win · +0.5R | 8 trades · 13% win · −5.4R |
| MSNR (50% retracement) | 2 trades · 50% · +0.8R | 2 trades · 0% · −2.1R | 0 trades |
| MSNR (50% projection) | 5 trades · 60% · +3.7R | 9 trades · 11% · −6.8R | 3 trades · 67% · +2.3R |

On TradingView's own M1 data (23–28 Nov) the AI Sniper strategy made 5 trades, 2 winners, profit factor 1.33.

These samples are far too small to show an edge either way, and results change a lot with timeframe and settings.
With looser settings (B grade on, filters off) the AI Sniper got 17–61 trades per timeframe, mostly with a negative
net R. **Neither engine has shown a reliable positive expectancy yet.** Forward-test on a demo account first.

## Alerts

* Simple alerts: right-click the chart → Add alert → condition = the indicator → choose one of: A+ BUY, A+ SELL, A BUY,
  A SELL, TP1/TP2/TP3 reached, Stop loss reached, M15 trend changed (AI Sniper); A+/A BUY/SELL, price entering
  support/resistance, bullish/bearish BOS, bullish/bearish CHoCH, Fibonacci 50% TP reached, Stop loss reached (MSNR).
* **Full details** (symbol, timeframe, direction, entry, SL, TP, RR, quality): create one alert with condition
  **"Any alert() function call"**. Its messages include every price.
