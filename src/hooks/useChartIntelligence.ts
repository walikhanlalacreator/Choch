import { useMemo } from 'react';
import type { Timeframe } from '../constants';
import type { Candle } from '../types';
import type { ExternalSwing } from '../engine/liquidity';
import { useMarket } from '../state/MarketContext';
import { buildLiquidityMap, type LiquidityMap } from '../features/forensics/liquidityMap';
import { detectTrapEvents, type TrapEvent } from '../features/forensics/traps';
import { buildTrapEvidence, type TrapEvidence } from '../features/forensics/trapEvidence';
import {
  buildStructureEvents,
  type StructureEvent,
} from '../features/forensics/structureEvents';
import {
  classifyMarketState,
  type MarketStateRead,
} from '../features/forensics/marketState';

/**
 * The chart intelligence of the market that is on screen.
 *
 * It is the second, independent opinion about the same candles: the map of
 * the liquidity, the evidence behind every liquidity event, the forensic
 * structure events and the state of the market.
 */
export interface ChartIntelligence {
  /** the current price the levels are measured against */
  price: number;
  /** the liquidity map of the market */
  liquidity: LiquidityMap;
  /** the liquidity events with their evidence */
  evidence: TrapEvidence[];
  /** the structure events */
  structure: StructureEvent[];
  /** the state of the market */
  state: MarketStateRead;
  /** the raw liquidity events */
  traps: TrapEvent[];
}

export function useChartIntelligence(): ChartIntelligence | null {
  const { market, mtf, timeframe, instrument } = useMarket();
  const series = market.series;
  const snapshot = market.snapshot;
  const quote = market.quote;

  return useMemo(() => {
    if (!series || !snapshot || !series.candles.length) return null;

    const candles: Candle[] = series.candles;
    const price = quote?.price ?? candles[candles.length - 1].close;

    // The swings of the higher timeframes are the external liquidity of the
    // market that is on screen.
    const externalSwings: ExternalSwing[] = [];
    for (const [frame, snap] of Object.entries(mtf.snapshots)) {
      if (!snap) continue;
      if (frame === timeframe) continue;
      for (const swing of snap.swings) {
        externalSwings.push({ swing, timeframe: frame as Timeframe });
      }
    }

    const liquidity = buildLiquidityMap({
      candles,
      price,
      timeframe,
      swings: snapshot.swings,
      externalSwings,
    });

    const traps = detectTrapEvents(candles, snapshot.swings);

    const structure = buildStructureEvents({
      candles,
      swings: snapshot.swings,
      traps,
      timeframe,
    });

    const evidence = traps
      .filter((trap) => trap.status !== 'no_valid_event')
      .map((trap) => {
        const event = structure.find((item) => item.trapId === trap.id);
        return buildTrapEvidence(candles, trap, event ? event.structural : null);
      });

    const state = classifyMarketState({
      candles,
      swings: snapshot.swings,
      traps,
      structureEvents: structure,
      price,
    });

    return { price, liquidity, evidence, structure, state, traps };
  }, [market.series, market.snapshot, market.quote, mtf.snapshots, timeframe, instrument]);
}
