import type { Timeframe } from '../constants';
import type { Candle } from '../types';
import { TWELVE_INTERVAL, type CandleSeries, type MarketFeed, toCandle } from './types';

const BASE = 'https://api.twelvedata.com';

/**
 * Genuine spot XAU/USD OHLC + quote from Twelve Data.
 *
 * Twelve Data requires a free API key. Without a key the provider reports
 * itself as unavailable - the app then falls back to a clearly labelled
 * non-spot feed and never pretends it is spot XAU/USD.
 */
export function getTwelveDataKey(): string | null {
  const key = process.env.EXPO_PUBLIC_TWELVE_DATA_KEY;
  return key && key.trim().length > 0 ? key.trim() : null;
}

export const TWELVE_FEED: MarketFeed = {
  id: 'twelvedata-xauusd',
  provider: 'Twelve Data',
  label: 'XAU/USD',
  instrument: 'XAU/USD',
  instrumentClass: 'spot_xauusd',
  description: 'Twelve Data spot XAU/USD FX OHLC (currency pair, USD per troy ounce)',
  status: 'live',
  updatedAt: null,
  delayed: false,
  marketClosed: false,
  signalEligible: true,
};

interface TwelveSeriesResponse {
  status?: string;
  message?: string;
  values?: {
    datetime: string;
    open: string;
    high: string;
    low: string;
    close: string;
    volume?: string;
  }[];
}

interface TwelveQuoteResponse {
  status?: string;
  message?: string;
  symbol?: string;
  name?: string;
  exchange?: string;
  currency?: string;
  datetime?: string;
  timestamp?: number;
  open?: string;
  high?: string;
  low?: string;
  close?: string;
  previous_close?: string;
  change?: string;
  percent_change?: string;
  bid?: string;
  ask?: string;
  is_market_open?: boolean;
}

async function request(path: string): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`${BASE}${path}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    if (payload?.status === 'error' || payload?.code === 401) {
      throw new Error(payload?.message || 'provider error');
    }
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

/** Twelve Data returns naive exchange timestamps ("2026-12-06 12:35:00"). */
function parseDatetime(value: string): number {
  const normalized = value.includes('T') ? value : value.replace(' ', 'T');
  const withZone = normalized.endsWith('Z') ? normalized : `${normalized}Z`;
  const parsed = Date.parse(withZone);
  return Number.isNaN(parsed) ? Math.floor(Date.now() / 1000) : Math.floor(parsed / 1000);
}

export async function fetchTwelveCandles(
  timeframe: Timeframe,
  count: number
): Promise<Candle[]> {
  const key = getTwelveDataKey();
  if (!key) throw new Error('No Twelve Data API key configured');

  const interval = TWELVE_INTERVAL[timeframe];
  const outputsize = Math.min(Math.max(count, 30), 5000);
  const payload = (await request(
    `/time_series?symbol=XAU/USD&interval=${interval}&outputsize=${outputsize}&apikey=${key}`
  )) as TwelveSeriesResponse;

  if (!payload.values || !payload.values.length) throw new Error('empty series');

  const candles: Candle[] = payload.values.map((row) =>
    toCandle(
      parseDatetime(row.datetime),
      Number(row.open),
      Number(row.high),
      Number(row.low),
      Number(row.close),
      row.volume ? Number(row.volume) : undefined,
      true
    )
  );

  // The newest bar may still be forming on the provider side.
  const last = candles[candles.length - 1];
  const barSeconds =
    timeframe === '4H' ? 14400 : timeframe === '1H' ? 3600 : timeframe === '15m' ? 900 : 300;
  if (Math.floor(Date.now() / 1000) - last.time < barSeconds) {
    candles[candles.length - 1] = { ...last, closed: false };
  }

  return candles.sort((a, b) => a.time - b.time).slice(-count);
}

export async function fetchTwelveSeries(
  timeframe: Timeframe,
  count: number
): Promise<CandleSeries> {
  const candles = await fetchTwelveCandles(timeframe, count);
  const closed = candles.filter((c) => c.closed);
  const lastClosedTime = closed.length ? closed[closed.length - 1].time * 1000 : 0;
  const lastUpdate = candles.length ? candles[candles.length - 1].time * 1000 : 0;
  const feed: MarketFeed = {
    ...TWELVE_FEED,
    status: 'live',
    updatedAt: lastUpdate,
  };
  return { candles, feed, lastClosedTime, lastUpdate };
}
