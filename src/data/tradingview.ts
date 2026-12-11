import type { MarketFeed, Quote } from './types';

/**
 * Genuine spot XAU/USD quotes (bid + ask) from the TradingView CFD scanner.
 *
 * The scanner is the public endpoint that powers TradingView's own screener.
 * It publishes a two sided market for the real spot gold pair, sourced from
 * OANDA / FX_IDC / Pepperstone. It does not serve candle history, only quotes.
 */
const SCANNER = 'https://scanner.tradingview.com/cfd/scan';

const TICKERS = ['OANDA:XAUUSD', 'FX_IDC:XAUUSD', 'PEPPERSTONE:XAUUSD'];

export const TRADINGVIEW_FEED: MarketFeed = {
  id: 'tradingview-cfd-xauusd',
  provider: 'TradingView CFD scanner',
  label: 'XAU/USD',
  instrument: 'OANDA:XAUUSD',
  instrumentClass: 'spot_xauusd',
  description: 'Live spot XAU/USD CFD quote with bid and ask',
  status: 'live',
  updatedAt: null,
  delayed: false,
  marketClosed: false,
  signalEligible: false,
};

interface ScannerRow {
  s: string;
  d: (string | number | null)[];
}

async function scan(): Promise<ScannerRow[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    // The scanner rejects a browser preflight for "Content-Type:
    // application/json", so the body is sent as text/plain. That is a CORS
    // simple request: no preflight, no blocked header.
    const response = await fetch(SCANNER, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=UTF-8',
      },
      body: JSON.stringify({
        symbols: { tickers: TICKERS, query: { types: [] } },
        columns: ['name', 'close', 'bid', 'ask', 'description', 'update_mode', 'high', 'low'],
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    const rows = (payload?.data ?? []) as ScannerRow[];
    if (!rows.length) throw new Error('no rows');
    return rows;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Returns the best available spot bid/ask. When several brokers disagree the
 * tightest spread is preferred, because that is the most executable quote.
 */
export async function fetchTradingViewQuote(): Promise<Quote> {
  const rows = await scan();
  const quotes = rows
    .map((row) => {
      const [name, close, bid, ask, description, updateMode, high, low] = row.d;
      const bidValue = Number(bid);
      const askValue = Number(ask);
      const closeValue = Number(close);
      const valid =
        Number.isFinite(bidValue) &&
        Number.isFinite(askValue) &&
        bidValue > 0 &&
        askValue >= bidValue;
      return {
        row,
        name: String(name ?? 'XAUUSD'),
        description: String(description ?? ''),
        updateMode: String(updateMode ?? ''),
        close: Number.isFinite(closeValue) ? closeValue : (bidValue + askValue) / 2,
        bid: valid ? bidValue : null,
        ask: valid ? askValue : null,
        high: Number.isFinite(Number(high)) ? Number(high) : null,
        low: Number.isFinite(Number(low)) ? Number(low) : null,
      };
    })
    .filter((entry) => entry.close > 0);

  if (!quotes.length) throw new Error('TradingView scanner returned no XAU/USD quote');

  const twoSided = quotes.filter((entry) => entry.bid !== null && entry.ask !== null);
  const pool = twoSided.length ? twoSided : quotes;
  const best = pool.reduce((acc, entry) => {
    if (!acc) return entry;
    const accSpread = (acc.ask as number) - (acc.bid as number);
    const entrySpread = (entry.ask as number) - (entry.bid as number);
    return entrySpread < accSpread ? entry : acc;
  }, pool[0]);

  const bid = best.bid;
  const ask = best.ask;
  const spread = bid !== null && ask !== null ? ask - bid : null;
  const mid = bid !== null && ask !== null ? (bid + ask) / 2 : best.close;

  return {
    symbol: best.name,
    price: mid,
    changePercent: null,
    high24h: best.high,
    low24h: best.low,
    source: `TradingView · ${best.row.s}`,
    updatedAt: Date.now(),
    bid,
    ask,
    spread,
    spreadPercent: spread !== null && mid ? (spread / mid) * 100 : null,
    delayed: best.updateMode === 'endofday' || best.updateMode === 'delayed',
  };
}
