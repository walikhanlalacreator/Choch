import type { Timeframe } from '../../constants';
import type { Candle, SwingPoint } from '../../types';
import { atr } from '../../engine/atr';
import type {
  ExternalSwing,
  LiquiditySide,
  LiquidityTarget,
  LiquidityTargetKind,
  LiquidityTargetResult,
} from '../../engine/liquidity';

/**
 * The liquidity map of bitcoin.
 *
 * Bitcoin trades around the clock, so the FX session blocks do not exist
 * here. The pools of the market are:
 *
 *  - confirmed swing highs and lows,
 *  - equal highs and equal lows,
 *  - the high and the low of the previous UTC day,
 *  - the high and the low of the previous UTC week,
 *  - the round numbers of the market,
 *  - the external swings of the higher timeframes.
 *
 * Every level is measured in ATR units, so the map of a market that trades at
 * forty thousand dollars is not a map of a market that trades at two thousand
 * dollars with the same numbers.
 */

export interface BtcLiquidityOptions {
  /** current price */
  price: number;
  timeframe: Timeframe;
  /** ATR period used to normalise the distances */
  atrPeriod?: number;
  /** how many candles are examined for the day and week levels */
  lookback?: number;
  /** the round numbers that act as liquidity in this market */
  roundNumbers?: number[];
}

/** The round numbers of the bitcoin market. */
export const BTC_ROUND_NUMBERS = [10000, 5000, 1000];

function utcDayKey(date: Date): string {
  return `${date.getUTCFullYear()}-${date.getUTCMonth() + 1}-${date.getUTCDate()}`;
}

function utcWeekKey(date: Date): string {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNumber = (target.getUTCDay() + 6) % 7;
  target.setUTCDate(target.getUTCDate() - dayNumber + 3);
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
  const firstDayNumber = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNumber + 3);
  const week = 1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * 86400000));
  return `${target.getUTCFullYear()}-W${week}`;
}

/**
 * The completed blocks of a series, newest block first.
 *
 * Bitcoin has no session break, so only the day and the week are used. The
 * blocks are walked backwards from the newest candle, so a history that does
 * not start on a block boundary still works.
 */
function blocksFromNewest(candles: Candle[], keyOf: (date: Date) => string): Candle[][] {
  const blocks: Candle[][] = [];
  let currentKey: string | null = null;
  let current: Candle[] = [];

  for (let i = candles.length - 1; i >= 0; i -= 1) {
    const candle = candles[i];
    const key = keyOf(new Date(candle.time * 1000));
    if (currentKey === null) currentKey = key;
    if (key !== currentKey) {
      blocks.push(current);
      current = [];
      currentKey = key;
    }
    current.push(candle);
  }
  if (current.length) blocks.push(current);
  return blocks;
}

/** The previous completed block. */
function previousBlock(candles: Candle[], keyOf: (date: Date) => string): Candle[] | null {
  const blocks = blocksFromNewest(candles, keyOf);
  return blocks[1]?.length ? blocks[1] : null;
}

/** True when price traded beyond the level after it was formed. */
function tradedThrough(
  candles: Candle[],
  index: number,
  price: number,
  side: LiquiditySide
): number | null {
  for (let i = index + 1; i < candles.length; i += 1) {
    if (side === 'BSL' ? candles[i].high > price : candles[i].low < price) return i;
  }
  return null;
}

function countTouches(candles: Candle[], price: number, side: LiquiditySide): number {
  let touches = 0;
  for (const candle of candles) {
    const hit = side === 'BSL' ? candle.high >= price : candle.low <= price;
    if (hit) touches += 1;
  }
  return touches;
}

/** The size of the leg that produced the swing, in ATR units. */
function swingSignificance(
  swings: SwingPoint[],
  swing: SwingPoint,
  atrValue: number
): number {
  const opposite = swing.type === 'high' ? 'low' : 'high';
  let reference: SwingPoint | null = null;
  for (const candidate of swings) {
    if (candidate.type !== opposite) continue;
    if (candidate.index >= swing.index) continue;
    reference = candidate;
  }
  if (!reference || atrValue <= 0) return 0.5;
  const leg = Math.abs(swing.price - reference.price);
  return Math.min(1, leg / (atrValue * 3));
}

interface Candidate {
  side: LiquiditySide;
  price: number;
  kind: LiquidityTargetKind;
  label: string;
  touches: number;
  significance: number;
  external: boolean;
  lastTouchTime: number;
  timeframe: Timeframe;
}

/**
 * Groups the candidates that sit on the same price.
 *
 * The tolerance is a fraction of the ATR, so the clusters mean the same thing
 * in a market that trades at forty thousand dollars and in one that trades at
 * two thousand dollars.
 */
function cluster(candidates: Candidate[], tolerance: number): LiquidityTarget[] {
  const sorted = candidates.slice().sort((a, b) => a.price - b.price);
  const groups: Candidate[][] = [];

  for (const candidate of sorted) {
    const last = groups[groups.length - 1];
    const reference = last ? last[last.length - 1].price : null;
    if (last && reference !== null && Math.abs(candidate.price - reference) <= tolerance) {
      last.push(candidate);
    } else {
      groups.push([candidate]);
    }
  }

  return groups.map((group, index) => {
    const price = group.reduce((sum, item) => sum + item.price, 0) / group.length;
    const kinds = Array.from(new Set(group.map((item) => item.kind)));
    const labels = Array.from(new Set(group.map((item) => item.label)));
    const touches = Math.max(...group.map((item) => item.touches));
    const external = group.some((item) => item.external);
    const significance = Math.max(...group.map((item) => item.significance));
    const side = group[0].side;
    const primary = group.find((item) => item.kind === kinds[0]) ?? group[0];

    return {
      id: `btc-liq-${side}-${index}-${price.toFixed(2)}`,
      side,
      price,
      kind: kinds[0],
      label: labels.length > 1 ? labels.join(' + ') : primary.label,
      touches,
      sources: kinds.length,
      significance,
      external,
      distance: 0,
      distancePercent: 0,
      score: 0,
      lastTouchTime: Math.max(...group.map((item) => item.lastTouchTime)),
      timeframe: primary.timeframe,
      kinds,
    };
  });
}

/**
 * Ranks a level.
 *
 * The distance only carries a third of the score, because the nearest level
 * is not automatically the most important one.
 */
function scoreTarget(
  target: LiquidityTarget,
  price: number,
  atrValue: number,
  significance: number
): number {
  const reference = Math.max(atrValue * 8, price * 0.01);
  const distanceScore = Math.max(0, 1 - target.distance / reference);
  const touchScore = Math.min(1, target.touches / 4);
  const clusterScore = Math.min(1, (target.sources - 1) / 2);
  const htfScore = target.external ? 1 : 0;

  const raw =
    distanceScore * 30 +
    touchScore * 25 +
    significance * 15 +
    clusterScore * 15 +
    htfScore * 15;

  return Math.max(0, Math.min(100, Math.round(raw)));
}

/**
 * Builds the ranked liquidity pools of the bitcoin market.
 */
export function buildBtcLiquidityTargets(
  candles: Candle[],
  swings: SwingPoint[],
  options: BtcLiquidityOptions,
  externalSwings: ExternalSwing[] = []
): LiquidityTargetResult {
  const { price, timeframe } = options;
  const atrValue = candles.length
    ? atr(candles, candles.length - 1, options.atrPeriod ?? 14)
    : 0;

  // The clusters are measured in ATR units. A fixed number of dollars would
  // mean something completely different in this market.
  const tolerance = Math.max(atrValue * 0.1, price * 0.0005);
  const candidates: Candidate[] = [];
  const consumed: LiquidityTargetResult['consumed'] = [];

  for (const swing of swings) {
    const side: LiquiditySide = swing.type === 'high' ? 'BSL' : 'SSL';
    if (swing.swept) continue;
    const consumedIndex = tradedThrough(candles, swing.index, swing.price, side);
    if (consumedIndex !== null) {
      consumed.push({
        side,
        price: swing.price,
        kind: swing.type === 'high' ? 'swing_high' : 'swing_low',
        label: swing.type === 'high' ? 'Swing high' : 'Swing low',
        consumedIndex,
        swingIndex: swing.index,
      });
      continue;
    }
    candidates.push({
      side,
      price: swing.price,
      kind: swing.type === 'high' ? 'swing_high' : 'swing_low',
      label: swing.type === 'high' ? 'Swing high' : 'Swing low',
      touches: 1,
      significance: swingSignificance(swings, swing, atrValue),
      external: false,
      lastTouchTime: swing.time,
      timeframe,
    });
  }

  // --- equal highs and lows ------------------------------------------------
  for (const side of ['BSL', 'SSL'] as LiquiditySide[]) {
    const type = side === 'BSL' ? 'high' : 'low';
    const prices = swings
      .filter((swing) => swing.type === type && !swing.swept)
      .filter((swing) => tradedThrough(candles, swing.index, swing.price, side) === null)
      .map((swing) => swing.price)
      .sort((a, b) => a - b);

    const groups: number[][] = [];
    for (const value of prices) {
      const last = groups[groups.length - 1];
      if (last && Math.abs(value - last[last.length - 1]) <= tolerance) {
        last.push(value);
      } else {
        groups.push([value]);
      }
    }

    for (const group of groups) {
      if (group.length < 2) continue;
      const level = group.reduce((sum, value) => sum + value, 0) / group.length;
      const matching = swings.filter(
        (swing) =>
          swing.type === type &&
          !swing.swept &&
          Math.abs(swing.price - level) <= tolerance
      );
      candidates.push({
        side,
        price: level,
        kind: side === 'BSL' ? 'equal_highs' : 'equal_lows',
        label: side === 'BSL' ? 'Equal highs' : 'Equal lows',
        touches: group.length,
        significance: 1,
        external: false,
        lastTouchTime: Math.max(...matching.map((swing) => swing.time)),
        timeframe,
      });
    }
  }

  // --- previous day and week levels ----------------------------------------
  const addBlockLevel = (
    block: Candle[] | null,
    side: LiquiditySide,
    kind: LiquidityTargetKind,
    label: string
  ) => {
    if (!block || !block.length) return;
    const high = Math.max(...block.map((candle) => candle.high));
    const low = Math.min(...block.map((candle) => candle.low));
    const level = side === 'BSL' ? high : low;
    const lastIndex = candles.findIndex((candle) => candle.time === block[0].time);
    if (lastIndex >= 0 && tradedThrough(candles, lastIndex, level, side) !== null) return;
    const touches = countTouches(block, level, side);
    candidates.push({
      side,
      price: level,
      kind,
      label,
      touches,
      significance: 0.6,
      external: false,
      lastTouchTime: block[block.length - 1].time,
      timeframe,
    });
  };

  addBlockLevel(previousBlock(candles, utcDayKey), 'BSL', 'day_high', 'Previous day high');
  addBlockLevel(previousBlock(candles, utcDayKey), 'SSL', 'day_low', 'Previous day low');
  addBlockLevel(previousBlock(candles, utcWeekKey), 'BSL', 'week_high', 'Previous week high');
  addBlockLevel(previousBlock(candles, utcWeekKey), 'SSL', 'week_low', 'Previous week low');

  // --- the round numbers of the market -------------------------------------
  const rounds = options.roundNumbers ?? BTC_ROUND_NUMBERS;
  for (const round of rounds) {
    for (const side of ['BSL', 'SSL'] as LiquiditySide[]) {
      const level = side === 'BSL' ? round : round;
      // A round number only acts as liquidity when it sits on the correct
      // side of the price, and when price has not traded through it yet.
      if (side === 'BSL' && level <= price) continue;
      if (side === 'SSL' && level >= price) continue;
      const touched = candles.some((candle) =>
        side === 'BSL' ? candle.high >= level : candle.low <= level
      );
      if (!touched) continue;
      const lastIndex = candles.findIndex((candle) =>
        side === 'BSL' ? candle.high >= level : candle.low <= level
      );
      if (lastIndex < 0) continue;
      if (tradedThrough(candles, lastIndex, level, side) !== null) continue;
      candidates.push({
        side,
        price: level,
        kind: side === 'BSL' ? 'swing_high' : 'swing_low',
        label: `Round number ${round}`,
        touches: countTouches(candles, level, side),
        significance: 0.8,
        external: false,
        lastTouchTime: candles[candles.length - 1].time,
        timeframe,
      });
    }
  }

  // --- external liquidity from the higher timeframes ------------------------
  const externalWindow = candles.slice(-Math.max(60, options.lookback ?? 300));
  for (const { swing, timeframe: sourceTimeframe } of externalSwings) {
    const side: LiquiditySide = swing.type === 'high' ? 'BSL' : 'SSL';
    if (swing.swept) continue;
    const consumed = externalWindow.some((candle) =>
      side === 'BSL' ? candle.high > swing.price : candle.low < swing.price
    );
    if (consumed) continue;
    candidates.push({
      side,
      price: swing.price,
      kind: side === 'BSL' ? 'external_high' : 'external_low',
      label: `${sourceTimeframe} external swing ${swing.type === 'high' ? 'high' : 'low'}`,
      touches: 1,
      significance: 0.9,
      external: true,
      lastTouchTime: swing.time,
      timeframe: sourceTimeframe,
    });
  }

  const targets = cluster(candidates, tolerance);

  for (const target of targets) {
    target.distance = Math.abs(target.price - price);
    target.distancePercent = price ? (target.distance / price) * 100 : 0;
    target.score = scoreTarget(target, price, atrValue, target.significance);
  }

  const bsl = targets
    .filter((target) => target.side === 'BSL' && target.price > price)
    .sort((a, b) => a.distance - b.distance);
  const ssl = targets
    .filter((target) => target.side === 'SSL' && target.price < price)
    .sort((a, b) => a.distance - b.distance);

  const byScore = (a: LiquidityTarget, b: LiquidityTarget) => b.score - a.score;

  return {
    bsl,
    ssl,
    consumed,
    nearestBsl: bsl[0] ?? null,
    nearestSsl: ssl[0] ?? null,
    topBsl: bsl.slice().sort(byScore)[0] ?? null,
    topSsl: ssl.slice().sort(byScore)[0] ?? null,
    atr: atrValue,
  };
}

/**
 * The next liquidity target of a direction.
 *
 * The nearest pool in the trade direction is the next target, and the second
 * nearest pool that is not the same price is the target behind it.
 */
export function pickBtcTradeTargets(
  targets: LiquidityTargetResult,
  direction: 'bullish' | 'bearish'
): { tp1: LiquidityTarget | null; tp2: LiquidityTarget | null } {
  const pool = direction === 'bullish' ? targets.bsl : targets.ssl;
  if (!pool.length) return { tp1: null, tp2: null };
  const tp1 = pool[0];
  const beyond = pool.filter((target) => target.price !== tp1.price);
  const ranked = beyond.slice().sort((a, b) => b.score - a.score);
  return { tp1, tp2: ranked[0] ?? null };
}
