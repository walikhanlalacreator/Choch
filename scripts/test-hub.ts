/* eslint-disable no-console */
/**
 * The tests of the server side live hub.
 *
 * They cover the part of the streaming path that runs inside the server: the
 * chart session of the provider. The session has to survive a reconnect of the
 * provider connection, because the provider restarts its bar numbering every
 * time the connection is rebuilt.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ChartSession } = require('../server/spotStream.js');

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

/** the bar tuples of the provider: [time, open, high, low, close, volume] */
function bar(index: number, time: number, close: number): { index: number; values: number[] } {
  return { index, values: [time, close, close, close, close, 10] };
}

const BASE = 1699999200;
const TF = 900;

console.log('\n--- the chart session of the provider ---');
{
  const session = new ChartSession({} as never, '15m');
  const tail = session.apply([bar(0, BASE, 100)], 0);
  assert(tail !== null, 'the first bar of the session is accepted');
  assert(tail?.bar.time === BASE, 'the newest bar is published');
  assert(tail?.bar.close === 100, 'the newest bar carries the price of the provider');
}

console.log('\n--- a forming bar that grows ---');
{
  const session = new ChartSession({} as never, '15m');
  session.apply([bar(0, BASE, 100)], 0);
  const tail = session.apply([bar(0, BASE, 101)], 0);
  assert(tail !== null, 'the forming bar produces an event while it grows');
  assert(tail?.bar.close === 101, 'the event carries the new price');
  assert(session.bars.size === 1, 'the forming bar stays one bar');
}

console.log('\n--- a new bar ---');
{
  const session = new ChartSession({} as never, '15m');
  session.apply([bar(0, BASE, 100)], 0);
  session.apply([bar(1, BASE + TF, 102)], 0);
  const tail = session.apply([bar(2, BASE + 2 * TF, 103)], 0);
  assert(tail?.bar.time === BASE + 2 * TF, 'the newest bar is published');
  assert(tail?.previous?.time === BASE + TF, 'the bar before it is published too');
  assert(tail?.previous?.closed === true, 'the bar before the newest one is closed');
  assert(session.bars.size === 3, 'the session keeps every bar');
}

console.log('\n--- a bar that is older than the newest one ---');
{
  const session = new ChartSession({} as never, '15m');
  session.apply([bar(0, BASE, 100)], 0);
  session.apply([bar(1, BASE + TF, 102)], 0);
  const tail = session.apply([bar(0, BASE, 99)], 0);
  assert(tail === null, 'an older bar does not produce an event');
  assert(session.bars.get(BASE)?.close === 100, 'a closed bar is never rewritten');
}

console.log('\n--- the provider reconnects ---');
{
  const session = new ChartSession({} as never, '15m');
  session.apply([bar(0, BASE, 100)], 0);
  session.apply([bar(1, BASE + TF, 102)], 0);
  // The provider rebuilds the connection and starts its numbering at zero
  // again. The forming bar keeps its time, so the session still accepts it.
  const tail = session.apply([bar(0, BASE + TF, 105)], 0);
  assert(tail !== null, 'the forming bar is still accepted after a reconnect');
  assert(tail?.bar.close === 105, 'the update after a reconnect carries the new price');
  const series = session.series();
  assert(series.length === 2, 'the history survives the reconnect');
  assert(series[1].time === BASE + TF, 'the newest bar keeps its time');
}

console.log('\n--- the order of the series ---');
{
  const session = new ChartSession({} as never, '15m');
  session.apply([bar(0, BASE, 100)], 0);
  session.apply([bar(1, BASE + TF, 102)], 0);
  const series = session.series();
  assert(series.length === 2, 'every bar is kept');
  assert(
    series[0].time === BASE && series[1].time === BASE + TF,
    'the series is ordered from old to new'
  );
  assert(
    session.previousBar()?.time === BASE,
    'the bar before the newest one is found'
  );
}

console.log('\n--- the history stays bounded ---');
{
  const session = new ChartSession({} as never, '15m');
  for (let index = 0; index < 900; index += 1) {
    session.apply([bar(index, BASE + index * TF, 100 + index)], 0);
  }
  assert(session.bars.size <= 600, 'the session keeps at most the history it publishes');
  const series = session.series();
  assert(series.length === 600, 'the published series holds the newest bars');
  assert(series[series.length - 1].time === BASE + 899 * TF, 'the newest bar is the newest one');
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
