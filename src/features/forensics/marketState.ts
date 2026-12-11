import type { Candle, SwingPoint } from '../../types';
import { sequenceDirection, type ProtectedStructureConfig } from './protectedStructure';
import type { StructureEvent } from './structureEvents';
import type { TrapEvent } from './traps';

/**
 * The state of the market.
 *
 * The chart used to show markers without telling the reader what the market
 * was actually doing. This module names the state, so the screen never forces
 * a direction that the candles do not support.
 *
 * The states are:
 *
 *  - BEARISH TREND: the structure is bearish and nothing contradicts it,
 *  - BULLISH TREND: the structure is bullish and nothing contradicts it,
 *  - BEARISH REVERSAL DEVELOPING: a bearish reversal was confirmed but the
 *    retest did not validate it yet,
 *  - BULLISH REVERSAL DEVELOPING: the mirror of it,
 *  - RANGING: the swings overlap and no direction is supported,
 *  - LIQUIDITY SWEEP: liquidity was just taken and the outcome is open,
 *  - WAITING FOR CONFIRMATION: a sweep happened, the structure has not
 *    confirmed it yet.
 */

export type MarketState =
  | 'BEARISH TREND'
  | 'BULLISH TREND'
  | 'BEARISH REVERSAL DEVELOPING'
  | 'BULLISH REVERSAL DEVELOPING'
  | 'RANGING'
  | 'LIQUIDITY SWEEP'
  | 'WAITING FOR CONFIRMATION';

export interface MarketStateRead {
  state: MarketState;
  /** the direction the state leans to, neutral in a range */
  direction: 'bullish' | 'bearish' | 'neutral';
  confidence: 'high' | 'medium' | 'low';
  /** true when the market is ranging and no direction may be forced */
  ranging: boolean;
  /** the reason of the classification */
  reason: string;
  /** the facts the classification is built on */
  evidence: string[];
}

export interface MarketStateInput {
  candles: Candle[];
  swings: SwingPoint[];
  /** the liquidity events, newest first */
  traps: TrapEvent[];
  /** the structure events, newest first */
  structureEvents: StructureEvent[];
  price?: number;
  structureConfig?: Partial<ProtectedStructureConfig>;
  /** how many candles a fresh liquidity event stays fresh */
  freshSweepBars?: number;
  /** how many candles a confirmed break stays relevant */
  freshBreakBars?: number;
}

const DEFAULT_FRESH_SWEEP_BARS = 3;
const DEFAULT_FRESH_BREAK_BARS = 30;

/**
 * Classifies the state of the market.
 */
export function classifyMarketState(input: MarketStateInput): MarketStateRead {
  const { candles, swings, traps, structureEvents } = input;
  const lastIndex = candles.length - 1;
  const evidence: string[] = [];

  if (candles.length < 10 || !swings.length) {
    return {
      state: 'WAITING FOR CONFIRMATION',
      direction: 'neutral',
      confidence: 'low',
      ranging: false,
      reason: 'There is not enough closed candle data to classify the market',
      evidence,
    };
  }

  const freshSweepBars = input.freshSweepBars ?? DEFAULT_FRESH_SWEEP_BARS;
  const freshBreakBars = input.freshBreakBars ?? DEFAULT_FRESH_BREAK_BARS;
  const minSwingPct = input.structureConfig?.minSwingPct ?? 0.0006;
  const sequence = sequenceDirection(swings, lastIndex, minSwingPct);
  evidence.push(`The swing sequence is ${sequence}`);

  // A breakout that was accepted is not an open liquidity event, it is the
  // end of one. Only the events that are still open are read here.
  const openTraps = traps.filter((trap) => trap.status !== 'no_valid_event');
  const latestTrap = openTraps.length ? openTraps[0] : null;
  const trapAge = latestTrap ? lastIndex - latestTrap.sweepIndex : Number.POSITIVE_INFINITY;

  const latestEvent = structureEvents.length ? structureEvents[0] : null;
  const eventAge =
    latestEvent && latestEvent.breakIndex !== null
      ? lastIndex - latestEvent.breakIndex
      : Number.POSITIVE_INFINITY;

  // --- 1. the liquidity was just taken -------------------------------------
  if (latestTrap && trapAge >= 0 && trapAge <= freshSweepBars) {
    const side = latestTrap.side;
    evidence.push(
      `${side} at ${latestTrap.level.toFixed(2)} was taken ${trapAge} candle(s) ago`
    );
    if (latestTrap.status === 'potential_sweep') {
      evidence.push('Price has not closed back inside the level yet');
      return {
        state: 'LIQUIDITY SWEEP',
        direction: side === 'BSL' ? 'bearish' : 'bullish',
        confidence: 'medium',
        ranging: false,
        reason: 'Liquidity was just taken and the outcome of the sweep is still open',
        evidence,
      };
    }
    evidence.push('Price closed back inside the level');
    return {
      state: 'LIQUIDITY SWEEP',
      direction: side === 'BSL' ? 'bearish' : 'bullish',
      confidence: 'medium',
      ranging: false,
      reason: 'Liquidity was just taken and the level was reclaimed',
      evidence,
    };
  }

  // --- 2. a confirmed reversal that is still developing --------------------
  if (
    latestEvent &&
    latestEvent.kind === 'reversal_choch' &&
    latestEvent.status === 'confirmed' &&
    eventAge <= freshBreakBars
  ) {
    const bullish = latestEvent.direction === 'bullish';
    evidence.push(
      `The ${bullish ? 'bullish' : 'bearish'} CHoCH was confirmed ${eventAge} candle(s) ago`
    );
    if (latestEvent.retest === 'rejected') {
      evidence.push('The retest of the broken level was rejected');
      return {
        state: bullish ? 'BULLISH TREND' : 'BEARISH TREND',
        direction: bullish ? 'bullish' : 'bearish',
        confidence: 'high',
        ranging: false,
        reason: 'The reversal was confirmed and the retest of the broken level held',
        evidence,
      };
    }
    evidence.push('The retest of the broken level is still open');
    return {
      state: bullish ? 'BULLISH REVERSAL DEVELOPING' : 'BEARISH REVERSAL DEVELOPING',
      direction: bullish ? 'bullish' : 'bearish',
      confidence: 'medium',
      ranging: false,
      reason:
        'The reversal was confirmed by a completed close, but the retest of the broken level has not validated it yet',
      evidence,
    };
  }

  // --- 3. a sweep without a confirmed structure ----------------------------
  if (latestTrap && trapAge >= 0 && trapAge <= freshBreakBars) {
    evidence.push(
      `The sweep of ${latestTrap.side} at ${latestTrap.level.toFixed(2)} is ${trapAge} candle(s) old`
    );
    if (latestTrap.status === 'confirmed_sweep' || latestTrap.status === 'suspected_trap') {
      return {
        state: 'WAITING FOR CONFIRMATION',
        direction: latestTrap.side === 'BSL' ? 'bearish' : 'bullish',
        confidence: 'low',
        ranging: false,
        reason:
          'The liquidity was taken, but the structure has not confirmed a reversal yet',
        evidence,
      };
    }
  }

  // --- 4. the trend, or the range ------------------------------------------
  if (sequence === 'bullish') {
    evidence.push('The highs and the lows both rise');
    return {
      state: 'BULLISH TREND',
      direction: 'bullish',
      confidence: 'medium',
      ranging: false,
      reason: 'The swing sequence is bullish and no fresh event contradicts it',
      evidence,
    };
  }
  if (sequence === 'bearish') {
    evidence.push('The highs and the lows both fall');
    return {
      state: 'BEARISH TREND',
      direction: 'bearish',
      confidence: 'medium',
      ranging: false,
      reason: 'The swing sequence is bearish and no fresh event contradicts it',
      evidence,
    };
  }

  evidence.push('The swings overlap - there is no clean sequence');
  return {
    state: 'RANGING',
    direction: 'neutral',
    confidence: 'low',
    ranging: true,
    reason:
      'The swings overlap, so the market is ranging - no directional signal is supported',
    evidence,
  };
}
