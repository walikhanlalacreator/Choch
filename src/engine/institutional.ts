import type { Timeframe } from '../constants';
import type { Candle, ChoCHEvent, LiquiditySweep, SwingPoint } from '../types';
import { atr } from './atr';
import {
  buildLiquidityTargets,
  type LiquidityTarget,
  type LiquidityTargetResult,
} from './liquidity';

/**
 * The institutional read of the market.
 *
 * Five questions are answered from the data that is really available:
 *
 * 1. Where are retail traders trapped?
 * 2. Where is institutional liquidity resting?
 * 3. Where is stop-loss liquidity likely concentrated?
 * 4. Are large participants accumulating or distributing?
 * 5. Where is the next liquidity target likely to be?
 *
 * Everything here is derived from the candles, the confirmed structure and
 * the liquidity map. Nothing is assumed, nothing is invented, and every
 * number carries the price it was measured on. The estimates are estimates:
 * they describe where liquidity is likely to sit, they never promise that a
 * level is reached or that a position pays off.
 */

/** The side of the book that is stuck. */
export type TrappedSide = 'longs' | 'shorts';

/**
 * A cohort of traders that entered at a level and is now stuck with it.
 *
 * A liquidity sweep is the moment a crowd is filled: everybody who sold into
 * the sell-side sweep (or bought into the buy-side sweep) is left with a
 * position the market has moved away from. Their exits sit on the other side
 * of the price, which is exactly where the next pool of liquidity is.
 */
export interface TrappedCohort {
  id: string;
  /** the side that is stuck */
  side: TrappedSide;
  /** the level the crowd bought or sold at */
  entryLevel: number;
  /** the price the sweep reached */
  sweepPrice: number;
  /** unix seconds of the sweep */
  time: number;
  /** how many bars ago the sweep happened */
  barsAgo: number;
  /** true when a CHoCH confirmed after the sweep, so the trap is active */
  confirmed: boolean;
  /** where the trapped crowd has to exit */
  exitTarget: LiquidityTarget | null;
  /** distance from the current price to the exit */
  exitDistance: number | null;
  /** distance from the current price to the entry of the crowd */
  entryDistance: number;
  /** why this cohort is considered trapped */
  reason: string;
}

/**
 * A pool where bigger participants are likely to have resting orders.
 *
 * Resting liquidity sits where the market has not taken it yet: on levels
 * that carry several independent sources, that are visible on a higher
 * timeframe, and that price has not traded through.
 */
export interface RestingPool {
  target: LiquidityTarget;
  /** institutional when a higher timeframe or a major period carries it */
  tier: 'institutional' | 'structural';
  /** 0..100 */
  strength: number;
  /** why this pool is considered resting liquidity */
  reasons: string[];
}

/**
 * A band where stop orders are likely to be concentrated.
 *
 * Stops are placed just beyond an obvious level: above a swing high, below a
 * swing low, around an equal high or low, and around round numbers. Several
 * of those levels that sit close together form one cluster, and the cluster
 * holds more stops than the single levels around it.
 */
export interface StopCluster {
  id: string;
  side: 'BSL' | 'SSL';
  /** the centre of the band */
  price: number;
  /** the lower bound of the band */
  bandLow: number;
  /** the upper bound of the band */
  bandHigh: number;
  /** how many levels form the cluster */
  levels: number;
  /** the confirmed touches of the clustered levels */
  touches: number;
  /** distance from the current price to the centre of the band */
  distance: number;
  /** distance from the current price in percent */
  distancePercent: number;
  /** the share of the stops of this side that sit inside the band, 0..1 */
  concentration: number;
  /** 0..100 */
  strength: number;
  /** the labels of the levels that form the cluster */
  sources: string[];
}

/** What the money flow of the last stretch of the market looks like. */
export type FlowState = 'accumulating' | 'distributing' | 'neutral';

export interface FlowAnalysis {
  state: FlowState;
  /** 0..100 */
  strength: number;
  /** the data the read is based on */
  basis: 'volume' | 'range-proxy';
  /** the price change over the window in percent */
  priceChange: number;
  /** the change of the money flow line over the window */
  flowChange: number;
  /** true when the price and the money flow move apart */
  divergence: boolean;
  /** the share of the traded volume that closed in the upper half of its range */
  upperHalfShare: number;
  /** the evidence behind the verdict */
  evidence: string[];
}

/**
 * The pool the market is most likely drawn to next.
 *
 * The score combines how close the pool is, how significant it is, how many
 * independent sources carry it and whether the direction of the money flow
 * points at that side.
 */
export interface TargetProjection {
  target: LiquidityTarget;
  side: 'BSL' | 'SSL';
  /** 0..100 */
  confidence: number;
  /** why this pool is projected */
  reasons: string[];
  /** the best pool on the other side */
  alternative: { target: LiquidityTarget; confidence: number } | null;
}

export interface InstitutionalInput {
  candles: Candle[];
  swings: SwingPoint[];
  sweeps: LiquiditySweep[];
  chochs: ChoCHEvent[];
  price: number;
  timeframe: Timeframe;
  /** the liquidity map, built when it is not supplied */
  liquidity?: LiquidityTargetResult;
  /** how many candles the money flow read looks at */
  flowWindow?: number;
  /** how many sweeps are examined for trapped cohorts */
  trapWindow?: number;
}

export interface InstitutionalRead {
  price: number;
  timeframe: Timeframe;
  atr: number;
  /** the cohorts that are stuck, newest first */
  trapped: TrappedCohort[];
  /** the pools where liquidity is resting, strongest first */
  resting: RestingPool[];
  /** the bands where stops are concentrated, strongest first */
  stopClusters: StopCluster[];
  /** the money flow read */
  flow: FlowAnalysis;
  /** the pool the market is most likely drawn to */
  projection: TargetProjection | null;
  /** the liquidity map the read was built on */
  liquidity: LiquidityTargetResult;
}

const DEFAULT_FLOW_WINDOW = 60;
const DEFAULT_TRAP_WINDOW = 6;

/** The ATR based buffer that sits between a level and the stops around it. */
function stopBuffer(atrValue: number, price: number): number {
  return Math.max(atrValue * 0.15, price * 0.0004);
}

/** The money flow multiplier of a candle, -1..1. */
function moneyFlowMultiplier(candle: Candle): number {
  const range = candle.high - candle.low;
  if (range <= 0) return 0;
  return ((candle.close - candle.low) - (candle.high - candle.close)) / range;
}

/**
 * The money flow of the last window of the market.
 *
 * The accumulation / distribution line is the cumulative money flow
 * multiplier. When the price rises while the money flow falls, the market is
 * distributing: the move is bought but the flow is leaving. When the price
 * falls while the money flow rises, the market is accumulating.
 *
 * The line is weighted with the traded volume when the feed carries it. When
 * it does not, the weight falls back to the range of the candle, which is a
 * much weaker signal, so the read says so.
 */
export function analyseFlow(candles: Candle[], window = DEFAULT_FLOW_WINDOW): FlowAnalysis {
  if (!candles.length) {
    return {
      state: 'neutral',
      strength: 0,
      basis: 'range-proxy',
      priceChange: 0,
      flowChange: 0,
      divergence: false,
      upperHalfShare: 0.5,
      evidence: ['No candles to analyse.'],
    };
  }

  const start = Math.max(0, candles.length - window);
  const slice = candles.slice(start);
  const hasVolume = slice.some((candle) => Number.isFinite(candle.volume ?? NaN));

  let flowSum = 0;
  let flowWeight = 0;
  let upperHalf = 0;
  let lowerHalf = 0;

  for (const candle of slice) {
    const multiplier = moneyFlowMultiplier(candle);
    const weight = hasVolume
      ? Math.max(0, candle.volume ?? 0)
      : Math.max(candle.high - candle.low, 0);
    flowSum += multiplier * weight;
    flowWeight += weight;
    if (multiplier >= 0) upperHalf += weight;
    else lowerHalf += weight;
  }

  const first = slice[0];
  const last = slice[slice.length - 1];
  const priceChange = first.close ? ((last.close - first.close) / first.close) * 100 : 0;
  const flowChange = flowWeight ? flowSum / flowWeight : 0;
  const upperHalfShare = flowWeight ? upperHalf / flowWeight : 0.5;

  const evidence: string[] = [];
  const priceUp = priceChange > 0.1;
  const priceDown = priceChange < -0.1;
  const flowUp = flowChange > 0.02;
  const flowDown = flowChange < -0.02;

  let state: FlowState = 'neutral';
  let strength = 0;

  if (hasVolume) {
    if (priceUp && flowDown) {
      state = 'distributing';
      strength = Math.min(1, Math.abs(flowChange) * 8) * 100;
      evidence.push(
        `The price is up ${priceChange.toFixed(2)}% while the money flow is ${(
          flowChange * 100
        ).toFixed(1)}% - the advance is not paid for with new buying.`
      );
    } else if (priceDown && flowUp) {
      state = 'accumulating';
      strength = Math.min(1, Math.abs(flowChange) * 8) * 100;
      evidence.push(
        `The price is down ${Math.abs(priceChange).toFixed(2)}% while the money flow is ${(
          flowChange * 100
        ).toFixed(1)}% - supply is being absorbed on the way down.`
      );
    } else if (priceUp && flowUp) {
      state = 'accumulating';
      strength = Math.min(1, Math.abs(flowChange) * 5) * 100;
      evidence.push('Price and money flow rise together - the advance is paid for.');
    } else if (priceDown && flowDown) {
      state = 'distributing';
      strength = Math.min(1, Math.abs(flowChange) * 5) * 100;
      evidence.push('Price and money flow fall together - the decline is paid for.');
    } else {
      state = 'neutral';
      evidence.push('Price and money flow do not diverge, so there is no clear footprint.');
    }
  } else {
    // Without volume the read is much weaker, so it stays conservative.
    if (priceUp && flowDown) {
      state = 'distributing';
      strength = Math.min(1, Math.abs(flowChange) * 4) * 100 * 0.5;
      evidence.push(
        'The feed carries no volume, so the flow is weighted by candle range: the price rose while the range weighted flow fell.'
      );
    } else if (priceDown && flowUp) {
      state = 'accumulating';
      strength = Math.min(1, Math.abs(flowChange) * 4) * 100 * 0.5;
      evidence.push(
        'The feed carries no volume, so the flow is weighted by candle range: the price fell while the range weighted flow rose.'
      );
    } else {
      state = 'neutral';
      evidence.push(
        'The feed carries no volume, so the money flow can only be weighted by candle range.'
      );
    }
  }

  const divergence = (priceUp && flowDown) || (priceDown && flowUp);

  return {
    state,
    strength: Math.round(Math.max(0, Math.min(100, strength))),
    basis: hasVolume ? 'volume' : 'range-proxy',
    priceChange,
    flowChange,
    divergence,
    upperHalfShare,
    evidence,
  };
}

/**
 * The cohorts that are trapped by a liquidity sweep.
 *
 * A sweep takes the liquidity of one side of the book. The crowd that
 * provided it - the shorts who sold the low of a sell-side sweep, the longs
 * who bought the high of a buy-side sweep - is now stuck and has to exit on
 * the other side of the market. That exit is the fuel of the next move.
 */
export function findTrappedCohorts(
  candles: Candle[],
  sweeps: LiquiditySweep[],
  chochs: ChoCHEvent[],
  liquidity: LiquidityTargetResult,
  price: number,
  trapWindow = DEFAULT_TRAP_WINDOW
): TrappedCohort[] {
  const confirmed = sweeps
    .filter((sweep) => sweep.status === 'confirmed')
    .slice(-trapWindow)
    .reverse();

  const cohorts: TrappedCohort[] = [];

  for (const sweep of confirmed) {
    // The crowd that provided the liquidity is the one that got filled.
    const side: TrappedSide = sweep.side === 'SSL' ? 'shorts' : 'longs';
    const choch = chochs.find(
      (event) =>
        event.sweep.id === sweep.id ||
        (event.sweep.side === sweep.side && event.sweep.time === sweep.time)
    );
    const exitTarget =
      side === 'shorts'
        ? liquidity.nearestBsl ?? liquidity.topBsl
        : liquidity.nearestSsl ?? liquidity.topSsl;

    const barsAgo = Math.max(0, candles.length - 1 - sweep.confirmIndex);

    cohorts.push({
      id: `trap-${sweep.id}`,
      side,
      entryLevel: sweep.level,
      sweepPrice: sweep.sweepPrice,
      time: sweep.time,
      barsAgo,
      confirmed: Boolean(choch),
      exitTarget,
      exitDistance: exitTarget ? Math.abs(exitTarget.price - price) : null,
      entryDistance: Math.abs(sweep.level - price),
      reason: choch
        ? `The ${sweep.side} sweep at ${sweep.level.toFixed(2)} was followed by a ${
            choch.direction === 'bullish' ? 'bullish' : 'bearish'
          } CHoCH, so the ${side} that sold or bought into it are still stuck.`
        : `The ${sweep.side} sweep at ${sweep.level.toFixed(2)} closed back inside, so the ${
            side === 'shorts' ? 'shorts who sold the low' : 'longs who bought the high'
          } are left with a position the market moved away from.`,
    });
  }

  return cohorts;
}

/**
 * The pools where bigger participants are likely to have resting orders.
 *
 * A level rests when several independent sources carry it, when a higher
 * timeframe sees the same price, and when price has not traded through it.
 */
export function findRestingPools(liquidity: LiquidityTargetResult): RestingPool[] {
  const pools: RestingPool[] = [];

  for (const target of [...liquidity.bsl, ...liquidity.ssl]) {
    const reasons: string[] = [];
    let tier: 'institutional' | 'structural' = 'structural';

    if (target.external) {
      tier = 'institutional';
      reasons.push(`A higher timeframe carries the same level (${target.timeframe}).`);
    }
    if (target.kinds.includes('week_high') || target.kinds.includes('week_low')) {
      tier = 'institutional';
      reasons.push('The level is a previous week extreme.');
    }
    if (target.kinds.includes('day_high') || target.kinds.includes('day_low')) {
      if (tier === 'structural') tier = 'institutional';
      reasons.push('The level is a previous day extreme.');
    }
    if (target.kinds.includes('equal_highs') || target.kinds.includes('equal_lows')) {
      tier = 'institutional';
      reasons.push(
        `The level was tested ${target.touches} times, so orders are very likely resting there.`
      );
    }
    if (target.kinds.includes('session_high') || target.kinds.includes('session_low')) {
      reasons.push('The level is a previous session extreme.');
    }
    if (target.sources > 1) {
      reasons.push(`${target.sources} independent sources produce this level.`);
    }
    if (!reasons.length) reasons.push(target.label);

    // The strength weighs how many sources carry the pool, how often it was
    // touched, how significant it is and whether a higher timeframe agrees.
    const raw =
      Math.min(1, target.touches / 4) * 30 +
      Math.min(1, (target.sources - 1) / 2) * 25 +
      target.significance * 20 +
      (target.external ? 15 : 0) +
      Math.max(0, 10 - target.distancePercent * 2);

    pools.push({
      target,
      tier,
      strength: Math.round(Math.max(0, Math.min(100, raw))),
      reasons,
    });
  }

  return pools.sort((a, b) => b.strength - a.strength);
}

/**
 * The bands where stop orders are likely to be concentrated.
 *
 * Every unswept level above the price carries stops a little bit above it,
 * every level below carries stops a little bit below it. Levels that sit
 * close to each other are grouped, because that is where the stops pile up.
 */
export function findStopClusters(
  liquidity: LiquidityTargetResult,
  price: number,
  atrValue: number
): StopCluster[] {
  const buffer = stopBuffer(atrValue, price);
  const mergeDistance = Math.max(atrValue * 0.75, price * 0.0015);

  interface Band {
    side: 'BSL' | 'SSL';
    level: number;
    touches: number;
    sources: string[];
  }

  const bands: Band[] = [];
  for (const target of [...liquidity.bsl, ...liquidity.ssl]) {
    bands.push({
      side: target.side,
      level: target.price,
      touches: target.touches,
      sources: [target.label],
    });
  }

  // Round numbers carry stops as well, but they are a weaker signal, so they
  // only ever form a cluster on their own.
  const roundStep = price >= 1000 ? 100 : 50;
  const roundBase = Math.round(price / roundStep) * roundStep;
  for (const offset of [-roundStep, 0, roundStep]) {
    const level = roundBase + offset;
    if (level <= 0) continue;
    if (level > price) bands.push({ side: 'BSL', level, touches: 1, sources: ['Round number'] });
    else bands.push({ side: 'SSL', level, touches: 1, sources: ['Round number'] });
  }

  const clusters: StopCluster[] = [];

  for (const side of ['BSL', 'SSL'] as ('BSL' | 'SSL')[]) {
    const sideBands = bands.filter((band) => band.side === side).sort((a, b) => a.level - b.level);
    const totalMass = sideBands.reduce((sum, band) => sum + Math.max(1, band.touches), 0);

    const groups: Band[][] = [];
    for (const band of sideBands) {
      const last = groups[groups.length - 1];
      const reference = last ? last[last.length - 1].level : null;
      if (last && reference !== null && band.level - reference <= mergeDistance) {
        last.push(band);
        continue;
      }
      groups.push([band]);
    }

    for (const group of groups) {
      const levels = group.length;
      const touches = group.reduce((sum, band) => sum + band.touches, 0);
      const centre = group.reduce((sum, band) => sum + band.level, 0) / levels;
      const bandLow =
        side === 'SSL' ? centre - buffer : Math.min(...group.map((band) => band.level)) - buffer * 0.2;
      const bandHigh =
        side === 'BSL' ? centre + buffer : Math.max(...group.map((band) => band.level)) + buffer * 0.2;
      const mass = group.reduce((sum, band) => sum + Math.max(1, band.touches), 0);
      const concentration = totalMass ? mass / totalMass : 0;

      const sources = Array.from(new Set(group.flatMap((band) => band.sources)));
      const distance = Math.abs(centre - price);

      const raw =
        Math.min(1, concentration * 2.2) * 40 +
        Math.min(1, touches / 6) * 25 +
        Math.min(1, levels / 3) * 20 +
        (group.some((band) => band.sources.includes('Round number')) ? 5 : 0) +
        Math.max(0, 10 - (distance / Math.max(atrValue, price * 0.001)) * 1.5);

      clusters.push({
        id: `stops-${side}-${centre.toFixed(2)}`,
        side,
        price: centre,
        bandLow,
        bandHigh,
        levels,
        touches,
        distance,
        distancePercent: price ? (distance / price) * 100 : 0,
        concentration,
        strength: Math.round(Math.max(0, Math.min(100, raw))),
        sources,
      });
    }
  }

  return clusters.sort((a, b) => b.strength - a.strength);
}

/**
 * The direction the money flow and the trapped crowd point at.
 *
 * -1 means the market is expected to travel down, 1 means up.
 */
function directionalBias(
  flow: FlowAnalysis,
  trapped: TrappedCohort[],
  chochs: ChoCHEvent[]
): { bias: number; reasons: string[] } {
  const reasons: string[] = [];
  let bias = 0;

  if (flow.state === 'accumulating') {
    bias += 0.4;
    reasons.push('The money flow reads as accumulation.');
  } else if (flow.state === 'distributing') {
    bias -= 0.4;
    reasons.push('The money flow reads as distribution.');
  }

  const active = trapped.find((cohort) => cohort.confirmed);
  if (active) {
    if (active.side === 'shorts') {
      bias += 0.35;
      reasons.push('The trapped shorts have to buy back, which pushes the price up.');
    } else {
      bias -= 0.35;
      reasons.push('The trapped longs have to sell, which pushes the price down.');
    }
  }

  const lastChoCH = chochs[chochs.length - 1];
  if (lastChoCH) {
    if (lastChoCH.direction === 'bullish') {
      bias += 0.25;
      reasons.push('The last confirmed CHoCH is bullish.');
    } else {
      bias -= 0.25;
      reasons.push('The last confirmed CHoCH is bearish.');
    }
  }

  return { bias: Math.max(-1, Math.min(1, bias)), reasons };
}

/**
 * The pool the market is most likely drawn to.
 *
 * The score weighs the proximity of the pool, its significance, the number of
 * sources that carry it and the direction the money flow points at. It is a
 * ranking of the liquidity map, not a promise that the price goes there.
 */
export function projectNextTarget(
  liquidity: LiquidityTargetResult,
  price: number,
  atrValue: number,
  flow: FlowAnalysis,
  trapped: TrappedCohort[],
  chochs: ChoCHEvent[]
): TargetProjection | null {
  const { bias, reasons: biasReasons } = directionalBias(flow, trapped, chochs);
  const candidates = [...liquidity.bsl, ...liquidity.ssl];
  if (!candidates.length) return null;

  const reference = Math.max(atrValue * 6, price * 0.008);

  const scored = candidates.map((target) => {
    const reasons: string[] = [];
    const proximity = Math.max(0, 1 - target.distance / reference);
    if (proximity > 0.6) reasons.push('It is the nearest untouched pool on its side.');
    if (target.external) reasons.push(`A higher timeframe carries the level (${target.timeframe}).`);
    if (target.kinds.includes('equal_highs') || target.kinds.includes('equal_lows')) {
      reasons.push(`The level was tested ${target.touches} times.`);
    }
    if (target.kinds.includes('week_high') || target.kinds.includes('week_low')) {
      reasons.push('It is a previous week extreme.');
    }
    if (target.sources > 1) reasons.push(`${target.sources} sources produce it.`);

    const alignment = target.side === 'BSL' ? bias : -bias;
    if (Math.abs(alignment) > 0.3) {
      reasons.push(
        alignment > 0
          ? 'The money flow and the trapped crowd point at this side.'
          : 'The money flow points at the other side, so this pool is the alternative.'
      );
    }

    const raw =
      proximity * 35 +
      target.significance * 20 +
      Math.min(1, (target.sources - 1) / 2) * 15 +
      Math.min(1, target.touches / 4) * 10 +
      (target.external ? 10 : 0) +
      Math.max(0, 10 + alignment * 10);

    return {
      target,
      side: target.side,
      confidence: Math.round(Math.max(0, Math.min(100, raw))),
      reasons: reasons.length ? reasons : biasReasons,
    };
  });

  scored.sort((a, b) => b.confidence - a.confidence);
  const best = scored[0];
  const otherSide = scored.find((entry) => entry.side !== best.side);

  return {
    target: best.target,
    side: best.side,
    confidence: best.confidence,
    reasons: best.reasons,
    alternative: otherSide ? { target: otherSide.target, confidence: otherSide.confidence } : null,
  };
}

/**
 * Builds the whole institutional read of the market.
 */
export function buildInstitutionalRead(input: InstitutionalInput): InstitutionalRead {
  const { candles, swings, sweeps, chochs, price, timeframe } = input;
  const atrValue = candles.length ? atr(candles, candles.length - 1, 14) : 0;

  const liquidity =
    input.liquidity ??
    buildLiquidityTargets(candles, swings, {
      price,
      timeframe,
    });

  const flow = analyseFlow(candles, input.flowWindow ?? DEFAULT_FLOW_WINDOW);
  const trapped = findTrappedCohorts(
    candles,
    sweeps,
    chochs,
    liquidity,
    price,
    input.trapWindow ?? DEFAULT_TRAP_WINDOW
  );
  const resting = findRestingPools(liquidity);
  const stopClusters = findStopClusters(liquidity, price, atrValue);
  const projection = projectNextTarget(liquidity, price, atrValue, flow, trapped, chochs);

  return {
    price,
    timeframe,
    atr: atrValue,
    trapped,
    resting,
    stopClusters,
    flow,
    projection,
    liquidity,
  };
}
