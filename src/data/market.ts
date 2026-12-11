import { fetchOkxSeries } from './okx';
import { fetchKrakenSeries } from './kraken';
import { fetchSpotProxySeries } from './spotProxy';
import { fetchSpotProxyQuote } from './spotQuote';
import { fetchTwelveSeries, getTwelveDataKey } from './twelvedata';
import { fetchTradingViewQuote } from './tradingview';
import { fetchSwissquoteQuote } from './swissquote';
import { fetchYahooSeries } from './yahoo';
import { fetchOkxBtcSeries, fetchOkxBtcQuote } from './okxBtc';
import type { CandleSeries, MarketFeed, Quote } from './types';
import type { Timeframe } from '../constants';
import { DEFAULT_INSTRUMENT_ID, type InstrumentId } from './instruments';

/**
 * Candle feed priority:
 *
 * 1. TradingView spot proxy - genuine spot candles served by the app's own
 *    server, so the browser never runs into the provider's origin
 *    restriction. Signal eligible.
 * 2. Twelve Data spot XAU/USD - genuine spot FX pair, also signal eligible.
 *    Requires a free API key.
 * 3. Yahoo COMEX gold futures (GC=F) - real gold market data, clearly labelled
 *    as futures. Used for structure research, never sold as spot.
 * 4. OKX PAXG / Kraken XAUT - tokenized gold. Clearly labelled, no confirmed
 *    XAU/USD signals.
 *
 * Bitcoin has its own chain. The spot proxy is the primary source and the
 * OKX spot market `BTC-USDT` is the fallback. A perpetual future is never
 * used and never labelled as spot.
 */
export async function loadCandleSeries(
  timeframe: Timeframe,
  count: number,
  instrumentId: InstrumentId = DEFAULT_INSTRUMENT_ID
): Promise<CandleSeries> {
  if (instrumentId === 'btcusdt') {
    const btcErrors: string[] = [];
    try {
      return await fetchSpotProxySeries(timeframe, count, 'btcusdt');
    } catch (error) {
      btcErrors.push(`TradingView BINANCE spot: ${(error as Error).message}`);
    }
    try {
      return await fetchOkxBtcSeries(timeframe, count);
    } catch (error) {
      btcErrors.push(`OKX BTC-USDT spot: ${(error as Error).message}`);
    }
    throw new Error(`BTC/USDT candle data unavailable - ${btcErrors.join(' | ')}`);
  }

  const errors: string[] = [];

  try {
    return await fetchSpotProxySeries(timeframe, count, instrumentId);
  } catch (error) {
    errors.push(`TradingView OANDA: ${(error as Error).message}`);
  }

  if (getTwelveDataKey()) {
    try {
      return await fetchTwelveSeries(timeframe, count);
    } catch (error) {
      errors.push(`Twelve Data: ${(error as Error).message}`);
    }
  } else {
    errors.push('Twelve Data: no API key configured (EXPO_PUBLIC_TWELVE_DATA_KEY)');
  }

  try {
    return await fetchYahooSeries(timeframe, count);
  } catch (error) {
    errors.push(`Yahoo GC=F: ${(error as Error).message}`);
  }

  try {
    return await fetchOkxSeries(timeframe, count);
  } catch (error) {
    errors.push(`OKX PAXG: ${(error as Error).message}`);
  }

  try {
    return await fetchKrakenSeries(timeframe, count);
  } catch (error) {
    errors.push(`Kraken XAUT: ${(error as Error).message}`);
  }

  throw new Error(`XAU/USD candle data unavailable - ${errors.join(' | ')}`);
}

/**
 * Quote priority:
 * 1. Spot quote through the app's own server - genuine spot XAU/USD bid/ask.
 * 2. TradingView CFD scanner - genuine spot XAU/USD bid and ask.
 * 3. Swissquote BBO - genuine spot XAU/USD bid and ask.
 */
export async function loadQuote(
  instrumentId: InstrumentId = DEFAULT_INSTRUMENT_ID
): Promise<Quote> {
  if (instrumentId === 'btcusdt') {
    const btcErrors: string[] = [];
    try {
      return await fetchSpotProxyQuote('btcusdt');
    } catch (error) {
      btcErrors.push(`OKX spot quote proxy: ${(error as Error).message}`);
    }
    try {
      return await fetchOkxBtcQuote();
    } catch (error) {
      btcErrors.push(`OKX BTC-USDT spot: ${(error as Error).message}`);
    }
    throw new Error(`Spot BTC/USDT quote unavailable - ${btcErrors.join(' | ')}`);
  }

  const errors: string[] = [];
  try {
    return await fetchSpotProxyQuote(instrumentId);
  } catch (error) {
    errors.push(`TradingView spot quote proxy: ${(error as Error).message}`);
  }
  try {
    return await fetchTradingViewQuote();
  } catch (error) {
    errors.push(`TradingView: ${(error as Error).message}`);
  }
  try {
    return await fetchSwissquoteQuote();
  } catch (error) {
    errors.push(`Swissquote: ${(error as Error).message}`);
  }
  throw new Error(`Spot XAU/USD quote unavailable - ${errors.join(' | ')}`);
}

/**
 * True when the feed behind the series may issue confirmed signals.
 *
 * The feed has to be a genuine spot feed of the market that is selected, so
 * a BTC feed may not issue gold signals and a gold feed may not issue bitcoin
 * signals.
 */
export function isSignalEligible(
  feed: MarketFeed | null | undefined,
  instrumentId: InstrumentId = DEFAULT_INSTRUMENT_ID
): boolean {
  if (!feed?.signalEligible) return false;
  if (instrumentId === 'btcusdt') return feed.instrumentClass === 'spot_btcusdt';
  return feed.instrumentClass === 'spot_xauusd';
}
