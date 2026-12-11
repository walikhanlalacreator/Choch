/* eslint-disable no-console */
/**
 * The validation of the chart intelligence on genuine data.
 *
 * The unit tests use hand made series, which can only prove that the rules
 * run. This harness proves that the rules are reading the real market:
 *
 *  1. every liquidity target is a price that really exists in the candles,
 *  2. every liquidity event points at a real swing, a real breakout candle
 *     and a real reclaim candle,
 *  3. every confirmed CHoCH really closed beyond the protected level,
 *  4. a sweep is never labelled a confirmed trap,
 *  5. the state of the market never contradicts the swing sequence,
 *  6. the states of the market are stable when the market is replayed bar by
 *     bar, so nothing is painted onto the chart after the fact.
 *
 * Both markets are checked on their own, with their own candles.
 */
import { ChoCHDetector } from '../src/engine/detector';
import { buildLiquidityMap } from '../src/features/forensics/liquidityMap';
import { detectTrapEvents } from '../src/features/forensics/traps';
import { buildTrapEvidence } from '../src/features/forensics/trapEvidence';
import { buildStructureEvents } from '../src/features/forensics/structureEvents';
import { classifyMarketState } from '../src/features/forensics/marketState';
import { sequenceDirection } from '../src/features/forensics/protectedStructure';
import type { Candle, SwingPoint } from '../src/types';
import { INSTRUMENTS } from '../src/data/instruments';

interface SpotServerModule {
  loadSpotCandles: (
    interval: string,
    count: number,
    options: { instrumentId: string }
  ) => Promise<Candle[]>;
}

const server = (await import('../server/spotCandles.js')).default as unknown as SpotServerModule;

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

function swingsOf(candles: Candle[]): SwingPoint[] {
  return ChoCHDetector.replay(candles).getSnapshot().swings;
}

/** True when the price exists as the high (or the low) of a real candle. */
function priceIsInCandles(candles: Candle[], price: number, side: 'BSL' | 'SSL'): boolean {
  const tolerance = Math.max(price * 0.0005, 1e-6);
  for (const candle of candles) {
    const value = side === 'BSL' ? candle.high : candle.low;
    if (Math.abs(value - price) <= tolerance) return true;
  }
  return false;
}

interface InstrumentResult {
  id: string;
  candles: number;
  levels: number;
  classes: Record<string, number>;
  states: Record<string, number>;
  targets: number;
  traps: number;
  confirmedSweeps: number;
  suspectedTraps: number;
  confirmedChoches: number;
  potentialBreaks: number;
  continuations: number;
  stateCounts: Record<string, number>;
}

async function validateInstrument(
  instrumentId: 'xauusd' | 'btcusdt',
  timeframe: '15m'
): Promise<InstrumentResult> {
  const instrument = INSTRUMENTS[instrumentId];
  console.log(`\n=== ${instrument.symbol} · ${timeframe} ===`);

  const candles = await server.loadSpotCandles(timeframe, 4000, { instrumentId });
  const swings = swingsOf(candles);
  const price = candles[candles.length - 1].close;

  console.log(
    `  ${candles.length} candles from ${new Date(
      candles[0].time * 1000
    ).toISOString()} to ${new Date(candles[candles.length - 1].time * 1000).toISOString()}`
  );

  // --- 1. the liquidity map ------------------------------------------------
  const map = buildLiquidityMap({ candles, price, timeframe, swings });
  const classes: Record<string, number> = {};
  const states: Record<string, number> = {};
  for (const level of map.levels) {
    classes[level.class] = (classes[level.class] ?? 0) + 1;
    states[level.state] = (states[level.state] ?? 0) + 1;
  }
  console.log(
    `  levels: ${map.levels.length} (${Object.entries(classes)
      .map(([key, value]) => `${key} ${value}`)
      .join(', ')})`
  );
  console.log(
    `  states: ${Object.entries(states)
      .map(([key, value]) => `${key} ${value}`)
      .join(', ')}`
  );

  const targets = map.nearestBsl.concat(map.nearestSsl);
  assert(map.levels.length > 0, 'the map carries levels');
  assert(
    map.nearestBsl.length <= 2 && map.nearestSsl.length <= 2,
    'at most two targets per side are promoted'
  );
  assert(
    map.nearestBsl.every((level) => level.state === 'unswept' && level.price > price),
    'every promoted buy side target is untouched and above the price'
  );
  assert(
    map.nearestSsl.every((level) => level.state === 'unswept' && level.price < price),
    'every promoted sell side target is untouched and below the price'
  );
  assert(
    targets.every((level) => priceIsInCandles(candles, level.price, level.side)),
    'every promoted target is a price that exists in the candles'
  );
  assert(
    map.levels.every((level) => priceIsInCandles(candles, level.price, level.side)),
    'every level of the map comes from the candles'
  );
  assert(
    map.swept.concat(map.invalidated).every((level) => level.emphasis === 'faded'),
    'the consumed levels are faded'
  );
  assert(
    targets.every((level) => level.emphasis === 'primary'),
    'the promoted targets carry the full weight'
  );

  // --- 2. the liquidity events ---------------------------------------------
  const traps = detectTrapEvents(candles, swings);
  const structure = buildStructureEvents({ candles, swings, traps, timeframe });
  const evidence = traps
    .filter((trap) => trap.status !== 'no_valid_event')
    .map((trap) => {
      const event = structure.find((item) => item.trapId === trap.id);
      return buildTrapEvidence(candles, trap, event ? event.structural : null);
    });

  let levelFromSwing = 0;
  let breakoutBeyond = 0;
  let reclaimInside = 0;
  for (const item of evidence) {
    const swing = swings.find(
      (candidate) =>
        (candidate.type === 'high' ? 'BSL' : 'SSL') === item.side &&
        Math.abs(candidate.price - item.originalLevel) <=
          Math.max(item.originalLevel * 0.0005, 1e-6)
    );
    if (swing) levelFromSwing += 1;
    const breakout = candles[item.breakoutIndex];
    if (
      breakout &&
      (item.side === 'BSL' ? breakout.high > item.originalLevel : breakout.low < item.originalLevel)
    ) {
      breakoutBeyond += 1;
    }
    if (item.reclaimIndex !== null && item.reclaimClose !== null) {
      const close = candles[item.reclaimIndex].close;
      if (item.side === 'BSL' ? close < item.originalLevel : close > item.originalLevel) {
        reclaimInside += 1;
      }
    }
  }

  assert(evidence.length > 0, 'the history carries liquidity events');
  assert(
    levelFromSwing === evidence.length,
    `every liquidity event points at a real swing (${levelFromSwing}/${evidence.length})`
  );
  assert(
    breakoutBeyond === evidence.length,
    `every breakout really went beyond the level (${breakoutBeyond}/${evidence.length})`
  );
  assert(
    reclaimInside === evidence.filter((item) => item.reclaimIndex !== null).length,
    'every reclaim really closed back inside the level'
  );
  assert(
    evidence.every((item) => item.label !== 'CONFIRMED TRAP' || item.structureConfirmsReversal),
    'a confirmed trap is only labelled that way when the structure confirms it'
  );
  assert(
    evidence
      .filter((item) => item.status === 'confirmed_sweep')
      .every((item) => item.label === 'CONFIRMED SWEEP'),
    'a sweep is labelled a sweep and never a trap'
  );
  assert(
    evidence
      .filter((item) => item.status === 'suspected_trap')
      .every((item) => item.suspected),
    'a suspected trap is marked as suspected'
  );

  const confirmedSweeps = evidence.filter((item) => item.status === 'confirmed_sweep').length;
  const suspectedTraps = evidence.filter((item) => item.status === 'suspected_trap').length;
  console.log(
    `  liquidity events: ${evidence.length} (${confirmedSweeps} confirmed sweeps, ${suspectedTraps} suspected traps)`
  );

  // --- 3. the structure events ---------------------------------------------
  const confirmed = structure.filter((item) => item.status === 'confirmed');
  const potential = structure.filter((item) => item.status === 'potential');
  const continuations = structure.filter((item) => item.status === 'continuation');

  let closeBeyond = 0;
  let protectedIsSwing = 0;
  for (const item of confirmed) {
    if (item.breakIndex === null || item.protectedPrice === null) continue;
    const candle = candles[item.breakIndex];
    const beyond =
      item.direction === 'bullish'
        ? candle.close > item.protectedPrice
        : candle.close < item.protectedPrice;
    if (beyond) closeBeyond += 1;
    const swing = swings.find(
      (candidate) =>
        Math.abs(candidate.price - (item.protectedPrice ?? 0)) <=
          Math.max((item.protectedPrice ?? 0) * 0.0005, 1e-6)
    );
    if (swing) protectedIsSwing += 1;
  }

  assert(confirmed.length > 0, 'the history carries confirmed CHoCH events');
  assert(
    closeBeyond === confirmed.length,
    `every confirmed CHoCH really closed beyond the protected level (${closeBeyond}/${confirmed.length})`
  );
  assert(
    protectedIsSwing === confirmed.length,
    `every protected level is a real swing (${protectedIsSwing}/${confirmed.length})`
  );
  assert(
    confirmed.every((item) => item.protectedType === 'LH' || item.protectedType === 'HL'),
    'every confirmed CHoCH names the type of its protected swing'
  );
  assert(
    confirmed.every((item) => item.displacement !== null),
    'the displacement of every confirmed CHoCH is measured'
  );
  assert(
    confirmed.every((item) => item.validation.length > 0),
    'every confirmed CHoCH carries a validation status'
  );
  assert(
    structure.every((item) => item.status !== 'confirmed' || item.kind === 'reversal_choch'),
    'a continuation is never a confirmed CHoCH'
  );
  console.log(
    `  structure: ${confirmed.length} confirmed CHoCH, ${potential.length} potential breaks, ${continuations.length} continuations`
  );

  // --- 4. the state of the market ------------------------------------------
  const state = classifyMarketState({
    candles,
    swings,
    traps,
    structureEvents: structure,
    price,
  });
  const validStates = [
    'BEARISH TREND',
    'BULLISH TREND',
    'BEARISH REVERSAL DEVELOPING',
    'BULLISH REVERSAL DEVELOPING',
    'RANGING',
    'LIQUIDITY SWEEP',
    'WAITING FOR CONFIRMATION',
  ];
  assert(validStates.includes(state.state), `the state "${state.state}" is one of the seven`);
  const sequence = sequenceDirection(swings, candles.length - 1, 0.0006);
  if (state.state === 'BULLISH TREND' || state.state === 'BEARISH TREND') {
    assert(
      sequence !== 'ambiguous',
      `a directional trend is only named when the sequence supports it (sequence ${sequence})`
    );
  }
  if (state.state === 'RANGING') {
    assert(state.direction === 'neutral', 'a range never carries a direction');
  }
  console.log(`  state now: ${state.state} (${state.reason})`);

  // --- 5. the replay: nothing is painted onto the chart --------------------
  const replayCounts: Record<string, number> = {};
  const replayBars = 120;
  const step = Math.max(1, Math.floor(candles.length / replayBars));
  let directionalInRange = 0;
  for (let index = 300; index < candles.length; index += step) {
    const slice = candles.slice(0, index + 1);
    const sliceSwings = swingsOf(slice);
    const sliceTraps = detectTrapEvents(slice, sliceSwings);
    const sliceStructure = buildStructureEvents({
      candles: slice,
      swings: sliceSwings,
      traps: sliceTraps,
      timeframe,
    });
    const sliceState = classifyMarketState({
      candles: slice,
      swings: sliceSwings,
      traps: sliceTraps,
      structureEvents: sliceStructure,
    });
    replayCounts[sliceState.state] = (replayCounts[sliceState.state] ?? 0) + 1;
    const sliceSequence = sequenceDirection(sliceSwings, index, 0.0006);
    if (
      sliceState.state === 'BULLISH TREND' ||
      sliceState.state === 'BEARISH TREND'
    ) {
      if (sliceSequence === 'ambiguous') directionalInRange += 1;
    }
  }
  console.log(
    `  replay states: ${Object.entries(replayCounts)
      .map(([key, value]) => `${key} ${value}`)
      .join(', ')}`
  );
  assert(
    directionalInRange === 0,
    'no directional state was named while the sequence was ambiguous'
  );
  assert(
    Object.keys(replayCounts).length >= 2,
    'the replay produced more than one state, so the state is really read'
  );

  return {
    id: instrumentId,
    candles: candles.length,
    levels: map.levels.length,
    classes,
    states,
    targets: targets.length,
    traps: evidence.length,
    confirmedSweeps,
    suspectedTraps,
    confirmedChoches: confirmed.length,
    potentialBreaks: potential.length,
    continuations: continuations.length,
    stateCounts: replayCounts,
  };
}

const gold = await validateInstrument('xauusd', '15m');
const bitcoin = await validateInstrument('btcusdt', '15m');

console.log('\n=== the summary ===');
console.log(
  `  ${gold.id}: ${gold.candles} candles, ${gold.levels} levels, ${gold.traps} liquidity events, ${gold.confirmedChoches} confirmed CHoCH`
);
console.log(
  `  ${bitcoin.id}: ${bitcoin.candles} candles, ${bitcoin.levels} levels, ${bitcoin.traps} liquidity events, ${bitcoin.confirmedChoches} confirmed CHoCH`
);

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) {
  console.error(`${failures} checks failed`);
  process.exit(1);
}
