import type { AiContext } from './context';
import {
  analyseInstitutional,
  buildScenarios,
  explainSignal,
  predictNextTargets,
} from './analysis';

/**
 * The questions the copilot can answer.
 *
 * Every question is answered from the facts of the context. The router never
 * guesses: when the question does not match a known intent, the copilot says
 * what it can say and lists the questions it can answer instead.
 */

export type ChatIntent =
  | 'bias'
  | 'sweep'
  | 'trap'
  | 'choch'
  | 'protected'
  | 'target'
  | 'retest'
  | 'continuation'
  | 'failure'
  | 'invalidation'
  | 'unknown';

export interface ChatAnswer {
  question: string;
  intent: ChatIntent;
  /** the answer, one line per fact */
  lines: string[];
  /** true when every line of the answer is backed by a fact of the context */
  grounded: boolean;
  /** where the answer came from */
  source: 'local' | 'ai';
  /** the note that the answer is not a forecast */
  note: string;
}

export interface SuggestedQuestion {
  id: string;
  text: string;
  intent: ChatIntent;
}

export const SUGGESTED_QUESTIONS: SuggestedQuestion[] = [
  { id: 'bias', text: 'Why is the market bearish?', intent: 'bias' },
  { id: 'sweep', text: 'Was that a real sweep of liquidity?', intent: 'sweep' },
  { id: 'trap', text: 'Is this a trap or a genuine reversal?', intent: 'trap' },
  { id: 'choch', text: 'Is the CHoCH confirmed?', intent: 'choch' },
  { id: 'protected', text: 'Where is the protected lower high?', intent: 'protected' },
  { id: 'target', text: 'Where is the next liquidity target?', intent: 'target' },
  { id: 'retest', text: 'Should I wait for a retest?', intent: 'retest' },
  { id: 'continuation', text: 'Is this continuation or reversal?', intent: 'continuation' },
  { id: 'failure', text: 'Why did the previous setup fail?', intent: 'failure' },
  { id: 'invalidation', text: 'What invalidates this bias?', intent: 'invalidation' },
];

const NOTE =
  'This is a reading of the candles that are on screen. It is not a forecast and it does not create a trade.';

function fmt(value: number, decimals = 2): string {
  return value.toFixed(decimals);
}

interface IntentRule {
  intent: ChatIntent;
  /** the words that point at the intent */
  keywords: string[];
}

const RULES: IntentRule[] = [
  { intent: 'bias', keywords: ['bearish', 'bullish', 'bias', 'direction', 'why is the market'] },
  { intent: 'sweep', keywords: ['sweep', 'liquidity taken', 'real sweep', 'stop hunt'] },
  { intent: 'trap', keywords: ['trap', 'fake', 'genuine reversal', 'false break'] },
  { intent: 'choch', keywords: ['choch', 'change of character', 'bos', 'structure break'] },
  { intent: 'protected', keywords: ['protected', 'lower high', 'higher low', 'lh', 'hl'] },
  { intent: 'target', keywords: ['target', 'next liquidity', 'tp', 'pool', 'where does it go'] },
  { intent: 'retest', keywords: ['retest', 'wait', 'patience', 'should i wait'] },
  { intent: 'continuation', keywords: ['continuation', 'reversal', 'trend'] },
  { intent: 'failure', keywords: ['fail', 'failure', 'previous setup', 'lost', 'why did it not work', 'history'] },
  { intent: 'invalidation', keywords: ['invalidat', 'what breaks', 'stop the idea'] },
];

/** Finds the intent of a free text question. */
export function detectIntent(question: string): ChatIntent {
  const text = question.toLowerCase();
  let best: { intent: ChatIntent; hits: number; weight: number } | null = null;

  for (const rule of RULES) {
    let hits = 0;
    let weight = 0;
    for (const keyword of rule.keywords) {
      if (text.includes(keyword)) {
        hits += 1;
        // A longer keyword is more specific, so it wins a tie. The question
        // "what invalidates this bias" must route to the invalidation rule,
        // not to the bias rule it also mentions.
        weight += keyword.length;
      }
    }
    if (hits > 0 && (!best || hits > best.hits || (hits === best.hits && weight > best.weight))) {
      best = { intent: rule.intent, hits, weight };
    }
  }

  return best ? best.intent : 'unknown';
}

function answerBias(context: AiContext): string[] {
  const state = context.marketState;
  const lines: string[] = [];

  if (state) {
    lines.push(`The state of the market is ${state.state} with ${state.confidence} confidence.`);
    lines.push(state.reason);
    for (const line of state.evidence.slice(0, 3)) lines.push(`· ${line}`);
  }

  lines.push(`The swing sequence on the ${context.timeframe} timeframe is ${context.structure.sequence}.`);

  if (context.structure.protectedForBullish) {
    lines.push(
      `A bullish change of character needs a completed close above the protected lower high at ${fmt(
        context.structure.protectedForBullish.level
      )}.`
    );
  }
  if (context.structure.protectedForBearish) {
    lines.push(
      `A bearish change of character needs a completed close below the protected higher low at ${fmt(
        context.structure.protectedForBearish.level
      )}.`
    );
  }

  if (context.mtf.conflict) {
    lines.push(
      `The higher timeframes are in conflict (${context.mtf.conflictingFrames.join(', ')}), so no direction is confirmed on the higher side.`
    );
  } else if (context.mtf.majorBias !== 'range') {
    lines.push(`The highest timeframe that carries data is ${context.mtf.majorBias}.`);
  }

  lines.push(
    `The distance to the nearest pool above is ${
      context.liquidity.nearestBsl[0]
        ? fmt(context.liquidity.nearestBsl[0].distance)
        : 'not defined'
    } and below is ${
      context.liquidity.nearestSsl[0]
        ? fmt(context.liquidity.nearestSsl[0].distance)
        : 'not defined'
    }.`
  );

  return lines;
}

function answerSweep(context: AiContext): string[] {
  const lines: string[] = [];
  const traps = context.events.traps;

  if (!traps.length) {
    lines.push('There is no liquidity event in the loaded history, so there is no sweep to judge.');
    return lines;
  }

  for (const trap of traps.slice(0, 3)) {
    const kind =
      trap.status === 'confirmed_sweep'
        ? 'a confirmed sweep'
        : trap.status === 'suspected_trap'
          ? 'a suspected trap'
          : trap.status === 'trap_invalidated'
            ? 'a trap that was invalidated'
            : 'an event whose outcome is not decided yet';
    lines.push(
      `The ${trap.side} at ${fmt(trap.level)} is ${kind} - the breakout reached ${fmt(
        trap.breakoutPrice
      )}, ${fmt(trap.penetrationAtr)} ATR deep.`
    );
    lines.push(`Rejection evidence: ${trap.rejectionEvidence}.`);
    lines.push(
      trap.structureConfirmsReversal
        ? 'The structure confirms the reversal that follows the reclaim.'
        : trap.structureNote
    );
  }

  return lines;
}

function answerTrap(context: AiContext): string[] {
  const lines: string[] = [];
  const trap = context.events.traps[0];

  if (!trap) {
    lines.push('There is no liquidity event on the chart, so there is nothing that could be a trap.');
    return lines;
  }

  lines.push(
    `The ${trap.side} at ${fmt(trap.level)} was pierced at ${fmt(trap.breakoutPrice)} and ${
      trap.reclaimIndex === null
        ? 'has not been closed back inside yet'
        : `closed back inside at ${fmt(trap.reclaimClose ?? 0)}`
    }.`
  );

  if (trap.status === 'suspected_trap') {
    lines.push('The reclaim was rejected afterwards, so this is a suspected trap and not a clean sweep.');
    lines.push('The reversal is still not confirmed by the structure - it is a hypothesis, not a fact.');
  } else if (trap.status === 'confirmed_sweep') {
    lines.push('The reclaim held, so this is a confirmed sweep of liquidity.');
    lines.push('The structure does not confirm a reversal, so the continuation case stays open.');
  } else if (trap.status === 'trap_invalidated') {
    lines.push('The trap thesis was invalidated - the level was reclaimed again and held there.');
  } else {
    lines.push('The outcome of the event is not decided yet, so neither a sweep nor a trap can be claimed.');
  }

  return lines;
}

function answerChoch(context: AiContext): string[] {
  const lines: string[] = [];
  const events = context.events.structures;

  if (!events.length) {
    lines.push('There is no structure event in the loaded history, so no CHoCH was confirmed.');
    return lines;
  }

  for (const event of events.slice(0, 3)) {
    const kind = event.kind === 'reversal_choch' ? 'CHoCH' : 'BOS';
    lines.push(
      `${event.status === 'confirmed' ? 'CONFIRMED' : event.status.toUpperCase()} ${kind} ${
        event.direction
      } - the protected ${event.protectedType ?? 'level'} at ${fmt(event.protectedPrice ?? 0)}, ${
        event.confirmationClose === null
          ? 'no completed close yet'
          : `closed at ${fmt(event.confirmationClose)}`
      }.`
    );
    lines.push(event.validation);
    if (event.displacementBodyAtr !== null) {
      lines.push(
        `The displacement of the break was ${fmt(event.displacementBodyAtr)} ATR of body${
          event.displacementConfirmed ? ' - confirmed' : ' - below the threshold, so it is weak'
        }.`
      );
    }
  }

  const confirmedChoch = events.find(
    (event) => event.kind === 'reversal_choch' && event.status === 'confirmed'
  );
  lines.push(
    confirmedChoch
      ? 'The CHoCH is confirmed by a completed close, so it may be read as a fact.'
      : 'No CHoCH is confirmed right now. A pierced level is not a confirmed change of character.'
  );

  return lines;
}

function answerProtected(context: AiContext): string[] {
  const lines: string[] = [];

  if (context.structure.protectedForBullish) {
    lines.push(
      `The protected lower high is at ${fmt(
        context.structure.protectedForBullish.level
      )} (${context.structure.protectedForBullish.type}, pivot at index ${context.structure.protectedForBullish.pivotIndex}).`
    );
    lines.push('A bullish change of character needs a completed close above it, not a wick through it.');
  } else {
    lines.push('There is no clean protected lower high on the loaded history yet.');
  }

  if (context.structure.protectedForBearish) {
    lines.push(
      `The protected higher low is at ${fmt(
        context.structure.protectedForBearish.level
      )} (${context.structure.protectedForBearish.type}, pivot at index ${context.structure.protectedForBearish.pivotIndex}).`
    );
    lines.push('A bearish change of character needs a completed close below it.');
  } else {
    lines.push('There is no clean protected higher low on the loaded history yet.');
  }

  lines.push(context.structure.note);
  return lines;
}

function answerTarget(context: AiContext): string[] {
  const targets = predictNextTargets(context);
  const lines: string[] = [];

  if (targets.nearestBsl) {
    lines.push(
      `The nearest pool above the price is the BSL at ${fmt(targets.nearestBsl.price)} - ${targets.nearestBsl.why}.`
    );
  }
  if (targets.nearestSsl) {
    lines.push(
      `The nearest pool below the price is the SSL at ${fmt(targets.nearestSsl.price)} - ${targets.nearestSsl.why}.`
    );
  }
  if (!targets.nearestBsl && !targets.nearestSsl) {
    lines.push('There is no untouched pool in range on this timeframe.');
  }

  if (targets.mostLikely) {
    lines.push(
      `The more likely of the two is the ${targets.mostLikely.side} at ${fmt(targets.mostLikely.price)}.`
    );
  }
  if (targets.alternative) {
    lines.push(
      `The alternative is the ${targets.alternative.side} at ${fmt(targets.alternative.price)}.`
    );
  }

  lines.push(`The lean of the market is ${targets.bias}: ${targets.biasReason}.`);
  lines.push(targets.note);
  return lines;
}

function answerRetest(context: AiContext): string[] {
  const setup = context.setup;
  const scenarios = buildScenarios(context);
  const lines: string[] = [];

  if (setup && setup.action === 'WAIT') {
    lines.push(`The engine is on WAIT: ${setup.reasons.join(' ')}`);
  } else if (setup && setup.action === 'NO TRADE') {
    lines.push(`The engine shows NO TRADE: ${setup.reasons.join(' ')}`);
  } else if (setup) {
    lines.push(`The engine published a ${setup.action} with an entry zone of ${fmt(setup.entryLow)} - ${fmt(setup.entryHigh)}.`);
  } else {
    lines.push('There is no setup in the state of the application, so there is nothing to wait for.');
  }

  lines.push(
    `The bullish case needs: ${scenarios.bullish.whatNeedsToHappen.join(' and ')}.`
  );
  lines.push(
    `The bearish case needs: ${scenarios.bearish.whatNeedsToHappen.join(' and ')}.`
  );
  lines.push(
    'Waiting for a retest is a decision about risk, not a signal. The copilot cannot tell you whether to wait - it can only tell you what each case requires.'
  );

  return lines;
}

function answerContinuation(context: AiContext): string[] {
  const lines: string[] = [];
  const state = context.marketState;

  if (state) {
    lines.push(`The state of the market is ${state.state}: ${state.reason}.`);
  }
  lines.push(`The swing sequence is ${context.structure.sequence}.`);

  const reversal = context.events.structures.find(
    (event) => event.kind === 'reversal_choch' && event.status === 'confirmed'
  );
  const continuation = context.events.structures.find(
    (event) => event.kind === 'continuation_bos' && event.status === 'confirmed'
  );

  if (reversal) {
    lines.push(
      `The last confirmed structure event is a CHoCH ${reversal.direction}, so the market has changed character.`
    );
  } else if (continuation) {
    lines.push(
      `The last confirmed structure event is a BOS ${continuation.direction}, so the market is continuing.`
    );
  } else {
    lines.push('No structure break is confirmed, so neither continuation nor reversal can be claimed.');
  }

  lines.push(
    'The distinction rests on the protected swing: breaking it is a change of character, breaking anything else is a continuation.'
  );
  return lines;
}

function answerFailure(context: AiContext): string[] {
  const lines: string[] = [];

  if (!context.history.length) {
    lines.push('No setup has been published on this instrument yet, so there is no history to review.');
    return lines;
  }

  const losses = context.history.filter((fact) => fact.outcome === 'loss');
  const wins = context.history.filter((fact) => fact.outcome === 'win');
  const unknown = context.history.filter(
    (fact) => fact.outcome === 'unknown' || fact.outcome === 'open'
  );

  lines.push(
    `${context.history.length} setups were published: ${wins.length} reached the first target, ${losses.length} hit the stop, ${unknown.length} cannot be decided from the loaded candles.`
  );

  for (const loss of losses.slice(0, 3)) {
    lines.push(
      `The ${loss.action} of the ${loss.timeframe} setup: ${loss.outcomeNote}.`
    );
  }

  if (!losses.length) {
    lines.push('No published setup has hit its stop in the loaded history.');
  }

  lines.push(
    'These are observations about past candles. A single failure is not a reason to change a parameter of the engine.'
  );
  return lines;
}

function answerInvalidation(context: AiContext): string[] {
  const targets = predictNextTargets(context);
  const lines: string[] = [...targets.invalidations];

  const setup = context.setup;
  if (setup && (setup.action === 'BUY' || setup.action === 'SELL')) {
    lines.push(
      `A completed close beyond ${fmt(setup.invalidation)} invalidates the structural thesis of the published setup.`
    );
  }
  if (context.missing.length) {
    lines.push(`Some data is missing (${context.missing.join('; ')}), so the reading is not complete.`);
  }
  return lines;
}

/**
 * Answers a question from the facts of the context.
 *
 * The answer is always made of facts that exist in the context. When the
 * question is not one the copilot knows, it says so and lists the questions it
 * can answer.
 */
export function answerQuestion(context: AiContext, question: string): ChatAnswer {
  const intent = detectIntent(question);
  let lines: string[];

  switch (intent) {
    case 'bias':
      lines = answerBias(context);
      break;
    case 'sweep':
      lines = answerSweep(context);
      break;
    case 'trap':
      lines = answerTrap(context);
      break;
    case 'choch':
      lines = answerChoch(context);
      break;
    case 'protected':
      lines = answerProtected(context);
      break;
    case 'target':
      lines = answerTarget(context);
      break;
    case 'retest':
      lines = answerRetest(context);
      break;
    case 'continuation':
      lines = answerContinuation(context);
      break;
    case 'failure':
      lines = answerFailure(context);
      break;
    case 'invalidation':
      lines = answerInvalidation(context);
      break;
    default:
      lines = [
        'The copilot answers from the candles that are on screen, so it only knows the questions that the chart can answer.',
        'It can answer: why the market leans the way it does, whether a sweep was real, whether this is a trap, whether the CHoCH is confirmed, where the protected swing sits, where the next liquidity target is, whether to wait for a retest, whether the move is a continuation or a reversal, why a previous setup failed, and what invalidates the bias.',
      ];
      break;
  }

  return {
    question,
    intent,
    lines,
    grounded: intent !== 'unknown',
    source: 'local',
    note: NOTE,
  };
}

/**
 * The institutional reading, written as the answer of the copilot.
 *
 * It is the same content as the institutional panel, but shaped for the chat.
 */
export function institutionalSummary(context: AiContext): ChatAnswer {
  const analysis = analyseInstitutional(context);
  const lines = [
    `The accumulation, manipulation and distribution reading is "${analysis.amd.phase}" with ${analysis.amd.confidence} confidence.`,
    ...analysis.amd.evidence.map((line) => `· ${line}`),
    analysis.amd.note,
    ...analysis.liquidity.pools.slice(0, 3).map((line) => `· ${line}`),
    analysis.disclaimer,
  ];

  return {
    question: 'What does the institutional read say?',
    intent: 'bias',
    lines,
    grounded: true,
    source: 'local',
    note: NOTE,
  };
}

/**
 * The explanation of the signal of the engine, written as an answer.
 */
export function signalSummary(context: AiContext): ChatAnswer {
  const explanation = explainSignal(context);
  return {
    question: 'Why is the engine showing this?',
    intent: 'bias',
    lines: [explanation.headline, ...explanation.why, explanation.entry, explanation.stop, explanation.note],
    grounded: true,
    source: 'local',
    note: NOTE,
  };
}
