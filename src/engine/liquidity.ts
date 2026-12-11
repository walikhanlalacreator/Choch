import type { Timeframe } from '../constants';
import type { Candle, SwingPoint } from '../types';
import { atr } from './atr';

export type LiquiditySide = 'BSL' | 'SSL';

export type LiquidityTargetKind =
  | 'swing_high'
  | 'swing_low'
  | 'equal_highs'
  | 'equal_lows'
  | 'session_high'
  | 'session_low'
  | 'day_high'
  | 'day_low'
  | 'week_high'
  | 'week_low'
  | 'external_high'
  | 'external_low';

export interface LiquidityTarget {
  id: string;
  side: LiquiditySide;
  price: number;
  kind: LiquidityTargetKind;
  label: string;
  /** confirmed touches of this price level */
  touches: number;
  /** how many independent sources produced this price level */
  sources: number;
  /** how significant the level is, 0..1, from the size of the leg that created it */
  significance: number;
  /** true when a higher timeframe also carries liquidity at this price */
  external: boolean;
  /** distance from the current price in price units */
  distance: number;
  /** distance from the current price in percent */
  distancePercent: number;
  /** ranking score, 0..100 */
  score: number;
  /** unix seconds of the most recent touch */
  lastTouchTime: number;
  /** the timeframe the level was derived from */
  timeframe: Timeframe;
  /** the distinct kinds that produced this level */
  kinds: LiquidityTargetKind[];
}

export interface LiquidityTargetOptions {
  /** current price, used for distance and for splitting BSL from SSL */
  price: number;
  timeframe: Timeframe;
  /** ATR period used to normalise distances */
  atrPeriod?: number;
  /** how many candles are examined for session / day / week levels */
  lookback?: number;
}

export interface ExternalSwing {
  swing: SwingPoint;
  timeframe: Timeframe;
}

export interface ConsumedLevel {
  side: LiquiditySide;
  price: number;
  kind: LiquidityTargetKind;
  label: string;
  /** the index of the candle that traded through the level */
  consumedIndex: number;
  /** the index of the swing that carried the level */
  swingIndex: number;
}

export interface LiquidityTargetResult {
  bsl: LiquidityTarget[];
  ssl: LiquidityTarget[];
  /** the levels that price already traded through */
  consumed: ConsumedLevel[];
  /** the closest valid buy-side liquidity above the price */
  nearestBsl: LiquidityTarget | null;
  /** the closest valid sell-side liquidity below the price */
  nearestSsl: LiquidityTarget | null;
  /** the highest ranked buy-side level (not necessarily the closest) */
  topBsl: LiquidityTarget | null;
  /** the highest ranked sell-side level (not necessarily the closest) */
  topSsl: LiquidityTarget | null;
  atr: number;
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

/** UTC session blocks used for the previous session high / low. */
const SESSIONS: { name: string; start: number; end: number }[] = [
  { name: 'Asian', start: 0, end: 8 },
  { name: 'London', start: 8, end: 13 },
  { name: 'New York', start: 13, end: 21 },
  { name: 'Late', start: 21, end: 24 },
];

function sessionOf(date: Date): { key: string; name: string } {
  const hour = date.getUTCHours();
  const session = SESSIONS.find((s) => hour >= s.start && hour < s.end) ?? SESSIONS[0];
  return {
    key: `${date.getUTCFullYear()}-${date.getUTCMonth() + 1}-${date.getUTCDate()}-${session.name}`,
    name: session.name,
  };
}

function dayOf(date: Date): string {
  return `${date.getUTCFullYear()}-${date.getUTCMonth() + 1}-${date.getUTCDate()}`;
}

function weekOf(date: Date): string {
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
 * The consecutive blocks of candles, newest block first.
 *
 * Walking backwards from the newest candle and splitting whenever the block
 * key changes gives the completed blocks without any calendar maths and
 * without assuming that the history starts on a block boundary.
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

/**
 * The previous completed block.
 *
 * Block 0 is the block the newest candle belongs to (still running), so block 1
 * is the last completed one.
 */
function previousBlock(candles: Candle[], keyOf: (date: Date) => string): Candle[] | null {
  const blocks = blocksFromNewest(candles, keyOf);
  return blocks[1]?.length ? blocks[1] : null;
}

function previousSessionBlock(candles: Candle[]): Candle[] | null {
  const blocks = blocksFromNewest(candles, (date) => sessionOf(date).key);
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
      id: `liq-${side}-${index}-${price.toFixed(2)}`,
      side,
      price,
      kind: kinds[0],
      label: labels.length > 1 ? labels.join(' + ') : primary.label,
      touches,
      // the number of independent kinds of liquidity that produced the level.
      // A cluster of two equal highs is one source of liquidity, not two, so
      // the distinct kinds are counted instead of the raw candidates.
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

function scoreTarget(
  target: LiquidityTarget,
  price: number,
  atrValue: number,
  significance: number
): number {
  // Distance: a level that sits far away is less likely to be reached first,
  // but the nearest level is not automatically the most important one, so the
  // distance only carries a third of the score.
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
 * Builds the ranked list of liquidity pools above and below the current price.
 *
 * Sources: confirmed swing highs and lows, equal highs and lows (clusters of
 * swings on the same price), the previous session high / low, the previous day
 * high / low, the previous week high / low and external liquidity taken from
 * the higher timeframes.
 *
 * A level that price already traded through is not a target any more, so it is
 * dropped. A level that was wicked but closed back is also dropped: that
 * liquidity has already been harvested.
 */
export function buildLiquidityTargets(
  candles: Candle[],
  swings: SwingPoint[],
  options: LiquidityTargetOptions,
  externalSwings: ExternalSwing[] = []
): LiquidityTargetResult {
  const { price, timeframe } = options;
  const atrValue = candles.length
    ? atr(candles, candles.length - 1, options.atrPeriod ?? 14)
    : 0;
  const tolerance = Math.max(0.15, atrValue * 0.1);
  const candidates: Candidate[] = [];
  const consumed: ConsumedLevel[] = [];

  // --- swing highs and lows ------------------------------------------------
  for (const swing of swings) {
    const side: LiquiditySide = swing.type === 'high' ? 'BSL' : 'SSL';
    if (swing.swept) continue;
    const consumedIndex = tradedThrough(candles, swing.index, swing.price, side);
    if (consumedIndex !== null) {
      // The pool was harvested, so it is not a target any more. It is kept in
      // the consumed list so the setup engine can tell that the move already
      // reached the liquidity it was aiming for.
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
  // Swings that sit on (almost) the same price form an equal pool. The pool
  // is a single target with a touch count.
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

  // --- previous session, day and week levels --------------------------------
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

  addBlockLevel(
    previousSessionBlock(candles),
    'BSL',
    'session_high',
    'Previous session high'
  );
  addBlockLevel(
    previousSessionBlock(candles),
    'SSL',
    'session_low',
    'Previous session low'
  );
  addBlockLevel(previousBlock(candles, dayOf), 'BSL', 'day_high', 'Previous day high');
  addBlockLevel(previousBlock(candles, dayOf), 'SSL', 'day_low', 'Previous day low');
  addBlockLevel(previousBlock(candles, weekOf), 'BSL', 'week_high', 'Previous week high');
  addBlockLevel(previousBlock(candles, weekOf), 'SSL', 'week_low', 'Previous week low');

  // --- external liquidity from the higher timeframes ------------------------
  const externalWindow = candles.slice(-Math.max(60, options.lookback ?? 300));
  for (const { swing, timeframe: sourceTimeframe } of externalSwings) {
    const side: LiquiditySide = swing.type === 'high' ? 'BSL' : 'SSL';
    if (swing.swept) continue;
    // The level is only external liquidity while this series has not traded
    // through it either.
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

  // --- cluster, measure and rank --------------------------------------------
  const targets = cluster(candidates, tolerance);

  for (const target of targets) {
    target.distance = Math.abs(target.price - price);
    target.distancePercent = price ? (target.distance / price) * 100 : 0;
    target.score = scoreTarget(target, price, atrValue, target.significance);
  }

  // A target must sit on the correct side of the current price.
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
 * Picks the trade targets for a direction.
 *
 * TP1 is the closest valid pool in the trade direction, TP2 is the next
 * significant pool beyond it. The closest pool is not assumed to be reached
 * first - the ranking decides which pool is significant, the distance decides
 * which one is TP1.
 */
export function pickTradeTargets(
  targets: LiquidityTargetResult,
  direction: 'bullish' | 'bearish'
): { tp1: LiquidityTarget | null; tp2: LiquidityTarget | null } {
  const pool = direction === 'bullish' ? targets.bsl : targets.ssl;
  if (!pool.length) return { tp1: null, tp2: null };

  const tp1 = pool[0];
  const beyond = pool.filter((target) => target.price !== tp1.price);
  const ranked = beyond.slice().sort((a, b) => b.score - a.score);
  const tp2 = ranked[0] ?? null;
  return { tp1, tp2 };
}
