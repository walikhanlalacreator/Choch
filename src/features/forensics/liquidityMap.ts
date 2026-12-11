import type { Timeframe } from '../../constants';
import type { Candle, LiquiditySide, SwingPoint } from '../../types';
import {
  buildLiquidityTargets,
  type ConsumedLevel,
  type ExternalSwing,
  type LiquidityTarget,
  type LiquidityTargetResult,
} from '../../engine/liquidity';
import { atr } from '../../engine/atr';

/**
 * The liquidity map of the chart.
 *
 * The chart used to draw every historical liquidity level with the same
 * weight, which made the important pools impossible to see. This module
 * classifies every level once, so the chart can draw the two nearest
 * untouched targets of each side prominently and fade everything that is
 * already history.
 *
 * Three axes are used:
 *
 *  - the class of the level
 *      - major external liquidity: the pools of a higher timeframe and the
 *        period levels (session, day, week),
 *      - minor internal liquidity: the swing highs and lows of this series,
 *      - equal highs / equal lows: a cluster of swings on the same price,
 *  - the state of the level
 *      - unswept: price never traded through it,
 *      - swept: price traded through it and came back,
 *      - invalidated: price closed beyond it and held there,
 *  - the emphasis of the level
 *      - primary: the nearest untouched target of its side,
 *      - secondary: another untouched level that still matters,
 *      - faded: consumed, invalidated or too old to matter.
 *
 * The state is always read from the candles. A level is never faded because
 * it looks old, but because the candles say so.
 */

export type LiquidityClass = 'major_external' | 'minor_internal' | 'equal_highs_lows';

export type LiquidityState = 'unswept' | 'swept' | 'invalidated';

export type LiquidityEmphasis = 'primary' | 'secondary' | 'faded';

export interface ClassifiedLiquidity {
  id: string;
  side: LiquiditySide;
  price: number;
  class: LiquidityClass;
  state: LiquidityState;
  label: string;
  /** how many confirmed touches the level carries */
  touches: number;
  /** how many independent sources produced the level */
  sources: number;
  /** the significance of the leg that created the level, 0..1 */
  significance: number;
  /** true when a higher timeframe carries liquidity at this price */
  external: boolean;
  /** the ranking score of the level, 0..100 */
  score: number;
  /** the distance from the current price, in price units */
  distance: number;
  /** the distance from the current price, in percent */
  distancePercent: number;
  /** the index of the candle that formed the level */
  sourceIndex: number | null;
  /** the unix time of the level */
  time: number;
  /** the timeframe the level was derived from */
  timeframe: Timeframe;
  /** how strongly the level is drawn */
  emphasis: LiquidityEmphasis;
  /** the opacity the chart should use */
  opacity: number;
  /** true when the level is the first target of its side */
  firstTarget: boolean;
  /** true when the level is the second target of its side */
  secondTarget: boolean;
}

export interface LiquidityMap {
  /** every level of the map, unswept and historical ones */
  levels: ClassifiedLiquidity[];
  /** the untouched levels above the price */
  bsl: ClassifiedLiquidity[];
  /** the untouched levels below the price */
  ssl: ClassifiedLiquidity[];
  /** the two nearest untouched buy side targets */
  nearestBsl: ClassifiedLiquidity[];
  /** the two nearest untouched sell side targets */
  nearestSsl: ClassifiedLiquidity[];
  /** the levels that were swept and came back */
  swept: ClassifiedLiquidity[];
  /** the levels that were closed beyond and held there */
  invalidated: ClassifiedLiquidity[];
  /** the ATR the distances are measured in */
  atr: number;
}

export interface LiquidityMapInput {
  candles: Candle[];
  price: number;
  timeframe: Timeframe;
  /** the swing highs and lows of the series */
  swings: SwingPoint[];
  /** the swings of the higher timeframes */
  externalSwings?: ExternalSwing[];
  /** how many candles a close beyond the level has to hold to invalidate it */
  holdBars?: number;
  /** how far a level may sit from the price and still be shown */
  maxDistanceAtr?: number;
}

const DEFAULT_HOLD_BARS = 3;
const DEFAULT_MAX_DISTANCE_ATR = 12;

/** The kinds of the engine that carry a major, external pool. */
const MAJOR_KINDS = new Set([
  'external_high',
  'external_low',
  'session_high',
  'session_low',
  'day_high',
  'day_low',
  'week_high',
  'week_low',
]);

function classOf(target: LiquidityTarget): LiquidityClass {
  if (target.kinds.includes('equal_highs') || target.kinds.includes('equal_lows')) {
    return 'equal_highs_lows';
  }
  if (target.external || target.kinds.some((kind) => MAJOR_KINDS.has(kind))) {
    return 'major_external';
  }
  return 'minor_internal';
}

/**
 * Reads the state of a level from the candles that followed it.
 *
 * A close beyond the level that held is an acceptance, so the level is
 * invalidated. A pierce that came back is a sweep, so the level was consumed
 * but still exists as a level.
 */
function stateOfLevel(
  candles: Candle[],
  level: number,
  side: LiquiditySide,
  fromIndex: number,
  holdBars: number
): { state: LiquidityState; index: number | null } {
  for (let index = Math.max(0, fromIndex); index < candles.length; index += 1) {
    const candle = candles[index];
    const beyond = side === 'BSL' ? candle.close > level : candle.close < level;
    const pierced = side === 'BSL' ? candle.high > level : candle.low < level;
    if (!beyond && !pierced) continue;
    if (!beyond) {
      // pierced but closed back inside: the liquidity was taken
      return { state: 'swept', index };
    }
    // closed beyond: does it hold there?
    let held = 0;
    for (let later = index; later < candles.length && held < holdBars; later += 1) {
      const next = candles[later];
      const stillBeyond = side === 'BSL' ? next.close > level : next.close < level;
      if (!stillBeyond) break;
      held += 1;
    }
    if (held >= holdBars) return { state: 'invalidated', index };
    return { state: 'swept', index };
  }
  return { state: 'unswept', index: null };
}

function emphasisFor(
  state: LiquidityState,
  distance: number,
  maxDistance: number,
  isFirst: boolean,
  isSecond: boolean
): { emphasis: LiquidityEmphasis; opacity: number } {
  if (state !== 'unswept') return { emphasis: 'faded', opacity: 0.22 };
  if (isFirst || isSecond) return { emphasis: 'primary', opacity: 0.95 };
  if (distance > maxDistance) return { emphasis: 'faded', opacity: 0.2 };
  return { emphasis: 'secondary', opacity: 0.55 };
}

/**
 * Builds the classified liquidity map of a series.
 */
export function buildLiquidityMap(input: LiquidityMapInput): LiquidityMap {
  const candles = input.candles;
  const price = input.price;
  const timeframe = input.timeframe;
  const holdBars = input.holdBars ?? DEFAULT_HOLD_BARS;
  const atrValue = candles.length ? atr(candles, candles.length - 1, 14) : 0;
  const maxDistance = (input.maxDistanceAtr ?? DEFAULT_MAX_DISTANCE_ATR) * (atrValue || 0);

  const targets: LiquidityTargetResult = buildLiquidityTargets(
    candles,
    input.swings,
    { price, timeframe },
    input.externalSwings ?? []
  );

  const levels: ClassifiedLiquidity[] = [];

  const pushTarget = (target: LiquidityTarget, sourceIndex: number | null) => {
    const state = stateOfLevel(
      candles,
      target.price,
      target.side,
      sourceIndex === null ? 0 : sourceIndex + 1,
      holdBars
    );
    levels.push({
      id: target.id,
      side: target.side,
      price: target.price,
      class: classOf(target),
      state: state.state,
      label: target.label,
      touches: target.touches,
      sources: target.sources,
      significance: target.significance,
      external: target.external,
      score: target.score,
      distance: target.distance,
      distancePercent: target.distancePercent,
      sourceIndex,
      time: target.lastTouchTime,
      timeframe: target.timeframe,
      emphasis: 'secondary',
      opacity: 0.5,
      firstTarget: false,
      secondTarget: false,
    });
  };

  // The untouched pools of the engine.
  for (const target of [...targets.bsl, ...targets.ssl]) {
    const swing = input.swings.find(
      (item) =>
        Math.abs(item.price - target.price) <= Math.max(atrValue * 0.1, price * 0.0005) &&
        (item.type === 'high' ? 'BSL' : 'SSL') === target.side
    );
    pushTarget(target, swing ? swing.index : null);
  }

  // The pools that price already traded through. They stay in the map, but
  // they are faded, so the chart can show that they are history.
  for (const consumed of targets.consumed as ConsumedLevel[]) {
    const state = stateOfLevel(
      candles,
      consumed.price,
      consumed.side,
      consumed.consumedIndex,
      holdBars
    );
    levels.push({
      id: `liq-consumed-${consumed.side}-${consumed.price.toFixed(2)}-${consumed.consumedIndex}`,
      side: consumed.side,
      price: consumed.price,
      class: 'minor_internal',
      state: state.state,
      label: consumed.label,
      touches: 1,
      sources: 1,
      significance: 0.4,
      external: false,
      score: 0,
      distance: Math.abs(consumed.price - price),
      distancePercent: price ? (Math.abs(consumed.price - price) / price) * 100 : 0,
      sourceIndex: consumed.swingIndex,
      time: 0,
      timeframe,
      emphasis: 'faded',
      opacity: 0.22,
      firstTarget: false,
      secondTarget: false,
    });
  }

  // --- the two nearest untouched targets of each side -----------------------
  const unswept = levels.filter((level) => level.state === 'unswept');
  const bsl = unswept
    .filter((level) => level.side === 'BSL' && level.price > price)
    .sort((a, b) => a.distance - b.distance);
  const ssl = unswept
    .filter((level) => level.side === 'SSL' && level.price < price)
    .sort((a, b) => a.distance - b.distance);

  const nearestBsl = bsl.slice(0, 2);
  const nearestSsl = ssl.slice(0, 2);

  for (const level of levels) {
    const isFirst = nearestBsl.some((item) => item.id === level.id) || nearestSsl.some((item) => item.id === level.id);
    const isSecond =
      nearestBsl[1]?.id === level.id || nearestSsl[1]?.id === level.id;
    const styled = emphasisFor(level.state, level.distance, maxDistance, isFirst, isSecond);
    level.emphasis = styled.emphasis;
    level.opacity = styled.opacity;
    level.firstTarget = nearestBsl[0]?.id === level.id || nearestSsl[0]?.id === level.id;
    level.secondTarget = isSecond;
  }

  return {
    levels,
    bsl,
    ssl,
    nearestBsl,
    nearestSsl,
    swept: levels.filter((level) => level.state === 'swept'),
    invalidated: levels.filter((level) => level.state === 'invalidated'),
    atr: atrValue,
  };
}
