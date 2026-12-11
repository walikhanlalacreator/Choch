import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { notifyChoCH } from '../services/notifications';
import { mergeSignals, signalId, SignalGate } from '../engine/signalGate';
import { getInstrument, type InstrumentId } from '../data/instruments';
import type { ChoCHEvent, EngineSnapshot } from '../types';

/**
 * Storage key.
 *
 * Every market has its own history, so the key carries the prefix of the
 * market. The gold history keeps its key, so the existing signal log survives
 * the upgrade.
 *
 * v2 is kept so the existing signal history survives the upgrade. The old
 * entries use the raw engine id (`choch-3`), the new entries use a composite
 * id (`15m|yahoo-gcf|...`). The two namespaces cannot collide because only
 * the composite id contains a separator.
 */
function storageKey(instrumentId: InstrumentId): string {
  return `${getInstrument(instrumentId).storagePrefix}.choch.signals.v2`;
}

export interface LoggedSignal {
  id: string;
  direction: 'bullish' | 'bearish';
  liquidity: 'BSL' | 'SSL';
  sweepPrice: number;
  sweepLevel: number;
  protectedLevel: number;
  protectedType: 'LH' | 'HL';
  chochClose: number;
  time: number;
  timeframe: string;
  /** instrument class of the feed that produced the signal */
  instrumentClass: string;
  instrument: string;
  /** true when the signal was withheld because the feed was not spot XAU/USD */
  withheld: boolean;
}

interface Options {
  timeframe: string;
  /** identifies the active series: timeframe + feed id */
  seriesKey: string;
  /** false when the current feed may not issue confirmed signals */
  signalEligible: boolean;
  instrumentClass: string;
  instrument: string;
  /** the market the log belongs to */
  instrumentId: InstrumentId;
  /**
   * Returns the higher timeframe warnings for a direction. Used only when a
   * notification is raised, so the notification carries the current
   * higher timeframe context. Stored signals do not keep the warnings,
   * because the higher timeframe structure changes over time.
   */
  evaluate: (direction: 'bullish' | 'bearish') => { conflict: boolean; warnings: string[] };
}

export function useSignalLog(snapshot: EngineSnapshot | null, options: Options) {
  const [signals, setSignals] = useState<LoggedSignal[]>([]);
  const [banner, setBanner] = useState<LoggedSignal | null>(null);
  /** events that were already handled, keyed by their global composite id */
  const notified = useRef(new SignalGate());
  /** series keys whose history was already seeded silently */
  const seeded = useRef(new Set<string>());
  const loaded = useRef(false);

  const {
    timeframe,
    seriesKey,
    signalEligible,
    instrumentClass,
    instrument,
    instrumentId,
    evaluate,
  } = options;

  const key = storageKey(instrumentId);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(key)
      .then((raw) => {
        if (cancelled) return;
        const parsed = raw ? (JSON.parse(raw) as LoggedSignal[]) : [];
        setSignals(parsed);
        notified.current.markAll(parsed.map((signal) => signal.id));
      })
      .catch(() => undefined)
      .finally(() => {
        loaded.current = true;
      });
    return () => {
      cancelled = true;
    };
  }, [key]);

  const build = useCallback(
    (event: ChoCHEvent, withheld: boolean): LoggedSignal => {
      return {
        // The composite id is stable across refreshes and unique per series,
        // so two timeframes can never be mistaken for the same signal.
        id: signalId(seriesKey, event),
        direction: event.direction,
        liquidity: event.sweep.side,
        sweepPrice: event.sweep.sweepPrice,
        sweepLevel: event.sweep.level,
        protectedLevel: event.protectedLevel,
        protectedType: event.protectedType,
        chochClose: event.chochClose,
        time: event.time,
        timeframe,
        instrumentClass,
        instrument,
        withheld,
      };
    },
    [timeframe, seriesKey, instrumentClass, instrument]
  );

  const register = useCallback(
    (event: ChoCHEvent, notify: boolean) => {
      const signal = build(event, !signalEligible);
      // consume() returns true only the first time an id is seen, so a
      // replayed history or a repeated render never notifies twice.
      if (!notified.current.consume(signal.id)) return;
      setSignals((current) => {
        const next = mergeSignals(current, [signal]);
        AsyncStorage.setItem(key, JSON.stringify(next)).catch(() => undefined);
        return next;
      });
      // A confirmed CHoCH on a feed that is not spot XAU/USD never notifies.
      if (notify && signalEligible) {
        setBanner(signal);
        notifyChoCH(
          signal,
          evaluate(event.direction).warnings,
          getInstrument(instrumentId).symbol
        );
      }
    },
    [build, signalEligible, evaluate, key, instrumentId]
  );

  useEffect(() => {
    if (!snapshot || !loaded.current) return;

    if (!seeded.current.has(seriesKey)) {
      // Everything that already happened in this series is logged silently.
      // Only confirmations from this point on raise a notification.
      seeded.current.add(seriesKey);
      const history = snapshot.chochs;
      if (history.length) {
        setSignals((current) => {
          const seededItems: LoggedSignal[] = history
            .slice()
            .reverse()
            .map((event) => build(event, !signalEligible));
          const next = mergeSignals(current, seededItems);
          AsyncStorage.setItem(key, JSON.stringify(next)).catch(() => undefined);
          return next;
        });
      }
      // The seeded history must never fire a notification, not even later.
      notified.current.markAll(history.map((event) => signalId(seriesKey, event)));
      return;
    }

    for (const event of snapshot.chochs) {
      register(event, true);
    }
  }, [snapshot, register, build, signalEligible, seriesKey, key]);

  const dismissBanner = useCallback(() => setBanner(null), []);

  return { signals, banner, dismissBanner, register };
}
