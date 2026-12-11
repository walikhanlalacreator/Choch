/* eslint-disable no-console */
/**
 * Baseline benchmark of the per-update frontend cost.
 *
 * The app recomputes a number of derived structures whenever the candle
 * series changes. With a live tick every second this is the hot path, so it
 * has to be measured.
 */
import { ChoCHDetector } from '../src/engine/detector';
import { evaluateSignal } from '../src/engine/mtf';
import { buildInstitutionalRead } from '../src/engine/institutional';
import { runBacktest } from '../src/engine/backtest';
import { runSetupBacktest } from '../src/engine/setupBacktest';
import { evaluateSetup } from '../src/engine/setupSignal';
import { loadCandleSeries } from '../src/data/market';
import type { Timeframe } from '../src/constants';

const TIMEFRAME = (process.env.TF || '15m') as Timeframe;

function time(label: string, fn: () => unknown, runs = 20): number {
  fn();
  const started = performance.now();
  for (let i = 0; i < runs; i += 1) fn();
  const elapsed = (performance.now() - started) / runs;
  console.log(`  ${label.padEnd(34)} ${elapsed.toFixed(2)} ms`);
  return elapsed;
}

console.log(`\n[bench] per-update cost · ${TIMEFRAME}`);

const series = await loadCandleSeries(TIMEFRAME, 600);
console.log(`  candles: ${series.candles.length}`);

const detector = ChoCHDetector.replay(series.candles);
const snapshot = detector.getSnapshot();

let total = 0;
total += time('ChoCHDetector.replay(600)', () => ChoCHDetector.replay(series.candles));
total += time('runBacktest(600)', () => runBacktest(series.candles, TIMEFRAME, { spread: 0.3 }));
total += time('runSetupBacktest(600)', () => runSetupBacktest(series.candles, TIMEFRAME, { spread: 0.3 }));
total += time('buildInstitutionalRead', () =>
  buildInstitutionalRead({
    candles: series.candles,
    swings: snapshot.swings,
    sweeps: snapshot.sweeps,
    chochs: snapshot.chochs,
    price: series.candles[series.candles.length - 1].close,
    timeframe: TIMEFRAME,
    liquidity: undefined,
  })
);
total += time('evaluateSetup', () =>
  evaluateSetup({
    candles: series.candles,
    swings: snapshot.swings,
    sweeps: snapshot.sweeps,
    chochs: snapshot.chochs,
    activeSetup: snapshot.activeSetup,
    timeframe: TIMEFRAME,
    executionTimeframe: '5m',
    price: series.candles[series.candles.length - 1].close,
    spread: 0.3,
    slippage: 0.1,
    mtf: { frames: [], complete: false, majorBias: 'range' },
    sync: { ok: true, issues: [] },
  })
);
total += time('evaluateSignal (mtf)', () =>
  evaluateSignal('bullish', { frames: [], complete: false, majorBias: 'range' }, TIMEFRAME)
);

console.log(`  ${'TOTAL'.padEnd(34)} ${total.toFixed(2)} ms per update`);
