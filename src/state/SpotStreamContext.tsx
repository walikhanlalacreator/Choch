import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  SpotStreamClient,
  type SpotStreamBarEvent,
  type SpotStreamQuotePayload,
  type SpotStreamSnapshotEvent,
  type SpotStreamStatusPayload,
} from '../data/spotStream';
import { applyBarEvent, closedSignature, findMissingCandles } from '../data/candleAggregator';
import { validateSpotCandles } from '../data/spotProxy';
import { fetchSpotProxySeries } from '../data/spotProxy';
import { TIMEFRAMES, TF_SECONDS, type Timeframe } from '../constants';
import type { Candle } from '../types';
import type { Quote } from '../data/types';
import { getInstrument, type InstrumentId } from '../data/instruments';
import { useInstrument } from './InstrumentContext';

/**
 * The live data of the app.
 *
 * One connection carries every timeframe, so the chart and the higher
 * timeframe read are fed by the same stream and cannot disagree about the
 * price. The connection is opened once for the whole app.
 *
 * Every market owns its own session. Switching the market tears the session
 * down and builds a new one, so the candles, the quote and the status of one
 * market can never be shown as the data of another market.
 */

/**
 * How the data reached the app.
 *
 * The three parts are kept apart, because they have different causes:
 *
 *  - `provider` is the time the provider needed to publish the tick,
 *  - `network` is the time the data needed to travel to the device,
 *  - `processing` is the time the app needed to turn the event into a
 *    candle.
 */
export interface LatencyBreakdown {
  /** provider timestamp to the moment the server received the event */
  provider: number | null;
  /** server receipt to the moment the app received the event */
  network: number | null;
  /** app receipt to the moment the candle was published */
  processing: number | null;
  /** the sum of the three */
  total: number | null;
}

export interface StreamStatus {
  connection: 'connecting' | 'live' | 'reconnecting' | 'disconnected';
  provider: string;
  instrument: string;
  /** the market this stream belongs to */
  instrumentId: InstrumentId;
  /** the moment the app received the newest event */
  lastEventAt: number | null;
  /** the moment the app received the newest bar */
  lastBarAt: number | null;
  /** the moment the app received the newest quote */
  lastQuoteAt: number | null;
  /** how often the connection was rebuilt */
  reconnects: number;
  /** the reason of the last problem */
  message: string | null;
  /** true when the candles are in step with the provider */
  candlesSynced: boolean;
  /** the timeframes the stream carries */
  intervals: Timeframe[];
}

interface SpotStreamValue {
  /** the market the stream belongs to */
  instrumentId: InstrumentId;
  /** the live series of every timeframe */
  series: Partial<Record<Timeframe, Candle[]>>;
  /** the newest tick of the instrument */
  quote: Quote | null;
  status: StreamStatus;
  latency: LatencyBreakdown;
}

const EMPTY_LATENCY: LatencyBreakdown = {
  provider: null,
  network: null,
  processing: null,
  total: null,
};

const SpotStreamContext = createContext<SpotStreamValue | null>(null);

/**
 * Measures the latency of an event.
 *
 * The provider timestamp is the moment the provider published the tick, the
 * server timestamp is the moment the event reached the server and the client
 * timestamp is the moment the app received it. Every part can therefore be
 * measured instead of guessed.
 */
function measureLatency(
  serverReceivedAt: number | null,
  providerTime: number | null,
  clientReceivedAt: number,
  processing: number | null = null
): LatencyBreakdown {
  if (!serverReceivedAt) return { ...EMPTY_LATENCY, processing };
  const network = Math.max(0, clientReceivedAt - serverReceivedAt);
  const provider =
    providerTime && providerTime > 0 ? Math.max(0, serverReceivedAt - providerTime) : null;
  const total = (provider ?? 0) + network + (processing ?? 0);
  return { provider, network, processing, total };
}

/**
 * A monotonic clock.
 *
 * `performance.now` does not jump when the clock of the device is corrected,
 * so it is used to measure the work of the app itself.
 */
function now(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

export function SpotStreamProvider({ children }: { children: React.ReactNode }) {
  const { instrumentId } = useInstrument();
  // The key rebuilds the whole session when the market changes, so no candle,
  // quote or status of the previous market can survive the switch.
  return (
    <SpotStreamSession key={instrumentId} instrumentId={instrumentId}>
      {children}
    </SpotStreamSession>
  );
}

function SpotStreamSession({
  children,
  instrumentId,
}: {
  children: React.ReactNode;
  instrumentId: InstrumentId;
}) {
  const config = getInstrument(instrumentId);
  const [series, setSeries] = useState<Partial<Record<Timeframe, Candle[]>>>({});
  const [quote, setQuote] = useState<Quote | null>(null);
  const [status, setStatus] = useState<StreamStatus>({
    connection: 'connecting',
    provider: config.provider,
    instrument: config.providerInstrument,
    instrumentId: config.id,
    lastEventAt: null,
    lastBarAt: null,
    lastQuoteAt: null,
    reconnects: 0,
    message: null,
    candlesSynced: true,
    intervals: TIMEFRAMES,
  });
  const [latency, setLatency] = useState<LatencyBreakdown>(EMPTY_LATENCY);

  /** the series as it is right now, so the events are applied in order */
  const seriesRef = useRef<Partial<Record<Timeframe, Candle[]>>>({});
  /** the timeframes that need their history fetched again */
  const backfillRef = useRef<Set<Timeframe>>(new Set());
  const mounted = useRef(true);

  const applySeries = useCallback((next: Partial<Record<Timeframe, Candle[]>>) => {
    seriesRef.current = next;
    if (mounted.current) setSeries(next);
  }, []);

  const handleSnapshot = useCallback(
    (event: SpotStreamSnapshotEvent) => {
      const received = Date.now();
      const started = now();
      const next: Partial<Record<Timeframe, Candle[]>> = {};
      for (const timeframe of TIMEFRAMES) {
        const rows = event.series?.[timeframe];
        if (!rows?.length) continue;
        try {
          const candles = validateSpotCandles(
            rows.map((row) => ({ ...row, closed: row.closed !== false })),
            timeframe,
            { continuous: config.continuous }
          );
          next[timeframe] = candles;
        } catch {
          // A snapshot that does not pass the validation is ignored. The
          // history is fetched again over the REST endpoint instead.
          backfillRef.current.add(timeframe);
        }
      }
      if (Object.keys(next).length) applySeries({ ...seriesRef.current, ...next });

      if (event.quote) {
        setQuote(toQuote(event.quote, config));
      }
      setStatus((current) => ({
        ...current,
        provider: event.provider ?? current.provider,
        instrument: event.instrument ?? current.instrument,
        lastEventAt: received,
        candlesSynced: !backfillRef.current.size,
      }));
      setLatency(
        measureLatency(
          event.serverReceivedAt ?? null,
          event.quote?.providerTime ?? null,
          received,
          Math.max(0, now() - started)
        )
      );
    },
    [applySeries, config]
  );

  const handleBar = useCallback(
    (event: SpotStreamBarEvent) => {
      const received = Date.now();
      const started = now();
      const timeframe = event.interval as Timeframe;
      if (!TIMEFRAMES.includes(timeframe)) return;
      const current = seriesRef.current[timeframe];
      if (!current?.length) {
        backfillRef.current.add(timeframe);
        return;
      }
      const result = applyBarEvent(current, event, TF_SECONDS[timeframe]);
      if (!result.changed) {
        // The provider repeated a bar that is already on screen. Nothing has to
        // be drawn, but the receipt is still a proof that the feed is alive.
        setStatus((currentStatus) => ({
          ...currentStatus,
          lastEventAt: received,
          lastBarAt: received,
          candlesSynced: !backfillRef.current.size,
        }));
        return;
      }

      const next = { ...seriesRef.current, [timeframe]: result.candles };
      seriesRef.current = next;
      if (mounted.current) setSeries(next);

      const missing = findMissingCandles(result.candles, TF_SECONDS[timeframe]);
      if (result.gap || missing) backfillRef.current.add(timeframe);

      setLatency(
        measureLatency(event.serverReceivedAt ?? null, null, received, Math.max(0, now() - started))
      );
      setStatus((currentStatus) => ({
        ...currentStatus,
        lastEventAt: received,
        lastBarAt: received,
        candlesSynced: !backfillRef.current.size,
      }));
    },
    []
  );

  const handleQuote = useCallback(
    (event: SpotStreamQuotePayload) => {
      const received = Date.now();
      const started = now();
      setQuote(toQuote(event, config));
      setLatency(
        measureLatency(
          event.serverReceivedAt ?? null,
          event.providerTime ?? null,
          received,
          Math.max(0, now() - started)
        )
      );
      setStatus((current) => ({
        ...current,
        lastEventAt: received,
        lastQuoteAt: received,
      }));
    },
    [config]
  );

  const handleStatus = useCallback((event: SpotStreamStatusPayload) => {
    setStatus((current) => ({
      ...current,
      connection: event.connection ?? current.connection,
      provider: event.provider ?? current.provider,
      instrument: event.instrument ?? current.instrument,
      lastEventAt: event.lastEventAt ?? current.lastEventAt,
      lastBarAt: event.lastBarAt ?? current.lastBarAt,
      lastQuoteAt: event.lastQuoteAt ?? current.lastQuoteAt,
      reconnects: event.reconnects ?? current.reconnects,
      // A message that describes a problem is dropped as soon as the
      // connection is healthy again.
      message: event.connection === 'live' ? null : current.message,
    }));
  }, []);

  const handleWarning = useCallback((message: string) => {
    setStatus((current) => ({ ...current, message: message }));
  }, []);

  const handleClose = useCallback((reason: string) => {
    setStatus((current) => ({
      ...current,
      connection: 'reconnecting',
      reconnects: current.reconnects + 1,
      message: reason,
    }));
  }, []);

  const handleError = useCallback((error: Error) => {
    setStatus((current) => ({ ...current, message: error.message }));
  }, []);

  /**
   * Fetches the history of the timeframes whose candles are not in step.
   *
   * The gap appears when the connection was lost and the provider published
   * bars while the app was away. The history is fetched again over the REST
   * endpoint, so the missing bars are real bars and never invented ones.
   */
  const backfill = useCallback(async () => {
    if (!backfillRef.current.size) return;
    const pending = Array.from(backfillRef.current);
    backfillRef.current.clear();
    const updates: Partial<Record<Timeframe, Candle[]>> = {};
    for (const timeframe of pending) {
      try {
        const fetched = await fetchSpotProxySeries(timeframe, 600, instrumentId);
        updates[timeframe] = fetched.candles;
      } catch {
        backfillRef.current.add(timeframe);
      }
    }
    if (!Object.keys(updates).length) return;
    const next = { ...seriesRef.current, ...updates };
    seriesRef.current = next;
    if (mounted.current) setSeries(next);
    setStatus((current) => ({ ...current, candlesSynced: !backfillRef.current.size }));
  }, [instrumentId]);

  useEffect(() => {
    mounted.current = true;
    const client = new SpotStreamClient(
      TIMEFRAMES,
      {
        onOpen: () => setStatus((current) => ({ ...current, connection: 'live', message: null })),
        onSnapshot: handleSnapshot,
        onBar: handleBar,
        onQuote: handleQuote,
        onStatus: handleStatus,
        onWarning: handleWarning,
        onClose: handleClose,
        onError: handleError,
      },
      instrumentId
    );
    client.start();

    const timer = setInterval(() => {
      if (backfillRef.current.size) void backfill();
    }, 5000);

    return () => {
      mounted.current = false;
      clearInterval(timer);
      client.stop();
    };
  }, [
    instrumentId,
    handleSnapshot,
    handleBar,
    handleQuote,
    handleStatus,
    handleWarning,
    handleClose,
    handleError,
    backfill,
  ]);

  const value = useMemo<SpotStreamValue>(
    () => ({ instrumentId, series, quote, status, latency }),
    [instrumentId, series, quote, status, latency]
  );

  return <SpotStreamContext.Provider value={value}>{children}</SpotStreamContext.Provider>;
}

export function useSpotStream(): SpotStreamValue {
  const value = useContext(SpotStreamContext);
  if (!value) {
    // The provider is optional, so the app still works without it.
    return {
      instrumentId: 'xauusd',
      series: {},
      quote: null,
      status: {
        connection: 'disconnected',
        provider: 'TradingView',
        instrument: 'OANDA:XAUUSD',
        instrumentId: 'xauusd',
        lastEventAt: null,
        lastBarAt: null,
        lastQuoteAt: null,
        reconnects: 0,
        message: 'the live stream is not available',
        candlesSynced: false,
        intervals: TIMEFRAMES,
      },
      latency: EMPTY_LATENCY,
    };
  }
  return value;
}

/**
 * The signature of the closed part of every timeframe.
 *
 * The engines only look at closed candles, so this is the key under which the
 * expensive work of the engines is cached.
 */
export function useClosedSignatures(
  series: Partial<Record<Timeframe, Candle[]>>
): Partial<Record<Timeframe, string>> {
  return useMemo(() => {
    const out: Partial<Record<Timeframe, string>> = {};
    for (const timeframe of TIMEFRAMES) {
      const candles = series[timeframe];
      if (candles?.length) out[timeframe] = closedSignature(candles);
    }
    return out;
  }, [series]);
}

/** Turns a streamed tick into the quote of the app. */
function toQuote(payload: SpotStreamQuotePayload, config: ReturnType<typeof getInstrument>): Quote {
  const price = Number(payload.price);
  const bid = Number.isFinite(Number(payload.bid)) ? Number(payload.bid) : null;
  const ask = Number.isFinite(Number(payload.ask)) ? Number(payload.ask) : null;
  return {
    symbol: config.symbol,
    price,
    changePercent: Number.isFinite(Number(payload.changePercent))
      ? Number(payload.changePercent)
      : null,
    high24h: null,
    low24h: null,
    source: `${config.provider} (${config.providerInstrument})`,
    updatedAt: payload.providerTime ?? payload.serverReceivedAt ?? Date.now(),
    bid,
    ask,
    spread: bid !== null && ask !== null ? ask - bid : null,
    spreadPercent: bid !== null && ask !== null && price > 0 ? ((ask - bid) / price) * 100 : null,
    delayed: false,
  };
}
