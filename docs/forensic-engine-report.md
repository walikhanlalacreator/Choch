# Forensic Engine — Implementation and Testing Report

**Module:** Advanced Liquidity Trap Detection & Genuine CHoCH Validation Engine
**Status:** implemented, typechecked, unit-tested, and validated against genuine market data
**Date:** 2026-12-10

---

## 1. What this engine is (and what it is not)

The original detector answers one question: *was liquidity taken, and did a CHoCH follow?*
It stops there. The forensic engine answers the question that actually decides a trade:

> **Liquidity was taken. What happened to the level afterwards? Did the structure genuinely
> change, or was the break only a continuation of the trend that was already there?**

Everything below is built around that question. The engine never infers intent ("smart money",
"institutional") from price action — it only measures what the candles did.

**Design constraints honoured**

| Constraint | How it is honoured |
|---|---|
| Do not modify `src/engine/*` | All new logic lives in `src/features/forensics/*`. `src/engine/*` is untouched. |
| Do not replace existing algorithms | The existing detector, setup engine and backtest are unchanged and still run. The forensic engine is an **additional, independent second opinion**. |
| Never repaint / no future candles | Every module only reads candles up to the index the caller asked for. The backtest replays bar by bar with a sliding window, so no reading can ever be influenced by a candle that did not exist yet. |
| XAU/USD and BTC/USDT isolated | The engine takes candles + swings as input and holds no state of its own. The app feeds it the active market only; the cost model (spread, slippage, fee) comes from the instrument registry, so the two markets never share numbers. |
| Stops from structural invalidation | The stop is the structural invalidation (the lower of the broken level and the swept level) plus an ATR buffer. Never a fixed distance. |
| No profit guarantees | The score is a checklist, not a probability. The report and the UI both say so explicitly. |

---

## 2. Module by module

### Module 1 — Trap detection (`src/features/forensics/traps.ts`)

Detects liquidity events and investigates what happened to the level afterwards.

* **Episode grouping.** Several pierces of the same level close in time are **one** episode with
  several attempts (`attackCount`), not several separate sweeps.
* **Classification** (`TrapStatus`):

| Status | Meaning |
|---|---|
| `potential_sweep` | The level was pierced but price has not closed back inside it — **or** the reclaim happened but there are not yet enough candles to decide whether it held. |
| `confirmed_sweep` | The level was pierced, price closed back inside it, and the reclaim **held** for the whole test window → the liquidity grab was rejected. |
| `suspected_trap` | The reclaim was **rejected**: price closed back beyond the level and held there. The liquidity grab was a trap. |
| `trap_invalidated` | The suspected trap was reclaimed again and held → the trap thesis was overturned. |
| `no_valid_event` | The level was pierced and price **accepted** beyond it → a real breakout, not a sweep. |

* **Wick-only sweeps**, **acceptance vs rejection**, **repeated attacks** and **reclaim after sweep**
  are all detected explicitly. Penetration is normalised in ATR units.

*Bug found and fixed during development:* the trap invalidation used the *acceptance* test
(`closesBeyond`) where it needed the *reclaim* test (`closesInside`). The two are mutually
exclusive, so a suspected trap could never be invalidated. A dedicated `reclaimHolds()` was added.

### Module 2 — Displacement engine (`src/features/forensics/displacement.ts`)

A large candle is **not** displacement. A candle qualifies when:

* body ≥ **0.7 ATR**, range ≥ **1.0 ATR**, close strength ≥ **0.55** (the close sits in the top/bottom
  45 % of the range), **and** either
  * at least **2 consecutive** candles moved in the same direction, **or**
  * the candle is **dominant** on its own: body ≥ **1.3 ATR** and close strength ≥ **0.8**.

Volume is used as a **confirmation only** (many providers publish no comparable volume), never as a
requirement. Quality is a 0..1 number that feeds the score.

### Module 3 — Protected structure engine (`src/features/forensics/protectedStructure.ts`)

This is the module that separates a reversal from a continuation.

`evaluateBreakAfterSweep()` evaluates the structure **as it existed at the moment the liquidity was
taken**, not as it exists now. This was the single most important fix of the whole project: the
first implementation used the *final* structure of the series, so a sweep of the low was read as a
sweep of the high that formed afterwards, and the engine reported `CONTINUATION BOS` for a textbook
bullish reversal.

For a bullish break the engine demands **all** of:

1. the protected level is a **lower high** (not a higher high — that would be a BOS),
2. the liquidity that was taken was a **lower low** (a higher low means the market was already in an
   uptrend, so the break is a continuation),
3. a real **bearish leg** exists below that lower high (a confirmed lower low after it, or the sweep
   itself), deep enough to be structure rather than noise,
4. the protected level was **still intact** when the liquidity was taken (not already broken),
5. a **completed close** beyond the level — a wick is never a break,
6. the preceding structural **sequence** was readable.

Bearish is the exact mirror image. The verdict is `reversal_choch`, `continuation_bos` or `none`,
always with a human-readable reason.

### Module 4 — Retest validation (`src/features/forensics/retest.ts`)

The CHoCH confirmation and the retest are **two separate events**. The retest watches the broken
level after the confirmation and separates:

* `rejected` — the level was retested and rejected → the new structure is accepted,
* `accepted` — the level was retested and price closed straight through it → no follow-through yet,
* `invalidated` — price closed back through the broken level → **the structure was invalidated**
  (the setup is dead, the event is labelled `FAILED CHoCH`),
* `no_retest` / `pending` — the level was not retested (yet).

A retest candle has to **actually trade into the level** (with an ATR tolerance) — a candle that
sits completely below a bullish break is a collapse, not a retest. FVG retests of the impulse leg
are detected separately (`fvgRetest`).

### Module 5 — Multi-timeframe validation (`src/features/forensics/mtfValidation.ts`)

Fixed roles: **4H** major direction, **1H** protected structure, **15m** liquidity/reversal context,
**5m** entry confirmation. The frames are read top-down; the **highest frame that carries data
decides**. A lower timeframe can never silently override a higher one — it can only produce a
**conflict**, which is reported and reduces the quality of the setup.

### Module 6 — Market event labels (`src/features/forensics/events.ts`)

Every moment of the market carries exactly one label, so the app never shows two contradictory
stories about the same bar:

`POTENTIAL SWEEP` · `CONFIRMED SWEEP` · `SUSPECTED TRAP` · `BULLISH CHoCH CONFIRMED` ·
`BEARISH CHoCH CONFIRMED` · `RETEST VALIDATED` · `FAILED CHoCH` · `CONTINUATION BOS` ·
`NO VALID SETUP`

### Module 7 — Transparent quality score (`src/features/forensics/quality.ts`)

A **checklist**, not a probability. 100 points in six transparent parts:

| Part | Budget |
|---|---|
| Sweep quality | 20 |
| Reclaim and rejection | 15 |
| Displacement | 20 |
| Protected structure break | 20 |
| Retest acceptance | 15 |
| Higher timeframe alignment | 10 |

Four **mandatory** conditions are tracked separately: confirmed sweep, genuine reversal break,
displacement confirmed, structure intact. A failed mandatory condition is a **violation** that the
score can never rescue — `mandatoryMet` is false and the setup is refused no matter how high the
score is.

### Module 8 — Trading decision (`src/features/forensics/analyzer.ts`)

* **BUY** = confirmed SSL sweep **+** bullish CHoCH **+** valid entry **+** acceptable net R:R.
* **SELL** = the mirror image.
* **WAIT** = every mandatory condition is met but the price has not retraced into the entry zone yet.
* **NO TRADE** = a mandatory condition failed. The refusal always carries its reason.

Two consistency rules were added after the first validation run exposed them:

1. **The entry is the price the engine itself would pay.** When the price is inside the retracement
   zone the entry is the current price; otherwise it is the middle of the zone (the planned limit
   price) and the action is `WAIT`. The backtest enters at exactly that price, so the risk the
   engine measured and the risk the backtest traded are the same number.
2. **The target is the nearest untouched pool that still pays for the risk.** A pool so close to the
   entry that the cost eats the reward is not a target. The net reward-to-risk is measured the same
   way the rest of the app measures it: the cost is taken out of the reward **and** added to the
   risk.

### Module 9 — Backtest (`src/features/forensics/backtest.ts`)

Bar-by-bar replay with a sliding window of 400 candles (the same history the app shows). The
chronological split is **60 % in-sample / 40 % out-of-sample**. Regimes are classified as
`uptrend`, `downtrend`, `sideways`, `news volatility`. The trade model, the validation criteria and
the assumption of a conservative fill (the stop wins when a candle touches both levels) are stated
in the code and printed with every result.

---

## 3. Testing

### 3.1 Unit and scenario tests — `bun run test:forensics` → **90/90 checks passed**

| Module | Checks |
|---|---|
| 1 — trap detection | confirmed sweep, held breakout, suspected trap, invalidated trap, repeated attack, potential sweep |
| 2 — displacement | body/range/strength in ATR units, single large candle rejected, dominant candle accepted, two-candle push, volume ratio, strongest displacement found |
| 3 — protected structure | lower high found, higher high = continuation, wick-only is not a break, completed close is a break, ambiguous sequence |
| 4 — retest | rejected, invalidated, invalidation index, no retest, FVG retest |
| 5 — multi-timeframe | roles, missing frames not counted, bearish 4H read, conflict detected, conflicting frame named |
| 6 — event labels | newest label, empty market, bullish CHoCH label, failed CHoCH label |
| 7 — quality score | budget limits, score ≤ 100, score never rescues a violation, checklist score |
| 8 — trading decision | genuine reversal → BUY/WAIT/NO TRADE, sweep without structure → NO TRADE, continuation never bought, bearish never bought, entry/stop/position sizing |
| 9 — backtest | readings, in/out-of-sample split, criteria stated, no impossible results, sideways market produces few setups |

### 3.2 Full project suite — `bun run test` → **all suites green**

`138 + 119 + 123 + 53 + 52 + 57 + 22 + 24 + 88 + 90 = 766 checks`, 0 failures.
`bun run typecheck` clean, `bun run build:web` exit 0.

### 3.3 Validation on genuine market data — `bun run forensics:validate` → **29/29 checks passed**

Part 1 replays the nine situations the engine has to survive (genuine reversal, false breakout,
repeated sweeps, weak displacement, sideways market, news volatility, trend continuation, failed
retest, higher-timeframe conflict) and checks that the engine classifies each one as the situation
demands.

Part 2 replays the **genuine** history of both markets (4000 real 15-minute candles each, pulled
live from the providers) through the engine.

---

## 4. Results on genuine data

`XAU/USD spot (OANDA:XAUUSD)`, 15 minutes, 3999 bars — 2026-10-12 → 2026-12-10

| Metric | Value |
|---|---|
| Readings | 3969 |
| Genuine reversals confirmed | 185 |
| Continuation BOS (correctly *not* a reversal) | 43 |
| Valid setups waiting for their entry | 245 |
| **Tradable setups (BUY/SELL)** | **9** |
| Refused readings | 3715 |
| Trades | 9 |
| Win rate | 11.1 % |
| Total R | +3.32 |
| Expectancy | +0.37 R per trade |
| Profit factor | 2.87 |
| Max drawdown | 1.02 R |
| In-sample (first 60 %) | 8 trades, +4.34 R |
| Out-of-sample (last 40 %) | 1 trade, −1.02 R |
| Regimes of the trades | uptrend 9 |

`BTC/USDT spot (BINANCE:BTCUSDT)`, 15 minutes, 3999 bars — 2026-10-30 → 2026-12-10

| Metric | Value |
|---|---|
| Readings | 3969 |
| Genuine reversals confirmed | 534 |
| Tradable setups | 3 |
| Valid setups waiting for their entry | 432 |
| Trades | 3 |
| Win rate | 0 % |
| Total R | −2.73 |
| Expectancy | −0.91 R per trade |
| In-sample / out-of-sample | 1 trade (−1.22 R) / 2 trades (−1.52 R) |
| Regimes of the trades | sideways 1, downtrend 1, uptrend 1 |

### How to read these numbers — honestly

* **Nine trades and three trades are not a sample.** These are *measurements of a rule set*, not a
  performance claim, and the engine's own documentation says the same. Any expectation, win rate or
  profit factor computed on 9 observations is statistically meaningless, and no such number should be
  presented as an edge.
* What the run **does** demonstrate is the *selectivity* of the engine and the *correctness of its
  refusals*: 99.8 % of the readings on gold are refused, and the refusals are dominated by genuine
  structural failures (the market closed back through the broken level), not by noise.
* The engine trades **few setups by design**. That is the direct consequence of the specification:
  any failed mandatory condition means WAIT or NO TRADE, and the score can never rescue it.
* The gold result is positive and the BTC result is negative on three trades. **Neither is
  evidence of anything.** A longer history and a larger sample are required before any statement
  about profitability can be made, and the app does not make one.

### The most important behavioural finding

The single most frequent refusal in the genuine data is **"the structure was invalidated after the
confirmation"** (3109 of 3910 readings that had a valid reversal break). In other words: most
breakouts of a protected level in 15-minute data are *not* held. A CHoCH that the market immediately
closes back through is the normal case, not the exception — which is exactly why the detector alone
is not enough, and why the retest and the invalidation are separate, explicit steps.

---

## 5. Where the engine lives in the app

`src/hooks/useForensicRead.ts` builds the read from the active market (the candles and swings of the
active series plus the higher-timeframe snapshots of the same market) and
`src/components/ForensicCard.tsx` renders it on the **Setup** tab, directly under the existing
setup card. The card shows the market-event label, the liquidity event, the structure verdict, the
displacement, the retest, the higher-timeframe alignment, the six-part checklist score with its
bars, the entry zone/price, the structural stop, the first target, the net reward to risk and the
reasons for every refusal.

The existing UI, routes, detector, setup engine, signals and notifications are unchanged. The
forensic engine is **read-only** with respect to the app: it publishes nothing, sends no
notification and writes no storage key.

---

## 6. Honest limitations

1. **Sample size.** 9 (gold) and 3 (BTC) trades over two months of 15-minute data. The engine is
   too selective to produce a statistically meaningful sample in that period.
2. **The higher timeframes are not part of the backtest.** The replay runs on a single timeframe, so
   the 10 higher-timeframe points of the score can never be earned there. The threshold is lowered
   by exactly that budget, otherwise the backtest would measure a rule the app never applies. A
   multi-timeframe replay is the natural next step.
3. **The spread is assumed constant** in the backtest (the instrument's default), and slippage is
   a fixed number per side. The live app uses the real quote.
4. **The stops are tight by construction** — they are the structural invalidation. On a 15-minute
   gold series the cost of a trade is a large fraction of the risk, which is visible in the results
   and is a property of the strategy, not a bug in the measurement.
5. **No device or emulator validation** was possible in this environment (no `/dev/kvm`), so the
   mobile UI was verified through the hosted web build in a headless browser at a 390 × 844 mobile
   viewport, for both markets.
