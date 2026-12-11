import { useMemo } from 'react';
import type { Timeframe } from '../constants';
import { useMarket } from '../state/MarketContext';
import { useChartIntelligence } from './useChartIntelligence';
import { buildAiContext, type AiContext, type MtfFrameFact, type SetupFact } from '../features/ai/context';
import { validateMtf, type MtfValidation } from '../features/forensics/mtfValidation';
import { analyseHistory, type LoggedSetupRecord, type LoggedSignalRecord } from '../features/ai/history';

/**
 * The AI context of the market that is on screen.
 *
 * The hook is the only place where the state of the application and the
 * forensics of the chart are brought together. Everything it returns was
 * computed from the candles that are loaded, so every number in the copilot
 * can be traced back to a candle.
 */

export interface AiContextBundle {
  context: AiContext | null;
  /** true while the market data is still loading */
  loading: boolean;
  /** the error of the data layer, when there is one */
  error: string | null;
}

/** Maps the setup of the engine onto the facts of the context. */
function setupFact(setup: ReturnType<typeof useMarket>['setup']): SetupFact | null {
  if (!setup) return null;
  return {
    action: setup.action,
    direction: setup.direction,
    timeframe: setup.timeframe,
    quality: setup.quality,
    score: setup.score,
    price: setup.price,
    entryLow: setup.entryLow,
    entryHigh: setup.entryHigh,
    stopLoss: setup.stopLoss,
    invalidation: setup.invalidation,
    tp1: setup.tp1 ? setup.tp1.price : null,
    tp1Label: setup.tp1 ? setup.tp1.label : null,
    tp2: setup.tp2 ? setup.tp2.price : null,
    tp2Label: setup.tp2 ? setup.tp2.label : null,
    riskReward: setup.riskReward,
    reasons: setup.reasons,
    warnings: setup.warnings,
    scoreNote:
      'The score is a checklist of the conditions the engine checks. It is not a probability and it does not say how likely the trade is to work.',
  };
}

/** Maps the log of the setups onto the records of the history. */
function setupRecords(
  log: ReturnType<typeof useMarket>['setupLog']
): LoggedSetupRecord[] {
  return log.map((entry) => ({
    id: entry.id,
    action: entry.action,
    direction: entry.direction,
    timeframe: entry.timeframe,
    entryLow: entry.entryLow,
    entryHigh: entry.entryHigh,
    stopLoss: entry.stopLoss,
    invalidation: entry.invalidation,
    tp1: entry.tp1,
    tp1Label: entry.tp1Label,
    tp2: entry.tp2,
    tp2Label: entry.tp2Label,
    nextTarget: entry.nextTarget,
    riskReward: entry.riskReward,
    score: entry.score,
    quality: entry.quality,
    time: entry.time,
    withheld: entry.withheld,
  }));
}

/** Maps the log of the signals onto the records of the history. */
function signalRecords(
  signals: ReturnType<typeof useMarket>['signals']
): LoggedSignalRecord[] {
  return signals.map((entry) => ({
    id: entry.id,
    direction: entry.direction,
    liquidity: entry.liquidity,
    sweepPrice: entry.sweepPrice,
    sweepLevel: entry.sweepLevel,
    protectedLevel: entry.protectedLevel,
    protectedType: entry.protectedType,
    chochClose: entry.chochClose,
    time: entry.time,
    timeframe: entry.timeframe,
    withheld: entry.withheld,
  }));
}

export function useAiContext(): AiContextBundle {
  const { market, mtf, timeframe, instrument, setup, setupLog, signals } = useMarket();
  const intelligence = useChartIntelligence();

  const context = useMemo<AiContext | null>(() => {
    const series = market.series;
    const snapshot = market.snapshot;
    if (!series || !snapshot || !series.candles.length) return null;

    const candles = series.candles;
    const price = market.quote?.price ?? candles[candles.length - 1].close;

    // The higher timeframes are read from the same snapshots the engine uses,
    // so the copilot never disagrees with the engine about the direction.
    const direction = setup?.direction ?? 'bullish';
    const validation: MtfValidation = validateMtf({
      direction,
      frames: mtf.snapshots,
    });

    const mtfFrames: MtfFrameFact[] = validation.frames.map((frame) => ({
      timeframe: frame.timeframe,
      role: frame.role,
      trend: frame.trend,
      ready: frame.ready,
      agrees: frame.agrees,
    }));

    const setups = setupRecords(setupLog);
    const signalsRecords = signalRecords(signals);
    const history = analyseHistory({
      candles,
      setups,
      signals: signalsRecords,
    });

    return buildAiContext({
      instrument: {
        id: instrument.id,
        symbol: instrument.symbol,
        shortLabel: instrument.shortLabel,
        provider: instrument.provider,
        providerInstrument: instrument.providerInstrument,
        instrumentClass: instrument.instrumentClass,
        description: instrument.description,
      },
      timeframe,
      candles,
      swings: snapshot.swings,
      price,
      spread: market.quote?.spread ?? null,
      liquidity: intelligence?.liquidity ?? null,
      evidence: intelligence?.evidence ?? [],
      structure: intelligence?.structure ?? [],
      marketState: intelligence?.state ?? null,
      mtf: validation,
      mtfFrames,
      setup: setupFact(setup),
      history: history.facts,
      dataTimestamp: series.lastClosedTime ?? null,
    });
  }, [
    market.series,
    market.snapshot,
    market.quote,
    mtf.snapshots,
    timeframe,
    instrument,
    setup,
    setupLog,
    signals,
    intelligence,
  ]);

  return {
    context,
    loading: market.loading && !context,
    error: market.error,
  };
}

/** The timeframes the copilot can be asked about, in the order of the app. */
export const COPILOT_TIMEFRAMES: Timeframe[] = ['5m', '15m', '1H', '4H'];
