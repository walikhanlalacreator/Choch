import type { LiquidityTarget } from '../engine/liquidity';
import type { InstitutionalRead } from '../engine/institutional';

export type ChartLevelKind =
  | 'entry'
  | 'stop'
  | 'tp1'
  | 'tp2'
  | 'bsl'
  | 'ssl'
  | 'invalidation'
  | 'stopCluster'
  | 'trap'
  | 'projected'
  | 'orderBlock';

export interface ChartLevel {
  id: string;
  kind: ChartLevelKind;
  price: number;
  label: string;
  color: string;
  /** for the entry zone, the lower bound of the band */
  zoneLow?: number;
  /** for the entry zone, the upper bound of the band */
  zoneHigh?: number;
}

/**
 * Builds the chart levels of the current setup.
 *
 * The levels are only drawn when the setup actually has them. A setup that is
 * a NO TRADE still shows the next liquidity targets, because the map of
 * resting liquidity is useful on its own.
 */
export function buildChartLevels(input: {
  action: string;
  direction: 'bullish' | 'bearish';
  entryLow: number;
  entryHigh: number;
  stopLoss: number;
  invalidation: number;
  tp1: LiquidityTarget | null;
  tp2: LiquidityTarget | null;
  nextBsl: LiquidityTarget | null;
  nextSsl: LiquidityTarget | null;
  /**
   * The full ranked liquidity map. When it is given, the rest of the map is
   * drawn behind the nearest pool of each side, so the chart shows where the
   * resting liquidity actually sits.
   */
  liquidityMap?: { bsl: LiquidityTarget[]; ssl: LiquidityTarget[] };
  /**
   * The institutional read. When it is given, the bands where the stops are
   * concentrated, the levels where a crowd is trapped and the projected next
   * target are drawn as well.
   */
  institutional?: InstitutionalRead | null;
  colors: {
    up: string;
    down: string;
    bsl: string;
    ssl: string;
    accent: string;
    muted: string;
  };
}): ChartLevel[] {
  const levels: ChartLevel[] = [];
  const { colors } = input;
  const bullish = input.direction === 'bullish';

  // The rest of the liquidity map, pushed first so the nearest pool of each
  // side ends up on top of it.
  for (const target of input.liquidityMap?.bsl ?? []) {
    if (target.id === input.nextBsl?.id) continue;
    levels.push({
      id: `bsl-${target.id}`,
      kind: 'bsl',
      price: target.price,
      label: `BSL ${target.price.toFixed(2)}`,
      color: colors.up,
    });
  }
  for (const target of input.liquidityMap?.ssl ?? []) {
    if (target.id === input.nextSsl?.id) continue;
    levels.push({
      id: `ssl-${target.id}`,
      kind: 'ssl',
      price: target.price,
      label: `SSL ${target.price.toFixed(2)}`,
      color: colors.down,
    });
  }

  if (input.nextBsl) {
    levels.push({
      id: 'next-bsl',
      kind: 'bsl',
      price: input.nextBsl.price,
      label: `BSL ${input.nextBsl.price.toFixed(2)}`,
      color: colors.up,
    });
  }
  if (input.nextSsl) {
    levels.push({
      id: 'next-ssl',
      kind: 'ssl',
      price: input.nextSsl.price,
      label: `SSL ${input.nextSsl.price.toFixed(2)}`,
      color: colors.down,
    });
  }

  const tradable = input.action === 'BUY' || input.action === 'SELL';

  // --- the institutional read ------------------------------------------------
  // The stop bands are drawn first, so the exact levels stay readable on top
  // of them.
  for (const cluster of input.institutional?.stopClusters.slice(0, 3) ?? []) {
    levels.push({
      id: `stops-${cluster.id}`,
      kind: 'stopCluster',
      price: cluster.price,
      label: `STOPS ${cluster.price.toFixed(2)}`,
      color: cluster.side === 'BSL' ? colors.bsl : colors.ssl,
      zoneLow: cluster.bandLow,
      zoneHigh: cluster.bandHigh,
    });
  }

  for (const cohort of input.institutional?.trapped.slice(0, 2) ?? []) {
    levels.push({
      id: cohort.id,
      kind: 'trap',
      price: cohort.entryLevel,
      label: `TRAP ${cohort.entryLevel.toFixed(2)}`,
      color: cohort.side === 'shorts' ? colors.down : colors.up,
    });
  }

  const projection = input.institutional?.projection;
  if (projection) {
    levels.push({
      id: 'projected-target',
      kind: 'projected',
      price: projection.target.price,
      label: `TARGET ${projection.target.price.toFixed(2)}`,
      color: colors.accent,
    });
  }

  if (tradable) {
    levels.push({
      id: 'entry',
      kind: 'entry',
      price: (input.entryLow + input.entryHigh) / 2,
      label: `ENTRY ${input.entryLow.toFixed(2)}-${input.entryHigh.toFixed(2)}`,
      color: bullish ? colors.up : colors.down,
      zoneLow: input.entryLow,
      zoneHigh: input.entryHigh,
    });
    levels.push({
      id: 'stop',
      kind: 'stop',
      price: input.stopLoss,
      label: `SL ${input.stopLoss.toFixed(2)}`,
      color: colors.down,
    });
    levels.push({
      id: 'invalidation',
      kind: 'invalidation',
      price: input.invalidation,
      label: `INVALID ${input.invalidation.toFixed(2)}`,
      color: colors.muted,
    });
    if (input.tp1) {
      levels.push({
        id: 'tp1',
        kind: 'tp1',
        price: input.tp1.price,
        label: `TP1 ${input.tp1.price.toFixed(2)}`,
        color: colors.up,
      });
    }
    if (input.tp2) {
      levels.push({
        id: 'tp2',
        kind: 'tp2',
        price: input.tp2.price,
        label: `TP2 ${input.tp2.price.toFixed(2)}`,
        color: colors.accent,
      });
    }
  }

  return levels;
}
