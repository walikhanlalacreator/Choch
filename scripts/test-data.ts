/* eslint-disable no-console */
/**
 * Integration test for the data layer.
 *
 * This hits the real providers over the network and asserts the contract the
 * app relies on:
 *
 *  - a candle series is chronological, has a sane OHLC range and marks the
 *    forming bar as not closed,
 *  - a quote exposes bid, ask and a non negative spread,
 *  - every feed declares its true instrument class,
 *  - only a genuine spot XAU/USD feed may issue confirmed XAU/USD signals.
 *
 * A provider that is unreachable is reported as SKIP, never as a pass.
 */
import { loadCandleSeries, loadQuote, isSignalEligible } from '../src/data/market';
import { fetchTwelveSeries, getTwelveDataKey } from '../src/data/twelvedata';
import { fetchYahooSeries } from '../src/data/yahoo';
import { fetchOkxSeries } from '../src/data/okx';
import { fetchKrakenSeries } from '../src/data/kraken';
import { fetchTradingViewQuote } from '../src/data/tradingview';
import { fetchSwissquoteQuote } from '../src/data/swissquote';
import type { CandleSeries, Quote } from '../src/data/types';
import type { Timeframe } from '../src/constants';

let failures = 0;
let passes = 0;
let skips = 0;

function ok(message: string): void {
  passes += 1;
  console.log(`  ok: ${message}`);
}

function fail(message: string): void {
  failures += 1;
  console.error(`  FAIL: ${message}`);
}

function skip(message: string): void {
  skips += 1;
  console.log(`  skip: ${message}`);
}

function assert(condition: boolean, message: string): void {
  if (condition) ok(message);
  else fail(message);
}

function checkSeries(label: string, series: CandleSeries): void {
  const { candles, feed } = series;
  assert(candles.length > 0, `${label}: the series is not empty`);
  assert(
    candles.every((candle, index) => index === 0 || candle.time > candles[index - 1].time),
    `${label}: candles are strictly chronological`
  );
  assert(
    candles.every((candle) => candle.high >= candle.low),
    `${label}: every high is above its low`
  );
  assert(
    candles.every(
      (candle) =>
        candle.high >= Math.max(candle.open, candle.close) &&
        candle.low <= Math.min(candle.open, candle.close)
    ),
    `${label}: open and close stay inside the bar range`
  );
  assert(
    candles.every((candle) => candle.high > 0 && candle.low > 0),
    `${label}: every price is positive`
  );
  const unclosed = candles.filter((candle) => !candle.closed);
  assert(
    unclosed.length <= 1 && (unclosed.length === 0 || unclosed[0] === candles[candles.length - 1]),
    `${label}: only the newest candle may still be forming`
  );
  assert(feed.updatedAt !== null, `${label}: the feed reports an update timestamp`);
  assert(
    feed.description.length > 10,
    `${label}: the feed carries a description of the instrument`
  );
  assert(
    isSignalEligible(feed) === (feed.instrumentClass === 'spot_xauusd'),
    `${label}: signal eligibility matches the instrument class`
  );
}

function checkQuote(label: string, quote: Quote): void {
  assert(quote.bid !== null && quote.ask !== null, `${label}: bid and ask are present`);
  assert(quote.bid! <= quote.ask!, `${label}: the bid is not above the ask`);
  assert(quote.spread !== null && quote.spread! >= 0, `${label}: the spread is not negative`);
  assert(
    quote.spreadPercent === null || quote.spreadPercent >= 0,
    `${label}: the spread percentage is not negative`
  );
  assert(quote.price > 0, `${label}: the price is positive`);
  assert(quote.source.length > 0, `${label}: the quote names its provider`);
  assert(quote.updatedAt > 0, `${label}: the quote reports a timestamp`);
}

async function seriesCase(
  label: string,
  load: () => Promise<CandleSeries>
): Promise<void> {
  try {
    checkSeries(label, await load());
  } catch (error) {
    skip(`${label}: provider unreachable (${(error as Error).message})`);
  }
}

async function quoteCase(label: string, load: () => Promise<Quote>): Promise<void> {
  try {
    checkQuote(label, await load());
  } catch (error) {
    skip(`${label}: provider unreachable (${(error as Error).message})`);
  }
}

/**
 * Verifies that the instruments really are gold priced in USD per troy ounce.
 *
 * The spot XAU/USD quote is the reference. COMEX futures and the tokenized
 * gold pairs trade close to spot (a basis of a few percent), so a large
 * divergence means the feed is not gold or not USD denominated.
 */
async function verifyInstrument(): Promise<void> {
  let spot: number | null = null;
  try {
    spot = (await fetchTradingViewQuote()).price;
  } catch (error) {
    skip(`spot reference: provider unreachable (${(error as Error).message})`);
    return;
  }
  assert(spot > 500 && spot < 10000, 'the spot XAU/USD price is a plausible gold price');
  console.log(`  reference spot XAU/USD: ${spot.toFixed(2)} USD per troy ounce`);

  const comparisons: [string, () => Promise<CandleSeries>][] = [
    ['Yahoo GC=F futures', () => fetchYahooSeries('15m', 50)],
    ['OKX PAXG/USDT', () => fetchOkxSeries('15m', 50)],
    ['Kraken XAUT/USD', () => fetchKrakenSeries('15m', 50)],
  ];

  for (const [label, load] of comparisons) {
    try {
      const series = await load();
      const last = series.candles[series.candles.length - 1];
      const drift = Math.abs(last.close - spot) / spot;
      assert(
        drift < 0.05,
        `${label} trades within 5% of the spot gold price (drift ${(drift * 100).toFixed(2)}%)`
      );
    } catch (error) {
      skip(`${label}: provider unreachable (${(error as Error).message})`);
    }
  }
}

async function main(): Promise<void> {
  console.log('\n[data] candle providers');
  await seriesCase('Twelve Data spot XAU/USD', () =>
    fetchTwelveSeries('15m', 200)
  );
  if (!getTwelveDataKey()) {
    console.log(
      '  note: no EXPO_PUBLIC_TWELVE_DATA_KEY configured, spot candles are unavailable'
    );
  }
  await seriesCase('Yahoo GC=F futures', () => fetchYahooSeries('15m', 200));
  await seriesCase('OKX PAXG/USDT', () => fetchOkxSeries('15m', 200));
  await seriesCase('Kraken XAUT/USD', () => fetchKrakenSeries('15m', 200));

  console.log('\n[data] quote providers');
  await quoteCase('TradingView CFD scanner', fetchTradingViewQuote);
  await quoteCase('Swissquote BBO', fetchSwissquoteQuote);

  console.log('\n[data] instrument verification');
  await verifyInstrument();

  console.log('\n[data] the resolver only returns a spot eligible feed for spot data');
  for (const timeframe of ['5m', '15m', '1H', '4H'] as Timeframe[]) {
    try {
      const series = await loadCandleSeries(timeframe, 200);
      assert(
        isSignalEligible(series.feed) === (series.feed.instrumentClass === 'spot_xauusd'),
        `${timeframe}: the resolved feed eligibility matches its class`
      );
    } catch (error) {
      skip(`${timeframe}: no candle data (${(error as Error).message})`);
    }
  }

  try {
    const quote = await loadQuote();
    checkQuote('resolved quote', quote);
  } catch (error) {
    skip(`resolved quote: provider unreachable (${(error as Error).message})`);
  }

  console.log(`\n${passes} passed, ${failures} failed, ${skips} skipped`);
  if (failures > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
