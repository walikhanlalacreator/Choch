import type { Candle } from '../../types';
import type { HistoryFact } from './context';

/**
 * The history of the published setups.
 *
 * The copilot is allowed to look at what the engine published before, and to
 * say what the candles show about it. What it is not allowed to do is change
 * the engine because one trade failed, so nothing in this module writes
 * anything: it only reads the log and the candles.
 */

export interface LoggedSetupRecord {
  id: string;
  action: 'BUY' | 'SELL';
  direction: 'bullish' | 'bearish';
  timeframe: string;
  entryLow: number;
  entryHigh: number;
  stopLoss: number;
  invalidation: number;
  tp1: number | null;
  tp1Label: string | null;
  tp2: number | null;
  tp2Label: string | null;
  nextTarget: number | null;
  riskReward: number;
  score: number;
  quality: string;
  time: number;
  withheld: boolean;
}

export interface LoggedSignalRecord {
  id: string;
  direction: 'bullish' | 'bearish';
  liquidity: 'BSL' | 'SSL';
  sweepPrice: number;
  sweepLevel: number;
  protectedLevel: number;
  protectedType: 'LH' | 'HL';
  chochClose: number;
  time: number;
  timeframe: string;
  withheld: boolean;
}

export interface HistoryInput {
  candles: Candle[];
  setups: LoggedSetupRecord[];
  signals: LoggedSignalRecord[];
  /** how many candles the outcome is looked for */
  maxBars?: number;
}

export interface HistoryAnalysis {
  facts: HistoryFact[];
  /** the observations of the history, separated from any prediction */
  observations: string[];
  /** the note that a single failure never changes a parameter */
  note: string;
}

/** True when the candle touched the level. */
function touches(candle: Candle, level: number): boolean {
  return candle.low <= level && candle.high >= level;
}

/**
 * Reads what really happened to a published setup.
 *
 * The walk is conservative: when a single candle reached both the stop and
 * the target, the order of the two is unknown, so the outcome is "unknown"
 * instead of a guess.
 */
export function evaluateSetupOutcome(
  candles: Candle[],
  setup: LoggedSetupRecord,
  maxBars = 400
): { outcome: HistoryFact['outcome']; note: string } {
  const startIndex = candles.findIndex((candle) => candle.time >= setup.time);
  if (startIndex < 0) {
    return { outcome: 'unknown', note: 'There are no candles after the signal in the loaded history' };
  }

  const bullish = setup.direction === 'bullish';
  const entry = (setup.entryLow + setup.entryHigh) / 2;

  let entered = false;
  for (let index = startIndex; index < Math.min(candles.length, startIndex + maxBars); index += 1) {
    const candle = candles[index];
    const inZone = candle.low <= setup.entryHigh && candle.high >= setup.entryLow;
    if (!entered) {
      if (!inZone) continue;
      entered = true;
    }
    const hitStop = touches(candle, setup.stopLoss);
    const hitTp1 = setup.tp1 !== null && touches(candle, setup.tp1);
    if (hitStop && hitTp1) {
      return {
        outcome: 'unknown',
        note: 'One candle reached both the stop and the target, so the order of the two is unknown',
      };
    }
    if (hitStop) {
      return {
        outcome: 'loss',
        note: `The stop at ${setup.stopLoss.toFixed(2)} was reached before the target`,
      };
    }
    if (hitTp1) {
      return {
        outcome: 'win',
        note: `The first target at ${(setup.tp1 ?? 0).toFixed(2)} was reached before the stop`,
      };
    }
    if (bullish ? candle.close < setup.invalidation : candle.close > setup.invalidation) {
      return {
        outcome: 'loss',
        note: `The invalidation level at ${setup.invalidation.toFixed(2)} was closed beyond`,
      };
    }
  }

  if (!entered) {
    return {
      outcome: 'unknown',
      note: `Price never returned to the entry zone ${setup.entryLow.toFixed(2)} - ${setup.entryHigh.toFixed(2)}`,
    };
  }
  return {
    outcome: 'open',
    note: 'The setup is still open in the loaded history - neither the stop nor the target was reached',
  };
}

/**
 * The observations about a finished setup.
 *
 * Every line is an observation about what the candles show. None of them is a
 * prediction, and none of them changes the engine.
 */
function observationsFor(
  candles: Candle[],
  setup: LoggedSetupRecord,
  outcome: HistoryFact['outcome'],
  note: string
): string[] {
  const lines: string[] = [note];
  const startIndex = candles.findIndex((candle) => candle.time >= setup.time);
  if (startIndex < 0) return lines;

  const bullish = setup.direction === 'bullish';
  const entry = (setup.entryLow + setup.entryHigh) / 2;

  // Did price reach the entry zone at all?
  let enteredAt = -1;
  for (let index = startIndex; index < candles.length; index += 1) {
    const candle = candles[index];
    if (candle.low <= setup.entryHigh && candle.high >= setup.entryLow) {
      enteredAt = index;
      break;
    }
  }
  if (enteredAt < 0) {
    lines.push(
      'The price never revisited the entry zone, so the setup was never really on - the entry logic was too far away from the market'
    );
    return lines;
  }

  const entryCandle = candles[enteredAt];
  const excursion = bullish
    ? Math.max(...candles.slice(enteredAt, enteredAt + 40).map((candle) => candle.high))
    : Math.min(...candles.slice(enteredAt, enteredAt + 40).map((candle) => candle.low));
  const stopDistance = Math.abs(entry - setup.stopLoss);
  const excursionDistance = Math.abs(excursion - entry);

  if (outcome === 'loss' && excursionDistance < stopDistance) {
    lines.push(
      'Price never moved far enough in the direction of the trade to reach the stop - the entry was taken against the flow rather than with it'
    );
  }
  if (outcome === 'win') {
    lines.push(
      'The move carried the price through the liquidity the setup aimed at, so the sweep logic of the engine held on this occasion'
    );
  }
  if (outcome === 'open') {
    lines.push(
      'The sample does not contain enough candles after the signal to judge the outcome - it is neither a win nor a failure'
    );
  }
  lines.push(
    `The entry was ${entryCandle.low.toFixed(2)} - ${entryCandle.high.toFixed(2)} at the time it was reached, with a stop ${stopDistance.toFixed(2)} away`
  );
  return lines;
}

/**
 * Analyses the published history of the instrument.
 */
export function analyseHistory(input: HistoryInput): HistoryAnalysis {
  const maxBars = input.maxBars ?? 400;
  const facts: HistoryFact[] = [];

  for (const setup of input.setups.slice(0, 40)) {
    const { outcome, note } = evaluateSetupOutcome(input.candles, setup, maxBars);
    facts.push({
      id: setup.id,
      action: setup.action,
      direction: setup.direction,
      timeframe: setup.timeframe,
      time: setup.time,
      entryLow: setup.entryLow,
      entryHigh: setup.entryHigh,
      stopLoss: setup.stopLoss,
      tp1: setup.tp1,
      tp2: setup.tp2,
      riskReward: setup.riskReward,
      score: setup.score,
      outcome,
      outcomeNote: note,
    });
  }

  const observations: string[] = [];
  const finished = facts.filter((fact) => fact.outcome === 'win' || fact.outcome === 'loss');
  const wins = facts.filter((fact) => fact.outcome === 'win').length;
  const losses = facts.filter((fact) => fact.outcome === 'loss').length;
  const unknown = facts.filter((fact) => fact.outcome === 'unknown').length;

  if (!facts.length) {
    observations.push('No setup has been published on this instrument yet, so there is no history to review');
  } else {
    observations.push(
      `${facts.length} setups were published: ${wins} reached the first target, ${losses} hit the stop, ${unknown} cannot be decided from the loaded candles`
    );
    if (finished.length >= 3) {
      observations.push(
        `${wins} of ${finished.length} decided setups reached their first target - this is a count, not a probability of the next one`
      );
    } else {
      observations.push(
        `Only ${finished.length} of the setups can be decided from the loaded candles, which is too few to say anything about the engine`
      );
    }
  }

  const withheldSignals = input.signals.filter((signal) => signal.withheld).length;
  if (input.signals.length) {
    observations.push(
      `${input.signals.length} CHoCH signals were logged, ${withheldSignals} of them were withheld because the higher timeframe conflicted`
    );
  }

  return {
    facts,
    observations,
    note:
      'These are observations about past candles. A single failed trade is not a reason to change a parameter, and nothing here changes one.',
  };
}
