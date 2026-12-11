import React, { createContext, useContext, useMemo, useRef, useState } from 'react';
import { useMarketData } from '../hooks/useMarketData';
import { useMtfData } from '../hooks/useMtfData';
import { closedCandles, closedSignature } from '../data/candleAggregator';
import { useSignalLog } from '../hooks/useSignalLog';
import { useRiskSettings } from '../hooks/useRiskSettings';
import { externalSwingsFrom, useSetupSignal } from '../hooks/useSetupSignal';
import { runBacktest, type BacktestResult } from '../engine/backtest';
import { runSetupBacktest, type SetupBacktestResult } from '../engine/setupBacktest';
import { evaluateSignal } from '../engine/mtf';
import type { SetupInput } from '../engine/setupSignal';
import { buildInstitutionalRead, type InstitutionalRead } from '../engine/institutional';
import { evaluateBtcSetup, type BtcSetupSignal } from '../features/btc/btcSignal';
import { useInstrument } from './InstrumentContext';
import { getInstrument, type InstrumentId } from '../data/instruments';
import type { Timeframe } from '../constants';

interface MarketContextValue {
  timeframe: Timeframe;
  setTimeframe: (timeframe: Timeframe) => void;
  /** the market that is analysed */
  instrumentId: InstrumentId;
  /** the configuration of the market that is analysed */
  instrument: ReturnType<typeof getInstrument>;
  market: ReturnType<typeof useMarketData>;
  mtf: ReturnType<typeof useMtfData>;
  backtest: BacktestResult | null;
  setupBacktest: SetupBacktestResult | null;
  signals: ReturnType<typeof useSignalLog>['signals'];
  banner: ReturnType<typeof useSignalLog>['banner'];
  dismissBanner: () => void;
  /** higher timeframe check for a direction */
  evaluate: (direction: 'bullish' | 'bearish') => { conflict: boolean; warnings: string[] };
  /** the live setup: BUY, SELL, WAIT or NO TRADE */
  setup: ReturnType<typeof useSetupSignal>['setup'];
  /** the institutional read of the current market */
  institutional: InstitutionalRead | null;
  /** the log of published setups */
  setupLog: ReturnType<typeof useSetupSignal>['log'];
  /** the position size for the current setup */
  position: ReturnType<typeof useSetupSignal>['position'];
  /** the user's account settings */
  risk: ReturnType<typeof useRiskSettings>;
}

const MarketContext = createContext<MarketContextValue | null>(null);

export function MarketProvider({ children }: { children: React.ReactNode }) {
  const { instrumentId } = useInstrument();
  const config = getInstrument(instrumentId);
  const [timeframe, setTimeframe] = useState<Timeframe>('15m');
  const market = useMarketData(timeframe, 600, instrumentId);
  const mtf = useMtfData(timeframe, market.series?.feed.id ?? null, instrumentId);
  const risk = useRiskSettings(instrumentId);

  const evaluate = useMemo(() => {
    return (direction: 'bullish' | 'bearish') => {
      const result = evaluateSignal(direction, mtf.state, timeframe);
      return { conflict: result.conflict, warnings: result.warnings };
    };
  }, [mtf.state, timeframe]);

  /**
   * Identifies the active series. The engine event ids are per-series
   * counters, so the series key is needed to keep two timeframes from
   * sharing (and cancelling) each other's signals.
   *
   * It deliberately excludes the candle window, which slides on every
   * refresh. The signal id itself carries the confirming candle timestamp,
   * so it stays stable while the window moves.
   */
  const seriesKey = useMemo(() => {
    const feed = market.series?.feed.id ?? 'none';
    return `${timeframe}|${feed}`;
  }, [market.series, timeframe]);

  const log = useSignalLog(market.snapshot, {
    timeframe,
    seriesKey,
    signalEligible: market.signalEligible,
    instrumentClass: market.series?.feed.instrumentClass ?? 'unknown',
    instrument: market.series?.feed.instrument ?? 'unknown',
    instrumentId,
    evaluate,
  });

  /**
   * The input of the setup engine.
   *
   * The sweep and the CHoCH come from the active series, the higher
   * timeframes provide the structure and the external liquidity. The price is
   * the live quote when it is available, so the entry zone is judged against
   * the price the trader would actually get.
   */
  const setupInput = useMemo<SetupInput | null>(() => {
    const snapshot = market.snapshot;
    const series = market.series;
    if (!snapshot || !series || !series.candles.length) return null;

    const quote = market.quote;
    const lastClose = series.candles[series.candles.length - 1]?.close ?? 0;

    return {
      candles: series.candles,
      swings: snapshot.swings,
      sweeps: snapshot.sweeps,
      chochs: snapshot.chochs,
      activeSetup: snapshot.activeSetup,
      timeframe,
      executionTimeframe: '5m',
      price: quote?.price ?? lastClose,
      spread: quote?.spread ?? null,
      // The slippage of bitcoin is measured in the market itself, never in the
      // fixed number of dollars that belongs to gold.
      slippage: instrumentId === 'btcusdt' ? 2 : 0.1,
      mtf: mtf.state,
      sync: { ok: mtf.sync.ok, issues: mtf.sync.issues },
      externalSwings: externalSwingsFrom(mtf.snapshots, timeframe),
    };
  }, [
    market.snapshot,
    market.series,
    market.quote,
    mtf.state,
    mtf.snapshots,
    mtf.sync,
    timeframe,
    instrumentId,
  ]);

  /**
   * The engine of the market.
   *
   * The bitcoin engine measures its stops in ATR units, carries the exchange
   * fee and never applies the session rules of gold.
   */
  const evaluateSetupForMarket = useMemo(() => {
    if (instrumentId !== 'btcusdt') return null;
    return (input: SetupInput) => {
      const result = evaluateBtcSetup({
        candles: input.candles,
        swings: input.swings,
        sweeps: input.sweeps,
        chochs: input.chochs,
        timeframe: input.timeframe,
        executionTimeframe: input.executionTimeframe,
        price: input.price,
        spread: input.spread,
        slippage: input.slippage,
        mtf: input.mtf,
        sync: input.sync,
        externalSwings: input.externalSwings,
        config: {
          maxSpread: config.maxSpread,
          feePercentPerSide: config.feePercentPerSide,
        },
      });
      return result as unknown as BtcSetupSignal;
    };
  }, [instrumentId, config.maxSpread, config.feePercentPerSide]);

  const setupState = useSetupSignal(setupInput, {
    signalEligible: market.signalEligible,
    risk: risk.settings,
    instrumentId,
    evaluate: evaluateSetupForMarket,
  });

  /**
   * The institutional read of the market.
   *
   * It reuses the liquidity map of the setup, so the resting pools, the stop
   * clusters and the projected target all describe the same levels that the
   * setup engine works with. The money flow read is computed on the candles
   * of the active series.
   */
  const institutional = useMemo<InstitutionalRead | null>(() => {
    const series = market.series;
    const snapshot = market.snapshot;
    if (!series || !snapshot || !series.candles.length) return null;
    const quote = market.quote;
    const lastClose = series.candles[series.candles.length - 1]?.close ?? 0;
    const price = quote?.price ?? lastClose;
    if (!price) return null;

    return buildInstitutionalRead({
      candles: series.candles,
      swings: snapshot.swings,
      sweeps: snapshot.sweeps,
      chochs: snapshot.chochs,
      price,
      timeframe,
      liquidity: setupState.setup?.liquidity,
    });
  }, [market.series, market.snapshot, market.quote, setupState.setup, timeframe]);

  /**
   * The key of the closed candles.
   *
   * The engines and the backtests only look at candles that were closed, so
   * this signature is what decides whether their results have to be computed
   * again. While the forming candle grows, the signature stays the same and
   * the expensive work is reused.
   */
  const closedKey = useMemo(() => {
    const candles = market.series?.candles;
    if (!candles?.length) return '';
    return closedSignature(candles);
  }, [market.series]);

  // The candles are kept in a ref, so the memos below can depend on the
  // signature instead of on the identity of the array.
  const seriesRef = useRef(market.series);
  seriesRef.current = market.series;

  /**
   * The backtest of the market.
   *
   * The backtest replays the closed candles of the series. A forming candle
   * does not change its result, so the expensive walk over the history is
   * only repeated when the set of closed candles changes.
   */
  const backtest = useMemo(() => {
    const series = seriesRef.current;
    if (!series) return null;
    const closed = closedCandles(series.candles);
    if (!closed.length) return null;
    return runBacktest(closed, timeframe, {
      // fall back to the conservative default when the quote has no book
      // spread. The default belongs to the market that is selected.
      spread: market.quote?.spread ?? config.defaultSpread,
    });
    // The spread is part of the result, so it is part of the key.
  }, [closedKey, market.quote?.spread, timeframe, config.defaultSpread]);

  const setupBacktest = useMemo(() => {
    const series = seriesRef.current;
    if (!series) return null;
    const closed = closedCandles(series.candles);
    if (!closed.length) return null;
    return runSetupBacktest(closed, timeframe, {
      spread: market.quote?.spread ?? config.defaultSpread,
      slippage: instrumentId === 'btcusdt' ? 2 : 0.1,
    });
  }, [closedKey, market.quote?.spread, timeframe, config.defaultSpread, instrumentId]);

  const value = useMemo(
    () => ({
      timeframe,
      setTimeframe,
      instrumentId,
      instrument: config,
      market,
      mtf,
      backtest,
      setupBacktest,
      signals: log.signals,
      banner: log.banner,
      dismissBanner: log.dismissBanner,
      evaluate,
      setup: setupState.setup,
      setupLog: setupState.log,
      position: setupState.position,
      institutional,
      risk,
    }),
    [
      timeframe,
      instrumentId,
      config,
      market,
      mtf,
      backtest,
      setupBacktest,
      log.signals,
      log.banner,
      log.dismissBanner,
      evaluate,
      setupState.setup,
      setupState.log,
      setupState.position,
      institutional,
      risk,
    ]
  );

  return <MarketContext.Provider value={value}>{children}</MarketContext.Provider>;
}

export function useMarket(): MarketContextValue {
  const value = useContext(MarketContext);
  if (!value) throw new Error('useMarket must be used inside MarketProvider');
  return value;
}
