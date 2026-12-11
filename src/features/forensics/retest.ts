import type { Candle } from '../../types';
import { findFairValueGaps, openGapsInLeg, type FairValueGap } from '../../engine/fvg';
import { atr } from '../../engine/atr';

/**
 * Module 4 - the retest validation.
 *
 * A confirmed CHoCH is not an entry. The market has to come back to the level
 * that was broken and react to it. The engine therefore follows the broken
 * level after the confirmation and separates three outcomes:
 *
 *  - the level is retested and rejected: the new structure is accepted,
 *  - the level is retested and the price closes straight through it: the
 *    structure is invalidated,
 *  - the level is never retested: the setup is still waiting.
 *
 * The confirmation and the retest are two separate events. A CHoCH that was
 * confirmed stays confirmed, and the retest is judged on its own.
 */

export type RetestStatus =
  | 'pending'
  | 'rejected'
  | 'accepted'
  | 'invalidated'
  | 'no_retest';

export interface RetestResult {
  status: RetestStatus;
  /** the index of the candle that retested the level */
  retestIndex: number | null;
  /** the index of the candle that invalidated the structure */
  invalidationIndex: number | null;
  /** how strongly the level was rejected, 0..1 */
  rejection: number;
  /** how strongly the level was accepted, 0..1 */
  acceptance: number;
  /** the fair value gap that was retested, when there was one */
  fvg: FairValueGap | null;
  /** true when price came back into the imbalance of the impulse leg */
  fvgRetest: boolean;
  /** the number of candles that traded into the level */
  touches: number;
  /** the human readable reason of the verdict */
  reason: string;
}

export interface RetestConfig {
  /** how many candles are watched after the confirmation */
  maxBars: number;
  /** how close a candle has to come to the level to count as a retest */
  toleranceAtr: number;
  /** ATR period used for the tolerance */
  atrPeriod: number;
}

export const DEFAULT_RETEST_CONFIG: RetestConfig = {
  maxBars: 40,
  toleranceAtr: 0.25,
  atrPeriod: 14,
};

/**
 * Validates the retest of a broken level.
 *
 * The engine only looks at candles after the confirmation, so the verdict of a
 * confirmed CHoCH never changes when the market moves on.
 */
export function validateRetest(
  candles: Candle[],
  level: number,
  direction: 'bullish' | 'bearish',
  confirmIndex: number,
  uptoIndex: number,
  config: Partial<RetestConfig> = {}
): RetestResult {
  const settings = { ...DEFAULT_RETEST_CONFIG, ...config };
  const end = Math.min(uptoIndex, candles.length - 1);
  const start = Math.min(confirmIndex + 1, end + 1);

  const result: RetestResult = {
    status: 'no_retest',
    retestIndex: null,
    invalidationIndex: null,
    rejection: 0,
    acceptance: 0,
    fvg: null,
    fvgRetest: false,
    touches: 0,
    reason: '',
  };

  if (end <= confirmIndex) {
    return { ...result, status: 'pending', reason: 'The market has not had the chance to retest yet' };
  }

  const atrValue = atrOf(candles, end, settings.atrPeriod);
  const tolerance = atrValue * settings.toleranceAtr;

  // The gap of the impulse leg is the preferred place for the retest.
  const gaps = findFairValueGaps(candles);
  const legGaps = openGapsInLeg(
    gaps,
    direction === 'bullish' ? 'bullish' : 'bearish',
    confirmIndex - 12,
    confirmIndex
  );
  const fvg = legGaps.length ? legGaps[legGaps.length - 1] : null;

  let touched = false;
  let touches = 0;
  let retestIndex: number | null = null;
  let rejection = 0;
  let acceptance = 0;
  let fvgRetest = false;

  for (let index = start; index <= end; index += 1) {
    const candle = candles[index];

    // A retest is a candle that traded into the level. A candle that sits
    // completely below a bullish break is not a retest, it is a collapse.
    const inLevel =
      direction === 'bullish'
        ? candle.low <= level + tolerance && candle.high >= level - tolerance
        : candle.high >= level - tolerance && candle.low <= level + tolerance;

    if (inLevel) {
      touched = true;
      touches += 1;
      if (retestIndex === null) retestIndex = index;

      if (
        fvg &&
        candle.low <= fvg.top &&
        candle.high >= fvg.bottom &&
        candle.close >= fvg.bottom &&
        candle.close <= fvg.top
      ) {
        fvgRetest = true;
      }

      // The reaction of the retest candle decides between rejection and
      // acceptance.
      const range = candle.high - candle.low;
      const strength =
        range > 0
          ? direction === 'bullish'
            ? (candle.close - candle.low) / range
            : (candle.high - candle.close) / range
          : 0;

      const closedThrough =
        direction === 'bullish' ? candle.close < level : candle.close > level;

      if (closedThrough) {
        acceptance = Math.max(acceptance, 1 - Math.min(1, strength));
      } else {
        rejection = Math.max(rejection, strength);
      }
    }

    // A completed close back through the broken level invalidates the whole
    // structure, whether it happened on the retest candle or later.
    const closedBack =
      direction === 'bullish' ? candle.close < level : candle.close > level;
    if (closedBack && retestIndex !== null) {
      return {
        ...result,
        status: 'invalidated',
        retestIndex,
        invalidationIndex: index,
        rejection,
        acceptance: Math.max(acceptance, 0.5),
        fvg,
        fvgRetest,
        touches,
        reason:
          'Price closed back through the broken level - the new structure was invalidated',
      };
    }
  }

  if (!touched) {
    return {
      ...result,
      status: 'no_retest',
      fvg,
      touches: 0,
      reason:
        end - confirmIndex >= settings.maxBars
          ? 'The broken level was never retested inside the window'
          : 'The broken level has not been retested yet',
    };
  }

  if (rejection > acceptance) {
    return {
      ...result,
      status: 'rejected',
      retestIndex,
      rejection,
      acceptance,
      fvg,
      fvgRetest,
      touches,
      reason: fvgRetest
        ? 'The broken level was retested inside the imbalance of the impulse leg and rejected'
        : 'The broken level was retested and rejected',
    };
  }

  return {
    ...result,
    status: 'accepted',
    retestIndex,
    rejection,
    acceptance,
    fvg,
    fvgRetest,
    touches,
    reason: 'The broken level was retested and accepted - the break has no follow through yet',
  };
}

/**
 * The ATR of the series at a given index.
 */
function atrOf(candles: Candle[], index: number, period: number): number {
  if (!candles.length) return 0;
  return atr(candles, index, period);
}
