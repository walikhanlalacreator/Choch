import type { Timeframe } from '../../constants';

/**
 * The trading sessions of the crypto market.
 *
 * Bitcoin trades around the clock, so there is no session that restricts the
 * trading. The sessions below are context only: they describe when the
 * liquidity of the other markets is usually at its peak, so a sweep that
 * happens while the New York session is open can be judged differently from
 * one that happens in the middle of the night.
 *
 * Nothing in this module may ever close a market or forbid a trade.
 */

export type CryptoSessionName = 'Asia' | 'London' | 'New York';

export interface CryptoSession {
  name: CryptoSessionName;
  /** the start of the session in UTC hours */
  start: number;
  /** the end of the session in UTC hours */
  end: number;
}

export const CRYPTO_SESSIONS: CryptoSession[] = [
  { name: 'Asia', start: 0, end: 8 },
  { name: 'London', start: 8, end: 13 },
  { name: 'New York', start: 13, end: 21 },
];

export interface SessionContext {
  /** the session the clock is in */
  session: CryptoSessionName;
  /** the overlap of the current session and the next one */
  overlap: CryptoSessionName | null;
  /** true when the session is the busiest one */
  isHighLiquidityWindow: boolean;
  /** true when the market is open, which is always the case for bitcoin */
  marketOpen: boolean;
}

/**
 * The session the clock is in.
 */
export function currentSession(now: Date = new Date()): CryptoSessionName {
  const hour = now.getUTCHours();
  const session = CRYPTO_SESSIONS.find((entry) => hour >= entry.start && hour < entry.end);
  return session?.name ?? 'Asia';
}

/**
 * Describes the session context of the market.
 *
 * The market is always open, so `marketOpen` is always true. The overlap is
 * the window in which two markets trade at the same time, which is usually
 * the window with the deepest liquidity.
 */
export function sessionContext(now: Date = new Date()): SessionContext {
  const hour = now.getUTCHours();
  const session = currentSession(now);
  const current = CRYPTO_SESSIONS.find((entry) => entry.name === session);
  const next = CRYPTO_SESSIONS[(CRYPTO_SESSIONS.indexOf(current!) + 1) % CRYPTO_SESSIONS.length];
  const overlap =
    next && hour >= next.start - 1 && hour < next.end ? next.name : null;
  return {
    session,
    overlap,
    isHighLiquidityWindow: overlap !== null || session === 'New York',
    // The market never closes.
    marketOpen: true,
  };
}

/**
 * The market context of a timeframe.
 *
 * The session is only context, so the result never carries a rule that would
 * forbid a trade.
 */
export function describeMarketContext(
  timeframe: Timeframe,
  now: Date = new Date()
): { timeframe: Timeframe; session: string; note: string } {
  const context = sessionContext(now);
  return {
    timeframe,
    session: context.session,
    note: 'The crypto market trades around the clock - the session is context only',
  };
}
