export const COLORS = {
  bg: '#0B0E13',
  panel: '#121722',
  panelAlt: '#0F141D',
  border: '#1E2733',
  grid: '#171F2B',
  text: '#E7EDF5',
  muted: '#7C8AA0',
  faint: '#4A5769',
  up: '#22C55E',
  down: '#EF4444',
  yellow: '#EAB308',
  bsl: '#F59E0B',
  ssl: '#38BDF8',
  accent: '#6366F1',
};

export type Timeframe = '5m' | '15m' | '1H' | '4H';

export const TIMEFRAMES: Timeframe[] = ['5m', '15m', '1H', '4H'];

export const TF_LABEL: Record<Timeframe, string> = {
  '5m': '5 Minutes',
  '15m': '15 Minutes',
  '1H': '1 Hour',
  '4H': '4 Hour',
};

export const TF_SECONDS: Record<Timeframe, number> = {
  '5m': 300,
  '15m': 900,
  '1H': 3600,
  '4H': 14400,
};

export interface DetectorConfig {
  /** candles to the left that must be lower/higher for a pivot */
  pivotLeft: number;
  /** candles to the right required before the pivot is confirmed */
  pivotRight: number;
  /** minimum relative size of a structural swing, below that the structure is ambiguous */
  minSwingPct: number;
  /** maximum number of candles a setup may stay open */
  maxSetupBars: number;
  /** candles a pending (unconfirmed) sweep may stay pending */
  maxPendingBars: number;
}

export const DEFAULT_CONFIG: DetectorConfig = {
  pivotLeft: 2,
  pivotRight: 2,
  minSwingPct: 0.0006,
  maxSetupBars: 20,
  maxPendingBars: 5,
};
