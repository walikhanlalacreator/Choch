/* eslint-disable no-console */
/**
 * The tests of the chart intelligence.
 *
 * They cover the four new pieces of the engine:
 *
 *  1. the liquidity map (the classification and the prioritisation),
 *  2. the evidence of a liquidity event (a sweep is never a trap),
 *  3. the forensic structure events (a confirmed CHoCH is not a potential one),
 *  4. the state of the market (a range never gets a direction).
 */
import { buildLiquidityMap } from '../src/features/forensics/liquidityMap';
import { buildTrapEvidence } from '../src/features/forensics/trapEvidence';
import { buildStructureEvents } from '../src/features/forensics/structureEvents';
import { classifyMarketState } from '../src/features/forensics/marketState';
import { detectTrapEvents } from '../src/features/forensics/traps';
import {
  DEFAULT_ANNOTATIONS,
  ANNOTATION_CATEGORIES,
  liquidityLineStyle,
} from '../src/components/chartAnnotations';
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

const BASE = 1704067200;
const TF = 900;

function candle(time: number, open: number, high: number, low: number, close: number): Candle {
  return { time, open, high, low, close, volume: 100, closed: true };
}

type Row = [number, number, number, number];

function toCandles(rows: Row[], start = 0): Candle[] {
  return rows.map((row, index) =>
    candle(BASE + (index + start) * TF, row[0], row[1], row[2], row[3])
  );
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

/**
 * The reference series.
 *
 * It contains a lower high (4004), a lower low (3990) that is swept and
 * reclaimed, and a rally that closes beyond the lower high. That is a
 * textbook bullish reversal, so the engine has to find it.
 */
const REVERSAL: Row[] = [
  [4000, 4002, 3998, 4000],
  [4000, 4003, 3997, 4001],
  [4001, 4004, 3998, 4002],
  [4002, 4004, 3999, 4001],
  [4001, 4003, 3999, 4000],
  [4000, 4001, 3990, 3992],
  [3992, 4000, 3991, 3998],
  [3998, 4007, 3997, 4005],
  [4005, 4010, 4004, 4009],
  [4009, 4011, 4000, 4002],
  [4002, 4005, 3999, 4001],
  [4001, 4004, 3998, 4000],
  [4000, 4002, 3994, 3996],
  [3996, 3998, 3991, 3993],
  [3993, 3994, 3985, 3987],
  [3987, 3992, 3986, 3991],
  [3991, 3996, 3990, 3995],
  [3995, 4000, 3993, 3999],
  [3999, 4007, 3997, 4006],
  [4006, 4012, 4005, 4011],
  [4011, 4016, 4010, 4015],
  [4015, 4018, 4012, 4014],
  [4014, 4020, 4013, 4019],
  [4019, 4024, 4018, 4023],
  [4023, 4026, 4020, 4021],
  [4021, 4024, 4019, 4022],
  [4022, 4027, 4021, 4026],
  [4026, 4030, 4025, 4029],
  [4029, 4032, 4026, 4028],
  [4028, 4033, 4027, 4032],
];

const REVERSAL_SWINGS: SwingPoint[] = [
  swing('sw-low-5', 'low', 5, 3990),
  swing('sw-high-8', 'high', 8, 4010),
  swing('sw-high-11', 'high', 11, 4004),
  swing('sw-low-14', 'low', 14, 3985),
];

/**
 * The same market, but the rally never closes beyond the lower high.
 */
const NO_BREAK: Row[] = [
  ...REVERSAL.slice(0, 16),
  [3991, 3996, 3990, 3994],
  [3994, 3998, 3992, 3997],
  [3997, 4000, 3995, 3999],
  [3999, 4002, 3997, 4000],
  [4000, 4003, 3998, 4002],
  [4002, 4004, 4000, 4001],
  [4001, 4003, 3999, 4002],
  [4002, 4004, 4000, 4003],
  [4003, 4004, 4001, 4002],
  [4002, 4004, 4001, 4003],
  [4003, 4004, 4002, 4003],
  [4003, 4004, 4002, 4003],
  [4003, 4004, 4002, 4003],
  [4003, 4004, 4002, 4003],
];

/**
 * A quiet series that never leaves its range.
 */
function quiet(count: number, base = 4000, range = 4): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    const open = base + (i % 2 === 0 ? -range / 8 : range / 8);
    out.push(candle(BASE + i * TF, open, base + range / 2, base - range / 2, base));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 1. the liquidity map                                                */
/* ------------------------------------------------------------------ */

console.log('--- the liquidity map ---');
{
  const candles = toCandles(REVERSAL);
  const price = candles[candles.length - 1].close;
  const map = buildLiquidityMap({
    candles,
    price,
    timeframe: '15m',
    swings: REVERSAL_SWINGS,
  });

  assert(map.levels.length > 0, 'the map has levels');
  assert(
    map.levels.every((level) => Boolean(level.class) && Boolean(level.state)),
    'every level carries a class and a state'
  );
  assert(
    map.nearestBsl.length <= 2 && map.nearestSsl.length <= 2,
    'at most two targets per side are promoted'
  );
  assert(
    map.nearestBsl.every((level) => level.state === 'unswept' && level.price > price),
    'the promoted buy side targets are untouched and above the price'
  );
  assert(
    map.nearestSsl.every((level) => level.state === 'unswept' && level.price < price),
    'the promoted sell side targets are untouched and below the price'
  );
  assert(
    map.levels.some((level) => level.class === 'minor_internal'),
    'the swing highs and lows are minor internal liquidity'
  );
  assert(
    map.swept.length + map.invalidated.length > 0,
    'the levels that price already traded through are marked as swept or invalidated'
  );
  assert(
    map.swept.concat(map.invalidated).every((level) => level.emphasis === 'faded'),
    'a consumed or invalidated level is faded'
  );
  assert(
    map.nearestBsl.concat(map.nearestSsl).every((level) => level.emphasis === 'primary'),
    'the promoted targets are drawn with the full weight'
  );
  assert(
    map.nearestSsl.length === 1 && map.nearestSsl[0].price === 3985,
    'the untouched low below the price is the sell side target'
  );
}

/* ------------------------------------------------------------------ */
/* the equal highs are their own class                                  */
/* ------------------------------------------------------------------ */

console.log('--- equal highs ---');
{
  const rows: Row[] = [
    [4000, 4002, 3998, 4000],
    [4000, 4003, 3998, 4002],
    [4002, 4005, 4000, 4004],
    [4004, 4010, 4003, 4008],
    [4008, 4009, 4000, 4002],
    [4002, 4003, 3995, 3997],
    [3997, 4005, 3996, 4004],
    [4004, 4010, 4003, 4008],
    [4008, 4009, 4000, 4002],
    [4002, 4004, 3999, 4003],
    [4003, 4005, 4002, 4004],
    [4004, 4006, 4003, 4005],
    [4005, 4006, 4004, 4005],
    [4005, 4007, 4004, 4006],
  ];
  const candles = toCandles(rows);
  const swings: SwingPoint[] = [
    swing('eq-high-3', 'high', 3, 4010),
    swing('eq-high-7', 'high', 7, 4010),
    swing('eq-low-5', 'low', 5, 3995),
  ];
  const map = buildLiquidityMap({
    candles,
    price: 4005,
    timeframe: '15m',
    swings,
  });
  assert(
    map.levels.some((level) => level.class === 'equal_highs_lows'),
    'two swings on the same price are an equal high pool'
  );
  assert(
    map.nearestBsl.length >= 1 && map.nearestBsl[0].price === 4010,
    'the equal highs are the buy side target above the price'
  );
  assert(
    map.levels.some((level) => level.class === 'major_external' || level.class === 'minor_internal'),
    'the ordinary swings stay in the internal class'
  );
}

/* ------------------------------------------------------------------ */
/* 2. the evidence of a liquidity event                                 */
/* ------------------------------------------------------------------ */

console.log('--- the evidence of a liquidity event ---');
{
  const candles = toCandles(REVERSAL);
  const traps = detectTrapEvents(candles, REVERSAL_SWINGS);
  const sweep = traps.find((trap) => trap.side === 'SSL');
  assert(Boolean(sweep), 'the sweep of the low was detected');

  const structure = buildStructureEvents({
    candles,
    swings: REVERSAL_SWINGS,
    traps,
    timeframe: '15m',
  });
  const event = structure.find((item) => item.trapId === sweep?.id);
  const evidence = buildTrapEvidence(candles, sweep!, event ? event.structural : null);

  assert(evidence.originalLevel === 3990, 'the original liquidity level is reported');
  assert(
    evidence.breakoutPrice < evidence.originalLevel,
    'the breakout price is beyond the level'
  );
  assert(
    evidence.breakoutIndex === 14 && evidence.reclaimIndex === 15,
    'the breakout and the reclaim candle are reported'
  );
  assert(
    evidence.reclaimClose !== null && evidence.reclaimClose > evidence.originalLevel,
    'the reclaim closed back inside the level'
  );
  assert(
    evidence.rejectionEvidence.length > 0,
    'the rejection carries an explanation'
  );
  assert(
    evidence.label !== 'CONFIRMED TRAP',
    'a simple sweep is never labelled a confirmed trap'
  );
  assert(
    evidence.status === 'confirmed_sweep',
    'the event is a confirmed sweep'
  );
  assert(
    evidence.structureConfirmsReversal,
    'the structure that followed confirms the reversal'
  );
  assert(
    evidence.structureNote.length > 0,
    'the structure verdict is explained'
  );
}

/* ------------------------------------------------------------------ */
/* a suspected trap needs a rejected reclaim                             */
/* ------------------------------------------------------------------ */

console.log('--- a suspected trap ---');
{
  // The low is swept and reclaimed, and the reclaim is rejected right after.
  const rows: Row[] = [
    [4000, 4002, 3998, 4000],
    [4000, 4003, 3997, 4001],
    [4001, 4004, 3998, 4002],
    [4002, 4004, 3999, 4001],
    [4001, 4003, 3999, 4000],
    [4000, 4001, 3990, 3992],
    [3992, 4000, 3991, 3998],
    [3998, 4007, 3997, 4005],
    [4005, 4010, 4004, 4009],
    [4009, 4011, 4000, 4002],
    [4002, 4005, 3999, 4001],
    [4001, 4004, 3998, 4000],
    [4000, 4002, 3994, 3996],
    [3996, 3998, 3991, 3993],
    [3993, 3994, 3985, 3987],
    [3987, 3992, 3986, 3991],
    [3991, 3994, 3990, 3992],
    [3992, 3991, 3986, 3988],
    [3988, 3990, 3984, 3986],
    [3986, 3988, 3982, 3984],
    [3984, 3986, 3980, 3982],
    [3982, 3984, 3978, 3980],
    [3980, 3982, 3976, 3978],
    [3978, 3980, 3974, 3976],
  ];
  const candles = toCandles(rows);
  const swings: SwingPoint[] = [
    swing('sw-low-5', 'low', 5, 3990),
    swing('sw-high-8', 'high', 8, 4010),
    swing('sw-high-11', 'high', 11, 4004),
  ];
  const traps = detectTrapEvents(candles, swings);
  const trap = traps.find((item) => item.side === 'SSL');
  assert(Boolean(trap), 'the sweep was detected');
  assert(
    trap?.status === 'suspected_trap',
    'a reclaim that is rejected is a suspected trap'
  );
  const evidence = buildTrapEvidence(candles, trap!);
  assert(
    evidence.label === 'SUSPECTED TRAP',
    'the label of a suspected trap says so'
  );
  assert(
    evidence.suspected && !evidence.confirmed,
    'a suspected trap is not confirmed without the structure'
  );
}

/* ------------------------------------------------------------------ */
/* 3. the forensic structure events                                     */
/* ------------------------------------------------------------------ */

console.log('--- the forensic structure events ---');
{
  const candles = toCandles(REVERSAL);
  const traps = detectTrapEvents(candles, REVERSAL_SWINGS);
  const structure = buildStructureEvents({
    candles,
    swings: REVERSAL_SWINGS,
    traps,
    timeframe: '15m',
  });

  const confirmed = structure.find((item) => item.status === 'confirmed');
  assert(Boolean(confirmed), 'a confirmed CHoCH was found');
  assert(confirmed?.protectedPrice === 4004, 'the protected swing price is reported');
  assert(confirmed?.protectedType === 'LH', 'the protected swing is a lower high');
  assert(confirmed?.brokenPrice === 4004, 'the broken structure price is reported');
  assert(
    confirmed?.confirmationClose !== null && confirmed?.confirmationClose !== undefined,
    'the close of the confirmation candle is reported'
  );
  assert(confirmed?.timeframe === '15m', 'the confirmation timeframe is reported');
  assert(
    confirmed?.displacement !== null && confirmed?.displacement !== undefined,
    'the displacement of the break is measured'
  );
  assert(
    (confirmed?.validation.length ?? 0) > 0,
    'the validation status is explained'
  );
  assert(
    structure.every((item) => item.status !== 'confirmed' || item.kind === 'reversal_choch'),
    'a continuation is never reported as a confirmed CHoCH'
  );
  assert(
    structure.some((item) => item.status === 'confirmed'),
    'the reversal is reported as a confirmed CHoCH'
  );
}

/* ------------------------------------------------------------------ */
/* 4. the state of the market                                           */
/* ------------------------------------------------------------------ */

console.log('--- the state of the market ---');
{
  const candles = toCandles(REVERSAL);
  const traps = detectTrapEvents(candles, REVERSAL_SWINGS);
  const structure = buildStructureEvents({
    candles,
    swings: REVERSAL_SWINGS,
    traps,
    timeframe: '15m',
  });
  const state = classifyMarketState({
    candles,
    swings: REVERSAL_SWINGS,
    traps,
    structureEvents: structure,
  });
  assert(
    state.state === 'BULLISH REVERSAL DEVELOPING' || state.state === 'BULLISH TREND',
    'the confirmed reversal is named'
  );
  assert(state.direction === 'bullish', 'the direction of the state is reported');
  assert(state.reason.length > 0, 'the state carries a reason');
  assert(state.evidence.length > 0, 'the state carries its evidence');
}

/* --- a fresh sweep ---------------------------------------------------- */

console.log('--- a fresh liquidity sweep ---');
{
  const candles = toCandles(REVERSAL.slice(0, 15));
  const traps = detectTrapEvents(candles, REVERSAL_SWINGS);
  const state = classifyMarketState({
    candles,
    swings: REVERSAL_SWINGS,
    traps,
    structureEvents: [],
  });
  assert(state.state === 'LIQUIDITY SWEEP', 'a fresh sweep is named as a sweep');
}

/* --- a sweep without a break ------------------------------------------ */

console.log('--- a sweep without a confirmation ---');
{
  const candles = toCandles(NO_BREAK);
  const traps = detectTrapEvents(candles, REVERSAL_SWINGS);
  const structure = buildStructureEvents({
    candles,
    swings: REVERSAL_SWINGS,
    traps,
    timeframe: '15m',
  });
  const state = classifyMarketState({
    candles,
    swings: REVERSAL_SWINGS,
    traps,
    structureEvents: structure,
  });
  assert(
    state.state === 'WAITING FOR CONFIRMATION',
    'a sweep without a structure waits for the confirmation'
  );
  assert(
    structure.some((item) => item.status === 'potential'),
    'the break that never happened is reported as a potential one'
  );
}

/* --- a range ----------------------------------------------------------- */

console.log('--- a ranging market ---');
{
  const candles = quiet(40);
  const swings: SwingPoint[] = [
    swing('r-high-2', 'high', 2, 4002),
    swing('r-low-4', 'low', 4, 3998),
    swing('r-high-12', 'high', 12, 4002),
    swing('r-low-14', 'low', 14, 3998),
    swing('r-high-22', 'high', 22, 4002),
    swing('r-low-24', 'low', 24, 3998),
  ];
  const state = classifyMarketState({
    candles,
    swings,
    traps: [],
    structureEvents: [],
  });
  assert(state.state === 'RANGING', 'a flat market is a range');
  assert(state.ranging, 'the range is marked as a range');
  assert(state.direction === 'neutral', 'a range has no direction');
}

/* ------------------------------------------------------------------ */
/* 5. the annotation categories                                         */
/* ------------------------------------------------------------------ */

console.log('--- the annotation categories ---');
{
  assert(
    ANNOTATION_CATEGORIES.length === 4,
    'every annotation category can be switched on its own'
  );
  assert(
    ANNOTATION_CATEGORIES.every((category) => DEFAULT_ANNOTATIONS[category.id] === true),
    'every category is drawn by default'
  );
  const primary = liquidityLineStyle('primary');
  const secondary = liquidityLineStyle('secondary');
  const faded = liquidityLineStyle('faded');
  assert(
    !primary.strokeDasharray &&
      Boolean(secondary.strokeDasharray) &&
      Boolean(faded.strokeDasharray),
    'the liquidity levels use three different line styles'
  );
  assert(
    primary.strokeWidth > secondary.strokeWidth && secondary.strokeWidth >= faded.strokeWidth,
    'the nearer the target, the stronger the line'
  );
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) {
  console.error(`${failures} checks failed`);
  process.exit(1);
}
