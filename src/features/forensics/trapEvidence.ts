import type { Candle, LiquiditySide } from '../../types';
import type { StructuralBreak } from './protectedStructure';
import type { TrapEvent, TrapStatus } from './traps';

/**
 * The evidence behind every liquidity event.
 *
 * A label without evidence is a guess. This module turns a trap event into
 * the facts that support it:
 *
 *  - the level that was attacked,
 *  - the price that broke or broke down through it,
 *  - the candle that reclaimed it,
 *  - the evidence that the reclaim was a rejection,
 *  - whether the event is confirmed or only suspected,
 *  - whether the structure that followed confirms a reversal.
 *
 * The rule that matters most: a simple sweep of a liquidity pool is never
 * labelled as a confirmed trap. A trap needs the reclaim to be rejected
 * afterwards, and the label says exactly that.
 */

export interface TrapEvidence {
  /** the id of the trap event */
  id: string;
  side: LiquiditySide;
  /** the classification of the event */
  status: TrapStatus;
  /** the liquidity level that was attacked */
  originalLevel: number;
  /** the extreme price that broke or broke down through the level */
  breakoutPrice: number;
  /** the index of the candle that reached the breakout price */
  breakoutIndex: number;
  /** the unix time of the breakout candle */
  breakoutTime: number;
  /** the index of the candle that closed back inside the level */
  reclaimIndex: number | null;
  /** the unix time of the reclaim candle */
  reclaimTime: number | null;
  /** the close of the reclaim candle */
  reclaimClose: number | null;
  /** how far inside the level the reclaim closed, in price units */
  reclaimDistance: number | null;
  /** the size of the reclaim candle body, in price units */
  reclaimBody: number | null;
  /** how many times the level was attacked inside the episode */
  attackCount: number;
  /** how deep the pierce was, in ATR units */
  penetrationAtr: number;
  /** true when the level was only pierced by the wick */
  wickOnly: boolean;
  /** the evidence that the reclaim was a rejection */
  rejectionEvidence: string;
  /** the strength of the rejection, 0..1 */
  rejectionStrength: number;
  /** true when the event is a confirmed sweep or a confirmed trap */
  confirmed: boolean;
  /** true when the event is only suspected */
  suspected: boolean;
  /** true when the structure that followed confirms a reversal */
  structureConfirmsReversal: boolean;
  /** the explanation of the structure verdict */
  structureNote: string;
  /** the label the chart may use */
  label: string;
}

/**
 * The label of a liquidity event.
 *
 * A sweep is never called a trap. Only a rejected reclaim is a trap, and even
 * then it stays "suspected" until the structure confirms it.
 */
export function trapEvidenceLabel(status: TrapStatus): string {
  switch (status) {
    case 'potential_sweep':
      return 'POTENTIAL SWEEP';
    case 'confirmed_sweep':
      return 'CONFIRMED SWEEP';
    case 'suspected_trap':
      return 'SUSPECTED TRAP';
    case 'trap_invalidated':
      return 'TRAP INVALID';
    case 'no_valid_event':
      return 'BREAKOUT';
    default:
      return 'LIQUIDITY EVENT';
  }
}

/**
 * Builds the evidence of one liquidity event.
 */
export function buildTrapEvidence(
  candles: Candle[],
  trap: TrapEvent,
  structural: StructuralBreak | null = null
): TrapEvidence {
  const sweepCandle = candles[trap.sweepIndex];
  const breakoutPrice =
    trap.side === 'BSL'
      ? trap.level + trap.penetration
      : trap.level - trap.penetration;

  let reclaimIndex = trap.reclaimIndex;
  if (reclaimIndex === null) {
    // The reclaim may be missing from the event when the level was reclaimed
    // and the reclaim was rejected again. It is searched here so the evidence
    // is always complete.
    for (let index = trap.sweepIndex; index < candles.length; index += 1) {
      const candle = candles[index];
      const inside = trap.side === 'BSL' ? candle.close < trap.level : candle.close > trap.level;
      if (inside) {
        reclaimIndex = index;
        break;
      }
    }
  }

  const reclaimCandle = reclaimIndex === null ? null : candles[reclaimIndex] ?? null;
  const reclaimClose = reclaimCandle ? reclaimCandle.close : null;
  const reclaimDistance =
    reclaimClose === null ? null : Math.abs(trap.level - reclaimClose);
  const reclaimBody = reclaimCandle
    ? Math.abs(reclaimCandle.close - reclaimCandle.open)
    : null;

  // The rejection is the size of the reclaim measured against the size of the
  // pierce. A reclaim that is small compared with the pierce is weak evidence.
  const penetration = Math.max(trap.penetration, 1e-9);
  const rejectionStrength = reclaimDistance === null ? 0 : Math.min(1, reclaimDistance / penetration);

  const rejectionEvidence = (() => {
    if (reclaimCandle === null || reclaimDistance === null) {
      return 'There is no candle that closed back inside the level yet';
    }
    const distance = reclaimDistance.toFixed(4);
    const body = (reclaimBody ?? 0).toFixed(4);
    if (trap.wickOnly) {
      return `The level was pierced by the wick only and the candle closed ${distance} back inside it (body ${body})`;
    }
    if (rejectionStrength >= 0.5) {
      return `Price closed ${distance} back inside the level, which is ${Math.round(
        rejectionStrength * 100
      )}% of the pierce (body ${body})`;
    }
    return `Price closed ${distance} back inside the level, but that is only ${Math.round(
      rejectionStrength * 100
    )}% of the pierce - the reclaim is weak evidence`;
  })();

  const reversal =
    structural !== null &&
    structural.valid &&
    structural.kind === 'reversal_choch' &&
    structural.breakIndex !== null &&
    structural.breakIndex >= trap.sweepIndex;

  const structureNote = (() => {
    if (!structural) {
      return 'The structure after the liquidity event has not been evaluated yet';
    }
    if (structural.kind === 'continuation_bos') {
      return 'The structure that followed continued the existing trend - it is not a reversal';
    }
    if (structural.kind === 'none' || structural.breakIndex === null) {
      return structural.reason;
    }
    if (!structural.valid) {
      return structural.reason;
    }
    return 'The structure that followed closed beyond the protected level - the reversal is confirmed';
  })();

  const suspected = trap.status === 'suspected_trap';
  // A sweep is only confirmed when the reclaim held. A suspected trap is
  // only confirmed when the structure that followed confirms the reversal.
  const confirmed = trap.status === 'confirmed_sweep' || (suspected && reversal);

  return {
    id: trap.id,
    side: trap.side,
    status: trap.status,
    originalLevel: trap.level,
    breakoutPrice,
    breakoutIndex: trap.sweepIndex,
    breakoutTime: sweepCandle ? sweepCandle.time : 0,
    reclaimIndex,
    reclaimTime: reclaimCandle ? reclaimCandle.time : null,
    reclaimClose,
    reclaimDistance,
    reclaimBody,
    attackCount: trap.attackCount,
    penetrationAtr: trap.penetrationAtr,
    wickOnly: trap.wickOnly,
    rejectionEvidence,
    rejectionStrength,
    confirmed,
    suspected,
    structureConfirmsReversal: reversal,
    structureNote,
    label: suspected && reversal ? 'CONFIRMED TRAP' : trapEvidenceLabel(trap.status),
  };
}
