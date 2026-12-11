# Chart intelligence refinement — liquidity, traps and structure validation

This document describes the second opinion that was added to the chart: how the
liquidity levels are classified and prioritised, why a liquidity event is
called a trap (and when it is not), what a confirmed CHoCH has to show, how
the state of the market is named, and how the chart was made readable again.

Nothing in the existing market data infrastructure was changed. The existing
engine (`src/engine/*`) was not touched. Every new rule lives in
`src/features/forensics/`, reads the same candles and the same swings, and is
additive.

---

## 1. What was added

| File | Purpose |
| --- | --- |
| `src/features/forensics/liquidityMap.ts` | classifies every liquidity level and promotes the two nearest untouched targets of each side |
| `src/features/forensics/trapEvidence.ts` | turns a liquidity event into the facts that support its label |
| `src/features/forensics/structureEvents.ts` | the forensic structure events (confirmed CHoCH, potential break, continuation, failed CHoCH) |
| `src/features/forensics/marketState.ts` | names the state of the market |
| `src/hooks/useChartIntelligence.ts` | assembles the four of them for the market on screen |
| `src/components/chartAnnotations.ts` | the annotation categories and the line styles of the liquidity levels |
| `src/components/ChartIntelligencePanel.tsx` | the panel that writes the evidence out, and the annotation switches |
| `src/components/CandleChart.tsx` | draws the liquidity map, the evidence markers and the forensic structure markers |
| `app/(tabs)/chart.tsx` | wires the panel, the switches and the intelligence into the chart screen |
| `scripts/test-chart-intelligence.ts` | 51 unit checks on hand made series |
| `scripts/chart-intelligence-validation.ts` | 50 checks on the genuine history of both markets |

---

## 2. Liquidity level prioritisation

### 2.1 The classification

Every level carries three independent properties.

**The class** — what kind of liquidity it is:

| Class | Meaning | Source |
| --- | --- | --- |
| `major_external` | the pools of a higher timeframe and the period levels (session, day, week) | the external swings of the MTF frames, the previous session / day / week high and low |
| `minor_internal` | the swing highs and lows of the series that is on screen | the confirmed swings of the active series |
| `equal_highs_lows` | a cluster of swings on the same price — one pool with several touches | two or more swings inside the ATR tolerance |

**The state** — what the candles say about it:

| State | Meaning |
| --- | --- |
| `unswept` | price never traded through the level |
| `swept` | price traded through the level and closed back inside it — the liquidity was taken and rejected |
| `invalidated` | price closed beyond the level and held there for three candles — the level is gone, it is not a level any more |

**The emphasis** — how strongly it is drawn:

| Emphasis | Rule |
| --- | --- |
| `primary` | one of the two nearest untouched targets of its side (solid line, full opacity) |
| `secondary` | another untouched level inside the reach of the market (dashed line, half opacity) |
| `faded` | swept, invalidated, or out of reach (dotted line, 20% opacity) |

### 2.2 The rules that decide it

1. The state is read from the candles, never from the age of the level. A level
   that was pierced and reclaimed is `swept` even when it is young; a level
   that was accepted is `invalidated` even when it is old.
2. Only the two nearest untouched targets of each side are promoted. They are
   the only levels that carry a text label.
3. A level that was consumed is faded, and the panel reports how many swept and
   invalidated levels were pushed into the background.
4. A level that sits farther away than twelve ATRs is faded even when it is
   untouched, because it is not a target of this move.
5. Every level of the map is verified against the candles: a level that does
   not exist as the high (or the low) of a real candle cannot pass the
   validation harness.

---

## 3. Trap detection evidence

A label without evidence is a guess, so every liquidity event now carries its
facts:

| Field | Meaning |
| --- | --- |
| `originalLevel` | the liquidity level that was attacked |
| `breakoutPrice` | the extreme price that broke or broke down through the level |
| `breakoutIndex` / `breakoutTime` | the candle that reached it |
| `reclaimIndex` / `reclaimTime` | the candle that closed back inside the level |
| `reclaimClose` / `reclaimDistance` | the close of that candle and how far inside the level it closed |
| `rejectionEvidence` | the rejection written out, with the numbers of the candles |
| `rejectionStrength` | the reclaim measured against the pierce, 0..1 |
| `structureConfirmsReversal` | whether the structure that followed confirms a reversal |
| `confirmed` / `suspected` | the state of the event itself |

### 3.1 A sweep is never a trap

The labels are deliberately strict:

| Situation | Label |
| --- | --- |
| pierced, no reclaim yet | `POTENTIAL SWEEP` |
| reclaimed and the reclaim held | `CONFIRMED SWEEP` |
| reclaimed and the reclaim was rejected afterwards | `SUSPECTED TRAP` |
| a suspected trap that was reclaimed again | `TRAP INVALID` |
| closed beyond and accepted | not a liquidity event at all (a breakout) |

A confirmed sweep is **never** labelled a trap. A suspected trap only becomes a
`CONFIRMED TRAP` when the structure that followed confirms the reversal, and
the chart draws the label with that evidence attached.

---

## 4. The forensic CHoCH labels

A structure event carries:

| Field | Meaning |
| --- | --- |
| `protectedPrice` | the price of the protected swing that carried the structure |
| `protectedType` | `LH` (a lower high) or `HL` (a higher low) |
| `brokenPrice` | the price of the structure that was broken |
| `breakIndex` | the index of the candle that closed beyond it |
| `confirmationClose` | the close of that candle — a completed close, never a wick |
| `timeframe` | the timeframe the event was read on |
| `displacement` | the body in ATR units, the range in ATR units, the close strength and the volume ratio |
| `retest` | the validation of the retest of the broken level |
| `validation` | the status in words |
| `status` | `confirmed`, `potential`, `failed` or `continuation` |

The distinction that matters:

- a **confirmed CHoCH** needed a completed close beyond the protected level,
- a **potential break** only pierced the level (the chart labels it `POT BRK`),
- a **continuation** (`BOS`) is never reported as a CHoCH,
- a CHoCH whose retest failed is reported as `FAILED CHoCH`.

---

## 5. The state of the market

| State | When |
| --- | --- |
| `LIQUIDITY SWEEP` | liquidity was taken within the last three candles and the outcome is still open |
| `WAITING FOR CONFIRMATION` | a sweep happened, the structure has not confirmed a reversal yet |
| `BULLISH REVERSAL DEVELOPING` / `BEARISH REVERSAL DEVELOPING` | a reversal was confirmed by a completed close, but the retest has not validated it yet |
| `BULLISH TREND` / `BEARISH TREND` | the swing sequence is directional and nothing fresh contradicts it (a reversal with a rejected retest counts) |
| `RANGING` | the swings overlap, so no direction is supported |

**A range never gets a direction.** When the market is ranging the state
carries `direction: 'neutral'` and the panel shows a "no direction" marker. The
validation harness replays the history bar by bar and fails if a directional
state is ever named while the swing sequence is ambiguous.

---

## 6. Chart readability

- **The liquidity map** is drawn with three line styles: solid for the nearest
  untouched targets, dashed for the other untouched levels, dotted and faded for
  everything that is already history.
- **Only two targets per side carry a label.** They share the label column of
  the setup levels, so the two never draw on top of each other.
- **The forensic labels carry the evidence in their name**: `CONFIRMED SWEEP`,
  `SUSPECTED TRAP`, `TRAP INVALID`, `CHoCH LH`, `POT BRK`, `FAILED CHoCH`,
  `BOS`. Only the two newest markers of each family are labelled, the markers
  themselves are always drawn.
- **The legacy markers of the detector are replaced** by the forensic ones when
  the intelligence is present, so the chart never draws two labels for the same
  event.
- **The current price is drawn last**, on top of every level, and its axis tag
  carries the live quote instead of the close of the last candle.
- **The historical levels are visually secondary**: 20% opacity, dotted.
- **Four annotation categories can be switched off on their own**: `LIQ`,
  `SWEEP`, `STRUCT` and `SETUP`.
- **Dragging, zooming, the crosshair, AUTO and LIVE are untouched.** The
  viewport, the follow mode and the anchor logic were not modified.

---

## 7. Validation

### 7.1 The unit tests

`bun run test:chart-intelligence` → **51/51 checks passed**.

They cover, on hand made series:

- the classification of the levels, the states, the promotion of the two
  targets per side and the fading of the consumed levels,
- the equal highs as their own class,
- the evidence of a sweep (the level, the breakout candle, the reclaim candle,
  the rejection),
- a sweep is never labelled a trap, and a suspected trap stays suspected
  without the structure,
- a confirmed CHoCH reports the protected swing, its type, the broken price,
  the confirmation close, the timeframe, the displacement and the validation,
- the seven states, including a range that never carries a direction,
- the three line styles of the liquidity levels.

### 7.2 The genuine data

`bun run chart-intelligence:validate` → **50/50 checks passed**, on the real
history of both markets, 15 minutes, 4000 candles each.

**XAU/USD (OANDA:XAUUSD, spot)**

| Measurement | Value |
| --- | --- |
| candles | 4000 (2026-10-12 → 2026-12-10) |
| levels of the map | 138 (130 minor internal, 6 equal highs / lows, 2 major external) |
| states | 11 unswept, 66 swept, 61 invalidated |
| liquidity events | 2902 (1450 confirmed sweeps, 982 suspected traps) |
| structure | 60 confirmed CHoCH, 161 potential breaks, 2124 continuations |
| replayed states (113 bars) | 76 liquidity sweep, 13 ranging, 11 waiting for confirmation, 7 bearish trend, 6 bullish trend |

**BTC/USDT (BINANCE:BTCUSDT, spot)**

| Measurement | Value |
| --- | --- |
| candles | 4000 (2026-10-30 → 2026-12-10) |
| levels of the map | 229 (221 minor internal, 4 equal highs / lows, 4 major external) |
| states | 71 unswept, 83 swept, 75 invalidated |
| liquidity events | 2492 (1347 confirmed sweeps, 782 suspected traps) |
| structure | 36 confirmed CHoCH, 208 potential breaks, 1797 continuations |
| replayed states (113 bars) | 60 liquidity sweep, 17 ranging, 16 bearish trend, 14 waiting for confirmation, 6 bullish trend |

What the harness proves on the genuine data:

1. every level of the map is a price that really exists in the candles,
2. every liquidity event points at a real swing (2902/2902 and 2492/2492), a
   real breakout candle that really went beyond the level (2902/2902 and
   2492/2492) and a real reclaim candle that really closed back inside it,
3. every confirmed CHoCH really closed beyond its protected level (60/60 and
   36/36) and every protected level is a real swing (60/60 and 36/36),
4. no confirmed sweep is labelled a trap, and no confirmed trap is labelled
   that way without the structure,
5. no directional state was ever named while the swing sequence was ambiguous,
   over the replay of both markets,
6. the replay produced more than one state, so the state is really read from
   the candles and not painted on afterwards.

### 7.3 The screen

Verified in the browser at 390×844 on both markets:

- the chart draws the two nearest untouched BSL and SSL targets with a solid
  line and a label, and fades the swept and invalidated levels,
- the evidence panel writes out the level, the breakout price, the reclaim
  candle, the rejection evidence, the classification and the structure verdict,
- the switches hide the liquidity, the sweeps or the structure on their own,
- the current price stays visible on top of the levels.

---

## 8. Limitations, honestly

- **The numbers are counts, not performance.** Nothing here measures profit.
  The confirmed CHoCH counts are the number of structural events the rules
  found, not the number of trades.
- **The level counts are dominated by the history.** Of the 138 levels of the
  gold map only 11 were still untouched at the end of the sample, so most of
  the map is faded. That is the intent — but it also means the map is a
  statement about the past far more than about the next move.
- **The major external class is small** (2 levels on gold, 4 on BTC) because
  the external swings of the higher timeframes are only added when the series
  itself has not traded through them. With a short history the class stays
  small.
- **The suspected traps are numerous** (982 on gold, 782 on BTC over 4000
  candles). Most of them are the ordinary noise of a 15 minute series: a level
  that is reclaimed and then given back. They are marked as *suspected* and
  they are never a trade.
- **The states are a reading of the candles, not a prediction.** A `BULLISH
  TREND` state says the swing sequence is bullish on the timeframe that is on
  screen. It says nothing about what happens next.
- **Only the web build was verified in the browser.** No emulator or device was
  available, so the native rendering of the new layers was not checked on a
  device.
- The replay uses the same candles as the screen. It proves that the state is
  not repainted with later candles, not that the state is correct in the
  future.
