import type { Candle, LiquiditySide, SwingPoint } from '../../types';
import type { TrapEvent, TrapStatus } from './traps';
import type { DisplacementMetrics } from './displacement';
import type { RetestResult } from './retest';

/**
 * Module 6 - the market event classification.
 *
 * Every moment of the market is described by exactly one label, so the app
 * never shows two contradictory stories about the same bar:
 *
 *  - POTENTIAL SWEEP        the level was pierced, price has not returned yet
 *  - CONFIRMED SWEEP        the level was pierced and price came back
 *  - SUSPECTED TRAP         the reclaim was rejected and price went through again
 *  - BULLISH CHoCH CONFIRMED / BEARISH CHoCH CONFIRMED
 *  - RETEST VALIDATED       the broken level was retested and rejected
 *  - FAILED CHoCH           the structure was invalidated after the confirmation
 *  - CONTINUATION BOS       the broken level was a continuation, not a reversal
 *  - NO VALID SETUP         nothing that can be traded
 */

export type MarketEventLabel =
  | 'POTENTIAL SWEEP'
  | 'CONFIRMED SWEEP'
  | 'SUSPECTED TRAP'
  | 'BULLISH CHoCH CONFIRMED'
  | 'BEARISH CHoCH CONFIRMED'
  | 'RETEST VALIDATED'
  | 'FAILED CHoCH'
  | 'CONTINUATION BOS'
  | 'NO VALID SETUP';

export interface MarketEvent {
  id: string;
  label: MarketEventLabel;
  /** the direction the event implies */
  direction: 'bullish' | 'bearish' | 'neutral';
  /** the index of the candle the event is about */
  index: number;
  time: number;
  /** the level the event happened at */
  level: number | null;
  /** the detail behind the label */
  detail: string;
}

export const EVENT_LABEL_TEXT: Record<MarketEventLabel, string> = {
  'POTENTIAL SWEEP': 'The liquidity was taken but price has not returned yet',
  'CONFIRMED SWEEP': 'The liquidity was taken and price came back inside the level',
  'SUSPECTED TRAP': 'The reclaim was rejected - the liquidity event looks like a trap',
  'BULLISH CHoCH CONFIRMED': 'Price closed above the protected lower high',
  'BEARISH CHoCH CONFIRMED': 'Price closed below the protected higher low',
  'RETEST VALIDATED': 'The broken level was retested and rejected',
  'FAILED CHoCH': 'The structure was invalidated after the confirmation',
  'CONTINUATION BOS': 'The broken level was a continuation, not a reversal',
  'NO VALID SETUP': 'There is no setup that can be traded',
};

function timeOf(candles: Candle[], index: number): number {
  return candles[index]?.time ?? 0;
}

/**
 * The label of a trap event.
 */
export function trapLabel(status: TrapStatus): MarketEventLabel | null {
  if (status === 'potential_sweep') return 'POTENTIAL SWEEP';
  if (status === 'confirmed_sweep') return 'CONFIRMED SWEEP';
  if (status === 'suspected_trap') return 'SUSPECTED TRAP';
  // A trap that was invalidated ended as a genuine sweep: the level was
  // reclaimed and the reclaim held.
  if (status === 'trap_invalidated') return 'CONFIRMED SWEEP';
  return null;
}

/**
 * Builds the market events of a series.
 *
 * The events are ordered from the newest to the oldest one, so the app can
 * show the current state of the market at the top.
 */
export function buildMarketEvents(input: {
  candles: Candle[];
  swings: SwingPoint[];
  traps: TrapEvent[];
  displacement: DisplacementMetrics | null;
  retest: RetestResult | null;
  choch: {
    direction: 'bullish' | 'bearish';
    protectedLevel: number;
    chochIndex: number;
    time: number;
  } | null;
  /** the kind of the structural break that produced the CHoCH */
  breakKind: 'reversal_choch' | 'continuation_bos' | 'none';
  /** true when the CHoCH was invalidated by a later close */
  chochFailed: boolean;
}): MarketEvent[] {
  const { candles, traps, retest, choch, breakKind, chochFailed } = input;
  const events: MarketEvent[] = [];

  for (const trap of traps) {
    const label = trapLabel(trap.status);
    if (!label) continue;
    events.push({
      id: `evt-${trap.id}`,
      label,
      direction: trap.side === 'BSL' ? 'bearish' : 'bullish',
      index: trap.sweepIndex,
      time: timeOf(candles, trap.sweepIndex),
      level: trap.level,
      detail: trap.reason,
    });
  }

  if (choch) {
    const bullish = choch.direction === 'bullish';
    events.push({
      id: `evt-choch-${choch.direction}-${choch.chochIndex}`,
      label: bullish ? 'BULLISH CHoCH CONFIRMED' : 'BEARISH CHoCH CONFIRMED',
      direction: choch.direction,
      index: choch.chochIndex,
      time: choch.time,
      level: choch.protectedLevel,
      detail:
        breakKind === 'continuation_bos'
          ? 'The broken level was a continuation of the trend, not a change of character'
          : bullish
            ? 'A completed candle closed above the protected lower high'
            : 'A completed candle closed below the protected higher low',
    });

    if (chochFailed) {
      events.push({
        id: `evt-choch-failed-${choch.chochIndex}`,
        label: 'FAILED CHoCH',
        direction: bullish ? 'bearish' : 'bullish',
        index: retest?.invalidationIndex ?? choch.chochIndex,
        time: timeOf(candles, retest?.invalidationIndex ?? choch.chochIndex),
        level: choch.protectedLevel,
        detail:
          retest?.reason ?? 'Price closed back through the broken structure',
      });
    } else if (retest?.status === 'rejected') {
      events.push({
        id: `evt-retest-${choch.chochIndex}`,
        label: 'RETEST VALIDATED',
        direction: choch.direction,
        index: retest.retestIndex ?? choch.chochIndex,
        time: timeOf(candles, retest.retestIndex ?? choch.chochIndex),
        level: choch.protectedLevel,
        detail: retest.reason,
      });
    }
  }

  if (breakKind === 'continuation_bos') {
    events.push({
      id: 'evt-bos',
      label: 'CONTINUATION BOS',
      direction: 'neutral',
      index: candles.length - 1,
      time: timeOf(candles, candles.length - 1),
      level: null,
      detail:
        'The broken level belonged to the trend itself - this is a continuation, not a reversal',
    });
  }

  if (!events.length) {
    events.push({
      id: 'evt-none',
      label: 'NO VALID SETUP',
      direction: 'neutral',
      index: candles.length - 1,
      time: timeOf(candles, candles.length - 1),
      level: null,
      detail: EVENT_LABEL_TEXT['NO VALID SETUP'],
    });
  }

  return events.sort((a, b) => b.index - a.index);
}

/**
 * The label of the newest event.
 */
export function latestLabel(events: MarketEvent[]): MarketEventLabel {
  return events.length ? events[0].label : 'NO VALID SETUP';
}

/**
 * The side of the newest confirmed sweep.
 */
export function latestSweepSide(
  traps: TrapEvent[]
): LiquiditySide | null {
  const confirmed = traps.find(
    (trap) => trap.status === 'confirmed_sweep' || trap.status === 'suspected_trap'
  );
  return confirmed ? confirmed.side : null;
}
