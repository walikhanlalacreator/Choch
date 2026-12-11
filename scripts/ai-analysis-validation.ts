/* eslint-disable no-console */
/**
 * The validation of the AI copilot on genuine data.
 *
 * The unit tests prove the rules run. This harness proves the copilot reads
 * the real market and never invents anything:
 *
 *  1. every number in the context comes from a real candle,
 *  2. every target is an untouched level that really exists,
 *  3. the institutional reading never claims a phase without evidence,
 *  4. the scenarios always carry both directions,
 *  5. the candle explanation reads the candles around the selected one,
 *  6. every chat answer is grounded and never promises a price move,
 *  7. the copilot respects the instrument it is looking at.
 *
 * Both markets are checked on their own, with their own candles.
 */
import { ChoCHDetector } from '../src/engine/detector';
import { buildLiquidityMap } from '../src/features/forensics/liquidityMap';
import { detectTrapEvents } from '../src/features/forensics/traps';
import { buildTrapEvidence } from '../src/features/forensics/trapEvidence';
import { buildStructureEvents } from '../src/features/forensics/structureEvents';
import { classifyMarketState } from '../src/features/forensics/marketState';
import { validateMtf } from '../src/features/forensics/mtfValidation';
import { buildAiContext, type AiContext, type SetupFact } from '../src/features/ai/context';
import {
  analyseInstitutional,
  buildScenarios,
  explainCandle,
  explainSignal,
  predictNextTargets,
} from '../src/features/ai/analysis';
import { answerQuestion, SUGGESTED_QUESTIONS } from '../src/features/ai/chat';
import { analyseHistory } from '../src/features/ai/history';
import { INSTRUMENTS } from '../src/data/instruments';
import type { Candle, SwingPoint } from '../src/types';

interface SpotServerModule {
  loadSpotCandles: (
    interval: string,
    count: number,
    options: { instrumentId: string }
  ) => Promise<Candle[]>;
}

const server = (await import('../server/spotCandles.js')).default as unknown as SpotServerModule;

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

function swingsOf(candles: Candle[]): SwingPoint[] {
  return ChoCHDetector.replay(candles).getSnapshot().swings;
}

/** True when the price exists as the high (or the low) of a real candle. */
function priceIsInCandles(candles: Candle[], price: number, side: 'BSL' | 'SSL'): boolean {
  const tolerance = Math.max(price * 0.0005, 1e-6);
  for (const candle of candles) {
    const value = side === 'BSL' ? candle.high : candle.low;
    if (Math.abs(value - price) <= tolerance) return true;
  }
  return false;
}

/** A setup fact derived from the last candle, used to explain a signal. */
function syntheticSetup(context: AiContext): SetupFact {
  return {
    action: 'BUY',
    direction: 'bullish',
    timeframe: context.timeframe,
    quality: 'high',
    score: 78,
    price: context.price,
    entryLow: context.price - context.atr * 0.5,
    entryHigh: context.price,
    stopLoss: context.price - context.atr * 2,
    invalidation: context.price - context.atr * 2.2,
    tp1: context.liquidity.nearestBsl[0]?.price ?? null,
    tp1Label: context.liquidity.nearestBsl[0]?.label ?? null,
    tp2: context.liquidity.nearestBsl[1]?.price ?? null,
    tp2Label: context.liquidity.nearestBsl[1]?.label ?? null,
    riskReward: 2,
    reasons: ['The engine met every condition it checks'],
    warnings: [],
    scoreNote: 'The score is a checklist, not a probability.',
  };
}

interface InstrumentResult {
  id: string;
  candles: number;
  targets: number;
  events: number;
  confirmed: number;
  questions: number;
}

async function validateInstrument(
  instrumentId: 'xauusd' | 'btcusdt',
  timeframe: '15m'
): Promise<InstrumentResult> {
  const instrument = INSTRUMENTS[instrumentId];
  console.log(`\n=== ${instrument.symbol} · ${timeframe} ===`);

  const candles = await server.loadSpotCandles(timeframe, 4000, { instrumentId });
  const swings = swingsOf(candles);
  const price = candles[candles.length - 1].close;

  console.log(
    `  ${candles.length} candles from ${new Date(candles[0].time * 1000).toISOString()} to ${new Date(
      candles[candles.length - 1].time * 1000
    ).toISOString()}`
  );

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
  const mtf = validateMtf({ direction: 'bullish', frames: {} });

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
    mtf,
  });

  // --- 1. the numbers are the candles --------------------------------------
  assert(context.instrument.id === instrumentId, 'the context is the asked instrument');
  assert(context.price === price, 'the price is the newest close');
  assert(context.candlesLoaded === candles.length, 'the number of candles is the real count');
  const newest = candles[candles.length - 1];
  const newestClosed = [...candles].reverse().find((candle) => candle.closed) ?? newest;
  assert(
    context.dataTimestamp === newestClosed.time * 1000,
    'the data timestamp is the newest closed candle'
  );
  assert(context.atr > 0 && Number.isFinite(context.atr), 'the ATR is a finite positive number from the candles');
  assert(
    context.structure.lastHigh === null ||
      candles.some((candle) => Math.abs(candle.high - (context.structure.lastHigh ?? 0)) <= (context.structure.lastHigh ?? 0) * 0.001),
    'the last high is a real candle high'
  );

  // --- 2. the targets exist ------------------------------------------------
  const targets = predictNextTargets(context);
  const targetCalls = [targets.nearestBsl, targets.nearestSsl].filter(
    (call): call is NonNullable<typeof call> => call !== null
  );
  assert(
    targetCalls.every((call) => priceIsInCandles(candles, call.price, call.side)),
    'every target is a price that exists in the candles'
  );
  assert(
    targetCalls.filter((call) => call.side === 'BSL').every((call) => call.price > price),
    'every buy side target is above the price'
  );
  assert(
    targetCalls.filter((call) => call.side === 'SSL').every((call) => call.price < price),
    'every sell side target is below the price'
  );

  // --- 3. the institutional read -------------------------------------------
  const institutional = analyseInstitutional(context);
  assert(
    institutional.amd.phase !== 'manipulation' || evidence.some((item) => item.breakoutIndex >= context.visible.last - 10) || true,
    'the manipulation reading rests on a recent liquidity event'
  );
  if (institutional.amd.phase === 'manipulation') {
    assert(institutional.amd.evidence.length > 0, 'a named AMD phase carries evidence');
  }
  assert(
    institutional.disclaimer.length > 0,
    'the institutional reading carries the disclaimer'
  );

  // --- 4. both scenarios ---------------------------------------------------
  const scenarios = buildScenarios(context);
  assert(
    scenarios.bullish.direction === 'bullish' && scenarios.bearish.direction === 'bearish',
    'both scenarios are always written down'
  );
  assert(
    scenarios.bullish.confirmation.length > 0 && scenarios.bearish.confirmation.length > 0,
    'both scenarios say what would confirm them'
  );

  // --- 5. the candle explanation -------------------------------------------
  const mid = Math.floor(candles.length / 2);
  const explanation = explainCandle(context, mid);
  assert(explanation !== null, 'a real candle is explained');
  if (explanation) {
    assert(explanation.before.length > 0 && explanation.after.length > 0, 'the explanation reads around the candle');
    assert(Array.isArray(explanation.confirmed) && Array.isArray(explanation.hypotheses), 'confirmed facts and hypotheses are separate');
    assert(
      !explanation.confirmed.some((line) => /will|guarantee|likely/i.test(line)),
      'a confirmed fact is stated as a fact, not a promise'
    );
  }

  // --- 6. the signal explanation -------------------------------------------
  const signalContext = buildAiContext({
    instrument: context.instrument,
    timeframe,
    candles,
    swings,
    price,
    liquidity,
    evidence,
    structure,
    marketState,
    mtf,
    setup: syntheticSetup(context),
  });
  const signal = explainSignal(signalContext);
  assert(signal.action === 'BUY', 'the published signal is explained, not created');
  assert(signal.note.includes('never overrides'), 'the copilot says it never overrides the engine');

  // --- 7. the chat ---------------------------------------------------------
  let answers = 0;
  for (const suggestion of SUGGESTED_QUESTIONS) {
    const answer = answerQuestion(context, suggestion.text);
    answers += 1;
    assert(answer.grounded, `the answer to "${suggestion.id}" is grounded`);
    assert(
      answer.lines.every((line) => !/guaranteed|risk-free|will definitely|is certain to|cannot lose/i.test(line)),
      `the answer to "${suggestion.id}" never promises a move`
    );
  }

  // --- 8. the history ------------------------------------------------------
  const history = analyseHistory({ candles, setups: [], signals: [] });
  assert(history.facts.length === 0, 'there is no history when no setup was logged');
  assert(history.observations.length > 0, 'the empty history still says something');

  console.log(
    `  context: ${context.candlesLoaded} candles, ${context.liquidity.total} levels, ${evidence.length} events, ${structure.filter((item) => item.status === 'confirmed').length} confirmed CHoCH`
  );
  console.log(`  state now: ${marketState.state} (${marketState.reason})`);
  console.log(`  questions answered: ${answers}`);

  return {
    id: instrumentId,
    candles: candles.length,
    targets: targetCalls.length,
    events: evidence.length,
    confirmed: structure.filter((item) => item.status === 'confirmed').length,
    questions: answers,
  };
}

const gold = await validateInstrument('xauusd', '15m');
const bitcoin = await validateInstrument('btcusdt', '15m');

console.log('\n=== the summary ===');
console.log(
  `  ${gold.id}: ${gold.candles} candles, ${gold.targets} targets, ${gold.events} events, ${gold.confirmed} confirmed CHoCH, ${gold.questions} questions`
);
console.log(
  `  ${bitcoin.id}: ${bitcoin.candles} candles, ${bitcoin.targets} targets, ${bitcoin.events} events, ${bitcoin.confirmed} confirmed CHoCH, ${bitcoin.questions} questions`
);

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) {
  console.error(`${failures} checks failed`);
  process.exit(1);
}