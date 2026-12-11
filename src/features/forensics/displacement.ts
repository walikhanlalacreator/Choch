import type { Candle } from '../../types';
import { atr } from '../../engine/atr';

/**
 * Module 2 - the displacement engine.
 *
 * A large candle is not displacement. Displacement is a directional push that
 * leaves the market somewhere else: a real body, a real range against the
 * recent volatility, a close near the extreme of the candle, more than one
 * candle in the same direction, and - when the provider publishes volume -
 * more volume than the market usually trades.
 *
 * Every number is measured in ATR units, so the reading means the same thing
 * in a market that trades at four hundred dollars and in one that trades at
 * fifty thousand.
 */

export type DisplacementDirection = 'bullish' | 'bearish' | 'neutral';

export interface DisplacementMetrics {
  /** the direction of the candle */
  direction: DisplacementDirection;
  /** the body of the candle in ATR units */
  bodyAtr: number;
  /** the whole range of the candle in ATR units */
  rangeAtr: number;
  /** how far the close sits inside the range: 1 means the close is the extreme */
  closeStrength: number;
  /** how many candles in a row moved in the same direction */
  consecutive: number;
  /** the volume of the candle against the average volume, when it is known */
  volumeRatio: number | null;
  /** true when the candle qualifies as displacement */
  isDisplacement: boolean;
  /** a 0..1 quality of the displacement */
  quality: number;
  /** the human readable reason of the verdict */
  reason: string;
}

export interface DisplacementConfig {
  /** ATR period used to normalise the candle */
  atrPeriod: number;
  /** the body of the candle in ATR units that a displacement needs */
  minBodyAtr: number;
  /** the range of the candle in ATR units that a displacement needs */
  minRangeAtr: number;
  /** how close the close has to sit to the extreme of the candle */
  minCloseStrength: number;
  /** how many candles in the same direction a displacement needs */
  minConsecutive: number;
  /**
   * the body a single candle needs to be a displacement on its own.
   *
   * A push that is far larger than the volatility of the market and that
   * closes at its extreme is a displacement even when the candle before it
   * moved the other way. A candle that is only large is not enough.
   */
  dominantBodyAtr: number;
  /** how close the close has to sit to the extreme for a dominant candle */
  dominantCloseStrength: number;
  /** how many candles are used for the average volume */
  volumeLookback: number;
}

export const DEFAULT_DISPLACEMENT_CONFIG: DisplacementConfig = {
  atrPeriod: 14,
  minBodyAtr: 0.7,
  minRangeAtr: 1,
  minCloseStrength: 0.55,
  minConsecutive: 2,
  dominantBodyAtr: 1.3,
  dominantCloseStrength: 0.8,
  volumeLookback: 20,
};

/**
 * How far the close sits inside the range of the candle.
 */
function closeStrength(candle: Candle, direction: DisplacementDirection): number {
  const range = candle.high - candle.low;
  if (range <= 0) return 0;
  if (direction === 'bullish') return (candle.close - candle.low) / range;
  if (direction === 'bearish') return (candle.high - candle.close) / range;
  return 0;
}

/**
 * How many candles in a row moved in the same direction.
 */
function consecutiveCount(
  candles: Candle[],
  index: number,
  direction: DisplacementDirection
): number {
  if (direction === 'neutral') return 0;
  let count = 0;
  for (let i = index; i >= 0; i -= 1) {
    const candle = candles[i];
    const same =
      direction === 'bullish'
        ? candle.close > candle.open
        : direction === 'bearish'
          ? candle.close < candle.open
          : false;
    if (!same) break;
    count += 1;
  }
  return count;
}

/**
 * The volume of the candle against the average volume of the recent range.
 */
function volumeRatio(
  candles: Candle[],
  index: number,
  lookback: number
): number | null {
  const volume = candles[index]?.volume;
  if (!Number.isFinite(volume) || !volume) return null;
  const start = Math.max(0, index - lookback);
  let sum = 0;
  let count = 0;
  for (let i = start; i < index; i += 1) {
    const value = candles[i].volume;
    if (!Number.isFinite(value) || !value) continue;
    sum += value;
    count += 1;
  }
  if (!count) return null;
  const average = sum / count;
  return average > 0 ? volume / average : null;
}

/**
 * Measures one candle.
 */
export function measureDisplacement(
  candles: Candle[],
  index: number,
  config: Partial<DisplacementConfig> = {}
): DisplacementMetrics {
  const settings = { ...DEFAULT_DISPLACEMENT_CONFIG, ...config };
  const candle = candles[index];
  if (!candle) {
    return {
      direction: 'neutral',
      bodyAtr: 0,
      rangeAtr: 0,
      closeStrength: 0,
      consecutive: 0,
      volumeRatio: null,
      isDisplacement: false,
      quality: 0,
      reason: 'No candle at this index',
    };
  }

  const atrValue = atr(candles, index, settings.atrPeriod);
  const body = Math.abs(candle.close - candle.open);
  const range = candle.high - candle.low;
  const direction: DisplacementDirection =
    candle.close > candle.open ? 'bullish' : candle.close < candle.open ? 'bearish' : 'neutral';

  const bodyAtr = atrValue > 0 ? body / atrValue : 0;
  const rangeAtr = atrValue > 0 ? range / atrValue : 0;
  const strength = closeStrength(candle, direction);
  const consecutive = consecutiveCount(candles, index, direction);
  const volume = volumeRatio(candles, index, settings.volumeLookback);

  const reasons: string[] = [];
  let isDisplacement = true;

  if (bodyAtr < settings.minBodyAtr) {
    isDisplacement = false;
    reasons.push(
      `The body is ${bodyAtr.toFixed(2)} ATR, below the ${settings.minBodyAtr} a displacement needs`
    );
  }
  if (rangeAtr < settings.minRangeAtr) {
    isDisplacement = false;
    reasons.push(
      `The range is ${rangeAtr.toFixed(2)} ATR, below the ${settings.minRangeAtr} a displacement needs`
    );
  }
  if (strength < settings.minCloseStrength) {
    isDisplacement = false;
    reasons.push(
      'The candle closed away from its extreme - the push was not accepted inside the bar'
    );
  }
  // A single candle only qualifies when it is dominant: far larger than the
  // volatility of the market and closed at its extreme. A candle that is only
  // large, or that closed away from its extreme, is never a displacement.
  const dominant =
    bodyAtr >= settings.dominantBodyAtr && strength >= settings.dominantCloseStrength;
  if (consecutive < settings.minConsecutive && !dominant) {
    isDisplacement = false;
    reasons.push(
      `Only ${consecutive} candle(s) moved in the same direction - a single large candle is not displacement`
    );
  }

  // The volume is a confirmation, never a requirement: many providers do not
  // publish a comparable volume at all.
  let quality = 0;
  quality += Math.min(1, bodyAtr / 1.6) * 40;
  quality += Math.min(1, rangeAtr / 2) * 25;
  quality += strength * 20;
  quality += Math.min(1, (consecutive - 1) / 3) * 10;
  if (volume !== null) quality += Math.min(1, volume / 2) * 5;

  return {
    direction,
    bodyAtr,
    rangeAtr,
    closeStrength: strength,
    consecutive,
    volumeRatio: volume,
    isDisplacement,
    quality: Math.round(Math.max(0, Math.min(1, quality / 100)) * 100) / 100,
    reason: reasons.length
      ? reasons.join(' · ')
      : 'The candle carries a real body, a real range and closes at its extreme',
  };
}

/**
 * The strongest displacement inside a range of candles.
 *
 * The search never looks beyond the index the caller gave, so the reading of
 * a past moment stays the same when newer candles arrive.
 */
export function findDisplacement(
  candles: Candle[],
  fromIndex: number,
  toIndex: number,
  direction: 'bullish' | 'bearish',
  config: Partial<DisplacementConfig> = {}
): { index: number; metrics: DisplacementMetrics } | null {
  const settings = { ...DEFAULT_DISPLACEMENT_CONFIG, ...config };
  const end = Math.min(toIndex, candles.length - 1);
  let best: { index: number; metrics: DisplacementMetrics } | null = null;
  for (let index = Math.max(0, fromIndex); index <= end; index += 1) {
    const metrics = measureDisplacement(candles, index, settings);
    if (metrics.direction !== direction) continue;
    if (!metrics.isDisplacement) continue;
    if (!best || metrics.quality > best.metrics.quality) best = { index, metrics };
  }
  return best;
}

/**
 * The displacement that caused a structural break.
 *
 * The break itself is the close beyond the level; the displacement decides how
 * convincing that break is.
 */
export function displacementOfBreak(
  candles: Candle[],
  breakIndex: number,
  direction: 'bullish' | 'bearish',
  config: Partial<DisplacementConfig> = {}
): DisplacementMetrics {
  const settings = { ...DEFAULT_DISPLACEMENT_CONFIG, ...config };
  // The push often starts one candle before the close that confirms it, so
  // the candle before the break is examined as well.
  const start = Math.max(0, breakIndex - 2);
  const found = findDisplacement(candles, start, breakIndex, direction, settings);
  if (found) return found.metrics;
  return measureDisplacement(candles, breakIndex, settings);
}
