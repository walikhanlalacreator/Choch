/* eslint-disable no-console */
/**
 * The tests of the live stream.
 *
 * They cover the three pure parts of the streaming path:
 *
 *  - the parser of the server sent events,
 *  - the aggregation of the streamed bars,
 *  - the signature that decides when the engines have to run again.
 */
import { createSseParser, createUtf8Decoder } from '../src/data/streamFormat';
import {
  applyBarEvent,
  boundaryPassed,
  closedCandles,
  closedSignature,
  findMissingCandles,
  isMarketClosure,
} from '../src/data/candleAggregator';
import { STREAM_BACKOFF_MS } from '../src/data/spotStream';
import type { SpotStreamBarEvent } from '../src/data/spotStream';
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

const TF = 900;
/** a start time that sits exactly on an interval border */
const BASE = 1699999200;

function candle(
  time: number,
  close: number,
  closed = true,
  high = close,
  low = close
): Candle {
  return { time, open: close, high, low, close, volume: 10, closed };
}

function barEvent(
  time: number,
  close: number,
  closed = false,
  previous: Candle | null = null
): SpotStreamBarEvent {
  return {
    interval: '15m',
    bar: { time, open: close, high: close, low: close, close, volume: 10, closed },
    previous: previous
      ? {
          time: previous.time,
          open: previous.open,
          high: previous.high,
          low: previous.low,
          close: previous.close,
          volume: previous.volume,
          closed: true,
        }
      : null,
    barCloseTime: time + TF,
    serverReceivedAt: Date.now(),
  };
}

/* ------------------------------------------------------------------ */
/* the parser of the server sent events                                */
/* ------------------------------------------------------------------ */

console.log('\n--- the event parser ---');
{
  const parser = createSseParser();
  const events = parser.push('event: bar\ndata: {"a":1}\n\n');
  assert(events.length === 1, 'a complete frame is one event');
  assert(events[0].event === 'bar', 'the name of the frame is read');
  assert((events[0].data as { a: number }).a === 1, 'the payload of the frame is parsed');
}
{
  const parser = createSseParser();
  const events = parser.push('event: bar\ndata: {"a":');
  assert(events.length === 0, 'an incomplete frame is not delivered');
  const rest = parser.push('1}\n\n');
  assert(rest.length === 1, 'the frame is delivered when it is complete');
  assert((rest[0].data as { a: number }).a === 1, 'the split payload is complete');
}
{
  const parser = createSseParser();
  const events = parser.push(
    'event: quote\ndata: {"price":\ndata: 1}\n\n'
  );
  assert(events.length === 1, 'a payload over several lines makes one frame');
  assert((events[0].data as { price: number }).price === 1, 'the split payload is complete');
}
{
  const parser = createSseParser();
  const events = parser.push(': ping\n\n');
  assert(events.length === 0, 'a heartbeat is ignored');
}
{
  const parser = createSseParser();
  const events = parser.push('event: bar\ndata: {not json}\n\n');
  assert(events.length === 0, 'a frame that is not valid JSON is dropped');
}
{
  const parser = createSseParser();
  const events = parser.push('data: {"a":1}\n\n');
  assert(events.length === 0, 'a frame without a name is dropped');
}
{
  const parser = createSseParser();
  parser.push('event: bar\ndata: {"a":1}');
  const flushed = parser.flush();
  assert(flushed.length === 1, 'a frame without the trailing blank line is flushed');
}

console.log('\n--- the utf8 decoder ---');
{
  const decoder = createUtf8Decoder();
  const bytes = new Uint8Array([0xc3, 0xa4]); // "ä"
  assert(decoder.decode(bytes) === 'ä', 'a two byte character is decoded');
}
{
  const decoder = createUtf8Decoder();
  assert(decoder.decode(new Uint8Array([0xc3])) === '', 'an incomplete character is held back');
  assert(decoder.decode(new Uint8Array([0xa4])) === 'ä', 'the character is decoded with the rest');
}
{
  const decoder = createUtf8Decoder();
  const bytes = new Uint8Array([0xe2, 0x82, 0xac]); // "€"
  assert(decoder.decode(bytes) === '€', 'a three byte character is decoded');
}

/* ------------------------------------------------------------------ */
/* the aggregation of the bars                                          */
/* ------------------------------------------------------------------ */

console.log('\n--- the forming candle ---');
{
  const series = [candle(BASE, 100), candle(BASE + TF, 101, false)];
  const result = applyBarEvent(series, barEvent(BASE + TF, 102, false), TF);
  assert(result.changed, 'a new tick changes the series');
  assert(result.candles.length === 2, 'the tick does not add a candle');
  assert(result.candles[1].close === 102, 'the close of the forming candle is updated');
  assert(result.candles[1].closed === false, 'the forming candle stays open');
  assert(result.closed === false, 'the tick did not close a candle');
}
{
  const series = [candle(BASE, 100), candle(BASE + TF, 101, false)];
  const result = applyBarEvent(series, barEvent(BASE + TF, 102, false), TF);
  const again = applyBarEvent(result.candles, barEvent(BASE + TF, 102, false), TF);
  assert(again.changed === false, 'a repeated tick does not change the series');
}

console.log('\n--- the closing of a candle ---');
{
  const series = [candle(BASE, 100), candle(BASE + TF, 101, false)];
  const result = applyBarEvent(series, barEvent(BASE + TF, 105, true), TF);
  assert(result.changed, 'the close changes the series');
  assert(result.closed === true, 'the event closed a candle');
  assert(result.candles[1].closed === true, 'the candle is closed on screen');
}

console.log('\n--- a new candle ---');
{
  const series = [candle(BASE, 100), candle(BASE + TF, 101, false)];
  const previous = series[1];
  const result = applyBarEvent(
    series,
    barEvent(BASE + 2 * TF, 103, false, previous),
    TF
  );
  assert(result.changed, 'a new candle changes the series');
  assert(result.candles.length === 3, 'the new candle is appended');
  assert(result.closed === true, 'the candle before the new one is closed');
  assert(result.candles[1].closed === true, 'the previous candle is closed on screen');
  assert(result.candles[1].close === previous.close, 'the previous candle keeps its close');
  assert(result.candles[2].closed === false, 'the new candle is still forming');
}

console.log('\n--- an event that arrives out of order ---');
{
  const series = [candle(BASE, 100), candle(BASE + TF, 101, false)];
  const result = applyBarEvent(series, barEvent(BASE, 99), TF);
  assert(result.stale === true, 'an older event is marked as stale');
  assert(result.changed === false, 'an older event does not change the series');
  assert(result.candles.length === 2, 'an older event does not add a candle');
}

console.log('\n--- a broken bar ---');
{
  const series = [candle(BASE, 100)];
  const broken = barEvent(BASE, 0);
  const result = applyBarEvent(series, broken, TF);
  assert(result.changed === false, 'a bar with a broken price is dropped');
}

console.log('\n--- a gap in the series ---');
{
  const series = [candle(BASE, 100), candle(BASE + TF, 101)];
  const result = applyBarEvent(series, barEvent(BASE + 3 * TF, 103), TF);
  assert(result.gap === true, 'a bar that skips an interval is reported as a gap');
  const missing = findMissingCandles(result.candles, TF);
  assert(missing !== null, 'the missing candles are found');
  assert(missing?.count === 1, 'one candle is missing');
  assert(missing?.from === BASE + 2 * TF, 'the missing candle is reported');
}
{
  const series = [candle(BASE, 100), candle(BASE + TF, 101)];
  assert(findMissingCandles(series, TF) === null, 'a continuous series has no gap');
}

console.log('\n--- the daily break of the market ---');
{
  // The provider closes its session for one hour and opens it again at 23:00
  // UTC, so the series has a span of 75 minutes without a bar.
  const breakStart = Date.UTC(2026, 11, 9, 21, 45) / 1000;
  const breakEnd = Date.UTC(2026, 11, 9, 23, 0) / 1000;
  assert(
    isMarketClosure(breakStart, breakEnd, TF),
    'the daily break is a closure and not a gap'
  );
  const series = [candle(breakStart, 100), candle(breakEnd, 101)];
  assert(findMissingCandles(series, TF) === null, 'the break does not report a missing candle');
  const result = applyBarEvent(series, barEvent(breakEnd + TF, 102), TF);
  assert(result.gap === false, 'the bar after the break does not report a gap');
}
{
  // The break in the summer time of the provider sits one hour earlier.
  const breakStart = Date.UTC(2026, 5, 10, 20, 45) / 1000;
  const breakEnd = Date.UTC(2026, 5, 10, 22, 0) / 1000;
  assert(
    isMarketClosure(breakStart, breakEnd, TF),
    'the break of the summer time is a closure as well'
  );
}
{
  // A real hole in the data at the same time of the day is still a gap.
  const holeStart = Date.UTC(2026, 11, 9, 21, 45) / 1000;
  const holeEnd = Date.UTC(2026, 11, 9, 23, 30) / 1000;
  assert(
    !isMarketClosure(holeStart, holeEnd, TF),
    'a span that is longer than the break is a real gap'
  );
}
{
  // The weekend is a closure as well.
  const friday = Date.UTC(2026, 11, 4, 21, 45) / 1000;
  const sunday = Date.UTC(2026, 11, 6, 23, 0) / 1000;
  assert(isMarketClosure(friday, sunday, TF), 'the weekend is a closure');
}

console.log('\n--- the boundary of the interval ---');
{
  assert(boundaryPassed(BASE + TF, (BASE + TF) * 1000), 'the boundary is passed');
  assert(!boundaryPassed(BASE + TF, BASE * 1000), 'the boundary is not passed yet');
  assert(!boundaryPassed(null, Date.now()), 'an unknown boundary is never passed');
}

/* ------------------------------------------------------------------ */
/* the signature of the closed candles                                  */
/* ------------------------------------------------------------------ */

console.log('\n--- the signature of the closed candles ---');
{
  const series = [candle(BASE, 100), candle(BASE + TF, 101, false)];
  const first = closedSignature(series);
  const grown = [series[0], { ...series[1], close: 105, high: 106 }];
  assert(closedSignature(grown) === first, 'the forming candle does not change the signature');
  const closed = [series[0], { ...series[1], close: 105, closed: true }];
  assert(closedSignature(closed) !== first, 'a closed candle changes the signature');
}
{
  const series = [candle(BASE, 100), candle(BASE + TF, 101, false)];
  const closed = closedCandles(series);
  assert(closed.length === 1, 'only the closed candles are extracted');
  assert(closed[0].time === BASE, 'the closed candle is the right one');
}

/* ------------------------------------------------------------------ */
/* the reconnect backoff                                                */
/* ------------------------------------------------------------------ */

console.log('\n--- the reconnect backoff ---');
{
  assert(STREAM_BACKOFF_MS.length >= 5, 'the backoff has several steps');
  assert(STREAM_BACKOFF_MS[0] === 1000, 'the first retry is quick');
  let rising = true;
  for (let i = 1; i < STREAM_BACKOFF_MS.length; i += 1) {
    if (STREAM_BACKOFF_MS[i] <= STREAM_BACKOFF_MS[i - 1]) rising = false;
  }
  assert(rising, 'every retry waits longer than the one before');
  assert(STREAM_BACKOFF_MS[STREAM_BACKOFF_MS.length - 1] <= 30000, 'the retry waits at most 30s');
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
