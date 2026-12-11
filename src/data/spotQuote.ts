import { resolveServerBaseUrl } from './serverUrl';
import type { Quote } from './types';
import { DEFAULT_INSTRUMENT_ID, type InstrumentId } from './instruments';

/**
 * Genuine spot quote served by the app's own dev server.
 *
 * The TradingView CFD scanner publishes a real two sided market for the spot
 * gold pair, but browsers on the public preview origin are sometimes
 * refused by it. The dev server performs the same request server side, so the
 * header shows the broker bid/ask instead of a blank price.
 */
const ENDPOINT = '/api/spot-quote';

function resolveBaseUrl(): string {
  return resolveServerBaseUrl();
}

interface SpotQuoteResponse {
  symbol?: string;
  price?: number;
  bid?: number | null;
  ask?: number | null;
  spread?: number | null;
  spreadPercent?: number | null;
  high24h?: number | null;
  low24h?: number | null;
  source?: string;
  delayed?: boolean;
  updatedAt?: number;
  error?: string;
}

export async function fetchSpotProxyQuote(
  instrumentId: InstrumentId = DEFAULT_INSTRUMENT_ID
): Promise<Quote> {
  const url = `${resolveBaseUrl()}${ENDPOINT}?instrument=${encodeURIComponent(instrumentId)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let payload: SpotQuoteResponse;
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    payload = (await response.json()) as SpotQuoteResponse;
  } finally {
    clearTimeout(timer);
  }

  if (payload?.error) throw new Error(payload.error);

  const price = Number(payload?.price);
  if (!Number.isFinite(price) || price <= 0) throw new Error('invalid spot price');

  const bid = Number.isFinite(Number(payload?.bid)) ? Number(payload?.bid) : null;
  const ask = Number.isFinite(Number(payload?.ask)) ? Number(payload?.ask) : null;

  return {
    symbol: payload?.symbol ?? 'XAUUSD',
    price,
    changePercent: null,
    high24h: Number.isFinite(Number(payload?.high24h)) ? Number(payload?.high24h) : null,
    low24h: Number.isFinite(Number(payload?.low24h)) ? Number(payload?.low24h) : null,
    source: payload?.source ?? 'TradingView',
    updatedAt: payload?.updatedAt ?? Date.now(),
    bid,
    ask,
    spread: Number.isFinite(Number(payload?.spread)) ? Number(payload?.spread) : null,
    spreadPercent: Number.isFinite(Number(payload?.spreadPercent))
      ? Number(payload?.spreadPercent)
      : null,
    delayed: Boolean(payload?.delayed),
  };
}
