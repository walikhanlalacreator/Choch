# AI Market Explanation & Institutional Analysis Copilot — Implementation and Testing Report

**Module:** Chart-connected, grounded AI analysis copilot
**Status:** implemented, typechecked, unit-tested, validated against genuine data, and verified in the browser
**Date:** 2026-12-10

---

## 1. What this copilot is (and what it is not)

The copilot explains the chart that is on screen. It turns the candles, the swing structure, the
liquidity map, the forensic events and the signal of the engine into plain language: what the
market is doing, why the engine is acting or waiting, what the next liquidity targets are, and what
each of the two scenarios needs in order to happen.

It is **not** a forecasting model. It does not know who was in the market, it does not invent
prices, and it never creates or overrides a signal. Every number it says is a number that was read
from a candle or computed by the deterministic engine.

**Design constraints honoured**

| Constraint | How it is honoured |
|---|---|
| Do not modify `src/engine/*` | All new logic lives in `src/features/ai/*`, plus `server/aiExplain.js` and `src/data/aiProxy.ts`. The engines are untouched. |
| Do not replace existing algorithms or data | The copilot reads the existing market context, engine snapshot, chart intelligence and signal log. It never re-computes or re-labels them. |
| Genuine data only | The context is built from the loaded candles and the existing forensics. Missing data is listed in `missing[]` instead of being filled with a guess. |
| No invented institutional intent | The institutional reading is a description of price behaviour, never a claim about real orders. Every institutional section carries a disclaimer. |
| No profit guarantees | The score is a checklist, not a probability. The report, the panel and the chat all say so explicitly. A target is a level to watch, never a promise. |
| Confirmed ≠ hypothesis | The candle explanation returns `confirmed[]` and `hypotheses[]` as separate lists. A pierced level is never called a confirmed CHoCH. |
| No API keys in the frontend or the APK | The model is called only from `server/aiExplain.js`, which reads `AI_API_KEY` from the **server** environment. Nothing with the `EXPO_PUBLIC_` prefix is used. The `dist/` bundle was grepped and contains no key name. |
| XAU/USD and BTC/USDT isolated | The context is built from the active market only. Switching the instrument or the timeframe rebuilds it and drops the candle selection. |
| Mobile-first dark UI | The panel and the chat reuse the existing card/row/pill components and the dark palette. The selection is a tap on the chart, sized for a thumb. |

---

## 2. Module by module

### Module 1 — Grounded context (`src/features/ai/context.ts`)

Builds the facts of the market that is on screen:

* instrument identity (symbol, provider, provider instrument, class),
* timeframe, price, data timestamp (the **newest closed** candle), candles loaded, visible window,
* ATR(14), spread, the UTC session block (with the note that the blocks are UTC approximations),
* structure: the swing sequence, the last high and low, the two protected swings (the lower high a
  bullish break must clear, the higher low a bearish break must clear),
* liquidity: nearest untouched BSL/SSL, equal highs/lows, swept levels, invalidated count, total,
* events: the forensic traps and structure events,
* gaps: open fair value gaps and active order blocks,
* higher timeframes: frames, major bias, conflict and conflicting frames,
* setup: the engine's decision, mapped field by field, with the note that the score is a checklist,
* history: the outcome of past setups read from the candles,
* `missing[]`: everything that was not available, listed instead of invented,
* the raw candles and swings (used only by the candle explanation, **never sent to the model**).

The builder never throws. When liquidity or higher-timeframe data is absent it writes a line into
`missing` and keeps going.

### Module 2 — History (`src/features/ai/history.ts`)

Reads what really happened to a published setup:

* the outcome is `win`, `loss`, `breakeven`, `open` or `unknown`;
* the walk is conservative: when a single candle reaches **both** the stop and the target, the order
  of the two is unknown, so the outcome is `unknown` instead of a guess;
* a setup whose entry zone was never revisited is reported as such;
* `observationsFor` states what the candles show, and the module notes that **one failure never
  changes a parameter**.

### Module 3 — Analysis (`src/features/ai/analysis.ts`)

* `analyseInstitutional` — the institutional reading: the AMD classification (only named when the
  evidence supports it, otherwise "not determinable"), liquidity pools, equal highs/lows, sweeps,
  failed breakouts, protected structure, displacement, and open FVGs / order blocks. It carries a
  disclaimer that candles cannot reveal intent.
* `predictNextTargets` — the nearest untouched BSL and SSL, the more likely target, the alternative,
  the directional lean and the invalidation conditions. A target is a level to watch, never a
  promise; the note says so.
* `buildScenarios` — **always both** the bullish and the bearish case, each with what needs to
  happen, the level to reclaim, the protected level to break, what confirms it, the next target and
  what invalidates it.
* `explainCandle(context, index)` — before / during / after, liquidity taken, sweep vs trap,
  displacement, structure change, CHoCH, protected structure broken, what it means, and the split
  between confirmed facts and hypotheses. Out-of-range indices return `null`.
* `explainSignal` — reads the engine's decision and explains it: why, liquidity swept, level broken,
  confirmations, entry, stop, targets, reward to risk, risks, invalidations. A `WAIT` or `NO TRADE`
  never presents a degenerate entry or stop as a trade. The engine is never overridden.

### Module 4 — Chat (`src/features/ai/chat.ts`)

An intent router over the grounded facts. It recognises the suggested questions:

| Question | Intent |
|---|---|
| Why is the market bearish / bullish? | `bias` |
| Was that a real sweep of liquidity? | `sweep` |
| Is this a trap or a genuine reversal? | `trap` |
| Is the CHoCH confirmed? | `choch` |
| Where is the protected lower high? | `protected` |
| Where is the next liquidity target? | `target` |
| Should I wait for a retest? | `retest` |
| Is this continuation or reversal? | `continuation` |
| Why did the previous setup fail? | `failure` |
| What invalidates this bias? | `invalidation` |

Ties are broken by keyword specificity, so "what invalidates this bias" routes to `invalidation`
rather than `bias`. An unrelated question returns `grounded: false` and lists what the copilot can
answer instead of inventing a reply.

### Module 5 — Secure AI bridge (`server/aiExplain.js` + `src/data/aiProxy.ts`)

* The route `POST /api/ai-explain` is mounted on the existing Metro middleware (the same server that
  already serves the genuine spot candles).
* The key is read from `AI_API_KEY` in the **server** environment. `AI_BASE_URL` and `AI_MODEL` are
  optional, so any OpenAI-compatible provider works.
* Only a whitelisted set of **facts** is sent (`sanitizeFacts`). The candles themselves never leave
  the device.
* The system prompt forbids inventing numbers, claiming intent, promising a move or a probability,
  and requires the model to say when data is missing.
* Without a key, or on any failure, the route returns `{ source: 'local' }`. The client then falls
  back to the deterministic answer. The server never fails the request because of the model.

### Module 6 — Hooks (`src/hooks/useAiContext.ts`, `src/hooks/useAiChat.ts`)

* `useAiContext` assembles the context from `useMarket()` (series, snapshot, quote, MTF snapshots,
  setup, setup log, signals) plus `useChartIntelligence()`. The MTF validation is built from the
  same snapshots the engine uses, so the copilot never disagrees with the engine about direction.
* `useAiChat` computes the deterministic answer immediately, shows it, then asks the server and
  attaches the model's phrasing only if the server has one. The deterministic answer is never
  replaced.

### Module 7 — UI (`src/components/AiMarketAnalysis.tsx`, `src/components/AiChat.tsx`, `src/components/CandleChart.tsx`)

* **AI MARKET ANALYSIS** panel: instrument, timeframe, price, ATR, spread, candles, UTC session, data
  timestamp, missing data, structure, targets + invalidations, institutional reading, both scenario
  cards, signal reasoning, selected-candle analysis, and the historical signal review.
* **Ask AI** chat: the suggested questions, an input, and the messages. When the server has no model,
  each answer explains why and keeps the deterministic reading.
* **Candle selection**: `CandleChart` gains `selectedIndex` / `onSelectCandle`. A tap that does not
  pan the chart selects the candle under it, and a translucent highlight is drawn behind it. Pan,
  zoom, AUTO/LIVE follow and the crosshair are unchanged.

---

## 3. Testing

### 3.1 Unit tests — `scripts/test-ai-analysis.ts`

**82 checks, 0 failures.** Synthetic series with a known reversal.

| Area | Covered |
|---|---|
| Context | instrument/timeframe/price carried; timestamp is the newest closed candle; ATR from candles; targets above/below price; missing MTF listed |
| Session | one of the four UTC blocks; the note says they are approximations |
| Candle explanation | before/during/after; confirmed and hypotheses separate; out-of-range returns `null` |
| Sweep vs trap | a trap is confirmed only with structural reversal; a confirmed sweep is never a suspected trap; AMD phase allowed; disclaimer present |
| CHoCH | confirmed events always carry a confirmation close; the answer separates confirmed from potential |
| Targets | above/below price; invalidations listed; "never a promise" note; likely and alternative on opposite sides |
| Scenarios | both always present; each has needs, confirmations, invalidations, and is labelled a condition |
| Signal | no setup → NO TRADE; BUY explained as BUY; WAIT has no entry/stop presented; score is a checklist |
| Chat | every suggested question routed; unknown question not grounded; answers never promise a move |
| History | outcomes allowed; both-hit candle → unknown; failure does not change a parameter |
| Switch | BTC vs gold symbols differ; timeframe reflected in the context |

### 3.2 Genuine-data validation — `scripts/ai-analysis-validation.ts`

**84 checks, 0 failures.** 4000 × 15m candles for each market, loaded server side.

| Instrument | Candles | Levels | Liquidity events | Confirmed CHoCH | State now |
|---|---|---|---|---|---|
| XAU/USD | 4000 | 138 | 2903 | 60 | LIQUIDITY SWEEP |
| BTC/USDT | 4000 | 228 | 2489 | 36 | BEARISH TREND |

Checked on both markets: the price is the newest close; the timestamp is the newest closed candle;
the ATR is a finite positive number from the candles; every target is a price that exists in the
candles; every BSL is above and every SSL below the price; a named AMD phase carries evidence; both
scenarios are written; a real candle is explained with confirmed and hypotheses separated; the
published signal is explained and not created; all ten chat questions are grounded and none promise
a move; an empty history is reported honestly.

### 3.3 Full project chain

`bun run test` (the new `test:ai-analysis` is the last link): **776 in-chain checks, 0 failures.**
`bun run typecheck`: clean. `bun run build:web`: exit 0, and the exported `dist/` contains no
`AI_API_KEY` or `Bearer` string.

### 3.4 Browser verification

Screenshots from the running web app on a 390×844 viewport:

* the AI MARKET ANALYSIS panel on BTC/USDT (base facts, structure, targets, invalidations),
* the scenario cards on BTC/USDT,
* the Ask AI chat with the suggested questions and a real answer to "Was that a real sweep of
  liquidity?" (the server had no key, so the deterministic answer was shown with the explanation),
* a selected candle on BTC/USDT (index, time, before/during/after, liquidity, sweep/trap,
  displacement),
* the AI MARKET ANALYSIS panel on XAU/USD after switching instrument.

Candle selection was exercised with a real mouse press/release on the chart; the selected-candle
section appeared and its numbers matched the candles.

---

## 4. Honest limitations

* **The copilot has no model key by default.** Until `AI_API_KEY` is set on the server, every answer
  is the deterministic one. That is the safe default and it is stated in the UI, not hidden.
* **Candles cannot reveal intent.** The institutional reading names patterns, never real orders or
  positions, and says so on every card.
* **The AMD classification is conservative.** It returns "not determinable" unless the evidence is
  there, because AMD can be forced onto any chart.
* **A target is not a promise.** The reward to risk is a distance, not a probability. Both the panel
  and the chat repeat this.
* **Outcomes are read from the loaded candles.** A setup that is still open, or whose window runs off
  the end of the loaded history, is reported as `open` or `unknown`, never guessed.
* **No native/device validation was possible in this sandbox** (no `/dev/kvm`). The selection gesture
  uses the existing responder system on native, but the tap was only exercised in the browser.
* **The model phrasing is additive.** If the server has a model, its wording is shown under the
  deterministic answer; it is never the sole reading and it never carries a number the facts do not
  contain.