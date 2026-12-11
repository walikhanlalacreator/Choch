/* eslint-disable no-console */
import { evaluateSetup, type SetupInput } from '../src/engine/setupSignal';
import { buildLiquidityTargets, pickTradeTargets } from '../src/engine/liquidity';
import { findFairValueGaps, gapHeight, openGapsInLeg } from '../src/engine/fvg';
import {
  calculatePositionSize,
  DEFAULT_RISK_SETTINGS,
  zoneMidpoint,
  volatilityState,
} from '../src/engine/risk';
import { SignalGate, mergeSignals } from '../src/engine/signalGate';
import { runSetupBacktest } from '../src/engine/setupBacktest';
import type { MtfState } from '../src/engine/mtf';
import type { ActiveSetup, Candle, ChoCHEvent, LiquiditySweep, SwingPoint } from '../src/types';

let failures = 0;
let checks = 0;

function assert(condition: boolean, message: string): void {
  checks += 1;
  if (!condition) {
    failures += 1;
    console.error(`  FAIL: ${message}`);
  } else {
    console.log(`  ok: ${message}`);
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/** 2024-01-03 08:00 UTC - the whole series stays inside one session. */
const BASE_TIME = 1704268800;

function candle(time: number, open: number, high: number, low: number, close: number): Candle {
  return { time, open, high, low, close, closed: true };
}

function flatSeries(count: number, base: number, range: number, startTime = BASE_TIME): Candle[] {
  const candles: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    const centre = base + (i % 2 === 0 ? 0 : 0.2);
    candles.push(
      candle(
        startTime + i * 300,
        centre - 0.2,
        centre + range / 2,
        centre - range / 2,
        centre + (i % 2 === 0 ? 0.1 : -0.1)
      )
    );
  }
  return candles;
}

function mtf(trend: 'bullish' | 'bearish' | 'range'): MtfState {
  return {
    frames: [
      {
        timeframe: '4H',
        role: 'Major direction',
        trend,
        lastSwingHigh: null,
        lastSwingLow: null,
        ready: true,
      },
      {
        timeframe: '1H',
        role: 'Structure confirmation',
        trend: 'range',
        lastSwingHigh: null,
        lastSwingLow: null,
        ready: false,
      },
      {
        timeframe: '15m',
        role: 'Sweep context',
        trend: 'range',
        lastSwingHigh: null,
        lastSwingLow: null,
        ready: false,
      },
      {
        timeframe: '5m',
        role: 'CHoCH confirmation / execution',
        trend: 'range',
        lastSwingHigh: null,
        lastSwingLow: null,
        ready: false,
      },
    ],
    complete: false,
    majorBias: trend,
  };
}

function swing(id: string, type: 'high' | 'low', index: number, price: number): SwingPoint {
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
/* the scenarios                                                       */
/* ------------------------------------------------------------------ */

/**
 * A bullish scenario: sell side liquidity is swept below the protected lower
 * high, the market then closes above that lower high (bullish CHoCH) and
 * retraces into the continuation zone of the impulse leg.
 */
function bullishScenario(): {
  candles: Candle[];
  swings: SwingPoint[];
  sweeps: LiquiditySweep[];
  chochs: ChoCHEvent[];
} {
  const candles = flatSeries(50, 2000, 1.2);
  candles.push(
    candle(BASE_TIME + 50 * 300, 2000.5, 2001.0, 1998.0, 1999.2),
    candle(BASE_TIME + 51 * 300, 1999.2, 2000.6, 1998.8, 2000.3),
    candle(BASE_TIME + 52 * 300, 2000.3, 2001.6, 2000.0, 2001.0),
    candle(BASE_TIME + 53 * 300, 2001.0, 2002.6, 2000.4, 2002.4),
    candle(BASE_TIME + 54 * 300, 2002.4, 2003.0, 2001.5, 2002.8),
    candle(BASE_TIME + 55 * 300, 2002.8, 2006.0, 2002.5, 2005.8),
    candle(BASE_TIME + 56 * 300, 2005.5, 2005.8, 2003.5, 2004.0),
    candle(BASE_TIME + 57 * 300, 2004.0, 2004.5, 2002.8, 2003.2),
    candle(BASE_TIME + 58 * 300, 2003.2, 2003.9, 2002.6, 2003.4),
    candle(BASE_TIME + 59 * 300, 2003.4, 2004.2, 2003.0, 2003.5)
  );

  const sweep: LiquiditySweep = {
    id: 'sweep-bull',
    side: 'SSL',
    status: 'confirmed',
    level: 1999,
    sweepIndex: 50,
    confirmIndex: 51,
    sweepPrice: 1998,
    time: BASE_TIME + 50 * 300,
  };

  const choch: ChoCHEvent = {
    id: 'choch-bull',
    direction: 'bullish',
    sweep,
    protectedLevel: 2000,
    protectedType: 'LH',
    chochIndex: 55,
    chochClose: 2005.8,
    time: BASE_TIME + 55 * 300,
    timeframe: '15m',
  };

  const swings: SwingPoint[] = [
    swing('sw-bsl-1', 'high', 30, 2015),
    swing('sw-bsl-2', 'high', 20, 2025),
    swing('sw-ssl-1', 'low', 30, 1990),
  ];

  return { candles, swings, sweeps: [sweep], chochs: [choch] };
}

/**
 * The mirror image: a higher low is protected, buy side liquidity above it is
 * swept, the market then closes below the higher low (bearish CHoCH) and
 * retraces into the continuation zone of the impulse leg.
 */
function bearishScenario(): {
  candles: Candle[];
  swings: SwingPoint[];
  sweeps: LiquiditySweep[];
  chochs: ChoCHEvent[];
} {
  const candles = flatSeries(30, 2005, 4);
  candles.push(
    candle(BASE_TIME + 30 * 300, 2006, 2007, 2003, 2004.5),
    candle(BASE_TIME + 31 * 300, 2004.5, 2005, 2001, 2001.5),
    candle(BASE_TIME + 32 * 300, 2001.5, 2002, 1997, 1998.5),
    candle(BASE_TIME + 33 * 300, 1998.5, 2003, 1998, 2002.5),
    candle(BASE_TIME + 34 * 300, 2002.5, 2007.5, 2002, 2006.5),
    candle(BASE_TIME + 35 * 300, 2006.5, 2008, 2006, 2007.6),
    candle(BASE_TIME + 36 * 300, 2007.6, 2008, 2004, 2004.5),
    candle(BASE_TIME + 37 * 300, 2004.5, 2005, 2001, 2001.5),
    candle(BASE_TIME + 38 * 300, 2001.5, 2002, 1998, 1998.5),
    candle(BASE_TIME + 39 * 300, 1998.5, 1999, 1996, 1996.5),
    candle(BASE_TIME + 40 * 300, 1996.5, 1997, 1990, 1990.2),
    candle(BASE_TIME + 41 * 300, 1990.2, 1994, 1990, 1993.8),
    candle(BASE_TIME + 42 * 300, 1993.8, 1995, 1993, 1993.2),
    candle(BASE_TIME + 43 * 300, 1993.2, 1994, 1992.6, 1992.8),
    candle(BASE_TIME + 44 * 300, 1992.8, 1993.6, 1992.4, 1994.0)
  );

  const sweep: LiquiditySweep = {
    id: 'sweep-bear',
    side: 'BSL',
    status: 'confirmed',
    level: 2007.5,
    sweepIndex: 35,
    confirmIndex: 36,
    sweepPrice: 2008,
    time: BASE_TIME + 35 * 300,
  };

  const choch: ChoCHEvent = {
    id: 'choch-bear',
    direction: 'bearish',
    sweep,
    protectedLevel: 1998,
    protectedType: 'HL',
    chochIndex: 40,
    chochClose: 1990,
    time: BASE_TIME + 40 * 300,
    timeframe: '15m',
  };

  const swings: SwingPoint[] = [swing('sw-ssl-1', 'low', 30, 1970)];

  return { candles, swings, sweeps: [sweep], chochs: [choch] };
}

function setupInput(
  scenario: ReturnType<typeof bullishScenario>,
  overrides: Partial<SetupInput> = {}
): SetupInput {
  const last = scenario.candles[scenario.candles.length - 1];
  return {
    candles: scenario.candles,
    swings: scenario.swings,
    sweeps: scenario.sweeps,
    chochs: scenario.chochs,
    timeframe: '15m',
    executionTimeframe: '5m',
    price: last.close,
    spread: 0.1,
    slippage: 0.1,
    mtf: mtf('bullish'),
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* 1. bullish sweep -> CHoCH -> BUY                                     */
/* ------------------------------------------------------------------ */
function testBullishBuy(): void {
  console.log('\n[bullish] sweep -> CHoCH -> BUY');
  const scenario = bullishScenario();
  const result = evaluateSetup(setupInput(scenario));

  assert(result.action === 'BUY', `the engine returns BUY (got ${result.action})`);
  assert(result.direction === 'bullish', 'the direction is bullish');
  assert(result.quality !== 'weak', `the quality is not weak (${result.quality})`);
  assert(result.score >= 70, `the score is at least 70 (got ${result.score})`);
  assert(result.score <= 100, 'the score never exceeds 100');
  assert(result.entryLow > 0 && result.entryHigh >= result.entryLow, 'the entry zone is valid');
  assert(
    result.stopLoss < result.entryLow,
    `the stop sits below the entry (${result.stopLoss} < ${result.entryLow})`
  );
  assert(
    result.invalidation >= result.stopLoss,
    'the stop sits beyond the invalidation level'
  );
  assert(result.tp1 !== null, 'a first target was found');
  assert(
    result.tp1 !== null && result.tp1.price > result.entryHigh,
    'the first target sits above the entry'
  );
  assert(result.riskReward > 1.5, `the net reward to risk is above 1.5 (${result.riskReward})`);
  assert(
    result.riskReward < result.grossRiskReward,
    'the net reward to risk is lower than the gross one'
  );
  assert(result.reasons.length === 0, 'a valid setup has no blocking reasons');
  assert(result.sweep !== null && result.choch !== null, 'the sweep and the CHoCH are attached');
  assert(result.atr > 0, 'the ATR was measured');
}

/* ------------------------------------------------------------------ */
/* 2. bearish sweep -> CHoCH -> SELL                                    */
/* ------------------------------------------------------------------ */
function testBearishSell(): void {
  console.log('\n[bearish] sweep -> CHoCH -> SELL');
  const scenario = bearishScenario();
  const result = evaluateSetup(
    setupInput(scenario, { mtf: mtf('bearish'), price: scenario.candles[44].close })
  );

  assert(result.action === 'SELL', `the engine returns SELL (got ${result.action})`);
  assert(result.direction === 'bearish', 'the direction is bearish');
  assert(
    result.stopLoss > result.entryHigh,
    `the stop sits above the entry (${result.stopLoss} > ${result.entryHigh})`
  );
  assert(result.tp1 !== null && result.tp1.price < result.entryLow, 'the target sits below');
  assert(result.riskReward > 1.5, `the net reward to risk is above 1.5 (${result.riskReward})`);
  assert(result.score >= 70, `the score is at least 70 (got ${result.score})`);
}

/* ------------------------------------------------------------------ */
/* 3. a sweep without a CHoCH                                          */
/* ------------------------------------------------------------------ */
function testSweepWithoutChoCH(): void {
  console.log('\n[no choch] a sweep that has not produced a CHoCH yet');
  const scenario = bullishScenario();
  const result = evaluateSetup(setupInput(scenario, { chochs: [] }));

  assert(result.action === 'WAIT', `the engine waits (got ${result.action})`);
  assert(
    result.reasons.some((reason) => reason.includes('CHoCH')),
    'the reason mentions the missing CHoCH'
  );
  assert(
    result.breakdown.sweep > 0,
    'the confirmed sweep is scored even while the CHoCH is missing'
  );
  assert(result.score > 0, 'the partial score is reported while waiting');
  assert(result.breakdown.choch === 0, 'no CHoCH means no CHoCH score');
}

/* ------------------------------------------------------------------ */
/* 4. a CHoCH without a matching sweep                                 */
/* ------------------------------------------------------------------ */
function testChoCHWithoutSweep(): void {
  console.log('\n[no sweep] a CHoCH without a confirmed sweep');
  const scenario = bullishScenario();
  const result = evaluateSetup(setupInput(scenario, { sweeps: [] }));

  assert(result.action === 'NO TRADE', `the engine refuses to trade (got ${result.action})`);
  assert(
    result.reasons.some((reason) => reason.includes('sweep')),
    'the reason mentions the missing sweep'
  );

  const mismatched = evaluateSetup(
    setupInput(scenario, {
      chochs: [{ ...scenario.chochs[0], id: 'other', sweep: { ...scenario.sweeps[0], id: 'x' } }],
    })
  );
  assert(
    mismatched.action === 'WAIT',
    `a CHoCH on an unknown sweep is not accepted (got ${mismatched.action})`
  );
  assert(
    mismatched.reasons.some((reason) => reason.includes('not produced a CHoCH')),
    'the reason mentions the missing CHoCH on the sweep'
  );
}

/* ------------------------------------------------------------------ */
/* 5. an opposing higher timeframe                                      */
/* ------------------------------------------------------------------ */
function testOpposingHigherTimeframe(): void {
  console.log('\n[htf] the higher timeframe opposes the setup');
  const scenario = bullishScenario();
  const result = evaluateSetup(setupInput(scenario, { mtf: mtf('bearish') }));

  assert(result.action === 'WAIT', `the engine waits (got ${result.action})`);
  assert(
    result.reasons.some((reason) => reason.toLowerCase().includes('higher timeframe')),
    'the reason mentions the higher timeframe'
  );
}

/* ------------------------------------------------------------------ */
/* 6. multiple liquidity targets                                       */
/* ------------------------------------------------------------------ */
function testMultipleTargets(): void {
  console.log('\n[liquidity] multiple targets above the price');
  const scenario = bullishScenario();
  const result = evaluateSetup(setupInput(scenario));

  assert(result.liquidity.bsl.length >= 2, 'at least two pools sit above the price');
  assert(result.liquidity.nearestBsl !== null, 'the nearest pool above is known');
  assert(result.liquidity.nearestSsl !== null, 'the nearest pool below is known');
  assert(result.tp2 !== null, 'a second target was picked');
  assert(
    result.tp1 !== null && result.tp2 !== null && result.tp2.price > result.tp1.price,
    'the second target sits beyond the first one'
  );

  const picked = pickTradeTargets(result.liquidity, 'bullish');
  assert(picked.tp1 !== null, 'the bullish pick has a first target');
  assert(
    picked.tp1 !== null &&
      result.liquidity.bsl.every((target) => target.price >= picked.tp1!.price),
    'the first target is the closest pool'
  );
}

/* ------------------------------------------------------------------ */
/* 7. the target was already reached                                    */
/* ------------------------------------------------------------------ */
function testTargetAlreadyReached(): void {
  console.log('\n[late] the liquidity target has already been reached');
  const scenario = bullishScenario();
  const candles = [...scenario.candles];
  candles.push(candle(BASE_TIME + 60 * 300, 2003.5, 2016, 2003.4, 2005));
  const result = evaluateSetup(setupInput({ ...scenario, candles }, { price: 2005 }));

  assert(result.action === 'NO TRADE', `the engine refuses to trade (got ${result.action})`);
  assert(
    result.reasons.some((reason) => reason.includes('already reached')),
    'the reason mentions the reached target'
  );
}

/* ------------------------------------------------------------------ */
/* 8. a poor reward to risk                                             */
/* ------------------------------------------------------------------ */
function testPoorRiskReward(): void {
  console.log('\n[rr] the target is too close for the risk');
  const scenario = bullishScenario();
  const swings = [swing('sw-close', 'high', 30, 2006.5)];
  const result = evaluateSetup(setupInput({ ...scenario, swings }));

  assert(result.action === 'NO TRADE', `the engine refuses to trade (got ${result.action})`);
  assert(
    result.reasons.some((reason) => reason.includes('reward to risk')),
    'the reason mentions the reward to risk'
  );
}

/* ------------------------------------------------------------------ */
/* 9. an excessive spread                                               */
/* ------------------------------------------------------------------ */
function testExcessiveSpread(): void {
  console.log('\n[spread] the spread is too wide');
  const scenario = bullishScenario();
  const result = evaluateSetup(setupInput(scenario, { spread: 2.5 }));

  assert(result.action === 'NO TRADE', `the engine refuses to trade (got ${result.action})`);
  assert(
    result.reasons.some((reason) => reason.includes('spread')),
    'the reason mentions the spread'
  );
}

/* ------------------------------------------------------------------ */
/* 10. a volatility spike                                               */
/* ------------------------------------------------------------------ */
function testVolatilitySpike(): void {
  console.log('\n[volatility] the market is in a volatility spike');
  const scenario = bullishScenario();
  const candles = [...scenario.candles];
  candles.push(candle(BASE_TIME + 60 * 300, 2003.5, 2010, 2003.0, 2009));
  const result = evaluateSetup(
    setupInput({ ...scenario, candles }, { price: 2009, config: { maxVolatilityRatio: 1.05 } })
  );

  assert(result.action === 'NO TRADE', `the engine refuses to trade (got ${result.action})`);
  assert(
    result.reasons.some((reason) => reason.toLowerCase().includes('volatility')),
    'the reason mentions the volatility'
  );
}

/* ------------------------------------------------------------------ */
/* 11. the setup was invalidated                                        */
/* ------------------------------------------------------------------ */
function testInvalidatedSetup(): void {
  console.log('\n[invalid] the structure broke back down');
  const scenario = bullishScenario();
  const candles = [...scenario.candles];
  candles.push(candle(BASE_TIME + 60 * 300, 2003.5, 2004.0, 1990, 1991));
  const result = evaluateSetup(setupInput({ ...scenario, candles }, { price: 1991 }));

  assert(result.action === 'NO TRADE', `the engine refuses to trade (got ${result.action})`);
  assert(
    result.reasons.some((reason) => reason.includes('invalidated')),
    'the reason mentions the invalidation'
  );
  assert(
    result.breakdown.sweep > 0 && result.breakdown.choch > 0,
    'an invalidated setup still reports what it scored'
  );
}

/* ------------------------------------------------------------------ */
/* 12. the setup is too old                                             */
/* ------------------------------------------------------------------ */
function testStaleSetup(): void {
  console.log('\n[stale] the CHoCH is too old to act on');
  const scenario = bullishScenario();
  const result = evaluateSetup(setupInput(scenario, { config: { maxSetupAgeBars: 2 } }));

  assert(result.action === 'NO TRADE', `the engine refuses to trade (got ${result.action})`);
  assert(
    result.reasons.some((reason) => reason.includes('candles old')),
    'the reason mentions the age of the setup'
  );
  assert(
    result.breakdown.sweep > 0 && result.breakdown.choch > 0,
    'a stale setup still reports what it scored'
  );
  assert(result.score > 0, 'the stale setup has a non zero partial score');
}

/* ------------------------------------------------------------------ */
/* 13. duplicate publishing and notification                             */
/* ------------------------------------------------------------------ */
function testDuplicatePublishing(): void {
  console.log('\n[dedupe] a setup is published exactly once');
  const scenario = bullishScenario();
  const result = evaluateSetup(setupInput(scenario));
  assert(result.action === 'BUY', 'the scenario produces a BUY');

  const id = `setup|${result.timeframe}|${result.direction}|${result.choch?.id ?? result.id}`;
  const gate = new SignalGate();

  assert(gate.consume(id), 'the first publish is accepted');
  assert(!gate.consume(id), 'the second publish is rejected');
  assert(!gate.isNew(id), 'the id is known after the first publish');

  const log = mergeSignals([{ id } as { id: string }], [{ id } as { id: string }], 80);
  assert(log.length === 1, 'the setup log keeps a single entry');
}

/* ------------------------------------------------------------------ */
/* 14. missing or delayed live data                                     */
/* ------------------------------------------------------------------ */
function testMissingData(): void {
  console.log('\n[data] missing and delayed live data');
  const empty = evaluateSetup({
    candles: [],
    swings: [],
    sweeps: [],
    chochs: [],
    timeframe: '15m',
    executionTimeframe: '5m',
    price: null,
    spread: null,
    mtf: mtf('bullish'),
  });
  assert(empty.action === 'NO TRADE', 'no candles means no trade');
  assert(empty.reasons.length > 0, 'the reason is reported');

  const scenario = bullishScenario();
  const noQuote = evaluateSetup(setupInput(scenario, { spread: null }));
  assert(
    noQuote.warnings.some((warning) => warning.includes('quote')),
    'the missing quote is surfaced as a warning'
  );
  assert(
    noQuote.action === 'BUY' || noQuote.action === 'WAIT',
    `a missing quote never forces a NO TRADE (got ${noQuote.action})`
  );
}

/* ------------------------------------------------------------------ */
/* 15. fair value gaps                                                  */
/* ------------------------------------------------------------------ */
function testFairValueGaps(): void {
  console.log('\n[fvg] three candle fair value gaps');
  const candles = [
    candle(BASE_TIME, 100, 101, 99, 100),
    candle(BASE_TIME + 300, 100, 105, 100, 104),
    candle(BASE_TIME + 600, 104, 108, 103, 107),
  ];
  const gaps = findFairValueGaps(candles);
  assert(gaps.length === 1, `a bullish gap was found (got ${gaps.length})`);
  assert(gaps[0]?.direction === 'bullish', 'the gap is bullish');
  assert(gaps[0]?.bottom === 101, 'the bottom of the gap is the high of the left candle');
  assert(gaps[0]?.top === 103, 'the top of the gap is the low of the right candle');
  assert(gapHeight(gaps[0]) === 2, 'the height of the gap is correct');

  const bearish = [
    candle(BASE_TIME, 100, 101, 99, 100),
    candle(BASE_TIME + 300, 100, 101, 95, 96),
    candle(BASE_TIME + 600, 96, 97, 92, 93),
  ];
  const bearishGaps = findFairValueGaps(bearish);
  assert(bearishGaps.length === 1, 'a bearish gap was found');
  assert(bearishGaps[0]?.direction === 'bearish', 'the gap is bearish');

  const filled = [...candles, candle(BASE_TIME + 900, 107, 108, 100, 101)];
  const filledGaps = findFairValueGaps(filled);
  assert(filledGaps[0]?.filled === true, 'a gap that was traded through is marked as filled');

  const leg = openGapsInLeg(gaps, 'bullish', 0, 2);
  assert(leg.length === 1, 'the gap inside the leg is found');
  assert(openGapsInLeg(gaps, 'bullish', 5, 9).length === 0, 'a gap outside the leg is ignored');
  assert(openGapsInLeg(gaps, 'bearish', 0, 2).length === 0, 'the direction filter works');
}

/* ------------------------------------------------------------------ */
/* 16. position sizing                                                  */
/* ------------------------------------------------------------------ */
function testPositionSize(): void {
  console.log('\n[risk] the position size follows the structural stop');
  const size = calculatePositionSize(DEFAULT_RISK_SETTINGS, 2003, 1998);
  assert(size.valid, 'the size is valid');
  assert(size.riskAmount === 50, `0.5% of 10000 is 50 (got ${size.riskAmount})`);
  assert(
    size.riskDistance === 5,
    `the risk distance is the structural distance (${size.riskDistance})`
  );
  assert(size.units === 10, `the position is 10 ounces (got ${size.units})`);
  assert(size.lots === 0.1, `the position is 0.1 lots (got ${size.lots})`);

  const wide = calculatePositionSize(DEFAULT_RISK_SETTINGS, 2003, 1993);
  assert(wide.units < size.units, 'a wider stop produces a smaller position');
  assert(
    wide.riskAmount === wide.units * wide.riskDistance,
    'the money at risk never changes'
  );

  const invalid = calculatePositionSize(DEFAULT_RISK_SETTINGS, 2003, 2003);
  assert(!invalid.valid, 'a collapsed stop is rejected');
  assert(invalid.reason !== null, 'the reason is reported');

  const noBalance = calculatePositionSize(
    { ...DEFAULT_RISK_SETTINGS, balance: 0 },
    2003,
    1998
  );
  assert(!noBalance.valid, 'a missing balance is rejected');

  assert(zoneMidpoint(2002, 2004) === 2003, 'the midpoint of the zone is correct');
  const calm = flatSeries(80, 2000, 1.2);
  assert(
    volatilityState(calm, calm.length - 1) === 'normal',
    'a series with a constant range is reported as normal volatility'
  );
}

/* ------------------------------------------------------------------ */
/* 17. liquidity clustering and ranking                                 */
/* ------------------------------------------------------------------ */
function testLiquidityClustering(): void {
  console.log('\n[liquidity] clustering and ranking');
  const candles = flatSeries(60, 2000, 1.2);
  const swings: SwingPoint[] = [
    swing('a', 'high', 10, 2010),
    swing('b', 'high', 20, 2010.1),
    swing('c', 'high', 30, 2020),
  ];
  const result = buildLiquidityTargets(candles, swings, { price: 2000, timeframe: '15m' });

  assert(result.bsl.length === 2, `the two close highs are clustered (got ${result.bsl.length})`);
  const cluster = result.bsl.find((target) => Math.abs(target.price - 2010) < 0.5);
  assert(cluster !== undefined, 'the cluster exists');
  assert(cluster?.sources === 2, `the cluster carries two sources (got ${cluster?.sources})`);
  assert(
    cluster !== undefined && cluster.kinds.includes('equal_highs'),
    'the cluster is marked as equal highs'
  );
  assert(result.nearestBsl !== null, 'the nearest pool is known');
  assert(
    result.nearestBsl !== null && Math.abs(result.nearestBsl.price - 2010) < 0.5,
    'the nearest pool is the clustered one'
  );
  assert(result.topBsl !== null, 'the highest ranked pool is known');

  const below = buildLiquidityTargets(candles, [swing('d', 'low', 10, 1990)], {
    price: 2000,
    timeframe: '15m',
  });
  assert(below.ssl.length === 1, 'the pool below the price is found');
  assert(below.nearestSsl !== null, 'the nearest pool below is known');

  const traded = buildLiquidityTargets(candles, [swing('e', 'high', 5, 1999)], {
    price: 2000,
    timeframe: '15m',
  });
  assert(traded.bsl.length === 0, 'a level that price already traded through is not a target');
}

/* ------------------------------------------------------------------ */
/* 18. the score never overrules a failure                              */
/* ------------------------------------------------------------------ */
function testScoreNeverOverrulesFailure(): void {
  console.log('\n[score] a high score cannot rescue a failed setup');
  const scenario = bullishScenario();
  const result = evaluateSetup(setupInput(scenario, { spread: 5 }));
  assert(result.action === 'NO TRADE', 'the setup is refused');
  assert(result.reasons.length > 0, 'the blocking reason is kept even with a high score');
  assert(
    result.breakdown.sweep + result.breakdown.choch > 0,
    'the breakdown is still reported for the interface'
  );
}

/* ------------------------------------------------------------------ */
/* 19. the backtest never looks ahead                                   */
/* ------------------------------------------------------------------ */
function testBacktestNoLookAhead(): void {
  console.log('\n[backtest] the replay never trades before the signal');
  const scenario = bullishScenario();
  const result = runSetupBacktest(scenario.candles, '15m', { spread: 0.1, slippage: 0.1 });

  assert(
    result.trades.every(
      (trade) => trade.entryIndex === null || trade.entryIndex > trade.signalIndex
    ),
    'every entry is taken after the CHoCH bar'
  );
  assert(
    result.trades.every((trade) => trade.outcome === 'no_entry' || trade.exitIndex !== null),
    'every closed trade has an exit'
  );
  assert(result.tradeModel.length > 0, 'the trade model is documented');
  assert(result.spreadUsed === 0.1, 'the spread of the run is reported');
  assert(result.inSample.label.length > 0, 'the in-sample slice is labelled');
  assert(result.outOfSample.label.length > 0, 'the out-of-sample slice is labelled');
}

/* ------------------------------------------------------------------ */
/* 20. a newer sweep starts a new setup but keeps the CHoCH tradeable  */
/* ------------------------------------------------------------------ */
function testActiveSetupLifecycle(): void {
  console.log('\n[lifecycle] a newer sweep does not withdraw a confirmed CHoCH');
  const scenario = bullishScenario();
  const base = evaluateSetup(setupInput(scenario));
  assert(base.action === 'BUY', `the scenario produces a BUY (got ${base.action})`);

  // The detector has already moved on to the next setup.
  const newerSweep: LiquiditySweep = {
    id: 'sweep-newer',
    side: 'BSL',
    status: 'confirmed',
    level: 2016,
    sweepIndex: 59,
    confirmIndex: 59,
    sweepPrice: 2016.4,
    time: BASE_TIME + 59 * 300,
  };
  const activeSetup: ActiveSetup = {
    sweep: newerSweep,
    protectedLevel: null,
    protectedType: 'HL',
    protectedPivotIndex: null,
    breakDirection: 'down',
    trendAtSweep: 'range',
    status: 'LIQUIDITY SWEEP DETECTED',
    createdIndex: 59,
    expiresAtIndex: 79,
  };

  const moved = evaluateSetup(
    setupInput(scenario, { activeSetup, sweeps: [...scenario.sweeps, newerSweep] })
  );

  assert(
    moved.action === 'BUY',
    `the confirmed CHoCH is still tradeable (got ${moved.action})`
  );
  assert(moved.choch !== null, 'the CHoCH is still attached');
  assert(
    moved.sweep !== null && moved.sweep.id === 'sweep-bull',
    'the trade still uses the sweep that opened the setup'
  );
  assert(
    moved.warnings.some((warning) => warning.includes('newer liquidity sweep')),
    'the trader is told that the detector already moved on'
  );
}

/* ------------------------------------------------------------------ */
/* 21. a CHoCH without its own sweep is never traded                     */
/* ------------------------------------------------------------------ */
function testChoCHWithoutOwnSweep(): void {
  console.log('\n[association] a CHoCH is only traded with its own sweep');
  const scenario = bullishScenario();
  const foreign = evaluateSetup(setupInput(scenario, { sweeps: [] }));
  assert(
    foreign.action === 'NO TRADE',
    `a CHoCH without a confirmed sweep is refused (got ${foreign.action})`
  );
  assert(
    foreign.reasons.some((reason) => reason.toLowerCase().includes('sweep')),
    'the reason mentions the missing sweep'
  );

  // A CHoCH that belongs to a different sweep than the confirmed one is not
  // silently traded either.
  const mismatched = evaluateSetup(
    setupInput(scenario, {
      chochs: [
        { ...scenario.chochs[0], id: 'foreign', sweep: { ...scenario.sweeps[0], id: 'other' } },
      ],
    })
  );
  assert(
    mismatched.action === 'WAIT',
    `a CHoCH on an unknown sweep is not traded (got ${mismatched.action})`
  );
}

/* ------------------------------------------------------------------ */
/* 22. the higher timeframe replay never looks ahead                     */
/* ------------------------------------------------------------------ */
function testHigherTimeframeReplay(): void {
  console.log('\n[htf replay] the higher timeframe only sees closed candles');
  const scenario = bullishScenario();
  const candles = scenario.candles;

  // A higher timeframe series whose candles are all in the future. If the
  // backtest looked ahead, that structure would change the result.
  const future = candles.map((candle, index) => ({
    ...candle,
    time: candle.time + index * 300 + 100000,
  }));

  const plain = runSetupBacktest(candles, '15m', { spread: 0.1, slippage: 0.1 });
  const withFuture = runSetupBacktest(candles, '15m', {
    spread: 0.1,
    slippage: 0.1,
    higherTimeframes: { '1H': future },
  });

  assert(
    withFuture.confirmedChoCH === plain.confirmedChoCH,
    'the confirmation count does not depend on the higher timeframe'
  );
  assert(
    withFuture.trades.length === plain.trades.length,
    'the future higher timeframe series does not change the trades'
  );
  assert(
    withFuture.totalR === plain.totalR,
    'the future higher timeframe series does not change the result'
  );
}

/* ------------------------------------------------------------------ */
/* 23. liquidity that was harvested after the CHoCH is refused           */
/* ------------------------------------------------------------------ */
function testHarvestedLiquidity(): void {
  console.log('\n[harvested] a target that was already reached is refused');
  const scenario = bullishScenario();
  const candles = [...scenario.candles];
  // price trades through the 2015 pool after the CHoCH
  candles.push(candle(BASE_TIME + 60 * 300, 2003.5, 2016.5, 2003.4, 2014));
  const result = evaluateSetup(setupInput({ ...scenario, candles }, { price: 2005 }));

  assert(result.action === 'NO TRADE', `the engine refuses to trade (got ${result.action})`);
  assert(
    result.reasons.some((reason) => reason.includes('already reached')),
    'the reason mentions the reached target'
  );
  assert(
    result.liquidity.consumed.length > 0,
    'the consumed level is reported in the liquidity map'
  );
}

function runAll(): void {
  testBullishBuy();
  testBearishSell();
  testSweepWithoutChoCH();
  testChoCHWithoutSweep();
  testOpposingHigherTimeframe();
  testMultipleTargets();
  testTargetAlreadyReached();
  testPoorRiskReward();
  testExcessiveSpread();
  testVolatilitySpike();
  testInvalidatedSetup();
  testStaleSetup();
  testDuplicatePublishing();
  testMissingData();
  testFairValueGaps();
  testPositionSize();
  testLiquidityClustering();
  testScoreNeverOverrulesFailure();
  testBacktestNoLookAhead();
  testActiveSetupLifecycle();
  testChoCHWithoutOwnSweep();
  testHigherTimeframeReplay();
  testHarvestedLiquidity();
  console.log(`\n${checks - failures}/${checks} checks passed`);
  if (failures > 0) process.exit(1);
}

runAll();
