/* eslint-disable no-console */
import {
  AXIS_WIDTH,
  DEFAULT_BAR_WIDTH,
  MAX_BAR_WIDTH,
  MIN_BAR_WIDTH,
  PAD_LEFT,
  RIGHT_MARGIN,
  bucketStart,
  clampBarWidth,
  clampOffset,
  followOffset,
  indexAtX,
  mergeCandle,
  mergeCandles,
  mergeTailCandles,
  visibleRange,
  xForIndex,
  zoomOffset,
} from '../src/components/chartViewport';
import type { Candle } from '../src/types';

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

function near(a: number, b: number, tolerance = 0.001): boolean {
  return Math.abs(a - b) <= tolerance;
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const TF = 900;

function candle(
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  closed = true
): Candle {
  return { time, open, high, low, close, volume: 100, closed };
}

/** a start time that sits exactly on an interval border */
const BASE = 1699999200;

function series(count: number, start = BASE, step = TF): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    const time = start + i * step;
    out.push(candle(time, 100, 101, 99, 100));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* the interval bucket                                                 */
/* ------------------------------------------------------------------ */

console.log('\n--- interval buckets ---');
{
  const time = BASE;
  assert(bucketStart(time, 900) === Math.floor(time / 900) * 900, 'a timestamp falls into its interval');
  const a = bucketStart(BASE, 900);
  const b = bucketStart(BASE + 899, 900);
  assert(a === b, 'two timestamps of the same interval share the bucket');
  const c = bucketStart(BASE + 900, 900);
  assert(a !== c, 'the next interval has a different bucket');
  assert(bucketStart(time, 0) === time, 'a timeframe of zero keeps the timestamp');
}

/* ------------------------------------------------------------------ */
/* merging the forming candle                                          */
/* ------------------------------------------------------------------ */

console.log('\n--- merging the forming candle ---');
{
  const forming = candle(BASE, 100, 102, 99, 101, false);
  const tick = candle(BASE, 100, 103, 98, 102, false);
  const merged = mergeCandle(forming, tick);
  assert(merged.time === BASE, 'the time of the candle does not change');
  assert(merged.open === 100, 'the open of the forming candle is kept');
  assert(merged.high === 103, 'the high grows with the new tick');
  assert(merged.low === 98, 'the low grows with the new tick');
  assert(merged.close === 102, 'the close is the price of the new tick');
  assert(merged.closed === false, 'the candle is still forming');

  const closed = mergeCandle(forming, candle(BASE, 100, 103, 98, 102, true));
  assert(closed.closed === true, 'the candle is closed when the provider closes it');

  const again = mergeCandle(merged, tick);
  assert(again.open === 100, 'the open does not drift on a second tick');
  assert(again.high === 103, 'the high does not drift on a second tick');
}

console.log('\n--- merging a whole series ---');
{
  const previous = series(5);
  const incoming = series(5);
  incoming[4] = candle(previous[4].time, 100, 104, 97, 103, false);
  const merged = mergeCandles(previous, incoming, TF);
  assert(merged.length === 5, 'the length of the series does not change');
  assert(merged[4].close === 103, 'the newest candle is updated');
  assert(merged[4].high === 104, 'the newest candle grows');

  const appended = mergeCandles(previous, series(6, BASE), TF);
  assert(appended.length === 6, 'a new interval appends one candle');
  assert(appended[5].time === BASE + 5 * TF, 'the new candle has the new time');

  const shifted = mergeCandles(previous, series(5, BASE - 2 * TF), TF);
  assert(shifted.length === 7, 'older history is inserted in its place');
  assert(shifted[0].time === BASE - 2 * TF, 'the older candle is at the front');
}

console.log('\n--- merging the tail of the displayed series ---');
{
  const previous = series(5);
  previous[4] = candle(previous[4].time, 100, 102, 99, 101, false);
  const incoming = series(5);
  incoming[4] = candle(incoming[4].time, 100, 105, 98, 104, false);
  const merged = mergeTailCandles(previous, incoming);
  assert(merged.length === 5, 'the length of the series does not change');
  assert(merged[4].open === 100, 'the open of the forming candle is kept');
  assert(merged[4].close === 104, 'the close of the forming candle is updated');
  assert(merged[4].high === 105, 'the high of the forming candle is updated');
  assert(merged[4].closed === false, 'the candle is still forming');

  const next = mergeTailCandles(merged, incoming);
  assert(next.length === 5, 'a second tick does not add a candle');
  assert(next[4].time === merged[4].time, 'a second tick keeps the same candle');
  assert(next[4].open === 100, 'a second tick keeps the open');
  assert(next[4].high === 105, 'a second tick does not grow the high again');

  const slid = mergeTailCandles(previous, series(5, BASE + 5 * TF));
  assert(slid.length === 5, 'a slid window is taken as it is');
  assert(slid[0].time === BASE + 5 * TF, 'the slid window starts with the new candle');

  const closed = mergeTailCandles(
    previous,
    series(5).map((item, index) =>
      index === 4 ? candle(item.time, 100, 105, 98, 104, true) : item
    )
  );
  assert(closed[4].closed === true, 'the candle is closed when the provider closes it');
}

/* ------------------------------------------------------------------ */
/* the viewport                                                         */
/* ------------------------------------------------------------------ */

console.log('\n--- the newest candle sits against the right margin ---');
{
  const plotWidth = 300;
  const total = 100;
  const barWidth = DEFAULT_BAR_WIDTH;
  const offset = followOffset(total, barWidth, plotWidth);
  const newestX = xForIndex(offset, barWidth, total - 1);
  assert(
    near(newestX + barWidth / 2, plotWidth - RIGHT_MARGIN),
    'the right edge of the newest candle is at the right margin'
  );
  assert(
    newestX < plotWidth && newestX > plotWidth - barWidth - RIGHT_MARGIN - 0.01,
    'the newest candle is inside the plot'
  );
  assert(plotWidth - RIGHT_MARGIN < plotWidth, 'the right margin leaves no gap before the axis');
}

console.log('\n--- the offset is clamped to the available history ---');
{
  const plotWidth = 300;
  const total = 100;
  const barWidth = DEFAULT_BAR_WIDTH;
  const max = followOffset(total, barWidth, plotWidth);
  assert(clampOffset(max + 500, total, barWidth, plotWidth) === max, 'the offset cannot pass the newest candle');
  assert(clampOffset(-500, total, barWidth, plotWidth) === 0, 'the offset cannot pass the oldest candle');
  assert(clampOffset(NaN, total, barWidth, plotWidth) === max, 'a broken offset falls back to the newest candle');
  assert(clampOffset(10, 0, barWidth, plotWidth) === 0, 'an empty series has no offset');
}

console.log('\n--- the visible window ---');
{
  const plotWidth = 300;
  const total = 100;
  const barWidth = DEFAULT_BAR_WIDTH;
  const offset = followOffset(total, barWidth, plotWidth);
  const { first, last } = visibleRange(offset, barWidth, plotWidth, total);
  assert(first >= 0, 'the window starts inside the series');
  assert(last <= total - 1, 'the window ends inside the series');
  assert(last > first, 'the window holds candles');
  assert(
    xForIndex(offset, barWidth, last) <= plotWidth,
    'the last visible candle is drawn inside the plot'
  );
  const oldest = visibleRange(0, barWidth, plotWidth, total);
  assert(oldest.first === 0, 'the oldest candle is the first of the series');
}

console.log('\n--- the zoom keeps the candle under the cursor ---');
{
  const plotWidth = 300;
  const total = 100;
  const barWidth = DEFAULT_BAR_WIDTH;
  const offset = followOffset(total, barWidth, plotWidth);
  const anchorX = 120;
  const before = indexAtX(offset, barWidth, anchorX);
  const nextBarWidth = clampBarWidth(barWidth * 1.6);
  const nextOffset = zoomOffset(offset, barWidth, nextBarWidth, anchorX);
  const after = indexAtX(nextOffset, nextBarWidth, anchorX);
  assert(near(before, after, 0.02), 'the candle under the cursor stays under the cursor');
  assert(nextBarWidth > barWidth, 'the zoom really zooms in');
  assert(clampBarWidth(0.1) === MIN_BAR_WIDTH, 'the zoom has a lower limit');
  assert(clampBarWidth(1000) === MAX_BAR_WIDTH, 'the zoom has an upper limit');
  assert(clampBarWidth(NaN) === DEFAULT_BAR_WIDTH, 'a broken zoom falls back to the default');
}

console.log('\n--- the price axis keeps its own column ---');
{
  assert(AXIS_WIDTH > 0, 'the price axis has a width');
  assert(PAD_LEFT > 0, 'the plot has a left padding');
  assert(RIGHT_MARGIN > 0, 'the plot keeps a margin on the right');
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
