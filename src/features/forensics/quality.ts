import type { DisplacementMetrics } from './displacement';
import type { TrapEvent } from './traps';
import type { RetestResult } from './retest';
import type { StructuralBreak } from './protectedStructure';

/**
 * Module 7 - the transparent quality score.
 *
 * The score is a checklist, not a probability. It answers one question: how
 * many of the conditions of a genuine reversal are actually met?
 *
 *   sweep quality                 20
 *   reclaim and rejection         15
 *   displacement                  20
 *   protected structure break     20
 *   retest acceptance             15
 *   higher timeframe alignment    10
 *
 * A mandatory structural condition is never rescued by a high score. The
 * score only describes the quality of a setup that already has its structure.
 */

export interface QualityBreakdown {
  /** 0..20 */
  sweep: number;
  /** 0..15 */
  reclaim: number;
  /** 0..20 */
  displacement: number;
  /** 0..20 */
  structure: number;
  /** 0..15 */
  retest: number;
  /** 0..10 */
  higherTimeframe: number;
}

export interface QualityScore {
  /** 0..100 - a checklist score, NOT a probability of profit */
  score: number;
  breakdown: QualityBreakdown;
  /** true when every mandatory condition is met */
  mandatoryMet: boolean;
  /** the mandatory conditions that are not met */
  violations: string[];
}

export const QUALITY_MAX: QualityBreakdown = {
  sweep: 20,
  reclaim: 15,
  displacement: 20,
  structure: 20,
  retest: 15,
  higherTimeframe: 10,
};

/**
 * The score of the sweep.
 *
 * A deep, clean pierce of the level is worth more than a shallow one, and a
 * level that was attacked several times is worth less than a level that was
 * taken once.
 */
export function scoreSweep(trap: TrapEvent | null): number {
  if (!trap) return 0;
  let score = 0;
  // The penetration, in ATR units, is worth up to 12 points.
  score += Math.min(1, trap.penetrationAtr / 0.8) * 12;
  // A clean reclaim is worth 5 points.
  if (trap.reclaimed) score += 5;
  // A repeated attack on the same level is worth 3 points less each time.
  score -= Math.max(0, trap.attackCount - 1) * 3;
  return Math.round(Math.max(0, Math.min(QUALITY_MAX.sweep, score)));
}

/**
 * The score of the reclaim.
 *
 * The reclaim is the moment where the market refused the level, so the size of
 * the rejection and the distance between the extreme and the close decide the
 * score.
 */
export function scoreReclaim(trap: TrapEvent | null): number {
  if (!trap || !trap.reclaimed || trap.reclaimIndex === null) return 0;
  let score = 0;
  // A rejection of 0.3 ATR or more is a full rejection.
  score += Math.min(1, trap.penetrationAtr / 0.6) * 10;
  // A sweep that was only a wick is worth less than a sweep with a body.
  if (trap.wickOnly) score += 3;
  else score += 5;
  return Math.round(Math.max(0, Math.min(QUALITY_MAX.reclaim, score)));
}

/**
 * The score of the displacement.
 */
export function scoreDisplacement(metrics: DisplacementMetrics | null): number {
  if (!metrics || !metrics.isDisplacement) return 0;
  return Math.round(
    Math.max(0, Math.min(QUALITY_MAX.displacement, metrics.quality * QUALITY_MAX.displacement))
  );
}

/**
 * The score of the structural break.
 *
 * A break that was confirmed by a completed close and came with displacement
 * is worth the full score. A break that only happened on a wick is worth
 * nothing, but that case is already a mandatory violation.
 */
export function scoreStructure(
  structural: StructuralBreak | null,
  metrics: DisplacementMetrics | null
): number {
  if (!structural || !structural.valid) return 0;
  let score = 10;
  if (structural.sequenceValid) score += 4;
  if (metrics?.isDisplacement) score += 6;
  return Math.round(Math.max(0, Math.min(QUALITY_MAX.structure, score)));
}

/**
 * The score of the retest.
 */
export function scoreRetest(retest: RetestResult | null): number {
  if (!retest) return 0;
  if (retest.status === 'rejected') {
    let score = Math.round(Math.min(1, retest.rejection) * 12);
    if (retest.fvgRetest) score += 3;
    return Math.round(Math.max(0, Math.min(QUALITY_MAX.retest, score)));
  }
  if (retest.status === 'pending' || retest.status === 'no_retest') {
    // The retest is still open, so only the part of the score that does not
    // depend on the outcome can be awarded.
    return retest.status === 'no_retest' ? 0 : 2;
  }
  return 0;
}

/**
 * The score of the higher timeframe alignment.
 */
export function scoreHigherTimeframe(
  aligned: boolean,
  conflict: boolean,
  framesReady: number
): number {
  if (conflict) return 0;
  if (!aligned) return 0;
  // The full score needs the major frames to be present.
  return framesReady >= 2 ? QUALITY_MAX.higherTimeframe : 5;
}

export interface ScoreInput {
  trap: TrapEvent | null;
  retest: RetestResult | null;
  structural: StructuralBreak | null;
  displacement: DisplacementMetrics | null;
  higherTimeframe: { aligned: boolean; conflict: boolean; framesReady: number };
  /** the mandatory conditions that have to hold */
  mandatory: {
    /** a confirmed sweep of the right side */
    confirmedSweep: boolean;
    /** a genuine reversal break with a completed close */
    reversalBreak: boolean;
    /** the break was confirmed by a displacement */
    displacementConfirmed: boolean;
    /** the retest did not invalidate the structure */
    structureIntact: boolean;
  };
}

/**
 * Builds the quality score of a setup.
 */
export function buildQualityScore(input: ScoreInput): QualityScore {
  const breakdown: QualityBreakdown = {
    sweep: scoreSweep(input.trap),
    reclaim: scoreReclaim(input.trap),
    displacement: scoreDisplacement(input.displacement),
    structure: scoreStructure(input.structural, input.displacement),
    retest: scoreRetest(input.retest),
    higherTimeframe: scoreHigherTimeframe(
      input.higherTimeframe.aligned,
      input.higherTimeframe.conflict,
      input.higherTimeframe.framesReady
    ),
  };

  const score = Math.round(
    breakdown.sweep +
      breakdown.reclaim +
      breakdown.displacement +
      breakdown.structure +
      breakdown.retest +
      breakdown.higherTimeframe
  );

  const violations: string[] = [];
  if (!input.mandatory.confirmedSweep) {
    violations.push('The liquidity sweep was never confirmed');
  }
  if (!input.mandatory.reversalBreak) {
    violations.push('The structure that was broken was not a genuine reversal level');
  }
  if (!input.mandatory.displacementConfirmed) {
    violations.push('The break was not carried by a displacement');
  }
  if (!input.mandatory.structureIntact) {
    violations.push('The structure was invalidated after the confirmation');
  }

  return {
    score: Math.max(0, Math.min(100, score)),
    breakdown,
    mandatoryMet: violations.length === 0,
    violations,
  };
}
