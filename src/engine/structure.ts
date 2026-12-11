import type { Candle, MarketTrend, SwingPoint } from '../types';

export interface ProtectedSwing {
  ok: true;
  level: number;
  type: 'LH' | 'HL';
  pivotIndex: number;
}

export interface ProtectedSwingFailure {
  ok: false;
  reason: 'no_protected_swing' | 'ambiguous_structure' | 'bos_continuation';
  detail: string;
}

export type ProtectedSwingResult = ProtectedSwing | ProtectedSwingFailure;

function confirmed(swings: SwingPoint[], uptoIndex: number): SwingPoint[] {
  return swings.filter((s) => s.confirmedIndex <= uptoIndex);
}

/**
 * Market structure derived from confirmed swing points only.
 * bullish -> higher highs and higher lows, bearish -> lower highs and lower lows,
 * anything else is treated as a range (no clean structure).
 *
 * The last three confirmed swings of each side are compared, not just the
 * last two. Comparing only two swings is far too brittle: in a real uptrend
 * the last two highs are often nearly equal because of a pullback, which
 * would report the whole market as a range. The net change over the window
 * is used, so one flat swing no longer hides the structure.
 */
export function computeTrend(swings: SwingPoint[], uptoIndex: number, minSwingPct: number): MarketTrend {
  const list = confirmed(swings, uptoIndex);
  const highs = list.filter((s) => s.type === 'high');
  const lows = list.filter((s) => s.type === 'low');
  if (highs.length < 2 || lows.length < 2) return 'range';

  const highWindow = highs.slice(-3);
  const lowWindow = lows.slice(-3);

  const highNet =
    (highWindow[highWindow.length - 1].price - highWindow[0].price) / highWindow[0].price;
  const lowNet = (lowWindow[lowWindow.length - 1].price - lowWindow[0].price) / lowWindow[0].price;

  // With only two swings the window is too narrow for a net change to mean
  // much, so a stricter threshold is applied.
  const wide = highWindow.length >= 3 && lowWindow.length >= 3;
  const threshold = wide ? minSwingPct : minSwingPct * 2;

  if (highNet > threshold && lowNet > threshold) return 'bullish';
  if (highNet < -threshold && lowNet < -threshold) return 'bearish';
  return 'range';
}

/**
 * Bullish CHoCH needs the most recent valid LOWER HIGH that protected the bearish
 * structure before the sell-side liquidity sweep.
 *
 * The candidate must:
 *  - be a confirmed swing high formed before the sweep
 *  - be clearly lower than the previous swing high (otherwise the structure is flat/ambiguous)
 *  - be followed by a lower swing low (a real bearish leg) before the sweep
 *  - still be intact: price never closed above it between its formation and the sweep
 */
export function findProtectedSwingForBullishChoCH(
  candles: Candle[],
  swings: SwingPoint[],
  sweepIndex: number,
  uptoIndex: number,
  minSwingPct: number
): ProtectedSwingResult {
  const list = confirmed(swings, uptoIndex);
  const highs = list.filter((s) => s.type === 'high' && s.index < sweepIndex);
  const lows = list.filter((s) => s.type === 'low' && s.index <= sweepIndex);

  if (highs.length < 2) {
    return {
      ok: false,
      reason: 'no_protected_swing',
      detail: 'Not enough confirmed swing highs to identify a protected lower high',
    };
  }

  const candidate = highs[highs.length - 1];
  const previous = highs[highs.length - 2];

  const drop = (previous.price - candidate.price) / previous.price;
  if (drop <= minSwingPct) {
    if (candidate.price > previous.price) {
      return {
        ok: false,
        reason: 'bos_continuation',
        detail:
          'The last swing high is a higher high - breaking it would be a BOS, not a CHoCH',
      };
    }
    return {
      ok: false,
      reason: 'ambiguous_structure',
      detail: 'Latest swing high is not a clean lower high - structure is flat',
    };
  }

  const bearishLegLow = lows.find(
    (l) => l.index > candidate.index && l.price < candidate.price
  )?.price;
  const sweepLow = candles[sweepIndex] ? candles[sweepIndex].low : null;
  if (
    bearishLegLow === undefined &&
    (sweepLow === null || sweepLow >= candidate.price)
  ) {
    return {
      ok: false,
      reason: 'no_protected_swing',
      detail: 'Lower high never led to a lower low before the sweep',
    };
  }

  const legLow = Math.min(
    bearishLegLow ?? Number.POSITIVE_INFINITY,
    sweepLow ?? Number.POSITIVE_INFINITY
  );
  const legDepth = (candidate.price - legLow) / candidate.price;
  if (legDepth < minSwingPct) {
    return {
      ok: false,
      reason: 'ambiguous_structure',
      detail: 'Bearish leg below the protected swing is too shallow to be a real structure',
    };
  }

  for (let i = candidate.index + 1; i <= sweepIndex && i < candles.length; i++) {
    if (candles[i].close > candidate.price) {
      return {
        ok: false,
        reason: 'no_protected_swing',
        detail: 'Protected lower high was already broken before the sweep',
      };
    }
  }

  return { ok: true, level: candidate.price, type: 'LH', pivotIndex: candidate.index };
}

/**
 * Bearish CHoCH needs the most recent valid HIGHER LOW that protected the bullish
 * structure before the buy-side liquidity sweep (mirror image of the bullish case).
 */
export function findProtectedSwingForBearishChoCH(
  candles: Candle[],
  swings: SwingPoint[],
  sweepIndex: number,
  uptoIndex: number,
  minSwingPct: number
): ProtectedSwingResult {
  const list = confirmed(swings, uptoIndex);
  const lows = list.filter((s) => s.type === 'low' && s.index <= sweepIndex);
  const highs = list.filter((s) => s.type === 'high' && s.index <= sweepIndex);

  if (lows.length < 2) {
    return {
      ok: false,
      reason: 'no_protected_swing',
      detail: 'Not enough confirmed swing lows to identify a protected higher low',
    };
  }

  const candidate = lows[lows.length - 1];
  const previous = lows[lows.length - 2];

  const rise = (candidate.price - previous.price) / previous.price;
  if (rise <= minSwingPct) {
    if (candidate.price < previous.price) {
      return {
        ok: false,
        reason: 'bos_continuation',
        detail:
          'The last swing low is a lower low - breaking it would be a BOS, not a CHoCH',
      };
    }
    return {
      ok: false,
      reason: 'ambiguous_structure',
      detail: 'Latest swing low is not a clean higher low - structure is flat',
    };
  }

  const bullishLegHigh = highs.find(
    (h) => h.index > candidate.index && h.price > candidate.price
  )?.price;
  const sweepHigh = candles[sweepIndex] ? candles[sweepIndex].high : null;
  if (
    bullishLegHigh === undefined &&
    (sweepHigh === null || sweepHigh <= candidate.price)
  ) {
    return {
      ok: false,
      reason: 'no_protected_swing',
      detail: 'Higher low never led to a higher high before the sweep',
    };
  }

  const legHigh = Math.max(
    bullishLegHigh ?? Number.NEGATIVE_INFINITY,
    sweepHigh ?? Number.NEGATIVE_INFINITY
  );
  const legDepth = (legHigh - candidate.price) / candidate.price;
  if (legDepth < minSwingPct) {
    return {
      ok: false,
      reason: 'ambiguous_structure',
      detail: 'Bullish leg above the protected swing is too shallow to be a real structure',
    };
  }

  for (let i = candidate.index + 1; i <= sweepIndex && i < candles.length; i++) {
    if (candles[i].close < candidate.price) {
      return {
        ok: false,
        reason: 'no_protected_swing',
        detail: 'Protected higher low was already broken before the sweep',
      };
    }
  }

  return { ok: true, level: candidate.price, type: 'HL', pivotIndex: candidate.index };
}
