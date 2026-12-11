import {
  classifyFeedStatus,
  YAHOO_INTERVAL,
  resample,
  type CandleSeries,
  type MarketFeed,
  toCandle,
} from './types';
import type { Timeframe } from '../constants';
import type { Candle } from '../types';

/**
 * COMEX gold futures (GC=F) history via Yahoo Finance.
 *
 * Yahoo does not send CORS headers for browser requests, so the request is
 * routed through the Jina reader bridge, which keeps the original provider
 * visible. The instrument is futures, NOT spot XAU/USD, and is labelled as
 * such everywhere in the app.
 */
const YAHOO = 'https://query1.finance.yahoo.com/v8/finance/chart/GC%3DF';
const BRIDGE = 'https://r.jina.ai/https://query1.finance.yahoo.com/v8/finance/chart/GC%3DF';

export const YAHOO_FEED: MarketFeed = {
  id: 'yahoo-gcf',
  provider: 'Yahoo Finance',
  label: 'GC=F',
  instrument: 'GC=F',
  instrumentClass: 'futures_gold',
  description:
    'Yahoo Finance COMEX Gold Futures (GC=F), USD per troy ounce. Futures contract, not spot XAU/USD.',
  status: 'live',
  updatedAt: null,
  delayed: false,
  marketClosed: false,
  signalEligible: false,
};

/** Length of one bar of the given app timeframe, in seconds. */
function barSeconds(timeframe: Timeframe): number {
  return timeframe === '4H' ? 14400 : timeframe === '1H' ? 3600 : timeframe === '15m' ? 900 : 300;
}

interface YahooChart {
  chart?: {
    result?: {
      meta?: {
        symbol?: string;
        currency?: string;
        exchangeName?: string;
        fullExchangeName?: string;
        instrumentType?: string;
        regularMarketTime?: number;
      };
      timestamp?: number[];
      indicators?: {
        quote?: {
          open?: (number | null)[];
          high?: (number | null)[];
          low?: (number | null)[];
          close?: (number | null)[];
          volume?: (number | null)[];
        }[];
      };
    }[];
    error?: { code?: string; description?: string } | null;
  };
}

/**
 * The bridge wraps the upstream response as `{ data: { text: "<json>" } }` when
 * an Accept: application/json header is sent, and returns the raw upstream
 * body for the "text" format. The direct endpoint returns the Yahoo payload
 * as-is. All three shapes are handled here.
 */
function parsePayload(raw: string): YahooChart {
  const trimmed = raw.trim();
  const start = trimmed.indexOf('{');
  if (start === -1) throw new Error('unexpected payload');
  const parsed = JSON.parse(trimmed.slice(start)) as YahooChart & {
    data?: { text?: string };
  };
  const nested = parsed.data?.text;
  if (typeof nested === 'string' && nested.includes('"chart"')) {
    return JSON.parse(nested) as YahooChart;
  }
  if (!parsed.chart && typeof nested === 'string') {
    // The body is the upstream JSON but the envelope keys differ.
    return JSON.parse(nested) as YahooChart;
  }
  return parsed;
}

async function request(range: string, interval: string): Promise<YahooChart> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  const query = `?range=${range}&interval=${interval}`;
  // The bridge first: Yahoo sends no CORS headers, so a direct browser
  // request is always blocked. The direct endpoint stays as a fallback for
  // runtimes that are not subject to CORS (the backtest script).
  const attempts = [
    { url: `${BRIDGE}${query}`, bridge: true },
    { url: `${YAHOO}${query}`, bridge: false },
  ];
  let lastError: Error | null = null;
  try {
    for (const attempt of attempts) {
      try {
        const response = await fetch(attempt.url, {
          headers: attempt.bridge
            ? { 'X-Return-Format': 'text' }
            : { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const text = await response.text();
        const payload = parsePayload(text);
        if (payload.chart?.error) {
          throw new Error(payload.chart.error.description || 'provider error');
        }
        return payload;
      } catch (error) {
        lastError = error as Error;
      }
    }
    throw lastError ?? new Error('unavailable');
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchYahooCandles(timeframe: Timeframe, count: number): Promise<Candle[]> {
  const interval = YAHOO_INTERVAL[timeframe];
  const range = timeframe === '4H' ? '2y' : timeframe === '1H' ? '2y' : '60d';
  const payload = await request(range, interval);
  const result = payload.chart?.result?.[0];
  const timestamps = result?.timestamp ?? [];
  const quote = result?.indicators?.quote?.[0];
  if (!timestamps.length || !quote) throw new Error('empty series');

  const candles: Candle[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const open = quote.open?.[i];
    const high = quote.high?.[i];
    const low = quote.low?.[i];
    const close = quote.close?.[i];
    if (
      open === null ||
      open === undefined ||
      high === null ||
      high === undefined ||
      low === null ||
      low === undefined ||
      close === null ||
      close === undefined
    ) {
      continue;
    }
    candles.push(
      toCandle(
        timestamps[i],
        Number(open),
        Number(high),
        Number(low),
        Number(close),
        quote.volume?.[i] ?? undefined,
        true
      )
    );
  }

  const sorted = candles.sort((a, b) => a.time - b.time);
  const sliced = sorted.slice(-count);
  // Yahoo can leave the newest bar unconfirmed while it is still forming.
  // The 4H series is built from the 1H feed, so the forming bar is detected
  // against the raw interval, not the resampled one.
  const last = sliced[sliced.length - 1];
  const rawBarSeconds = timeframe === '4H' ? 3600 : barSeconds(timeframe);
  if (last && Math.floor(Date.now() / 1000) - last.time < rawBarSeconds) {
    sliced[sliced.length - 1] = { ...last, closed: false };
  }
  return sliced;
}

export async function fetchYahooSeries(
  timeframe: Timeframe,
  count: number
): Promise<CandleSeries> {
  // 4H is resampled from the 1H feed, so pull 4x the raw candles.
  const raw = await fetchYahooCandles(timeframe, timeframe === '4H' ? count * 4 : count);
  const candles = timeframe === '4H' ? resample(raw, 14400).slice(-count) : raw;
  const closed = candles.filter((c) => c.closed);
  const lastClosedTime = closed.length ? closed[closed.length - 1].time * 1000 : 0;
  const lastUpdate = candles.length ? candles[candles.length - 1].time * 1000 : 0;
  const interval = barSeconds(timeframe);
  const health = classifyFeedStatus(lastUpdate, interval);
  const feed: MarketFeed = {
    ...YAHOO_FEED,
    updatedAt: lastUpdate,
    status: health.status,
    delayed: health.delayed,
    marketClosed: health.marketClosed,
  };
  return { candles, feed, lastClosedTime, lastUpdate };
}
