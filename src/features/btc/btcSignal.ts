import type { Timeframe } from '../../constants';
import type { Candle, ChoCHEvent, LiquiditySweep, SwingPoint } from '../../types';
import { atr } from '../../engine/atr';
import { findFairValueGaps, openGapsInLeg, type FairValueGap } from '../../engine/fvg';
import { evaluateSignal, type MtfEvaluation, type MtfState } from '../../engine/mtf';
import type { ExternalSwing, LiquidityTarget } from '../../engine/liquidity';
import { buildBtcLiquidityTargets, pickBtcTradeTargets } from './btcLiquidity';

/**
 * The bitcoin setup engine.
 *
 * The engine never forces a signal. Every mandatory condition is checked
 * first, and only then is the quality score computed. A high score can never
 * rescue a setup that failed a mandatory condition.
 *
 * The rules of this market differ from the rules of gold in four ways:
 *
 *  - the market trades around the clock, so there is no session closure,
 *  - the stop comes from the ATR of the market and never from a fixed
 *    distance that was measured in dollars of gold,
 *  - the cost of a trade carries the exchange fee and the funding context,
 *  - the reward to risk is judged net of those costs.
 */

export type BtcSetupAction = 'BUY' | 'SELL' | 'WAIT' | 'NO TRADE';
export type BtcSetupQuality = 'strong' | 'valid' | 'weak';

export interface BtcScoreBreakdown {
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

export interface BtcSetupConfig {
  /** minimum acceptable net reward to risk */
  minRiskReward: number;
  /** maximum acceptable spread in price units */
  maxSpread: number;
  /** maximum acceptable spread as a fraction of the ATR */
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
  /** the fee of one side, in percent of the notional */
  feePercentPerSide: number;
  /** the buffer of the stop above the structural invalidation, in ATR units */
  stopBufferAtr: number;
}

export const DEFAULT_BTC_SETUP_CONFIG: BtcSetupConfig = {
  minRiskReward: 1.5,
  maxSpread: 40,
  maxSpreadAtrRatio: 0.25,
  maxVolatilityRatio: 2.2,
  maxSetupAgeBars: 40,
  validScore: 70,
  strongScore: 85,
  atrPeriod: 14,
  volatilityLookback: 60,
  feePercentPerSide: 0.1,
  stopBufferAtr: 0.25,
};

export interface BtcSetupInput {
  candles: Candle[];
  swings: SwingPoint[];
  sweeps: LiquiditySweep[];
  chochs: ChoCHEvent[];
  timeframe: Timeframe;
  executionTimeframe: Timeframe;
  price: number | null;
  /** live spread in price units */
  spread: number | null;
  /** assumed slippage per side in price units */
  slippage?: number;
  mtf: MtfState;
  sync?: { ok: boolean; issues: string[] };
  externalSwings?: ExternalSwing[];
  /** the funding rate context of the market, when it is known */
  fundingRate?: number | null;
  config?: Partial<BtcSetupConfig>;
}

export interface BtcSetupSignal {
  id: string;
  action: BtcSetupAction;
  direction: 'bullish' | 'bearish';
  timeframe: Timeframe;
  executionTimeframe: Timeframe;
  quality: BtcSetupQuality;
  /** 0..100 - a transparent checklist score, NOT a probability */
  score: number;
  breakdown: BtcScoreBreakdown;
  price: number;
  entryLow: number;
  entryHigh: number;
  invalidation: number;
  stopLoss: number;
  riskDistance: number;
  nextTarget: LiquidityTarget | null;
  tp1: LiquidityTarget | null;
  tp2: LiquidityTarget | null;
  /** reward to risk, net of spread, slippage and fees */
  riskReward: number;
  /** gross reward to risk, before costs */
  grossRiskReward: number;
  /** the assumed round trip cost in price units */
  cost: number;
  sweep: LiquiditySweep | null;
  choch: ChoCHEvent | null;
  fvg: FairValueGap | null;
  reasons: string[];
  warnings: string[];
  /** the liquidity map around the current price */
  liquidity: ReturnType<typeof buildBtcLiquidityTargets>;
  mtf: MtfEvaluation;
  /** the ATR of the setup timeframe */
  atr: number;
  /** the spread of the live quote when it was available */
  spread: number | null;
  /** the fee of the round trip, in percent of the notional */
  feePercent: number;
  /** the funding rate context of the market, when it is known */
  fundingRate: number | null;
  /** the position size in coins */
  positionSize: number | null;
}

/**
 * The ATR baseline.
 *
 * A single ATR says nothing about whether the market is unusually volatile
 * right now, so the current ATR is compared against the average ATR of the
 * recent range.
 */
function volatilityRatio(candles: Candle[], index: number, config: BtcSetupConfig): number {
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
 */
function legOf(choch: ChoCHEvent, direction: 'bullish' | 'bearish') {
  const from = choch.protectedLevel;
  const to = choch.chochClose;
  const size = Math.abs(to - from);
  return { from, to, size };
}

/**
 * The retracement band of the impulse leg.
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

/** The score of a liquidity sweep. */
function scoreSweep(
  sweep: LiquiditySweep,
  candles: Candle[],
  atrValue: number
): number {
  if (!atrValue) return 0;
  const candle = candles[sweep.sweepIndex];
  if (!candle) return 0;
  const penetration =
    sweep.side === 'BSL'
      ? (candle.high - sweep.level) / atrValue
      : (sweep.level - candle.low) / atrValue;
  const depth = Math.min(1, penetration / 0.5);
  const reclaim =
    sweep.side === 'BSL'
      ? (sweep.level - candle.close) / atrValue
      : (candle.close - sweep.level) / atrValue;
  const rejection = Math.min(1, Math.max(0, reclaim) / 0.3);
  return Math.round(Math.max(0, Math.min(20, depth * 12 + rejection * 8)));
}

/** The score of a confirmed CHoCH. */
function scoreChoCH(choch: ChoCHEvent, candles: Candle[], atrValue: number): number {
  if (!atrValue) return 0;
  const candle = candles[choch.chochIndex];
  if (!candle) return 0;
  const closeBeyond =
    choch.direction === 'bullish'
      ? (candle.close - choch.protectedLevel) / atrValue
      : (choch.protectedLevel - candle.close) / atrValue;
  const strength = Math.min(1, Math.max(0, closeBeyond) / 0.4);
  const body = (candle.close - candle.open) / atrValue;
  const conviction = Math.min(1, Math.abs(body) / 0.5);
  return Math.round(Math.max(0, Math.min(25, strength * 15 + conviction * 10)));
}

/** The score of the higher timeframe agreement. */
function scoreHigherTimeframe(mtf: MtfEvaluation, direction: 'bullish' | 'bearish'): number {
  if (mtf.conflict) return 0;
  if (mtf.aligned) return 20;
  return 10;
}

/** The score of the entry zone. */
function scoreEntry(
  fvg: FairValueGap | null,
  priceInZone: boolean,
  atrValue: number
): number {
  if (priceInZone) return 15;
  if (fvg && atrValue > 0) {
    const height = (fvg.top - fvg.bottom) / atrValue;
    return Math.round(Math.max(0, Math.min(12, 12 - height * 4)));
  }
  return 5;
}

/** The score of the target. */
function scoreTarget(target: LiquidityTarget): number {
  return Math.round(Math.max(0, Math.min(10, target.score / 10)));
}

/** The score of the execution conditions. */
function scoreExecution(
  spread: number | null,
  atrValue: number,
  volatility: number,
  config: BtcSetupConfig
): number {
  let score = 10;
  if (spread !== null && atrValue > 0) {
    if (spread > config.maxSpread) return 0;
    const ratio = spread / atrValue;
    if (ratio > config.maxSpreadAtrRatio) score -= 5;
  }
  if (volatility > config.maxVolatilityRatio) score -= 5;
  return Math.max(0, score);
}

function emptySignal(
  input: BtcSetupInput,
  config: BtcSetupConfig,
  action: BtcSetupAction,
  direction: 'bullish' | 'bearish',
  reasons: string[],
  liquidity: BtcSetupSignal['liquidity'],
  mtf: MtfEvaluation,
  atrValue: number,
  breakdown?: BtcScoreBreakdown
): BtcSetupSignal {
  const last = input.candles[input.candles.length - 1];
  const price = input.price ?? last?.close ?? 0;
  const zero: BtcScoreBreakdown = breakdown ?? {
    sweep: 0,
    choch: 0,
    higherTimeframe: 0,
    entry: 0,
    target: 0,
    execution: 0,
  };
  const score = Math.round(
    zero.sweep +
      zero.choch +
      zero.higherTimeframe +
      zero.entry +
      zero.target +
      zero.execution
  );
  return {
    id: `btc-setup-${input.timeframe}-${direction}-${input.candles.length}`,
    action,
    direction,
    timeframe: input.timeframe,
    executionTimeframe: input.executionTimeframe,
    quality: 'weak',
    score,
    breakdown: zero,
    price,
    entryLow: price,
    entryHigh: price,
    invalidation: price,
    stopLoss: price,
    riskDistance: 0,
    nextTarget: null,
    tp1: null,
    tp2: null,
    riskReward: 0,
    grossRiskReward: 0,
    cost: 0,
    sweep: null,
    choch: null,
    fvg: null,
    reasons,
    warnings: [],
    liquidity,
    mtf,
    atr: atrValue,
    spread: input.spread ?? null,
    feePercent: config.feePercentPerSide * 2,
    fundingRate: input.fundingRate ?? null,
    positionSize: null,
  };
}

/**
 * Evaluates the current bitcoin setup.
 */
export function evaluateBtcSetup(input: BtcSetupInput): BtcSetupSignal {
  const config = { ...DEFAULT_BTC_SETUP_CONFIG, ...(input.config ?? {}) };
  const candles = input.candles;
  const lastIndex = candles.length - 1;
  const price = input.price ?? candles[lastIndex]?.close ?? 0;
  const atrValue = candles.length ? atr(candles, lastIndex, config.atrPeriod) : 0;

  const liquidity = buildBtcLiquidityTargets(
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
      evaluateSignal('bullish', input.mtf, input.timeframe),
      0
    );
  }

  // The timeframes have to describe the same market.
  if (input.sync && !input.sync.ok) {
    return emptySignal(
      input,
      config,
      'NO TRADE',
      'bullish',
      ['The timeframes are not synchronized', ...input.sync.issues],
      liquidity,
      evaluateSignal('bullish', input.mtf, input.timeframe),
      atrValue
    );
  }

  const fallbackDirection: 'bullish' | 'bearish' =
    input.mtf.majorBias === 'bearish' ? 'bearish' : 'bullish';

  // --- 1. a confirmed sweep is required -------------------------------------
  const confirmedSweeps = input.sweeps;
  if (!confirmedSweeps.length) {
    return emptySignal(
      input,
      config,
      'NO TRADE',
      fallbackDirection,
      ['No confirmed liquidity sweep in the loaded history'],
      liquidity,
      evaluateSignal(fallbackDirection, input.mtf, input.timeframe),
      atrValue
    );
  }

  // --- 2. a CHoCH that belongs to a confirmed sweep is required -------------
  const sweepIds = new Set(confirmedSweeps.map((sweep) => sweep.id));
  const linked = input.chochs.filter((choch) => sweepIds.has(choch.sweep.id));
  const lastChoCH = linked.length ? linked[linked.length - 1] : null;
  if (!lastChoCH) {
    const latestSweep = confirmedSweeps[confirmedSweeps.length - 1];
    const sweepDirection = latestSweep.side === 'BSL' ? 'bearish' : 'bullish';
    const waitBreakdown: BtcScoreBreakdown = {
      sweep: scoreSweep(latestSweep, candles, atrValue),
      choch: 0,
      higherTimeframe: scoreHigherTimeframe(
        evaluateSignal(sweepDirection, input.mtf, input.timeframe),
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
      evaluateSignal(sweepDirection, input.mtf, input.timeframe),
      atrValue,
      waitBreakdown
    );
  }

  const ownSweep =
    confirmedSweeps.find((sweep) => sweep.id === lastChoCH.sweep.id) ?? lastChoCH.sweep;
  const direction = lastChoCH.direction;
  const mtfEval = evaluateSignal(direction, input.mtf, input.timeframe);

  // --- 3. the setup must be fresh ------------------------------------------
  const ageBars = lastIndex - lastChoCH.chochIndex;

  const partialBreakdown: BtcScoreBreakdown = {
    sweep: scoreSweep(ownSweep, candles, atrValue),
    choch: scoreChoCH(lastChoCH, candles, atrValue),
    higherTimeframe: scoreHigherTimeframe(mtfEval, direction),
    entry: 0,
    target: 0,
    execution: scoreExecution(
      input.spread,
      atrValue,
      volatilityRatio(candles, lastIndex, config),
      config
    ),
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

  // --- 4. the structural invalidation must not have been hit ---------------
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

  // --- 5. the entry zone ----------------------------------------------------
  const leg = legOf(lastChoCH, direction);
  const zone = retracementZone(lastChoCH, direction);
  const gaps = findFairValueGaps(candles);
  const legGaps = openGapsInLeg(gaps, direction, lastChoCH.chochIndex, lastIndex);
  const fvg = legGaps.length ? legGaps[legGaps.length - 1] : null;
  const entryLow = fvg ? fvg.bottom : zone.low;
  const entryHigh = fvg ? fvg.top : zone.high;

  const priceInZone = price >= entryLow && price <= entryHigh;
  const entryBreakdown: BtcScoreBreakdown = {
    ...partialBreakdown,
    entry: scoreEntry(fvg, priceInZone, atrValue),
  };

  if (direction === 'bullish' && price < entryLow) {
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
  if (direction === 'bearish' && price > entryHigh) {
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

  // --- 6. the stop comes from the ATR of this market ------------------------
  // The buffer is a fraction of the ATR of bitcoin, never a distance that was
  // measured in dollars of gold.
  const buffer = atrValue * config.stopBufferAtr;
  const invalidation =
    direction === 'bullish'
      ? Math.min(lastChoCH.protectedLevel, ownSweep.sweepPrice)
      : Math.max(lastChoCH.protectedLevel, ownSweep.sweepPrice);
  const stopLoss =
    direction === 'bullish' ? invalidation - buffer : invalidation + buffer;

  // --- 7. the targets come from the liquidity map ----------------------------
  const { tp1, tp2 } = pickBtcTradeTargets(liquidity, direction);
  const cost = (input.spread ?? 0) + (input.slippage ?? 0);

  const validTp1 =
    tp1 &&
    (direction === 'bullish' ? tp1.price > entryHigh : tp1.price < entryLow)
      ? tp1
      : null;
  const validTp2 =
    tp2 &&
    (direction === 'bullish' ? tp2.price > entryHigh : tp2.price < entryLow)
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

  const targetBreakdown: BtcScoreBreakdown = {
    ...entryBreakdown,
    target: scoreTarget(validTp1),
  };

  // --- 8. the target must not have been reached already ----------------------
  const harvested = liquidity.consumed.filter((level) => {
    if (level.consumedIndex <= lastChoCH.chochIndex) return false;
    return direction === 'bullish'
      ? level.price > entryHigh
      : level.price < entryLow;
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
      ['The first liquidity target has already been reached - the move is behind us'],
      liquidity,
      mtfEval,
      atrValue,
      targetBreakdown
    );
  }

  // --- 9. the reward to risk, net of the costs ------------------------------
  const entry = (entryLow + entryHigh) / 2;
  const riskDistance = Math.abs(entry - stopLoss);
  if (!(riskDistance > 0)) {
    return emptySignal(
      input,
      config,
      'NO TRADE',
      direction,
      ['The entry and the stop are at the same price'],
      liquidity,
      mtfEval,
      atrValue,
      targetBreakdown
    );
  }

  const grossReward = Math.abs(validTp1.price - entry);
  // The fee is a share of the notional, so it is a distance in price units.
  const fee = (entry * config.feePercentPerSide * 2) / 100;
  const totalCost = cost + fee;
  const netReward = grossReward - totalCost;
  const riskReward = netReward / riskDistance;
  const grossRiskReward = grossReward / riskDistance;

  const score = Math.round(
    targetBreakdown.sweep +
      targetBreakdown.choch +
      targetBreakdown.higherTimeframe +
      targetBreakdown.entry +
      targetBreakdown.target +
      targetBreakdown.execution
  );

  const reasons: string[] = [];
  const warnings: string[] = [];

  if (riskReward < config.minRiskReward) {
    reasons.push(
      `The net reward to risk is ${riskReward.toFixed(2)}:1 and below the ${config.minRiskReward}:1 minimum`
    );
  }
  if (input.spread !== null && input.spread > config.maxSpread) {
    reasons.push(
      `The spread of ${input.spread.toFixed(2)} is above the ${config.maxSpread} maximum`
    );
  }
  if (volatilityRatio(candles, lastIndex, config) > config.maxVolatilityRatio) {
    warnings.push('The volatility is above its own baseline - the stop may be too tight');
  }
  if (mtfEval.conflict) {
    warnings.push(...mtfEval.warnings);
  }
  if (leg.size <= atrValue) {
    warnings.push('The impulse leg is smaller than one ATR - the structure is weak');
  }

  const quality: BtcSetupQuality =
    score >= config.strongScore ? 'strong' : score >= config.validScore ? 'valid' : 'weak';

  const action: BtcSetupAction =
    reasons.length || quality === 'weak' ? 'NO TRADE' : direction === 'bullish' ? 'BUY' : 'SELL';

  return {
    id: `btc-setup-${input.timeframe}-${direction}-${lastChoCH.chochIndex}-${lastChoCH.id}`,
    action,
    direction,
    timeframe: input.timeframe,
    executionTimeframe: input.executionTimeframe,
    quality,
    score,
    breakdown: targetBreakdown,
    price,
    entryLow,
    entryHigh,
    invalidation,
    stopLoss,
    riskDistance,
    nextTarget: validTp1,
    tp1: validTp1,
    tp2: validTp2,
    riskReward,
    grossRiskReward,
    cost: totalCost,
    sweep: ownSweep,
    choch: lastChoCH,
    fvg,
    reasons: reasons.length ? reasons : ['Every mandatory condition of the setup is met'],
    warnings,
    liquidity,
    mtf: mtfEval,
    atr: atrValue,
    spread: input.spread ?? null,
    feePercent: config.feePercentPerSide * 2,
    fundingRate: input.fundingRate ?? null,
    positionSize: null,
  };
}
