import type { Timeframe } from '../constants';
import { TF_SECONDS } from '../constants';
import { resolveServerBaseUrl } from './serverUrl';
import type { Candle } from '../types';
import { classifyFeedStatus, type CandleSeries, type MarketFeed } from './types';
import {
  DEFAULT_INSTRUMENT_ID,
  getInstrument,
  type InstrumentConfig,
  type InstrumentId,
} from './instruments';

/**
 * Genuine spot candles served by the app's own dev server.
 *
 * The TradingView chart websocket only accepts requests that carry a
 * TradingView owned Origin header, which a browser cannot set. The dev
 * server therefore performs the websocket request server side and exposes
 * the verified series here. The app still validates every bar before it is
 * used, and the feed is only marked signal eligible when the instrument
 * identity, the bar boundaries and the timestamps all check out.
 *
 * Every market has its own endpoint, its own identity and its own
 * validation, so the data of two markets can never be mixed.
 */
const ENDPOINT = '/api/spot-candles';

/**
 * The feed identity of a market.
 *
 * The identity is what proves that the bars on screen really belong to the
 * market that was selected, so it is built from the instrument registry.
 */
export function spotProxyFeed(instrumentId: InstrumentId = DEFAULT_INSTRUMENT_ID): MarketFeed {
  const config = getInstrument(instrumentId);
  return {
    id: `tradingview-${config.providerInstrument.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    provider: config.provider,
    label: config.symbol,
    instrument: config.providerInstrument,
    instrumentClass: config.instrumentClass,
    description: config.description,
    status: 'live',
    updatedAt: null,
    delayed: false,
    marketClosed: false,
    signalEligible: false,
  };
}

/**
 * The feed of the market the app starts with.
 */
export const SPOT_PROXY_FEED: MarketFeed = spotProxyFeed(DEFAULT_INSTRUMENT_ID);

/**
 * Base URL of the machine that serves the app.
 *
 * On web the app and the API share an origin, so a relative path is enough.
 * On native the bundle is served by the dev server, whose address is in the
 * Expo config. Nothing is hardcoded to a host.
 */
function resolveBaseUrl(): string {
  return resolveServerBaseUrl();
}

interface SpotProxyResponse {
  provider?: string;
  instrument?: string;
  instrumentId?: string;
  instrumentClass?: string;
  description?: string;
  interval?: string;
  candles?: {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number;
    closed?: boolean;
  }[];
  error?: string;
}

/**
 * The shortest gap that may separate two grids.
 *
 * The provider aligns its bars to the opening time of its FX session, which
 * follows the daylight saving time of its own country. The grid of the bars
 * therefore moves by one hour twice a year, and it only ever moves while the
 * market is closed. A gap of less than six hours can never be a market
 * closure, so a bar that changes the grid inside such a gap is broken data.
 */
const MIN_GRID_SHIFT_GAP = 6 * 60 * 60;

/**
 * One block of bars that share the same boundary inside the interval.
 */
export interface SpotGridSegment {
  /** the boundary of the block, in seconds inside the interval */
  offset: number;
  /** the number of bars in the block */
  count: number;
  /** the start of the first bar of the block */
  start: number;
  /** the end of the last bar of the block */
  end: number;
}

/**
 * Splits a series into the blocks of bars that share one boundary.
 *
 * The provider aligns its bars to the opening time of its FX session, which
 * follows the daylight saving time of its own country. The grid of the bars
 * therefore moves by one hour twice a year, and it only ever moves while the
 * market is closed. A series that spans a year carries two grids.
 */
export function splitSpotGrids(
  candles: { time: number }[],
  timeframe: Timeframe
): SpotGridSegment[] {
  const seconds = TF_SECONDS[timeframe];
  const segments: SpotGridSegment[] = [];
  for (const candle of candles) {
    const offset = ((candle.time % seconds) + seconds) % seconds;
    const last = segments[segments.length - 1];
    if (last && last.offset === offset) {
      last.count += 1;
      last.end = candle.time;
      continue;
    }
    segments.push({ offset, count: 1, start: candle.time, end: candle.time });
  }
  return segments;
}

/**
 * Validates the payload of the spot endpoint.
 *
 * Every bar must satisfy the OHLC relations and sit on a boundary that is a
 * whole number of minutes.
 *
 * Inside a block of bars that share one boundary, the spacing has to follow
 * the interval cadence. The boundary may only move while the market is
 * closed, so a block change inside a short gap breaks the series. A payload
 * that breaks any of these rules is rejected outright, because a mislabelled
 * or malformed series must never reach the signal engine.
 *
 * A market that trades around the clock has one fixed grid, so any block
 * change is broken data there.
 */
export function validateSpotCandles(
  rows: SpotProxyResponse['candles'],
  timeframe: Timeframe,
  options: { continuous?: boolean } = {}
): Candle[] {
  const continuous = options.continuous ?? false;
  if (!Array.isArray(rows) || !rows.length) throw new Error('empty series');

  const parsed = rows.map((row, index) => {
    const time = Number(row?.time);
    const open = Number(row?.open);
    const high = Number(row?.high);
    const low = Number(row?.low);
    const close = Number(row?.close);
    if (![time, open, high, low, close].every((value) => Number.isFinite(value))) {
      throw new Error(`spot bar ${index} carries a non numeric value`);
    }
    if (open <= 0 || high <= 0 || low <= 0 || close <= 0) {
      throw new Error(`spot bar ${index} carries a non positive price`);
    }
    if (high < low) {
      throw new Error(`spot bar ${index} has a high below its low`);
    }
    if (high < Math.max(open, close) || low > Math.min(open, close)) {
      throw new Error(`spot bar ${index} breaks the OHLC range`);
    }
    return {
      time,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(Number(row?.volume)) ? Number(row?.volume) : undefined,
      closed: row?.closed !== false,
    };
  });

  const seconds = TF_SECONDS[timeframe];

  for (const bar of parsed) {
    const offset = ((bar.time % seconds) + seconds) % seconds;
    if (offset % 60 !== 0) {
      throw new Error(`spot bar at ${bar.time} is not on a whole minute boundary`);
    }
  }

  // The bars are grouped into runs that share one boundary. Two bars that
  // share a boundary are always a whole number of intervals apart, so a run
  // is a continuous block of one grid.
  const runs: { offset: number; bars: typeof parsed }[] = [];
  for (const bar of parsed) {
    const offset = ((bar.time % seconds) + seconds) % seconds;
    const current = runs[runs.length - 1];
    if (current && current.offset === offset) {
      current.bars.push(bar);
      continue;
    }
    runs.push({ offset, bars: [bar] });
  }

  const candles: Candle[] = [];
  for (const run of runs) {
    const first = run.bars[0];
    const previous = candles[candles.length - 1];
    if (previous) {
      const gap = first.time - previous.time;
      if (gap <= 0) throw new Error('spot bars are not strictly chronological');
      if (continuous) {
        // A market that trades around the clock has exactly one grid.
        const previousOffset = ((previous.time % seconds) + seconds) % seconds;
        if (run.offset !== previousOffset) {
          throw new Error(`spot bar at ${first.time} changes the ${timeframe} grid`);
        }
      } else if (gap < MIN_GRID_SHIFT_GAP) {
        // The grid may only move while the market is closed.
        throw new Error(`spot bar at ${first.time} changes the ${timeframe} grid inside the market`);
      }
    }
    for (let index = 0; index < run.bars.length; index += 1) {
      const bar = run.bars[index];
      if (index > 0) {
        const previousBar = run.bars[index - 1];
        const gap = bar.time - previousBar.time;
        if (gap <= 0) throw new Error('spot bars are not strictly chronological');
        if (gap % seconds !== 0) {
          throw new Error(`spot bar at ${bar.time} does not follow the ${timeframe} cadence`);
        }
      }
      candles.push(bar);
    }
  }

  if (candles.length < 30) throw new Error(`spot response too short (${candles.length} bars)`);
  return candles;
}

/**
 * Fetches and verifies the genuine spot series of a market.
 */
export async function fetchSpotProxySeries(
  timeframe: Timeframe,
  count: number,
  instrumentId: InstrumentId = DEFAULT_INSTRUMENT_ID
): Promise<CandleSeries> {
  const config = getInstrument(instrumentId);
  const base = resolveBaseUrl();
  const url = `${base}${ENDPOINT}?instrument=${encodeURIComponent(
    config.id
  )}&interval=${timeframe}&count=${Math.min(Math.max(count, 30), 1000)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  let payload: SpotProxyResponse;
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    payload = (await response.json()) as SpotProxyResponse;
  } finally {
    clearTimeout(timer);
  }

  if (payload?.error) throw new Error(payload.error);

  // Identity check: the payload must really be the market that was asked for.
  if (payload?.instrumentClass !== config.instrumentClass) {
    throw new Error(`unexpected instrument class "${payload?.instrumentClass ?? 'unknown'}"`);
  }
  if (payload?.instrument !== config.providerInstrument) {
    throw new Error(`unexpected instrument "${payload?.instrument ?? 'unknown'}"`);
  }
  if (payload?.interval && payload.interval !== timeframe) {
    throw new Error(`unexpected interval "${payload.interval}"`);
  }

  const candles = validateSpotCandles(payload.candles, timeframe, {
    continuous: config.continuous,
  });

  // Freshness: the newest bar must belong to the current interval window.
  const nowSeconds = Math.floor(Date.now() / 1000);
  const newest = candles[candles.length - 1].time;
  if (nowSeconds - newest > TF_SECONDS[timeframe] * 4) {
    throw new Error(`spot data is stale (${Math.round((nowSeconds - newest) / 60)} min old)`);
  }

  const closed = candles.filter((candle) => candle.closed);
  const lastClosedTime = closed.length ? closed[closed.length - 1].time * 1000 : 0;
  const lastUpdate = candles[candles.length - 1].time * 1000;
  const { status, delayed, marketClosed } = classifyFeedStatus(
    lastUpdate,
    TF_SECONDS[timeframe],
    Date.now(),
    new Date(),
    config.continuous
  );

  const feed: MarketFeed = {
    ...spotProxyFeed(instrumentId),
    provider: payload.provider
      ? `${payload.provider} (${config.providerInstrument})`
      : config.provider,
    description: payload.description ?? config.description,
    status,
    updatedAt: lastUpdate,
    delayed,
    marketClosed,
    signalEligible: true,
  };

  return { candles, feed, lastClosedTime, lastUpdate };
}

export type { InstrumentConfig };
