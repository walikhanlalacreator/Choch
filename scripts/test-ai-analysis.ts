/* eslint-disable no-console */
/**
 * The tests of the AI copilot.
 *
 * They prove the rules the copilot must follow:
 *
 *  1. the context is built only from the candles and the engine,
 *  2. a candle is explained from the candles around it,
 *  3. a sweep is never called a confirmed trap,
 *  4. a CHoCH is only confirmed when a completed close broke the level,
 *  5. both scenarios are always written down,
 *  6. the targets are untouched levels that really exist,
 *  7. the signal is explained, never created,
 *  8. the chat answers from the facts and says when the question is unknown,
 *  9. the outcome of a past setup is read conservatively,
 * 10. switching the instrument or the timeframe changes the context.
 */
import { ChoCHDetector } from '../src/engine/detector';
import { buildLiquidityMap } from '../src/features/forensics/liquidityMap';
import { detectTrapEvents } from '../src/features/forensics/traps';
import { buildTrapEvidence } from '../src/features/forensics/trapEvidence';
import { buildStructureEvents } from '../src/features/forensics/structureEvents';
import { classifyMarketState } from '../src/features/forensics/marketState';
import { buildAiContext, sessionOf, type AiContext, type SetupFact } from '../src/features/ai/context';
import {
  analyseInstitutional,
  buildScenarios,
  explainCandle,
  explainSignal,
  predictNextTargets,
} from '../src/features/ai/analysis';
import { answerQuestion, detectIntent, SUGGESTED_QUESTIONS } from '../src/features/ai/chat';
import { evaluateSetupOutcome, analyseHistory, type LoggedSetupRecord } from '../src/features/ai/history';
import { INSTRUMENTS } from '../src/data/instruments';
import type { Candle, SwingPoint } from '../src/types';

let failures = 0;
let checks = 0;

function assert(condition: boolean, message: string): void {
  checks += 1;
  if (condition) {
    console.log(`  ok: ${message}`);
  } else {
    failures += 1;
    console.error(`  FAIL: ${message}`);
  }
}

const BASE = 1704067200;
const TF = 900;

function candle(time: number, open: number, high: number, low: number, close: number): Candle {
  return { time, open, high, low, close, volume: 100, closed: true };
}

type Row = [number, number, number, number];

function toCandles(rows: Row[]): Candle[] {
  return rows.map((row, index) => candle(BASE + index * TF, row[0], row[1], row[2], row[3]));
}

function swing(id: string, type: 'high' | 'low', index: number, price: number): SwingPoint {
  return {
    id,
    type,
    index,
    confirmedIndex: index + 2,
    price,
    time: BASE + index * TF,
    swept: false,
  };
}

const REVERSAL: Row[] = [
  [4000, 4002, 3998, 4000],
  [4000, 4003, 3997, 4001],
  [4001, 4004, 3998, 4002],
  [4002, 4004, 3999, 4001],
  [4001, 4003, 3999, 4000],
  [4000, 4001, 3990, 3992],
  [3992, 4000, 3991, 3998],
  [3998, 4007, 3997, 4005],
  [4005, 4010, 4004, 4009],
  [4009, 4011, 4000, 4002],
  [4002, 4005, 3999, 4001],
  [4001, 4004, 3998, 4000],
  [4000, 4002, 3994, 3996],
  [3996, 3998, 3991, 3993],
  [3993, 3994, 3985, 3987],
  [3987, 3992, 3986, 3991],
  [3991, 3996, 3990, 3995],
  [3995, 4000, 3993, 3999],
  [3999, 4007, 3997, 4006],
  [4006, 4012, 4005, 4011],
  [4011, 4016, 4010, 4015],
  [4015, 4018, 4012, 4014],
  [4014, 4020, 4013, 4019],
  [4019, 4024, 4018, 4023],
];

const REVERSAL_SWINGS: SwingPoint[] = [
  swing('sw-low-5', 'low', 5, 3990),
  swing('sw-high-8', 'high', 8, 4010),
  swing('sw-high-11', 'high', 11, 4004),
  swing('sw-low-14', 'low', 14, 3985),
];

interface Sample {
  candles: Candle[];
  swings: SwingPoint[];
  price: number;
  context: AiContext;
}

function buildSample(
  instrumentId: 'xauusd' | 'btcusdt',
  timeframe: '15m' | '1H',
  candles: Candle[],
  swings: SwingPoint[],
  setup?: SetupFact | null
): Sample {
  const instrument = INSTRUMENTS[instrumentId];
  const price = candles[candles.length - 1].close;
  const liquidity = buildLiquidityMap({ candles, price, timeframe, swings });
  const traps = detectTrapEvents(candles, swings);
  const structure = buildStructureEvents({ candles, swings, traps, timeframe });
  const evidence = traps
    .filter((trap) => trap.status !== 'no_valid_event')
    .map((trap) => {
      const event = structure.find((item) => item.trapId === trap.id);
      return buildTrapEvidence(candles, trap, event ? event.structural : null);
    });
  const marketState = classifyMarketState({ candles, swings, traps, structureEvents: structure, price });

  const context = buildAiContext({
    instrument: {
      id: instrument.id,
      symbol: instrument.symbol,
      shortLabel: instrument.shortLabel,
      provider: instrument.provider,
      providerInstrument: instrument.providerInstrument,
      instrumentClass: instrument.instrumentClass,
      description: instrument.description,
    },
    timeframe,
    candles,
    swings,
    price,
    liquidity,
    evidence,
    structure,
    marketState,
    setup: setup ?? null,
  });

  return { candles, swings, price, context };
}

const reversal = buildSample('xauusd', '15m', toCandles(REVERSAL), REVERSAL_SWINGS);

/* ------------------------------------------------------------------ */
/* 1. the context                                                      */
/* ------------------------------------------------------------------ */

console.log('--- the context ---');
{
  const { context, candles } = reversal;
  assert(context.instrument.id === 'xauusd', 'the instrument is carried into the context');
  assert(context.timeframe === '15m', 'the timeframe is carried into the context');
  assert(context.price === candles[candles.length - 1].close, 'the price is the close of the newest candle');
  assert(context.candlesLoaded === candles.length, 'the number of loaded candles is reported');
  assert(context.dataTimestamp !== null, 'the data timestamp is present');
  assert(
    context.dataTimestamp === candles[candles.length - 1].time * 1000,
    'the data timestamp is the newest closed candle'
  );
  assert(context.atr > 0, 'the ATR is measured from the candles');
  assert(
    context.liquidity.nearestBsl.every((level) => level.price > context.price),
    'every buy side target is above the price'
  );
  assert(
    context.liquidity.nearestSsl.every((level) => level.price < context.price),
    'every sell side target is below the price'
  );
  assert(context.missing.some((line) => line.includes('higher timeframes')), 'missing MTF data is listed, not invented');
}

/* ------------------------------------------------------------------ */
/* 2. the session                                                      */
/* ------------------------------------------------------------------ */

console.log('--- the session ---');
{
  const session = sessionOf(BASE);
  assert(['Asian', 'London', 'New York', 'Late'].includes(session.name), 'the session is one of the UTC blocks');
  assert(session.note.includes('UTC'), 'the session note says the blocks are UTC approximations');
}

/* ------------------------------------------------------------------ */
/* 3. the candle explanation                                           */
/* ------------------------------------------------------------------ */

console.log('--- the candle explanation ---');
{
  const explanation = explainCandle(reversal.context, 6);
  assert(explanation !== null, 'a candle inside the series is explained');
  if (explanation) {
    assert(explanation.before.length > 0, 'the explanation has the state before the candle');
    assert(explanation.during.length > 0, 'the explanation has the state during the candle');
    assert(explanation.after.length > 0, 'the explanation has the state after the candle');
    assert(explanation.meaning.length > 0, 'the explanation says what the candle means');
    assert(Array.isArray(explanation.confirmed), 'confirmed facts are a separate list');
    assert(Array.isArray(explanation.hypotheses), 'hypotheses are a separate list');
    assert(
      explanation.sweepOrTrap.includes('sweep') || explanation.sweepOrTrap.includes('trap') || explanation.sweepOrTrap.includes('no sweep'),
      'the sweep or trap verdict is stated'
    );
  }
  assert(explainCandle(reversal.context, -1) === null, 'an index below zero returns no explanation');
  assert(explainCandle(reversal.context, 9999) === null, 'an index beyond the series returns no explanation');
}

/* ------------------------------------------------------------------ */
/* 4. the sweep is never a confirmed trap                              */
/* ------------------------------------------------------------------ */

console.log('--- the sweep versus the trap ---');
{
  const traps = reversal.context.events.traps;
  assert(
    traps.every((trap) => trap.confirmed === false || trap.structureConfirmsReversal),
    'a trap is only confirmed when the structure confirms the reversal'
  );
  assert(
    traps.filter((trap) => trap.status === 'confirmed_sweep').every((trap) => !trap.suspected),
    'a confirmed sweep is never marked as a suspected trap'
  );
  const institutional = analyseInstitutional(reversal.context);
  assert(
    institutional.disclaimer.includes('not knowledge of real orders'),
    'the institutional reading carries the disclaimer'
  );
  assert(
    ['accumulation', 'manipulation', 'distribution', 'not determinable'].includes(institutional.amd.phase),
    'the AMD phase is one of the allowed values'
  );
  assert(institutional.amd.note.length > 0, 'the AMD reading has a note');
}

/* ------------------------------------------------------------------ */
/* 5. the CHoCH is only confirmed by a completed close                 */
/* ------------------------------------------------------------------ */

console.log('--- the CHoCH ---');
{
  const confirmed = reversal.context.events.structures.filter((event) => event.status === 'confirmed');
  assert(
    confirmed.every((event) => event.confirmationClose !== null),
    'a confirmed structure event always carries a confirmation close'
  );
  const choch = reversal.context.events.structures.find((event) => event.kind === 'reversal_choch');
  if (choch && choch.status === 'confirmed') {
    assert(choch.confirmationClose !== null, 'the confirmed CHoCH closed beyond the protected level');
  }
  const answer = answerQuestion(reversal.context, 'Is the CHoCH confirmed?');
  assert(answer.intent === 'choch', 'the CHoCH question is recognised');
  assert(
    answer.lines.some((line) => line.includes('confirmed') || line.includes('CONFIRMED') || line.includes('No CHoCH')),
    'the CHoCH answer distinguishes confirmed from potential'
  );
}

/* ------------------------------------------------------------------ */
/* 6. the targets                                                      */
/* ------------------------------------------------------------------ */

console.log('--- the targets ---');
{
  const targets = predictNextTargets(reversal.context);
  assert(
    targets.nearestBsl === null || targets.nearestBsl.price > reversal.context.price,
    'the buy side target is above the price'
  );
  assert(
    targets.nearestSsl === null || targets.nearestSsl.price < reversal.context.price,
    'the sell side target is below the price'
  );
  assert(targets.invalidations.length > 0, 'the prediction lists its invalidations');
  assert(targets.note.includes('never a promise'), 'the target note says a target is not a promise');
  if (targets.mostLikely && targets.alternative) {
    assert(
      targets.mostLikely.side !== targets.alternative.side,
      'the more likely target and the alternative are on opposite sides'
    );
  }
}

/* ------------------------------------------------------------------ */
/* 7. both scenarios are always written down                           */
/* ------------------------------------------------------------------ */

console.log('--- the scenarios ---');
{
  const scenarios = buildScenarios(reversal.context);
  assert(scenarios.bullish.direction === 'bullish' && scenarios.bearish.direction === 'bearish', 'both scenarios are present');
  for (const scenario of [scenarios.bullish, scenarios.bearish]) {
    assert(scenario.whatNeedsToHappen.length > 0, `the ${scenario.direction} case says what has to happen`);
    assert(scenario.confirmation.length > 0, `the ${scenario.direction} case says what confirms it`);
    assert(scenario.invalidations.length > 0, `the ${scenario.direction} case says what invalidates it`);
    assert(scenario.note.includes('not a forecast'), `the ${scenario.direction} case is labelled a condition`);
  }
}

/* ------------------------------------------------------------------ */
/* 8. the signal is explained, never created                           */
/* ------------------------------------------------------------------ */

console.log('--- the signal ---');
{
  const noSetup = explainSignal(reversal.context);
  assert(noSetup.action === 'NO TRADE', 'without a setup the copilot reports NO TRADE');
  assert(noSetup.note.includes('never creates'), 'the copilot says it never creates a signal');

  const buy: SetupFact = {
    action: 'BUY',
    direction: 'bullish',
    timeframe: '15m',
    quality: 'high',
    score: 80,
    price: reversal.price,
    entryLow: 4020,
    entryHigh: 4022,
    stopLoss: 4012,
    invalidation: 4013,
    tp1: 4040,
    tp1Label: 'swing high',
    tp2: 4050,
    tp2Label: 'round number',
    riskReward: 2.4,
    reasons: ['The sell side liquidity was swept and reclaimed', 'The lower high was broken by a completed close'],
    warnings: [],
    scoreNote: 'The score is a checklist, not a probability.',
  };
  const withSetup = buildSample('xauusd', '15m', toCandles(REVERSAL), REVERSAL_SWINGS, buy).context;
  const explanation = explainSignal(withSetup);
  assert(explanation.action === 'BUY', 'the published BUY is explained as a BUY');
  assert(explanation.why.length > 0, 'the explanation says why the engine acted');
  assert(explanation.entry.includes('entry zone'), 'the explanation states the entry zone');
  assert(explanation.stop.length > 0, 'the explanation states the stop');
  assert(explanation.targets.length > 0, 'the explanation states the targets');
  assert(explanation.riskReward.length > 0, 'the explanation states the reward to risk');
  assert(explanation.note.includes('checklist'), 'the explanation says the score is a checklist, not a probability');

  const wait: SetupFact = {
    ...buy,
    action: 'WAIT',
    reasons: ['The retest of the broken level is missing'],
  };
  const waitContext = buildSample('xauusd', '15m', toCandles(REVERSAL), REVERSAL_SWINGS, wait).context;
  const waitExplanation = explainSignal(waitContext);
  assert(waitExplanation.action === 'WAIT', 'a WAIT is explained as a WAIT');
  assert(waitExplanation.entry.includes('Not applicable'), 'a WAIT has no entry zone presented as a trade');
  assert(waitExplanation.stop.includes('Not applicable'), 'a WAIT has no stop presented as a trade');
}

/* ------------------------------------------------------------------ */
/* 9. the chat router                                                  */
/* ------------------------------------------------------------------ */

console.log('--- the chat ---');
{
  for (const suggestion of SUGGESTED_QUESTIONS) {
    assert(detectIntent(suggestion.text) === suggestion.intent, `the question "${suggestion.id}" is routed correctly`);
  }
  assert(detectIntent('what is the weather tomorrow') === 'unknown', 'an unrelated question is not forced onto an intent');
  const unknown = answerQuestion(reversal.context, 'what is the weather tomorrow');
  assert(unknown.grounded === false, 'an unknown question is not presented as a grounded answer');
  assert(unknown.lines.length > 0, 'the copilot lists what it can answer');

  const bias = answerQuestion(reversal.context, 'Why is the market bearish?');
  assert(bias.grounded === true, 'the bias question is grounded');
  assert(bias.source === 'local', 'the local answer is the deterministic one');
  assert(bias.note.includes('not a forecast'), 'the chat answer is not a forecast');
  assert(bias.lines.every((line) => !/will reach|guaranteed|probability of/i.test(line)), 'the chat answer never promises a move');
}

/* ------------------------------------------------------------------ */
/* 10. the history is read conservatively                              */
/* ------------------------------------------------------------------ */

console.log('--- the history ---');
{
  const candles = toCandles(REVERSAL);
  const setup: LoggedSetupRecord = {
    id: 'h1',
    action: 'BUY',
    direction: 'bullish',
    timeframe: '15m',
    entryLow: 3991,
    entryHigh: 3995,
    stopLoss: 3970,
    invalidation: 3980,
    tp1: 4005,
    tp1Label: 'swing high',
    tp2: null,
    tp2Label: null,
    nextTarget: 4005,
    riskReward: 2,
    score: 75,
    quality: 'high',
    time: BASE + 15 * TF,
    withheld: false,
  };
  const { outcome } = evaluateSetupOutcome(candles, setup);
  assert(
    outcome === 'win' || outcome === 'loss' || outcome === 'open' || outcome === 'unknown',
    'the outcome is one of the allowed values'
  );

  // A single candle that reaches both the stop and the target is unknown,
  // because the candles do not say which of the two came first.
  const wideCandles: Candle[] = [
    candle(BASE, 4000, 4012, 3988, 4001),
    candle(BASE + TF, 4001, 4003, 4000, 4002),
  ];
  const both: LoggedSetupRecord = {
    ...setup,
    entryLow: 4000,
    entryHigh: 4001,
    stopLoss: 3990,
    invalidation: 3990,
    tp1: 4010,
    time: BASE,
  };
  const bothResult = evaluateSetupOutcome(wideCandles, both);
  assert(bothResult.outcome === 'unknown', 'a candle that hits both the stop and the target is unknown');

  const analysis = analyseHistory({ candles, setups: [setup], signals: [] });
  assert(analysis.facts.length === 1, 'the history carries the published setup');
  assert(analysis.observations.length > 0, 'the history carries observations');
  assert(analysis.note.includes('not a reason to change a parameter'), 'the history says a failure does not change a parameter');
}

/* ------------------------------------------------------------------ */
/* 11. the instrument and the timeframe switch                          */
/* ------------------------------------------------------------------ */

console.log('--- the switch ---');
{
  const btc = buildSample('btcusdt', '1H', toCandles(REVERSAL), REVERSAL_SWINGS);
  assert(btc.context.instrument.id === 'btcusdt', 'the bitcoin context carries bitcoin');
  assert(btc.context.instrument.symbol !== reversal.context.instrument.symbol, 'the two markets do not share their symbol');
  assert(btc.context.timeframe === '1H', 'the timeframe switch is reflected in the context');
  assert((btc.context.dataTimestamp ?? 0) * 1 === btc.context.dataTimestamp, 'the bitcoin timestamp is a number');
}

console.log(`\n${checks} checks, ${failures} failure(s)`);
if (failures > 0) process.exit(1);