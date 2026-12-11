import type { Timeframe } from '../constants';
import type { EngineSnapshot, MarketTrend } from '../types';

/**
 * Multi time frame validation.
 *
 * 4H  -> major direction
 * 1H  -> structure confirmation
 * 15M -> sweep context
 * 5M  -> CHoCH confirmation / execution
 *
 * A lower timeframe never overrules a higher timeframe. When the lower
 * timeframe produces a CHoCH against the higher timeframe structure the
 * result is reported as a conflict (a warning), never as a forced signal.
 */
export const MTF_ROLE: Record<Timeframe, string> = {
  '4H': 'Major direction',
  '1H': 'Structure confirmation',
  '15m': 'Sweep context',
  '5m': 'CHoCH confirmation / execution',
};

export interface MtfFrame {
  timeframe: Timeframe;
  role: string;
  trend: MarketTrend;
  lastSwingHigh: number | null;
  lastSwingLow: number | null;
  /** true when the frame had enough candles to be evaluated */
  ready: boolean;
}

export interface MtfState {
  frames: MtfFrame[];
  /** true when every higher timeframe could be evaluated */
  complete: boolean;
  /** the direction of the highest available timeframe */
  majorBias: MarketTrend;
}

export interface MtfEvaluation {
  /** the higher timeframe direction the signal was checked against */
  against: Timeframe | null;
  majorBias: MarketTrend;
  /** true when the signal direction agrees with the higher timeframe */
  aligned: boolean;
  /** true when the higher timeframe is explicitly opposed */
  conflict: boolean;
  warnings: string[];
}

const ORDER: Timeframe[] = ['4H', '1H', '15m', '5m'];

function frameFromSnapshot(timeframe: Timeframe, snapshot: EngineSnapshot | undefined): MtfFrame {
  const highs = snapshot?.swings.filter((s) => s.type === 'high') ?? [];
  const lows = snapshot?.swings.filter((s) => s.type === 'low') ?? [];
  const lastHigh = highs.length ? highs[highs.length - 1].price : null;
  const lastLow = lows.length ? lows[lows.length - 1].price : null;
  return {
    timeframe,
    role: MTF_ROLE[timeframe],
    trend: snapshot?.trend ?? 'range',
    lastSwingHigh: lastHigh,
    lastSwingLow: lastLow,
    ready: Boolean(snapshot && snapshot.candles.length >= 12),
  };
}

export function buildMtfState(
  snapshots: Partial<Record<Timeframe, EngineSnapshot | undefined>>
): MtfState {
  const frames = ORDER.map((timeframe) => frameFromSnapshot(timeframe, snapshots[timeframe]));
  const ready = frames.filter((frame) => frame.ready);
  const major = ready[0] ?? frames[0];
  return {
    frames,
    complete: frames.every((frame) => frame.ready),
    majorBias: major.trend,
  };
}

/**
 * Checks a CHoCH direction against the higher time frame structure.
 *
 * The highest time frame with data decides. A CHoCH that opposes it is a
 * conflict and is surfaced as a warning - the signal is never promoted to a
 * clean, confirmed XAU/USD event.
 */
export function evaluateSignal(
  direction: 'bullish' | 'bearish',
  state: MtfState,
  executionTimeframe: Timeframe
): MtfEvaluation {
  const executionIndex = ORDER.indexOf(executionTimeframe);
  const higher = state.frames
    .slice(0, executionIndex === -1 ? 0 : executionIndex)
    .filter((frame) => frame.ready);
  const against = higher[0] ?? null;
  const bias = against ? against.trend : state.majorBias;

  const warnings: string[] = [];
  const opposed = bias === 'range' ? null : bias === 'bullish' ? 'bearish' : 'bullish';
  // Without a ready higher timeframe there is no structure that could oppose
  // the signal, so missing data is never reported as a conflict. It stays a
  // warning and the setup engine treats it as unconfirmed by structure.
  const conflict = against !== null && opposed === direction;

  if (!against) {
    warnings.push('No higher timeframe data available - signal is unconfirmed by structure');
  } else if (conflict) {
    warnings.push(
      `${against.timeframe} structure is ${bias} while this ${executionTimeframe} CHoCH is ${direction}`
    );
  }

  for (const frame of higher.slice(1)) {
    if (frame.trend === 'range') continue;
    if (frame.trend !== direction) {
      warnings.push(`${frame.timeframe} trend (${frame.trend}) does not confirm ${direction}`);
    }
  }

  return {
    against: against?.timeframe ?? null,
    majorBias: bias,
    aligned: Boolean(against) && !conflict,
    conflict,
    warnings,
  };
}
