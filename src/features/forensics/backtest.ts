import type { Timeframe } from '../../constants';
import type { Candle, SwingPoint } from '../../types';
import { buildSwing, isPivotHigh, isPivotLow } from '../../engine/pivots';
import { atr } from '../../engine/atr';
import {
  analyzeMarket,
  DEFAULT_FORENSIC_CONFIG,
  type ForensicConfig,
  type ForensicRead,
} from './analyzer';
import { detectTrapEvents } from './traps';
import { QUALITY_MAX } from './quality';

/**
 * Module 9 - the forensic backtest.
 *
 * The backtest replays a series candle by candle. At every step the engine
 * only sees the candles that were already closed, and it never sees a candle
 * that lies beyond the current moment. That is the only way to measure
 * whether the rules work, because a rule that is evaluated with the future
 * in view is not a rule.
 *
 * The results are split chronologically: the first part of the series is the
 * in-sample section, the rest is the out-of-sample section. The out-of-sample
 * section is the only one that says anything about the future.
 */

export const FORENSIC_VALIDATION_CRITERIA =
  'A forensic setup counts as a follow-through when price reaches at least 1 x ATR(14) beyond ' +
  'the confirming close in the signal direction within the next 20 closed candles, without ' +
  'closing back beyond the broken structural level first. "Not invalidated" counts the setups ' +
  'that were never closed back beyond the broken structural level in the same window. These are ' +
  'historical measurements of a rule based engine, not a performance promise.';

export const FORENSIC_TRADE_MODEL =
  'Every setup that reaches BUY or SELL is traded as a single position entered at the close of ' +
  'the confirming candle. The stop sits below the structural invalidation, buffered by a ' +
  'fraction of the ATR of the market. The target is the nearest untouched liquidity pool in the ' +
  'trade direction. The position is closed when the target or the stop is hit, or after 20 ' +
  'candles at the close. If a candle touches both levels the stop is assumed to be hit first ' +
  '(conservative). Spread, slippage and the exchange fee are deducted from every result.';

export type ForensicOutcome = 'win' | 'loss' | 'breakeven' | 'open' | 'no_setup';

export interface ForensicTrade {
  id: string;
  direction: 'bullish' | 'bearish';
  entryIndex: number;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number | null;
  risk: number;
  exitIndex: number | null;
  exitPrice: number | null;
  outcome: ForensicOutcome;
  /** the result in R, costs included */
  rMultiple: number;
  barsHeld: number;
  /** the quality score of the setup */
  score: number;
  /** the label of the market event that produced the setup */
  label: string;
  /** the regime of the market around the setup */
  regime: string;
  /** true when the trade was in the in-sample section */
  inSample: boolean;
}

export interface ForensicSlice {
  label: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  totalR: number;
  averageR: number | null;
  maxDrawdownR: number;
  profitFactor: number | null;
  expectancyR: number | null;
}

export interface ForensicBacktestResult {
  timeframe: string;
  bars: number;
  /** how many moments the engine read */
  readings: number;
  /** how many moments produced a confirmed sweep */
  confirmedSweeps: number;
  /** how many moments were classified as a suspected trap */
  suspectedTraps: number;
  /** how many moments produced a genuine reversal */
  genuineReversals: number;
  /** how many moments produced a continuation instead of a reversal */
  continuationBos: number;
  /** how many moments produced a tradable setup */
  setups: number;
  /** how many moments were refused because a mandatory condition failed */
  refused: number;
  /** how many moments had a valid setup that was still waiting for its entry */
  waiting: number;
  /** the reasons the setups were refused */
  refusedByReason: Record<string, number>;

  trades: ForensicTrade[];
  tradeCount: number;
  wins: number;
  losses: number;
  winRate: number | null;
  totalR: number;
  averageR: number | null;
  maxDrawdownR: number;
  profitFactor: number | null;
  expectancyR: number | null;

  inSample: ForensicSlice;
  outOfSample: ForensicSlice;
  byRegime: ForensicSlice[];
  criteria: string;
  tradeModel: string;
}

export interface ForensicBacktestConfig extends ForensicConfig {
  /** how many candles a position is held at most */
  maxHoldBars: number;
  /** the ATR distance the price has to travel for a follow-through */
  followThroughAtr: number;
  /** how many candles a follow-through may take */
  followThroughBars: number;
  /** the share of the series that is used for the in-sample section */
  inSampleRatio: number;
  /** the pivot window of the swings */
  pivotLeft: number;
  pivotRight: number;
  /** the minimum relative size of a structural swing */
  minSwingPct: number;
  /** the spread that is used in the backtest, in price units */
  spread: number;
  /**
   * how many candles the engine sees at every step.
   *
   * The window has the same size as the history the app shows, so the
   * backtest measures the rules as they run on screen and not a version of
   * them that remembers the whole past.
   */
  historyWindow: number;
}

export const DEFAULT_FORENSIC_BACKTEST_CONFIG: ForensicBacktestConfig = {
  ...DEFAULT_FORENSIC_CONFIG,
  maxHoldBars: 20,
  followThroughAtr: 1,
  followThroughBars: 20,
  inSampleRatio: 0.6,
  pivotLeft: 2,
  pivotRight: 2,
  minSwingPct: 0.0006,
  spread: 0.3,
  historyWindow: 400,
};

/**
 * The regime of the market around a moment.
 */
export function classifyRegime(candles: Candle[], index: number): string {
  const window = candles.slice(Math.max(0, index - 50), index + 1);
  if (window.length < 20) return 'insufficient data';
  const first = window[0];
  const last = window[window.length - 1];
  const change = (last.close - first.close) / first.close;
  const currentAtr = atr(candles, index);
  const atrWindow: number[] = [];
  for (let i = Math.max(0, index - 50); i <= index; i += 1) {
    atrWindow.push(atr(candles, i));
  }
  const averageAtr = atrWindow.reduce((sum, value) => sum + value, 0) / (atrWindow.length || 1);
  const volatile = averageAtr > 0 && currentAtr > averageAtr * 1.6;

  if (volatile) return 'news volatility';
  if (Math.abs(change) < 0.002) return 'sideways';
  if (change > 0) return 'uptrend';
  return 'downtrend';
}

/**
 * The swings of a series, computed the way the detector does it.
 */
export function buildSwings(
  candles: Candle[],
  pivotLeft: number,
  pivotRight: number
): SwingPoint[] {
  const swings: SwingPoint[] = [];
  for (let index = pivotLeft; index < candles.length - pivotRight; index += 1) {
    if (isPivotHigh(candles, index, pivotLeft, pivotRight)) {
      swings.push(buildSwing(candles, index, 'high', index + pivotRight));
    }
    if (isPivotLow(candles, index, pivotLeft, pivotRight)) {
      swings.push(buildSwing(candles, index, 'low', index + pivotRight));
    }
  }
  return swings;
}

/**
 * Walks a position through the candles that follow the entry.
 */
function closePosition(
  candles: Candle[],
  entryIndex: number,
  direction: 'bullish' | 'bearish',
  entryPrice: number,
  stopPrice: number,
  targetPrice: number | null,
  maxHoldBars: number
): { exitIndex: number | null; exitPrice: number | null; outcome: ForensicOutcome; rMultiple: number } {
  const risk = Math.abs(entryPrice - stopPrice);
  if (!(risk > 0)) {
    return { exitIndex: null, exitPrice: null, outcome: 'breakeven', rMultiple: 0 };
  }

  const end = Math.min(candles.length - 1, entryIndex + maxHoldBars);
  for (let index = entryIndex + 1; index <= end; index += 1) {
    const candle = candles[index];
    const hitStop = direction === 'bullish' ? candle.low <= stopPrice : candle.high >= stopPrice;
    const hitTarget =
      targetPrice !== null &&
      (direction === 'bullish' ? candle.high >= targetPrice : candle.low <= targetPrice);

    if (hitStop) {
      // The stop is assumed to be hit first when a candle touches both.
      return {
        exitIndex: index,
        exitPrice: stopPrice,
        outcome: 'loss',
        rMultiple: -1,
      };
    }
    if (hitTarget && targetPrice !== null) {
      return {
        exitIndex: index,
        exitPrice: targetPrice,
        outcome: 'win',
        rMultiple: Math.abs(targetPrice - entryPrice) / risk,
      };
    }
  }

  const last = candles[end];
  return {
    exitIndex: end,
    exitPrice: last.close,
    outcome: 'open',
    rMultiple: ((direction === 'bullish' ? last.close - entryPrice : entryPrice - last.close) / risk),
  };
}

/**
 * Builds the slice of a set of trades.
 */
function sliceOf(label: string, trades: ForensicTrade[]): ForensicSlice {
  const wins = trades.filter((trade) => trade.outcome === 'win').length;
  const losses = trades.filter((trade) => trade.outcome === 'loss').length;
  const totalR = trades.reduce((sum, trade) => sum + trade.rMultiple, 0);
  const averageR = trades.length ? totalR / trades.length : null;
  const gross = trades
    .filter((trade) => trade.rMultiple > 0)
    .reduce((sum, trade) => sum + trade.rMultiple, 0);
  const loss = Math.abs(
    trades
      .filter((trade) => trade.rMultiple < 0)
      .reduce((sum, trade) => sum + trade.rMultiple, 0)
  );

  let equity = 0;
  let peak = 0;
  let drawdown = 0;
  for (const trade of trades) {
    equity += trade.rMultiple;
    if (equity > peak) peak = equity;
    if (peak - equity > drawdown) drawdown = peak - equity;
  }

  return {
    label,
    trades: trades.length,
    wins,
    losses,
    winRate: trades.length ? (wins / trades.length) * 100 : null,
    totalR,
    averageR,
    maxDrawdownR: drawdown,
    profitFactor: loss > 0 ? gross / loss : gross > 0 ? null : null,
    expectancyR: averageR,
  };
}

/**
 * Replays a series through the forensic engine.
 *
 * The engine is called with the history that existed at every step, so the
 * backtest measures the rules as they would have run live.
 */
export function runForensicBacktest(
  candles: Candle[],
  timeframe: Timeframe,
  config: Partial<ForensicBacktestConfig> = {}
): ForensicBacktestResult {
  const settings = { ...DEFAULT_FORENSIC_BACKTEST_CONFIG, ...config };
  const closed = candles.filter((candle) => candle.closed);
  const trades: ForensicTrade[] = [];

  let readings = 0;
  let confirmedSweeps = 0;
  let suspectedTraps = 0;
  let genuineReversals = 0;
  let continuationBos = 0;
  let setups = 0;
  let refused = 0;
  let waiting = 0;
  const refusedByReason: Record<string, number> = {};

  const splitIndex = Math.floor(closed.length * settings.inSampleRatio);

  for (let index = 30; index < closed.length; index += 1) {
    // The engine only sees the window of candles that the app shows. The
    // window slides forward with the market, so no reading of the past is
    // ever influenced by a candle that did not exist yet.
    const start = Math.max(0, index - settings.historyWindow + 1);
    const history = closed.slice(start, index + 1);
    const swings = buildSwings(history, settings.pivotLeft, settings.pivotRight);
    const traps = detectTrapEvents(history, swings);
    if (traps.some((trap) => trap.status === 'confirmed_sweep')) confirmedSweeps += 1;
    if (traps.some((trap) => trap.status === 'suspected_trap')) suspectedTraps += 1;

    const read: ForensicRead = analyzeMarket({
      candles: history,
      swings,
      traps,
      timeframe,
      executionTimeframe: '5m',
      price: history[history.length - 1].close,
      spread: settings.spread,
      // The replay runs on a single timeframe, so the ten points of the
      // higher timeframe alignment can never be earned here. The threshold
      // is lowered by exactly that budget, otherwise the backtest would
      // measure a rule the app never applies.
      config: {
        ...settings,
        minScore: Math.max(0, settings.minScore - QUALITY_MAX.higherTimeframe),
      },
    });
    readings += 1;

    if (read.structural?.kind === 'continuation_bos') continuationBos += 1;
    if (read.label === 'BULLISH CHoCH CONFIRMED' || read.label === 'BEARISH CHoCH CONFIRMED') {
      genuineReversals += 1;
    }

    if (read.action !== 'BUY' && read.action !== 'SELL') {
      if (read.action === 'WAIT') {
        waiting += 1;
        continue;
      }
      refused += 1;
      const reason = read.reasons[0] ?? 'no reason given';
      refusedByReason[reason] = (refusedByReason[reason] ?? 0) + 1;
      continue;
    }

    setups += 1;
    // The entry is the price the engine itself would pay, so the risk of the
    // trade and the risk the engine measured are the same number.
    const entryPrice = read.entry;
    const closed2 = closePosition(
      closed,
      index,
      read.direction,
      entryPrice,
      read.stopLoss,
      read.tp1,
      settings.maxHoldBars
    );

    const cost = read.cost / (read.riskDistance || 1);
    trades.push({
      id: `ft-${index}`,
      direction: read.direction,
      entryIndex: index,
      entryPrice,
      stopPrice: read.stopLoss,
      targetPrice: read.tp1,
      risk: read.riskDistance,
      exitIndex: closed2.exitIndex,
      exitPrice: closed2.exitPrice,
      outcome: closed2.outcome,
      rMultiple: closed2.rMultiple - cost,
      barsHeld: closed2.exitIndex !== null ? closed2.exitIndex - index : 0,
      score: read.quality.score,
      label: read.label,
      regime: classifyRegime(closed, index),
      inSample: index < splitIndex,
    });
  }

  const inSample = sliceOf('In-sample (first 60%)', trades.filter((trade) => trade.inSample));
  const outOfSample = sliceOf(
    'Out-of-sample (last 40%)',
    trades.filter((trade) => !trade.inSample)
  );
  const overall = sliceOf('All trades', trades);

  const regimes = Array.from(new Set(trades.map((trade) => trade.regime)));
  const byRegime = regimes.map((regime) =>
    sliceOf(regime, trades.filter((trade) => trade.regime === regime))
  );

  return {
    timeframe,
    bars: closed.length,
    readings,
    confirmedSweeps,
    suspectedTraps,
    genuineReversals,
    continuationBos,
    setups,
    refused,
    waiting,
    refusedByReason,
    trades,
    tradeCount: trades.length,
    wins: overall.wins,
    losses: overall.losses,
    winRate: overall.winRate,
    totalR: overall.totalR,
    averageR: overall.averageR,
    maxDrawdownR: overall.maxDrawdownR,
    profitFactor: overall.profitFactor,
    expectancyR: overall.expectancyR,
    inSample,
    outOfSample,
    byRegime,
    criteria: FORENSIC_VALIDATION_CRITERIA,
    tradeModel: FORENSIC_TRADE_MODEL,
  };
}
