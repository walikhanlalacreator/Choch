import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadCandleSeries, loadQuote } from '../data/market';
import { fetchSpotProxySeries, spotProxyFeed } from '../data/spotProxy';
import { closedCandles, closedSignature } from '../data/candleAggregator';
import type { CandleSeries, Quote } from '../data/types';
import { classifyFeedStatus } from '../data/types';
import { TF_SECONDS, type Timeframe } from '../constants';
import { ChoCHDetector } from '../engine/detector';
import {
  useSpotStream,
  type LatencyBreakdown,
  type StreamStatus,
} from '../state/SpotStreamContext';
import { useInstrument } from '../state/InstrumentContext';
import { getInstrument, type InstrumentId } from '../data/instruments';
import type { Candle, EngineSnapshot } from '../types';

export interface MarketState {
  series: CandleSeries | null;
  quote: Quote | null;
  snapshot: EngineSnapshot | null;
  loading: boolean;
  error: string | null;
  lastSync: number | null;
  refreshing: boolean;
  /** true when the current candle feed may issue confirmed signals */
  signalEligible: boolean;
  /** the state of the live connection to the provider */
  streamStatus: StreamStatus;
  /** the measured latency of the newest event */
  latency: LatencyBreakdown;
  /** true when the candles on screen are in step with the provider */
  candlesSynced: boolean;
}

/**
 * How often the REST endpoint is asked while the live stream is not
 * available. The stream is the normal path; this is only the fallback.
 */
const FALLBACK_REFRESH_MS = 20000;

/**
 * Builds a quote from the last closed candle.
 *
 * Used when the spot quote providers are unreachable (CORS, outage). The
 * result carries no bid/ask, so the header shows the price without a book
 * rather than an empty screen.
 */
export function quoteFromSeries(series: CandleSeries): Quote | null {
  const candles = series.candles;
  if (!candles.length) return null;
  const closed = candles.filter((candle) => candle.closed);
  const last = closed.length ? closed[closed.length - 1] : candles[candles.length - 1];
  const previous = closed.length > 1 ? closed[closed.length - 2] : null;
  return {
    symbol: series.feed.instrument,
    price: last.close,
    changePercent: previous && previous.close ? ((last.close - previous.close) / previous.close) * 100 : null,
    high24h: null,
    low24h: null,
    source: `${series.feed.provider} (candle close)`,
    updatedAt: last.time * 1000,
    bid: null,
    ask: null,
    spread: null,
    spreadPercent: null,
    delayed: true,
  };
}

/**
 * The market data of the active timeframe.
 *
 * The candles come from the live stream. The REST endpoint is used for the
 * first history, for the recovery of missing candles and as the fallback while
 * the stream is not available, so the app follows the provider instead of
 * polling it.
 *
 * The engines are replayed on the closed candles only. A forming candle does
 * not change the result of a replay, so the expensive work is reused while
 * the newest candle grows.
 *
 * Every market has its own data. The feed identity comes from the instrument
 * registry, so the bars of one market can never be published as the bars of
 * another one.
 */
export function useMarketData(
  timeframe: Timeframe,
  historySize = 600,
  instrumentId?: InstrumentId
): MarketState {
  const { instrumentId: selectedInstrument } = useInstrument();
  const activeInstrument = instrumentId ?? selectedInstrument;
  const config = getInstrument(activeInstrument);

  const { series: streamSeries, quote: streamQuote, status: streamStatus, latency } =
    useSpotStream();

  const [fallback, setFallback] = useState<CandleSeries | null>(null);
  const [fallbackQuote, setFallbackQuote] = useState<Quote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastSync, setLastSync] = useState<number | null>(null);
  const mounted = useRef(true);

  const streamed = streamSeries[timeframe];

  /**
   * Loads the history over the REST endpoint.
   *
   * It runs once per timeframe and again while the stream is not available.
   * The bars it returns are the bars of the provider, so the history is never
   * invented.
   */
  const load = useCallback(
    async (isRefresh: boolean) => {
      if (isRefresh) setRefreshing(true);
      try {
        const nextSeries = await loadCandleSeries(timeframe, historySize, activeInstrument);
        let nextQuote: Quote | null = null;
        try {
          nextQuote = await loadQuote(activeInstrument);
        } catch {
          // The candle feed is the source of truth for the detector. The
          // price falls back to the last closed candle so the header never
          // shows an empty price.
          nextQuote = quoteFromSeries(nextSeries);
        }
        if (!mounted.current) return;
        setFallback(nextSeries);
        setFallbackQuote(nextQuote);
        setError(null);
        setLastSync(Date.now());
      } catch (err) {
        if (!mounted.current) return;
        setError(
          (err as Error).message || `Unable to reach the ${config.symbol} data provider`
        );
      } finally {
        if (mounted.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [timeframe, historySize, activeInstrument, config.symbol]
  );

  /**
   * Loads the history of the spot proxy only.
   *
   * It is used to close a gap in the streamed series, because only the spot
   * proxy may issue confirmed signals.
   */
  const reloadSpot = useCallback(async () => {
    try {
      const next = await fetchSpotProxySeries(timeframe, historySize, activeInstrument);
      if (!mounted.current) return;
      setFallback(next);
      setError(null);
      setLastSync(Date.now());
    } catch (err) {
      if (!mounted.current) return;
      setError((err as Error).message);
    }
  }, [timeframe, historySize, activeInstrument]);

  useEffect(() => {
    mounted.current = true;
    setLoading(true);
    setFallback(null);
    setFallbackQuote(null);
    load(false);
    return () => {
      mounted.current = false;
    };
  }, [load]);

  // The stream takes over as soon as it carries candles. The REST history is
  // only used while the stream is silent.
  const streamUsable = Boolean(streamed?.length);

  // While the stream does not carry candles, the REST endpoint keeps the
  // screen alive. Once the stream works, the polling stops.
  useEffect(() => {
    if (streamUsable) return;
    const timer = setInterval(() => {
      void load(true);
    }, FALLBACK_REFRESH_MS);
    return () => clearInterval(timer);
  }, [streamUsable, load]);

  const series = useMemo<CandleSeries | null>(() => {
    const candles: Candle[] | undefined = streamUsable ? streamed : fallback?.candles;
    if (!candles?.length) return null;

    const last = candles[candles.length - 1];
    const closed = candles.filter((candle) => candle.closed);
    const lastClosedTime = closed.length ? closed[closed.length - 1].time * 1000 : 0;
    const lastUpdate = last.time * 1000;
    const { status, delayed, marketClosed } = classifyFeedStatus(
      lastUpdate,
      TF_SECONDS[timeframe],
      Date.now(),
      new Date(),
      config.continuous
    );

    // The identity of the feed follows the source of the candles. The streamed
    // series is the verified spot proxy, the fallback series carries the
    // identity of whichever provider answered.
    const base = streamUsable
      ? {
          ...spotProxyFeed(activeInstrument),
          provider: fallback?.feed?.provider ?? spotProxyFeed(activeInstrument).provider,
        }
      : (fallback?.feed ?? spotProxyFeed(activeInstrument));

    return {
      candles,
      feed: {
        ...base,
        status,
        delayed,
        marketClosed,
        updatedAt: lastUpdate,
        signalEligible: base.instrumentClass === config.instrumentClass,
      },
      lastClosedTime,
      lastUpdate,
    };
  }, [streamed, fallback, streamUsable, timeframe, activeInstrument, config]);

  const quote = useMemo<Quote | null>(() => {
    if (streamQuote) return streamQuote;
    if (fallbackQuote) return fallbackQuote;
    return series ? quoteFromSeries(series) : null;
  }, [streamQuote, fallbackQuote, series]);

  /**
   * The signature of the closed candles.
   *
   * The engines ignore a candle that is still forming, so the replay only has
   * to run again when the set of closed candles changes.
   */
  const closedKey = useMemo(
    () => (series?.candles.length ? closedSignature(series.candles) : ''),
    [series]
  );

  // The series is kept in a ref, so the replay below can depend on the
  // signature of the closed candles only. The forming candle changes the
  // series on every tick, but it never changes the result of a replay.
  const seriesRef = useRef<CandleSeries | null>(null);
  seriesRef.current = series;

  const snapshot = useMemo(() => {
    const candles = seriesRef.current?.candles;
    if (!candles?.length) return null;
    const closed = closedCandles(candles);
    if (!closed.length) return null;
    const detector = ChoCHDetector.replay(closed);
    return detector.getSnapshot();
  }, [closedKey]);

  // A gap in the streamed series is closed with the history of the provider.
  useEffect(() => {
    if (!streamUsable) return;
    if (streamStatus.candlesSynced) return;
    void reloadSpot();
  }, [streamUsable, streamStatus.candlesSynced, reloadSpot]);

  return {
    series,
    quote,
    snapshot,
    loading: loading && !series,
    error,
    lastSync,
    refreshing,
    signalEligible: Boolean(series?.feed.signalEligible),
    streamStatus,
    latency,
    candlesSynced: streamStatus.candlesSynced,
  };
}
