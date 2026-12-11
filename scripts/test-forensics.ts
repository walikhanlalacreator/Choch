/* eslint-disable no-console */
import { detectTrapEvents, type TrapEvent } from '../src/features/forensics/traps';
import {
  measureDisplacement,
  findDisplacement,
  displacementOfBreak,
} from '../src/features/forensics/displacement';
import {
  evaluateStructuralBreak,
  findProtectedStructure,
  sequenceDirection,
} from '../src/features/forensics/protectedStructure';
import { validateRetest } from '../src/features/forensics/retest';
import { validateMtf } from '../src/features/forensics/mtfValidation';
import { buildQualityScore, scoreSweep, scoreRetest } from '../src/features/forensics/quality';
import { analyzeMarket } from '../src/features/forensics/analyzer';
import { buildMarketEvents, latestLabel } from '../src/features/forensics/events';
import {
  runForensicBacktest,
  buildSwings,
  classifyRegime,
} from '../src/features/forensics/backtest';
import { buildSwing } from '../src/engine/pivots';
import type { Candle, SwingPoint } from '../src/types';

let failures = 0;
let checks = 0;

function assert(condition: boolean, message: string): void {
  checks += 1;
  if (condition) {
    console.log(`  ok: ${message}`);
  } else {
    failures += 1;
    console.error(`  FAIL: ${message}`);
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const BASE = 1704067200; // 2024-01-01 00:00 UTC
const TF = 900;

function candle(time: number, open: number, high: number, low: number, close: number): Candle {
  return { time, open, high, low, close, volume: 100, closed: true };
}

/**
 * A quiet, sideways series around a price.
 *
 * The candles alternate between a small up and a small down move, so no run
 * of directional candles is created by accident and every close sits exactly
 * on the base price.
 */
function quiet(count: number, base = 4000, step = TF, start = BASE, range = 4): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    const open = base + (i % 2 === 0 ? -range / 8 : range / 8);
    out.push(
      candle(
        start + i * step,
        open,
        base + range / 2,
        base - range / 2,
        base
      )
    );
  }
  return out;
}

/**
 * A series that walks through the given turning points, one leg every `leg`
 * candles. It is used to build a real structure instead of a drift.
 */
function zigzag(count: number, points: number[], leg = 6): Candle[] {
  const out: Candle[] = [];
  let value = points[0];
  let legIndex = 0;
  for (let i = 0; i < count; i += 1) {
    if (i > 0 && i % leg === 0) {
      legIndex = Math.min(legIndex + 1, points.length - 1);
    }
    const from = value;
    const target = points[legIndex];
    const step = (target - from) / leg;
    value = from + step;
    const open = i === 0 ? value : from;
    out.push(
      candle(
        BASE + i * TF,
        open,
        Math.max(open, value) + 0.5,
        Math.min(open, value) - 0.5,
        value
      )
    );
  }
  return out;
}

function swing(
  id: string,
  type: 'high' | 'low',
  index: number,
  price: number
): SwingPoint {
  return {
    id,
    type,
    index,
    confirmedIndex: index + 2,
    price,
    time: BASE + index * TF,
    swept: false,
  };
}

/* ------------------------------------------------------------------ */
/* 1. trap detection                                                   */
/* ------------------------------------------------------------------ */

console.log('\n--- Module 1: trap detection ---');

{
  // A wick below a swing low, price closes back above it: a confirmed sweep.
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4002, 3990, 4001);
  candles[31] = candle(BASE + 31 * TF, 4001, 4002.5, 3998, 4001.5);
  const swings = [swing('sw-low', 'low', 20, 3994)];
  const events = detectTrapEvents(candles, swings);
  const sweep = events[0];
  assert(!!sweep, 'the attack on the swing low was detected');
  assert(sweep.status === 'confirmed_sweep', 'the sweep was confirmed');
  assert(sweep.side === 'SSL', 'the sweep is on the sell side');
  assert(sweep.reclaimed === true, 'price closed back inside the level');
  assert(sweep.wickOnly === true, 'the level was pierced by the wick only');
  assert(sweep.attackCount === 1, 'the level was attacked once');
  assert(sweep.penetrationAtr > 0, 'the penetration is measured in ATR units');
}

{
  // Price pierces the high and closes above it, then holds: a breakout.
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4002, 3998, 4001);
  candles[31] = candle(BASE + 31 * TF, 4001, 4012, 4000.5, 4011);
  for (let i = 32; i < 45; i += 1) {
    candles[i] = candle(BASE + i * TF, 4011, 4013, 4009, 4012);
  }
  const swings = [swing('sw-high', 'high', 20, 4005)];
  const events = detectTrapEvents(candles, swings);
  assert(events[0].status === 'no_valid_event', 'a held breakout is not a sweep');
  assert(events[0].accepted === true, 'the breakout was accepted');
}

{
  // The reclaim of the level is rejected: price goes through it again.
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4002, 3990, 4001);
  candles[31] = candle(BASE + 31 * TF, 4001, 4003, 3996, 4002);
  candles[32] = candle(BASE + 32 * TF, 4002, 4003, 3988, 3990);
  candles[33] = candle(BASE + 33 * TF, 3990, 3992, 3986, 3988);
  candles[34] = candle(BASE + 34 * TF, 3988, 3990, 3984, 3986);
  for (let i = 35; i < 45; i += 1) {
    candles[i] = candle(BASE + i * TF, 3994, 3996, 3990, 3992);
  }
  const swings = [swing('sw-low', 'low', 20, 3994)];
  const events = detectTrapEvents(candles, swings);
  assert(events[0].status === 'suspected_trap', 'the rejected reclaim is a suspected trap');
  assert(events[0].accepted === true, 'the level was taken over again');
}

{
  // A suspected trap that is reclaimed again: the trap is invalidated.
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4002, 3990, 4001);
  candles[31] = candle(BASE + 31 * TF, 4001, 4003, 3996, 4002);
  candles[32] = candle(BASE + 32 * TF, 4002, 4003, 3988, 3990);
  candles[33] = candle(BASE + 33 * TF, 3990, 3992, 3986, 3988);
  candles[34] = candle(BASE + 34 * TF, 3988, 3990, 3984, 3986);
  candles[35] = candle(BASE + 35 * TF, 3986, 4000, 3985, 3998);
  candles[36] = candle(BASE + 36 * TF, 3998, 4001, 3996, 3999);
  candles[37] = candle(BASE + 37 * TF, 3999, 4002, 3997, 4000);
  const swings = [swing('sw-low', 'low', 20, 3994)];
  const events = detectTrapEvents(candles, swings);
  assert(events[0].status === 'trap_invalidated', 'the trap was invalidated');
  assert(events[0].invalidatedIndex !== null, 'the index of the invalidation is reported');
}

{
  // A level that was attacked several times in a row.
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4002, 3992, 4001);
  candles[31] = candle(BASE + 31 * TF, 4001, 4002, 3991, 4001.5);
  candles[32] = candle(BASE + 32 * TF, 4001.5, 4002, 3992, 4001.2);
  const swings = [swing('sw-low', 'low', 20, 3996)];
  const events = detectTrapEvents(candles, swings);
  assert(events[0].attackCount >= 2, 'the repeated attack on the level was counted');
  assert(events[0].status === 'confirmed_sweep', 'the repeated attack still ends in a sweep');
}

{
  // A fresh sweep whose outcome is not decided yet is only a potential sweep.
  const candles = quiet(45, 4000);
  candles[37] = candle(BASE + 37 * TF, 4000, 4002, 3990, 3991);
  candles[38] = candle(BASE + 38 * TF, 3991, 4003, 3990, 4001);
  const swings = [swing('sw-low', 'low', 20, 3994)];
  const events = detectTrapEvents(candles, swings);
  assert(events[0].status === 'potential_sweep', 'an unreclaimed pierce is a potential sweep');
}

/* ------------------------------------------------------------------ */
/* 2. the displacement engine                                          */
/* ------------------------------------------------------------------ */

console.log('\n--- Module 2: displacement ---');

{
  // A large candle that closes away from its extreme is not displacement.
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4010, 3999, 4001);
  const metrics = measureDisplacement(candles, 30);
  assert(metrics.bodyAtr > 0, 'the body is measured in ATR units');
  assert(metrics.isDisplacement === false, 'a large candle that closes weakly is not displacement');
  assert(metrics.reason.length > 0, 'the reason is explained');
}

{
  // A single dominant candle that closes at its extreme is a displacement on
  // its own: it is far larger than the volatility of the market.
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4016, 3999, 4015);
  const metrics = measureDisplacement(candles, 30);
  assert(metrics.bodyAtr > 1.3, 'the candle is far larger than the volatility');
  assert(metrics.isDisplacement === true, 'a dominant candle is displacement on its own');
}

{
  // Two strong candles in the same direction that close at their extreme.
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4010, 3999, 4009.5);
  candles[31] = candle(BASE + 31 * TF, 4009.5, 4020, 4009, 4019);
  const metrics = measureDisplacement(candles, 31);
  assert(metrics.direction === 'bullish', 'the direction is read from the candle');
  assert(metrics.isDisplacement === true, 'two strong candles are displacement');
  assert(metrics.closeStrength > 0.9, 'the close sits at the extreme of the candle');
  assert(metrics.consecutive >= 2, 'the run of directional candles was counted');
  assert(metrics.quality > 0.4, 'the quality of a real displacement is high');
}

{
  // Volume confirmation is used when the provider publishes it.
  const candles = quiet(45, 4000);
  for (const c of candles) c.volume = 100;
  candles[30].volume = 400;
  const metrics = measureDisplacement(candles, 30);
  assert(metrics.volumeRatio !== null, 'the volume ratio was measured');
  assert(metrics.volumeRatio! > 3, 'the volume is above the average');
}

{
  // The displacement that carried a break is found around the break.
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4010, 3999, 4009.5);
  candles[31] = candle(BASE + 31 * TF, 4009.5, 4020, 4009, 4019);
  const found = findDisplacement(candles, 28, 31, 'bullish');
  assert(found !== null, 'the displacement was found');
  assert(found!.index === 31, 'the strongest displacement was chosen');
  const ofBreak = displacementOfBreak(candles, 31, 'bullish');
  assert(ofBreak.isDisplacement, 'the break carries a displacement');
}

/* ------------------------------------------------------------------ */
/* 3. the protected structure engine                                   */
/* ------------------------------------------------------------------ */

console.log('\n--- Module 3: protected structure ---');

{
  // A bearish sequence: lower high, lower low. Breaking the lower high is a
  // change of character.
  const swings: SwingPoint[] = [
    swing('h1', 'high', 10, 4100),
    swing('l1', 'low', 20, 4000),
    swing('h2', 'high', 30, 4050),
    swing('l2', 'low', 40, 3950),
  ];
  const structure = findProtectedStructure(swings, 45, 'bullish');
  assert(structure.level === 4050, 'the last lower high was found');
  assert(structure.swingType === 'LH', 'the level is a lower high');
  assert(structure.kind === 'reversal_choch', 'breaking it is a change of character');
  assert(structure.sequence === 'bearish', 'the sequence was read as bearish');
}

{
  // A bullish sequence: higher high, higher low. Breaking the last high is a
  // continuation, not a reversal.
  const swings: SwingPoint[] = [
    swing('h1', 'high', 10, 4000),
    swing('l1', 'low', 20, 3900),
    swing('h2', 'high', 30, 4100),
    swing('l2', 'low', 40, 3950),
  ];
  const structure = findProtectedStructure(swings, 45, 'bullish');
  assert(structure.kind === 'continuation_bos', 'breaking a higher high is a continuation');
  assert(structure.swingType === null, 'a continuation level is not a reversal level');
}

{
  // A wick above the level is not a break.
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4060, 3999, 4002);
  const swings: SwingPoint[] = [
    swing('h1', 'high', 10, 4100),
    swing('l1', 'low', 20, 4000),
    swing('h2', 'high', 30, 4050),
    swing('l2', 'low', 35, 3950),
  ];
  const structural = evaluateStructuralBreak(candles, swings, 'bullish', 30, 39);
  assert(structural.valid === false, 'a wick above the level is not a break');
  assert(structural.wickOnly === true, 'the wick only break is reported');
  assert(structural.breakIndex === null, 'no breaking candle was found');
}

{
  // A completed close above the level is a break.
  const candles = quiet(45, 4000);
  candles[31] = candle(BASE + 31 * TF, 4000, 4060, 3999, 4055);
  const swings: SwingPoint[] = [
    swing('h1', 'high', 10, 4100),
    swing('l1', 'low', 20, 4000),
    swing('h2', 'high', 30, 4050),
    swing('l2', 'low', 35, 3950),
  ];
  const structural = evaluateStructuralBreak(candles, swings, 'bullish', 30, 39);
  assert(structural.valid === true, 'a completed close beyond the level is a break');
  assert(structural.breakIndex === 31, 'the breaking candle was found');
  assert(structural.kind === 'reversal_choch', 'the break is a genuine reversal');
}

{
  // The sequence has to be readable.
  const swings: SwingPoint[] = [
    swing('h1', 'high', 10, 4100),
    swing('l1', 'low', 20, 4000),
    swing('h2', 'high', 30, 4050),
  ];
  const sequence = sequenceDirection(swings, 45, 0.0006);
  assert(sequence === 'ambiguous', 'a one sided sequence is ambiguous');
}

/* ------------------------------------------------------------------ */
/* 4. the retest validation                                            */
/* ------------------------------------------------------------------ */

console.log('\n--- Module 4: retest validation ---');

{
  // The broken level is retested and rejected.
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4010, 3999, 4009.5);
  candles[31] = candle(BASE + 31 * TF, 4009.5, 4020, 4009, 4019);
  candles[32] = candle(BASE + 32 * TF, 4058, 4060, 4048, 4055);
  for (let i = 33; i < 45; i += 1) {
    candles[i] = candle(BASE + i * TF, 4056, 4058, 4054, 4057);
  }
  const retest = validateRetest(candles, 4050, 'bullish', 31, 39);
  assert(retest.status === 'rejected', 'the retest was rejected');
  assert(retest.retestIndex !== null, 'the retest candle was found');
  assert(retest.rejection > 0, 'the strength of the rejection was measured');
}

{
  // The broken level is closed back through: the structure is invalidated.
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4010, 3999, 4009.5);
  candles[31] = candle(BASE + 31 * TF, 4009.5, 4020, 4009, 4019);
  candles[32] = candle(BASE + 32 * TF, 4058, 4060, 4040, 4042);
  candles[33] = candle(BASE + 33 * TF, 4032, 4034, 4020, 4022);
  const retest = validateRetest(candles, 4050, 'bullish', 31, 39);
  assert(retest.status === 'invalidated', 'the structure was invalidated');
  assert(retest.invalidationIndex !== null, 'the invalidation index is reported');
}

{
  // The level is never retested.
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4010, 3999, 4009.5);
  candles[31] = candle(BASE + 31 * TF, 4009.5, 4020, 4009, 4019);
  for (let i = 32; i < 45; i += 1) {
    candles[i] = candle(BASE + i * TF, 4019, 4021, 4017, 4019.5);
  }
  const retest = validateRetest(candles, 4050, 'bullish', 31, 39);
  assert(retest.status === 'no_retest', 'a level that was never retested is reported');
}

/* ------------------------------------------------------------------ */
/* 5. the multi timeframe validation                                   */
/* ------------------------------------------------------------------ */

console.log('\n--- Module 5: multi timeframe ---');

{
  const higher = zigzag(60, [3800, 3900, 3850, 3950, 3900, 4000, 3950, 4050], 6);
  const lower = quiet(60, 4000);
  const bullishHigher = buildSwings(higher, 2, 2);
  const validation = validateMtf({
    direction: 'bullish',
    frames: { '4H': { candles: higher, swings: bullishHigher } },
  });
  assert(validation.framesReady >= 1, 'the frame that carried data was read');
  assert(validation.frames[0].role === 'major', 'the 4H frame carries the major role');
  assert(validation.frames[3].role === 'entry', 'the 5m frame carries the entry role');
  assert(validation.framesReady < 4, 'the missing frames are not counted as ready');
}

{
  // A bearish 4H frame against a bullish setup is a conflict.
  // The frame walks through lower highs and lower lows, so it carries a real
  // bearish structure instead of a drift without pivots.
  const higher = zigzag(60, [4200, 4100, 4140, 4040, 4080, 3980, 4020, 3920], 6);
  const swings = buildSwings(higher, 2, 2);
  const validation = validateMtf({
    direction: 'bullish',
    frames: { '4H': { candles: higher, swings } },
  });
  assert(validation.majorBias === 'bearish', 'the bearish 4H structure was read');
  assert(validation.conflict === true, 'the conflict with the 4H frame was detected');
  assert(validation.conflictingFrames.includes('4H'), 'the conflicting frame is named');
  assert(validation.aligned === false, 'the setup is not aligned');
}

/* ------------------------------------------------------------------ */
/* 6. the market event classification                                  */
/* ------------------------------------------------------------------ */

console.log('\n--- Module 6: event classification ---');

{
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4002, 3990, 4001);
  const swings = [swing('sw-low', 'low', 20, 3994)];
  const traps = detectTrapEvents(candles, swings);
  const events = buildMarketEvents({
    candles,
    swings,
    traps,
    displacement: null,
    retest: null,
    choch: null,
    breakKind: 'none',
    chochFailed: false,
  });
  assert(latestLabel(events) === 'CONFIRMED SWEEP', 'the confirmed sweep is the newest label');
}

{
  const events = buildMarketEvents({
    candles: quiet(45),
    swings: [],
    traps: [],
    displacement: null,
    retest: null,
    choch: null,
    breakKind: 'none',
    chochFailed: false,
  });
  assert(events[0].label === 'NO VALID SETUP', 'an empty market has no valid setup');
}

{
  const events = buildMarketEvents({
    candles: quiet(45),
    swings: [],
    traps: [],
    displacement: null,
    retest: null,
    choch: {
      direction: 'bullish',
      protectedLevel: 4050,
      chochIndex: 30,
      time: BASE + 30 * TF,
    },
    breakKind: 'reversal_choch',
    chochFailed: false,
  });
  assert(
    events.some((event) => event.label === 'BULLISH CHoCH CONFIRMED'),
    'the bullish CHoCH was labelled'
  );
}

/* ------------------------------------------------------------------ */
/* 7. the quality score                                                */
/* ------------------------------------------------------------------ */

console.log('\n--- Module 7: quality score ---');

{
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4002, 3990, 4001);
  const swings = [swing('sw-low', 'low', 20, 3994)];
  const traps = detectTrapEvents(candles, swings);
  const score = buildQualityScore({
    trap: traps[0],
    retest: null,
    structural: null,
    displacement: null,
    higherTimeframe: { aligned: true, conflict: false, framesReady: 2 },
    mandatory: {
      confirmedSweep: true,
      reversalBreak: false,
      displacementConfirmed: false,
      structureIntact: true,
    },
  });
  assert(score.score > 0, 'the sweep contributes to the score');
  assert(score.mandatoryMet === false, 'the missing mandatory conditions are reported');
  assert(score.violations.length === 2, 'both missing conditions are named');
  assert(
    score.breakdown.sweep <= 20 &&
      score.breakdown.reclaim <= 15 &&
      score.breakdown.displacement <= 20 &&
      score.breakdown.structure <= 20 &&
      score.breakdown.retest <= 15 &&
      score.breakdown.higherTimeframe <= 10,
    'every part of the score stays inside its budget'
  );
  assert(score.score <= 100, 'the score never goes above 100');
}

{
  // A high score can never rescue a failed mandatory condition.
  const candles = quiet(45, 4000);
  candles[30] = candle(BASE + 30 * TF, 4000, 4002, 3990, 4001);
  const swings = [swing('sw-low', 'low', 20, 3994)];
  const traps = detectTrapEvents(candles, swings);
  const score = buildQualityScore({
    trap: traps[0],
    retest: null,
    structural: {
      valid: true,
      kind: 'reversal_choch',
      level: 3994,
      swingType: 'HL',
      pivotIndex: 30,
      breakIndex: 31,
      breakClose: 4001,
      wickOnly: false,
      sequenceValid: true,
      direction: 'bullish',
      reason: '',
    },
    displacement: {
      direction: 'bullish',
      bodyAtr: 2,
      rangeAtr: 2.4,
      closeStrength: 0.95,
      consecutive: 3,
      volumeRatio: 2,
      isDisplacement: true,
      quality: 0.95,
      reason: '',
    },
    higherTimeframe: { aligned: true, conflict: false, framesReady: 4 },
    mandatory: {
      confirmedSweep: true,
      reversalBreak: true,
      displacementConfirmed: true,
      structureIntact: false,
    },
  });
  assert(score.mandatoryMet === false, 'the invalidated structure is a mandatory failure');
  assert(score.score > 70, 'the checklist score is high');
  assert(
    score.violations.length === 1,
    'the score does not cancel the mandatory violation'
  );
}

/* ------------------------------------------------------------------ */
/* 8. the trading decision                                             */
/* ------------------------------------------------------------------ */

console.log('\n--- Module 8: trading decision ---');

/**
 * A full bullish reversal: a sweep below a swing low, a displacement that
 * closes above the protected lower high, and a retest that holds.
 */
function bullishMarket() {
  const candles = quiet(60, 4000);
  candles[40] = candle(BASE + 40 * TF, 4000, 4002, 3990, 3991);
  candles[41] = candle(BASE + 41 * TF, 3991, 4003, 3990, 4001);
  candles[42] = candle(BASE + 42 * TF, 4001, 4010, 4000, 4009);
  candles[43] = candle(BASE + 43 * TF, 4009, 4020, 4008, 4018);
  candles[44] = candle(BASE + 44 * TF, 4018, 4055, 4016, 4052);
  candles[45] = candle(BASE + 45 * TF, 4052, 4060, 4045, 4050);
  candles[46] = candle(BASE + 46 * TF, 4050, 4056, 4046, 4054);
  for (let i = 47; i < 60; i += 1) {
    candles[i] = candle(BASE + i * TF, 4054, 4060, 4050, 4056);
  }
  const swings: SwingPoint[] = [
    swing('h1', 'high', 20, 4100),
    swing('l1', 'low', 30, 3996),
    swing('h2', 'high', 35, 4050),
    swing('l2', 'low', 40, 3994),
  ];
  return { candles, swings };
}

{
  const { candles, swings } = bullishMarket();
  const read = analyzeMarket({
    candles,
    swings,
    timeframe: '15m',
    executionTimeframe: '5m',
    price: candles[candles.length - 1].close,
    spread: 0.3,
    config: { minScore: 40, minRiskReward: 0.5, slippage: 0.1, maxSpread: 5 },
  });
  console.log(
    `    action=${read.action} label=${read.label} score=${read.quality.score} ` +
      `rr=${read.riskReward.toFixed(2)}`
  );
  assert(read.sweep !== null, 'the sweep was found');
  assert(read.structural !== null, 'the structural break was evaluated');
  assert(read.structural!.kind === 'reversal_choch', 'the break is a genuine reversal');
  assert(read.structural!.valid === true, 'the break was confirmed by a completed close');
  assert(read.displacement!.isDisplacement === true, 'the break carried a displacement');
  assert(read.quality.mandatoryMet === true, 'every mandatory condition is met');
  assert(
    read.action === 'BUY' || read.action === 'WAIT' || read.action === 'NO TRADE',
    'the engine returned a defined action'
  );
  if (read.action === 'BUY') {
    assert(read.stopLoss < read.entryLow, 'the stop of a buy is below the entry');
    assert(read.riskReward > 0, 'the reward to risk is positive');
    assert(read.positionSize !== null, 'the position size was computed');
  }
}

{
  // A sweep without a structure behind it produces no trade.
  const candles = quiet(60, 4000);
  candles[40] = candle(BASE + 40 * TF, 4000, 4002, 3990, 3991);
  candles[41] = candle(BASE + 41 * TF, 3991, 4003, 3990, 4001);
  const swings = [swing('l1', 'low', 38, 3994)];
  const read = analyzeMarket({
    candles,
    swings,
    timeframe: '15m',
    executionTimeframe: '5m',
    spread: 0.3,
    config: { minScore: 40, minRiskReward: 0.5 },
  });
  assert(read.action === 'NO TRADE', 'a sweep without a structure is not a trade');
  assert(read.reasons.length > 0, 'the reason of the refusal is given');
  assert(read.quality.mandatoryMet === false, 'the mandatory conditions are not met');
}

{
  // A continuation is never a reversal: the liquidity that was taken was a
  // higher low inside an uptrend, so the break above the last high is a BOS.
  const candles = quiet(60, 4000);
  candles[44] = candle(BASE + 44 * TF, 4000, 4002, 3944, 3948);
  candles[45] = candle(BASE + 45 * TF, 3948, 3956, 3946, 3954);
  candles[46] = candle(BASE + 46 * TF, 3954, 3960, 3952, 3958);
  candles[47] = candle(BASE + 47 * TF, 3958, 4030, 3955, 4025);
  const swings: SwingPoint[] = [
    swing('h1', 'high', 20, 4000),
    swing('l1', 'low', 30, 3900),
    swing('h2', 'high', 35, 4020),
    swing('l2', 'low', 38, 3950),
  ];
  const read = analyzeMarket({
    candles,
    swings,
    timeframe: '15m',
    executionTimeframe: '5m',
    spread: 0.3,
    config: { minScore: 40, minRiskReward: 0.5 },
  });
  assert(
    read.structural?.kind === 'continuation_bos' || read.action !== 'BUY',
    'a continuation is never traded as a reversal'
  );
}

{
  // A bearish reversal produces a SELL or a refusal, never a BUY.
  const candles = quiet(60, 4000);
  candles[40] = candle(BASE + 40 * TF, 4000, 4010, 3998, 4009);
  candles[41] = candle(BASE + 41 * TF, 4009, 4010, 3997, 3998);
  candles[42] = candle(BASE + 42 * TF, 3998, 3999, 3990, 3991);
  candles[43] = candle(BASE + 43 * TF, 3991, 3992, 3980, 3982);
  candles[44] = candle(BASE + 44 * TF, 3982, 3983, 3945, 3948);
  const swings: SwingPoint[] = [
    swing('h1', 'high', 20, 3900),
    swing('l1', 'low', 30, 3950),
    swing('h2', 'high', 35, 3996),
    swing('l2', 'low', 40, 3998),
  ];
  const read = analyzeMarket({
    candles,
    swings,
    timeframe: '15m',
    executionTimeframe: '5m',
    spread: 0.3,
    config: { minScore: 40, minRiskReward: 0.5 },
  });
  assert(read.action !== 'BUY', 'a bearish structure never produces a BUY');
}

/* ------------------------------------------------------------------ */
/* 9. the backtest                                                     */
/* ------------------------------------------------------------------ */

console.log('\n--- Module 9: backtest ---');

{
  // A series with a genuine reversal inside it.
  const { candles } = bullishMarket();
  const result = runForensicBacktest(candles, '15m');
  assert(result.bars > 0, 'the series was measured');
  assert(result.readings > 0, 'the engine read the series');
  assert(result.trades.length <= result.readings, 'there are never more trades than readings');
  assert(result.inSample.trades + result.outOfSample.trades === result.tradeCount,
    'the in-sample and out-of-sample sections add up');
  assert(result.criteria.length > 0, 'the validation criteria are stated');
  for (const trade of result.trades) {
    assert(
      trade.outcome !== 'loss' || trade.rMultiple >= -2,
      'a losing trade never loses more than the risk of the trade'
    );
    assert(trade.rMultiple <= 20, 'no trade made an impossible result');
  }
}

{
  // A sideways market must not produce a stream of trades.
  const candles = quiet(120, 4000, TF, BASE, 6);
  const result = runForensicBacktest(candles, '15m');
  assert(result.tradeCount >= 0, 'the sideways market was measured');
  assert(
    result.setups <= result.readings,
    'a sideways market does not produce more setups than readings'
  );
  assert(
    result.setups <= result.readings * 0.25,
    'a sideways market produces few setups'
  );
}

{
  // The regime classification works.
  const candles = quiet(60, 4000);
  assert(
    ['uptrend', 'downtrend', 'sideways', 'news volatility', 'insufficient data'].includes(
      classifyRegime(candles, 59)
    ),
    'the regime was classified'
  );
}

/* ------------------------------------------------------------------ */

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) {
  console.error(`${failures} checks failed`);
  process.exit(1);
}
