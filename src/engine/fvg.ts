import type { Candle } from '../types';

export type FvgDirection = 'bullish' | 'bearish';

export interface FairValueGap {
  id: string;
  direction: FvgDirection;
  /** upper price edge of the gap */
  top: number;
  /** lower price edge of the gap */
  bottom: number;
  /** index of the middle candle (the one that created the imbalance) */
  index: number;
  /** time of the middle candle */
  time: number;
  /** true when price has traded fully through the gap */
  filled: boolean;
  /** number of candles that traded into the gap */
  touches: number;
}

export function gapHeight(gap: FairValueGap): number {
  return gap.top - gap.bottom;
}

/**
 * Detects three candle fair value gaps.
 *
 * A bullish gap exists when candle i-1 left an imbalance: the high of candle
 * i-1 is below the low of candle i+1, so the middle candle pushed the market
 * through a range that was never traded. The gap is the area between those two
 * prices and price is expected to revisit it.
 *
 * A bearish gap is the mirror image.
 *
 * A gap is only used for an entry when it was created inside the impulse leg
 * that followed a liquidity sweep, so the engine never reaches back for an
 * unrelated imbalance.
 */
export function findFairValueGaps(candles: Candle[]): FairValueGap[] {
  const gaps: FairValueGap[] = [];

  for (let i = 1; i < candles.length - 1; i += 1) {
    const left = candles[i - 1];
    const mid = candles[i];
    const right = candles[i + 1];

    if (left.high < right.low) {
      const gap: FairValueGap = {
        id: `fvg-b-${i}`,
        direction: 'bullish',
        top: right.low,
        bottom: left.high,
        index: i,
        time: mid.time,
        filled: false,
        touches: 0,
      };
      gaps.push(gap);
    } else if (left.low > right.high) {
      const gap: FairValueGap = {
        id: `fvg-s-${i}`,
        direction: 'bearish',
        top: left.low,
        bottom: right.high,
        index: i,
        time: mid.time,
        filled: false,
        touches: 0,
      };
      gaps.push(gap);
    }
  }

  // A gap is filled when a later candle trades fully through it. A gap that is
  // only partially traded into is still an open area of imbalance.
  for (const gap of gaps) {
    for (let i = gap.index + 2; i < candles.length; i += 1) {
      const candle = candles[i];
      if (candle.low <= gap.bottom && candle.high >= gap.top) {
        gap.filled = true;
      } else if (candle.low <= gap.top && candle.high >= gap.bottom) {
        gap.touches += 1;
      }
    }
  }

  return gaps;
}

/**
 * The gaps that were created inside an impulse leg and are still open.
 *
 * `fromIndex` is the first candle of the leg, `toIndex` the last one. The
 * gap must sit inside that window and must not be filled yet.
 */
export function openGapsInLeg(
  gaps: FairValueGap[],
  direction: FvgDirection,
  fromIndex: number,
  toIndex: number
): FairValueGap[] {
  return gaps.filter(
    (gap) =>
      gap.direction === direction &&
      !gap.filled &&
      gap.index > fromIndex &&
      gap.index <= toIndex
  );
}
