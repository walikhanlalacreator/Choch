import type { Candle, SwingPoint } from '../../types';
import { atr } from '../../engine/atr';
import type { ChartLevel } from '../../components/chartLevels';

export type OrderBlockDirection = 'bullish' | 'bearish';

/**
 * active      - the zone was never traded back into, it still holds
 * mitigated   - price traded back into the zone, the origin is weakened
 * invalidated - a candle closed through the far side of the zone
 */
export type OrderBlockStatus = 'active' | 'mitigated' | 'invalidated';

export interface OrderBlock {
  id: string;
  direction: OrderBlockDirection;
  /** the index of the candle that is the origin of the block */
  index: number;
  time: number;
  /** the full range of the origin candle */
  zoneLow: number;
  zoneHigh: number;
  /** the body of the origin candle */
  bodyLow: number;
  bodyHigh: number;
  /** the candle that broke the structure */
  displacementIndex: number;
  /** the confirmed swing level that was broken */
  brokenLevel: number;
  /** the size of the displacement in ATR */
  displacementAtr: number;
  status: OrderBlockStatus;
  /** the candle that traded back into the zone */
  mitigatedIndex: number | null;
  /** the candle that closed through the zone */
  invalidatedIndex: number | null;
  /** the signed distance from the last close to the edge of the zone */
  distance: number;
  distancePercent: number;
  /** the number of candles since the origin */
  age: number;
}

export interface OrderBlockOptions {
  atrPeriod?: number;
  /** the displacement has to be at least this many ATR */
  minDisplacementAtr?: number;
  /** the breaking candle has to have a body of at least this many ATR */
  minImpulseBodyAtr?: number;
  /** the maximum number of candles the displacement may take */
  maxImpulseBars?: number;
  /** the maximum number of blocks that are returned */
  maxBlocks?: number;
}

const DEFAULTS: Required<OrderBlockOptions> = {
  atrPeriod: 14,
  minDisplacementAtr: 1.2,
  minImpulseBodyAtr: 0.8,
  maxImpulseBars: 6,
  maxBlocks: 30,
};

/**
 * Finds the real order blocks of a series.
 *
 * A block is only accepted when every part of it is proven by the data:
 *
 *  - the origin is the last candle against the direction of the move, so the
 *    displacement has to start right after it,
 *  - the displacement is a genuine impulsive move. Its size and the body of
 *    the breaking candle are measured against the ATR of the series, a slow
 *    drift is not a displacement,
 *  - the move broke a confirmed swing level with the close, so the origin is
 *    the origin of a structural break and not of a random spike,
 *  - the swing that was broken was formed before the origin and was already
 *    confirmed when it was broken, so nothing is taken from the future.
 *
 * Only closed candles are read, so the result never repaints.
 */
export function detectOrderBlocks(
  candles: Candle[],
  swings: SwingPoint[],
  options: OrderBlockOptions = {}
): OrderBlock[] {
  const config = { ...DEFAULTS, ...options };
  const closed = candles.filter((candle) => candle.closed);
  if (closed.length < 30) return [];

  const atrSeries = new Array<number>(closed.length).fill(0);
  for (let index = 0; index < closed.length; index += 1) {
    atrSeries[index] = atr(closed, index, config.atrPeriod);
  }

  const blocks: OrderBlock[] = [];
  const usedBreaks = new Set<number>();

  for (let index = 0; index < closed.length - 1; index += 1) {
    const origin = closed[index];
    const range = atrSeries[index];
    if (!range) continue;

    const isDown = origin.close < origin.open;
    const isUp = origin.close > origin.open;
    if (isDown === isUp) continue;

    // The direction of the move that follows the origin.
    const direction = isDown ? 'bullish' : 'bearish';

    // The displacement is the run of candles in the direction of the move that
    // starts right after the origin. The origin is therefore the last candle
    // against the move.
    let breakIndex = -1;
    let brokenLevel: number | null = null;
    const limit = Math.min(index + config.maxImpulseBars, closed.length - 1);
    for (let j = index + 1; j <= limit; j += 1) {
      const candle = closed[j];
      const inDirection = direction === 'bullish' ? candle.close > candle.open : candle.close < candle.open;
      if (!inDirection) break;
      const level = brokenSwing(closed, swings, index, j, direction);
      if (level === null) continue;
      breakIndex = j;
      brokenLevel = level;
      break;
    }
    if (breakIndex === -1 || brokenLevel === null) continue;
    if (usedBreaks.has(breakIndex)) continue;

    const impulse = closed[breakIndex];
    const displacement =
      direction === 'bullish' ? impulse.close - origin.close : origin.close - impulse.close;
    const body = Math.abs(impulse.close - impulse.open);
    const displacementAtr = displacement / range;
    if (displacementAtr < config.minDisplacementAtr) continue;
    if (body < config.minImpulseBodyAtr * range) continue;

    usedBreaks.add(breakIndex);

    const zoneLow = Math.min(origin.open, origin.close, origin.low);
    const zoneHigh = Math.max(origin.open, origin.close, origin.high);
    const bodyLow = Math.min(origin.open, origin.close);
    const bodyHigh = Math.max(origin.open, origin.close);

    const last = closed[closed.length - 1];
    const distance =
      direction === 'bullish' ? last.close - zoneHigh : zoneLow - last.close;

    blocks.push({
      id: `ob-${direction}-${index}`,
      direction,
      index,
      time: origin.time,
      zoneLow,
      zoneHigh,
      bodyLow,
      bodyHigh,
      displacementIndex: breakIndex,
      brokenLevel,
      displacementAtr,
      status: 'active',
      mitigatedIndex: null,
      invalidatedIndex: null,
      distance,
      distancePercent: last.close ? (distance / last.close) * 100 : 0,
      age: closed.length - 1 - index,
    });
  }

  return finalize(blocks, closed, config.maxBlocks);
}

/**
 * The confirmed swing level that the candle at `breakIndex` closed through.
 *
 * The swing has to be formed before the origin and confirmed at the moment of
 * the break, so the origin really is the origin of the break. The nearest
 * level that was broken is returned, because that is the level the origin is
 * related to.
 */
function brokenSwing(
  candles: Candle[],
  swings: SwingPoint[],
  originIndex: number,
  breakIndex: number,
  direction: OrderBlockDirection
): number | null {
  const origin = candles[originIndex];
  const candle = candles[breakIndex];
  let level: number | null = null;
  for (const swing of swings) {
    if (swing.index > originIndex) continue;
    if (swing.confirmedIndex > breakIndex) continue;
    if (direction === 'bullish') {
      if (swing.type !== 'high') continue;
      if (swing.price <= origin.high) continue;
      if (candle.close <= swing.price) continue;
      if (level === null || swing.price < level) level = swing.price;
    } else {
      if (swing.type !== 'low') continue;
      if (swing.price >= origin.low) continue;
      if (candle.close >= swing.price) continue;
      if (level === null || swing.price > level) level = swing.price;
    }
  }
  return level;
}

/**
 * Tracks what happened to the zones after their origin and removes the
 * duplicates.
 */
function finalize(
  blocks: OrderBlock[],
  candles: Candle[],
  maxBlocks: number
): OrderBlock[] {
  for (const block of blocks) {
    // The displacement itself passes through the zone, so the zone is only
    // tracked after the move that created the block is over.
    for (let index = block.displacementIndex + 1; index < candles.length; index += 1) {
      const candle = candles[index];
      const touched =
        block.direction === 'bullish'
          ? candle.low <= block.zoneHigh && candle.high >= block.zoneLow
          : candle.high >= block.zoneLow && candle.low <= block.zoneHigh;
      if (!touched) continue;
      const broken =
        block.direction === 'bullish'
          ? candle.close < block.zoneLow
          : candle.close > block.zoneHigh;
      if (broken) {
        block.status = 'invalidated';
        block.invalidatedIndex = index;
        break;
      }
      if (block.status === 'active') {
        block.status = 'mitigated';
        block.mitigatedIndex = index;
      }
    }
  }

  // Two blocks of the same direction that share their zone are the same zone,
  // so only the most recent one is kept.
  const kept: OrderBlock[] = [];
  for (const block of [...blocks].sort((a, b) => b.index - a.index)) {
    const duplicate = kept.some(
      (other) =>
        other.direction === block.direction &&
        other.zoneLow <= block.zoneHigh &&
        other.zoneHigh >= block.zoneLow
    );
    if (!duplicate) kept.push(block);
  }

  return kept.sort((a, b) => b.index - a.index).slice(0, maxBlocks);
}

/**
 * Builds the chart levels that mark the zones of the blocks.
 *
 * The zones are drawn as bands, so the origin of the block is visible on the
 * chart next to the levels of the setup.
 */
export function orderBlockLevels(
  blocks: OrderBlock[],
  colors: { up: string; down: string; muted: string }
): ChartLevel[] {
  return blocks.map((block) => ({
    id: `level-${block.id}`,
    kind: 'orderBlock',
    price: (block.zoneLow + block.zoneHigh) / 2,
    label: block.direction === 'bullish' ? 'OB BUY' : 'OB SELL',
    color:
      block.status === 'invalidated'
        ? colors.muted
        : block.direction === 'bullish'
          ? colors.up
          : colors.down,
    zoneLow: block.zoneLow,
    zoneHigh: block.zoneHigh,
  }));
}
