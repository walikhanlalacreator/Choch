import type { Timeframe } from '../../constants';
import type { Candle, SwingPoint } from '../../types';
import {
  displacementOfBreak,
  type DisplacementConfig,
  type DisplacementMetrics,
} from './displacement';
import {
  evaluateBreakAfterSweep,
  type ProtectedStructureConfig,
  type StructuralBreak,
} from './protectedStructure';
import { validateRetest, type RetestConfig, type RetestStatus } from './retest';
import type { TrapEvent } from './traps';

/**
 * The forensic structure events of a series.
 *
 * The original detector emits a CHoCH when a sweep was followed by a close
 * beyond a protected level. This module keeps that idea but records the
 * evidence, and it separates a confirmed CHoCH from a potential break:
 *
 *  - a confirmed CHoCH needed a completed close beyond the protected level,
 *  - a potential break only pierced the level,
 *  - a continuation break is never called a CHoCH,
 *  - a CHoCH whose retest failed is reported as failed.
 *
 * Every field of an event is read from the candles, so the label can always
 * be traced back to a price and an index.
 */

export type StructureEventStatus = 'confirmed' | 'potential' | 'failed' | 'continuation';

export interface StructureEvent {
  id: string;
  direction: 'bullish' | 'bearish';
  /** the kind of the break */
  kind: 'reversal_choch' | 'continuation_bos';
  /** the validation status of the break */
  status: StructureEventStatus;
  /** the price of the protected swing that carried the structure */
  protectedPrice: number | null;
  /** the type of the protected swing: a lower high or a higher low */
  protectedType: 'LH' | 'HL' | null;
  /** the price of the structure that was broken */
  brokenPrice: number | null;
  /** the index of the candle that closed beyond the protected level */
  breakIndex: number | null;
  /** the close of the confirming candle */
  confirmationClose: number | null;
  /** the timeframe the event was read on */
  timeframe: Timeframe;
  /** the displacement that carried the break */
  displacement: DisplacementMetrics | null;
  /** the validation of the retest of the broken level */
  retest: RetestStatus;
  /** the human readable validation status */
  validation: string;
  /** the id of the liquidity event the break belongs to */
  trapId: string | null;
  /** the unix time of the break */
  time: number;
  /** the index of the candle the event is drawn at */
  eventIndex: number;
  /** the reason of the verdict */
  reason: string;
  /** the raw structural verdict the event was built on */
  structural: StructuralBreak;
}

export interface StructureEventsInput {
  candles: Candle[];
  swings: SwingPoint[];
  traps: TrapEvent[];
  timeframe: Timeframe;
  displacementConfig?: Partial<DisplacementConfig>;
  structureConfig?: Partial<ProtectedStructureConfig>;
  retestConfig?: Partial<RetestConfig>;
}

/**
 * Builds every structure event of a series, newest first.
 */
export function buildStructureEvents(input: StructureEventsInput): StructureEvent[] {
  const { candles, swings, traps, timeframe } = input;
  if (!candles.length) return [];
  const lastIndex = candles.length - 1;

  const events: StructureEvent[] = [];

  for (const trap of traps) {
    if (trap.status === 'no_valid_event') continue;

    const direction: 'bullish' | 'bearish' = trap.side === 'SSL' ? 'bullish' : 'bearish';
    const extreme =
      trap.side === 'SSL' ? trap.level - trap.penetration : trap.level + trap.penetration;

    const structural = evaluateBreakAfterSweep(
      candles,
      swings,
      direction,
      {
        index: trap.sweepIndex,
        level: trap.level,
        extreme,
        swingIndex: trap.swingIndex,
      },
      lastIndex,
      input.structureConfig
    );

    if (structural.level === null && structural.breakIndex === null) continue;
    if (structural.kind === 'none' && structural.breakIndex === null) {
      // Nothing was broken at all - there is no event to show.
      if (structural.level === null) continue;
    }

    const breakIndex = structural.breakIndex;
    const retest: RetestStatus =
      breakIndex === null || structural.level === null
        ? 'no_retest'
        : validateRetest(
            candles,
            structural.level,
            direction,
            breakIndex,
            lastIndex,
            input.retestConfig
          ).status;

    const displacement: DisplacementMetrics | null =
      breakIndex === null
        ? null
        : displacementOfBreak(candles, breakIndex, direction, input.displacementConfig);

    let status: StructureEventStatus;
    let validation: string;

    if (structural.kind === 'continuation_bos') {
      status = 'continuation';
      validation = 'Continuation of the existing trend - not a change of character';
    } else if (!structural.valid || breakIndex === null) {
      status = 'potential';
      validation = structural.reason;
    } else if (retest === 'invalidated') {
      status = 'failed';
      validation = 'The retest of the broken level failed - the CHoCH did not hold';
    } else {
      status = 'confirmed';
      validation =
        retest === 'rejected'
          ? 'The retest of the broken level was rejected - the CHoCH is validated'
          : 'A completed candle closed beyond the protected level';
    }

    events.push({
      id: `struct-${trap.id}`,
      direction,
      kind: structural.kind === 'continuation_bos' ? 'continuation_bos' : 'reversal_choch',
      status,
      protectedPrice: structural.level,
      protectedType: structural.swingType,
      brokenPrice: structural.level,
      breakIndex,
      confirmationClose: structural.breakClose,
      timeframe,
      displacement,
      retest,
      validation,
      trapId: trap.id,
      time: breakIndex === null ? candles[trap.sweepIndex].time : candles[breakIndex].time,
      eventIndex: breakIndex ?? trap.sweepIndex,
      reason: structural.reason,
      structural,
    });
  }

  return events.sort((a, b) => (b.breakIndex ?? b.time) - (a.breakIndex ?? a.time));
}
