import type { Timeframe } from '../../constants';
import type { MtfState } from '../../engine/mtf';
import type { Candle, SwingPoint } from '../../types';
import { computeTrend } from '../../engine/structure';

/**
 * Module 5 - the multi timeframe validation.
 *
 * The roles of the frames are fixed:
 *
 *   4H  major directional structure
 *   1H  protected structure
 *   15M liquidity and reversal context
 *   5M  entry confirmation
 *
 * A lower timeframe never overrides a higher one. When the 5 minute frame
 * says something the 4 hour frame does not agree with, the conflict is
 * reported and the quality of the setup is reduced - the higher timeframe
 * always wins.
 */

export type MtfRole = 'major' | 'protected' | 'context' | 'entry';

export interface MtfFrameRead {
  timeframe: Timeframe;
  role: MtfRole;
  /** the direction of the structure of the frame */
  trend: 'bullish' | 'bearish' | 'range';
  /** the number of confirmed swings of the frame */
  swingCount: number;
  /** true when the frame carried enough data to be read */
  ready: boolean;
  /** true when the frame agrees with the direction of the setup */
  agrees: boolean;
}

export interface MtfValidation {
  frames: MtfFrameRead[];
  /** the direction of the highest frame that carried data */
  majorBias: 'bullish' | 'bearish' | 'range';
  /** true when every frame that carried data agrees with the direction */
  aligned: boolean;
  /** true when a higher frame is explicitly opposed */
  conflict: boolean;
  /** the frames that disagree with the direction */
  conflictingFrames: Timeframe[];
  /** the number of frames that carried data */
  framesReady: number;
  /** the human readable warnings */
  warnings: string[];
}

const ROLE_BY_TIMEFRAME: Record<Timeframe, MtfRole> = {
  '4H': 'major',
  '1H': 'protected',
  '15m': 'context',
  '5m': 'entry',
};

const ORDER: Timeframe[] = ['4H', '1H', '15m', '5m'];

/**
 * Reads the structure of one frame.
 *
 * The trend is computed from the confirmed swings of the frame, exactly like
 * the engine does it, so the two never disagree about the direction.
 */
export function readFrame(
  timeframe: Timeframe,
  candles: Candle[],
  swings: SwingPoint[],
  direction: 'bullish' | 'bearish',
  minSwingPct: number
): MtfFrameRead {
  const closed = candles.filter((candle) => candle.closed);
  const trend = computeTrend(swings, closed.length - 1, minSwingPct);
  const confirmed = swings.filter((swing) => swing.confirmedIndex <= closed.length - 1);
  return {
    timeframe,
    role: ROLE_BY_TIMEFRAME[timeframe],
    trend,
    swingCount: confirmed.length,
    ready: closed.length >= 12 && confirmed.length >= 2,
    agrees: trend === direction,
  };
}

/**
 * Validates a direction against the higher timeframes.
 *
 * The frames are read from the top down. The first frame that disagrees with
 * the direction and carries data is the one that decides: the setup is in
 * conflict and the quality is reduced, but the signal itself is never
 * promoted by the lower timeframe.
 */
export function validateMtf(input: {
  direction: 'bullish' | 'bearish';
  /** the frames of the market, keyed by their timeframe */
  frames: Partial<Record<Timeframe, { candles: Candle[]; swings: SwingPoint[] }>>;
  minSwingPct?: number;
}): MtfValidation {
  const minSwingPct = input.minSwingPct ?? 0.0006;
  const frames: MtfFrameRead[] = [];
  const warnings: string[] = [];

  for (const timeframe of ORDER) {
    const frame = input.frames[timeframe];
    if (!frame) {
      frames.push({
        timeframe,
        role: ROLE_BY_TIMEFRAME[timeframe],
        trend: 'range',
        swingCount: 0,
        ready: false,
        agrees: false,
      });
      continue;
    }
    frames.push(
      readFrame(timeframe, frame.candles, frame.swings, input.direction, minSwingPct)
    );
  }

  const ready = frames.filter((frame) => frame.ready);
  const framesReady = ready.length;
  const major = ready[0] ?? frames[0];

  const conflictingFrames: Timeframe[] = [];
  for (const frame of ready) {
    if (frame.trend === 'range') continue;
    if (frame.trend !== input.direction) conflictingFrames.push(frame.timeframe);
  }

  // The highest frame that carries data decides the conflict.
  const majorConflict = major.ready
    ? major.trend !== 'range' && major.trend !== input.direction
    : false;

  if (majorConflict) {
    warnings.push(
      `${major.timeframe} structure is ${major.trend} while this setup is ${input.direction}`
    );
  }
  for (const frame of ready.slice(1)) {
    if (frame.trend === 'range') continue;
    if (frame.trend !== input.direction) {
      warnings.push(
        `${frame.timeframe} trend (${frame.trend}) does not confirm ${input.direction}`
      );
    }
  }
  if (!framesReady) {
    warnings.push('No higher timeframe data available - the setup is unconfirmed by structure');
  }

  return {
    frames,
    majorBias: major.ready ? major.trend : 'range',
    aligned: framesReady > 0 && !majorConflict && conflictingFrames.length === 0,
    conflict: majorConflict,
    conflictingFrames,
    framesReady,
    warnings,
  };
}

/**
 * The frames of a state that was built by the engine.
 */
export function framesFromMtfState(state: MtfState): MtfFrameRead[] {
  return state.frames.map((frame) => ({
    timeframe: frame.timeframe,
    role: ROLE_BY_TIMEFRAME[frame.timeframe],
    trend: frame.trend,
    swingCount: 0,
    ready: frame.ready,
    agrees: frame.trend === 'range' ? false : frame.trend === 'bullish',
  }));
}
