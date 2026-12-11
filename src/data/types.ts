import type { Timeframe } from '../constants';
import type { Candle } from '../types';

/**
 * `live`      - the provider is publishing current data
 * `delayed`   - the provider is publishing, but the newest data is old
 * `closed`    - the market itself is closed (weekend or holiday), so the
 *               newest bar is the last one of the previous session
 * `unavailable` - the provider could not be reached
 */
export type FeedStatus = 'live' | 'delayed' | 'closed' | 'unavailable';

/**
 * The real class of the instrument behind a feed.
 * Only a feed whose class matches the selected market may produce confirmed
 * signals for that market.
 */
export type InstrumentClass =
  | 'spot_xauusd'
  | 'spot_btcusdt'
  | 'futures_gold'
  | 'tokenized_gold'
  | 'price_only';

export const INSTRUMENT_CLASS_LABEL: Record<InstrumentClass, string> = {
  spot_xauusd: 'Spot XAU/USD',
  spot_btcusdt: 'Spot BTC/USDT',
  futures_gold: 'Gold futures',
  tokenized_gold: 'Tokenized gold',
  price_only: 'Price only',
};

export interface MarketFeed {
  id: string;
  /** human readable provider name, e.g. "Twelve Data" */
  provider: string;
  label: string;
  /** the instrument exactly as the provider trades it */
  instrument: string;
  instrumentClass: InstrumentClass;
  description: string;
  status: FeedStatus;
  /** provider timestamp of the newest data point (unix ms) */
  updatedAt: number | null;
  /** true when the provider is known to be delayed */
  delayed: boolean;
  /** true when the market is closed (weekend or holiday) */
  marketClosed: boolean;
  /** true when confirmed XAU/USD signals may be issued from this feed */
  signalEligible: boolean;
}

/**
 * Decides whether a feed is live, closed or stale.
 *
 * Gold CFDs and COMEX futures are closed from Friday evening to Sunday
 * evening. During that window the newest bar is simply the last bar of the
 * previous session, which is not the same thing as a delayed feed and must
 * not be shown as one.
 *
 * The wall clock decides the weekend (closed from Friday 22:00 UTC to
 * Sunday 22:00 UTC). Staleness on top of that decides whether the provider
 * itself has fallen behind.
 */
export function isWeekendClosed(now: Date = new Date()): boolean {
  const day = now.getUTCDay();
  const hour = now.getUTCHours();
  if (day === 6) return true;
  if (day === 0) return hour < 22;
  if (day === 5) return hour >= 22;
  return false;
}

export function classifyFeedStatus(
  lastUpdateMs: number | null,
  barSeconds: number,
  nowMs: number = Date.now(),
  now: Date = new Date(),
  continuous: boolean = false
): { status: FeedStatus; delayed: boolean; marketClosed: boolean } {
  if (!lastUpdateMs) {
    return { status: 'unavailable', delayed: false, marketClosed: false };
  }
  const ageMs = nowMs - lastUpdateMs;
  const barMs = barSeconds * 1000;
  // A market that trades around the clock is never closed on the weekend.
  const weekendClosed = continuous ? false : isWeekendClosed(now);

  if (ageMs <= barMs * 1.5) {
    return { status: 'live', delayed: false, marketClosed: weekendClosed };
  }
  if (weekendClosed) {
    // The session is over, so an old bar is expected and is not a fault.
    return { status: 'closed', delayed: false, marketClosed: true };
  }
  if (ageMs <= Math.max(barMs * 24, 24 * 60 * 60 * 1000)) {
    // Older than a bar but less than a day: the market is between sessions
    // or the provider is a little behind.
    return { status: 'delayed', delayed: true, marketClosed: false };
  }
  // More than a day without a new bar while the market is open: the provider
  // has stopped publishing.
  return { status: 'closed', delayed: true, marketClosed: false };
}

/**
 * The symbol shown as the headline of the app.
 *
 * Gold futures and spot gold are both XAU/USD priced, so they are presented
 * under the pair the app analyses. The provider ticker (GC=F, PEPPERSTONE:XAUUSD)
 * stays visible on the line underneath, and tokenized gold keeps its own
 * symbol because it is not XAU/USD at all.
 */
export function displaySymbol(feed: MarketFeed | null | undefined): string {
  if (!feed) return 'XAU/USD';
  if (feed.instrumentClass === 'spot_xauusd' || feed.instrumentClass === 'futures_gold') {
    return 'XAU/USD';
  }
  if (feed.instrumentClass === 'spot_btcusdt') {
    return 'BTC/USDT';
  }
  return feed.instrument;
}

export interface CandleSeries {
  candles: Candle[];
  feed: MarketFeed;
  /** unix ms timestamp of the newest closed candle */
  lastClosedTime: number;
  /** unix ms timestamp of the newest (possibly still forming) candle */
  lastUpdate: number;
}

export interface Quote {
  symbol: string;
  price: number;
  changePercent: number | null;
  high24h: number | null;
  low24h: number | null;
  source: string;
  updatedAt: number;
  /** best bid, when the provider publishes a two sided market */
  bid: number | null;
  /** best ask, when the provider publishes a two sided market */
  ask: number | null;
  /** spread in price units (ask - bid) */
  spread: number | null;
  /** spread expressed in percent of the mid price */
  spreadPercent: number | null;
  /** true when the quote is known to be delayed */
  delayed: boolean;
}

export const OKX_TIMEFRAME: Record<Timeframe, string> = {
  '5m': '5m',
  '15m': '15m',
  '1H': '1H',
  '4H': '4H',
};

export const KRAKEN_TIMEFRAME: Record<Timeframe, number> = {
  '5m': 5,
  '15m': 15,
  '1H': 60,
  '4H': 240,
};

/** Yahoo / Twelve Data style interval names per app timeframe */
export const YAHOO_INTERVAL: Record<Timeframe, string> = {
  '5m': '5m',
  '15m': '15m',
  '1H': '60m',
  '4H': '60m',
};

export const TWELVE_INTERVAL: Record<Timeframe, string> = {
  '5m': '5min',
  '15m': '15min',
  '1H': '1h',
  '4H': '4h',
};

export function toCandle(
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number | undefined,
  closed: boolean
): Candle {
  return { time, open, high, low, close, volume, closed };
}

/**
 * Aggregate candles into a higher timeframe. Used when the upstream provider
 * does not serve the requested interval directly (Yahoo has no 4h bar).
 */
export function resample(candles: Candle[], seconds: number): Candle[] {
  if (!candles.length) return [];
  const buckets = new Map<number, Candle>();
  for (const candle of candles) {
    const bucket = Math.floor(candle.time / seconds) * seconds;
    const existing = buckets.get(bucket);
    if (!existing) {
      buckets.set(bucket, { ...candle, time: bucket });
      continue;
    }
    existing.high = Math.max(existing.high, candle.high);
    existing.low = Math.min(existing.low, candle.low);
    existing.close = candle.close;
    existing.volume = (existing.volume ?? 0) + (candle.volume ?? 0);
    existing.closed = existing.closed && candle.closed;
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}
