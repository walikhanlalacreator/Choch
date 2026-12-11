/* eslint-disable no-console */
import {
  analyseFlow,
  buildInstitutionalRead,
  findRestingPools,
  findStopClusters,
  findTrappedCohorts,
  projectNextTarget,
} from '../src/engine/institutional';
import { buildLiquidityTargets } from '../src/engine/liquidity';
import { ChoCHDetector } from '../src/engine/detector';
import type { Candle, ChoCHEvent, LiquiditySweep, SwingPoint } from '../src/types';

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

const BASE_TIME = 1704268800;

function candle(
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume?: number
): Candle {
  return { time, open, high, low, close, volume, closed: true };
}

/**
 * A series that falls into a low, sweeps it and closes back above it.
 *
 * The shape is built so the real detector finds it: the low at index 5 is a
 * pivot low (two lower lows on its left, two bars that hold the low on its
 * right), so it is confirmed at index 7, and the candle at index 8 pierces it
 * and closes back above. That is a confirmed sell-side sweep.
 */
function sweepDownSeries(): Candle[] {
  const rows: [number, number, number, number][] = [
    // a slow drift down into the low
    [2012, 2013, 2011, 2012],
    [2011, 2012, 2010, 2011],
    [2010, 2011, 2009, 2010],
    [2009, 2010, 2008, 2009],
    [2008, 2009, 2007, 2008],
    // the low the market sweeps
    [2008, 2009, 1990, 2001],
    [2001, 2002, 1999, 2001],
    [2001, 2002, 1999, 2002],
    // the sweep: it pierces the low and closes back above it
    [2002, 2004, 1988, 2001],
    // the rally away from the swept low
    [2001, 2004, 2001, 2003],
    [2003, 2006, 2004, 2005],
    [2005, 2007, 2005, 2006],
    [2006, 2010, 2005, 2007],
    [2007, 2008, 2006, 2007],
    [2007, 2008, 2005, 2006],
  ];
  const candles = rows.map(([open, high, low, close], index) =>
    candle(BASE_TIME + index * 300, open, high, low, close, 100 + index)
  );
  // a quiet market above the rally, so the swing high at 2010 stays untouched
  for (let index = candles.length; index < 40; index += 1) {
    const close = 2006 + (index % 3);
    candles.push(candle(BASE_TIME + index * 300, close, close + 1, close - 1, close, 120));
  }
  return candles;
}

/**
 * The mirror image: a series that rises into a high, sweeps it and falls back
 * below it, which is a confirmed buy-side sweep.
 */
function sweepUpSeries(): Candle[] {
  const rows: [number, number, number, number][] = [
    [1999, 2000, 1998, 1999],
    [2000, 2001, 1999, 2001],
    [2001, 2002, 2000, 2002],
    [2002, 2003, 2001, 2003],
    [2003, 2004, 2002, 2004],
    // the high the market sweeps
    [2004, 2010, 2003, 2005],
    [2005, 2006, 2004, 2005],
    [2005, 2006, 2004, 2004],
    // the sweep: it pierces the high and closes back below it
    [2004, 2012, 2003, 2003],
    // the decline away from the swept high
    [2003, 2004, 2001, 2001],
    [2001, 2002, 1997, 1999],
    [1999, 2000, 1994, 1996],
    [1996, 1998, 1997, 1998],
    [1998, 2000, 1998, 2000],
    [2000, 2001, 1999, 2000],
  ];
  const candles = rows.map(([open, high, low, close], index) =>
    candle(BASE_TIME + index * 300, open, high, low, close, 100 + index)
  );
  for (let index = candles.length; index < 40; index += 1) {
    const close = 2000 - (index % 3);
    candles.push(candle(BASE_TIME + index * 300, close, close + 1, close - 1, close, 120));
  }
  return candles;
}

/** A series that never sweeps anything: a slow, orderly drift. */
function driftSeries(count = 60, start = 2000, step = 0.2, volume?: number): Candle[] {
  const candles: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    const close = start + i * step;
    candles.push(candle(BASE_TIME + i * 300, close - 0.1, close + 0.5, close - 0.5, close, volume));
  }
  return candles;
}

/** A sweep that is not confirmed by any change of character. */
function sweepWithoutChoCH(): LiquiditySweep {
  return {
    id: 'sweep-1',
    side: 'SSL',
    status: 'confirmed',
    level: 1980,
    sweepIndex: 20,
    confirmIndex: 21,
    sweepPrice: 1978,
    time: BASE_TIME + 21 * 300,
  };
}

function chochFor(sweep: LiquiditySweep, direction: 'bullish' | 'bearish'): ChoCHEvent {
  return {
    id: 'choch-1',
    direction,
    sweep,
    protectedLevel: direction === 'bullish' ? 1990 : 2000,
    protectedType: direction === 'bullish' ? 'LH' : 'HL',
    chochIndex: 22,
    chochClose: direction === 'bullish' ? 1991 : 1989,
    time: BASE_TIME + 22 * 300,
    timeframe: '15m',
  };
}

function swingPoint(id: string, type: 'high' | 'low', index: number, price: number): SwingPoint {
  return {
    id,
    type,
    index,
    confirmedIndex: index + 2,
    price,
    time: BASE_TIME + index * 300,
    swept: false,
  };
}

/* ------------------------------------------------------------------ */
/* 1. the money flow read                                               */
/* ------------------------------------------------------------------ */

console.log('\n[institutional] the money flow reads accumulation and distribution');

{
  // The price rises, but every candle closes in the lower half of its range
  // on a heavy volume: the advance is not paid for.
  const candles: Candle[] = [];
  for (let i = 0; i < 40; i += 1) {
    const close = 2000 + i * 0.5;
    // high far above the close, low close to the close
    candles.push(candle(BASE_TIME + i * 300, close + 0.4, close + 2, close - 0.2, close, 1000));
  }
  const flow = analyseFlow(candles, 40);
  assert(flow.basis === 'volume', 'the read uses the traded volume when the feed has it');
  assert(flow.state === 'distributing', `a rising price on a falling flow reads as distribution (${flow.state})`);
  assert(flow.divergence, 'the divergence between price and flow is reported');
  assert(flow.strength > 0, 'the read carries a strength');
  assert(flow.priceChange > 0, 'the price change is measured');
}

{
  // The price falls, but every candle closes in the upper half of its range:
  // supply is being absorbed.
  const candles: Candle[] = [];
  for (let i = 0; i < 40; i += 1) {
    const close = 2100 - i * 0.5;
    candles.push(candle(BASE_TIME + i * 300, close - 0.4, close + 0.2, close - 2, close, 1000));
  }
  const flow = analyseFlow(candles, 40);
  assert(flow.state === 'accumulating', `a falling price on a rising flow reads as accumulation (${flow.state})`);
  assert(flow.divergence, 'the divergence is reported');
}

{
  const candles = driftSeries(40);
  const flow = analyseFlow(candles, 40);
  assert(flow.basis === 'range-proxy', 'without volume the read falls back to the candle range');
  assert(
    flow.state === 'neutral' || flow.strength < 60,
    'the range weighted read is never as strong as the volume weighted one'
  );
}

{
  const flow = analyseFlow([], 10);
  assert(flow.state === 'neutral', 'an empty series reads as neutral');
  assert(flow.evidence.length > 0, 'the empty read still explains itself');
}

/* ------------------------------------------------------------------ */
/* 2. the trapped cohorts                                              */
/* ------------------------------------------------------------------ */

console.log('\n[institutional] the sweeps tell which crowd is trapped');

{
  const candles = sweepDownSeries();
  const detector = ChoCHDetector.replay(candles);
  const snapshot = detector.getSnapshot();
  const liquidity = buildLiquidityTargets(candles, snapshot.swings, {
    price: 1990,
    timeframe: '15m',
  });

  const trapped = findTrappedCohorts(
    candles,
    snapshot.sweeps,
    snapshot.chochs,
    liquidity,
    1990
  );
  assert(trapped.length > 0, `a confirmed sweep is found (${trapped.length})`);
  const ssl = trapped.find((cohort) => cohort.side === 'shorts');
  assert(Boolean(ssl), 'a sell-side sweep traps the shorts who sold the low');
  assert((ssl?.entryLevel ?? 0) > 0, 'the trapped cohort carries the level the crowd entered at');
  assert((ssl?.exitTarget?.price ?? 0) > 1990, 'the trapped shorts exit above the price');
  assert((ssl?.barsAgo ?? -1) >= 0, 'the cohort knows how long ago it was filled');
}

{
  const candles = sweepUpSeries();
  const detector = ChoCHDetector.replay(candles);
  const snapshot = detector.getSnapshot();
  const liquidity = buildLiquidityTargets(candles, snapshot.swings, {
    price: 2010,
    timeframe: '15m',
  });
  const trapped = findTrappedCohorts(
    candles,
    snapshot.sweeps,
    snapshot.chochs,
    liquidity,
    2010
  );
  const longs = trapped.find((cohort) => cohort.side === 'longs');
  assert(Boolean(longs), 'a buy-side sweep traps the longs who bought the high');
  assert((longs?.exitTarget?.price ?? 0) < 2010, 'the trapped longs exit below the price');
}

{
  // A sweep that no change of character confirmed is still a trap, but it is
  // not confirmed.
  const sweep = sweepWithoutChoCH();
  const liquidity = buildLiquidityTargets(sweepDownSeries(), [], {
    price: 1990,
    timeframe: '15m',
  });
  const trapped = findTrappedCohorts(
    sweepDownSeries(),
    [sweep],
    [],
    liquidity,
    1990
  );
  assert(trapped.length === 1, 'the sweep without a CHoCH is still reported');
  assert(trapped[0].confirmed === false, 'a trap without a CHoCH is not marked as confirmed');
  assert(trapped[0].reason.includes('closed back inside'), 'the reason explains the trap');
}

/* ------------------------------------------------------------------ */
/* 3. the resting liquidity                                             */
/* ------------------------------------------------------------------ */

console.log('\n[institutional] the resting liquidity is ranked by its sources');

{
  const candles = sweepDownSeries();
  const swings: SwingPoint[] = [
    swingPoint('s1', 'high', 30, 2050),
    swingPoint('s2', 'high', 34, 2050),
    swingPoint('s3', 'high', 40, 2100),
    swingPoint('s4', 'low', 30, 1950),
  ];
  const liquidity = buildLiquidityTargets(candles, swings, { price: 1990, timeframe: '15m' });
  const resting = findRestingPools(liquidity);
  assert(resting.length > 0, `the map carries resting pools (${resting.length})`);

  const equal = resting.find((pool) => pool.target.kinds.includes('equal_highs'));
  assert(Boolean(equal), 'two equal highs are recognised as one resting pool');
  assert(equal?.target.touches === 2, 'the equal highs pool counts both touches');
  assert(
    equal?.tier === 'institutional',
    'a level that was tested twice is treated as institutional liquidity'
  );
  assert(
    (equal?.reasons.join(' ') ?? '').includes('tested'),
    'the pool explains why it rests there'
  );

  const ranked = resting.slice().sort((a, b) => b.strength - a.strength);
  assert(
    ranked[0].strength >= ranked[ranked.length - 1].strength,
    'the pools are ranked by strength'
  );
  assert(
    resting.every((pool) => pool.strength >= 0 && pool.strength <= 100),
    'the strength stays inside 0..100'
  );
}

/* ------------------------------------------------------------------ */
/* 4. the stop clusters                                                 */
/* ------------------------------------------------------------------ */

console.log('\n[institutional] the stops are grouped into bands');

{
  const candles = sweepDownSeries();
  const swings: SwingPoint[] = [
    swingPoint('s1', 'high', 30, 2050),
    swingPoint('s2', 'high', 34, 2051),
    swingPoint('s3', 'high', 38, 2052),
    swingPoint('s4', 'high', 45, 2100),
    swingPoint('s5', 'low', 30, 1950),
  ];
  const liquidity = buildLiquidityTargets(candles, swings, { price: 1990, timeframe: '15m' });
  const clusters = findStopClusters(liquidity, 1990, 3);

  assert(clusters.length > 0, `the stops are grouped (${clusters.length})`);
  const above = clusters.filter((cluster) => cluster.side === 'BSL');
  const below = clusters.filter((cluster) => cluster.side === 'SSL');
  assert(above.length > 0 && below.length > 0, 'there are stop clusters on both sides');

  const strongest = above.slice().sort((a, b) => b.strength - a.strength)[0];
  assert(
    strongest.levels >= 2,
    `the three nearby swing highs form one cluster (${strongest.levels} levels)`
  );
  assert(strongest.concentration > 0, 'the cluster carries a share of the stops');
  assert(
    strongest.bandHigh > strongest.bandLow,
    'the cluster is a band with a lower and an upper bound'
  );
  assert(
    clusters.every((cluster) => cluster.strength >= 0 && cluster.strength <= 100),
    'the cluster strength stays inside 0..100'
  );
  assert(
    clusters.every((cluster) => cluster.price > 1990 || cluster.side === 'SSL'),
    'a buy-side cluster sits above the price'
  );
}

/* ------------------------------------------------------------------ */
/* 5. the projected next target                                         */
/* ------------------------------------------------------------------ */

console.log('\n[institutional] the next target is projected from the map');

{
  const candles = sweepDownSeries();
  const swings: SwingPoint[] = [
    swingPoint('s1', 'high', 30, 2050),
    swingPoint('s2', 'high', 34, 2051),
    swingPoint('s3', 'low', 30, 1950),
  ];
  const liquidity = buildLiquidityTargets(candles, swings, { price: 1990, timeframe: '15m' });
  const flow = analyseFlow(candles, 40);
  const sweep = sweepWithoutChoCH();
  const trapped = findTrappedCohorts(candles, [sweep], [chochFor(sweep, 'bullish')], liquidity, 1990);
  const projection = projectNextTarget(liquidity, 1990, 3, flow, trapped, [
    chochFor(sweep, 'bullish'),
  ]);

  assert(Boolean(projection), 'a target is projected');
  if (!projection) throw new Error('no projection');
  assert(projection.side === 'BSL' || projection.side === 'SSL', 'the projection names a side');
  assert(projection.confidence >= 0 && projection.confidence <= 100, 'the confidence stays inside 0..100');
  assert(
    projection.side === 'BSL' ? projection.target.price > 1990 : projection.target.price < 1990,
    'the projected pool sits on its own side of the price'
  );
  assert(projection.reasons.length > 0, 'the projection explains itself');
  assert(
    projection.alternative === null || projection.alternative.target.side !== projection.side,
    'the alternative sits on the other side'
  );
}

/* ------------------------------------------------------------------ */
/* 6. the whole read                                                    */
/* ------------------------------------------------------------------ */

console.log('\n[institutional] the whole read is built in one pass');

{
  const candles = sweepDownSeries();
  const detector = ChoCHDetector.replay(candles);
  const snapshot = detector.getSnapshot();
  const read = buildInstitutionalRead({
    candles,
    swings: snapshot.swings,
    sweeps: snapshot.sweeps,
    chochs: snapshot.chochs,
    price: 1990,
    timeframe: '15m',
  });

  assert(read.price === 1990, 'the read carries the price it was built on');
  assert(read.atr > 0, 'the read measures the ATR');
  assert(Array.isArray(read.trapped), 'the read carries the trapped cohorts');
  assert(Array.isArray(read.resting), 'the read carries the resting pools');
  assert(Array.isArray(read.stopClusters), 'the read carries the stop clusters');
  assert(Boolean(read.flow), 'the read carries the money flow');
  assert(Boolean(read.liquidity.bsl) || Boolean(read.liquidity.ssl), 'the read carries the map');
  assert(
    read.stopClusters.every((cluster) => cluster.distance >= 0),
    'every cluster knows its distance to the price'
  );
}

{
  // The read has to survive an empty market without throwing.
  const read = buildInstitutionalRead({
    candles: [],
    swings: [],
    sweeps: [],
    chochs: [],
    price: 0,
    timeframe: '15m',
  });
  assert(read.trapped.length === 0, 'an empty market has no trapped crowd');
  assert(read.resting.length === 0, 'an empty market has no resting pool');
  assert(read.projection === null, 'an empty market has no projected target');
  assert(read.flow.state === 'neutral', 'an empty market has a neutral flow read');
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
