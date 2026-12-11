import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { notifySetup } from '../services/notifications';
import { evaluateSetup, type SetupInput, type SetupSignal } from '../engine/setupSignal';
import { mergeSignals, SignalGate } from '../engine/signalGate';
import { calculatePositionSize, type PositionSize, type RiskSettings } from '../engine/risk';
import { getInstrument, type InstrumentId } from '../data/instruments';
import type { BtcSetupSignal } from '../features/btc/btcSignal';
import type { ExternalSwing } from '../engine/liquidity';
import type { EngineSnapshot } from '../types';
import type { Timeframe } from '../constants';

/**
 * Storage key.
 *
 * Every market keeps its own setup log, so the history of one market can
 * never show up in the history of another market.
 */
function storageKey(instrumentId: InstrumentId): string {
  return `${getInstrument(instrumentId).storagePrefix}.setup.log.v1`;
}

export interface LoggedSetup {
  id: string;
  action: 'BUY' | 'SELL';
  direction: 'bullish' | 'bearish';
  timeframe: string;
  entryLow: number;
  entryHigh: number;
  stopLoss: number;
  invalidation: number;
  tp1: number | null;
  tp1Label: string | null;
  tp2: number | null;
  tp2Label: string | null;
  nextTarget: number | null;
  nextTargetLabel: string | null;
  riskReward: number;
  score: number;
  quality: string;
  time: number;
  /** true when the setup was withheld because the feed was not spot XAU/USD */
  withheld: boolean;
}

/**
 * The setup of the market that is analysed.
 *
 * The gold engine and the bitcoin engine produce the same fields, so the
 * screens work with either of them.
 */
export type AppSetupSignal = SetupSignal | BtcSetupSignal;

/**
 * The shape the log needs from a setup.
 */
export interface PublishableSetup {
  id: string;
  action: 'BUY' | 'SELL' | 'WAIT' | 'NO TRADE';
  direction: 'bullish' | 'bearish';
  timeframe: string;
  entryLow: number;
  entryHigh: number;
  stopLoss: number;
  invalidation: number;
  tp1: { price: number; label: string } | null;
  tp2: { price: number; label: string } | null;
  nextTarget: { price: number; label: string } | null;
  riskReward: number;
  score: number;
  quality: string;
  choch?: { id: string; time: number } | null;
}

/**
 * The current setup plus the log of the setups that were published.
 *
 * A setup only enters the log when it is a real BUY or SELL. A WAIT or a
 * NO TRADE is never logged and never notified, because neither is a signal.
 */
export function useSetupSignal(
  input: SetupInput | null,
  options: {
    signalEligible: boolean;
    risk: RiskSettings;
    /** the market the log belongs to */
    instrumentId: InstrumentId;
    /** the engine of the market */
    evaluate?: ((input: SetupInput) => AppSetupSignal) | null;
    /** called when a new setup is published */
    onPublish?: (setup: LoggedSetup) => void;
  }
) {
  const [log, setLog] = useState<LoggedSetup[]>([]);
  const notified = useRef(new SignalGate());
  const loaded = useRef(false);

  const key = storageKey(options.instrumentId);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(key)
      .then((raw) => {
        if (cancelled) return;
        const parsed = raw ? (JSON.parse(raw) as LoggedSetup[]) : [];
        setLog(parsed);
        notified.current.markAll(parsed.map((setup) => setup.id));
      })
      .catch(() => undefined)
      .finally(() => {
        loaded.current = true;
      });
    return () => {
      cancelled = true;
    };
  }, [key]);

  const setup = useMemo<AppSetupSignal | null>(() => {
    if (!input) return null;
    if (options.evaluate) return options.evaluate(input);
    return evaluateSetup(input);
  }, [input, options.evaluate]);

  const publish = useCallback(
    (candidate: AppSetupSignal) => {
      if (candidate.action !== 'BUY' && candidate.action !== 'SELL') return;
      const id = `setup|${candidate.timeframe}|${candidate.direction}|${candidate.choch?.id ?? candidate.id}`;
      if (!notified.current.consume(id)) return;

      const entry: LoggedSetup = {
        id,
        action: candidate.action,
        direction: candidate.direction,
        timeframe: candidate.timeframe,
        entryLow: candidate.entryLow,
        entryHigh: candidate.entryHigh,
        stopLoss: candidate.stopLoss,
        invalidation: candidate.invalidation,
        tp1: candidate.tp1?.price ?? null,
        tp1Label: candidate.tp1?.label ?? null,
        tp2: candidate.tp2?.price ?? null,
        tp2Label: candidate.tp2?.label ?? null,
        nextTarget: candidate.nextTarget?.price ?? null,
        nextTargetLabel: candidate.nextTarget?.label ?? null,
        riskReward: candidate.riskReward,
        score: candidate.score,
        quality: candidate.quality,
        time: candidate.choch?.time ?? 0,
        withheld: !options.signalEligible,
      };

      setLog((current) => {
        const next = mergeSignals(current, [entry], 80);
        AsyncStorage.setItem(key, JSON.stringify(next)).catch(() => undefined);
        return next;
      });

      // A setup on a feed that is not spot XAU/USD is logged for research but
      // never notified, exactly like the confirmed CHoCH signals.
      if (options.signalEligible) {
        notifySetup(
          {
            action: entry.action,
            timeframe: entry.timeframe,
            entryLow: entry.entryLow,
            entryHigh: entry.entryHigh,
            stopLoss: entry.stopLoss,
            tp1: entry.tp1,
            tp2: entry.tp2,
            nextTarget: entry.nextTarget,
            nextTargetLabel: entry.nextTargetLabel,
            riskReward: entry.riskReward,
            score: entry.score,
            invalidation: entry.invalidation,
          },
          entry.id,
          getInstrument(options.instrumentId).symbol
        );
      }

      options.onPublish?.(entry);
    },
    [options, key]
  );

  useEffect(() => {
    if (!setup || !loaded.current) return;
    publish(setup);
  }, [setup, publish]);

  const position: PositionSize | null = useMemo(() => {
    if (!setup || setup.action !== 'BUY' && setup.action !== 'SELL') return null;
    const entry = (setup.entryLow + setup.entryHigh) / 2;
    return calculatePositionSize(options.risk, entry, setup.stopLoss);
  }, [setup, options.risk]);

  return { setup, log, publish, position };
}

/**
 * The external liquidity of the higher timeframes.
 *
 * The higher frames carry the swings that the active series does not have, so
 * they add pools that the setup series alone cannot see.
 */
export function externalSwingsFrom(
  snapshots: Partial<Record<Timeframe, EngineSnapshot>>,
  exclude: Timeframe
): ExternalSwing[] {
  const result: ExternalSwing[] = [];
  for (const [timeframe, snapshot] of Object.entries(snapshots) as [
    Timeframe,
    EngineSnapshot | undefined
  ][]) {
    if (!snapshot || timeframe === exclude) continue;
    for (const swing of snapshot.swings) {
      result.push({ swing, timeframe });
    }
  }
  return result;
}
