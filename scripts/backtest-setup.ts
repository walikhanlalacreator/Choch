/* eslint-disable no-console */
/**
 * The Phase 3 setup backtest.
 *
 * It replays the real history of the resolved feed and trades every setup the
 * Phase 3 engine produces, with the live spread, a slippage allowance and a
 * structural stop. The numbers are reported as they are: there is no claim of
 * an edge, the sample is small and the single series stands in for the higher
 * timeframes.
 */
import { loadCandleSeries, loadQuote } from '../src/data/market';
import { runSetupBacktest, SETUP_TRADE_MODEL } from '../src/engine/setupBacktest';
import { TIMEFRAMES, type Timeframe } from '../src/constants';
import type { Candle } from '../src/types';

const HISTORY: Record<Timeframe, number> = {
  '5m': 5000,
  '15m': 5000,
  '1H': 5000,
  '4H': 3000,
};

/** The frames that sit above the execution timeframe. */
const HIGHER: Record<Timeframe, Timeframe[]> = {
  '5m': ['15m', '1H', '4H'],
  '15m': ['1H', '4H'],
  '1H': ['4H'],
  '4H': [],
};

async function main(): Promise<void> {
  let spread = 0.3;
  let spreadSource = 'the conservative default';

  try {
    const quote = await loadQuote();
    if (quote.spread) {
      spread = quote.spread;
      spreadSource = `${quote.source} (${quote.spreadPercent?.toFixed(3) ?? '--'}%)`;
    }
  } catch (error) {
    console.log(`No live quote available (${(error as Error).message}), using the default spread`);
  }
  console.log(`Spread used: ${spread.toFixed(2)} USD from ${spreadSource}`);
  console.log(`Trade model: ${SETUP_TRADE_MODEL}`);

  for (const timeframe of TIMEFRAMES) {
    let series;
    try {
      series = await loadCandleSeries(timeframe, HISTORY[timeframe]);
    } catch (error) {
      console.log(`\n=== ${timeframe}: data unavailable (${(error as Error).message}) ===`);
      continue;
    }

    const higher: Partial<Record<Timeframe, Candle[]>> = {};
    for (const key of HIGHER[timeframe]) {
      try {
        const higherSeries = await loadCandleSeries(key, HISTORY[key]);
        higher[key] = higherSeries.candles;
      } catch (error) {
        console.log(
          `  note: the ${key} series is unavailable (${(error as Error).message}), the structure check runs without it`
        );
      }
    }

    const result = runSetupBacktest(series.candles, timeframe, {
      spread,
      slippage: 0.1,
      higherTimeframes: higher,
    });
    const from = new Date(series.candles[0].time * 1000).toISOString().slice(0, 10);
    const to = new Date(series.candles[series.candles.length - 1].time * 1000)
      .toISOString()
      .slice(0, 10);

    console.log(`\n=== ${timeframe} | ${series.feed.provider} ${series.feed.instrument} ===`);
    console.log(`class              : ${series.feed.instrumentClass}`);
    console.log(`range              : ${from} -> ${to} (${result.bars} candles)`);
    console.log(`confirmed CHoCH    : ${result.confirmedChoCH}`);
    console.log(
      `setups traded      : ${result.tradeCount} (evaluated ${result.evaluatedSetups} setups on ${result.signalBars} bars)`
    );
    console.log(`no entry           : ${result.noEntry}`);
    console.log(
      `win rate           : ${
        result.winRate === null ? 'n/a' : `${result.winRate.toFixed(1)}%`
      } (${result.wins}W / ${result.losses}L / ${result.breakevens}BE)`
    );
    console.log(
      `R metrics          : total ${result.totalR.toFixed(2)}R · avg ${
        result.averageR === null ? '--' : result.averageR.toFixed(3)
      }R · avg win ${
        result.averageWinR === null ? '--' : result.averageWinR.toFixed(2)
      }R · avg loss ${result.averageLossR === null ? '--' : result.averageLossR.toFixed(2)}R`
    );
    console.log(
      `max drawdown       : ${result.maxDrawdownR.toFixed(2)}R · profit factor ${
        result.profitFactor === null ? 'n/a' : result.profitFactor.toFixed(2)
      }`
    );
    console.log(
      `in-sample (60%)    : ${result.inSample.trades} trades · ${
        result.inSample.winRate === null ? 'n/a' : `${result.inSample.winRate.toFixed(1)}%`
      } · ${result.inSample.totalR.toFixed(2)}R`
    );
    console.log(
      `out-of-sample (40%): ${result.outOfSample.trades} trades · ${
        result.outOfSample.winRate === null ? 'n/a' : `${result.outOfSample.winRate.toFixed(1)}%`
      } · ${result.outOfSample.totalR.toFixed(2)}R`
    );
    const topReasons = Object.entries(result.rejected)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);
    for (const [reason, count] of topReasons) {
      console.log(`  rejected ${String(count).padStart(3)}x : ${reason}`);
    }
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
