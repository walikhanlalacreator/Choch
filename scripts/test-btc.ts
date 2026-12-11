/* eslint-disable no-console */
import { evaluateBtcSetup, DEFAULT_BTC_SETUP_CONFIG } from '../src/features/btc/btcSignal';
import {
  buildBtcLiquidityTargets,
  pickBtcTradeTargets,
  BTC_ROUND_NUMBERS,
} from '../src/features/btc/btcLiquidity';
import {
  CRYPTO_SESSIONS,
  currentSession,
  sessionContext,
  describeMarketContext,
} from '../src/features/btc/btcSessions';
import {
  INSTRUMENTS,
  INSTRUMENT_LIST,
  getInstrument,
  formatPrice,
  isInstrumentId,
} from '../src/data/instruments';
import { spotProxyFeed, validateSpotCandles } from '../src/data/spotProxy';
import { OKX_BTC_FEED } from '../src/data/okxBtc';
import { isSignalEligible } from '../src/data/market';
import { classifyFeedStatus, INSTRUMENT_CLASS_LABEL, displaySymbol } from '../src/data/types';
import { DEFAULT_RISK_SETTINGS } from '../src/engine/risk';
import type { MtfState } from '../src/engine/mtf';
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

const BASE_TIME = 1704067200; // 2024-01-01 00:00 UTC
const TF = 900;

function candle(time: number, open: number, high: number, low: number, close: number): Candle {
  return { time, open, high, low, close, volume: 100, closed: true };
}

/** a quiet bitcoin series around 40.000 USDT */
function quietSeries(count: number, base = 40000, step = TF, startTime = BASE_TIME): Candle[] {
  const candles: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    const wobble = Math.sin(i / 3) * 8;
    candles.push(
      candle(
        startTime + i * step,
        base + wobble,
        base + wobble + 14,
        base + wobble - 14,
        base + wobble + 4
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
    time: BASE_TIME + index * TF,
    swept: false,
  };
}

/* ------------------------------------------------------------------ */
/* 1. the instrument registry keeps the two markets apart              */
/* ------------------------------------------------------------------ */

console.log('\nBTC / instrument registry');

assert(INSTRUMENT_LIST.length === 2, 'the registry carries exactly two markets');
assert(isInstrumentId('btcusdt') && isInstrumentId('xauusd'), 'both markets are valid ids');
assert(!isInstrumentId('btcusdtperp'), 'an unknown market is rejected');

const btc = getInstrument('btcusdt');
const gold = getInstrument('xauusd');

assert(btc.instrumentClass === 'spot_btcusdt', 'bitcoin is the spot class');
assert(gold.instrumentClass === 'spot_xauusd', 'gold keeps the spot gold class');
assert(btc.instrumentClass !== gold.instrumentClass, 'the classes of the markets differ');
assert(btc.storagePrefix !== gold.storagePrefix, 'the storage prefixes differ');
assert(btc.symbol === 'BTC/USDT', 'bitcoin is shown as BTC/USDT');
assert(btc.providerInstrument === 'BINANCE:BTCUSDT', 'bitcoin trades its own provider instrument');
assert(btc.continuous === true, 'bitcoin trades around the clock');
assert(gold.continuous === false, 'gold keeps its session rules');
assert(btc.feePercentPerSide > 0, 'bitcoin carries an exchange fee');
assert(gold.feePercentPerSide === 0, 'gold keeps its zero fee assumption');
assert(btc.maxSpread > gold.maxSpread, 'the spread limit of bitcoin is in its own price units');
assert(
  INSTRUMENTS.xauusd.storagePrefix === 'gold',
  'the gold storage prefix is untouched by the upgrade'
);
assert(
  btc.roundNumbers.length === 3 && btc.roundNumbers[0] === 10000,
  'bitcoin uses its own round numbers'
);
assert(formatPrice(40123.456, btc) === '40123.46', 'bitcoin prices are formatted with two decimals');
assert(formatPrice(2000.456, gold) === '2000.46', 'gold prices keep their two decimals');

/* ------------------------------------------------------------------ */
/* 2. the feed identity of the two markets can never be mixed          */
/* ------------------------------------------------------------------ */

console.log('\nBTC / feed identity');

const btcFeed = spotProxyFeed('btcusdt');
const goldFeed = spotProxyFeed('xauusd');

assert(btcFeed.instrumentClass === 'spot_btcusdt', 'the btc proxy feed carries the btc class');
assert(goldFeed.instrumentClass === 'spot_xauusd', 'the gold proxy feed carries the gold class');
assert(btcFeed.instrument !== goldFeed.instrument, 'the two feeds carry different instruments');
assert(btcFeed.signalEligible === false, 'a feed is only eligible after it was verified');
assert(
  INSTRUMENT_CLASS_LABEL[btcFeed.instrumentClass] === 'Spot BTC/USDT',
  'the class label of bitcoin is its own'
);
assert(displaySymbol(btcFeed) === 'BTC/USDT', 'the headline of bitcoin is BTC/USDT');

/* ------------------------------------------------------------------ */
/* 3. the weekend never closes bitcoin                                */
/* ------------------------------------------------------------------ */

console.log('\nBTC / 24 hour market');

const saturday = new Date('2024-01-06T12:00:00Z');
const status = classifyFeedStatus(
  Date.now() - 60000,
  900,
  Date.now(),
  saturday,
  true
);
assert(status.marketClosed === false, 'bitcoin is not closed on a saturday');
assert(status.status !== 'closed', 'bitcoin is never in the closed state');

const goldStatus = classifyFeedStatus(
  Date.now() - 60000,
  900,
  Date.now(),
  saturday,
  false
);
assert(goldStatus.marketClosed === true, 'gold keeps its weekend closure');

assert(CRYPTO_SESSIONS.length === 3, 'the crypto market describes three sessions');
for (const session of CRYPTO_SESSIONS) {
  const at = new Date(`2024-01-04T${String(session.start).padStart(2, '0')}:30:00Z`);
  assert(currentSession(at) === session.name, `the clock at ${session.start} UTC is ${session.name}`);
  assert(sessionContext(at).marketOpen === true, 'the market is always open');
}
assert(
  describeMarketContext('15m', saturday).note.includes('around the clock'),
  'the session is described as context only'
);

/* ------------------------------------------------------------------ */
/* 4. the liquidity map of bitcoin                                     */
/* ------------------------------------------------------------------ */

console.log('\nBTC / liquidity map');

// The series covers more than two days, so the previous day and the previous
// week really exist.
const liquidityCandles = quietSeries(400);
const liquiditySwings: SwingPoint[] = [
  swing('sw-high-1', 'high', 20, 40500),
  swing('sw-high-2', 'high', 44, 40520),
  swing('sw-low-1', 'low', 20, 39500),
  swing('sw-low-2', 'low', 44, 39520),
];

const liquidity = buildBtcLiquidityTargets(liquidityCandles, liquiditySwings, {
  price: 40000,
  timeframe: '15m',
});

assert(liquidity.bsl.length > 0, 'buy side liquidity was found');
assert(liquidity.ssl.length > 0, 'sell side liquidity was found');
assert(
  liquidity.bsl.every((target) => target.price > 40000),
  'every buy side pool sits above the price'
);
assert(
  liquidity.ssl.every((target) => target.price < 40000),
  'every sell side pool sits below the price'
);
assert(
  liquidity.bsl.some((target) => target.kinds.includes('equal_highs')),
  'the equal highs were detected'
);
assert(
  liquidity.ssl.some((target) => target.kinds.includes('equal_lows')),
  'the equal lows were detected'
);
assert(
  liquidity.bsl.every((target) => target.price % 100 !== 0 || target.label.includes('Round')),
  'the round numbers are labelled as such'
);
assert(
  liquidity.bsl.some((target) => target.kind === 'day_high'),
  'the high of the previous day is a pool'
);
assert(
  liquidity.ssl.some((target) => target.kind === 'day_low'),
  'the low of the previous day is a pool'
);
assert(liquidity.atr > 0, 'the map is measured in ATR units');

const nearest = liquidity.bsl[0];
assert(
  nearest.price <= liquidity.bsl[liquidity.bsl.length - 1].price,
  'the buy side pools are sorted by distance'
);

const picked = pickBtcTradeTargets(liquidity, 'bullish');
assert(picked.tp1 !== null, 'a bullish trade has a first target');
assert(
  picked.tp1 && picked.tp2 ? picked.tp1.price !== picked.tp2.price : true,
  'the two targets of a trade are different pools'
);

/* ------------------------------------------------------------------ */
/* 5. the signal engine                                                 */
/* ------------------------------------------------------------------ */

console.log('\nBTC / signal engine');

/**
 * A bullish bitcoin setup: sell side liquidity below the protected low is
 * swept, the market closes above that low (bullish CHoCH) and retraces into
 * the continuation zone of the impulse leg.
 */
function bullishScenario() {
  const candles = quietSeries(60);
  candles.push(
    candle(BASE_TIME + 60 * TF, 40004, 40010, 39960, 39970),
    candle(BASE_TIME + 61 * TF, 39970, 40020, 39965, 40005),
    candle(BASE_TIME + 62 * TF, 40005, 40040, 40000, 40030),
    candle(BASE_TIME + 63 * TF, 40030, 40120, 40020, 40110),
    candle(BASE_TIME + 64 * TF, 40110, 40140, 40060, 40080),
    candle(BASE_TIME + 65 * TF, 40080, 40100, 40050, 40070)
  );

  const sweep: LiquiditySweep = {
    id: 'btc-sweep-bull',
    side: 'SSL',
    status: 'confirmed',
    level: 39980,
    sweepIndex: 60,
    confirmIndex: 61,
    sweepPrice: 39960,
    time: BASE_TIME + 60 * TF,
  };

  const choch: ChoCHEvent = {
    id: 'btc-choch-bull',
    direction: 'bullish',
    sweep,
    protectedLevel: 40000,
    protectedType: 'LH',
    chochIndex: 63,
    chochClose: 40110,
    time: BASE_TIME + 63 * TF,
    timeframe: '15m',
  };

  const swings: SwingPoint[] = [
    swing('btc-sw-high', 'high', 30, 40600),
    swing('btc-sw-low', 'low', 30, 39980),
  ];

  return { candles, swings, sweeps: [sweep], chochs: [choch] };
}

const bull = bullishScenario();
const bullInput = {
  candles: bull.candles,
  swings: bull.swings,
  sweeps: bull.sweeps,
  chochs: bull.chochs,
  timeframe: '15m' as const,
  executionTimeframe: '5m' as const,
  price: bull.candles[bull.candles.length - 1].close,
  spread: 5,
  slippage: 2,
  mtf: mtf('bullish'),
};

const bullResult = evaluateBtcSetup(bullInput);
console.log(
  `    action=${bullResult.action} score=${bullResult.score} rr=${bullResult.riskReward.toFixed(2)}` +
    ` entry=${bullResult.entryLow}-${bullResult.entryHigh} sl=${bullResult.stopLoss}`
);
assert(bullResult.action === 'BUY', 'a clean bullish setup produces a BUY');
assert(bullResult.direction === 'bullish', 'the direction of the setup is bullish');
assert(bullResult.entryHigh > bullResult.entryLow, 'the entry is a zone');
assert(bullResult.stopLoss < bullResult.entryLow, 'the stop sits below the entry of a buy');
assert(
  bullResult.stopLoss < bullResult.invalidation,
  'the stop is buffered beyond the structural invalidation'
);
assert(bullResult.tp1 !== null, 'a bullish setup has a first target');
assert(bullResult.nextTarget !== null, 'a bullish setup names the next target');
assert(bullResult.riskReward > 0, 'the reward to risk is positive');
assert(
  bullResult.grossRiskReward >= bullResult.riskReward,
  'the net reward to risk is never above the gross one'
);
assert(bullResult.feePercent > 0, 'the fee of the round trip is reported');
assert(bullResult.atr > 0, 'the setup carries the ATR of the market');
assert(bullResult.quality === 'valid' || bullResult.quality === 'strong', 'the quality is valid');

/* the stop is measured in ATR units, never in the fixed distance of gold */
const atrStopBuffer = bullResult.invalidation - bullResult.stopLoss;
assert(
  Math.abs(atrStopBuffer - bullResult.atr * DEFAULT_BTC_SETUP_CONFIG.stopBufferAtr) < 0.01,
  'the stop buffer is a fraction of the ATR of bitcoin'
);

/* a spread that is too wide stops the trade */
const wideSpread = evaluateBtcSetup({ ...bullInput, spread: 400 });
assert(
  wideSpread.action === 'NO TRADE',
  'a spread above the maximum stops the trade'
);
assert(
  wideSpread.reasons.some((reason) => reason.includes('spread')),
  'the reason of the refusal names the spread'
);

/* without a sweep there is no setup */
const noSweep = evaluateBtcSetup({ ...bullInput, sweeps: [] });
assert(noSweep.action === 'NO TRADE', 'without a sweep there is no setup');
assert(
  noSweep.reasons.some((reason) => reason.includes('sweep')),
  'the reason of the refusal names the missing sweep'
);

/* a sweep without a CHoCH waits */
const noChoCH = evaluateBtcSetup({ ...bullInput, chochs: [] });
assert(noChoCH.action === 'WAIT', 'a sweep without a CHoCH waits for the break');
assert(
  noChoCH.reasons.some((reason) => reason.includes('CHoCH')),
  'the reason of the wait names the missing CHoCH'
);

/* a CHoCH that belongs to another sweep is not a setup */
const foreign = evaluateBtcSetup({
  ...bullInput,
  chochs: [{ ...bull.chochs[0], id: 'foreign', sweep: { ...bull.sweeps[0], id: 'other' } }],
});
assert(foreign.action === 'WAIT', 'a CHoCH of a foreign sweep does not trigger a setup');

/* the frames have to be synchronized */
const desync = evaluateBtcSetup({
  ...bullInput,
  sync: { ok: false, issues: ['the 4H frame is stale'] },
});
assert(desync.action === 'NO TRADE', 'desynchronized frames stop the setup');
assert(
  desync.reasons.some((reason) => reason.includes('synchronized')),
  'the reason of the refusal names the synchronization'
);

/* an old CHoCH is not actionable */
const old = evaluateBtcSetup({
  ...bullInput,
  candles: [...bull.candles, ...quietSeries(60, 40070, TF, BASE_TIME + 66 * TF)],
});
assert(old.action === 'NO TRADE', 'a CHoCH that is too old is not actionable');

/* ------------------------------------------------------------------ */
/* 6. the risk model of bitcoin is its own                             */
/* ------------------------------------------------------------------ */

console.log('\nBTC / risk model');

assert(
  DEFAULT_RISK_SETTINGS.contractSize === 100,
  'the default risk settings still describe gold'
);
assert(btc.unit === 'BTC', 'the unit of bitcoin is a coin');
assert(gold.unit === 'oz', 'the unit of gold is an ounce');
assert(
  btc.defaultSpread !== gold.defaultSpread,
  'the two markets never share a spread assumption'
);

/* ------------------------------------------------------------------ */
/* 7. the candle validation of a 24 hour market                        */
/* ------------------------------------------------------------------ */

console.log('\nBTC / candle integrity');

const rows = Array.from({ length: 40 }, (_, index) => ({
  time: BASE_TIME + index * TF,
  open: 40000,
  high: 40050,
  low: 39950,
  close: 40010,
}));

const validated = validateSpotCandles(rows, '15m', { continuous: true });
assert(validated.length === 40, 'a clean series passes the validation');

const brokenGrid = rows.map((row, index) =>
  index === 20 ? { ...row, time: row.time + 60 } : row
);
let rejected = false;
try {
  validateSpotCandles(brokenGrid, '15m', { continuous: true });
} catch {
  rejected = true;
}
assert(rejected, 'a series that changes the grid is rejected for a 24 hour market');

const brokenOhlc = rows.map((row, index) =>
  index === 10 ? { ...row, high: row.low - 1 } : row
);
rejected = false;
try {
  validateSpotCandles(brokenOhlc, '15m', { continuous: true });
} catch {
  rejected = true;
}
assert(rejected, 'a bar that breaks the OHLC range is rejected');

rejected = false;
try {
  validateSpotCandles(rows.slice(0, 5), '15m', { continuous: true });
} catch {
  rejected = true;
}
assert(rejected, 'a series that is too short is rejected');

/* ------------------------------------------------------------------ */
/* 8. the OKX fallback of bitcoin is the spot market                   */
/* ------------------------------------------------------------------ */

console.log('\nBTC / the OKX fallback');

assert(OKX_BTC_FEED.instrumentClass === 'spot_btcusdt', 'the OKX feed carries the btc class');
assert(OKX_BTC_FEED.instrument === 'BTC-USDT', 'the OKX feed trades the spot pair');
assert(
  OKX_BTC_FEED.instrument !== 'BTC-USDT-SWAP',
  'the OKX feed is not the perpetual future'
);
assert(
  OKX_BTC_FEED.description.includes('NOT a perpetual future'),
  'the description of the feed states that it is not a perpetual'
);
assert(OKX_BTC_FEED.signalEligible, 'a verified spot feed may issue confirmed signals');

/* the signal eligibility of a feed is bound to the selected market */
assert(
  isSignalEligible(OKX_BTC_FEED, 'btcusdt'),
  'the OKX spot feed may issue bitcoin signals'
);
assert(
  !isSignalEligible(OKX_BTC_FEED, 'xauusd'),
  'the OKX spot feed may never issue gold signals'
);
assert(
  !isSignalEligible(goldFeed, 'btcusdt'),
  'the gold feed may never issue bitcoin signals'
);
assert(
  isSignalEligible({ ...goldFeed, signalEligible: true }, 'xauusd'),
  'the gold spot feed may issue gold signals'
);

/* ------------------------------------------------------------------ */

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) {
  console.error(`${failures} checks failed`);
  process.exit(1);
}
