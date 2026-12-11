import { ChoCHDetector } from './detector';
import { atr } from './atr';
import { DEFAULT_SETUP_CONFIG, evaluateSetup, type SetupConfig } from './setupSignal';
import { DEFAULT_CONFIG, type DetectorConfig, type Timeframe } from '../constants';
import type { Candle, EngineSnapshot } from '../types';
import { buildMtfState } from './mtf';
import { findFairValueGaps } from './fvg';

export const SETUP_TRADE_MODEL =
  'The engine is replayed bar by bar, exactly as it runs live. On every closed ' +
  'candle the setup is evaluated with the data that existed at that moment: the ' +
  'confirmed sweep, the CHoCH, the liquidity map, the fair value gaps and the ' +
  'higher timeframe structure. The entry is taken on the bar where the setup ' +
  'turns into a BUY or a SELL, at the worst price of the entry zone that the bar ' +
  'actually traded through. The stop sits beyond the structural invalidation level ' +
  'of the setup, the first target is the nearest untouched liquidity pool in the ' +
  'trade direction. Spread and slippage are charged on the entry and on the exit. ' +
  'If a bar touches both the stop and the target the stop is assumed to be hit ' +
  'first. A setup is traded at most once.';

export const SETUP_SPREAD_ASSUMPTION =
  'The spread of the live quote is used when it is available. The backtest runs on ' +
  'a single historical series, so the spread of the current quote is applied to ' +
  'every trade, together with a fixed slippage allowance per side.';

export const DEFAULT_SETUP_SLIPPAGE = 0.1;

export interface SetupTrade {
  id: string;
  direction: 'bullish' | 'bearish';
  /** the bar the CHoCH was confirmed on */
  signalIndex: number;
  /** the bar the entry was taken on */
  entryIndex: number | null;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  risk: number;
  reward: number;
  riskReward: number;
  exitIndex: number | null;
  exitPrice: number | null;
  outcome: 'win' | 'loss' | 'breakeven' | 'no_entry';
  /** result in R, costs included */
  rMultiple: number;
  score: number;
  regime: string;
}

export interface SetupPerformanceSlice {
  label: string;
  trades: number;
  wins: number;
  losses: number;
  breakevens: number;
  winRate: number | null;
  totalR: number;
  averageR: number | null;
  maxDrawdownR: number;
  profitFactor: number | null;
}

export interface SetupBacktestResult {
  timeframe: string;
  bars: number;
  /** every confirmed CHoCH in the series */
  confirmedChoCH: number;
  /** the distinct setups that produced a tradeable signal at some point */
  evaluatedSetups: number;
  /** the bars on which the engine produced a BUY or a SELL */
  signalBars: number;
  /** the setups that were rejected before a trade could be considered */
  rejected: Record<string, number>;
  trades: SetupTrade[];
  tradeCount: number;
  wins: number;
  losses: number;
  breakevens: number;
  noEntry: number;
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
  inSample: SetupPerformanceSlice;
  outOfSample: SetupPerformanceSlice;
  byRegime: { regime: string; trades: number; wins: number; winRate: number | null; totalR: number }[];
}

function classifyRegime(candles: Candle[], index: number): string {
  const window = candles.slice(Math.max(0, index - 50), index + 1);
  if (window.length < 20) return 'insufficient data';
  const change = (window[window.length - 1].close - window[0].close) / window[0].close;
  const current = atr(candles, index);
  let sum = 0;
  let count = 0;
  for (let i = Math.max(0, index - 100); i <= index; i += 10) {
    sum += atr(candles, i);
    count += 1;
  }
  const baseline = count ? sum / count : current;
  const trend = change > 0.0025 ? 'bull trend' : change < -0.0025 ? 'bear trend' : 'sideways';
  const volatility =
    baseline > 0 && current > baseline * 1.35
      ? 'high volatility'
      : baseline > 0 && current < baseline * 0.75
        ? 'low volatility'
        : 'normal volatility';
  return `${trend} · ${volatility}`;
}

function slice(trades: SetupTrade[], label: string): SetupPerformanceSlice {
  const closed = trades.filter((trade) => trade.outcome !== 'no_entry');
  const wins = closed.filter((trade) => trade.outcome === 'win');
  const losses = closed.filter((trade) => trade.outcome === 'loss');
  const breakevens = closed.filter((trade) => trade.outcome === 'breakeven');
  const totalR = closed.reduce((sum, trade) => sum + trade.rMultiple, 0);

  let equity = 0;
  let peak = 0;
  let drawdown = 0;
  for (const trade of closed) {
    equity += trade.rMultiple;
    if (equity > peak) peak = equity;
    drawdown = Math.max(drawdown, peak - equity);
  }

  const grossProfit = wins.reduce((sum, trade) => sum + trade.rMultiple, 0);
  const grossLoss = Math.abs(losses.reduce((sum, trade) => sum + trade.rMultiple, 0));

  return {
    label,
    trades: closed.length,
    wins: wins.length,
    losses: losses.length,
    breakevens: breakevens.length,
    winRate: closed.length ? (wins.length / closed.length) * 100 : null,
    totalR,
    averageR: closed.length ? totalR / closed.length : null,
    maxDrawdownR: drawdown,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : 0,
  };
}

/**
 * Replays a series and trades every setup the engine produces.
 *
 * The setup is evaluated on every closed candle, not only on the bar that
 * confirmed the CHoCH. That is how the live engine behaves: the CHoCH opens a
 * setup, the market retraces into the entry zone and the setup becomes a
 * signal. Nothing from the future leaks into the evaluation, because the
 * detector, the liquidity map and the higher timeframe snapshots only ever see
 * the candles that were already closed.
 */
export function runSetupBacktest(
  candles: Candle[],
  timeframe: Timeframe,
  options: {
    spread?: number;
    slippage?: number;
    config?: Partial<DetectorConfig>;
    setupConfig?: Partial<SetupConfig>;
    /** the higher timeframe series used for the structure check */
    higherTimeframes?: Partial<Record<Timeframe, Candle[]>>;
    /** how many bars the position may be held */
    maxHoldBars?: number;
  } = {}
): SetupBacktestResult {
  const detectorConfig = { ...DEFAULT_CONFIG, ...(options.config ?? {}) };
  const setupConfig = { ...DEFAULT_SETUP_CONFIG, ...(options.setupConfig ?? {}) };
  const spread = options.spread ?? 0.3;
  const slippage = options.slippage ?? DEFAULT_SETUP_SLIPPAGE;
  const cost = spread + slippage * 2;
  const maxHoldBars = options.maxHoldBars ?? 40;

  const detector = new ChoCHDetector(detectorConfig);
  const trades: SetupTrade[] = [];
  const rejected: Record<string, number> = {};
  let evaluatedSetups = 0;
  let signalBars = 0;
  let confirmedChoCH = 0;

  /** The engine only sees the history up to the current bar. */
  const history: Candle[] = [];
  let seen = 0;

  /**
   * The higher timeframe detectors.
   *
   * Each higher timeframe is replayed with its own detector and only the
   * candles that had already closed at the current moment are fed into it, so
   * the structure check uses the same information the live app has.
   */
  const higher = options.higherTimeframes ?? {};
  const higherDetectors = new Map<Timeframe, ChoCHDetector>();
  const higherSeen = new Map<Timeframe, number>();
  for (const key of Object.keys(higher) as Timeframe[]) {
    if (!higher[key]?.length) continue;
    higherDetectors.set(key, new ChoCHDetector(detectorConfig));
    higherSeen.set(key, 0);
  }

  const reject = (reason: string) => {
    rejected[reason] = (rejected[reason] ?? 0) + 1;
  };

  /** The setups that were already traded, so a setup is never taken twice. */
  const traded = new Set<string>();

  for (let i = 0; i < candles.length; i += 1) {
    const candle = candles[i];
    history.push(candle);
    detector.update(candle);
    const snapshot: EngineSnapshot = detector.getSnapshot();

    const fresh = snapshot.chochs.slice(seen);
    seen = snapshot.chochs.length;
    confirmedChoCH += fresh.length;

    // The higher timeframes are advanced to the current moment.
    const snapshots: Partial<Record<Timeframe, EngineSnapshot>> = { [timeframe]: snapshot };
    for (const [key, higherDetector] of higherDetectors) {
      const series = higher[key] ?? [];
      let count = higherSeen.get(key) ?? 0;
      while (count < series.length && series[count].time <= candle.time) {
        higherDetector.update(series[count]);
        count += 1;
      }
      higherSeen.set(key, count);
      snapshots[key] = higherDetector.getSnapshot();
    }

    const mtf = buildMtfState(snapshots);

    const setup = evaluateSetup({
      candles: history,
      swings: snapshot.swings.filter((swing) => swing.confirmedIndex <= i),
      sweeps: snapshot.sweeps.filter((sweep) => sweep.confirmIndex <= i),
      chochs: snapshot.chochs.filter((event) => event.chochIndex <= i),
      activeSetup: snapshot.activeSetup,
      timeframe,
      executionTimeframe: timeframe,
      price: candle.close,
      spread,
      slippage,
      mtf,
      config: setupConfig,
    });

    if (setup.action !== 'BUY' && setup.action !== 'SELL') {
      if (setup.action === 'NO TRADE') reject(setup.reasons[0] ?? 'no trade');
      else if (setup.reasons.length) reject(setup.reasons[0] ?? 'waiting');
      continue;
    }

    signalBars += 1;
    const setupId = setup.choch?.id ?? setup.id;
    if (traded.has(setupId)) continue;
    traded.add(setupId);
    evaluatedSetups += 1;

    const direction = setup.direction;
    const entryLow = setup.entryLow;
    const entryHigh = setup.entryHigh;
    const stop = setup.stopLoss;
    const target = setup.tp1?.price ?? 0;

    // The entry is filled on the bar where the setup became a signal. The
    // worst price of the zone that the bar actually traded through is used.
    const entryPrice =
      direction === 'bullish'
        ? candle.high >= entryHigh
          ? entryHigh
          : Math.min(candle.close, entryHigh)
        : candle.low <= entryLow
          ? entryLow
          : Math.max(candle.close, entryLow);

    const risk = Math.abs(entryPrice - stop);
    const reward = Math.abs(target - entryPrice);

    let exitIndex: number | null = null;
    let exitPrice: number | null = null;
    let outcome: 'win' | 'loss' | 'breakeven' = 'loss';

    const holdLimit = Math.min(candles.length - 1, i + maxHoldBars);
    for (let j = i; j <= holdLimit; j += 1) {
      const bar = candles[j];
      const hitStop = direction === 'bullish' ? bar.low <= stop : bar.high >= stop;
      const hitTarget = direction === 'bullish' ? bar.high >= target : bar.low <= target;
      if (hitStop) {
        exitIndex = j;
        exitPrice = stop;
        outcome = 'loss';
        break;
      }
      if (hitTarget) {
        exitIndex = j;
        exitPrice = target;
        outcome = 'win';
        break;
      }
    }

    if (exitIndex === null) {
      exitIndex = holdLimit;
      exitPrice = candles[holdLimit].close;
      const gross =
        direction === 'bullish' ? exitPrice - entryPrice : entryPrice - exitPrice;
      outcome = Math.abs(gross) < risk * 0.1 ? 'breakeven' : gross > 0 ? 'win' : 'loss';
    }

    const grossR =
      risk > 0 && exitPrice !== null
        ? (direction === 'bullish' ? exitPrice - entryPrice : entryPrice - exitPrice) / risk
        : 0;
    const costR = risk > 0 ? cost / risk : 0;

    trades.push({
      id: `setup-${setupId}`,
      direction,
      signalIndex: setup.choch?.chochIndex ?? i,
      entryIndex: i,
      entryPrice,
      stopPrice: stop,
      targetPrice: target,
      risk,
      reward,
      riskReward: risk > 0 ? reward / risk : 0,
      exitIndex,
      exitPrice,
      outcome,
      rMultiple: grossR - costR,
      score: setup.score,
      regime: classifyRegime(candles, i),
    });
  }

  const closed = trades.filter((trade) => trade.outcome !== 'no_entry');
  const wins = closed.filter((trade) => trade.outcome === 'win');
  const losses = closed.filter((trade) => trade.outcome === 'loss');
  const breakevens = closed.filter((trade) => trade.outcome === 'breakeven');
  const totalR = closed.reduce((sum, trade) => sum + trade.rMultiple, 0);
  const grossProfit = wins.reduce((sum, trade) => sum + trade.rMultiple, 0);
  const grossLoss = Math.abs(losses.reduce((sum, trade) => sum + trade.rMultiple, 0));

  let equity = 0;
  let peak = 0;
  let drawdown = 0;
  for (const trade of closed) {
    equity += trade.rMultiple;
    if (equity > peak) peak = equity;
    drawdown = Math.max(drawdown, peak - equity);
  }

  const split = Math.floor(closed.length * 0.6);
  const inSample = slice(closed.slice(0, split), 'in-sample (first 60%)');
  const outOfSample = slice(closed.slice(split), 'out-of-sample (last 40%)');

  const regimeMap = new Map<string, SetupTrade[]>();
  for (const trade of closed) {
    const list = regimeMap.get(trade.regime) ?? [];
    list.push(trade);
    regimeMap.set(trade.regime, list);
  }
  const byRegime = Array.from(regimeMap.entries())
    .map(([regime, list]) => {
      const winsInRegime = list.filter((trade) => trade.outcome === 'win').length;
      return {
        regime,
        trades: list.length,
        wins: winsInRegime,
        winRate: list.length ? (winsInRegime / list.length) * 100 : null,
        totalR: list.reduce((sum, trade) => sum + trade.rMultiple, 0),
      };
    })
    .sort((a, b) => b.trades - a.trades);

  return {
    timeframe,
    bars: candles.length,
    confirmedChoCH,
    evaluatedSetups,
    signalBars,
    rejected,
    trades,
    tradeCount: closed.length,
    wins: wins.length,
    losses: losses.length,
    breakevens: breakevens.length,
    noEntry: trades.filter((trade) => trade.outcome === 'no_entry').length,
    winRate: closed.length ? (wins.length / closed.length) * 100 : null,
    totalR,
    averageR: closed.length ? totalR / closed.length : null,
    averageWinR: wins.length ? wins.reduce((s, t) => s + t.rMultiple, 0) / wins.length : null,
    averageLossR: losses.length
      ? losses.reduce((s, t) => s + t.rMultiple, 0) / losses.length
      : null,
    maxDrawdownR: drawdown,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : 0,
    expectancyR: closed.length ? totalR / closed.length : null,
    spreadUsed: spread,
    slippageUsed: slippage,
    tradeModel: SETUP_TRADE_MODEL,
    spreadAssumption: SETUP_SPREAD_ASSUMPTION,
    inSample,
    outOfSample,
    byRegime,
  };
}

/**
 * A helper used by the interface: counts the fair value gaps of a series so
 * the entry model can be inspected without running a full backtest.
 */
export function gapSummary(candles: Candle[]): { total: number; open: number } {
  const gaps = findFairValueGaps(candles);
  return { total: gaps.length, open: gaps.filter((gap) => !gap.filled).length };
}
