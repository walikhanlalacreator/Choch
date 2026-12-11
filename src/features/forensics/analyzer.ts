import type { Timeframe } from '../../constants';
import type { Candle, LiquiditySide, SwingPoint } from '../../types';
import { atr } from '../../engine/atr';
import { detectTrapEvents, type TrapEvent, type TrapConfig } from './traps';
import {
  displacementOfBreak,
  measureDisplacement,
  type DisplacementConfig,
  type DisplacementMetrics,
} from './displacement';
import {
  evaluateBreakAfterSweep,
  type ProtectedStructureConfig,
  type StructuralBreak,
} from './protectedStructure';
import { validateRetest, type RetestConfig, type RetestResult } from './retest';
import { validateMtf, type MtfValidation } from './mtfValidation';
import { buildQualityScore, type QualityScore } from './quality';
import {
  buildMarketEvents,
  latestSweepSide,
  type MarketEvent,
  type MarketEventLabel,
} from './events';

/**
 * The forensic engine.
 *
 * It answers the question the original detector could not answer: what
 * happened AFTER the liquidity was taken?
 *
 * The chain of reasoning is always the same:
 *
 *   1. the liquidity event itself (Module 1),
 *   2. the displacement that followed it (Module 2),
 *   3. the structure that was really broken (Module 3),
 *   4. the retest of the broken level (Module 4),
 *   5. the higher timeframes (Module 5),
 *   6. the label of the market (Module 6),
 *   7. the quality of the setup (Module 7),
 *   8. the trading decision (Module 8).
 *
 * Nothing here replaces the existing engine. The forensic engine reads the
 * same candles and the same swings and adds a second, independent opinion
 * about them.
 */

export type ForensicAction = 'BUY' | 'SELL' | 'WAIT' | 'NO TRADE';

export interface ForensicConfig {
  /** the minimum net reward to risk of a trade */
  minRiskReward: number;
  /** the minimum score a tradable setup needs */
  minScore: number;
  /** the maximum spread that still allows a trade, in price units */
  maxSpread: number;
  /** the fee of one side, in percent of the notional */
  feePercentPerSide: number;
  /** the assumed slippage per side, in price units */
  slippage: number;
  /** the buffer of the stop above the invalidation, in ATR units */
  stopBufferAtr: number;
  /** how many candles a setup may stay open after the confirmation */
  maxSetupAgeBars: number;
  /** the risk of one trade, as a fraction of the balance */
  riskPercent: number;
}

export const DEFAULT_FORENSIC_CONFIG: ForensicConfig = {
  minRiskReward: 1.5,
  minScore: 60,
  maxSpread: 0.6,
  feePercentPerSide: 0,
  slippage: 0.1,
  stopBufferAtr: 0.25,
  maxSetupAgeBars: 40,
  riskPercent: 0.5,
};

export interface ForensicInput {
  candles: Candle[];
  swings: SwingPoint[];
  timeframe: Timeframe;
  executionTimeframe: Timeframe;
  /** the live price, when it is known */
  price?: number | null;
  /** the live spread, in price units */
  spread?: number | null;
  /** the frames of the market, for the multi timeframe validation */
  frames?: Partial<Record<Timeframe, { candles: Candle[]; swings: SwingPoint[] }>>;
  /** the liquidity events, when the caller has already detected them */
  traps?: TrapEvent[];
  config?: Partial<ForensicConfig>;
  trapConfig?: Partial<TrapConfig>;
  displacementConfig?: Partial<DisplacementConfig>;
  structureConfig?: Partial<ProtectedStructureConfig>;
  retestConfig?: Partial<RetestConfig>;
}

export interface ForensicRead {
  action: ForensicAction;
  /** the direction the engine leans to */
  direction: 'bullish' | 'bearish';
  /** the label of the current market event */
  label: MarketEventLabel;
  /** every market event, newest first */
  events: MarketEvent[];
  /** the liquidity events with their classification */
  traps: TrapEvent[];
  /** the side of the newest confirmed sweep */
  sweepSide: LiquiditySide | null;
  /** the sweep the setup is built on */
  sweep: TrapEvent | null;
  /** the structural break that was confirmed */
  structural: StructuralBreak | null;
  /** the displacement that carried the break */
  displacement: DisplacementMetrics | null;
  /** the retest of the broken level */
  retest: RetestResult | null;
  /** the multi timeframe validation */
  mtf: MtfValidation | null;
  /** the quality of the setup */
  quality: QualityScore;
  /** the price the setup is entered at */
  entry: number;
  /** the entry zone of the setup */
  entryLow: number;
  entryHigh: number;
  /** the structural invalidation of the setup */
  invalidation: number;
  /** the stop of the setup */
  stopLoss: number;
  /** the distance from the entry to the stop */
  riskDistance: number;
  /** the first liquidity target */
  tp1: number | null;
  /** the second liquidity target */
  tp2: number | null;
  /** the net reward to risk */
  riskReward: number;
  /** the gross reward to risk */
  grossRiskReward: number;
  /** the assumed cost of the round trip, in price units */
  cost: number;
  /** the position size in units of the market */
  positionSize: number | null;
  /** the reasons the setup is not tradable */
  reasons: string[];
  /** the conditions that are not met yet but may still be met */
  pending: string[];
  /** the warnings that do not block the setup */
  warnings: string[];
  /** the ATR of the market */
  atr: number;
}

function emptyRead(input: ForensicInput, reasons: string[]): ForensicRead {
  return {
    action: 'NO TRADE',
    direction: 'bullish',
    label: 'NO VALID SETUP',
    events: [],
    traps: [],
    sweepSide: null,
    sweep: null,
    structural: null,
    displacement: null,
    retest: null,
    mtf: null,
    quality: {
      score: 0,
      breakdown: { sweep: 0, reclaim: 0, displacement: 0, structure: 0, retest: 0, higherTimeframe: 0 },
      mandatoryMet: false,
      violations: reasons,
    },
    entry: 0,
    entryLow: 0,
    entryHigh: 0,
    invalidation: 0,
    stopLoss: 0,
    riskDistance: 0,
    tp1: null,
    tp2: null,
    riskReward: 0,
    grossRiskReward: 0,
    cost: 0,
    positionSize: null,
    reasons,
    pending: [],
    warnings: [],
    atr: 0,
  };
}

/**
 * The retracement zone of the impulse leg of the break.
 */
function retracementZone(
  from: number,
  to: number,
  direction: 'bullish' | 'bearish'
): { low: number; high: number } {
  const size = Math.abs(to - from);
  if (direction === 'bullish') {
    const shallow = to - 0.382 * size;
    const deep = to - 0.618 * size;
    return { low: Math.min(shallow, deep), high: Math.max(shallow, deep) };
  }
  const shallow = to + 0.382 * size;
  const deep = to + 0.618 * size;
  return { low: Math.min(shallow, deep), high: Math.max(shallow, deep) };
}

/**
 * The liquidity pools above and below the price.
 *
 * The engine uses the confirmed swings of the market, so the targets are the
 * real resting liquidity and never a fixed distance.
 */
function nearbyPools(
  swings: SwingPoint[],
  price: number,
  atrValue: number
): { bsl: number[]; ssl: number[] } {
  const tolerance = Math.max(atrValue * 0.1, price * 0.0005);
  const bsl: number[] = [];
  const ssl: number[] = [];
  for (const swing of swings) {
    if (swing.swept) continue;
    if (swing.type === 'high' && swing.price > price) {
      if (bsl.every((level) => Math.abs(level - swing.price) > tolerance)) bsl.push(swing.price);
    }
    if (swing.type === 'low' && swing.price < price) {
      if (ssl.every((level) => Math.abs(level - swing.price) > tolerance)) ssl.push(swing.price);
    }
  }
  bsl.sort((a, b) => a - b);
  ssl.sort((a, b) => b - a);
  return { bsl, ssl };
}

/**
 * Runs the forensic engine on a series.
 */
export function analyzeMarket(input: ForensicInput): ForensicRead {
  const config = { ...DEFAULT_FORENSIC_CONFIG, ...(input.config ?? {}) };
  const candles = input.candles;
  if (candles.length < 30) {
    return emptyRead(input, ['Not enough candle data to analyse the market']);
  }

  const lastIndex = candles.length - 1;
  const lastClose = candles[lastIndex].close;
  const price = input.price ?? lastClose;
  const atrValue = atr(candles, lastIndex, 14);

  // --- 1. the liquidity events ---------------------------------------------
  const traps = input.traps ?? detectTrapEvents(candles, input.swings, input.trapConfig);
  const sweepSide = latestSweepSide(traps);

  // Every sweep of the market is a candidate. The engine does not simply take
  // the newest one: a sweep is only the beginning of a story, and the story
  // has to end in a genuine reversal of the structure. The candidates are
  // therefore examined one by one, from the newest to the oldest, and the one
  // that carries a real reversal wins. A sweep that only leads to a
  // continuation is reported as a continuation, never as a reversal.
  const candidates = traps
    .filter(
      (trap) => trap.status === 'confirmed_sweep' || trap.status === 'suspected_trap'
    )
    .sort((a, b) => {
      const rank = (trap: TrapEvent) => (trap.status === 'confirmed_sweep' ? 0 : 1);
      return rank(a) - rank(b) || b.sweepIndex - a.sweepIndex;
    });

  if (!candidates.length) {
    const potential = traps.find((trap) => trap.status === 'potential_sweep');
    const read = emptyRead(
      input,
      potential
        ? ['The liquidity was taken, but the outcome of the sweep is not decided yet']
        : ['No confirmed liquidity sweep in the loaded history']
    );
    read.traps = traps;
    read.label = potential ? 'POTENTIAL SWEEP' : 'NO VALID SETUP';
    read.events = buildMarketEvents({
      candles,
      swings: input.swings,
      traps,
      displacement: null,
      retest: null,
      choch: null,
      breakKind: 'none',
      chochFailed: false,
    });
    read.direction = sweepSide === 'BSL' ? 'bearish' : 'bullish';
    return read;
  }

  const evaluated = candidates.map((trap) => {
    const direction: 'bullish' | 'bearish' = trap.side === 'SSL' ? 'bullish' : 'bearish';
    const extreme =
      trap.side === 'SSL' ? trap.level - trap.penetration : trap.level + trap.penetration;
    const structural = evaluateBreakAfterSweep(
      candles,
      input.swings,
      direction,
      {
        index: trap.sweepIndex,
        level: trap.level,
        extreme,
        swingIndex: trap.swingIndex,
      },
      lastIndex,
      input.structureConfig
    );
    return { trap, direction, structural };
  });

  const chosen =
    evaluated.find(
      (entry) => entry.structural.valid && entry.structural.kind === 'reversal_choch'
    ) ??
    evaluated.find((entry) => entry.structural.kind === 'continuation_bos') ??
    evaluated[0];

  const sweep = chosen.trap;
  const direction = chosen.direction;
  const structural = chosen.structural;

  if (!structural.valid || structural.level === null || structural.breakIndex === null) {
    const read = emptyRead(
      input,
      structural.kind === 'continuation_bos'
        ? ['The broken level was a continuation of the trend, not a reversal']
        : [structural.reason]
    );
    read.traps = traps;
    read.sweep = sweep;
    read.sweepSide = sweep.side;
    read.structural = structural;
    read.direction = direction;
    read.label =
      structural.kind === 'continuation_bos' ? 'CONTINUATION BOS' : 'NO VALID SETUP';
    read.events = buildMarketEvents({
      candles,
      swings: input.swings,
      traps,
      displacement: null,
      retest: null,
      choch: null,
      breakKind: structural.kind,
      chochFailed: false,
    });
    return read;
  }

  // --- 3. the displacement that carried the break --------------------------
  const displacement = displacementOfBreak(
    candles,
    structural.breakIndex,
    direction,
    input.displacementConfig
  );

  // --- 4. the retest of the broken level -----------------------------------
  const retest = validateRetest(
    candles,
    structural.level,
    direction,
    structural.breakIndex,
    lastIndex,
    input.retestConfig
  );

  // --- 5. the higher timeframes --------------------------------------------
  const mtf = input.frames
    ? validateMtf({ direction, frames: input.frames })
    : null;

  // --- 6. the quality of the setup -----------------------------------------
  const quality = buildQualityScore({
    trap: sweep,
    retest,
    structural,
    displacement,
    higherTimeframe: {
      aligned: mtf?.aligned ?? false,
      conflict: mtf?.conflict ?? false,
      framesReady: mtf?.framesReady ?? 0,
    },
    mandatory: {
      confirmedSweep: sweep.status === 'confirmed_sweep',
      reversalBreak: structural.valid && structural.kind === 'reversal_choch',
      displacementConfirmed: displacement.isDisplacement,
      structureIntact: retest.status !== 'invalidated',
    },
  });

  // --- 7. the entry, the stop and the targets ------------------------------
  const legFrom = structural.level;
  const legTo = structural.breakClose ?? price;
  const zone = retracementZone(legFrom, legTo, direction);
  const entryLow = zone.low;
  const entryHigh = zone.high;
  // The entry is only valid when the price actually retraced into the zone.
  // Until then the setup is waiting, and the planned entry is the middle of
  // the zone - the price of the limit order that would be placed there.
  const inZone = price >= entryLow && price <= entryHigh;
  const entry = inZone ? price : (entryLow + entryHigh) / 2;

  const invalidation =
    direction === 'bullish'
      ? Math.min(structural.level, sweep.level)
      : Math.max(structural.level, sweep.level);
  const buffer = atrValue * config.stopBufferAtr;
  const stopLoss = direction === 'bullish' ? invalidation - buffer : invalidation + buffer;
  const riskDistance = Math.abs(entry - stopLoss);

  const spread = input.spread ?? null;
  const cost = (spread ?? 0) + config.slippage;
  const fee = (entry * config.feePercentPerSide * 2) / 100;
  const totalCost = cost + fee;

  // The reward to risk is measured the way it is measured in the rest of the
  // app: the cost is taken out of the reward and added to the risk, so a
  // wide spread can never look better than it is.
  const netRisk = riskDistance + totalCost;

  // A target has to sit beyond the entry zone and beyond the price, otherwise
  // the market would have to come back into the zone to reach it.
  const reference =
    direction === 'bullish' ? Math.max(entryHigh, price) : Math.min(entryLow, price);

  const pools = nearbyPools(input.swings, reference, atrValue);
  const poolCandidates = direction === 'bullish' ? pools.bsl : pools.ssl;

  // The target is the nearest untouched pool that still pays for the risk of
  // the trade. A pool that sits so close to the entry that the cost eats the
  // reward is not a target, and the setup is refused instead of being traded
  // into a pool that cannot be worth anything.
  let tp1: number | null = null;
  for (const level of poolCandidates) {
    const netReward = Math.max(0, Math.abs(level - entry) - totalCost);
    if (netReward / netRisk >= config.minRiskReward) {
      tp1 = level;
      break;
    }
  }
  if (tp1 === null) tp1 = poolCandidates[0] ?? null;
  const tp2 =
    tp1 === null ? null : (poolCandidates[poolCandidates.indexOf(tp1) + 1] ?? null);

  let riskReward = 0;
  let grossRiskReward = 0;
  if (tp1 !== null && riskDistance > 0) {
    const grossReward = Math.abs(tp1 - entry);
    grossRiskReward = grossReward / riskDistance;
    const netReward = Math.max(0, grossReward - totalCost);
    riskReward = netReward / netRisk;
  }

  // --- 8. the trading decision ---------------------------------------------
  const reasons: string[] = [];
  const pending: string[] = [];
  const warnings: string[] = [...(mtf?.warnings ?? [])];

  if (sweep.status === 'suspected_trap') {
    reasons.push('The reclaim of the level was rejected - the sweep looks like a trap');
  }
  if (!quality.mandatoryMet) {
    reasons.push(...quality.violations);
  }
  if (retest.status === 'invalidated') {
    reasons.push(retest.reason);
  }
  if (lastIndex - structural.breakIndex > config.maxSetupAgeBars) {
    reasons.push('The confirmation is too old to be actionable');
  }
  if (spread !== null && spread > config.maxSpread) {
    reasons.push(`The spread of ${spread.toFixed(2)} is above the maximum`);
  }
  if (tp1 === null) {
    reasons.push('There is no untouched liquidity pool in the trade direction');
  } else if (riskReward < config.minRiskReward) {
    reasons.push(
      `The net reward to risk is ${riskReward.toFixed(2)}:1 and below the ${config.minRiskReward}:1 minimum`
    );
  }
  if (quality.score < config.minScore) {
    reasons.push(
      `The quality score of ${quality.score} is below the ${config.minScore} that a setup needs`
    );
  }
  if (displacement.isDisplacement && displacement.quality < 0.5) {
    warnings.push('The displacement is on the weak side');
  }
  if (!inZone) {
    pending.push('The price has not retraced into the entry zone yet');
  }

  const tradable =
    reasons.length === 0 && quality.mandatoryMet && tp1 !== null && riskDistance > 0;

  const action: ForensicAction = !tradable
    ? 'NO TRADE'
    : pending.length
      ? 'WAIT'
      : direction === 'bullish'
        ? 'BUY'
        : 'SELL';

  // --- 9. the position size ------------------------------------------------
  let positionSize: number | null = null;
  if (tradable && riskDistance > 0) {
    const balance = 10000;
    const riskAmount = (balance * config.riskPercent) / 100;
    positionSize = riskAmount / riskDistance;
  }

  const choch = {
    direction,
    protectedLevel: structural.level,
    chochIndex: structural.breakIndex,
    time: candles[structural.breakIndex].time,
  };

  const events = buildMarketEvents({
    candles,
    swings: input.swings,
    traps,
    displacement,
    retest,
    choch,
    breakKind: structural.kind,
    chochFailed: retest.status === 'invalidated',
  });

  const label: MarketEventLabel = retest.status === 'invalidated'
    ? 'FAILED CHoCH'
    : retest.status === 'rejected'
      ? 'RETEST VALIDATED'
      : direction === 'bullish'
        ? 'BULLISH CHoCH CONFIRMED'
        : 'BEARISH CHoCH CONFIRMED';

  return {
    action,
    direction,
    label,
    events,
    traps,
    sweepSide: sweep.side,
    sweep,
    structural,
    displacement,
    retest,
    mtf,
    quality,
    entry,
    entryLow,
    entryHigh,
    invalidation,
    stopLoss,
    riskDistance,
    tp1,
    tp2,
    riskReward,
    grossRiskReward,
    cost: totalCost,
    positionSize,
    reasons: reasons.length
      ? reasons
      : pending.length
        ? pending
        : ['Every mandatory condition of the setup is met'],
    pending,
    warnings,
    atr: atrValue,
  };
}

/**
 * The displacement of the newest candle, for the interface.
 */
export function latestDisplacement(
  candles: Candle[],
  config?: Partial<DisplacementConfig>
): DisplacementMetrics | null {
  if (!candles.length) return null;
  return measureDisplacement(candles, candles.length - 1, config);
}
