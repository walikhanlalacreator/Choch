import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadCandleSeries } from '../data/market';
import { checkFrameSync, type FrameInfo, type SyncResult } from '../data/sync';
import { ChoCHDetector } from '../engine/detector';
import { closedCandles, closedSignature } from '../data/candleAggregator';
import { buildMtfState, type MtfState } from '../engine/mtf';
import { TIMEFRAMES, TF_SECONDS, type Timeframe } from '../constants';
import { spotProxyFeed } from '../data/spotProxy';
import { classifyFeedStatus, type MarketFeed } from '../data/types';
import { useSpotStream } from '../state/SpotStreamContext';
import { useInstrument } from '../state/InstrumentContext';
import { getInstrument, type InstrumentId } from '../data/instruments';
import type { EngineSnapshot } from '../types';

export interface MtfData {
  state: MtfState;
  snapshots: Partial<Record<Timeframe, EngineSnapshot>>;
  loading: boolean;
  error: string | null;
  /** true when every timeframe was loaded from the same provider */
  consistent: boolean;
  /** true when the higher frames come from a different provider than the active feed */
  mixedProviders: boolean;
  /** provider id used by the higher time frames */
  providerId: string | null;
  /** the result of the cross timeframe synchronization check */
  sync: SyncResult;
}

/**
 * How often the REST endpoint is asked while the live stream does not carry
 * the higher timeframes.
 */
const FALLBACK_REFRESH_MS = 60000;

/**
 * Loads the higher time frames that provide structural context.
 *
 * The higher frames are only used for structure (trend and protected swings),
 * never for generating a signal on their own.
 *
 * The frames come from the shared live stream, so the chart and the higher
 * timeframes always describe the same market. The REST endpoint is only used
 * while the stream is silent.
 */
export function useMtfData(
  active: Timeframe,
  activeProviderId?: string | null,
  instrumentId?: InstrumentId
): MtfData {
  const { instrumentId: selectedInstrument } = useInstrument();
  const activeInstrument = instrumentId ?? selectedInstrument;
  const config = getInstrument(activeInstrument);
  const { series: streamSeries, status: streamStatus } = useSpotStream();

  const [fallback, setFallback] = useState<Partial<Record<Timeframe, EngineSnapshot>>>({});
  const [fallbackFrames, setFallbackFrames] = useState<FrameInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [consistent, setConsistent] = useState(true);
  const [providerIds, setProviderIds] = useState<string[]>([]);
  const [sync, setSync] = useState<SyncResult>({
    sameProvider: true,
    allSpot: true,
    aligned: true,
    ok: true,
    issues: [],
  });
  const mounted = useRef(true);

  /**
   * Loads the frames over the REST endpoint.
   *
   * It runs once and again while the stream does not carry the frames.
   */
  const load = useCallback(async () => {
    try {
      const targets = TIMEFRAMES;
      const results = await Promise.all(
        targets.map(async (timeframe) => {
          try {
            const series = await loadCandleSeries(timeframe, 400, activeInstrument);
            const detector = ChoCHDetector.replay(series.candles);
            return {
              timeframe,
              snapshot: detector.getSnapshot(),
              providerId: series.feed.id,
              frame: {
                timeframe,
                feed: series.feed,
                lastTime: series.lastUpdate / 1000,
                lastClosedTime: series.lastClosedTime / 1000,
              } as FrameInfo,
              ok: true as const,
            };
          } catch {
            return {
              timeframe,
              snapshot: null,
              providerId: null,
              frame: null,
              ok: false as const,
            };
          }
        })
      );

      const next: Partial<Record<Timeframe, EngineSnapshot>> = {};
      for (const result of results) {
        if (result.snapshot) next[result.timeframe] = result.snapshot;
      }
      if (!mounted.current) return;
      setFallback(next);
      setFallbackFrames(
        results.map((result) => result.frame).filter((frame): frame is FrameInfo => Boolean(frame))
      );
      const failed = results.filter((result) => !result.ok).map((result) => result.timeframe);
      setError(failed.length ? `Higher timeframe data missing for: ${failed.join(', ')}` : null);
      setConsistent(failed.length === 0);
      setProviderIds(
        results.map((result) => result.providerId).filter((id): id is string => Boolean(id))
      );
      setLoading(false);
    } catch (err) {
      if (!mounted.current) return;
      setError((err as Error).message);
      setLoading(false);
    }
  }, [active, activeInstrument]);

  useEffect(() => {
    mounted.current = true;
    setLoading(true);
    load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  const streamedFrames = TIMEFRAMES.filter((timeframe) => streamSeries[timeframe]?.length);
  const streamUsable = streamedFrames.length === TIMEFRAMES.length;

  // While the stream does not carry every frame, the REST endpoint keeps the
  // higher timeframes alive.
  useEffect(() => {
    if (streamUsable) return;
    const timer = setInterval(() => {
      void load();
    }, FALLBACK_REFRESH_MS);
    return () => clearInterval(timer);
  }, [streamUsable, load]);

  /**
   * The signature of the closed candles of every frame.
   *
   * The engines ignore a forming candle, so the replay of a frame only has to
   * run again when the set of closed candles of that frame changes. The
   * signature is that key.
   */
  const closedKeys = useMemo(() => {
    const out: Partial<Record<Timeframe, string>> = {};
    for (const timeframe of TIMEFRAMES) {
      const candles = streamSeries[timeframe];
      if (candles?.length) out[timeframe] = closedSignature(candles);
    }
    return out;
  }, [streamSeries]);

  const closedKey = TIMEFRAMES.map((timeframe) => closedKeys[timeframe] ?? '').join('|');

  // The frames are kept in a ref, so the replays below can depend on the
  // signature of the closed candles only.
  const streamRef = useRef(streamSeries);
  streamRef.current = streamSeries;

  /**
   * The snapshots of the higher timeframes.
   *
   * The replay only depends on the closed candles of a frame, so the forming
   * candle of a frame does not trigger it again.
   */
  const snapshots = useMemo<Partial<Record<Timeframe, EngineSnapshot>>>(() => {
    if (!streamUsable) return fallback;
    const out: Partial<Record<Timeframe, EngineSnapshot>> = {};
    for (const timeframe of TIMEFRAMES) {
      const candles = streamRef.current[timeframe];
      if (!candles?.length) continue;
      const closed = closedCandles(candles);
      if (!closed.length) continue;
      const detector = ChoCHDetector.replay(closed);
      out[timeframe] = detector.getSnapshot();
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamUsable, fallback, closedKey]);

  /**
   * The frames of the synchronization check.
   *
   * A streamed frame carries the identity of the verified spot proxy, so all
   * four frames describe the same instrument.
   */
  const frames = useMemo<FrameInfo[]>(() => {
    if (!streamUsable) return fallbackFrames;
    const source = streamRef.current;
    const out: FrameInfo[] = [];
    for (const timeframe of TIMEFRAMES) {
      const candles = source[timeframe];
      if (!candles?.length) continue;
      const last = candles[candles.length - 1];
      const closed = candles.filter((candle) => candle.closed);
      const { status, delayed, marketClosed } = classifyFeedStatus(
        last.time * 1000,
        TF_SECONDS[timeframe],
        Date.now(),
        new Date(),
        config.continuous
      );
      const feed: MarketFeed = {
        ...spotProxyFeed(activeInstrument),
        status,
        delayed,
        marketClosed,
        updatedAt: last.time * 1000,
        signalEligible: true,
      };
      out.push({
        timeframe,
        feed,
        lastTime: last.time,
        lastClosedTime: closed.length ? closed[closed.length - 1].time : 0,
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamUsable, fallbackFrames, closedKey]);

  useEffect(() => {
    setSync(checkFrameSync(frames, config.instrumentClass));
  }, [frames, config.instrumentClass]);

  const state = useMemo(() => buildMtfState(snapshots), [snapshots]);
  const providerId = providerIds.length
    ? providerIds[0]
    : streamUsable
      ? spotProxyFeed(activeInstrument).id
      : null;
  const mixedProviders = Boolean(
    activeProviderId && providerId && providerId !== activeProviderId
  );

  return {
    state,
    snapshots,
    loading: loading && !Object.keys(snapshots).length,
    error: streamUsable ? null : error,
    consistent: streamUsable ? true : consistent,
    mixedProviders,
    providerId,
    sync,
  };
}
