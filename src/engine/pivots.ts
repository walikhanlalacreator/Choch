import type { Candle, SwingPoint } from '../types';

export function isPivotHigh(candles: Candle[], k: number, left: number, right: number): boolean {
  if (k - left < 0 || k + right >= candles.length) return false;
  const h = candles[k].high;
  for (let j = 1; j <= left; j++) {
    if (candles[k - j].high >= h) return false;
  }
  for (let j = 1; j <= right; j++) {
    if (candles[k + j].high > h) return false;
  }
  return true;
}

export function isPivotLow(candles: Candle[], k: number, left: number, right: number): boolean {
  if (k - left < 0 || k + right >= candles.length) return false;
  const l = candles[k].low;
  for (let j = 1; j <= left; j++) {
    if (candles[k - j].low <= l) return false;
  }
  for (let j = 1; j <= right; j++) {
    if (candles[k + j].low < l) return false;
  }
  return true;
}

export function buildSwing(
  candles: Candle[],
  index: number,
  type: 'high' | 'low',
  confirmedIndex: number
): SwingPoint {
  const candle = candles[index];
  return {
    id: `sw-${type}-${index}`,
    type,
    index,
    confirmedIndex,
    price: type === 'high' ? candle.high : candle.low,
    time: candle.time,
    swept: false,
  };
}
