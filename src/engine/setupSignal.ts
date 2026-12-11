import type { ActiveSetup, Candle, ChoCHEvent, LiquiditySweep, SwingPoint } from '../types';
import { atr } from './atr';
import { findFairValueGaps, gapHeight, openGapsInLeg, type FairValueGap } from './fvg';
import {
  buildLiquidityTargets,
  pickTradeTargets,
  type ExternalSwing,
  type LiquidityTarget,
  type LiquidityTargetResult,
} from './liquidity';
import { evaluateSignal, type MtfEvaluation, type MtfState } from './mtf';
import type { Timeframe } from '../constants';

export type SetupAction = 'BUY' | 'SELL' | 'WAIT' | 'NO TRADE';

export type SetupQuality = 'strong' | 'valid' | 'weak';

export interface ScoreBreakdown {
  /** 0..20 */
  sweep: number;
  /** 0..25 */
  choch: number;
  /** 0..20 */
  higherTimeframe: number;
  /** 0..15 */
  entry: number;
  /** 0..10 */
  target: number;
  /** 0..10 */
  execution: number;
}

export interface SetupSignal {
  id: string;
  action: SetupAction;
  /** the direction the setup leans towards, even for WAIT / NO TRADE */
  direction: 'bullish' | 'bearish';
  /** the timeframe the sweep and CHoCH were detected on */
  timeframe: Timeframe;
  /** the timeframe used for the entry refinement */
  executionTimeframe: Timeframe;
  quality: SetupQuality;
  /** 0..100 - a transparent checklist score, NOT a probability */
  score: number;
  breakdown: ScoreBreakdown;

  /** current market price used for the calculation */
  price: number;
  /** entry zone, lower bound first */
  entryLow: number;
  entryHigh: number;
  /** structural invalidation level */
  invalidation: number;
  stopLoss: number;
  /** distance from the entry to the stop, in price units */
  riskDistance: number;
  /** nearest liquidity target in the trade direction */
  nextTarget: LiquidityTarget | null;
  tp1: LiquidityTarget | null;
  tp2: LiquidityTarget | null;
  /** reward to risk, net of spread and slippage */
  riskReward: number;
  /** gross reward to risk, before costs */
  grossRiskReward: number;
  /** the assumed round trip cost in price units */
  cost: number;

  /** the sweep that opened the setup */
  sweep: LiquiditySweep | null;
  /** the CHoCH that confirmed the setup */
  choch: ChoCHEvent | null;
  /** the fair value gap used for the entry, when one was available */
  fvg: FairValueGap | null;

  /** why the engine is waiting or refusing to act */
  reasons: string[];
  /** non blocking observations */
  warnings: string[];
  /** the liquidity map around the current price */
  liquidity: LiquidityTargetResult;
  /** higher timeframe evaluation */
  mtf: MtfEvaluation;
  /** the ATR of the setup timeframe, used for the normalisation of the score */
  atr: number;
  /** spread of the live quote when it was available */
  spread: number | null;
}

export interface SetupConfig {
  /** minimum acceptable net reward to risk */
  minRiskReward: number;
  /** maximum acceptable spread in price units */
  maxSpread: number;
  /** maximum acceptable spread as a fraction of ATR */
  maxSpreadAtrRatio: number;
  /** ATR above its own baseline that counts as a volatility spike */
  maxVolatilityRatio: number;
  /** how many candles a setup may stay valid after the CHoCH */
  maxSetupAgeBars: number;
  /** minimum score for a valid setup */
  validScore: number;
  /** score for a strong setup */
  strongScore: number;
  /** ATR period used for the volatility baseline */
  atrPeriod: number;
  /** lookback used for the volatility baseline */
  volatilityLookback: number;
}

export const DEFAULT_SETUP_CONFIG: SetupConfig = {
  minRiskReward: 1.5,
  maxSpread: 0.6,
  maxSpreadAtrRatio: 0.12,
  maxVolatilityRatio: 1.9,
  maxSetupAgeBars: 40,
  validScore: 70,
  strongScore: 85,
  atrPeriod: 14,
  volatilityLookback: 60,
};

export interface SetupInput {
  candles: Candle[];
  swings: SwingPoint[];
  sweeps: LiquiditySweep[];
  chochs: ChoCHEvent[];
  /**
   * The setup the detector is currently working on.
   *
   * The detector starts a new setup whenever a fresh liquidity sweep arrives,
   * so this can already point at the next setup while a confirmed CHoCH is
   * still being traded. It is used to report that the detector has moved on,
   * not to decide which CHoCH is traded: a confirmed CHoCH stays valid until
   * its own structural invalidation is hit, its target is reached or it goes
   * stale, and those three conditions are checked here.
   */
  activeSetup?: ActiveSetup | null;
  /** the timeframe the sweep and CHoCH were detected on */
  timeframe: Timeframe;
  /** the timeframe used to refine the entry */
  executionTimeframe: Timeframe;
  /** live price, falls back to the last closed candle */
  price: number | null;
  /** live spread in price units */
  spread: number | null;
  /** assumed slippage per side in price units */
  slippage?: number;
  /** higher timeframe state */
  mtf: MtfState;
  /**
   * The result of the cross timeframe synchronization check.
   *
   * When the higher frames do not describe the same market, the setup is
   * refused instead of being judged against foreign structure.
   */
  sync?: {
    ok: boolean;
    issues: string[];
  };
  /** higher timeframe liquidity that acts as external pools */
  externalSwings?: ExternalSwing[];
  config?: Partial<SetupConfig>;
}

/**
 * The ATR baseline.
 *
 * A single ATR says nothing about whether the market is unusually volatile
 * right now, so the current ATR is compared against the average ATR of the
 * recent range. A spike above the configured ratio rejects the setup.
 */
function volatilityRatio(candles: Candle[], index: number, config: SetupConfig): number {
  const current = atr(candles, index, config.atrPeriod);
  if (current <= 0) return 1;
  const start = Math.max(0, index - config.volatilityLookback);
  let sum = 0;
  let count = 0;
  for (let i = start; i <= index; i += 5) {
    sum += atr(candles, i, config.atrPeriod);
    count += 1;
  }
  const baseline = count ? sum / count : current;
  return baseline > 0 ? current / baseline : 1;
}

/**
 * The impulse leg that created the CHoCH.
 *
 * For a bullish CHoCH the leg runs from the protected lower high that was
 * broken up to the close that confirmed it. The entry zone is built from that
 * leg, never from an arbitrary distance.
 */
function legOf(choch: ChoCHEvent, direction: 'bullish' | 'bearish') {
  const from = choch.protectedLevel;
  const to = choch.chochClose;
  const size = Math.abs(to - from);
  return { from, to, size };
}

/**
 * The retracement band of the impulse leg.
 *
 * The band between the 38.2% and the 61.8% retracement is the classic
 * continuation area. It is used when no fair value gap is available.
 */
function retracementZone(
  choch: ChoCHEvent,
  direction: 'bullish' | 'bearish'
): { low: number; high: number } {
  const { from, to, size } = legOf(choch, direction);
  if (direction === 'bullish') {
    const shallow = to - 0.382 * size;
    const deep = to - 0.618 * size;
    return { low: Math.min(shallow, deep), high: Math.max(shallow, deep) };
  }
  const shallow = to + 0.382 * size;
  const deep = to + 0.618 * size;
  return { low: Math.min(shallow, deep), high: Math.max(shallow, deep) };
}

function scoreSweep(
  sweep: LiquiditySweep,
  candles: Candle[],
  index: number,
  atrValue: number
): number {
  if (!atrValue) return 0;
  // How far the wick reached beyond the level, in ATR.
  const penetration =
    sweep.side === 'BSL'
      ? (sweep.sweepPrice - sweep.level) / atrValue
      : (sweep.level - sweep.sweepPrice) / atrValue;
  // How decisively the candle closed back inside, in ATR.
  const candle = candles[index];
  const rejection = candle
    ? Math.abs(candle.close - sweep.level) / atrValue
    : 0;
  const penetrationScore = Math.min(1, penetration / 0.8) * 12;
  const rejectionScore = Math.min(1, rejection / 0.5) * 8;
  return Math.round(penetrationScore + rejectionScore);
}

function scoreChoCH(
  choch: ChoCHEvent,
  candles: Candle[],
  index: number,
  atrValue: number
): number {
  if (!atrValue) return 0;
  const candle = candles[index];
  const close = candle ? candle.close : choch.chochClose;
  // How far the close went beyond the broken structure, in ATR.
  const breakDistance =
    choch.direction === 'bullish'
      ? (close - choch.protectedLevel) / atrValue
      : (choch.protectedLevel - close) / atrValue;
  const breakScore = Math.min(1, Math.max(0, breakDistance) / 0.6) * 15;
  // A clean CHoCH happens on a candle that closed with conviction.
  const body =
    candle && candle.close !== candle.open
      ? Math.abs(candle.close - candle.open) / atrValue
      : 0;
  const bodyScore = Math.min(1, body / 0.5) * 10;
  return Math.round(breakScore + bodyScore);
}

function scoreHigherTimeframe(evaluation: MtfEvaluation, direction: 'bullish' | 'bearish'): number {
  if (evaluation.conflict) return 0;
  if (!evaluation.against) return 6;
  if (evaluation.majorBias === direction) return 20;
  // A range on the higher timeframe is neutral: half credit.
  return 10;
}

function scoreEntry(
  fvg: FairValueGap | null,
  priceInZone: boolean,
  zoneWidth: number,
  atrValue: number
): number {
  let score = 0;
  if (fvg) {
    score += 7;
    // A tight gap is a better defined level than a wide one.
    score += Math.min(1, atrValue / Math.max(zoneWidth, 1e-9) / 3) * 3;
  } else {
    score += 3;
  }
  if (priceInZone) score += 5;
  return Math.round(Math.min(15, score));
}

function scoreTarget(target: LiquidityTarget | null): number {
  if (!target) return 0;
  let score = 3;
  score += Math.min(1, (target.touches - 1) / 3) * 4;
  if (target.external) score += 2;
  if (target.sources > 1) score += 1;
  return Math.round(Math.min(10, score));
}

function scoreExecution(
  spread: number | null,
  atrValue: number,
  volatility: number,
  config: SetupConfig
): number {
  let score = 0;
  if (spread !== null && atrValue > 0) {
    const ratio = spread / atrValue;
    score += Math.max(0, 1 - ratio / config.maxSpreadAtrRatio) * 5;
  } else {
    // No quote means the cost is unknown, so only half credit is given.
    score += 2.5;
  }
  const volatilityScore = Math.max(0, 1 - (volatility - 1) / (config.maxVolatilityRatio - 1));
  score += volatilityScore * 5;
  return Math.round(Math.min(10, score));
}

function emptySignal(
  input: SetupInput,
  config: SetupConfig,
  action: SetupAction,
  direction: 'bullish' | 'bearish',
  reasons: string[],
  liquidity: LiquidityTargetResult,
  mtf: MtfEvaluation,
  atrValue: number,
  breakdown: ScoreBreakdown = { sweep: 0, choch: 0, higherTimeframe: 0, entry: 0, target: 0, execution: 0 }
): SetupSignal {
  const price = input.price ?? input.candles[input.candles.length - 1]?.close ?? 0;
  // A refused setup still reports what it scored. The score never overrides a
  // failed condition, but it tells the trader how far the setup got.
  const score = Math.min(
    100,
    breakdown.sweep +
      breakdown.choch +
      breakdown.higherTimeframe +
      breakdown.entry +
      breakdown.target +
      breakdown.execution
  );
  return {
    id: `setup-${input.timeframe}-${direction}-${Math.round(price * 100)}`,
    action,
    direction,
    timeframe: input.timeframe,
    executionTimeframe: input.executionTimeframe,
    quality: 'weak',
    score,
    breakdown,
    price,
    entryLow: 0,
    entryHigh: 0,
    invalidation: 0,
    stopLoss: 0,
    riskDistance: 0,
    nextTarget: null,
    tp1: null,
    tp2: null,
    riskReward: 0,
    grossRiskReward: 0,
    cost: (input.spread ?? 0) + (input.slippage ?? 0),
    sweep: null,
    choch: null,
    fvg: null,
    reasons,
    warnings: [],
    liquidity,
    mtf,
    atr: atrValue,
    spread: input.spread,
  };
}

/**
 * Evaluates the current setup and decides whether it is a BUY, a SELL, a WAIT
 * or a NO TRADE.
 *
 * The engine never forces a signal. Every mandatory condition is checked
 * first, and only then is the quality score computed. A high score can never
 * rescue a setup that failed a mandatory condition.
 */
export function evaluateSetup(input: SetupInput): SetupSignal {
  const config = { ...DEFAULT_SETUP_CONFIG, ...(input.config ?? {}) };
  const candles = input.candles;
  const lastIndex = candles.length - 1;
  const price = input.price ?? candles[lastIndex]?.close ?? 0;
  const atrValue = candles.length ? atr(candles, lastIndex, config.atrPeriod) : 0;

  const liquidity = buildLiquidityTargets(
    candles,
    input.swings,
    { price, timeframe: input.timeframe },
    input.externalSwings ?? []
  );

  if (!candles.length) {
    return emptySignal(
      input,
      config,
      'NO TRADE',
      'bullish',
      ['No candle data available'],
      liquidity,
      evaluateMtf('bullish', input.mtf, input.timeframe),
      0
    );
  }

  // --- 0. the timeframes have to describe the same market -------------------
  // A setup that is judged against a higher timeframe from another provider,
  // or from a frame that is minutes out of date, is not a setup at all. The
  // signal is refused and the reason is reported.
  if (input.sync && !input.sync.ok) {
    return emptySignal(
      input,
      config,
      'NO TRADE',
      'bullish',
      [
        'The timeframes are not synchronized',
        ...input.sync.issues,
      ],
      liquidity,
      evaluateMtf('bullish', input.mtf, input.timeframe),
      atrValue
    );
  }

  // The direction the setup leans towards. Without a sweep there is nothing to
  // lean towards, so the higher timeframe bias is used as a neutral fallback.
  const fallbackDirection: 'bullish' | 'bearish' =
    input.mtf.majorBias === 'bearish' ? 'bearish' : 'bullish';

  // --- 1. a confirmed sweep is required -------------------------------------
  // Every trade starts with a confirmed liquidity sweep, so a series without a
  // single confirmed sweep can never produce a signal.
  const confirmedSweeps = input.sweeps;
  if (!confirmedSweeps.length) {
    return emptySignal(
      input,
      config,
      'NO TRADE',
      fallbackDirection,
      ['No confirmed liquidity sweep in the loaded history'],
      liquidity,
      evaluateMtf(fallbackDirection, input.mtf, input.timeframe),
      atrValue
    );
  }

  // --- 2. a CHoCH that belongs to a confirmed sweep is required -------------
  // The CHoCH has to be linked to one of the confirmed sweeps. A CHoCH whose
  // sweep is unknown cannot be traded, because its structure, its invalidation
  // level and its impulse leg would all be unknown.
  const sweepIds = new Set(confirmedSweeps.map((sweep) => sweep.id));
  const linked = input.chochs.filter((choch) => sweepIds.has(choch.sweep.id));
  const lastChoCH = linked.length ? linked[linked.length - 1] : null;
  if (!lastChoCH) {
    const latestSweep = confirmedSweeps[confirmedSweeps.length - 1];
    const sweepDirection = latestSweep.side === 'BSL' ? 'bearish' : 'bullish';
    // The sweep and the execution quality are already known, so the checklist
    // is reported even though the CHoCH has not happened yet.
    const waitBreakdown: ScoreBreakdown = {
      sweep: scoreSweep(latestSweep, candles, latestSweep.confirmIndex, atrValue),
      choch: 0,
      higherTimeframe: scoreHigherTimeframe(
        evaluateMtf(sweepDirection, input.mtf, input.timeframe),
        sweepDirection
      ),
      entry: 0,
      target: 0,
      execution: scoreExecution(
        input.spread,
        atrValue,
        volatilityRatio(candles, lastIndex, config),
        config
      ),
    };
    return emptySignal(
      input,
      config,
      'WAIT',
      sweepDirection,
      [
        'The liquidity sweep has not produced a CHoCH yet',
        'Waiting for a closed candle beyond the protected structure',
      ],
      liquidity,
      evaluateMtf(sweepDirection, input.mtf, input.timeframe),
      atrValue,
      waitBreakdown
    );
  }

  // The sweep that opened the setup is the one the CHoCH was confirmed on.
  const ownSweep =
    confirmedSweeps.find((sweep) => sweep.id === lastChoCH.sweep.id) ?? lastChoCH.sweep;
  const direction = lastChoCH.direction;
  const mtfEval = evaluateMtf(direction, input.mtf, input.timeframe);

  // --- 3. the setup must be fresh ------------------------------------------
  const ageBars = lastIndex - lastChoCH.chochIndex;

  // The score is a checklist, so it is built as soon as the sweep, the CHoCH
  // and the higher timeframe are known. A setup that is refused still reports
  // what it scored, so the trader can see which part of the checklist failed.
  const partialBreakdown: ScoreBreakdown = {
    sweep: scoreSweep(ownSweep, candles, ownSweep.confirmIndex, atrValue),
    choch: scoreChoCH(lastChoCH, candles, lastChoCH.chochIndex, atrValue),
    higherTimeframe: scoreHigherTimeframe(mtfEval, direction),
    entry: 0,
    target: 0,
    execution: scoreExecution(input.spread, atrValue, volatilityRatio(candles, lastIndex, config), config),
  };

  if (ageBars > config.maxSetupAgeBars) {
    return emptySignal(
      input,
      config,
      'NO TRADE',
      direction,
      [`The CHoCH is ${ageBars} candles old and no longer actionable`],
      liquidity,
      mtfEval,
      atrValue,
      partialBreakdown
    );
  }

  // The detector keeps a confirmed CHoCH in its history, so a newer sweep can
  // already have started the next setup. That does not withdraw the CHoCH, but
  // it is worth reporting so the trader knows a newer setup is being tracked.
  const detectorMovedOn =
    input.activeSetup && input.activeSetup.sweep.id !== ownSweep.id;

  // --- 4. the structural invalidation must not have been hit ---------------
  // The invalidation is the extreme of the sweep, not the level that was
  // broken. Price is allowed to retest the broken structure - that is the
  // entry - but it may not close beyond the extreme of the sweep.
  const invalidationLevel =
    direction === 'bullish'
      ? Math.min(lastChoCH.protectedLevel, ownSweep.sweepPrice)
      : Math.max(lastChoCH.protectedLevel, ownSweep.sweepPrice);
  for (let i = lastChoCH.chochIndex + 1; i <= lastIndex; i += 1) {
    const candle = candles[i];
    const broken =
      direction === 'bullish'
        ? candle.close < invalidationLevel
        : candle.close > invalidationLevel;
    if (broken) {
      return emptySignal(
        input,
        config,
        'NO TRADE',
        direction,
        ['Price closed back through the broken structure - the setup is invalidated'],
        liquidity,
        mtfEval,
        atrValue,
        partialBreakdown
      );
    }
  }

  // --- 5. the higher timeframe may not be opposed ----------------------------
  if (mtfEval.conflict) {
    return emptySignal(
      input,
      config,
      'WAIT',
      direction,
      [
        mtfEval.warnings[0] ?? 'The higher timeframe structure opposes this setup',
        'A lower timeframe never overrules a higher timeframe',
      ],
      liquidity,
      mtfEval,
      atrValue,
      partialBreakdown
    );
  }

  // --- 6. the entry zone ----------------------------------------------------
  const gaps = findFairValueGaps(candles);
  const legGaps = openGapsInLeg(
    gaps,
    direction === 'bullish' ? 'bullish' : 'bearish',
    ownSweep.sweepIndex,
    lastChoCH.chochIndex
  );
  const fvg = legGaps.length ? legGaps[legGaps.length - 1] : null;

  const zone = fvg
    ? { low: fvg.bottom, high: fvg.top }
    : retracementZone(lastChoCH, direction);

  const priceInZone = price >= zone.low && price <= zone.high;
  const zoneWidth = Math.max(zone.high - zone.low, 1e-9);
  const entryBreakdown: ScoreBreakdown = {
    ...partialBreakdown,
    entry: scoreEntry(fvg, priceInZone, zoneWidth, atrValue),
  };

  // Price that has already passed through the zone is a missed entry.
  if (direction === 'bullish' && price < zone.low) {
    return emptySignal(
      input,
      config,
      'NO TRADE',
      direction,
      ['Price fell through the entry zone without reacting - the entry is too late'],
      liquidity,
      mtfEval,
      atrValue,
      entryBreakdown
    );
  }
  if (direction === 'bearish' && price > zone.high) {
    return emptySignal(
      input,
      config,
      'NO TRADE',
      direction,
      ['Price rose through the entry zone without reacting - the entry is too late'],
      liquidity,
      mtfEval,
      atrValue,
      entryBreakdown
    );
  }

  // --- 7. the stop comes from the structure, never from a fixed distance -----
  const buffer = Math.max(atrValue * 0.15, price * 0.0002);
  const invalidation =
    direction === 'bullish'
      ? Math.min(lastChoCH.protectedLevel, ownSweep.sweepPrice)
      : Math.max(lastChoCH.protectedLevel, ownSweep.sweepPrice);
  const stopLoss =
    direction === 'bullish' ? invalidation - buffer : invalidation + buffer;

  // --- 8. the targets come from the liquidity map ----------------------------
  const { tp1, tp2 } = pickTradeTargets(liquidity, direction);
  const cost = (input.spread ?? 0) + (input.slippage ?? 0);

  // The target has to be on the correct side of the entry.
  const validTp1 =
    tp1 &&
    (direction === 'bullish' ? tp1.price > zone.high : tp1.price < zone.low)
      ? tp1
      : null;
  const validTp2 =
    tp2 &&
    (direction === 'bullish' ? tp2.price > zone.high : tp2.price < zone.low)
      ? tp2
      : null;

  if (!validTp1) {
    return emptySignal(
      input,
      config,
      'NO TRADE',
      direction,
      ['No untouched liquidity pool in the trade direction - there is no target'],
      liquidity,
      mtfEval,
      atrValue,
      entryBreakdown
    );
  }

  const targetBreakdown: ScoreBreakdown = {
    ...entryBreakdown,
    target: scoreTarget(validTp1),
  };

  // --- 9. the target must not have been reached already ----------------------
  // A pool that price already traded through after the CHoCH is a pool that
  // has been harvested, so the move it was aiming for is already behind it.
  const harvested = liquidity.consumed.filter((level) => {
    if (level.consumedIndex <= lastChoCH.chochIndex) return false;
    return direction === 'bullish'
      ? level.price > zone.high
      : level.price < zone.low;
  });
  if (harvested.length) {
    const level = harvested[0];
    return emptySignal(
      input,
      config,
      'NO TRADE',
      direction,
      [
        `The ${level.label.toLowerCase()} at ${level.price.toFixed(2)} was already reached - entering now would be late`,
      ],
      liquidity,
      mtfEval,
      atrValue,
      targetBreakdown
    );
  }

  let reached = false;
  for (let i = lastChoCH.chochIndex + 1; i <= lastIndex; i += 1) {
    const candle = candles[i];
    const hit =
      direction === 'bullish' ? candle.high >= validTp1.price : candle.low <= validTp1.price;
    if (hit) {
      reached = true;
      break;
    }
  }
  if (reached) {
    return emptySignal(
      input,
      config,
      'NO TRADE',
      direction,
      ['The liquidity target has already been reached - entering now would be late'],
      liquidity,
      mtfEval,
      atrValue,
      targetBreakdown
    );
  }

  // --- 10. reward to risk, net of the cost ---------------------------------
  const entryMid = (zone.low + zone.high) / 2;
  const riskDistance = Math.abs(entryMid - stopLoss);
  if (riskDistance <= 0) {
    return emptySignal(
      input,
      config,
      'NO TRADE',
      direction,
      ['The structural stop collapsed onto the entry - the setup is not tradable'],
      liquidity,
      mtfEval,
      atrValue,
      entryBreakdown
    );
  }
  const grossReward = Math.abs(validTp1.price - entryMid);
  const netReward = Math.max(0, grossReward - cost);
  const netRisk = riskDistance + cost;
  const riskReward = netReward / netRisk;
  const grossRiskReward = grossReward / riskDistance;

  // --- 11. spread and volatility --------------------------------------------
  const spread = input.spread;
  const volatility = volatilityRatio(candles, lastIndex, config);
  const reasons: string[] = [];
  const pending: string[] = [];
  const warnings: string[] = [];

  if (spread !== null) {
    if (spread > config.maxSpread) {
      reasons.push(
        `The spread of ${spread.toFixed(2)} is above the ${config.maxSpread.toFixed(2)} limit`
      );
    } else if (atrValue > 0 && spread / atrValue > config.maxSpreadAtrRatio) {
      reasons.push(
        `The spread of ${spread.toFixed(2)} is too wide relative to the ATR of ${atrValue.toFixed(2)}`
      );
    }
  } else {
    warnings.push('No live quote is available, so the execution cost is unknown');
  }

  if (volatility > config.maxVolatilityRatio) {
    reasons.push(
      `Volatility is ${volatility.toFixed(2)}x its own baseline - the market is in a spike`
    );
  }

  if (riskReward < config.minRiskReward) {
    reasons.push(
      `The net reward to risk of ${riskReward.toFixed(2)} is below the ${config.minRiskReward.toFixed(
        2
      )} minimum`
    );
  }

  // The entry is only available once price retraces into the zone. That is a
  // pending condition, not a failure of the setup.
  if (!priceInZone) {
    pending.push('Price has not retraced into the entry zone yet');
  }

  if (!mtfEval.aligned && !mtfEval.conflict) {
    warnings.push('The higher timeframe is neutral, so the setup is not confirmed by structure');
  }

  if (detectorMovedOn) {
    warnings.push(
      'A newer liquidity sweep has already started the next setup - this CHoCH is the one being traded'
    );
  }

  // --- 12. the score ---------------------------------------------------------
  const breakdown: ScoreBreakdown = {
    ...targetBreakdown,
    execution: scoreExecution(spread, atrValue, volatility, config),
  };
  const score = Math.min(
    100,
    breakdown.sweep +
      breakdown.choch +
      breakdown.higherTimeframe +
      breakdown.entry +
      breakdown.target +
      breakdown.execution
  );

  const base = {
    ...emptySignal(input, config, 'NO TRADE', direction, reasons, liquidity, mtfEval, atrValue),
    score,
    breakdown,
    quality: 'weak' as SetupQuality,
    sweep: ownSweep,
    choch: lastChoCH,
    fvg,
    nextTarget: validTp1,
    tp1: validTp1,
    tp2: validTp2,
    entryLow: zone.low,
    entryHigh: zone.high,
    invalidation,
    stopLoss,
    riskDistance,
    riskReward,
    grossRiskReward,
    cost,
    warnings,
  };

  // A failed mandatory condition can never be rescued by a high score.
  if (reasons.length) {
    return { ...base, action: 'NO TRADE', quality: 'weak', reasons };
  }

  const quality: SetupQuality =
    score >= config.strongScore ? 'strong' : score >= config.validScore ? 'valid' : 'weak';

  if (quality === 'weak') {
    return {
      ...base,
      action: 'WAIT',
      quality,
      reasons: [
        ...pending,
        `The setup scores ${score} of 100, below the ${config.validScore} needed for a signal`,
        'The conditions are met but the quality is not high enough to act on',
      ],
    };
  }

  // The setup is valid but the entry has not been reached yet.
  if (pending.length) {
    return {
      ...base,
      action: 'WAIT',
      quality,
      reasons: pending,
    };
  }

  return {
    ...base,
    id: `setup-${input.timeframe}-${direction}-${lastChoCH.id}`,
    action: direction === 'bullish' ? 'BUY' : 'SELL',
    quality,
    reasons: [],
  };
}

/**
 * The higher timeframe check.
 *
 * Wrapped in a helper so the engine can evaluate a direction that is not yet
 * known (when there is no sweep at all) without duplicating the logic.
 */
function evaluateMtf(
  direction: 'bullish' | 'bearish',
  state: MtfState,
  timeframe: Timeframe
): MtfEvaluation {
  return evaluateSignal(direction, state, timeframe);
}
