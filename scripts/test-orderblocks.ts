/* eslint-disable no-console */
import {
  detectOrderBlocks,
  orderBlockLevels,
  type OrderBlock,
} from '../src/features/orderBlocks/orderBlocks';
import { buildSwing } from '../src/engine/pivots';
import type { Candle, SwingPoint } from '../src/types';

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

function candle(time: number, open: number, high: number, low: number, close: number): Candle {
  return { time, open, high, low, close, volume: 100, closed: true };
}

/** a quiet series with small ranges, so the ATR is small and stable */
function quiet(count: number, price = 2000, step = TF): Candle[] {
  const out: Candle[] = [];
  for (let index = 0; index < count; index += 1) {
    const wobble = Math.sin(index / 3) * 1.5;
    out.push(
      candle(
        1699999200 + index * step,
        price + wobble,
        price + wobble + 2,
        price + wobble - 2,
        price + wobble + 0.5
      )
    );
  }
  return out;
}

function swing(candles: Candle[], index: number, type: 'high' | 'low', confirmedIndex: number): SwingPoint {
  return buildSwing(candles, index, type, confirmedIndex);
}

/**
 * Builds a series that contains a real bullish order block:
 * a swing high at index 40, a pullback with a last down candle at index 44,
 * then an impulsive move that closes above the swing high.
 */
function bullishCase(): { candles: Candle[]; swings: SwingPoint[] } {
  const candles = quiet(40);
  // the swing high the structure has to break
  candles[40] = candle(1699999200 + 40 * TF, 2000, 2012, 1999, 2001);
  candles[41] = candle(1699999200 + 41 * TF, 2001, 2003, 1994, 1995);
  candles[42] = candle(1699999200 + 42 * TF, 1995, 1996, 1990, 1991);
  // the last down candle before the displacement
  candles[43] = candle(1699999200 + 43 * TF, 1994, 1995, 1985, 1988);
  // the displacement closes through the swing high
  candles[44] = candle(1699999200 + 44 * TF, 1988, 2016, 1987, 2014);
  candles[45] = candle(1699999200 + 45 * TF, 2014, 2018, 2010, 2012);

  const swings: SwingPoint[] = [swing(candles, 40, 'high', 42)];
  return { candles, swings };
}

/** the mirror image: a swing low, a last up candle, then a displacement down */
function bearishCase(): { candles: Candle[]; swings: SwingPoint[] } {
  const candles = quiet(40);
  candles[40] = candle(1699999200 + 40 * TF, 2000, 2001, 1988, 1999);
  candles[41] = candle(1699999200 + 41 * TF, 1999, 2006, 1998, 2005);
  candles[42] = candle(1699999200 + 42 * TF, 2005, 2007, 2004, 2006);
  candles[43] = candle(1699999200 + 43 * TF, 2004, 2015, 2003, 2012);
  candles[44] = candle(1699999200 + 44 * TF, 2012, 2013, 1978, 1980);
  candles[45] = candle(1699999200 + 45 * TF, 1980, 1982, 1972, 1974);

  const swings: SwingPoint[] = [swing(candles, 40, 'low', 42)];
  return { candles, swings };
}

console.log('\n--- a bullish block is found when a displacement breaks a swing high ---');
{
  const { candles, swings } = bullishCase();
  const blocks = detectOrderBlocks(candles, swings);
  const block = blocks.find((item) => item.direction === 'bullish');
  assert(Boolean(block), 'a bullish block is found');
  if (block) {
    assert(block.index === 43, 'the origin is the last down candle before the move');
    assert(block.displacementIndex === 44, 'the displacement is the candle that broke the level');
    assert(block.brokenLevel === 2012, 'the broken level is the swing high');
    assert(block.status === 'active', 'the block is active, nothing traded back into it');
    assert(block.displacementAtr >= 1.2, 'the displacement is at least 1.2 ATR');
    assert(block.zoneLow <= 1988 && block.zoneHigh >= 1995, 'the zone covers the origin candle');
  }
}

console.log('\n--- a bearish block is found when a displacement breaks a swing low ---');
{
  const { candles, swings } = bearishCase();
  const blocks = detectOrderBlocks(candles, swings);
  const block = blocks.find((item) => item.direction === 'bearish');
  assert(Boolean(block), 'a bearish block is found');
  if (block) {
    assert(block.index === 43, 'the origin is the last up candle before the move');
    assert(block.brokenLevel === 1988, 'the broken level is the swing low');
    assert(block.displacementAtr >= 1.2, 'the displacement is at least 1.2 ATR');
  }
}

console.log('\n--- a slow drift is not a displacement ---');
{
  const { candles, swings } = bullishCase();
  // the same break, but without a real body
  candles[44] = candle(1699999200 + 44 * TF, 1988, 2016, 1987, 1990);
  const blocks = detectOrderBlocks(candles, swings);
  assert(!blocks.some((item) => item.direction === 'bullish'), 'a wick through the level is no block');
}

console.log('\n--- a move that breaks nothing is no block ---');
{
  const { candles, swings } = bullishCase();
  candles[44] = candle(1699999200 + 44 * TF, 1988, 2006, 1987, 2005);
  candles[45] = candle(1699999200 + 45 * TF, 2005, 2007, 2000, 2001);
  const blocks = detectOrderBlocks(candles, swings);
  assert(!blocks.some((item) => item.direction === 'bullish'), 'without a break there is no block');
}

console.log('\n--- a swing that was never confirmed cannot be broken ---');
{
  const { candles, swings } = bullishCase();
  const unconfirmed: SwingPoint[] = [{ ...swings[0], confirmedIndex: 60 }];
  const blocks = detectOrderBlocks(candles, unconfirmed);
  assert(
    !blocks.some((item) => item.direction === 'bullish'),
    'an unconfirmed swing is not structure'
  );
}

console.log('\n--- a block that is traded back into is mitigated ---');
{
  const { candles, swings } = bullishCase();
  candles[46] = candle(1699999200 + 46 * TF, 2012, 2013, 1990, 1991);
  const blocks = detectOrderBlocks(candles, swings);
  const block = blocks.find((item) => item.direction === 'bullish');
  assert(block?.status === 'mitigated', 'the block is mitigated when price returns into the zone');
  assert(block?.mitigatedIndex === 46, 'the mitigation is tracked on the candle that caused it');
}

console.log('\n--- a block that is closed through is invalidated ---');
{
  const { candles, swings } = bullishCase();
  candles[46] = candle(1699999200 + 46 * TF, 1991, 1992, 1970, 1972);
  const blocks = detectOrderBlocks(candles, swings);
  const block = blocks.find((item) => item.direction === 'bullish');
  assert(block?.status === 'invalidated', 'the block is invalidated when price closes below it');
}

console.log('\n--- a forming candle is never used ---');
{
  const { candles, swings } = bullishCase();
  const withForming: Candle[] = candles.map((item) => ({ ...item }));
  withForming.push({
    time: 1699999200 + 46 * TF,
    open: 2012,
    high: 2100,
    low: 2010,
    close: 2090,
    closed: false,
  });
  const blocks = detectOrderBlocks(withForming, swings);
  const block = blocks.find((item) => item.direction === 'bullish');
  assert(block?.index === 43, 'the forming candle does not create a block of its own');
  assert(block?.status === 'active', 'the forming candle does not change the state of a block');
}

console.log('\n--- the result never changes when a forming candle grows ---');
{
  const { candles, swings } = bullishCase();
  const before = detectOrderBlocks(candles, swings);
  const grown = candles.map((item) => ({ ...item }));
  grown.push({
    time: 1699999200 + 46 * TF,
    open: 2012,
    high: 2020,
    low: 2011,
    close: 2018,
    closed: false,
  });
  const after = detectOrderBlocks(grown, swings);
  assert(
    JSON.stringify(before) === JSON.stringify(after),
    'the blocks are the same before and after the forming candle'
  );
}

console.log('\n--- the zones are drawn on the chart ---');
{
  const { candles, swings } = bullishCase();
  const blocks: OrderBlock[] = detectOrderBlocks(candles, swings);
  const levels = orderBlockLevels(blocks, { up: '#22C55E', down: '#EF4444', muted: '#4A5769' });
  assert(levels.length === blocks.length, 'every block gets a level');
  assert(
    levels.every((level) => level.zoneLow !== undefined && level.zoneHigh !== undefined),
    'every level is a band'
  );
  assert(
    levels.every((level) => level.kind === 'orderBlock'),
    'the levels have their own kind'
  );
}

console.log('\n--- a quiet series produces no block ---');
{
  const candles = quiet(120);
  const blocks = detectOrderBlocks(candles, []);
  assert(blocks.length === 0, 'a series without a break has no block');
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
