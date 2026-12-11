'use strict';

/**
 * The shared parts of the spot XAU/USD provider adapter.
 *
 * The REST endpoint and the live stream hub have to agree on every detail of
 * a series, so the constants, the validation and the finalisation live here
 * and both sides require this module. Keeping them in one place also keeps the
 * two modules free of a circular import.
 */

/**
 * The instruments the server serves.
 *
 * Every market has its own provider symbol, its own instrument class and its
 * own trading rules. The class decides whether the app may publish confirmed
 * signals for the market, so a market whose class is not `spot_*` never
 * produces a confirmed signal.
 */
const INSTRUMENTS = {
  xauusd: {
    id: 'xauusd',
    symbol: 'OANDA:XAUUSD',
    instrumentClass: 'spot_xauusd',
    label: 'XAU/USD',
    description: 'TradingView OANDA:XAUUSD spot FX candles (USD per troy ounce)',
    provider: 'TradingView',
    /** the market closes over the weekend and during the daily session break */
    continuous: false,
  },
  btcusdt: {
    id: 'btcusdt',
    symbol: 'BINANCE:BTCUSDT',
    instrumentClass: 'spot_btcusdt',
    label: 'BTC/USDT',
    description: 'TradingView BINANCE:BTCUSDT spot crypto candles (USDT per coin)',
    provider: 'TradingView',
    /** bitcoin trades around the clock, so there is no session closure */
    continuous: true,
  },
};

const DEFAULT_INSTRUMENT = 'xauusd';

function getInstrument(instrumentId) {
  const id = Object.prototype.hasOwnProperty.call(INSTRUMENTS, instrumentId)
    ? instrumentId
    : DEFAULT_INSTRUMENT;
  return INSTRUMENTS[id];
}

const TV_WS_URL = 'wss://data.tradingview.com/socket.io/websocket?from=chart%2FXAUUSD%2F';
const TV_ORIGIN = 'https://www.tradingview.com';
const TV_SYMBOL = INSTRUMENTS.xauusd.symbol;

/** Bar intervals supported by this adapter, in TradingView resolution units. */
const RESOLUTION = { '5m': '5', '15m': '15', '1H': '60', '4H': '240' };

/** Seconds per supported interval, used for boundary and freshness checks. */
const INTERVAL_SECONDS = { '5m': 300, '15m': 900, '1H': 3600, '4H': 14400 };

/**
 * The shortest gap that may separate two grids.
 *
 * The bar grid of the provider follows the opening time of its FX session,
 * which follows the daylight saving time of its own country. The grid
 * therefore moves by one hour twice a year, and it only ever moves while the
 * market is closed. A gap of less than six hours can never be a market
 * closure, so a bar that moves to another grid inside such a gap is broken
 * data and is dropped.
 */
const MIN_GRID_SHIFT_GAP = 6 * 60 * 60;

function isSupportedInterval(interval) {
  return Object.prototype.hasOwnProperty.call(RESOLUTION, interval);
}

/**
 * Validates the raw TradingView series and converts it into verified candles.
 *
 * Every bar must
 *  - carry a positive, well formed OHLC range,
 *  - sit on a boundary that is a whole number of minutes,
 *  - be separated from the previous bar by a whole number of intervals.
 *
 * The boundary of a bar is not fixed. The FX session of the provider opens at
 * a time that follows the daylight saving time of its own country, so the
 * grid of the bars moves by one hour twice a year. A long series therefore
 * carries more than one grid: a block of bars that share one offset inside
 * the interval. A new grid may only begin where the market was closed, so a
 * bar that moves to another grid while the market is running is dropped
 * instead of being trusted.
 *
 * Keeping the newest bars matters more than keeping a single grid: a series
 * that only holds the old grid looks complete but is weeks out of date, and
 * an out of date frame is the most dangerous kind of wrong data.
 */
function toVerifiedCandles(series, interval, instrumentId = DEFAULT_INSTRUMENT) {
  const seconds = INTERVAL_SECONDS[interval];
  if (!seconds) throw new Error(`Unsupported interval: ${interval}`);
  if (!Array.isArray(series) || !series.length) throw new Error('empty series');
  const instrument = getInstrument(instrumentId);

  const bars = [];
  for (const bar of series) {
    const time = Number(bar[0]);
    const open = Number(bar[1]);
    const high = Number(bar[2]);
    const low = Number(bar[3]);
    const close = Number(bar[4]);
    const volume = bar.length > 5 ? Number(bar[5]) : undefined;

    if (![time, open, high, low, close].every((value) => Number.isFinite(value))) continue;
    if (open <= 0 || high <= 0 || low <= 0 || close <= 0) continue;
    if (high < low) continue;
    if (high < Math.max(open, close) || low > Math.min(open, close)) continue;

    const offset = ((time % seconds) + seconds) % seconds;
    if (offset % 60 !== 0) continue;

    bars.push({
      time,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) ? volume : undefined,
    });
  }
  if (!bars.length) throw new Error('no valid bars in TradingView series');

  // The bars are grouped into runs of bars that share one boundary. Two bars
  // that share a boundary are always a whole number of intervals apart, so a
  // run is a continuous block of one grid.
  const runs = [];
  for (const bar of bars) {
    const offset = ((bar.time % seconds) + seconds) % seconds;
    const current = runs[runs.length - 1];
    if (current && current.offset === offset) {
      current.bars.push(bar);
      continue;
    }
    runs.push({ offset, bars: [bar] });
  }

  // A run is only kept when it continues the current grid, or when it is a
  // new grid that starts after a genuine market closure. The decision is
  // taken for the whole run, so a foreign block of bars can not sneak back
  // in through the next gap.
  const candles = [];
  let grid = null;
  for (const run of runs) {
    const first = run.bars[0];
    const previous = candles[candles.length - 1];
    if (previous) {
      const gap = first.time - previous.time;
      if (gap <= 0) continue;
      if (run.offset === grid) {
        // The grid resumes after foreign bars. The spacing has to catch up.
        if (gap % seconds !== 0) continue;
      } else if (instrument.continuous) {
        // A market that trades around the clock has one fixed grid. A bar that
        // sits on another grid is broken data and is dropped.
        continue;
      } else {
        // The grid only moves while the market is closed.
        if (gap < MIN_GRID_SHIFT_GAP) continue;
        grid = run.offset;
      }
    } else {
      grid = run.offset;
    }
    for (let index = 0; index < run.bars.length; index += 1) {
      const bar = run.bars[index];
      if (index > 0) {
        const previousBar = run.bars[index - 1];
        const gap = bar.time - previousBar.time;
        if (gap <= 0 || gap % seconds !== 0) continue;
      }
      candles.push(bar);
    }
  }
  if (!candles.length) throw new Error('no valid bars in TradingView series');
  return candles;
}

/**
 * Removes the still forming bar and reports the provider timestamp of the
 * newest closed bar.
 */
function finalizeCandles(candles, interval, nowMs = Date.now()) {
  const seconds = INTERVAL_SECONDS[interval];
  const nowSeconds = Math.floor(nowMs / 1000);
  const out = candles.map((candle) => ({ ...candle, closed: true }));
  const last = out[out.length - 1];
  if (last && nowSeconds - last.time < seconds) {
    out[out.length - 1] = { ...last, closed: false };
  }
  return out;
}

module.exports = {
  TV_WS_URL,
  TV_ORIGIN,
  TV_SYMBOL,
  INSTRUMENTS,
  DEFAULT_INSTRUMENT,
  getInstrument,
  RESOLUTION,
  INTERVAL_SECONDS,
  MIN_GRID_SHIFT_GAP,
  isSupportedInterval,
  toVerifiedCandles,
  finalizeCandles,
};
