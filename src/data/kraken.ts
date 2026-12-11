import { KRAKEN_TIMEFRAME, type CandleSeries, type MarketFeed, type Quote, toCandle } from './types';
import type { Timeframe } from '../constants';
import type { Candle } from '../types';

const BASE = 'https://api.kraken.com/0/public';

export const KRAKEN_FEED: MarketFeed = {
  id: 'kraken-xaut',
  provider: 'Kraken',
  label: 'XAUT/USD',
  instrument: 'XAUT/USD',
  instrumentClass: 'tokenized_gold',
  description:
    'Kraken spot XAUT/USD - Tether Gold, one troy ounce of gold. Tokenized gold, NOT spot XAU/USD.',
  status: 'live',
  updatedAt: null,
  delayed: false,
  marketClosed: false,
  signalEligible: false,
};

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
    if (payload.error && payload.error.length) throw new Error(payload.error.join(', '));
    return payload.result;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchKrakenCandles(timeframe: Timeframe): Promise<Candle[]> {
  const interval = KRAKEN_TIMEFRAME[timeframe];
  const result = await request(`/OHLC?pair=XAUTUSD&interval=${interval}`);
  const key = Object.keys(result).find((k) => k !== 'last');
  const rows = (key ? result[key] : []) as any[];
  const candles: Candle[] = rows.map((row) =>
    toCandle(
      Math.floor(Number(row[0])),
      Number(row[1]),
      Number(row[2]),
      Number(row[3]),
      Number(row[4]),
      Number(row[6]),
      true
    )
  );
  // Kraken appends the still forming candle as the last row.
  if (candles.length) {
    const last = candles[candles.length - 1];
    const lastTrade = result.last;
    if (typeof lastTrade === 'number' && last.time >= lastTrade) {
      candles[candles.length - 1] = { ...last, closed: false };
    }
  }
  return candles;
}

export async function fetchKrakenQuote(): Promise<Quote> {
  const result = await request('/Ticker?pair=XAUTUSD');
  const key = Object.keys(result).find((k) => k !== 'last');
  const ticker = key ? result[key] : undefined;
  if (!ticker) throw new Error('no ticker');
  const bid = Number(ticker.c?.[0]);
  const ask = Number(ticker.c?.[1]);
  const hasBook = Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid;
  const price = hasBook ? (bid + ask) / 2 : Number(ticker.c[0]);
  const open = Number(ticker.o);
  const spread = hasBook ? ask - bid : null;
  return {
    symbol: 'XAUT/USD',
    price,
    changePercent: open ? ((price - open) / open) * 100 : null,
    high24h: Number(ticker.h[1]),
    low24h: Number(ticker.l[1]),
    source: 'Kraken (XAUT/USD)',
    updatedAt: Date.now(),
    bid: hasBook ? bid : null,
    ask: hasBook ? ask : null,
    spread,
    spreadPercent: spread !== null && price ? (spread / price) * 100 : null,
    delayed: false,
  };
}

export async function fetchKrakenSeries(
  timeframe: Timeframe,
  count: number
): Promise<CandleSeries> {
  const all = await fetchKrakenCandles(timeframe);
  const candles = all.slice(-count);
  const closed = candles.filter((c) => c.closed);
  const lastClosedTime = closed.length ? closed[closed.length - 1].time * 1000 : 0;
  const lastUpdate = candles.length ? candles[candles.length - 1].time * 1000 : 0;
  return {
    candles,
    feed: { ...KRAKEN_FEED, updatedAt: lastUpdate },
    lastClosedTime,
    lastUpdate,
  };
}
