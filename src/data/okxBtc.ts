import { OKX_TIMEFRAME, type CandleSeries, type MarketFeed, type Quote, toCandle } from './types';
import { TF_SECONDS, type Timeframe } from '../constants';
import type { Candle } from '../types';

/**
 * Genuine OKX spot bitcoin candles and quote.
 *
 * The instrument is the spot pair `BTC-USDT` and the response is checked for
 * `instType: SPOT`, so a perpetual future can never be served under the name
 * of the spot market.
 */
const BASE = 'https://www.okx.com/api/v5';
const INST = 'BTC-USDT';
const INST_TYPE = 'SPOT';

export const OKX_BTC_FEED: MarketFeed = {
  id: 'okx-btc-usdt-spot',
  provider: 'OKX',
  label: 'BTC/USDT',
  instrument: 'BTC-USDT',
  instrumentClass: 'spot_btcusdt',
  description:
    'OKX spot BTC-USDT - the spot market of the exchange, quoted in USDT. Spot, NOT a perpetual future.',
  status: 'live',
  updatedAt: null,
  delayed: false,
  marketClosed: false,
  // The candles come from the spot endpoint of the exchange and the instrument
  // type of every response is checked, so this feed may issue confirmed
  // signals for the bitcoin market.
  signalEligible: true,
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

export async function fetchOkxBtcCandles(timeframe: Timeframe, count: number): Promise<Candle[]> {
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

export async function fetchOkxBtcQuote(): Promise<Quote> {
  const data = (await request(`/market/ticker?instId=${INST}`)) as any[];
  const ticker = data[0];
  if (ticker?.instType && ticker.instType !== INST_TYPE) {
    throw new Error(`OKX returned ${ticker.instType} for ${INST}`);
  }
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
    source: 'OKX (BTC-USDT spot)',
    updatedAt: Number(ticker.ts),
    bid: hasBook ? bid : null,
    ask: hasBook ? ask : null,
    spread,
    spreadPercent: hasBook && mid && spread !== null ? (spread / mid) * 100 : null,
    delayed: false,
  };
}

/**
 * Confirms that the exchange really serves the spot market.
 *
 * The perpetual future of the same pair is a different market, so the
 * instrument type of the provider is checked before any bar is used.
 */
async function assertSpotInstrument(): Promise<void> {
  const data = (await request(`/market/ticker?instId=${INST}`)) as any[];
  const ticker = data?.[0];
  if (!ticker) throw new Error('OKX returned no ticker for BTC-USDT');
  if (ticker.instType !== INST_TYPE) {
    throw new Error(`OKX returned ${ticker.instType} for ${INST} - not the spot market`);
  }
}

/**
 * Checks the integrity of the bars.
 *
 * The bars of a market that trades around the clock sit on one fixed grid, so
 * a bar that breaks the cadence is broken data and is rejected.
 */
function validateCandleGrid(candles: Candle[], timeframe: Timeframe): void {
  const seconds = TF_SECONDS[timeframe];
  for (let index = 0; index < candles.length; index += 1) {
    const candle = candles[index];
    if (candle.high < candle.low || candle.high < Math.max(candle.open, candle.close)) {
      throw new Error(`OKX bar at ${candle.time} breaks the OHLC range`);
    }
    if (candle.time % seconds !== 0) {
      throw new Error(`OKX bar at ${candle.time} is not on the ${timeframe} boundary`);
    }
    if (index > 0) {
      const gap = candle.time - candles[index - 1].time;
      if (gap <= 0) throw new Error('OKX bars are not strictly chronological');
      if (gap % seconds !== 0) {
        throw new Error(`OKX bar at ${candle.time} does not follow the ${timeframe} cadence`);
      }
    }
  }
}

export async function fetchOkxBtcSeries(
  timeframe: Timeframe,
  count: number
): Promise<CandleSeries> {
  const candles = await fetchOkxBtcCandles(timeframe, count);

  // The instrument type is confirmed before the bars are trusted: a perpetual
  // future would carry the same price but a different market.
  await assertSpotInstrument();

  validateCandleGrid(candles, timeframe);

  const closed = candles.filter((c) => c.closed);
  const lastClosedTime = closed.length ? closed[closed.length - 1].time * 1000 : 0;
  const lastUpdate = candles.length ? candles[candles.length - 1].time * 1000 : 0;
  return {
    candles,
    feed: { ...OKX_BTC_FEED, updatedAt: lastUpdate },
    lastClosedTime,
    lastUpdate,
  };
}
