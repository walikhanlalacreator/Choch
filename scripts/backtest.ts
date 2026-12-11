/* eslint-disable no-console */
import { loadCandleSeries, loadQuote } from '../src/data/market';
import { runBacktest } from '../src/engine/backtest';
import { TIMEFRAMES, type Timeframe } from '../src/constants';

const timeframes: Timeframe[] = TIMEFRAMES;

/**
 * Candle counts per timeframe. Yahoo serves 5m/15m for at most 60 days and
 * 1h for 2 years, so the request is capped by the provider and not by the
 * backtest.
 */
const HISTORY: Record<Timeframe, number> = {
  '5m': 5000,
  '15m': 5000,
  '1H': 5000,
  '4H': 3000,
};

let spread = 0.3;

async function main(): Promise<void> {
  try {
    const quote = await loadQuote();
    if (quote.spread) {
      spread = quote.spread;
      console.log(
        `Live spot spread from ${quote.source}: ${spread.toFixed(2)} USD (${(
          quote.spreadPercent ?? 0
        ).toFixed(3)}%)`
      );
    }
  } catch (error) {
    console.log(`No live quote available (${(error as Error).message}), using default spread`);
  }

  for (const timeframe of timeframes) {
    let series;
    try {
      series = await loadCandleSeries(timeframe, HISTORY[timeframe]);
    } catch (error) {
      console.log(`\n=== ${timeframe}: data unavailable (${(error as Error).message}) ===`);
      continue;
    }

    const result = runBacktest(series.candles, timeframe, { spread });
    const from = new Date(result.from * 1000).toISOString().slice(0, 10);
    const to = new Date(result.to * 1000).toISOString().slice(0, 10);

    console.log(`\n=== ${timeframe} | ${series.feed.provider} ${series.feed.instrument} ===`);
    console.log(`class             : ${series.feed.instrumentClass}`);
    console.log(`range             : ${from} -> ${to} (${result.bars} candles)`);
    console.log(`confirmed sweeps  : ${result.confirmedSweeps}`);
    console.log(`potential sweeps  : ${result.potentialSweeps}`);
    console.log(`false breakouts   : ${result.falseBreakouts}`);
    console.log(
      `CHoCH confirmed   : ${result.confirmedChoCH} (bullish ${result.bullish} / bearish ${result.bearish})`
    );
    console.log(`invalid setups    : ${result.invalidSetups} ${JSON.stringify(result.invalidByReason)}`);
    console.log(
      `follow-through    : ${result.successful}/${result.evaluated} = ${
        result.followThroughRate === null ? 'n/a' : `${result.followThroughRate.toFixed(1)}%`
      } (not a win rate)`
    );
    console.log(
      `trade model       : ${result.tradeCount} trades · win rate ${
        result.winRate === null ? 'n/a' : `${result.winRate.toFixed(1)}%`
      } · ${result.wins}W/${result.losses}L`
    );
    console.log(
      `R metrics         : total ${result.totalR.toFixed(2)}R · avg ${
        result.averageR === null ? '--' : result.averageR.toFixed(3)
      }R · max DD ${result.maxDrawdownR.toFixed(2)}R · PF ${
        result.profitFactor === null ? 'n/a' : result.profitFactor.toFixed(2)
      }`
    );
    console.log(
      `in-sample         : ${result.inSample.trades} trades · ${
        result.inSample.winRate === null ? 'n/a' : `${result.inSample.winRate.toFixed(1)}%`
      } · ${result.inSample.totalR.toFixed(2)}R`
    );
    console.log(
      `out-of-sample     : ${result.outOfSample.trades} trades · ${
        result.outOfSample.winRate === null ? 'n/a' : `${result.outOfSample.winRate.toFixed(1)}%`
      } · ${result.outOfSample.totalR.toFixed(2)}R`
    );
    for (const regime of result.byRegime) {
      console.log(
        `  regime ${regime.regime.padEnd(42)} trades ${String(regime.trades).padStart(3)} · win ${
          regime.winRate === null ? '--' : `${regime.winRate.toFixed(0)}%`
        } · ${regime.totalR.toFixed(2)}R`
      );
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
