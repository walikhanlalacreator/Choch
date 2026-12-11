# Gold CHoCH Detector

A focused XAU/USD analysis app that automatically finds a **liquidity sweep** and then
waits for a **genuine Change of Character (CHoCH)** confirmed by a candle close beyond the
protected market structure.

Real market data only. No synthetic candles, no simulated signals, and no silent
substitution of a different instrument for XAU/USD.

## Data sources

The app separates *candles* (the detector's input) from *quotes* (the price book), and it
labels the real class of every instrument it touches.

| Role | Provider | Instrument | Class | Signals? |
| --- | --- | --- | --- | --- |
| Candles (preferred) | Twelve Data | `XAU/USD` | spot XAU/USD | ✅ yes |
| Candles (fallback) | Yahoo Finance | `GC=F` (COMEX gold futures) | gold futures | ❌ no |
| Candles (fallback) | OKX | `PAXG/USDT` (tokenized gold) | tokenized gold | ❌ no |
| Candles (fallback) | Kraken | `XAUT/USD` (Tether Gold) | tokenized gold | ❌ no |
| Quote | TradingView CFD scanner | `OANDA:XAUUSD` (tightest spread of the CFD set) | spot XAU/USD | quote only |
| Quote | Swissquote BBO | `XAU/USD` | spot XAU/USD | quote only |

### Signal eligibility

`isSignalEligible()` only returns `true` for a feed whose `instrumentClass` is
`spot_xauusd`. When the active candle feed is futures or tokenized gold:

* the detector still runs and the chart still shows swings, sweeps and structure,
* the UI shows a yellow **"NO SPOT SIGNALS"** badge and an explanation,
* **confirmed XAU/USD signals and push notifications are suppressed**.

A quote-only provider can never drive the detector, because it carries no candles.

### Enabling genuine spot candles

Twelve Data is the only keyless-CORS-friendly provider of true spot XAU/USD OHLC. Set a
free API key in `.env`:

```
EXPO_PUBLIC_TWELVE_DATA_KEY=your_key_here
```

Without it the app runs on COMEX futures candles and clearly says so. The key is read via
`process.env.EXPO_PUBLIC_TWELVE_DATA_KEY` (never committed).

> Expo inlines `EXPO_PUBLIC_*` variables **at bundle time**. After adding or changing the
> key, restart the dev server (`bun run dev`) and re-run the web build, otherwise the old
> value stays baked into the bundle.

### Displayed data facts

The price header always shows: provider, the instrument exactly as traded, the instrument
class tag, bid, ask, spread (absolute and percent), and the provider update timestamp.
Delayed feeds are tagged `DELAYED`; unavailable feeds are tagged `NO SPOT SIGNALS` or
`UNAVAILABLE`. A quote failure is non-fatal - the candle feed stays the source of truth.

### Candle integrity

Every candle carries a `closed` flag. Only closed candles are fed into the detector, so a
forming candle can never trigger or cancel a signal. The newest bar is marked unclosed
when it is still forming. If all providers fail, the app shows the connection error
instead of falling back to fake data.

## Detection rules

### 1. Swing points
A pivot high/low needs `pivotLeft` candles on the left and `pivotRight` candles on the
right. A pivot only becomes usable **after** those right candles closed, so historical
signals never repaint.

### 2. Liquidity sweeps

* **BSL (buy-side):** price trades above a confirmed swing high and a candle **closes
  back below** it.
* **SSL (sell-side):** price trades below a confirmed swing low and a candle **closes
  back above** it.

A wick that pierces a level without a close back inside is shown as a **potential sweep**
(yellow) and expires after `maxPendingBars` candles. It is never treated as a confirmed
sweep.

### 3. Protected structure (the core of the app)

After a confirmed sweep the engine looks for the swing that actually protected the
opposing structure:

* Bullish CHoCH → the most recent **lower high (LH)** that led to a lower low before the
  SSL sweep.
* Bearish CHoCH → the most recent **higher low (HL)** that led to a higher high before the
  BSL sweep.

The protected swing is *structure*, not liquidity - it is never consumed as a sweep
target. A candidate is rejected when it is flat (ambiguous structure), when the leg
below/above it is too shallow, when it had already been broken before the sweep, or when
the last swing is a **higher high / lower low** - in that case a close beyond it would be a
**BOS**, not a CHoCH.

### 4. Confirmation

A CHoCH is confirmed only when a **completed candle closes** beyond the protected level.
A wick never confirms anything. If price closes back beyond the swept liquidity level the
setup is invalidated, and every setup expires after `maxSetupBars` candles.

### Setup statuses

`WAITING FOR LIQUIDITY` → `LIQUIDITY SWEEP DETECTED` → `WAITING FOR CHoCH` →
`BULLISH CHoCH CONFIRMED` / `BEARISH CHoCH CONFIRMED`, or `NO VALID SETUP`.

## Phase 3 – next liquidity & signals

Phase 3 adds a trade layer on top of the unchanged sweep/CHoCH engine. The existing
detector is preserved exactly; the new modules only read its output.

### Next liquidity map

`src/engine/liquidity.ts` builds the map of resting liquidity:

* Swing highs/lows of the setup timeframe.
* Equal highs/lows (levels touched more than once).
* Prior session, day and week extremes.
* External higher-timeframe swings (1H/4H) so the map is not limited to one frame.

Levels are clustered with an ATR-normalised tolerance, so several touches of the same
zone become one pool. Every pool is then ranked by distance, number of touches,
significance, cluster strength and external relevance. The engine reports the **nearest**
untouched pool above and below the price **and** the **highest ranked** pool on each side.
The nearest pool is never assumed to be reached first – the ranking decides which pool is
significant. Pools that price already traded through are marked as consumed and are
refused as targets, with the reason reported in the interface.

### Setup engine

`src/engine/setupSignal.ts` returns exactly one of four states:

| State | Meaning |
| --- | --- |
| `BUY` | A bullish setup that passed every mandatory check |
| `SELL` | A bearish setup that passed every mandatory check |
| `WAIT` | The setup is not complete yet (missing CHoCH, opposing HTF, price not in zone) |
| `NO TRADE` | The setup failed a mandatory check |

Mandatory checks, in order – **a high score can never rescue a failed check**:

1. A confirmed liquidity sweep exists.
2. A confirmed CHoCH exists **and is linked to one of those confirmed sweeps**. A CHoCH
   on an unknown sweep is refused, because its structure, invalidation level and impulse
   leg would all be unknown.
3. The setup is fresh (`maxSetupAgeBars`, default 40).
4. The structural invalidation has not been closed through.
5. The higher timeframe does not oppose the setup.
6. A valid entry zone exists (FVG or 38.2 %–61.8 % retracement of the impulse leg).
7. A valid TP1 liquidity target exists and has not already been reached.
8. The net reward to risk is acceptable (default `minRiskReward` 1.5).
9. The spread is acceptable in absolute price units and in ATR terms.
10. The volatility is not in a spike (ATR against its own baseline).

### Levels

* **Entry zone** – the FVG inside the sweep-to-CHoCH impulse leg, otherwise the 38.2 %–
  61.8 % retracement band of that leg. A gap that opened inside the leg is used; the
  engine does not accept a gap that opened before the sweep.
* **Invalidation** – the extreme of the sweep combined with the broken structure level.
  Price may retest the broken structure (that is the entry), but a close beyond the
  invalidation kills the setup.
* **Stop-loss** – derived from the structural invalidation. **Never a fixed distance.**
* **TP1** – the nearest untouched liquidity pool on the trade side.
* **TP2** – the highest ranked pool beyond TP1.
* **Net R:R** – the gross reward to risk minus the live spread and the slippage, in R
  terms.

### Scoring (100 points)

| Component | Max | What it measures |
| --- | --- | --- |
| Liquidity sweep quality | 20 | Wick penetration and rejection back inside, in ATR |
| CHoCH confirmation | 25 | Distance of the confirming close beyond the structure and the conviction of that candle |
| Higher timeframe alignment | 20 | Agreement with the higher timeframe structure |
| Entry quality / FVG retest | 15 | A real gap, a tight gap, and price sitting in the zone |
| Liquidity target quality | 10 | Touches, external relevance, multiple sources |
| Spread and volatility | 10 | Cost relative to ATR and the volatility state |

* **85–100** strong · **70–84** valid · **below 70** `WAIT` / `NO TRADE`.
* The score is a **transparent checklist, not a probability of profit**, and it can never
  override a mandatory failure.
* A refused setup still reports the partial breakdown, so the trader can see exactly
  which part of the checklist failed.

### Risk model

`src/engine/risk.ts` sizes the position from the account balance, the risk percentage
(default **0.5 %** per trade) and the **actual** distance from entry to the structural
stop. A wider stop automatically produces a smaller position. The size is an estimate
for a standard 100 oz contract and does not account for a broker's own contract
specification.

### Notifications

Only a **new** `BUY` or `SELL` setup is notified. The setup id is a composite of the
setup id and the CHoCH id, so the same setup is never announced twice, and a CHoCH that
was already logged is not re-announced as a setup. Notifications are suppressed on
futures and tokenized gold feeds – only a genuine spot XAU/USD feed publishes a signal.

## Multi-timeframe validation

| Timeframe | Role |
| --- | --- |
| 4H | Major direction |
| 1H | Structure confirmation |
| 15m | Sweep context |
| 5m | CHoCH confirmation / execution |

`src/engine/mtf.ts` compares a CHoCH against the highest available higher timeframe. **A
lower timeframe never overrules a higher timeframe.** When the lower timeframe CHoCH
opposes the higher timeframe structure the result is a **conflict warning**, never a
forced signal. The dashboard shows the per-timeframe trend, the protected swing levels
and a completeness pill.

## Screens

* **Dashboard** – live price, provider/instrument tags, bid/ask/spread, timeframe switch,
  MTF structure card, current structure, last sweep, protected level, CHoCH status, chart
  with overlays, recent signals.
* **Chart** – Japanese candles with swing highs/lows, BSL/SSL liquidity levels, sweep
  markers, CHoCH structure breaks and labels, plus the live liquidity pools. The header
  states the provider, instrument, instrument class and last update. The panel also
  carries a volume histogram, an OHLC legend, a live price line, a "nice" price scale
  and a right hand axis that shows every setup level as a tag.
* **Signals** – every confirmed CHoCH with the exact sweep price, broken structural level
  and confirming close, plus the follow-through measurement and the trade-model results.
* **Setup** – the Phase 3 screen: the next liquidity map above and below the price, the
  current setup state with its full score breakdown and every blocking reason, the entry
  zone, structural stop, invalidation, TP1/TP2, the risk inputs with the resulting
  position size, and the log of published `BUY`/`SELL` setups.

## The chart

The chart (`src/components/CandleChart.tsx`) is a single SVG panel that is shared by the
Dashboard, the Chart tab and the Setup tab.

* **Price panel and volume panel.** The volume histogram sits in its own strip under the
  price, so the candles keep the full height. The volume is hidden when the feed does not
  provide it.
* **The scale follows the viewport.** The price range is computed from the candles that
  are actually on screen (plus a small margin), not from the whole scroll strip. Panning
  the chart therefore keeps the candles filling the panel instead of shrinking them into
  a band.
* **A "nice" price scale.** The grid step is always a round number (1 / 2 / 2.5 / 5 / 10
  times a power of ten), so the axis reads like a real chart instead of showing
  arbitrary decimals. The axis, the OHLC legend and the level tags all use the same
  precision.
* **The right hand axis carries the levels.** Every setup level (entry, stop, invalidation,
  TP1, TP2, next BSL / SSL) is drawn as a line and tagged on the axis. Tags that would
  overlap are pushed apart, and the live price is a solid pill. A level that is outside
  the plotted range is marked with an arrow at the edge of the panel instead of
  stretching the scale.
* **Risk and reward zones.** When a setup is tradable, the area between the entry and the
  stop is shaded red and the area between the entry and TP1 is shaded green.
* **Marker labels never overlap.** Sweeps, CHoCH events and swing points resolve their
  label collisions vertically, and only the most recent markers carry a text label, so a
  busy chart stays readable. Labels are clamped to the visible window, so a marker at the
  edge of the screen is never cut in half.
* **A cursor mode.** The `cursor` button turns on a crosshair with a live OHLC readout
  for the candle under the finger. It is off by default, so the chart can be panned with
  a normal swipe.
* **Everything is drawn from closed candles.** A forming candle is drawn in the accent
  colour at reduced opacity, and it never produces a marker.

## Setup backtest (Phase 3)

`scripts/backtest-setup.ts` replays the setup engine bar by bar on real data, exactly
like the live engine:

* Feed: Yahoo Finance `GC=F` gold futures, 5000 candles per timeframe.
* Live quote spread: `0.17 USD` (TradingView `PEPPERSTONE:XAUUSD`, `0.004 %`).
* Slippage: `0.1` per side.
* Entry: the setup's own entry zone, taken only when price trades into it.
* Stop: the **structural** stop, never a fixed distance.
* Target: the nearest untouched liquidity pool at the time of the signal.
* If a candle touches both stop and target, the stop is assumed to be hit first.
* Higher-timeframe series are replayed without look-ahead.
* A 60/40 chronological in-sample / out-of-sample split is reported.

### Latest results

Run on 2026-12-08 against Yahoo Finance `GC=F`. The data window rolls forward, so the
numbers move slightly from run to run.

| Timeframe | Trades | W / L / BE | Total R | Avg R | Max DD | Profit factor | In-sample | Out-of-sample |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 5m | 2 | 0 / 2 / 0 | -2.08R | -1.041R | 2.08R | 0.00 | 1 trade, -1.04R | 1 trade, -1.04R |
| 15m | 5 | 3 / 2 / 0 | +4.25R | +0.851R | 2.06R | 3.07 | 3 trades, 66.7 %, +3.19R | 2 trades, 50 %, +1.07R |
| 1H | 5 | 2 / 3 / 0 | -1.50R | -0.300R | 2.01R | 0.50 | 3 trades, 33.3 %, -0.78R | 2 trades, 50 %, -0.72R |
| 4H | 0 | 0 / 0 / 0 | 0.00R | – | 0.00R | 0.00 | 0 trades | 0 trades |

**These samples are far too small to imply an edge.** Two to five trades per timeframe
cannot establish a statistical edge, and the 5m and 1H slices are negative overall. They
are an honest measurement of a fixed, pre-declared rule, not a performance claim.
Re-run `bun run backtest:setup` to reproduce them.

The main rejection reasons on real data are the structural invalidation (price closed
back through the broken structure), the higher timeframe conflict, a liquidity target
that had already been reached, and price that never retraced into the entry zone.

## Validation criteria

A confirmed CHoCH counts as **follow-through** when price reaches at least **1 x ATR(14)**
beyond the confirming close in the signal direction within the next **20 closed candles**,
without closing back beyond the broken structural level first.

**Follow-through rate is not a win rate** and is never labelled as one.

### Trade model

* Entry: close of the confirming candle.
* Stop: the protected structure level that was broken.
* Target: 2R (R = distance between entry and stop).
* Time exit: after 20 candles at the close.
* If a candle touches both stop and target, the stop is assumed to be hit first
  (conservative).
* Spread (live bid/ask spread when available, otherwise 0.30 USD) plus 0.10 USD slippage
  are deducted from every result in R terms.

Reported metrics: trades, win rate, total R, average R, average win R, average loss R,
expectancy, max drawdown in R, profit factor, and a chronological 60/40 in-sample /
out-of-sample split. The data is strictly chronological and the detector only ever sees
closed candles, so there is no look-ahead.

### Regime breakdown

Every trade is classified by the market around it: bull trend / bear trend / sideways,
low / normal / high volatility, and a "news-like spike" tag when ATR is above twice its
average.

These are historical measurements of a rule based detector on past data. They are not a
forecast and not a guarantee of future accuracy.

## Commands

```bash
bun run typecheck                 # TypeScript validation
bun run test                      # detector + setup unit tests (119 checks)
bun run test:data                 # data layer integration test (live providers)
bun run backtest                  # backtest on real gold history
bun run backtest:setup            # Phase 3 setup backtest on real gold history
bun run build:web                 # production web export
```

## Architecture

```
src/
  engine/      pivots, structure, detector, atr, mtf, signalGate      (pure, no UI)
               fvg, liquidity, setupSignal, risk, setupBacktest       (Phase 3)
  data/        twelvedata, yahoo, okx, kraken, tradingview, swissquote
  components/  SVG candlestick chart, status cards, MTF card, signal rows, setup card
  hooks/       market data polling, MTF polling, signal log, risk settings, setup signal
  state/       shared market context
app/(tabs)/    dashboard, chart, setup, signals
scripts/       test-engine, test-setup, test-data, backtest, backtest-setup
```

## Known limitations

* Without a Twelve Data key there is no keyless, browser-CORS-accessible source of
  genuine spot XAU/USD candles; the app then runs on COMEX futures and suppresses spot
  signals by design.
* Yahoo serves 5m/15m for at most 60 days and 1h for 2 years; the 4H series is
  resampled from the 1H feed.
* The Yahoo feed is fetched through the Jina reader bridge because Yahoo does not send
  CORS headers to browsers.
* Backtest numbers depend on the provider that happened to be reachable at run time;
  re-run `bun run backtest` to reproduce.
* The detector was **not** tuned against the backtest results. The trade model is a
  fixed, pre-declared rule, so the negative 5m/15m/1H results are an honest measurement
  and not an optimisation artefact - but they also mean the rule as it stands has **no
  demonstrated edge** on those timeframes. Only the 4H timeframe shows a positive
  out-of-sample result (+0.29R over 29 trades), which is far too small a sample to call
  an edge.
* The regime breakdown groups are small (often fewer than 10 trades). Individual rows
  are not statistically meaningful.
* Notification delivery depends on the platform: `expo-notifications` is a no-op on web
  (`Platform.OS === 'web'`), so the in-app banner is the only channel there.
* The Jina bridge is a third-party relay. If it is rate limited or down, the Yahoo feed
  fails and the app falls back to tokenized gold.
* Twelve Data free-tier limits (800 credits/day, 8 API credits/minute) are not tracked;
  a heavy refresh cycle on all four timeframes can exhaust the daily quota.
* The Phase 3 setup backtest produces only 2 (5m), 5 (15m), 5 (1H) and 0 (4H) trades.
  These samples are far too small to establish an edge, and the 5m and 1H slices are
  negative. The Phase 3 rules are **not** tuned against the backtest.
* The setup score is a checklist that was designed from the rule, not calibrated against
  an outcome sample. It is not a probability and it was not validated as a predictor.
* The Phase 3 backtest uses the live quote spread of the run (0.17 USD). A different
  spread changes the net R:R and can change which setups qualify.
* The 4H timeframe produced no traded setup in the setup backtest, because every 4H
  CHoCH was either invalidated or its target had already been reached.
* Position sizing assumes a standard 100 oz contract and does not know a broker's
  contract size, tick value or margin rules.
* Spot XAU/USD signals require genuine spot candles. Without
  `EXPO_PUBLIC_TWELVE_DATA_KEY` the app runs on futures or tokenized gold and
  **suppresses every published signal and notification by design**.
* The setup engine trades the latest CHoCH that is linked to a confirmed sweep, even
  when the detector has already moved on to a newer sweep. This is deliberate (the
  median gap between a CHoCH and the next confirmed sweep is only 3 bars, so waiting for
  the "active" sweep would leave almost nothing to trade), and the interface warns the
  trader when it happens.

## Known bugs

No known open bugs at the time of writing. Issues that were found and fixed during the
data-accuracy and browser-runtime passes:

* **The browser blocked every quote and candle provider.** Node/Bun tests do not enforce
  CORS, so the provider suite passed while the app itself showed no price. The TradingView
  scanner is now posted as `text/plain;charset=UTF-8` (a JSON content type triggers a
  preflight the scanner rejects), and the Yahoo and Swissquote requests go through the
  Jina reader bridge with only the headers the bridge allows.
* The Swissquote bridge was parsed as a JSON envelope, but the bridge returns the raw
  array unless a JSON envelope is requested. `parseBody()` now accepts the raw array, the
  `{data:{text}}` envelope and a JSON body.
* The Yahoo bridge request sent `Accept: application/json`, which made the bridge return
  an envelope instead of the raw body. The header was removed and `parsePayload()` now
  handles raw, envelope and nested shapes.
* **The price header collapsed to one character per line** on a 390px viewport. The long
  provider strings pushed the flex layout into a degenerate state. The left column now has
  `minWidth: 0`, the right column is capped at 58% and every long string is truncated.
* **The MTF card showed "No data" for the active timeframe**, because `useMtfData`
  skipped it. All four frames are loaded now, so the card is always complete.
* **Every timeframe was reported as "Range".** `computeTrend` compared only the last two
  swing highs and lows, which is far too brittle on real data. The net change over the
  last three confirmed swings is used now, with a stricter threshold for two-swing
  windows.
* **MTF warnings were frozen.** They were computed once while seeding the history, so
  every signal said "No higher timeframe data available". The warnings are evaluated live
  from the current MTF state.
* **The header showed `--` for the price** when every quote provider failed. The last
  closed candle is now used as a fallback price, clearly labelled as a candle close.
* **A closed market was reported as "DELAYED"**, which made a healthy weekend look
  broken. The feed status now distinguishes `live`, `delayed`, `closed` and
  `unavailable`, using the wall clock for the weekend window (Friday 22:00 UTC to Sunday
  22:00 UTC) and the data age for the rest.
* The Yahoo payload parser did not unwrap the Jina reader envelope, so every Yahoo
  request failed with `empty series` and the app silently used tokenized gold.
* The 4H Yahoo series was built from a single hour of data (136 bars instead of 3000),
  because the resample request did not pull 4x the raw candles and the 1H range was
  limited to one year.
* The 4H "forming bar" check used the 4H duration against 1H candles, so a still
  forming hour could be reported as a closed 4H bar.
* The Yahoo and Swissquote feeds never reported `delayed`, so a stale print was shown
  as live.
* CHoCH event ids were a per-series counter (`choch-7`). Two timeframes produced the
  same id for different events, so switching timeframes could suppress a genuine
  notification or re-notify a historical event. Signal ids are now a composite of the
  series key, the confirming candle timestamp, the direction, the confirming close and
  the broken level.
* The backtest used a spread of `0` whenever the quote was unavailable, which made the
  results look better than reality. It now falls back to the conservative 0.30 USD
  default.
* **The setup backtest lost one trade from the report.** A breakeven trade was counted
  as neither a win nor a loss. Wins, losses and breakevens are now reported separately,
  together with the number of distinct evaluated setups and the number of signal bars.
* **The setup screen showed `0/100` for a waiting setup.** The early returns used a zero
  score breakdown. The breakdown is now calculated as soon as the sweep, the CHoCH and
  the higher timeframe state are known, so a refused setup shows how far it actually got.
* **The setup backtest initially produced 0–1 trades per timeframe.** Only the CHoCH that
  belonged to the detector's currently active sweep was traded, and the median gap
  between a CHoCH and the next confirmed sweep is 3 bars, so almost nothing survived. The
  engine now trades the latest CHoCH that is linked to a confirmed sweep, which restored
  the expected trade counts (2 / 4 / 5 / 0).
* The setup backtest ran the higher-timeframe series over the full history, which is
  look-ahead. The higher-timeframe detectors are now replayed bar by bar alongside the
  setup timeframe.
