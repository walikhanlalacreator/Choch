import type { Candle } from '../types';

/**
 * Pure helpers for the interactive chart viewport.
 *
 * Everything in this module is free of React and of react-native so it can be
 * unit tested (see scripts/test-chart.ts).
 */

/** horizontal padding inside the plot area */
export const PAD_LEFT = 8;
/** width of the price axis that is pinned to the right of the plot */
export const AXIS_WIDTH = 62;
/** free space that is kept between the newest candle and the price axis */
export const RIGHT_MARGIN = 10;
/** smallest / largest distance between two candles in pixels */
export const MIN_BAR_WIDTH = 2;
export const MAX_BAR_WIDTH = 26;
/** distance between two candles used when the chart is opened */
export const DEFAULT_BAR_WIDTH = 6;

/**
 * The start of the interval a candle belongs to.
 *
 * Two candles of the same interval always share the same bucket, no matter
 * how the provider rounded the timestamps.
 */
export function bucketStart(time: number, tfSeconds: number): number {
  if (!tfSeconds || !Number.isFinite(time)) return time;
  return Math.floor(time / tfSeconds) * tfSeconds;
}

/**
 * Merges a freshly received candle into the candle that is already known.
 *
 * A candle that is still forming keeps its original open (the price of the
 * first tick) and only ever grows. A candle that the provider reports as
 * closed stays closed, even when an older report still had it open.
 */
export function mergeCandle(previous: Candle, next: Candle): Candle {
  const closed = previous.closed || next.closed;
  return {
    time: Math.min(previous.time, next.time),
    // A candle that is still forming keeps the open of its first tick. A
    // candle the provider closes is taken over as it is reported.
    open: next.closed ? next.open : previous.open,
    high: Math.max(previous.high, next.high),
    low: Math.min(previous.low, next.low),
    close: next.close,
    volume: next.volume ?? previous.volume,
    closed,
  };
}

/**
 * Merges the newest candle of a fresh series into the series on screen.
 *
 * The provider sends one forming candle for the running interval and closes
 * it when the interval ends. Replacing the whole series would therefore drop
 * the open of the forming candle and make it jump while it grows. Merging the
 * tail keeps the candle stable, guarantees that there is only one candle per
 * interval and that no candle is duplicated.
 */
export function mergeTailCandles(previous: Candle[], incoming: Candle[]): Candle[] {
  if (!incoming.length) return previous;
  if (!previous.length) return incoming.slice();
  const previousLast = previous[previous.length - 1];
  const incomingLast = incoming[incoming.length - 1];
  // Only the tail is volatile. Everything before it is a closed candle, so
  // the series may only be merged when the history is identical. When the
  // provider slid its window the fresh series is used as it is.
  if (previous.length !== incoming.length) return incoming.slice();
  for (let i = 0; i < incoming.length - 1; i += 1) {
    if (previous[i].time !== incoming[i].time) return incoming.slice();
  }
  if (previousLast.time !== incomingLast.time) return incoming.slice();
  const merged = previous.slice();
  merged[merged.length - 1] = mergeCandle(previousLast, incomingLast);
  return merged;
}

/**
 * Merges an incoming series into the series that is already displayed.
 *
 * - a candle of an interval that is already known is merged in place,
 * - a candle of a new interval is appended,
 * - a candle of an interval that is older than everything we know is inserted
 *   at its chronological place,
 * - a forming candle that the provider no longer reports is dropped.
 */
export function mergeCandles(
  previous: Candle[],
  incoming: Candle[],
  tfSeconds: number
): Candle[] {
  if (!incoming.length) return previous;
  if (!previous.length) {
    return dedupe(incoming, tfSeconds);
  }

  const result = previous.slice();
  const bucketIndex = new Map<number, number>();
  const indexBuckets = (): void => {
    bucketIndex.clear();
    for (let i = 0; i < result.length; i += 1) {
      bucketIndex.set(bucketStart(result[i].time, tfSeconds), i);
    }
  };
  indexBuckets();

  let newest = bucketStart(result[result.length - 1].time, tfSeconds);

  for (const candle of incoming) {
    const bucket = bucketStart(candle.time, tfSeconds);
    const at = bucketIndex.get(bucket);
    if (at !== undefined) {
      result[at] = mergeCandle(result[at], candle);
      continue;
    }
    if (bucket < newest) {
      // older history we did not know yet
      const copy: Candle = { ...candle, closed: true };
      let position = result.length;
      while (position > 0 && bucketStart(result[position - 1].time, tfSeconds) > bucket) {
        position -= 1;
      }
      result.splice(position, 0, copy);
      indexBuckets();
      continue;
    }
    // a brand new interval
    result.push({ ...candle });
    bucketIndex.set(bucket, result.length - 1);
    newest = bucket;
  }

  // The provider stopped reporting the forming candle (a new one started and
  // the old one closed). Keep the series clean instead of showing a stale bar.
  const last = result[result.length - 1];
  if (last && !last.closed) {
    const incomingNewest = bucketStart(incoming[incoming.length - 1].time, tfSeconds);
    if (incomingNewest < bucketStart(last.time, tfSeconds)) {
      result.pop();
    }
  }

  return result;
}

function dedupe(candles: Candle[], tfSeconds: number): Candle[] {
  const out: Candle[] = [];
  const index = new Map<number, number>();
  for (const candle of candles) {
    const bucket = bucketStart(candle.time, tfSeconds);
    const at = index.get(bucket);
    if (at !== undefined) {
      out[at] = mergeCandle(out[at], candle);
      continue;
    }
    index.set(bucket, out.length);
    out.push({ ...candle });
  }
  return out;
}

/** Clamps the distance between two candles to a usable range. */
export function clampBarWidth(barWidth: number): number {
  if (!Number.isFinite(barWidth)) return DEFAULT_BAR_WIDTH;
  return Math.min(MAX_BAR_WIDTH, Math.max(MIN_BAR_WIDTH, barWidth));
}

/**
 * The offset that puts the newest candle against the right margin.
 *
 * `offset` is the global index of the candle that sits at the left edge of
 * the plot, so the newest candle lands at
 * `PAD_LEFT + (total - 1 - offset) * barWidth + barWidth / 2`.
 */
export function followOffset(
  total: number,
  barWidth: number,
  plotWidth: number,
  rightMargin: number = RIGHT_MARGIN
): number {
  if (total <= 0) return 0;
  // The newest candle is drawn with its right edge against the right
  // margin, so it never runs under the price axis and no empty space is
  // left on the right.
  const span = plotWidth - PAD_LEFT - rightMargin - barWidth;
  // A negative offset means the series is shorter than the plot. The
  // newest candle still sits against the right margin and the missing
  // history leaves the empty space on the left.
  return total - 1 - span / barWidth;
}

/**
 * Keeps the offset inside the available history.
 *
 * The offset may never be smaller than 0 (the first candle of the series is
 * the oldest data we have) and it may never be larger than the offset that
 * puts the newest candle against the right margin.
 */
export function clampOffset(
  offset: number,
  total: number,
  barWidth: number,
  plotWidth: number,
  rightMargin: number = RIGHT_MARGIN
): number {
  if (total <= 0) return 0;
  const max = followOffset(total, barWidth, plotWidth, rightMargin);
  if (!Number.isFinite(offset)) return max;
  // The lower bound is the oldest candle we have. When the series is too
  // short to fill the plot, the bound is the offset that right aligns the
  // newest candle, so no gap opens up on the right.
  const min = Math.min(0, max);
  return Math.min(Math.max(offset, min), Math.max(min, max));
}

/** The global index of the candle that is drawn at the given x position. */
export function indexAtX(
  offset: number,
  barWidth: number,
  x: number,
  padLeft: number = PAD_LEFT
): number {
  if (!barWidth) return offset;
  return offset + (x - padLeft) / barWidth - 0.5;
}

/**
 * The x position of a candle with the given global index.
 */
export function xForIndex(
  offset: number,
  barWidth: number,
  index: number,
  padLeft: number = PAD_LEFT
): number {
  return padLeft + (index - offset) * barWidth + barWidth / 2;
}

/**
 * Zooms around a fixed candle.
 *
 * The candle that is drawn under `anchorX` keeps its position, so a zoom
 * never moves the part of the chart the user is looking at.
 */
export function zoomOffset(
  offset: number,
  barWidth: number,
  nextBarWidth: number,
  anchorX: number,
  padLeft: number = PAD_LEFT
): number {
  const anchorIndex = indexAtX(offset, barWidth, anchorX, padLeft);
  return anchorIndex + 0.5 - (anchorX - padLeft) / nextBarWidth;
}

/** The first and the last global index that is drawn. */
export function visibleRange(
  offset: number,
  barWidth: number,
  plotWidth: number,
  total: number,
  padLeft: number = PAD_LEFT
): { first: number; last: number } {
  if (total <= 0) return { first: 0, last: -1 };
  // The candle at `offset` is drawn with its centre at `padLeft + barWidth / 2`.
  const first = Math.max(0, Math.floor(offset - padLeft / barWidth - 0.5));
  // The last candle is the one that still fits completely into the plot, so
  // a candle is never cut in half at the right edge.
  const last = Math.min(
    total - 1,
    Math.floor(offset + (plotWidth - padLeft - barWidth) / barWidth)
  );
  return { first, last };
}
