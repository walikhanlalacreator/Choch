import { OKX_TIMEFRAME, type CandleSeries, type MarketFeed, type Quote, toCandle } from './types';
import type { Timeframe } from '../constants';
import type { Candle } from '../types';

const BASE = 'https://www.okx.com/api/v5';
const INST = 'PAXG-USDT';

export const OKX_FEED: MarketFeed = {
  id: 'okx-paxg',
  provider: 'OKX',
  label: 'PAXG/USDT',
  instrument: 'PAXG/USDT',
  instrumentClass: 'tokenized_gold',
  description:
    'OKX spot PAXG/USDT - 1 troy ounce gold backed token quoted in USD. Tokenized gold, NOT spot XAU/USD.',
  status: 'live',
  updatedAt: null,
  delayed: false,
  marketClosed: false,
  signalEligible: false,
};

interface OkxRow {
  0: string;
  1: string;
  2: string;
  3: string;
  4: string;
  5: string;
  8: string;
}

function rowToCandle(row: OkxRow): Candle {
  const time = Math.floor(Number(row[0]) / 1000);
  const confirmed = row[8] === '1';
  return toCandle(
    time,
    Number(row[1]),
    Number(row[2]),
    Number(row[3]),
    Number(row[4]),
    Number(row[5]),
    confirmed
  );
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
    if (payload.code !== '0') throw new Error(payload.msg || 'provider error');
    return payload.data;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchOkxCandles(timeframe: Timeframe, count: number): Promise<Candle[]> {
  const bar = OKX_TIMEFRAME[timeframe];
  const byTime = new Map<number, Candle>();

  const recent = await request(`/market/candles?instId=${INST}&bar=${bar}&limit=300`);
  for (const row of recent as OkxRow[]) {
    const candle = rowToCandle(row);
    byTime.set(candle.time, candle);
  }

  let after: string | undefined = (recent as OkxRow[]).length
    ? (recent as OkxRow[])[(recent as OkxRow[]).length - 1][0]
    : undefined;

  let pages = 0;
  while (byTime.size < count && after && pages < 20) {
    const history = (await request(
      `/market/history-candles?instId=${INST}&bar=${bar}&limit=100&after=${after}`
    )) as OkxRow[];
    if (!history.length) break;
    for (const row of history) {
      const candle = rowToCandle(row);
      byTime.set(candle.time, candle);
    }
    const oldest = history[history.length - 1][0];
    if (oldest === after) break;
    after = oldest;
    pages += 1;
  }

  return Array.from(byTime.values()).sort((a, b) => a.time - b.time).slice(-count);
}

export async function fetchOkxQuote(): Promise<Quote> {
  const data = (await request(`/market/ticker?instId=${INST}`)) as any[];
  const ticker = data[0];
  const last = Number(ticker.last);
  const open24h = Number(ticker.open24h);
  const bid = Number(ticker.bidPx);
  const ask = Number(ticker.askPx);
  const hasBook = Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid;
  const spread = hasBook ? ask - bid : null;
  const mid = hasBook ? (bid + ask) / 2 : last;
  return {
    symbol: INST,
    price: mid,
    changePercent: open24h ? ((last - open24h) / open24h) * 100 : null,
    high24h: Number(ticker.high24h),
    low24h: Number(ticker.low24h),
    source: 'OKX (PAXG/USDT)',
    updatedAt: Number(ticker.ts),
    bid: hasBook ? bid : null,
    ask: hasBook ? ask : null,
    spread,
    spreadPercent: spread !== null && mid ? (spread / mid) * 100 : null,
    delayed: false,
  };
}

export async function fetchOkxSeries(
  timeframe: Timeframe,
  count: number
): Promise<CandleSeries> {
  const candles = await fetchOkxCandles(timeframe, count);
  const closed = candles.filter((c) => c.closed);
  const lastClosedTime = closed.length ? closed[closed.length - 1].time * 1000 : 0;
  const lastUpdate = candles.length ? candles[candles.length - 1].time * 1000 : 0;
  return {
    candles,
    feed: { ...OKX_FEED, updatedAt: lastUpdate },
    lastClosedTime,
    lastUpdate,
  };
}
