import type { Candle } from '../types';
import { mergeCandle } from '../components/chartViewport';
import type { SpotStreamBarEvent } from './spotStream';

/**
 * The aggregation of the streamed bars.
 *
 * The provider publishes the forming bar of every timeframe several times a
 * second and the bar that just closed. The rules of this module make sure
 * that the series on screen is always the series of the provider:
 *
 *  - the forming bar is updated in place, it never becomes a second candle,
 *  - a new candle is only created when the provider publishes one, which
 *    happens exactly at the boundary of the interval,
 *  - a candle that is closed is never rewritten by a later event,
 *  - an event that arrives out of order is ignored,
 *  - a gap in the series is reported, so the history can be fetched again.
 *
 * The module is free of React and of react-native so it can be unit tested.
 */

export interface AggregationResult {
  /** the series after the event */
  candles: Candle[];
  /** true when the series changed */
  changed: boolean;
  /** true when the event was ignored because it was older than the series */
  stale: boolean;
  /** true when the event closed a candle */
  closed: boolean;
  /** true when the event skipped a candle */
  gap: boolean;
}

const EMPTY: AggregationResult = {
  candles: [],
  changed: false,
  stale: false,
  closed: false,
  gap: false,
};

/**
 * Checks that a bar sits on the boundary of its interval.
 *
 * The boundary of the provider follows the opening time of its FX session, so
 * the check is made against the previous bar of the series instead of against
 * the clock.
 */
function isOnBoundary(time: number, previousTime: number | null, seconds: number): boolean {
  if (previousTime === null) return time % 60 === 0;
  const gap = time - previousTime;
  if (gap <= 0) return false;
  // The bar has to be a whole number of intervals behind the previous bar.
  // A grid that moved by an hour (the daylight saving time of the provider)
  // is a whole number of intervals for every interval but the four hour one.
  if (gap % seconds === 0) return true;
  return gap % 3600 === 0 && gap >= 3600;
}

/**
 * Applies a streamed bar event to a series.
 *
 * The series is never changed in place: a new array is returned, so the
 * interface can rely on the identity of the array to decide what to redraw.
 */
export function applyBarEvent(
  candles: Candle[],
  event: SpotStreamBarEvent,
  seconds: number
): AggregationResult {
  const incoming = event.bar;
  if (!incoming || !Number.isFinite(incoming.time)) return EMPTY;
  if (![incoming.open, incoming.high, incoming.low, incoming.close].every((value) =>
    Number.isFinite(value)
  )) {
    return EMPTY;
  }
  if (incoming.open <= 0 || incoming.close <= 0) return EMPTY;
  if (incoming.high < incoming.low) return EMPTY;
  if (incoming.high < Math.max(incoming.open, incoming.close)) return EMPTY;
  if (incoming.low > Math.min(incoming.open, incoming.close)) return EMPTY;

  // The provider states whether the bar is still forming. A bar that it
  // reports as closed is closed, and a bar it reports as forming stays open.
  const next: Candle = {
    time: incoming.time,
    open: incoming.open,
    high: incoming.high,
    low: incoming.low,
    close: incoming.close,
    volume: Number.isFinite(incoming.volume) ? incoming.volume : undefined,
    closed: incoming.closed === true,
  };

  if (!candles.length) {
    return { ...EMPTY, candles: [next], changed: true };
  }

  const last = candles[candles.length - 1];

  // The event belongs to a candle that is older than the newest one. The
  // series already holds the newer candle, so the event is ignored. A closed
  // candle is never rewritten with older data.
  if (incoming.time < last.time) {
    return { ...EMPTY, candles, stale: true };
  }

  // The event belongs to the candle that is already on screen.
  if (incoming.time === last.time) {
    const merged = mergeCandle(last, next);
    const unchanged =
      merged.open === last.open &&
      merged.high === last.high &&
      merged.low === last.low &&
      merged.close === last.close &&
      merged.volume === last.volume &&
      merged.closed === last.closed;
    if (unchanged) return { ...EMPTY, candles };
    const out = candles.slice();
    out[out.length - 1] = merged;
    return { ...EMPTY, candles: out, changed: true, closed: merged.closed && !last.closed };
  }

  // The provider published a new bar. It has to sit a whole number of
  // intervals behind the previous one, otherwise the series is broken.
  if (!isOnBoundary(incoming.time, last.time, seconds)) {
    return { ...EMPTY, candles, stale: true };
  }

  // A span that covers a weekend is a closure of the market, not a hole in the
  // data, so it is not reported as a gap.
  const gap =
    incoming.time - last.time > seconds &&
    !isMarketClosure(last.time, incoming.time, seconds);

  // The bar that is now behind the forming bar is closed. The provider
  // publishes its final numbers with the event, so the closed candle is
  // taken over exactly as the provider ended it.
  const out = candles.slice();
  let closed = false;
  const previous = event.previous;
  if (previous && previous.time === last.time) {
    const finalized: Candle = {
      time: previous.time,
      open: previous.open,
      high: Math.max(previous.high, previous.low),
      low: Math.min(previous.high, previous.low),
      close: previous.close,
      volume: Number.isFinite(previous.volume) ? previous.volume : last.volume,
      closed: true,
    };
    out[out.length - 1] = finalized;
    closed = true;
  } else {
    out[out.length - 1] = { ...last, closed: true };
    closed = true;
  }

  out.push(next);
  return { candles: out, changed: true, stale: false, closed, gap };
}

/**
 * The market closure of the spot foreign exchange market.
 *
 * The market is closed in two ways:
 *
 *  - from Friday evening until Sunday evening, so a series that covers a week
 *    has a span without bars,
 *  - for one hour every day, when the provider closes its session and opens it
 *    again an hour later. The break sits at 21:00 UTC in the summer time of
 *    the provider and at 22:00 UTC in the winter time, so the session opens
 *    again at 22:00 or at 23:00 UTC.
 *
 * Both are closures of the market and not holes in the data. A closure is
 * never reported as a missing candle, because the missing candles never
 * existed and a history that waits for them could never be complete.
 *
 * The check looks at the days the span covers: a span that contains a Saturday
 * or a Sunday belongs to a weekend closure. A span of exactly one hour that
 * ends at the reopening of the session belongs to the daily break.
 */
export function isMarketClosure(
  fromSeconds: number,
  toSeconds: number,
  intervalSeconds = 900
): boolean {
  if (toSeconds <= fromSeconds) return false;
  const day = 86400;
  const start = Math.floor(fromSeconds / day);
  const end = Math.floor(toSeconds / day);
  for (let index = start; index <= end; index += 1) {
    // 1970-01-01 was a Thursday, so the weekday of a day is its index plus 4.
    const weekday = (index + 4) % 7;
    // 0 is Sunday and 6 is Saturday.
    if (weekday === 0 || weekday === 6) return true;
  }
  return isSessionBreak(fromSeconds, toSeconds, intervalSeconds);
}

/**
 * The closure of the trading session of the provider.
 *
 * The provider closes its session every day and opens it again an hour later.
 * The close sits at 21:00 UTC in the summer time of the provider and at
 * 22:00 UTC in its winter time, so the session opens again at 22:00 or at
 * 23:00 UTC. On a holiday the provider closes earlier, so the closure can
 * last up to five hours.
 *
 * A closure is recognized by its end: the session opens again exactly at the
 * hour boundary of 22:00 or 23:00 UTC, and the closed time between the two
 * bars is between 45 minutes and five hours. A span that ends at another
 * moment is a hole in the data and not a closure.
 */
export function isSessionBreak(
  fromSeconds: number,
  toSeconds: number,
  intervalSeconds = 900
): boolean {
  if (toSeconds <= fromSeconds) return false;
  if (toSeconds % 3600 !== 0) return false;
  const missing = toSeconds - fromSeconds - intervalSeconds;
  if (missing < 2700 || missing > 18000) return false;
  const hour = Math.floor((toSeconds % 86400) / 3600);
  return hour === 22 || hour === 23;
}

/**
 * Finds the times of the candles that are missing from a series.
 *
 * A gap appears when the provider published a bar that is more than one
 * interval behind the previous one, which happens after a reconnect. The
 * times that are missing are the boundaries between the two bars.
 *
 * A span that covers a weekend is a closure of the market and not a gap, so it
 * is not reported.
 */
export function findMissingCandles(
  candles: Candle[],
  seconds: number
): { from: number; to: number; count: number } | null {
  if (candles.length < 2) return null;
  for (let index = 1; index < candles.length; index += 1) {
    const gap = candles[index].time - candles[index - 1].time;
    if (gap <= seconds) continue;
    if (isMarketClosure(candles[index - 1].time, candles[index].time, seconds)) continue;
    return {
      from: candles[index - 1].time + seconds,
      to: candles[index].time - seconds,
      count: Math.round(gap / seconds) - 1,
    };
  }
  return null;
}

/**
 * The time of the boundary at which the next candle of the interval starts.
 *
 * The provider publishes the close time of the forming bar, which is the
 * exact moment the next bar is born. The value is used to tell whether the
 * forming bar has to be closed even when no new bar has arrived yet.
 */
export function boundaryPassed(barCloseTime: number | null, nowMs: number): boolean {
  if (!barCloseTime) return false;
  return nowMs >= barCloseTime * 1000;
}

/**
 * The signature of the closed part of a series.
 *
 * The signal engines only ever look at candles that were closed, so the
 * result of a replay only changes when the set of closed candles changes.
 * The signature is that set, so the expensive work can be reused while the
 * forming candle grows.
 */
export function closedSignature(candles: Candle[]): string {
  let count = 0;
  let lastTime = 0;
  let lastClose = 0;
  for (const candle of candles) {
    if (!candle.closed) continue;
    count += 1;
    lastTime = candle.time;
    lastClose = candle.close;
  }
  return `${count}|${lastTime}|${lastClose}`;
}

/**
 * The closed candles of a series.
 *
 * The engines ignore a candle that is still forming, so only the closed part
 * of the series has to be replayed.
 */
export function closedCandles(candles: Candle[]): Candle[] {
  const out: Candle[] = [];
  for (const candle of candles) {
    if (candle.closed) out.push(candle);
  }
  return out;
}
