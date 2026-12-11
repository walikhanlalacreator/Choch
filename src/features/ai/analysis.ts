import type { Candle } from '../../types';
import { measureDisplacement } from '../forensics/displacement';
import type { AiContext, CandleFact } from './context';

/**
 * The institutional reading of the market.
 *
 * Every line of the analysis is derived from the facts in the context. The
 * copilot never claims to know who was in the market: it describes the price
 * behaviour (liquidity taken, structure broken, displacement measured) and
 * names the pattern that behaviour resembles.
 */

export interface InstitutionalAnalysis {
  amd: {
    phase: 'accumulation' | 'manipulation' | 'distribution' | 'not determinable';
    confidence: 'low' | 'medium' | 'high';
    evidence: string[];
    note: string;
  };
  liquidity: {
    pools: string[];
    equalHighs: string[];
    equalLows: string[];
    sweeps: string[];
    failedBreakouts: string[];
  };
  structure: string[];
  displacement: string[];
  gaps: string[];
  sections: { title: string; lines: string[] }[];
  disclaimer: string;
}

const DISCLAIMER =
  'This is a description of what the candles and the levels show. It is not knowledge of real orders, of positions or of intent - candles cannot tell who was in the market.';

function fmt(value: number, decimals = 2): string {
  return value.toFixed(decimals);
}

/**
 * The accumulation, manipulation and distribution reading.
 *
 * The classification only fires when the evidence is there. Everything else
 * is reported as "not determinable", because AMD is a story about the market
 * that is easy to force onto any chart.
 */
export function classifyAmd(context: AiContext): InstitutionalAnalysis['amd'] {
  const evidence: string[] = [];
  const traps = context.events.traps;
  const fresh = traps.filter((trap) => trap.breakoutIndex >= context.visible.last - 10);

  if (fresh.length) {
    for (const trap of fresh.slice(0, 2)) {
      evidence.push(
        `${trap.side} at ${fmt(trap.level)} was taken ${context.visible.last - trap.breakoutIndex} candle(s) ago and closed back at ${fmt(trap.reclaimClose ?? trap.breakoutPrice)}`
      );
    }
    return {
      phase: 'manipulation',
      confidence: fresh[0].confirmed ? 'medium' : 'low',
      evidence,
      note:
        'Liquidity was taken recently, which is the behaviour the manipulation phase describes. The phase itself is not confirmed until the structure follows through.',
    };
  }

  const range = context.structure.sequence === 'range';
  const nearHigh = context.structure.lastHigh !== null && context.price >= context.structure.lastHigh * 0.995;
  const nearLow = context.structure.lastLow !== null && context.price <= context.structure.lastLow * 1.005;

  if (range && nearLow && context.liquidity.equalLows.length) {
    evidence.push(
      `The market is in a range and trades near its low at ${fmt(context.structure.lastLow ?? 0)}`
    );
    evidence.push(
      `There ${context.liquidity.equalLows.length === 1 ? 'is' : 'are'} ${context.liquidity.equalLows.length} equal low pool(s) below the price`
    );
    return {
      phase: 'accumulation',
      confidence: 'low',
      evidence,
      note:
        'Repeated defence of a low inside a range resembles accumulation, but the same behaviour is also what a range makes before it breaks down. The evidence does not separate the two.',
    };
  }

  if (range && nearHigh && context.liquidity.equalHighs.length) {
    evidence.push(
      `The market is in a range and trades near its high at ${fmt(context.structure.lastHigh ?? 0)}`
    );
    evidence.push(
      `There ${context.liquidity.equalHighs.length === 1 ? 'is' : 'are'} ${context.liquidity.equalHighs.length} equal high pool(s) above the price`
    );
    return {
      phase: 'distribution',
      confidence: 'low',
      evidence,
      note:
        'Repeated defence of a high inside a range resembles distribution, but the same behaviour is also what a range makes before it breaks out. The evidence does not separate the two.',
    };
  }

  evidence.push('No pattern of the three phases is supported by the current evidence');
  return {
    phase: 'not determinable',
    confidence: 'low',
    evidence,
    note:
      'Accumulation, manipulation and distribution are not readable with confidence from candles alone, so the copilot does not name a phase here.',
  };
}

/**
 * The institutional reading of the market.
 */
export function analyseInstitutional(context: AiContext): InstitutionalAnalysis {
  const amd = classifyAmd(context);

  const pools: string[] = [];
  for (const level of context.liquidity.nearestBsl) {
    pools.push(
      `BSL at ${fmt(level.price)} (${level.label.replace(/^BSL /, '')}, ${fmt(level.distance)} away, ${level.touches} touch(es))`
    );
  }
  for (const level of context.liquidity.nearestSsl) {
    pools.push(
      `SSL at ${fmt(level.price)} (${level.label.replace(/^SSL /, '')}, ${fmt(level.distance)} away, ${level.touches} touch(es))`
    );
  }
  if (!pools.length) pools.push('There is no untouched pool in range on this timeframe');

  const equalHighs = context.liquidity.equalHighs.map(
    (level) => `Equal highs at ${fmt(level.price)} with ${level.touches} touches`
  );
  const equalLows = context.liquidity.equalLows.map(
    (level) => `Equal lows at ${fmt(level.price)} with ${level.touches} touches`
  );

  const sweeps: string[] = [];
  const failedBreakouts: string[] = [];
  for (const trap of context.events.traps) {
    const line = `${trap.label}: ${trap.side} at ${fmt(trap.level)}, breakout at ${fmt(
      trap.breakoutPrice
    )} (${fmt(trap.penetrationAtr)} ATR deep)`;
    if (trap.status === 'suspected_trap' || trap.status === 'trap_invalidated') {
      failedBreakouts.push(`${line} - ${trap.rejectionEvidence}`);
    } else {
      sweeps.push(line);
    }
  }
  if (!sweeps.length) sweeps.push('No liquidity sweep was detected in the recent history');
  if (!failedBreakouts.length) {
    failedBreakouts.push('No failed breakout was detected in the recent history');
  }

  const structure: string[] = [];
  structure.push(
    `The swing sequence is ${context.structure.sequence}, the last high is ${fmt(context.structure.lastHigh ?? 0)} and the last low is ${fmt(context.structure.lastLow ?? 0)}`
  );
  if (context.structure.protectedForBullish) {
    structure.push(
      `A bullish change of character needs a completed close above the protected lower high at ${fmt(context.structure.protectedForBullish.level)}`
    );
  } else {
    structure.push('There is no clean protected lower high to break at the moment');
  }
  if (context.structure.protectedForBearish) {
    structure.push(
      `A bearish change of character needs a completed close below the protected higher low at ${fmt(context.structure.protectedForBearish.level)}`
    );
  } else {
    structure.push('There is no clean protected higher low to break at the moment');
  }
  for (const event of context.events.structures.slice(0, 3)) {
    structure.push(
      `${event.status.toUpperCase()} ${event.kind === 'reversal_choch' ? 'CHoCH' : 'BOS'} ${
        event.direction
      }: protected ${event.protectedType ?? 'n/a'} at ${fmt(event.protectedPrice ?? 0)}, close ${
        event.confirmationClose === null ? 'none' : fmt(event.confirmationClose)
      } - ${event.validation}`
    );
  }

  const displacement: string[] = [];
  for (const event of context.events.structures.slice(0, 3)) {
    if (event.displacementBodyAtr === null) {
      displacement.push('A break without a displacement measurement');
      continue;
    }
    displacement.push(
      `The displacement of the ${event.direction} break was ${fmt(event.displacementBodyAtr)} ATR of body${
        event.displacementConfirmed ? ' - confirmed' : ' - below the threshold, so it is weak'
      }`
    );
  }
  if (!displacement.length) displacement.push('No break with a displacement measurement yet');

  const gaps: string[] = [];
  for (const gap of context.gaps.fvg.slice(0, 3)) {
    gaps.push(
      `An open ${gap.direction} fair value gap between ${fmt(gap.bottom)} and ${fmt(gap.top)} (${gap.touches} touch(es))`
    );
  }
  for (const block of context.gaps.orderBlocks.slice(0, 3)) {
    gaps.push(
      `An active ${block.direction} order block between ${fmt(block.zoneLow)} and ${fmt(block.zoneHigh)}, created by a ${fmt(block.displacementAtr)} ATR displacement`
    );
  }
  if (!gaps.length) gaps.push('There is no open fair value gap or active order block in the recent history');

  const sections = [
    { title: 'Liquidity pools', lines: pools },
    { title: 'Equal highs and lows', lines: equalHighs.concat(equalLows).length ? equalHighs.concat(equalLows) : ['No equal highs or lows are resting on this timeframe'] },
    { title: 'Sweeps', lines: sweeps },
    { title: 'Failed breakouts', lines: failedBreakouts },
    { title: 'Protected structure', lines: structure },
    { title: 'Displacement', lines: displacement },
    { title: 'Fair value gaps and order blocks', lines: gaps },
  ];

  return {
    amd,
    liquidity: { pools, equalHighs, equalLows, sweeps, failedBreakouts },
    structure,
    displacement,
    gaps,
    sections,
    disclaimer: DISCLAIMER,
  };
}

export interface TargetCall {
  side: 'BSL' | 'SSL';
  price: number;
  label: string;
  why: string;
  /** the distance from the price in the units of the instrument */
  distance: number;
  /** the distance from the price in percent */
  distancePercent: number;
}

export interface TargetPrediction {
  nearestBsl: TargetCall | null;
  nearestSsl: TargetCall | null;
  mostLikely: TargetCall | null;
  alternative: TargetCall | null;
  bias: 'bullish' | 'bearish' | 'neutral';
  biasReason: string;
  invalidations: string[];
  note: string;
}

/**
 * The next liquidity targets.
 *
 * A target is a level where liquidity rests. It is never a promise that the
 * price will go there.
 */
export function predictNextTargets(context: AiContext): TargetPrediction {
  const bsl = context.liquidity.nearestBsl[0] ?? null;
  const ssl = context.liquidity.nearestSsl[0] ?? null;

  const bslCall: TargetCall | null = bsl
    ? {
        side: 'BSL',
        price: bsl.price,
        label: bsl.label,
        distance: bsl.distance,
        distancePercent: bsl.distancePercent,
        why: `It is the nearest untouched pool above the price (${fmt(bsl.distance)} away, ${fmt(
          bsl.distancePercent
        )}%), it carries ${bsl.touches} touch(es) and price has never traded through it on this series`,
      }
    : null;
  const sslCall: TargetCall | null = ssl
    ? {
        side: 'SSL',
        price: ssl.price,
        label: ssl.label,
        distance: ssl.distance,
        distancePercent: ssl.distancePercent,
        why: `It is the nearest untouched pool below the price (${fmt(ssl.distance)} away, ${fmt(
          ssl.distancePercent
        )}%), it carries ${ssl.touches} touch(es) and price has never traded through it on this series`,
      }
    : null;

  // The direction the market leans to, read from the state and the sequence.
  const state = context.marketState;
  let bias: 'bullish' | 'bearish' | 'neutral' = 'neutral';
  let biasReason = 'The swings overlap, so no direction is supported by the structure';
  if (state && state.direction !== 'neutral') {
    bias = state.direction;
    biasReason = `${state.state}: ${state.reason}`;
  } else if (context.structure.sequence === 'bullish') {
    bias = 'bullish';
    biasReason = 'The highs and the lows both rise';
  } else if (context.structure.sequence === 'bearish') {
    bias = 'bearish';
    biasReason = 'The highs and the lows both fall';
  }

  const calls = [bslCall, sslCall].filter((call): call is TargetCall => call !== null);
  let mostLikely: TargetCall | null = null;
  let alternative: TargetCall | null = null;

  if (calls.length === 1) {
    mostLikely = calls[0];
  } else if (calls.length === 2) {
    const [first, second] = calls;
    // The target in the direction of the bias is the more likely one, unless
    // it is much farther away than the other one.
    const favourFirst = bias === 'bullish' ? first.side === 'BSL' : bias === 'bearish' ? first.side === 'SSL' : false;
    const ratio = first.distance / Math.max(second.distance, 1e-9);
    const pickFirst = favourFirst ? ratio < 2.5 : ratio >= 1 ? true : false;
    mostLikely = pickFirst ? first : second;
    alternative = pickFirst ? second : first;
  }

  const invalidations: string[] = [];
  // The protected level of one direction is the invalidation of the other:
  // the bullish case dies at the protected higher low, and the bearish case
  // dies at the protected lower high.
  if (context.structure.protectedForBearish) {
    invalidations.push(
      `A completed close below ${fmt(context.structure.protectedForBearish.level)} (the protected higher low) removes the bullish case`
    );
  }
  if (context.structure.protectedForBullish) {
    invalidations.push(
      `A completed close above ${fmt(context.structure.protectedForBullish.level)} (the protected lower high) removes the bearish case`
    );
  }
  if (context.liquidity.swept.length) {
    invalidations.push(
      `A sweep of ${fmt(context.liquidity.swept[0].price)} that closes beyond and holds there changes the map, because that pool is no longer untouched`
    );
  }
  if (context.mtf.conflict) {
    invalidations.push(
      `The higher timeframes are in conflict (${context.mtf.conflictingFrames.join(', ')}), so the bias of this timeframe carries less weight`
    );
  }
  if (!invalidations.length) {
    invalidations.push('There is no structural invalidation at the moment - the ranges themselves are the reference');
  }

  return {
    nearestBsl: bslCall,
    nearestSsl: sslCall,
    mostLikely,
    alternative,
    bias,
    biasReason,
    invalidations,
    note:
      'A liquidity target is a level where resting orders tend to sit. It is a level to watch, never a promise that price will reach it.',
  };
}

export interface Scenario {
  direction: 'bullish' | 'bearish';
  headline: string;
  whatNeedsToHappen: string[];
  levelToReclaim: number | null;
  protectedLevelToBreak: number | null;
  confirmation: string[];
  nextTarget: TargetCall | null;
  invalidations: string[];
  note: string;
}

/**
 * The two conditional scenarios.
 *
 * Both are always written down. When the evidence leans to one side, the
 * other one is still there with its own conditions.
 */
export function buildScenarios(context: AiContext): {
  bullish: Scenario;
  bearish: Scenario;
  note: string;
} {
  const targets = predictNextTargets(context);

  const bullishProtected = context.structure.protectedForBullish;
  const bearishProtected = context.structure.protectedForBearish;
  const lastSweep = context.events.traps[0] ?? null;
  const lastStructure = context.events.structures[0] ?? null;

  const bullish: Scenario = {
    direction: 'bullish',
    headline:
      bullishProtected === null
        ? 'There is no clean protected lower high to break yet'
        : `Bullish case: a completed close above ${fmt(bullishProtected.level)}`,
    whatNeedsToHappen: [
      lastSweep && lastSweep.side === 'SSL'
        ? `The reclaim of the sell side liquidity at ${fmt(lastSweep.level)} has to hold`
        : `A sweep of the sell side liquidity below ${fmt(context.structure.lastLow ?? 0)} has to be reclaimed`,
      bullishProtected
        ? `A completed candle close above the protected lower high at ${fmt(bullishProtected.level)}`
        : 'A clean lower high has to form first, so there is something to break',
    ],
    levelToReclaim: lastSweep && lastSweep.side === 'SSL' ? lastSweep.level : null,
    protectedLevelToBreak: bullishProtected ? bullishProtected.level : null,
    confirmation: [
      'The close beyond the protected level has to be a completed close, a wick is not enough',
      'The displacement of the break should be at least 0.7 ATR of body',
      'The retest of the broken level should be rejected',
    ],
    nextTarget: targets.nearestBsl,
    invalidations: [
      bearishProtected
        ? `A completed close below the protected higher low at ${fmt(bearishProtected.level)} invalidates the bullish case`
        : 'Without a protected higher low there is no level whose break would cancel the bullish case',
      'The higher timeframes stay in conflict, so the case carries less weight',
    ],
    note: 'A scenario is a condition, not a forecast. Nothing here says the case will happen.',
  };

  const bearish: Scenario = {
    direction: 'bearish',
    headline:
      bearishProtected === null
        ? 'There is no clean protected higher low to break yet'
        : `Bearish case: a completed close below ${fmt(bearishProtected.level)}`,
    whatNeedsToHappen: [
      lastSweep && lastSweep.side === 'BSL'
        ? `The reclaim of the buy side liquidity at ${fmt(lastSweep.level)} has to hold`
        : `The buy side liquidity above ${fmt(context.structure.lastHigh ?? 0)} has to be swept and reclaimed`,
      bearishProtected
        ? `A completed candle close below the protected higher low at ${fmt(bearishProtected.level)}`
        : 'A clean higher low has to form first, so there is something to break',
    ],
    levelToReclaim: lastSweep && lastSweep.side === 'BSL' ? lastSweep.level : null,
    protectedLevelToBreak: bearishProtected ? bearishProtected.level : null,
    confirmation: [
      'The close beyond the protected level has to be a completed close, a wick is not enough',
      'The displacement of the break should be at least 0.7 ATR of body',
      'The retest of the broken level should be rejected',
    ],
    nextTarget: targets.nearestSsl,
    invalidations: [
      bullishProtected
        ? `A completed close above the protected lower high at ${fmt(bullishProtected.level)} invalidates the bearish case`
        : 'Without a protected lower high there is no level whose break would cancel the bearish case',
      'The higher timeframes stay in conflict, so the case carries less weight',
    ],
    note: 'A scenario is a condition, not a forecast. Nothing here says the case will happen.',
  };

  const note =
    targets.bias === 'neutral'
      ? 'The market is ranging, so both cases are conditional and neither is favoured by the structure.'
      : `The evidence leans ${targets.bias} (${targets.biasReason}), but the ${targets.bias === 'bullish' ? 'bearish' : 'bullish'} case is still written down because it is the risk that matters.`;

  return { bullish, bearish, note };
}

export interface CandleExplanation {
  index: number;
  time: number;
  before: string[];
  during: string[];
  after: string[];
  liquidityTaken: string;
  sweepOrTrap: string;
  displacement: string;
  structureChange: string;
  choch: string;
  protectedBroken: string;
  meaning: string[];
  confirmed: string[];
  hypotheses: string[];
}

/**
 * The explanation of one candle.
 *
 * Everything is read from the candles around the selected one. The confirmed
 * facts and the hypotheses are kept apart.
 */
export function explainCandle(context: AiContext, index: number): CandleExplanation | null {
  const candles = context.candles;
  if (!candles || index < 0 || index >= candles.length) return null;
  const candle = candles[index];
  const previous = index > 0 ? candles[index - 1] : null;
  const next = candles[index + 1] ?? null;

  const before: string[] = [];
  if (previous) {
    before.push(
      `The previous candle closed at ${fmt(previous.close)} after trading between ${fmt(previous.low)} and ${fmt(previous.high)}`
    );
  } else {
    before.push('This is the first candle of the loaded history');
  }
  const swingsBefore = context.swings.filter((swing) => swing.index <= index);
  const lastHighBefore = swingsBefore.filter((swing) => swing.type === 'high').pop();
  const lastLowBefore = swingsBefore.filter((swing) => swing.type === 'low').pop();
  if (lastHighBefore) {
    before.push(
      `The last confirmed swing high before it was ${fmt(lastHighBefore.price)} and the last confirmed swing low was ${fmt(lastLowBefore?.price ?? 0)}`
    );
  }

  const during: string[] = [];
  during.push(
    `The candle opened at ${fmt(candle.open)}, reached ${fmt(candle.high)} and ${fmt(candle.low)} and closed at ${fmt(candle.close)}`
  );
  during.push(
    `Its body was ${fmt(Math.abs(candle.close - candle.open))} and its range was ${fmt(candle.high - candle.low)}`
  );

  // The liquidity event around this candle.
  const trap = context.events.traps.find(
    (item) => Math.abs(item.breakoutIndex - index) <= 1
  );
  const structure = context.events.structures.find(
    (item) => item.breakIndex !== null && Math.abs(item.breakIndex - index) <= 1
  );

  const liquidityTaken = trap
    ? `Yes - the ${trap.side} at ${fmt(trap.level)} was taken, the breakout reached ${fmt(trap.breakoutPrice)}`
    : 'No liquidity level was taken on this candle';
  const sweepOrTrap = trap
    ? trap.status === 'suspected_trap'
      ? `The reclaim was rejected afterwards, so this is a suspected trap, not a clean sweep`
      : trap.status === 'trap_invalidated'
        ? `The suspected trap was reclaimed again and held - the trap thesis was invalidated`
        : trap.status === 'confirmed_sweep'
          ? `The level was pierced and closed back inside it, and the reclaim held - a confirmed sweep`
          : `The level was pierced but the outcome is not decided yet`
    : 'There is no sweep or trap on this candle';

  const displacement = measureDisplacement(candles, index);
  const displacementText = displacement
    ? `${displacement.reason} (${fmt(displacement.bodyAtr)} ATR of body, ${fmt(
        displacement.closeStrength
      )} close strength)`
    : 'There is no displacement measurement for this candle';

  const structureChange = structure
    ? structure.status === 'confirmed'
      ? `Yes - a completed close beyond the protected ${structure.protectedType} at ${fmt(
          structure.protectedPrice ?? 0
        )} changed the structure`
      : structure.status === 'potential'
        ? `The level was only pierced, so a structure change is possible but not confirmed`
        : `The break was a ${structure.kind === 'continuation_bos' ? 'continuation' : 'failed'} break`
    : 'No structure change was confirmed on this candle';

  const choch = structure
    ? structure.kind === 'reversal_choch'
      ? structure.status === 'confirmed'
        ? `Yes - the CHoCH is confirmed by the close at ${fmt(structure.confirmationClose ?? 0)}`
        : `No - the CHoCH is still potential`
      : 'No - this was a continuation break, not a change of character'
    : 'No CHoCH was confirmed on this candle';

  const protectedBroken = structure && structure.protectedPrice !== null
    ? `The ${structure.protectedType ?? 'protected'} level at ${fmt(structure.protectedPrice)} was the structure that was broken`
    : 'No protected level was broken on this candle';

  const after: string[] = [];
  if (next) {
    after.push(
      `The next candle closed at ${fmt(next.close)}, ${next.close > next.open ? 'higher' : 'lower'} than it opened`
    );
    const following = candles.slice(index + 1, index + 6);
    if (following.length) {
      const high = Math.max(...following.map((item) => item.high));
      const low = Math.min(...following.map((item) => item.low));
      after.push(
        `Over the ${following.length} candles after it the price traded between ${fmt(low)} and ${fmt(high)}`
      );
    }
    if (trap && trap.reclaimIndex !== null && trap.reclaimIndex > index) {
      after.push(
        `The level was closed back inside at ${fmt(trap.reclaimClose ?? 0)} on the candle at index ${trap.reclaimIndex}`
      );
    }
    if (structure && structure.breakIndex !== null && structure.breakIndex > index) {
      after.push(`The structure break was confirmed on the candle at index ${structure.breakIndex}`);
    }
  } else {
    after.push('This is the newest candle of the loaded history, so there is nothing after it yet');
  }

  const confirmed: string[] = [];
  if (trap && (trap.status === 'confirmed_sweep' || trap.status === 'suspected_trap')) {
    confirmed.push(`The ${trap.side} at ${fmt(trap.level)} was taken and the reclaim closed at ${fmt(trap.reclaimClose ?? 0)}`);
  }
  if (structure && structure.status === 'confirmed') {
    confirmed.push(`A completed close at ${fmt(structure.confirmationClose ?? 0)} broke the protected level`);
  }
  if (displacement && displacement.isDisplacement) {
    confirmed.push('The candle carried a displacement above the threshold');
  }

  const hypotheses: string[] = [];
  if (trap && trap.status === 'potential_sweep') {
    hypotheses.push(
      'The outcome of the sweep is not decided yet - it may turn into a reversal or into an acceptance'
    );
  }
  if (structure && structure.status === 'potential') {
    hypotheses.push('The break may still be confirmed by a later close - or it may fail');
  }
  if (trap && trap.status === 'suspected_trap') {
    hypotheses.push(
      'The trap is suspected: the reclaim was rejected, but the structure has not confirmed the reversal yet'
    );
  }
  if (!hypotheses.length) {
    hypotheses.push('Nothing about this candle is undecided - the reading of it is final');
  }

  const meaning = [
    `On the ${context.timeframe} timeframe this candle is ${trap ? 'a liquidity event' : 'an ordinary candle'}`,
    structure
      ? structure.direction === 'bullish'
        ? 'It belongs to the bullish leg of the market'
        : 'It belongs to the bearish leg of the market'
      : 'It does not belong to a confirmed leg',
  ];

  return {
    index,
    time: candle.time,
    before,
    during,
    after,
    liquidityTaken,
    sweepOrTrap,
    displacement: displacementText,
    structureChange,
    choch,
    protectedBroken,
    meaning,
    confirmed,
    hypotheses,
  };
}

export interface SignalExplanation {
  action: string;
  headline: string;
  why: string[];
  swept: string;
  brokenLevel: string;
  confirmations: string[];
  entry: string;
  stop: string;
  targets: string[];
  riskReward: string;
  risks: string[];
  invalidations: string[];
  note: string;
}

/**
 * The explanation of the signal of the engine.
 *
 * The copilot never invents a signal and never overrides a condition of the
 * engine: it only reads what the engine decided and explains it.
 */
export function explainSignal(context: AiContext): SignalExplanation {
  const setup = context.setup;

  if (!setup) {
    return {
      action: 'NO TRADE',
      headline: 'The engine has not published a setup',
      why: ['There is no setup in the state of the application, so there is nothing to explain'],
      swept: 'Unknown - there is no setup',
      brokenLevel: 'Unknown - there is no setup',
      confirmations: [],
      entry: 'None',
      stop: 'None',
      targets: [],
      riskReward: 'None',
      risks: ['The engine did not publish a setup, so no trade is on the table'],
      invalidations: ['Not applicable - there is no setup'],
      note: 'The copilot never creates a signal. It only explains the one the engine published.',
    };
  }

  const isTrade = setup.action === 'BUY' || setup.action === 'SELL';
  const sweep = context.events.traps[0] ?? null;
  const structure = context.events.structures[0] ?? null;

  const why = setup.reasons.length ? setup.reasons.slice() : ['The engine met every condition it checks'];
  const confirmations = isTrade
    ? [
        `The liquidity sweep was confirmed (${sweep ? `the ${sweep.side} at ${fmt(sweep.level)}` : 'the engine found a confirmed sweep'})`,
        `The structural break was confirmed${
          structure ? ` with a close at ${fmt(structure.confirmationClose ?? 0)}` : ''
        }`,
        `The net reward to risk of ${fmt(setup.riskReward)}:1 is above the minimum`,
        `The checklist score of ${setup.score} is above the threshold`,
      ]
    : [];

  return {
    action: setup.action,
    headline: isTrade
      ? `The engine published a ${setup.action} on ${context.instrument.symbol} (${context.timeframe})`
      : `The engine shows ${setup.action}`,
    why,
    swept: sweep
      ? `The ${sweep.side} at ${fmt(sweep.level)} was taken (${sweep.label.toLowerCase()})`
      : 'The engine did not report a fresh liquidity sweep',
    brokenLevel:
      structure && structure.protectedPrice !== null
        ? `The protected ${structure.protectedType ?? 'level'} at ${fmt(structure.protectedPrice)} was broken`
        : 'No protected level was broken for this setup',
    confirmations,
    entry: isTrade
      ? `The entry zone is ${fmt(setup.entryLow)} - ${fmt(setup.entryHigh)}, the stop is placed from the structural invalidation`
      : 'Not applicable - the engine is not opening a trade, so there is no entry zone',
    stop: isTrade
      ? `The stop is at ${fmt(setup.stopLoss)}, taken from the invalidation level at ${fmt(
          setup.invalidation
        )} with a buffer for the spread`
      : 'Not applicable - there is no trade to place a stop for',
    targets: isTrade
      ? [
          setup.tp1 === null ? 'There is no untouched pool in the trade direction' : `TP1 is the pool at ${fmt(setup.tp1)} (${setup.tp1Label ?? 'liquidity'})`,
          setup.tp2 === null ? 'There is no second pool beyond TP1' : `TP2 is the pool at ${fmt(setup.tp2)} (${setup.tp2Label ?? 'liquidity'})`,
        ]
      : ['A target only matters once the engine has published a trade'],
    riskReward: isTrade
      ? `The net reward to risk is ${fmt(setup.riskReward)}:1 after the spread and the slippage`
      : `No trade is open, so there is no reward to risk to report`,
    risks: setup.warnings.length
      ? setup.warnings
      : isTrade
        ? ['The reward to risk is a distance, not a probability - the trade can still lose']
        : ['There is no open trade'],
    invalidations: isTrade
      ? [
          `A close beyond ${fmt(setup.invalidation)} invalidates the structural thesis`,
          'A wider spread than the engine allows removes the trade',
          'A change in the higher timeframe structure removes the alignment',
        ]
      : setup.reasons.slice(0, 3),
    note:
      'The score of the setup is a checklist of conditions, not a statistical probability. The copilot explains the decision of the engine and never overrides it.',
  };
}
