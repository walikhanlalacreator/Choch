import type { Candle } from '../types';

export function atr(candles: Candle[], index: number, period = 14): number {
  const start = Math.max(1, index - period + 1);
  let sum = 0;
  let count = 0;
  for (let i = start; i <= index; i++) {
    const previous = candles[i - 1].close;
    const range = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - previous),
      Math.abs(candles[i].low - previous)
    );
    sum += range;
    count += 1;
  }
  return count ? sum / count : 0;
}
