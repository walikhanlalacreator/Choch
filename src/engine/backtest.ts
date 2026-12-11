import { ChoCHDetector } from './detector';
import { atr } from './atr';
import type { Candle, InvalidReason } from '../types';
import { DEFAULT_CONFIG, type DetectorConfig } from '../constants';

export const VALIDATION_CRITERIA =
  'A confirmed CHoCH counts as follow-through when price reaches at least 1 x ATR(14) beyond ' +
  'the confirming close in the signal direction within the next 20 closed candles, without ' +
  'closing back beyond the broken structural level first. "Not invalidated" counts the ' +
  'events that were never closed back beyond the broken structural level in the same window. ' +
  'These are historical measurements of a rule based detector, not a performance promise.';

export const TRADE_MODEL =
  'Every confirmed CHoCH is traded as a single position entered at the close of the ' +
  'confirming candle. The stop sits at the protected structure level that was broken ' +
  '(the level that invalidates the CHoCH). The target is 2R, where R is the distance ' +
  'between entry and stop. The position is closed when the target or the stop is hit, or ' +
  'after 20 candles at the close. If a candle touches both levels the stop is assumed to ' +
  'be hit first (conservative). Spread and a fixed slippage allowance are deducted from ' +
  'every result in R terms.';

export const SPREAD_ASSUMPTION =
  'Spread uses the live bid/ask spread of the current spot quote when available, otherwise ' +
  '0.30 USD per troy ounce as a conservative default for retail XAU/USD CFDs.';

export const DEFAULT_SPREAD = 0.3;
export const DEFAULT_SLIPPAGE = 0.1;

export type TradeOutcome = 'win' | 'loss' | 'breakeven' | 'open';

export interface Trade {
  id: string;
  direction: 'bullish' | 'bearish';
  entryIndex: number;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  risk: number;
  exitIndex: number | null;
  exitPrice: number | null;
  outcome: TradeOutcome;
  /** result in R, costs included */
  rMultiple: number;
  barsHeld: number;
  regime: string;
}

export interface RegimeBreakdown {
  regime: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  totalR: number;
}

export interface PerformanceSlice {
  label: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  totalR: number;
  averageR: number | null;
  maxDrawdownR: number;
  profitFactor: number | null;
}

export interface BacktestResult {
  timeframe: string;
  bars: number;
  confirmedSweeps: number;
  potentialSweeps: number;
  falseBreakouts: number;
  confirmedChoCH: number;
  bullish: number;
  bearish: number;
  invalidSetups: number;
  invalidByReason: Record<string, number>;
  /** follow-through measurement (NOT a win rate) */
  evaluated: number;
  successful: number;
  notInvalidated: number;
  followThroughRate: number | null;
  criteria: string;
  from: number;
  to: number;

  // trade model results
  trades: Trade[];
  tradeCount: number;
  wins: number;
  losses: number;
  winRate: number | null;
  totalR: number;
  averageR: number | null;
  averageWinR: number | null;
  averageLossR: number | null;
  maxDrawdownR: number;
  profitFactor: number | null;
  expectancyR: number | null;
  spreadUsed: number;
  slippageUsed: number;
  tradeModel: string;
  spreadAssumption: string;

  inSample: PerformanceSlice;
  outOfSample: PerformanceSlice;
  byRegime: RegimeBreakdown[];
}

/** Classifies the market regime around a signal for the breakdown tables. */
function classifyRegime(candles: Candle[], index: number): string {
  const window = candles.slice(Math.max(0, index - 50), index + 1);
  if (window.length < 20) return 'insufficient data';
  const first = window[0];
  const last = window[window.length - 1];
  const change = (last.close - first.close) / first.close;
  const currentAtr = atr(candles, index);
  const atrWindow: number[] = [];
  for (let i = Math.max(0, index - 100); i <= index; i += 10) {
    atrWindow.push(atr(candles, i));
  }
  const atrAverage = atrWindow.length
    ? atrWindow.reduce((sum, value) => sum + value, 0) / atrWindow.length
    : currentAtr;

  const trend = change > 0.0025 ? 'bull trend' : change < -0.0025 ? 'bear trend' : 'sideways';
  const volatility =
    atrAverage > 0 && currentAtr > atrAverage * 1.35
      ? 'high volatility'
      : atrAverage > 0 && currentAtr < atrAverage * 0.75
        ? 'low volatility'
        : 'normal volatility';
  const spike = atrAverage > 0 && currentAtr > atrAverage * 2 ? ' · news-like spike' : '';
  return `${trend} · ${volatility}${spike}`;
}

function performanceSlice(trades: Trade[], label: string): PerformanceSlice {
  const closed = trades.filter((trade) => trade.outcome !== 'open');
  const wins = closed.filter((trade) => trade.outcome === 'win');
  const losses = closed.filter((trade) => trade.outcome === 'loss');
  const totalR = closed.reduce((sum, trade) => sum + trade.rMultiple, 0);

  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const trade of closed) {
    equity += trade.rMultiple;
    if (equity > peak) peak = equity;
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }

  const grossProfit = wins.reduce((sum, trade) => sum + trade.rMultiple, 0);
  const grossLoss = Math.abs(losses.reduce((sum, trade) => sum + trade.rMultiple, 0));

  return {
    label,
    trades: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRate: closed.length ? (wins.length / closed.length) * 100 : null,
    totalR,
    averageR: closed.length ? totalR / closed.length : null,
    maxDrawdownR: maxDrawdown,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : 0,
  };
}

export function runBacktest(
  candles: Candle[],
  timeframe: string,
  options: { spread?: number; slippage?: number; config?: Partial<DetectorConfig> } = {}
): BacktestResult {
  const config = { ...DEFAULT_CONFIG, ...(options.config ?? {}) };
  const detector = ChoCHDetector.replay(candles, config);
  const snapshot = detector.getSnapshot();

  const invalidByReason: Record<string, number> = {};
  for (const invalid of snapshot.invalidSetups) {
    const key = invalid.reason as InvalidReason;
    invalidByReason[key] = (invalidByReason[key] ?? 0) + 1;
  }

  let evaluated = 0;
  let successful = 0;
  let notInvalidated = 0;
  const forwardWindow = 20;

  for (const event of snapshot.chochs) {
    const end = event.chochIndex + forwardWindow;
    if (end >= candles.length) continue;
    evaluated += 1;
    const reference = atr(candles, event.chochIndex);
    const target =
      event.direction === 'bullish'
        ? event.chochClose + reference
        : event.chochClose - reference;

    let hit = false;
    let invalidated = false;
    for (let i = event.chochIndex + 1; i <= end; i++) {
      const candle = candles[i];
      const invalid =
        event.direction === 'bullish'
          ? candle.close < event.protectedLevel
          : candle.close > event.protectedLevel;
      if (invalid) {
        invalidated = true;
        break;
      }
      const reached =
        event.direction === 'bullish' ? candle.high >= target : candle.low <= target;
      if (reached) {
        hit = true;
        break;
      }
    }
    if (hit) successful += 1;
    if (!invalidated) notInvalidated += 1;
  }

  // --- trade model -------------------------------------------------------
  const spread = options.spread ?? DEFAULT_SPREAD;
  const slippage = options.slippage ?? DEFAULT_SLIPPAGE;
  const cost = spread + slippage;

  const trades: Trade[] = [];
  for (const event of snapshot.chochs) {
    const entryIndex = event.chochIndex;
    const entryPrice = event.chochClose;
    const stopPrice = event.protectedLevel;
    const risk = Math.abs(entryPrice - stopPrice);
    if (risk <= 0) continue;

    const targetPrice =
      event.direction === 'bullish' ? entryPrice + 2 * risk : entryPrice - 2 * risk;
    const maxIndex = Math.min(candles.length - 1, entryIndex + forwardWindow);

    let exitIndex: number | null = null;
    let exitPrice: number | null = null;
    let outcome: TradeOutcome = 'open';

    for (let i = entryIndex + 1; i <= maxIndex; i++) {
      const candle = candles[i];
      const hitStop =
        event.direction === 'bullish' ? candle.low <= stopPrice : candle.high >= stopPrice;
      const hitTarget =
        event.direction === 'bullish' ? candle.high >= targetPrice : candle.low <= targetPrice;
      if (hitStop) {
        exitIndex = i;
        exitPrice = stopPrice;
        outcome = 'loss';
        break;
      }
      if (hitTarget) {
        exitIndex = i;
        exitPrice = targetPrice;
        outcome = 'win';
        break;
      }
    }

    if (!exitIndex) {
      const last = candles[maxIndex];
      exitIndex = maxIndex;
      exitPrice = last.close;
      const gross = event.direction === 'bullish' ? exitPrice - entryPrice : entryPrice - exitPrice;
      outcome = Math.abs(gross) < risk * 0.05 ? 'breakeven' : gross > 0 ? 'win' : 'loss';
    }

    const grossR = (event.direction === 'bullish' ? (exitPrice as number) - entryPrice : entryPrice - (exitPrice as number)) / risk;
    const costR = cost / risk;
    const rMultiple = grossR - costR;

    trades.push({
      id: event.id,
      direction: event.direction,
      entryIndex,
      entryPrice,
      stopPrice,
      targetPrice,
      risk,
      exitIndex,
      exitPrice,
      outcome,
      rMultiple,
      barsHeld: (exitIndex as number) - entryIndex,
      regime: classifyRegime(candles, entryIndex),
    });
  }

  const closed = trades.filter((trade) => trade.outcome !== 'open');
  const wins = closed.filter((trade) => trade.outcome === 'win');
  const losses = closed.filter((trade) => trade.outcome === 'loss');
  const totalR = closed.reduce((sum, trade) => sum + trade.rMultiple, 0);
  const grossProfit = wins.reduce((sum, trade) => sum + trade.rMultiple, 0);
  const grossLoss = Math.abs(losses.reduce((sum, trade) => sum + trade.rMultiple, 0));

  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const trade of closed) {
    equity += trade.rMultiple;
    if (equity > peak) peak = equity;
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }

  const splitIndex = Math.floor(closed.length * 0.6);
  const inSample = performanceSlice(closed.slice(0, splitIndex), 'in-sample (first 60%)');
  const outOfSample = performanceSlice(
    closed.slice(splitIndex),
    'out-of-sample (last 40%)'
  );

  const regimeMap = new Map<string, Trade[]>();
  for (const trade of closed) {
    const list = regimeMap.get(trade.regime) ?? [];
    list.push(trade);
    regimeMap.set(trade.regime, list);
  }
  const byRegime: RegimeBreakdown[] = Array.from(regimeMap.entries())
    .map(([regime, list]) => {
      const winsInRegime = list.filter((trade) => trade.outcome === 'win').length;
      const lossesInRegime = list.filter((trade) => trade.outcome === 'loss').length;
      return {
        regime,
        trades: list.length,
        wins: winsInRegime,
        losses: lossesInRegime,
        winRate: list.length ? (winsInRegime / list.length) * 100 : null,
        totalR: list.reduce((sum, trade) => sum + trade.rMultiple, 0),
      };
    })
    .sort((a, b) => b.trades - a.trades);

  return {
    timeframe,
    bars: candles.length,
    confirmedSweeps: snapshot.sweeps.length,
    potentialSweeps: snapshot.potentialSweeps.length,
    falseBreakouts: snapshot.cancelledPotentials,
    confirmedChoCH: snapshot.chochs.length,
    bullish: snapshot.chochs.filter((c) => c.direction === 'bullish').length,
    bearish: snapshot.chochs.filter((c) => c.direction === 'bearish').length,
    invalidSetups: snapshot.invalidSetups.length,
    invalidByReason,
    evaluated,
    successful,
    notInvalidated,
    followThroughRate: evaluated ? (successful / evaluated) * 100 : null,
    criteria: VALIDATION_CRITERIA,
    from: candles.length ? candles[0].time : 0,
    to: candles.length ? candles[candles.length - 1].time : 0,

    trades,
    tradeCount: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRate: closed.length ? (wins.length / closed.length) * 100 : null,
    totalR,
    averageR: closed.length ? totalR / closed.length : null,
    averageWinR: wins.length ? wins.reduce((s, t) => s + t.rMultiple, 0) / wins.length : null,
    averageLossR: losses.length
      ? losses.reduce((s, t) => s + t.rMultiple, 0) / losses.length
      : null,
    maxDrawdownR: maxDrawdown,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : 0,
    expectancyR: closed.length ? totalR / closed.length : null,
    spreadUsed: spread,
    slippageUsed: slippage,
    tradeModel: TRADE_MODEL,
    spreadAssumption: SPREAD_ASSUMPTION,

    inSample,
    outOfSample,
    byRegime,
  };
}
