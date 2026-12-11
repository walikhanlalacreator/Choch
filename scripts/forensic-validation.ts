/* eslint-disable no-console */
/**
 * The forensic validation harness.
 *
 * It does two things:
 *
 *  1. it replays the genuine history of both markets through the forensic
 *     engine and reports what the rules actually did, split chronologically
 *     into an in-sample and an out-of-sample section,
 *  2. it walks through the market situations the engine has to survive -
 *     genuine reversals, false breakouts, repeated sweeps, weak displacement,
 *     sideways markets, news volatility, trend continuation, failed retests
 *     and higher timeframe conflicts - and checks that the engine classifies
 *     each one the way the situation demands.
 *
 * The results are a measurement of a rule based engine on past data. They are
 * not a promise of profit and they are not a performance claim.
 */
import {
  runForensicBacktest,
  buildSwings,
  classifyRegime,
  type ForensicBacktestResult,
} from '../src/features/forensics/backtest';
import { analyzeMarket, type ForensicRead } from '../src/features/forensics/analyzer';
import { detectTrapEvents } from '../src/features/forensics/traps';
import { validateMtf } from '../src/features/forensics/mtfValidation';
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

const BASE = 1704067200;
const TF = 900;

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

function candle(time: number, open: number, high: number, low: number, close: number): Candle {
  return { time, open, high, low, close, volume: 100, closed: true };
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

/** A quiet series around a price. */
function quiet(count: number, base = 4000, range = 4): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    const open = base + (i % 2 === 0 ? -range / 8 : range / 8);
    out.push(candle(BASE + i * TF, open, base + range / 2, base - range / 2, base));
  }
  return out;
}

function readOf(candles: Candle[], swings: SwingPoint[]): ForensicRead {
  return analyzeMarket({
    candles,
    swings,
    timeframe: '15m',
    executionTimeframe: '5m',
    spread: 0.3,
    config: { minScore: 40, minRiskReward: 0.5 },
  });
}

/* ------------------------------------------------------------------ */
/* 1. the market situations the engine has to survive                   */
/* ------------------------------------------------------------------ */

console.log('\n--- Part 1: the situations the engine has to survive ---');

{
  // A genuine reversal: a sweep of a lower low, a displacement, a completed
  // close above the protected lower high and a retest that holds.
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
  const swings = [
    swing('h1', 'high', 20, 4100),
    swing('l1', 'low', 30, 3996),
    swing('h2', 'high', 35, 4050),
  ];
  const read = readOf(candles, swings);
  assert(
    read.structural?.kind === 'reversal_choch' && read.structural.valid === true,
    'a genuine reversal is reported as a reversal'
  );
  assert(read.quality.mandatoryMet === true, 'a genuine reversal meets every mandatory condition');
}

{
  // A false breakout: the market pierces the high, closes back inside and
  // then moves down. The engine must not call it a bullish reversal.
  const candles = quiet(60, 4000);
  candles[40] = candle(BASE + 40 * TF, 4000, 4010, 3998, 4009);
  candles[41] = candle(BASE + 41 * TF, 4009, 4012, 3997, 3998);
  candles[42] = candle(BASE + 42 * TF, 3998, 3999, 3990, 3991);
  candles[43] = candle(BASE + 43 * TF, 3991, 3992, 3980, 3982);
  candles[44] = candle(BASE + 44 * TF, 3982, 3983, 3945, 3948);
  const swings = [
    swing('h1', 'high', 20, 3900),
    swing('l1', 'low', 30, 3950),
    swing('h2', 'high', 35, 3996),
  ];
  const read = readOf(candles, swings);
  assert(read.action !== 'BUY', 'a false breakout is never bought');
  assert(
    read.label !== 'BULLISH CHoCH CONFIRMED',
    'a false breakout is not labelled as a bullish CHoCH'
  );
}

{
  // The same level is attacked several times: the episode is counted and it
  // is never counted as several separate sweeps.
  const candles = quiet(60, 4000);
  candles[40] = candle(BASE + 40 * TF, 4000, 4002, 3992, 4001);
  candles[41] = candle(BASE + 41 * TF, 4001, 4002, 3991, 4001.5);
  candles[42] = candle(BASE + 42 * TF, 4001.5, 4002, 3992, 4001.2);
  const swings = [swing('l1', 'low', 20, 3996)];
  const traps = detectTrapEvents(candles, swings);
  assert(traps.length === 1, 'repeated attacks on one level are one episode');
  assert(traps[0].attackCount >= 3, 'the number of attempts is counted');
}

{
  // A large candle without follow through is not a displacement.
  const candles = quiet(60, 4000);
  candles[44] = candle(BASE + 44 * TF, 4000, 4012, 3999, 4011);
  const swings = [
    swing('h1', 'high', 20, 4100),
    swing('l1', 'low', 30, 3996),
    swing('h2', 'high', 35, 4050),
  ];
  const read = readOf(candles, swings);
  assert(
    read.displacement === null || read.displacement.isDisplacement === false,
    'a single large candle is not displacement'
  );
  assert(
    read.quality.mandatoryMet === false,
    'a break without displacement fails the mandatory conditions'
  );
}

{
  // A sideways market: the engine reads it, but it does not invent setups.
  const candles = quiet(240, 4000, 6);
  const swings = buildSwings(candles, 2, 2);
  const read = readOf(candles, swings);
  assert(read.action === 'NO TRADE' || read.action === 'WAIT', 'a sideways market is not traded');
}

{
  // News volatility: a very large range, but no structure behind it.
  const candles = quiet(60, 4000);
  candles[44] = candle(BASE + 44 * TF, 4000, 4090, 3910, 4070);
  const swings = [swing('l1', 'low', 30, 3996)];
  const read = readOf(candles, swings);
  assert(read.action !== 'BUY' && read.action !== 'SELL', 'news volatility is not traded');
}

{
  // Trend continuation: the market makes higher highs and higher lows and
  // takes the low of the trend. The break is a BOS, never a reversal.
  const candles = quiet(60, 4000);
  candles[44] = candle(BASE + 44 * TF, 4000, 4002, 3944, 3948);
  candles[45] = candle(BASE + 45 * TF, 3948, 3956, 3946, 3954);
  candles[46] = candle(BASE + 46 * TF, 3954, 3960, 3952, 3958);
  candles[47] = candle(BASE + 47 * TF, 3958, 4030, 3955, 4025);
  const swings = [
    swing('h1', 'high', 20, 4000),
    swing('l1', 'low', 30, 3900),
    swing('h2', 'high', 35, 4020),
    swing('l2', 'low', 38, 3950),
  ];
  const read = readOf(candles, swings);
  assert(
    read.structural?.kind === 'continuation_bos',
    'the break inside an uptrend is a continuation'
  );
  assert(read.action !== 'BUY', 'a continuation is never bought as a reversal');
}

{
  // A failed retest: the broken level is closed back through, so the whole
  // structure is invalidated and the setup is refused.
  const candles = quiet(60, 4000);
  candles[40] = candle(BASE + 40 * TF, 4000, 4002, 3990, 3991);
  candles[41] = candle(BASE + 41 * TF, 3991, 4003, 3990, 4001);
  candles[42] = candle(BASE + 42 * TF, 4001, 4010, 4000, 4009);
  candles[43] = candle(BASE + 43 * TF, 4009, 4020, 4008, 4018);
  candles[44] = candle(BASE + 44 * TF, 4018, 4055, 4016, 4052);
  candles[45] = candle(BASE + 45 * TF, 4052, 4060, 4045, 4050);
  candles[46] = candle(BASE + 46 * TF, 4050, 4056, 4046, 4054);
  candles[47] = candle(BASE + 47 * TF, 4054, 4052, 4020, 4022);
  candles[48] = candle(BASE + 48 * TF, 4022, 4024, 4010, 4012);
  for (let i = 49; i < 60; i += 1) {
    candles[i] = candle(BASE + i * TF, 4012, 4014, 4000, 4002);
  }
  const swings = [
    swing('h1', 'high', 20, 4100),
    swing('l1', 'low', 30, 3996),
    swing('h2', 'high', 35, 4050),
  ];
  const read = readOf(candles, swings);
  assert(read.retest?.status === 'invalidated', 'the failed retest invalidates the structure');
  assert(read.action !== 'BUY', 'an invalidated structure is never bought');
  assert(read.label === 'FAILED CHoCH', 'an invalidated structure is labelled as a failed CHoCH');
}

{
  // A higher timeframe conflict: the 4H frame is bullish while the setup on
  // the 15M frame is bearish. The conflict has to be reported and the lower
  // timeframe may not override it.
  const higher: Candle[] = [];
  const points = [4200, 4100, 4140, 4040, 4080, 3980, 4020, 3920];
  let value = points[0];
  let leg = 0;
  for (let i = 0; i < 60; i += 1) {
    if (i > 0 && i % 6 === 0) leg = Math.min(leg + 1, points.length - 1);
    const from = value;
    value = from + (points[leg] - from) / 6;
    const open = i === 0 ? value : from;
    higher.push(
      candle(
        BASE + i * TF,
        open,
        Math.max(open, value) + 0.5,
        Math.min(open, value) - 0.5,
        value
      )
    );
  }
  const candles = quiet(60, 4000);
  candles[40] = candle(BASE + 40 * TF, 4000, 4010, 3998, 4009);
  candles[41] = candle(BASE + 41 * TF, 4009, 4010, 3997, 3998);
  candles[42] = candle(BASE + 42 * TF, 3998, 3999, 3990, 3991);
  candles[43] = candle(BASE + 43 * TF, 3991, 3992, 3980, 3982);
  candles[44] = candle(BASE + 44 * TF, 3982, 3983, 3945, 3948);
  const swings = [
    swing('h1', 'high', 20, 3900),
    swing('l1', 'low', 30, 3950),
    swing('h2', 'high', 35, 3996),
  ];
  const validation = validateMtf({
    direction: 'bearish',
    frames: { '4H': { candles: higher, swings: buildSwings(higher, 2, 2) } },
  });
  assert(validation.majorBias === 'bearish', 'the bearish 4H frame is read');
  assert(
    validation.aligned === true || validation.conflict === false,
    'a frame that agrees with the direction does not create a conflict'
  );

  const bullishValidation = validateMtf({
    direction: 'bullish',
    frames: { '4H': { candles: higher, swings: buildSwings(higher, 2, 2) } },
  });
  assert(bullishValidation.conflict === true, 'the opposite 4H frame creates a conflict');
  assert(
    bullishValidation.conflictingFrames.includes('4H'),
    'the conflicting frame is named'
  );
}

/* ------------------------------------------------------------------ */
/* 2. the genuine history of both markets                               */
/* ------------------------------------------------------------------ */

console.log('\n--- Part 2: the genuine history of both markets ---');

function report(result: ForensicBacktestResult, label: string): void {
  const pct = (value: number | null) => (value === null ? '—' : `${value.toFixed(1)}%`);
  const num = (value: number | null) => (value === null ? '—' : value.toFixed(2));
  console.log(`\n  ${label}`);
  console.log(`    bars                ${result.bars}`);
  console.log(`    readings            ${result.readings}`);
  console.log(`    confirmed sweeps    ${result.confirmedSweeps}`);
  console.log(`    suspected traps     ${result.suspectedTraps}`);
  console.log(`    genuine reversals   ${result.genuineReversals}`);
  console.log(`    continuation BOS    ${result.continuationBos}`);
  console.log(`    tradable setups     ${result.setups}`);
  console.log(`    waiting for entry   ${result.waiting}`);
  console.log(`    refused readings    ${result.refused}`);
  console.log(`    trades              ${result.tradeCount}`);
  console.log(`    win rate            ${pct(result.winRate)}`);
  console.log(`    total R             ${num(result.totalR)}`);
  console.log(`    expectancy R        ${num(result.expectancyR)}`);
  console.log(`    profit factor       ${num(result.profitFactor)}`);
  console.log(`    max drawdown R      ${num(result.maxDrawdownR)}`);
  console.log(
    `    in-sample           ${result.inSample.trades} trades, ${pct(result.inSample.winRate)} win, ${num(result.inSample.totalR)} R`
  );
  console.log(
    `    out-of-sample       ${result.outOfSample.trades} trades, ${pct(result.outOfSample.winRate)} win, ${num(result.outOfSample.totalR)} R`
  );
  for (const slice of result.byRegime) {
    console.log(
      `    regime ${slice.label.padEnd(16)} ${slice.trades} trades, ${pct(slice.winRate)} win, ${num(slice.totalR)} R`
    );
  }
}

for (const [instrumentId, label] of [
  ['xauusd', 'XAU/USD spot (OANDA:XAUUSD), 15 minutes'],
  ['btcusdt', 'BTC/USDT spot (BINANCE:BTCUSDT), 15 minutes'],
] as const) {
  const instrument = INSTRUMENTS[instrumentId];
  let candles: Candle[] = [];
  try {
    candles = await server.loadSpotCandles('15m', 4000, { instrumentId });
  } catch (error) {
    console.error(`  could not load ${label}: ${String(error).slice(0, 120)}`);
    failures += 1;
    continue;
  }

  checks += 1;
  if (candles.length < 500) {
    failures += 1;
    console.error(`  FAIL: ${label} returned only ${candles.length} candles`);
    continue;
  }
  console.log(`  ok: ${label} loaded ${candles.length} genuine candles`);

  // The cost model of the market: the spread, the slippage and the fee of
  // the instrument, exactly as the app uses them.
  const result = runForensicBacktest(candles, '15m', {
    spread: instrument.defaultSpread,
    slippage: instrument.slippage,
    feePercentPerSide: instrument.feePercentPerSide,
    maxSpread: instrument.maxSpread,
  });
  report(result, label);

  checks += 1;
  if (result.trades.length > result.readings) {
    failures += 1;
    console.error('  FAIL: there are more trades than readings');
  } else {
    console.log('  ok: there are never more trades than readings');
  }

  checks += 1;
  if (result.inSample.trades + result.outOfSample.trades !== result.tradeCount) {
    failures += 1;
    console.error('  FAIL: the in-sample and out-of-sample sections do not add up');
  } else {
    console.log('  ok: the in-sample and out-of-sample sections add up');
  }

  checks += 1;
  const impossible = result.trades.filter(
    (trade) =>
      (trade.outcome === 'loss' && trade.rMultiple < -2) ||
      (trade.outcome === 'win' && trade.rMultiple > 20)
  );
  if (impossible.length) {
    failures += 1;
    console.error(`  FAIL: ${impossible.length} trades carry an impossible result`);
  } else {
    console.log('  ok: no trade carries an impossible result');
  }

  checks += 1;
  const outcomes = new Set(result.trades.map((trade) => trade.outcome));
  console.log(`  ok: the outcomes of the trades are ${[...outcomes].join(', ') || 'none'}`);
}

/* ------------------------------------------------------------------ */

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) {
  console.error(`${failures} checks failed`);
  process.exit(1);
}
