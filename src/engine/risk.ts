import type { Candle } from '../types';
import { atr } from './atr';

/**
 * Position sizing.
 *
 * The stop always comes from the structure, never from a fixed distance, so
 * the position size has to be derived from the actual risk distance.
 */
export interface RiskSettings {
  /** account balance in the account currency */
  balance: number;
  /** percentage of the balance that may be lost on one trade */
  riskPercent: number;
  /** contract size of one lot in troy ounces */
  contractSize: number;
  /** value of one troy ounce in the account currency */
  ounceValue: number;
}

export const DEFAULT_RISK_SETTINGS: RiskSettings = {
  balance: 10000,
  riskPercent: 0.5,
  contractSize: 100,
  ounceValue: 1,
};

export interface PositionSize {
  /** the money that is at risk if the stop is hit */
  riskAmount: number;
  /** the distance from the entry to the stop, in price units */
  riskDistance: number;
  /** the number of ounces to trade */
  units: number;
  /** the number of lots */
  lots: number;
  /** true when the numbers are usable */
  valid: boolean;
  /** why the position cannot be sized */
  reason: string | null;
}

/**
 * Calculates the position size for a setup.
 *
 * The risk amount is the balance multiplied by the risk percentage. The stop
 * distance is measured from the entry to the structural stop, so a wider stop
 * automatically produces a smaller position.
 */
export function calculatePositionSize(
  settings: RiskSettings,
  entry: number,
  stopLoss: number
): PositionSize {
  const riskDistance = Math.abs(entry - stopLoss);
  if (!(settings.balance > 0)) {
    return {
      riskAmount: 0,
      riskDistance,
      units: 0,
      lots: 0,
      valid: false,
      reason: 'The account balance is not set',
    };
  }
  if (!(settings.riskPercent > 0)) {
    return {
      riskAmount: 0,
      riskDistance,
      units: 0,
      lots: 0,
      valid: false,
      reason: 'The risk percentage is not set',
    };
  }
  if (!(riskDistance > 0)) {
    return {
      riskAmount: 0,
      riskDistance,
      units: 0,
      lots: 0,
      valid: false,
      reason: 'The entry and the stop are at the same price',
    };
  }

  const riskAmount = (settings.balance * settings.riskPercent) / 100;
  const units = riskAmount / (riskDistance * settings.ounceValue);
  const lots = units / settings.contractSize;

  return {
    riskAmount,
    riskDistance,
    units,
    lots,
    valid: true,
    reason: null,
  };
}

/**
 * The average price of a zone, used as the reference entry.
 */
export function zoneMidpoint(low: number, high: number): number {
  return (low + high) / 2;
}

/**
 * A rough estimate of the volatility of the market, used to describe the
 * conditions in the interface.
 */
export function volatilityState(candles: Candle[], index: number): 'low' | 'normal' | 'high' {
  if (candles.length < 20) return 'normal';
  const current = atr(candles, index, 14);
  let sum = 0;
  let count = 0;
  for (let i = Math.max(0, index - 60); i <= index; i += 5) {
    sum += atr(candles, i, 14);
    count += 1;
  }
  const baseline = count ? sum / count : current;
  if (baseline <= 0) return 'normal';
  const ratio = current / baseline;
  if (ratio > 1.35) return 'high';
  if (ratio < 0.75) return 'low';
  return 'normal';
}
