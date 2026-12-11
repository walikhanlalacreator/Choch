import { useMemo } from 'react';
import type { Timeframe } from '../constants';
import { useMarket } from '../state/MarketContext';
import { analyzeMarket, type ForensicRead } from '../features/forensics/analyzer';

/**
 * The forensic read of the market that is on screen.
 *
 * The engine reads the candles and the swings of the active series and the
 * higher timeframes of the same market, so the read always describes the
 * market that is displayed. Nothing is cached across markets: the memo is
 * rebuilt whenever the closed candles or the structure change.
 */
export function useForensicRead(): ForensicRead | null {
  const { market, mtf, timeframe, instrument } = useMarket();
  const series = market.series;
  const snapshot = market.snapshot;
  const quote = market.quote;

  return useMemo(() => {
    if (!series || !snapshot || !series.candles.length) return null;

    const frames: Partial<
      Record<Timeframe, { candles: typeof series.candles; swings: typeof snapshot.swings }>
    > = {};
    for (const [frame, snap] of Object.entries(mtf.snapshots)) {
      if (!snap) continue;
      frames[frame as Timeframe] = { candles: snap.candles, swings: snap.swings };
    }

    return analyzeMarket({
      candles: series.candles,
      swings: snapshot.swings,
      timeframe,
      executionTimeframe: '5m',
      price: quote?.price ?? null,
      spread: quote?.spread ?? instrument.defaultSpread,
      frames,
      config: {
        maxSpread: instrument.maxSpread,
        feePercentPerSide: instrument.feePercentPerSide,
        slippage: instrument.slippage,
      },
    });
  }, [
    market.series,
    market.snapshot,
    market.quote,
    mtf.snapshots,
    timeframe,
    instrument,
  ]);
}
