import type { Candle, SwingPoint } from '../../types';

/**
 * Module 3 - the protected structure engine.
 *
 * A CHoCH is only a CHoCH when the structure that was broken was really the
 * structure that carried the previous trend. Breaking the last higher high in
 * an uptrend is a continuation (a BOS), not a change of character.
 *
 * The engine therefore answers three questions for a break:
 *
 *  1. which level was the structure that carried the previous direction,
 *  2. did a completed candle close beyond it (a wick is not enough),
 *  3. was the broken level a reversal level (a lower high / a higher low) or
 *     a continuation level (a higher high / a lower low).
 *
 * Every answer is derived from candles that were already closed, so the
 * reading never changes when a newer candle arrives.
 */

export type BreakKind = 'reversal_choch' | 'continuation_bos' | 'none';

export interface StructuralBreak {
  /** true when a completed candle closed beyond the level */
  valid: boolean;
  kind: BreakKind;
  /** the level that was broken */
  level: number | null;
  /** the type of the broken swing */
  swingType: 'LH' | 'HL' | null;
  /** the index of the swing that carried the structure */
  pivotIndex: number | null;
  /** the index of the candle that closed beyond the level */
  breakIndex: number | null;
  /** the close of the breaking candle */
  breakClose: number | null;
  /** true when the level was only pierced by a wick */
  wickOnly: boolean;
  /** true when the preceding structural sequence is valid */
  sequenceValid: boolean;
  /** the direction of the break */
  direction: 'bullish' | 'bearish' | null;
  /** why the engine reached this verdict */
  reason: string;
}

export interface ProtectedStructureConfig {
  /** minimum relative size of a structural swing */
  minSwingPct: number;
  /** how many swings of each side are compared */
  swingWindow: number;
}

export const DEFAULT_PROTECTED_STRUCTURE_CONFIG: ProtectedStructureConfig = {
  minSwingPct: 0.0006,
  swingWindow: 3,
};

function confirmed(swings: SwingPoint[], uptoIndex: number): SwingPoint[] {
  return swings.filter((swing) => swing.confirmedIndex <= uptoIndex);
}

/**
 * The relative difference between two prices.
 */
function relativeDifference(a: number, b: number): number {
  if (!b) return 0;
  return (a - b) / b;
}

/**
 * The direction of a structural sequence of swings.
 *
 * A sequence is bullish when the highs and the lows both rise, bearish when
 * both fall, and ambiguous when the two sides disagree. An ambiguous sequence
 * can never carry a protected structure.
 */
export function sequenceDirection(
  swings: SwingPoint[],
  uptoIndex: number,
  minSwingPct: number
): 'bullish' | 'bearish' | 'ambiguous' {
  const list = confirmed(swings, uptoIndex);
  const highs = list.filter((swing) => swing.type === 'high').slice(-3);
  const lows = list.filter((swing) => swing.type === 'low').slice(-3);
  if (highs.length < 2 || lows.length < 2) return 'ambiguous';

  const highNet = relativeDifference(
    highs[highs.length - 1].price,
    highs[0].price
  );
  const lowNet = relativeDifference(lows[lows.length - 1].price, lows[0].price);
  const threshold = minSwingPct;

  if (highNet > threshold && lowNet > threshold) return 'bullish';
  if (highNet < -threshold && lowNet < -threshold) return 'bearish';
  return 'ambiguous';
}

/**
 * Finds the swing that carried the previous direction.
 *
 * For a bullish break the structure that carries a bearish market is the last
 * lower high; for a bearish break it is the last higher low. The engine also
 * reports what the level would mean if it were broken the other way, so a
 * continuation break can be told apart from a reversal.
 */
export function findProtectedStructure(
  swings: SwingPoint[],
  uptoIndex: number,
  direction: 'bullish' | 'bearish',
  config: Partial<ProtectedStructureConfig> = {}
): {
  level: number | null;
  swingType: 'LH' | 'HL' | null;
  pivotIndex: number | null;
  kind: BreakKind;
  sequenceValid: boolean;
  sequence: 'bullish' | 'bearish' | 'ambiguous';
  reason: string;
} {
  const settings = { ...DEFAULT_PROTECTED_STRUCTURE_CONFIG, ...config };
  const list = confirmed(swings, uptoIndex);
  const sequence = sequenceDirection(swings, uptoIndex, settings.minSwingPct);

  const type = direction === 'bullish' ? 'high' : 'low';
  const side = list.filter((swing) => swing.type === type).slice(-settings.swingWindow);

  if (side.length < 2) {
    return {
      level: null,
      swingType: null,
      pivotIndex: null,
      kind: 'none',
      sequenceValid: false,
      sequence,
      reason:
        direction === 'bullish'
          ? 'Not enough confirmed swing highs to identify a protected lower high'
          : 'Not enough confirmed swing lows to identify a protected higher low',
    };
  }

  const candidate = side[side.length - 1];
  const previous = side[side.length - 2];

  if (direction === 'bullish') {
    const drop = relativeDifference(previous.price, candidate.price);
    if (drop <= settings.minSwingPct) {
      if (candidate.price > previous.price) {
        return {
          level: candidate.price,
          swingType: null,
          pivotIndex: candidate.index,
          kind: 'continuation_bos',
          sequenceValid: false,
          sequence,
          reason:
            'The last swing high is a higher high - breaking it would continue the trend, not change it',
        };
      }
      return {
        level: candidate.price,
        swingType: null,
        pivotIndex: candidate.index,
        kind: 'none',
        sequenceValid: false,
        sequence,
        reason: 'The last swing high is not a clean lower high - the structure is flat',
      };
    }
    // The lower high only carries the bearish structure when a lower low
    // followed it. Without that leg there was no bearish structure to break.
    const lowerLow = list.find(
      (swing) =>
        swing.type === 'low' &&
        swing.index > candidate.index &&
        swing.price < candidate.price
    );
    if (!lowerLow) {
      return {
        level: candidate.price,
        swingType: null,
        pivotIndex: candidate.index,
        kind: 'none',
        sequenceValid: false,
        sequence,
        reason:
          'The lower high never led to a lower low - there was no bearish structure to break',
      };
    }
    return {
      level: candidate.price,
      swingType: 'LH',
      pivotIndex: candidate.index,
      kind: 'reversal_choch',
      sequenceValid: sequence === 'bearish' || sequence === 'ambiguous',
      sequence,
      reason:
        'The last lower high is the structure that carried the bearish leg - breaking it changes the character',
    };
  }

  const rise = relativeDifference(candidate.price, previous.price);
  if (rise <= settings.minSwingPct) {
    if (candidate.price < previous.price) {
      return {
        level: candidate.price,
        swingType: null,
        pivotIndex: candidate.index,
        kind: 'continuation_bos',
        sequenceValid: false,
        sequence,
        reason:
          'The last swing low is a lower low - breaking it would continue the trend, not change it',
      };
    }
    return {
      level: candidate.price,
      swingType: null,
      pivotIndex: candidate.index,
      kind: 'none',
      sequenceValid: false,
      sequence,
      reason: 'The last swing low is not a clean higher low - the structure is flat',
    };
  }

  const higherHigh = list.find(
    (swing) =>
      swing.type === 'high' && swing.index > candidate.index && swing.price > candidate.price
  );
  if (!higherHigh) {
    return {
      level: candidate.price,
      swingType: null,
      pivotIndex: candidate.index,
      kind: 'none',
      sequenceValid: false,
      sequence,
      reason:
        'The higher low never led to a higher high - there was no bullish structure to break',
    };
  }
  return {
    level: candidate.price,
    swingType: 'HL',
    pivotIndex: candidate.index,
    kind: 'reversal_choch',
    sequenceValid: sequence === 'bullish' || sequence === 'ambiguous',
    sequence,
    reason:
      'The last higher low is the structure that carried the bullish leg - breaking it changes the character',
  };
}

/**
 * Looks for the candle that closed beyond a level.
 *
 * A wick beyond the level is not a break. The engine reports it, so a caller
 * can tell a real break from a probe, but the break is never valid.
 */
export function findStructuralBreak(
  candles: Candle[],
  level: number,
  direction: 'bullish' | 'bearish',
  fromIndex: number,
  toIndex: number
): { breakIndex: number | null; breakClose: number | null; wickOnly: boolean } {
  const end = Math.min(toIndex, candles.length - 1);
  let wickOnly = false;

  for (let index = Math.max(0, fromIndex); index <= end; index += 1) {
    const candle = candles[index];
    if (direction === 'bullish') {
      if (candle.close > level) {
        return { breakIndex: index, breakClose: candle.close, wickOnly: false };
      }
      if (candle.high > level) wickOnly = true;
    } else {
      if (candle.close < level) {
        return { breakIndex: index, breakClose: candle.close, wickOnly: false };
      }
      if (candle.low < level) wickOnly = true;
    }
  }

  return { breakIndex: null, breakClose: null, wickOnly };
}

/**
 * The context of a liquidity event that the structure is evaluated against.
 */
export interface SweepContext {
  /** the index of the candle that took the liquidity */
  index: number;
  /** the level that was taken */
  level: number;
  /** the extreme price of the sweep, in the direction of the sweep */
  extreme: number;
  /** the index of the swing that was taken */
  swingIndex: number | null;
}

/**
 * The last swing of a side that formed before a given index.
 */
function previousSwingOf(
  swings: SwingPoint[],
  type: 'high' | 'low',
  beforeIndex: number | null
): SwingPoint | null {
  if (beforeIndex === null) return null;
  const side = swings.filter((swing) => swing.type === type && swing.index < beforeIndex);
  return side.length ? side[side.length - 1] : null;
}

/**
 * Evaluates the structure that was broken AFTER a liquidity event.
 *
 * This is the difference between a detector and a forensic engine: the level
 * that carries the structure is the one that existed when the liquidity was
 * taken, and the break has to happen after it. The newest structure of the
 * market is never used, because that would read a sweep of the low as a
 * sweep of the high that was formed afterwards.
 *
 * The verdict also separates the reversal from the continuation:
 *
 *  - a bullish break is a reversal when the protected level was a lower high
 *    and the liquidity that was taken was a lower low,
 *  - a bearish break is a reversal when the protected level was a higher low
 *    and the liquidity that was taken was a higher high,
 *  - everything else is a continuation of the trend that was already there.
 */
export function evaluateBreakAfterSweep(
  candles: Candle[],
  swings: SwingPoint[],
  direction: 'bullish' | 'bearish',
  sweep: SweepContext,
  uptoIndex: number,
  config: Partial<ProtectedStructureConfig> = {}
): StructuralBreak {
  const settings = { ...DEFAULT_PROTECTED_STRUCTURE_CONFIG, ...config };
  const list = confirmed(swings, sweep.index);
  const sequence = sequenceDirection(swings, sweep.index, settings.minSwingPct);
  const end = Math.min(uptoIndex, candles.length - 1);

  const build = (over: Partial<StructuralBreak> & { reason: string }): StructuralBreak => ({
    valid: false,
    kind: 'none',
    level: null,
    swingType: null,
    pivotIndex: null,
    breakIndex: null,
    breakClose: null,
    wickOnly: false,
    sequenceValid: false,
    direction,
    ...over,
  });

  if (direction === 'bullish') {
    const highs = list.filter((swing) => swing.type === 'high').slice(-settings.swingWindow);
    if (highs.length < 2) {
      return build({
        reason:
          'Not enough confirmed swing highs to identify a protected lower high',
      });
    }

    const candidate = highs[highs.length - 1];
    const previous = highs[highs.length - 2];
    const drop = relativeDifference(previous.price, candidate.price);
    const level = candidate.price;

    // A higher high belongs to the trend itself.
    if (drop <= settings.minSwingPct) {
      const breakInfo = findStructuralBreak(
        candles,
        level,
        direction,
        sweep.index + 1,
        end
      );
      return build({
        kind: 'continuation_bos',
        level,
        pivotIndex: candidate.index,
        breakIndex: breakInfo.breakIndex,
        breakClose: breakInfo.breakClose,
        wickOnly: breakInfo.wickOnly,
        reason:
          'The last swing high is a higher high - breaking it would continue the trend, not change it',
      });
    }

    // The liquidity that was taken has to be a lower low. When it was a
    // higher low, the market was already in an uptrend and the break above
    // the last high is a continuation.
    const previousLow = previousSwingOf(list, 'low', sweep.swingIndex);
    if (previousLow && sweep.level > previousLow.price) {
      const breakInfo = findStructuralBreak(
        candles,
        level,
        direction,
        sweep.index + 1,
        end
      );
      return build({
        kind: 'continuation_bos',
        level,
        pivotIndex: candidate.index,
        breakIndex: breakInfo.breakIndex,
        breakClose: breakInfo.breakClose,
        wickOnly: breakInfo.wickOnly,
        reason:
          'The liquidity that was taken was a higher low - the market was already in an uptrend, so the break is a continuation',
      });
    }

    // The bearish leg that the lower high led to.
    const legSwing = list.find(
      (swing) =>
        swing.type === 'low' && swing.index > candidate.index && swing.price < candidate.price
    );
    const legLow = Math.min(legSwing ? legSwing.price : Number.POSITIVE_INFINITY, sweep.extreme);
    if (!(legLow < level)) {
      return build({
        level,
        pivotIndex: candidate.index,
        reason:
          'The lower high never led to a lower low - there was no bearish structure to break',
      });
    }
    if ((level - legLow) / level < settings.minSwingPct) {
      return build({
        level,
        pivotIndex: candidate.index,
        reason:
          'The bearish leg below the protected lower high is too shallow to be a real structure',
      });
    }

    // The protected level must still be intact when the liquidity was taken.
    for (let index = candidate.index + 1; index <= sweep.index && index < candles.length; index += 1) {
      if (candles[index].close > level) {
        return build({
          level,
          pivotIndex: candidate.index,
          reason:
            'The protected lower high was already broken before the liquidity was taken',
        });
      }
    }

    const breakInfo = findStructuralBreak(candles, level, direction, sweep.index + 1, end);
    if (breakInfo.breakIndex === null) {
      return build({
        kind: 'reversal_choch',
        level,
        swingType: 'LH',
        pivotIndex: candidate.index,
        wickOnly: breakInfo.wickOnly,
        sequenceValid: sequence === 'bearish' || sequence === 'ambiguous',
        reason: breakInfo.wickOnly
          ? 'The level was only pierced by a wick - a completed close beyond it is required'
          : 'Price never closed beyond the protected level',
      });
    }

    return build({
      valid: true,
      kind: 'reversal_choch',
      level,
      swingType: 'LH',
      pivotIndex: candidate.index,
      breakIndex: breakInfo.breakIndex,
      breakClose: breakInfo.breakClose,
      sequenceValid: sequence === 'bearish' || sequence === 'ambiguous',
      reason:
        'The last lower high is the structure that carried the bearish leg - breaking it changes the character',
    });
  }

  const lows = list.filter((swing) => swing.type === 'low').slice(-settings.swingWindow);
  if (lows.length < 2) {
    return build({
      reason:
        'Not enough confirmed swing lows to identify a protected higher low',
    });
  }

  const candidate = lows[lows.length - 1];
  const previous = lows[lows.length - 2];
  const rise = relativeDifference(candidate.price, previous.price);
  const level = candidate.price;

  if (rise <= settings.minSwingPct) {
    const breakInfo = findStructuralBreak(candles, level, direction, sweep.index + 1, end);
    return build({
      kind: 'continuation_bos',
      level,
      pivotIndex: candidate.index,
      breakIndex: breakInfo.breakIndex,
      breakClose: breakInfo.breakClose,
      wickOnly: breakInfo.wickOnly,
      reason:
        'The last swing low is a lower low - breaking it would continue the trend, not change it',
    });
  }

  const previousHigh = previousSwingOf(list, 'high', sweep.swingIndex);
  if (previousHigh && sweep.level < previousHigh.price) {
    const breakInfo = findStructuralBreak(candles, level, direction, sweep.index + 1, end);
    return build({
      kind: 'continuation_bos',
      level,
      pivotIndex: candidate.index,
      breakIndex: breakInfo.breakIndex,
      breakClose: breakInfo.breakClose,
      wickOnly: breakInfo.wickOnly,
      reason:
        'The liquidity that was taken was a lower high - the market was already in a downtrend, so the break is a continuation',
    });
  }

  const legSwing = list.find(
    (swing) =>
      swing.type === 'high' && swing.index > candidate.index && swing.price > candidate.price
  );
  const legHigh = Math.max(legSwing ? legSwing.price : Number.NEGATIVE_INFINITY, sweep.extreme);
  if (!(legHigh > level)) {
    return build({
      level,
      pivotIndex: candidate.index,
      reason:
        'The higher low never led to a higher high - there was no bullish structure to break',
    });
  }
  if ((legHigh - level) / level < settings.minSwingPct) {
    return build({
      level,
      pivotIndex: candidate.index,
      reason:
        'The bullish leg above the protected higher low is too shallow to be a real structure',
    });
  }

  for (let index = candidate.index + 1; index <= sweep.index && index < candles.length; index += 1) {
    if (candles[index].close < level) {
      return build({
        level,
        pivotIndex: candidate.index,
        reason:
          'The protected higher low was already broken before the liquidity was taken',
      });
    }
  }

  const breakInfo = findStructuralBreak(candles, level, direction, sweep.index + 1, end);
  if (breakInfo.breakIndex === null) {
    return build({
      kind: 'reversal_choch',
      level,
      swingType: 'HL',
      pivotIndex: candidate.index,
      wickOnly: breakInfo.wickOnly,
      sequenceValid: sequence === 'bullish' || sequence === 'ambiguous',
      reason: breakInfo.wickOnly
        ? 'The level was only pierced by a wick - a completed close beyond it is required'
        : 'Price never closed beyond the protected level',
    });
  }

  return build({
    valid: true,
    kind: 'reversal_choch',
    level,
    swingType: 'HL',
    pivotIndex: candidate.index,
    breakIndex: breakInfo.breakIndex,
    breakClose: breakInfo.breakClose,
    sequenceValid: sequence === 'bullish' || sequence === 'ambiguous',
    reason:
      'The last higher low is the structure that carried the bullish leg - breaking it changes the character',
  });
}

/**
 * Combines the protected structure and the break into one verdict.
 */
export function evaluateStructuralBreak(
  candles: Candle[],
  swings: SwingPoint[],
  direction: 'bullish' | 'bearish',
  fromIndex: number,
  uptoIndex: number,
  config: Partial<ProtectedStructureConfig> = {}
): StructuralBreak {
  const structure = findProtectedStructure(swings, uptoIndex, direction, config);
  const base: StructuralBreak = {
    valid: false,
    kind: structure.kind,
    level: structure.level,
    swingType: structure.swingType,
    pivotIndex: structure.pivotIndex,
    breakIndex: null,
    breakClose: null,
    wickOnly: false,
    sequenceValid: structure.sequenceValid,
    direction,
    reason: structure.reason,
  };

  if (structure.level === null || structure.kind === 'none') {
    return { ...base, kind: 'none', reason: structure.reason };
  }

  const searchFrom = Math.max(0, structure.pivotIndex ?? fromIndex);
  const breakInfo = findStructuralBreak(
    candles,
    structure.level,
    direction,
    searchFrom,
    uptoIndex
  );

  if (breakInfo.breakIndex === null) {
    return {
      ...base,
      wickOnly: breakInfo.wickOnly,
      reason: breakInfo.wickOnly
        ? 'The level was only pierced by a wick - a completed close beyond it is required'
        : 'Price never closed beyond the protected level',
    };
  }

  if (structure.kind === 'continuation_bos') {
    return {
      ...base,
      breakIndex: breakInfo.breakIndex,
      breakClose: breakInfo.breakClose,
      reason: structure.reason,
    };
  }

  return {
    ...base,
    valid: true,
    breakIndex: breakInfo.breakIndex,
    breakClose: breakInfo.breakClose,
    reason: structure.reason,
  };
}
