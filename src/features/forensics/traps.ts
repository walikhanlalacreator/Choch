import type { Candle, LiquiditySide, SwingPoint } from '../../types';
import { atr } from '../../engine/atr';

/**
 * Module 1 - trap detection.
 *
 * The engine does not stop at "liquidity was taken". It investigates what
 * happened to the level afterwards:
 *
 *  - a pierce that closes back inside is a reclaim,
 *  - a pierce that holds beyond the level is a breakout, not a sweep,
 *  - a reclaim that is followed by a close beyond the level again is a
 *    suspected trap,
 *  - a suspected trap that is reclaimed again is a trap that was invalidated,
 *  - a sweep whose outcome is not decided yet is only a potential sweep.
 *
 * Every conclusion is drawn from closed candles only, and never from a candle
 * that lies beyond the index the caller asked about, so the reading of a past
 * moment never changes when newer candles arrive.
 */

export type TrapStatus =
  | 'potential_sweep'
  | 'confirmed_sweep'
  | 'suspected_trap'
  | 'trap_invalidated'
  | 'no_valid_event';

export interface TrapEvent {
  id: string;
  side: LiquiditySide;
  /** the liquidity level that was attacked */
  level: number;
  status: TrapStatus;
  /** index of the candle that pierced the level */
  sweepIndex: number;
  /** index of the swing that was attacked */
  swingIndex: number | null;
  /** index of the candle that closed back inside the level */
  reclaimIndex: number | null;
  /** how far price went beyond the level, in price units */
  penetration: number;
  /** the penetration in ATR units */
  penetrationAtr: number;
  /** true when the level was pierced by the wick only */
  wickOnly: boolean;
  /** how many times the same level was attacked inside the attack window */
  attackCount: number;
  /** true when price closed beyond the level and held there */
  accepted: boolean;
  /** true when price closed back inside the level */
  reclaimed: boolean;
  /** index of the candle that invalidated the trap suspicion */
  invalidatedIndex: number | null;
  /** the human readable reason of the classification */
  reason: string;
}

export interface TrapConfig {
  /** how many candles a pierce may wait for a reclaim */
  maxPendingBars: number;
  /** how many candles are examined before a sweep is called a trap */
  trapBars: number;
  /** how many candles a close beyond the level has to hold */
  holdBars: number;
  /** how far apart two attacks on the same level still count as one episode */
  attackWindow: number;
  /** ATR period used to normalise the penetration */
  atrPeriod: number;
}

export const DEFAULT_TRAP_CONFIG: TrapConfig = {
  maxPendingBars: 5,
  trapBars: 10,
  holdBars: 3,
  attackWindow: 10,
  atrPeriod: 14,
};

/** A pierce of a level and everything that happened to it afterwards. */
interface Attack {
  side: LiquiditySide;
  level: number;
  swingId: string;
  /** the index of the swing that was attacked */
  swingIndex: number;
  /** index of the first candle that pierced the level */
  firstPierce: number;
  /** index of the last candle that pierced the level inside the window */
  lastPierce: number;
  /** the deepest penetration of the episode */
  penetration: number;
  /** true when the first piercing candle closed inside the level */
  wickOnly: boolean;
  /** how many candles pierced the level inside the episode */
  pierces: number;
}

function sideOf(swing: SwingPoint): LiquiditySide {
  return swing.type === 'high' ? 'BSL' : 'SSL';
}

/** True when the candle pierced the level of the side. */
function pierces(candle: Candle, side: LiquiditySide, level: number): boolean {
  return side === 'BSL' ? candle.high > level : candle.low < level;
}

/** True when the candle closed back inside the level. */
function closesInside(candle: Candle, side: LiquiditySide, level: number): boolean {
  return side === 'BSL' ? candle.close < level : candle.close > level;
}

/** True when the candle closed beyond the level. */
function closesBeyond(candle: Candle, side: LiquiditySide, level: number): boolean {
  return side === 'BSL' ? candle.close > level : candle.close < level;
}

/**
 * True when the close beyond the level held for the requested number of
 * candles. A single close beyond the level is not acceptance, it is a probe.
 */
function acceptanceHolds(
  candles: Candle[],
  index: number,
  side: LiquiditySide,
  level: number,
  holdBars: number
): boolean {
  let held = 0;
  for (let i = index; i < candles.length && held < holdBars; i += 1) {
    if (closesBeyond(candles[i], side, level)) {
      held += 1;
    } else {
      return false;
    }
  }
  return held >= holdBars;
}

/**
 * True when the close back inside the level held for the requested number of
 * candles. This is the mirror of the acceptance test: it decides whether a
 * reclaim really rejected the level or was only a pause.
 */
function reclaimHolds(
  candles: Candle[],
  index: number,
  side: LiquiditySide,
  level: number,
  holdBars: number
): boolean {
  let held = 0;
  for (let i = index; i < candles.length && held < holdBars; i += 1) {
    if (closesInside(candles[i], side, level)) {
      held += 1;
    } else {
      return false;
    }
  }
  return held >= holdBars;
}

/**
 * Groups the pierces of one level into episodes.
 *
 * Two pierces that are close in time belong to the same attack on the same
 * pool, so they are counted as one episode with several attempts.
 */
function collectAttacks(
  candles: Candle[],
  swing: SwingPoint,
  config: TrapConfig
): Attack[] {
  const side = sideOf(swing);
  const level = swing.price;
  const attacks: Attack[] = [];
  let current: Attack | null = null;

  for (let index = swing.confirmedIndex + 1; index < candles.length; index += 1) {
    const candle = candles[index];
    if (!pierces(candle, side, level)) continue;

    const penetration = side === 'BSL' ? candle.high - level : level - candle.low;

    if (!current || index - current.lastPierce > config.attackWindow) {
      current = {
        side,
        level,
        swingId: swing.id,
        swingIndex: swing.index,
        firstPierce: index,
        lastPierce: index,
        penetration,
        wickOnly: closesInside(candle, side, level),
        pierces: 1,
      };
      attacks.push(current);
      continue;
    }

    current.lastPierce = index;
    current.pierces += 1;
    if (penetration > current.penetration) {
      current.penetration = penetration;
      // The episode counts as a wick only when every piercing candle closed
      // back inside the level.
      current.wickOnly = current.wickOnly && closesInside(candle, side, level);
    }
  }

  return attacks;
}

/**
 * Resolves one episode into a classified event.
 */
function resolveAttack(
  candles: Candle[],
  attack: Attack,
  config: TrapConfig,
  atrValue: number
): TrapEvent {
  const { side, level } = attack;
  const base: TrapEvent = {
    id: `trap-${side}-${level.toFixed(2)}-${attack.firstPierce}`,
    side,
    level,
    status: 'no_valid_event',
    sweepIndex: attack.firstPierce,
    swingIndex: attack.swingIndex,
    reclaimIndex: null,
    penetration: attack.penetration,
    penetrationAtr: atrValue > 0 ? attack.penetration / atrValue : 0,
    wickOnly: attack.wickOnly,
    attackCount: attack.pierces,
    accepted: false,
    reclaimed: false,
    invalidatedIndex: null,
    reason: '',
  };

  // --- 1. does the level get reclaimed? ------------------------------------
  const searchEnd = Math.min(
    candles.length - 1,
    attack.lastPierce + config.maxPendingBars
  );
  let reclaimIndex: number | null = null;
  for (let index = attack.firstPierce; index <= searchEnd; index += 1) {
    if (closesInside(candles[index], side, level)) {
      reclaimIndex = index;
      break;
    }
  }

  if (reclaimIndex === null) {
    // --- 2. no reclaim: the level was taken over --------------------------
    const beyond = candles.findIndex(
      (candle, index) =>
        index >= attack.firstPierce &&
        closesBeyond(candle, side, level) &&
        acceptanceHolds(candles, index, side, level, config.holdBars)
    );
    if (beyond >= 0) {
      return {
        ...base,
        status: 'no_valid_event',
        accepted: true,
        reason:
          'Price closed beyond the level and held there - this was a breakout, not a sweep',
      };
    }
    return {
      ...base,
      status: 'potential_sweep',
      reason: 'The level was pierced but price has not closed back inside it yet',
    };
  }

  const reclaimed: TrapEvent = {
    ...base,
    status: 'confirmed_sweep',
    reclaimIndex,
    reclaimed: true,
    reason: attack.wickOnly
      ? 'The level was pierced by the wick and price closed back inside it'
      : 'Price closed back inside the level after piercing it',
  };

  // --- 3. was the reclaim rejected? ---------------------------------------
  const trapEnd = Math.min(candles.length - 1, reclaimIndex + config.trapBars);
  for (let index = reclaimIndex + 1; index <= trapEnd; index += 1) {
    if (!closesBeyond(candles[index], side, level)) continue;
    if (!acceptanceHolds(candles, index, side, level, config.holdBars)) continue;

    const trap: TrapEvent = {
      ...reclaimed,
      status: 'suspected_trap',
      accepted: true,
      reason:
        'Price reclaimed the level but then closed back beyond it and held - the reclaim looks like a trap',
    };

    // --- 4. was the trap itself invalidated? ------------------------------
    const invalidationEnd = Math.min(
      candles.length - 1,
      index + config.trapBars
    );
    for (let later = index + 1; later <= invalidationEnd; later += 1) {
      if (!closesInside(candles[later], side, level)) continue;
      if (!reclaimHolds(candles, later, side, level, config.holdBars)) continue;
      return {
        ...trap,
        status: 'trap_invalidated',
        invalidatedIndex: later,
        reason:
          'The suspected trap was reclaimed again and held - the trap thesis was invalidated',
      };
    }
    return trap;
  }

  // --- 5. the outcome of the sweep is not decided yet ----------------------
  if (trapEnd < reclaimIndex + config.trapBars) {
    return {
      ...reclaimed,
      status: 'potential_sweep',
      reason:
        'The level was reclaimed, but there are not enough candles yet to decide whether the reclaim held',
    };
  }

  return reclaimed;
}

/**
 * Detects every liquidity event of a series and classifies it.
 *
 * The swings are the only liquidity that is examined, because the levels
 * themselves are the confirmed structure of the market. The result is ordered
 * from the newest event to the oldest one.
 */
export function detectTrapEvents(
  candles: Candle[],
  swings: SwingPoint[],
  config: Partial<TrapConfig> = {}
): TrapEvent[] {
  const settings = { ...DEFAULT_TRAP_CONFIG, ...config };
  const events: TrapEvent[] = [];
  const lastIndex = candles.length - 1;
  if (lastIndex < 0) return events;

  for (const swing of swings) {
    // A swing that is protected is structure, not liquidity.
    if (swing.protected) continue;
    if (swing.confirmedIndex >= lastIndex) continue;
    const atrValue = atr(candles, lastIndex, settings.atrPeriod);
    for (const attack of collectAttacks(candles, swing, settings)) {
      events.push(resolveAttack(candles, attack, settings, atrValue));
    }
  }

  return events.sort((a, b) => b.sweepIndex - a.sweepIndex);
}

/**
 * The newest event of a side.
 */
export function latestTrapEvent(
  events: TrapEvent[],
  side?: LiquiditySide
): TrapEvent | null {
  for (const event of events) {
    if (!side || event.side === side) return event;
  }
  return null;
}
