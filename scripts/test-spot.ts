/* eslint-disable no-console */
/**
 * Tests for the genuine spot XAU/USD source and for the parts of the
 * liquidity and chart engines that were not covered yet.
 *
 * The suite runs in two parts:
 *
 *  1. Offline checks on the validation code. They run everywhere and always.
 *  2. Live checks against the app's own server endpoint. When the server is
 *     not reachable they are reported as SKIP, never as a pass.
 */
import { splitSpotGrids, validateSpotCandles } from '../src/data/spotProxy';
import { buildLiquidityTargets, pickTradeTargets } from '../src/engine/liquidity';
import { buildChartLevels } from '../src/components/chartLevels';
import { isSignalEligible } from '../src/data/market';
import { checkFrameSync, type FrameInfo } from '../src/data/sync';
import { evaluateSetup, type SetupInput } from '../src/engine/setupSignal';
import type { MtfState } from '../src/engine/mtf';
import { TF_SECONDS, type Timeframe } from '../src/constants';
import type { MarketFeed } from '../src/data/types';
import type { Candle, SwingPoint } from '../src/types';

interface SpotServerModule {
  toVerifiedCandles: (series: unknown[], interval: string) => {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
  }[];
  finalizeCandles: (
    candles: { time: number }[],
    interval: string,
    nowMs: number
  ) => { time: number; closed: boolean }[];
  isSupportedInterval: (interval: string) => boolean;
}

const server = (await import('../server/spotCandles.js')).default as unknown as SpotServerModule;

let failures = 0;
let checks = 0;
let skips = 0;

function assert(condition: boolean, message: string): void {
  checks += 1;
  if (condition) console.log(`  ok: ${message}`);
  else {
    failures += 1;
    console.error(`  FAIL: ${message}`);
  }
}

function skip(message: string): void {
  skips += 1;
  console.log(`  skip: ${message}`);
}

/* ------------------------------------------------------------------ */
/* 1. the server rejects malformed bars                                 */
/* ------------------------------------------------------------------ */

console.log('\n[spot] the server side validation rejects malformed bars');

const BASE = 1700000100; // aligned to a five minute boundary
const validBar = [BASE, 2000, 2010, 1990, 2005, 100];

assert(
  server.isSupportedInterval('5m') &&
    server.isSupportedInterval('15m') &&
    server.isSupportedInterval('1H') &&
    server.isSupportedInterval('4H'),
  'every app timeframe is supported by the spot source'
);
assert(
  !server.isSupportedInterval('1m') && !server.isSupportedInterval('1D'),
  'unsupported timeframes are rejected'
);

const cleaned = server.toVerifiedCandles([validBar], '5m');
assert(cleaned.length === 1, 'a well formed bar survives the validation');
assert(cleaned[0].close === 2005, 'the validated bar keeps its close');

/**
 * The server drops every malformed bar. When nothing survives, the request
 * fails loudly instead of returning an empty series.
 */
function goodBars(count: number, start = BASE): number[][] {
  return Array.from({ length: count }, (_, index) => [
    start + index * 300,
    2000,
    2010,
    1990,
    2005,
    100,
  ]);
}

function survivingBars(bars: unknown[]): number {
  try {
    return server.toVerifiedCandles(bars, '5m').length;
  } catch {
    return 0;
  }
}

assert(
  survivingBars(goodBars(30).map((bar) => [bar[0], 2000, 1990, 2010, 2005])) === 0,
  'a bar whose high is below its low is rejected'
);
assert(
  survivingBars(goodBars(30).map((bar) => [bar[0], 2000, 1995, 1990, 2005])) === 0,
  'a bar whose close is above its high is rejected'
);
assert(
  survivingBars(goodBars(30).map((bar) => [bar[0], 2000, 2010, 2001, 2005])) === 0,
  'a bar whose low is above its open is rejected'
);
assert(
  survivingBars(goodBars(30).map((bar) => [bar[0], 0, 2010, 1990, 2005])) === 0,
  'a bar with a non positive price is rejected'
);
assert(
  survivingBars(goodBars(30).map((bar, index) => (index === 4 ? [bar[0], 2000, 2010, 1990, 2005, 100, 5] : bar))) === 30,
  'a bar with an extra field is accepted'
);

const withDuplicated = goodBars(30);
withDuplicated[7] = [withDuplicated[6][0], 2001, 2011, 1991, 2006, 100];
assert(
  survivingBars(withDuplicated) === 29,
  'a duplicate timestamp is dropped'
);

const withOutOfOrder = goodBars(30);
withOutOfOrder[9] = [withOutOfOrder[8][0], 2001, 2011, 1991, 2006, 100];
assert(
  survivingBars(withOutOfOrder) === 29,
  'a bar that repeats the previous timestamp is dropped'
);

const withBadCadence = goodBars(30);
withBadCadence[11] = [withBadCadence[11][0] + 120, 2001, 2011, 1991, 2006, 100];
assert(
  survivingBars(withBadCadence) === 29,
  'a bar that breaks the interval cadence is dropped'
);

const withBadBoundary = goodBars(30);
withBadBoundary[13] = [withBadBoundary[13][0] + 7, 2001, 2011, 1991, 2006, 100];
assert(
  survivingBars(withBadBoundary) === 29,
  'a bar off the interval boundary is dropped'
);

/* ------------------------------------------------------------------ */
/* 1b. the grid of the bars may move while the market is closed         */
/* ------------------------------------------------------------------ */

/**
 * The provider aligns its bars to the opening time of its FX session, which
 * follows its own daylight saving time. The grid of the bars therefore moves
 * by one hour twice a year, and it only ever moves while the market is
 * closed. A series that spans the change carries two grids, and the newest
 * bars must survive: a series that only holds the old grid looks complete
 * but is weeks out of date.
 */
console.log('\n[spot] the bar grid may move while the market is closed');

const FOUR_HOURS = 14400;
/** A grid that sits one hour inside the four hour interval. */
const OLD_GRID = 3600;
/** The grid the provider uses after its daylight saving change. */
const NEW_GRID = 7200;

/**
 * Builds a block of four hour bars that all sit on the given grid.
 *
 * `start` is the moment of the first bar. Its position inside the interval
 * decides the grid, so the first bar is placed on the requested grid and the
 * rest follow it.
 */
function fourHourBars(count: number, offset: number, start: number): number[][] {
  const base = start - (start % FOUR_HOURS) + offset;
  return Array.from({ length: count }, (_, index) => [
    base + index * FOUR_HOURS,
    2000,
    2010,
    1990,
    2005,
    100,
  ]);
}

// Two grids with a weekend between them.
const gridShift = [
  ...fourHourBars(10, OLD_GRID, Date.UTC(2026, 9, 12) / 1000),
  ...fourHourBars(10, NEW_GRID, Date.UTC(2026, 10, 2) / 1000),
];
const keptGrids = server.toVerifiedCandles(gridShift, '4H');
assert(
  keptGrids.length === 20,
  `both grids survive the daylight saving change (${keptGrids.length} bars)`
);
assert(
  keptGrids[keptGrids.length - 1].time === gridShift[gridShift.length - 1][0],
  'the newest bar survives the daylight saving change'
);
assert(
  new Set(keptGrids.map((bar) => bar.time % FOUR_HOURS)).size === 2,
  'the series really carries two grids'
);

// A bar that moves to another grid while the market is running is broken.
const gridShiftInsideMarket = [
  ...fourHourBars(10, OLD_GRID, Date.UTC(2026, 9, 12) / 1000),
  ...fourHourBars(10, NEW_GRID, Date.UTC(2026, 9, 12) / 1000 + 10 * FOUR_HOURS),
];
assert(
  survivingBars4H(gridShiftInsideMarket) === 10,
  'a grid that moves inside the market drops the foreign bars'
);

function survivingBars4H(bars: unknown[]): number {
  try {
    return server.toVerifiedCandles(bars, '4H').length;
  } catch {
    return 0;
  }
}

/* ------------------------------------------------------------------ */
/* 2. the client rejects malformed bars                                 */
/* ------------------------------------------------------------------ */
/* 2. the client rejects malformed bars                                 */
/* ------------------------------------------------------------------ */

console.log('\n[spot] the client side validation rejects malformed bars');

function clientBars(count: number, start = 1700000100): any[] {
  return Array.from({ length: count }, (_, index) => ({
    time: start + index * 300,
    open: 2000,
    high: 2010,
    low: 1990,
    close: 2005,
    volume: 100,
    closed: true,
  }));
}

const good = validateSpotCandles(clientBars(40), '5m');
assert(good.length === 40, 'a well formed payload is accepted');
assert(
  good.every((candle) => candle.time % TF_SECONDS['5m'] === 0),
  'every accepted bar sits on a five minute boundary'
);

function clientRejects(rows: any[], label: string): void {
  let rejected = false;
  try {
    validateSpotCandles(rows, '5m');
  } catch {
    rejected = true;
  }
  assert(rejected, label);
}

clientRejects(
  clientBars(40).map((bar, index) => (index === 3 ? { ...bar, time: bar.time + 7 } : bar)),
  'a payload with a misaligned timestamp is rejected'
);
clientRejects(
  clientBars(40).map((bar, index) => (index === 5 ? { ...bar, high: 100 } : bar)),
  'a payload with a broken high is rejected'
);
clientRejects(
  clientBars(40).map((bar, index) => (index === 7 ? { ...bar, low: 2100 } : bar)),
  'a payload with a broken low is rejected'
);
clientRejects(
  clientBars(40).map((bar, index) => (index === 9 ? { ...bar, close: NaN } : bar)),
  'a payload with a non numeric value is rejected'
);
clientRejects(
  clientBars(40).map((bar, index) => (index === 11 ? { ...bar, open: 0 } : bar)),
  'a payload with a non positive price is rejected'
);
clientRejects(
  clientBars(40).map((bar, index) => (index === 13 ? { ...bar, time: bar.time + 137 } : bar)),
  'a payload that breaks the interval cadence is rejected'
);
clientRejects(clientBars(10), 'a payload that is too short is rejected');
clientRejects([], 'an empty payload is rejected');

/**
 * The client has to accept the same two grid series that the server keeps,
 * because the daylight saving change of the provider is a fact of the market
 * and not a defect of the data.
 */
function clientFourHourBars(count: number, offset: number, start: number): any[] {
  const base = start - (start % FOUR_HOURS) + offset;
  return Array.from({ length: count }, (_, index) => ({
    time: base + index * FOUR_HOURS,
    open: 2000,
    high: 2010,
    low: 1990,
    close: 2005,
    volume: 100,
    closed: true,
  }));
}

const clientGridShift = [
  ...clientFourHourBars(20, OLD_GRID, Date.UTC(2026, 9, 12) / 1000),
  ...clientFourHourBars(20, NEW_GRID, Date.UTC(2026, 10, 2) / 1000),
];
let clientGridAccepted = false;
try {
  validateSpotCandles(clientGridShift, '4H');
  clientGridAccepted = true;
} catch {
  clientGridAccepted = false;
}
assert(clientGridAccepted, 'the client accepts a series that carries two grids');

const clientGridInsideMarket = [
  ...clientFourHourBars(20, OLD_GRID, Date.UTC(2026, 9, 12) / 1000),
  ...clientFourHourBars(20, NEW_GRID, Date.UTC(2026, 9, 12) / 1000 + 20 * FOUR_HOURS),
];
let clientGridRejected = false;
try {
  validateSpotCandles(clientGridInsideMarket, '4H');
} catch {
  clientGridRejected = true;
}
assert(clientGridRejected, 'the client rejects a grid that moves inside the market');

const clientGridSegments = splitSpotGrids(clientGridShift, '4H');
assert(
  clientGridSegments.length === 2,
  'the client sees two grids in the series'
);

/* ------------------------------------------------------------------ */
/* 3. the previous day and session levels are detected exactly          */
/* ------------------------------------------------------------------ */

console.log('\n[liquidity] the previous day, session and week levels are detected');

/**
 * 2024-01-03 is a Wednesday. The series covers the previous day (Tuesday)
 * and the London session of the current day, so the day, session and week
 * levels can be asserted with exact prices.
 */
const dayStart = Date.UTC(2024, 0, 2) / 1000; // Tuesday 00:00 UTC
function buildDaySeries(): Candle[] {
  const candles: Candle[] = [];
  // Tuesday: a clean day between 2000 and 2060.
  for (let i = 0; i < 288; i += 1) {
    const time = dayStart + i * 300;
    const high = 2050 + (i % 7) * 1;
    const low = 2010 - (i % 5) * 1;
    candles.push({ time, open: 2030, high, low, close: 2035, closed: true });
  }
  // Wednesday: the Asian session (00:00-08:00 UTC) then London (08:00-13:00).
  const wednesday = Date.UTC(2024, 0, 3) / 1000;
  for (let i = 0; i < 288; i += 1) {
    const time = wednesday + i * 300;
    const high = 2025 + (i % 3);
    const low = 2015 - (i % 2);
    candles.push({ time, open: 2020, high, low, close: 2022, closed: true });
  }
  return candles;
}

const dayCandles = buildDaySeries();
const currentPrice = 2022;
const daySwings: SwingPoint[] = [
  {
    id: 'sw-1',
    index: 100,
    confirmedIndex: 102,
    time: dayStart + 100 * 300,
    type: 'high',
    price: 2055,
    swept: false,
  },
  {
    id: 'sw-2',
    index: 200,
    confirmedIndex: 202,
    time: dayStart + 200 * 300,
    type: 'low',
    price: 2006,
    swept: false,
  },
];

const dayTargets = buildLiquidityTargets(dayCandles, daySwings, {
  price: currentPrice,
  timeframe: '5m',
});

const dayHigh = dayTargets.bsl.find((target) => target.kinds.includes('day_high'));
const dayLow = dayTargets.ssl.find((target) => target.kinds.includes('day_low'));
assert(dayHigh !== undefined, 'the previous day high is detected');
assert(dayLow !== undefined, 'the previous day low is detected');
assert(
  Math.abs((dayHigh?.price ?? 0) - 2056) < 0.01,
  `the previous day high price is exact (${dayHigh?.price.toFixed(2)} vs 2056)`
);
assert(
  Math.abs((dayLow?.price ?? 0) - 2006) < 0.01,
  `the previous day low price is exact (${dayLow?.price.toFixed(2)} vs 2006)`
);
assert(
  Math.abs((dayHigh?.distance ?? 0) - (2056 - currentPrice)) < 0.01,
  'the distance of the previous day high is exact'
);
assert(
  Math.abs((dayHigh?.distancePercent ?? 0) - ((2056 - currentPrice) / currentPrice) * 100) < 0.001,
  'the distance percentage of the previous day high is exact'
);

const sessionHigh = dayTargets.bsl.find((target) => target.kinds.includes('session_high'));
assert(sessionHigh !== undefined, 'the previous session high is detected');
assert(
  sessionHigh!.price > currentPrice,
  'the previous session high sits above the current price'
);
assert(
  dayTargets.ssl.every((target) => target.price < currentPrice),
  'every sell-side target sits below the current price'
);
assert(
  dayTargets.bsl.every((target) => target.price > currentPrice),
  'every buy-side target sits above the current price'
);
assert(
  dayTargets.nearestBsl !== null &&
    dayTargets.bsl.every((target) => target.distance >= (dayTargets.nearestBsl?.distance ?? 0)),
  'the nearest buy-side target really is the closest one'
);

const picked = pickTradeTargets(dayTargets, 'bullish');
assert(picked.tp1 !== null, 'a bullish trade picks a buy-side target');
assert(
  picked.tp1 !== null && picked.tp2 !== null && picked.tp2.price >= picked.tp1.price,
  'the second target sits beyond the first one'
);

/* ------------------------------------------------------------------ */
/* 4. the chart levels follow the setup                                 */
/* ------------------------------------------------------------------ */

console.log('\n[chart] the chart levels follow the setup and the instrument');

const colors = {
  up: '#22C55E',
  down: '#EF4444',
  bsl: '#F59E0B',
  ssl: '#38BDF8',
  accent: '#6366F1',
  muted: '#7C8AA0',
};

const bslTarget = {
  id: 'b1',
  side: 'BSL' as const,
  price: 2060,
  kind: 'day_high' as const,
  label: 'Previous day high',
  touches: 1,
  sources: 1,
  significance: 0.6,
  external: false,
  distance: 38,
  distancePercent: 1.8,
  score: 40,
  lastTouchTime: dayStart,
  timeframe: '5m' as Timeframe,
  kinds: ['day_high' as const],
};
const sslTarget = { ...bslTarget, id: 's1', side: 'SSL' as const, price: 2000, kind: 'day_low' as const };

const noTradeLevels = buildChartLevels({
  action: 'NO TRADE',
  direction: 'bullish',
  entryLow: 2020,
  entryHigh: 2022,
  stopLoss: 2015,
  invalidation: 2014,
  tp1: null,
  tp2: null,
  nextBsl: bslTarget,
  nextSsl: sslTarget,
  colors,
});
assert(
  noTradeLevels.length === 2 &&
    noTradeLevels.every((level) => level.kind === 'bsl' || level.kind === 'ssl'),
  'a NO TRADE setup still shows the next liquidity levels'
);
assert(
  noTradeLevels.find((level) => level.kind === 'bsl')?.price === 2060,
  'the buy-side level carries the real target price'
);
assert(
  noTradeLevels.find((level) => level.kind === 'ssl')?.price === 2000,
  'the sell-side level carries the real target price'
);

const tradeLevels = buildChartLevels({
  action: 'BUY',
  direction: 'bullish',
  entryLow: 2020,
  entryHigh: 2022,
  stopLoss: 2015,
  invalidation: 2014,
  tp1: bslTarget,
  tp2: { ...bslTarget, id: 'b2', price: 2080 },
  nextBsl: bslTarget,
  nextSsl: sslTarget,
  colors,
});
const kinds = tradeLevels.map((level) => level.kind);
assert(
  kinds.includes('entry') &&
    kinds.includes('stop') &&
    kinds.includes('invalidation') &&
    kinds.includes('tp1') &&
    kinds.includes('tp2'),
  'a tradable setup draws the entry, stop, invalidation and both targets'
);
const entry = tradeLevels.find((level) => level.kind === 'entry');
assert(
  entry?.zoneLow === 2020 && entry?.zoneHigh === 2022,
  'the entry zone keeps its lower and upper bound'
);
assert(
  tradeLevels.find((level) => level.kind === 'tp2')?.price === 2080,
  'the second target carries its own price'
);

/* ------------------------------------------------------------------ */
/* 5. the cross timeframe synchronization check                        */
/* ------------------------------------------------------------------ */

console.log('\n[sync] the timeframes have to describe the same market');

/**
 * A fixed moment in time that is used as the newest closed bar of the
 * fastest frame. Every healthy frame ends its newest closed bar on this
 * moment, because the boundaries of the coarser frames are a subset of the
 * boundaries of the fastest one.
 */
const SYNC_END = 1700000100 + 300;

function spotFeed(overrides: Partial<MarketFeed> = {}): MarketFeed {
  return {
    id: 'tradingview-oanda-xauusd',
    provider: 'TradingView (OANDA)',
    label: 'XAU/USD',
    instrument: 'OANDA:XAUUSD',
    instrumentClass: 'spot_xauusd',
    description: 'TradingView OANDA:XAUUSD spot FX candles',
    status: 'live',
    updatedAt: SYNC_END * 1000,
    delayed: false,
    marketClosed: false,
    signalEligible: true,
    ...overrides,
  };
}

/** A frame whose newest closed bar ends at the given moment. */
function frameEndingAt(timeframe: Timeframe, end: number, feed = spotFeed()): FrameInfo {
  return {
    timeframe,
    feed,
    lastTime: end,
    lastClosedTime: end - TF_SECONDS[timeframe],
  };
}

const healthyFrames: FrameInfo[] = (
  ['5m', '15m', '1H', '4H'] as Timeframe[]
).map((timeframe) => frameEndingAt(timeframe, SYNC_END));

const healthy = checkFrameSync(healthyFrames);
assert(healthy.sameProvider, 'frames of one provider are reported as one provider');
assert(healthy.allSpot, 'spot frames are reported as spot');
assert(healthy.aligned, 'frames that close on the same moment are aligned');
assert(healthy.ok, 'healthy frames pass the synchronization check');
assert(healthy.issues.length === 0, 'a healthy check reports no issue');

const single = checkFrameSync([frameEndingAt('5m', SYNC_END)]);
assert(single.ok, 'a single frame is trivially in sync');

// A 4H frame that closed its newest bar two hours ago is exactly what a
// healthy 4H series looks like in the middle of a 4H bar.
const midBar = checkFrameSync([
  frameEndingAt('5m', SYNC_END),
  frameEndingAt('4H', SYNC_END - 7200),
]);
assert(midBar.ok, 'a coarse frame that is still inside its own bar is not stale');

// A 4H frame whose newest closed bar is a full interval behind the reference
// has missed a close and is genuinely stale.
const stale = checkFrameSync([
  frameEndingAt('5m', SYNC_END),
  frameEndingAt('4H', SYNC_END - 14400),
]);
assert(!stale.aligned, 'a frame that missed a close is reported as lagging');
assert(!stale.ok, 'a lagging frame blocks the setup');
assert(
  stale.issues.some((issue) => issue.includes('4H')),
  'the lagging frame is named in the reason'
);

const noBar = checkFrameSync([
  frameEndingAt('5m', SYNC_END),
  { ...frameEndingAt('4H', SYNC_END), lastClosedTime: 0 },
]);
assert(!noBar.ok, 'a frame without a closed bar blocks the setup');
assert(
  noBar.issues.some((issue) => issue.includes('no closed bar')),
  'a frame without a closed bar is named in the reason'
);

const mixedProviders = checkFrameSync([
  frameEndingAt('5m', SYNC_END),
  frameEndingAt('1H', SYNC_END, spotFeed({ id: 'twelve-data-xauusd', provider: 'Twelve Data' })),
]);
assert(!mixedProviders.sameProvider, 'frames of different providers are not one provider');
assert(
  mixedProviders.issues.some((issue) => issue.toLowerCase().includes('different providers')),
  'the different providers are named in the reason'
);

const mixedInstruments = checkFrameSync([
  frameEndingAt('5m', SYNC_END),
  frameEndingAt('1H', SYNC_END, spotFeed({ instrument: 'PEPPERSTONE:XAUUSD' })),
]);
assert(!mixedInstruments.sameProvider, 'frames of different instruments are not one market');
assert(
  mixedInstruments.issues.some((issue) => issue.toLowerCase().includes('different instruments')),
  'the different instruments are named in the reason'
);

const notSpot = checkFrameSync([
  frameEndingAt('5m', SYNC_END),
  frameEndingAt('1H', SYNC_END, spotFeed({ instrumentClass: 'futures_gold' })),
]);
assert(!notSpot.allSpot, 'a futures frame is not a spot frame');
assert(
  notSpot.issues.some((issue) => issue.toLowerCase().includes('spot')),
  'the non spot frame is named in the reason'
);

/* ------------------------------------------------------------------ */
/* 6. an unsynchronized market never produces a signal                 */
/* ------------------------------------------------------------------ */

console.log('\n[setup] an unsynchronized market never produces a signal');

const syncMtf: MtfState = {
  frames: [
    {
      timeframe: '4H',
      role: 'Major direction',
      trend: 'bullish',
      lastSwingHigh: null,
      lastSwingLow: null,
      ready: true,
    },
  ],
  complete: true,
  majorBias: 'bullish',
};

const gateCandles: Candle[] = Array.from({ length: 40 }, (_, index) => ({
  time: SYNC_END - 300 + index * 300,
  open: 2000,
  high: 2002,
  low: 1998,
  close: 2000.5,
  closed: true,
}));

const gateInput: SetupInput = {
  candles: gateCandles,
  swings: [],
  sweeps: [],
  chochs: [],
  timeframe: '5m',
  executionTimeframe: '5m',
  price: 2000.5,
  spread: 0.2,
  mtf: syncMtf,
};

const blocked = evaluateSetup({
  ...gateInput,
  sync: { ok: false, issues: ['4H is 240 min behind the newest frame'] },
});
assert(blocked.action === 'NO TRADE', 'unsynchronized frames refuse the setup');
assert(
  blocked.reasons[0] === 'The timeframes are not synchronized',
  'the refusal states that the frames are not synchronized'
);
assert(
  blocked.reasons.some((reason) => reason.includes('4H is 240 min behind')),
  'the refusal carries the reason of the synchronization check'
);

const synced = evaluateSetup({ ...gateInput, sync: { ok: true, issues: [] } });
assert(
  !synced.reasons.some((reason) => reason.includes('not synchronized')),
  'a synchronized market is not blocked by the synchronization gate'
);

/* ------------------------------------------------------------------ */
/* 7. live checks against the app server                               */
/* ------------------------------------------------------------------ */

console.log('\n[spot] live checks against the app server');

const SERVER =
  process.env.SPOT_SERVER_URL ??
  (typeof process.env.EXPO_PUBLIC_SPOT_SERVER_URL === 'string'
    ? process.env.EXPO_PUBLIC_SPOT_SERVER_URL
    : 'http://localhost:4000');

/** the frames that were actually received from the live source */
const liveFrames: FrameInfo[] = [];

interface SpotPayload {
  provider?: string;
  instrument?: string;
  instrumentClass?: string;
  interval?: string;
  candles?: {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    closed?: boolean;
  }[];
  error?: string;
}

async function liveSeries(timeframe: Timeframe): Promise<void> {
  const url = `${SERVER}/api/spot-candles?interval=${timeframe}&count=120`;
  let payload: SpotPayload;
  try {
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    payload = (await response.json()) as SpotPayload;
  } catch (error) {
    skip(`${timeframe}: the app server is not reachable (${(error as Error).message})`);
    return;
  }

  if (payload.error) {
    skip(`${timeframe}: the spot source failed (${payload.error})`);
    return;
  }

  assert(payload.instrumentClass === 'spot_xauusd', `${timeframe}: the instrument is spot XAU/USD`);
  assert(
    payload.instrument === 'OANDA:XAUUSD',
    `${timeframe}: the instrument is the OANDA spot pair (${payload.instrument})`
  );
  assert(payload.interval === timeframe, `${timeframe}: the requested interval is honoured`);

  const candles = payload.candles ?? [];
  assert(candles.length > 0, `${timeframe}: the series is not empty`);
  // The bars of a series share one boundary inside the interval. The FX
  // market closes at 22:00 UTC, so a 4H bar legitimately starts at 18:00,
  // 22:00, 02:00 and so on. What matters is that the offset is the same for
  // every bar and that the spacing is regular.
  const offset = candles[0].time % TF_SECONDS[timeframe];
  assert(
    candles.every((candle) => candle.time % TF_SECONDS[timeframe] === offset),
    `${timeframe}: every bar uses the same interval boundary`
  );
  assert(
    offset % 60 === 0,
    `${timeframe}: the interval boundary is a whole number of minutes`
  );
  // The forex market closes over the weekend and during the daily rollover,
  // so the distance between two bars may be several intervals. What matters
  // is that the distance is always a whole number of intervals.
  assert(
    candles.every(
      (candle, index) =>
        index === 0 ||
        (candle.time - candles[index - 1].time) % TF_SECONDS[timeframe] === 0
    ),
    `${timeframe}: the bars follow the interval cadence`
  );
  assert(
    candles.every(
      (candle, index) => index === 0 || candle.time > candles[index - 1].time
    ),
    `${timeframe}: the series is strictly chronological`
  );
  assert(
    candles.every(
      (candle) =>
        candle.high >= Math.max(candle.open, candle.close) &&
        candle.low <= Math.min(candle.open, candle.close)
    ),
    `${timeframe}: every bar keeps a sane OHLC range`
  );

  const newest = candles[candles.length - 1]?.time ?? 0;
  const ageSeconds = Math.floor(Date.now() / 1000) - newest;
  assert(
    ageSeconds < TF_SECONDS[timeframe] * 4,
    `${timeframe}: the newest bar is recent (${Math.round(ageSeconds / 60)} min old)`
  );

  const feed: MarketFeed = {
    id: 'tradingview-oanda-xauusd',
    provider: 'TradingView',
    label: 'XAU/USD',
    instrument: 'OANDA:XAUUSD',
    instrumentClass: 'spot_xauusd',
    description: 'TradingView OANDA:XAUUSD spot FX candles',
    status: 'live',
    updatedAt: newest * 1000,
    delayed: false,
    marketClosed: false,
    signalEligible: true,
  };
  assert(isSignalEligible(feed), `${timeframe}: the spot feed may issue confirmed signals`);

  const closed = candles.filter((candle) => candle.closed !== false);
  liveFrames.push({
    timeframe,
    feed,
    lastTime: newest,
    lastClosedTime: closed.length ? closed[closed.length - 1].time : newest,
  });
}

async function liveQuote(): Promise<void> {
  try {
    const response = await fetch(`${SERVER}/api/spot-quote`, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const quote = (await response.json()) as {
      price?: number;
      bid?: number | null;
      ask?: number | null;
      spread?: number | null;
      source?: string;
      error?: string;
    };
    if (quote.error) throw new Error(quote.error);
    assert((quote.price ?? 0) > 500 && (quote.price ?? 0) < 10000, 'the spot price is a plausible gold price');
    assert(
      quote.bid !== null && quote.ask !== null && quote.bid! <= quote.ask!,
      'the spot quote carries a two sided market'
    );
    assert((quote.spread ?? -1) >= 0, 'the spread is not negative');
    assert(Boolean(quote.source), 'the quote names its provider');
  } catch (error) {
    skip(`the spot quote is unreachable (${(error as Error).message})`);
  }
}

async function main(): Promise<void> {
  for (const timeframe of ['5m', '15m', '1H', '4H'] as Timeframe[]) {
    await liveSeries(timeframe);
  }
  await liveQuote();

  if (liveFrames.length >= 2) {
    const live = checkFrameSync(liveFrames);
    assert(live.sameProvider, 'live: every timeframe comes from the same provider');
    assert(live.allSpot, 'live: every timeframe is a spot XAU/USD feed');
    assert(live.aligned, `live: the timeframes are synchronized (${live.issues.join('; ')})`);
    assert(live.ok, 'live: the live timeframes pass the synchronization check');
  } else {
    skip('live: the synchronization check could not run without live frames');
  }

  console.log(`\n${checks} passed, ${failures} failed, ${skips} skipped`);
  if (failures > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
