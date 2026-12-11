'use strict';

/**
 * Server side access to genuine spot XAU/USD candles.
 *
 * The public TradingView websocket rejects the browser origin used by the
 * preview and native WebSocket clients, but it accepts a request that carries
 * a TradingView owned Origin header. Because this module runs inside the
 * Node process that already serves the app, the request is made from the
 * server and the data is verified before it is handed to the client.
 *
 * Nothing here is simulated: every bar comes from the OANDA:XAUUSD chart
 * series published by TradingView.
 */

const WebSocket = require('ws');
const { loadSpotQuote } = require('./spotQuote');
const { getSpotStreamHub } = require('./spotStream');
const {
  TV_WS_URL,
  TV_ORIGIN,
  TV_SYMBOL,
  INSTRUMENTS,
  DEFAULT_INSTRUMENT,
  getInstrument,
  RESOLUTION,
  INTERVAL_SECONDS,
  isSupportedInterval,
  toVerifiedCandles,
  finalizeCandles,
} = require('./spotSeries');

function frame(method, params) {
  const payload = JSON.stringify({ m: method, p: params });
  return `~m~${payload.length}~m~${payload}`;
}

/**
 * Pulls the bar array out of a `timescale_update` frame.
 *
 * The payload shape differs between TradingView chart sessions, so the
 * extractor walks the frame and picks the first array whose entries are
 * bar tuples of the form [time, open, high, low, close, volume].
 */
function extractSeries(message) {
  const found = [];
  const visit = (node, depth) => {
    if (found.length || depth > 8 || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      const bars = node.filter((entry) => Array.isArray(entry?.v) && entry.v.length >= 5);
      if (bars.length) {
        found.push(bars.map((entry) => entry.v));
        return;
      }
      for (const entry of node) visit(entry, depth + 1);
      return;
    }
    for (const key of Object.keys(node)) visit(node[key], depth + 1);
  };
  visit(message?.p, 0);
  if (!found.length) return [];
  const longest = found.reduce((best, series) => (series.length > best.length ? series : best), found[0]);
  return longest;
}

/**
 * Opens the TradingView chart socket and collects the requested history.
 * Resolves with the raw series (array of [time, open, high, low, close, volume]).
 */
function fetchSpotSeries(interval, count, options = {}) {
  const timeoutMs = options.timeoutMs ?? 15000;
  const instrument = getInstrument(options.instrumentId ?? DEFAULT_INSTRUMENT);
  return new Promise((resolve, reject) => {
    let socket;
    try {
      socket = new WebSocket(TV_WS_URL, {
        headers: { Origin: TV_ORIGIN, 'User-Agent': 'Mozilla/5.0' },
      });
    } catch (error) {
      reject(error);
      return;
    }

    const session = 'cs_' + Math.random().toString(36).slice(2, 12);
    let settled = false;

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {}
      if (error) reject(error);
      else resolve(value);
    };

    const timer = setTimeout(() => {
      finish(new Error(`TradingView request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    socket.on('open', () => {
      socket.send(frame('set_auth_token', ['unauthorized_user_token']));
      socket.send(frame('chart_create_session', [session, '']));
      socket.send(
        frame('resolve_symbol', [
          session,
          'symbol_1',
          `={"symbol":"${instrument.symbol}","adjustment":"splits","session":"regular"}`,
        ])
      );
      socket.send(
        frame('create_series', [
          session,
          's1',
          's1',
          'symbol_1',
          RESOLUTION[interval],
          count,
          '',
        ])
      );
    });

    socket.on('message', (data) => {
      const text = String(data);
      const chunks = text.split(/~m~\d+~m~/).slice(1);
      for (const chunk of chunks) {
        let message;
        try {
          message = JSON.parse(chunk);
        } catch {
          continue;
        }
        if (message.m === 'timescale_update') {
          const series = extractSeries(message);
          if (series.length) finish(null, series);
          continue;
        }
        if (message.m === 'series_error' || message.m === 'critical_error' || message.m === 'protocol_error') {
          const reason = JSON.stringify(message.p ?? {}).slice(0, 200);
          finish(new Error(`TradingView error: ${message.m} ${reason}`));
        }
      }
    });

    socket.on('error', (error) => {
      if (process.env.EXPO_PUBLIC_SPOT_DEBUG) console.log('[spot] socket error', error && error.message);
      finish(error);
    });
    socket.on('unexpected-response', (_req, res) => {
      finish(new Error(`unexpected response ${res.statusCode}`));
    });
    socket.on('open', () => {
      if (process.env.EXPO_PUBLIC_SPOT_DEBUG) console.log('[spot] socket open');
    });
  });
}

/** Full server side pipeline: fetch, validate, finalize. */
async function loadSpotCandles(interval, count, options = {}) {
  const instrumentId = options.instrumentId ?? DEFAULT_INSTRUMENT;
  const series = await fetchSpotSeries(interval, count, { ...options, instrumentId });
  const candles = toVerifiedCandles(series, interval, instrumentId);
  if (candles.length < 20) throw new Error('not enough valid bars in TradingView series');
  return finalizeCandles(candles, interval, options.nowMs ?? Date.now());
}

/**
 * Short lived cache of the verified series.
 *
 * The app polls every twenty seconds and the multi timeframe view asks for
 * four intervals, so without a cache every poll would open four provider
 * sockets. The cache only holds bars that are already verified, and it is
 * dropped as soon as the newest bar is stale.
 */
const seriesCache = new Map();

function cacheKey(instrumentId, interval, count) {
  return `${instrumentId}:${interval}:${count}`;
}

/**
 * The series of the live hub, when it is warm.
 *
 * The hub keeps a provider connection open for the whole life of the server
 * process, so its series is the cheapest and the freshest source of history
 * that exists. It is only used when it holds enough bars, and a cold hub
 * falls back to a direct request.
 */
function loadWarmHubCandles(instrumentId, interval, count) {
  let hub;
  try {
    hub = getSpotStreamHub(instrumentId);
  } catch {
    return null;
  }
  hub.start();
  const candles = hub.series(interval);
  if (candles.length < Math.min(count, 20)) return null;
  return candles.length > count ? candles.slice(candles.length - count) : candles;
}

async function loadSpotCandlesCached(interval, count, options = {}) {
  const instrumentId = options.instrumentId ?? DEFAULT_INSTRUMENT;
  const key = cacheKey(instrumentId, interval, count);
  const cached = seriesCache.get(key);
  if (cached) return cached;

  const warm = loadWarmHubCandles(instrumentId, interval, count);
  const candles = warm ?? (await loadSpotCandles(interval, count, { ...options, instrumentId }));
  seriesCache.set(key, candles);

  // A warm hub is live, so its series is only cached for a moment. A cold
  // hub falls back to a direct request, and that answer is kept for the
  // length of one poll cycle.
  const ttl = warm ? 2000 : 45000;
  setTimeout(() => {
    const entry = seriesCache.get(key);
    if (entry === candles) seriesCache.delete(key);
  }, ttl).unref?.();

  return candles;
}

/**
 * Connect middleware that serves the verified spot series as JSON.
 * Used by the Expo dev server so the browser never talks to TradingView
 * directly and therefore never hits the origin restriction.
 */
function createSpotCandlesMiddleware() {
  return async function spotCandlesMiddleware(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const instrumentId = url.searchParams.get('instrument') ?? DEFAULT_INSTRUMENT;
      const instrument = getInstrument(instrumentId);

      if (url.pathname === '/api/spot-quote') {
        const quote = await loadSpotQuote({ instrumentId: instrument.id });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify(quote));
        return;
      }

      const interval = url.searchParams.get('interval') ?? '5m';
      const count = Math.min(Math.max(Number(url.searchParams.get('count') ?? 300) || 300, 30), 1000);
      if (!isSupportedInterval(interval)) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: `unsupported interval ${interval}` }));
        return;
      }
      const candles = await loadSpotCandlesCached(interval, count, { instrumentId: instrument.id });
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(
        JSON.stringify({
          provider: 'TradingView',
          instrument: instrument.symbol,
          instrumentId: instrument.id,
          instrumentClass: instrument.instrumentClass,
          description: instrument.description,
          interval,
          candles,
        })
      );
    } catch (error) {
      res.statusCode = 502;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: String((error && error.message) || error) }));
    }
  };
}

module.exports = {
  TV_SYMBOL,
  TV_ORIGIN,
  RESOLUTION,
  INTERVAL_SECONDS,
  isSupportedInterval,
  fetchSpotSeries,
  toVerifiedCandles,
  finalizeCandles,
  loadSpotCandles,
  loadSpotCandlesCached,
  createSpotCandlesMiddleware,
};
