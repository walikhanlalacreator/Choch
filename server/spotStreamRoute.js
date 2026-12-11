'use strict';

/**
 * The client facing live endpoint.
 *
 * The Expo dev server cannot host a websocket of its own, so the live data
 * leaves the server as a chunked HTTP stream of server sent events. The
 * transport is a plain HTTP response that stays open:
 *
 *   event: snapshot   the history of the requested intervals, the quote and
 *                     the status, sent once when the client connects
 *   event: bar        a bar of a timeframe was created or changed
 *   event: quote      a live tick of the instrument
 *   event: status     the state of the connection to the provider
 *   event: warning    something the client should know about
 *
 * Every frame carries the moment the server received it, so the client can
 * measure the latency of the network without guessing.
 */

const { getSpotStreamHub } = require('./spotStream');
const { isSupportedInterval, DEFAULT_INSTRUMENT, getInstrument } = require('./spotSeries');

/** How often a comment frame is sent to keep the connection alive. */
const HEARTBEAT_MS = 15000;

/**
 * Splits the requested intervals.
 *
 * The client asks for the intervals it renders. An unknown interval is
 * ignored, and an empty request falls back to the interval of the chart.
 */
function parseIntervals(url) {
  const raw = url.searchParams.get('intervals') || url.searchParams.get('interval');
  const wanted = String(raw || '15m')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => isSupportedInterval(value));
  if (!wanted.length) return ['15m'];
  return Array.from(new Set(wanted));
}

/**
 * The market the client asked for.
 *
 * An unknown market falls back to the default one, so the endpoint always
 * serves a known instrument.
 */
function parseInstrument(url) {
  const raw = url.searchParams.get('instrument') ?? DEFAULT_INSTRUMENT;
  return getInstrument(raw);
}

/**
 * The middleware that serves the live stream.
 */
function createSpotStreamMiddleware() {
  return function spotStreamMiddleware(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const instrument = parseInstrument(url);
    const intervals = parseIntervals(url);
    const hub = getSpotStreamHub(instrument.id);

    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    let closed = false;

    const send = (event, data) => {
      if (closed) return;
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        closed = true;
      }
    };

    const unsubscribe = hub.subscribe(intervals, (event) => {
      if (event.type === 'bar') {
        send('bar', {
          interval: event.interval,
          bar: event.bar,
          previous: event.previous,
          barCloseTime: event.barCloseTime,
          serverReceivedAt: event.serverReceivedAt,
        });
        return;
      }
      if (event.type === 'quote') {
        // The quote is sent flat, so the client does not have to unwrap it.
        send('quote', { ...event.quote, serverReceivedAt: event.serverReceivedAt });
        return;
      }
      send(event.type === 'status' ? 'status' : 'warning', {
        connection: event.connection ?? null,
        retryInMs: event.retryInMs ?? null,
        message: event.message ?? null,
        status: hub.status(),
      });
    });

    // The history of the requested intervals is sent once, so the client can
    // render immediately without a second request.
    const series = {};
    for (const interval of intervals) {
      const candles = hub.series(interval);
      if (candles.length) series[interval] = candles;
    }
    send('snapshot', {
      provider: 'TradingView',
      instrument: instrument.symbol,
      instrumentId: instrument.id,
      instrumentClass: instrument.instrumentClass,
      intervals,
      series,
      quote: hub.currentQuote(),
      status: hub.status(),
      serverReceivedAt: Date.now(),
    });

    const heartbeat = setInterval(() => {
      if (closed) return;
      try {
        res.write(': ping\n\n');
      } catch {
        closed = true;
      }
    }, HEARTBEAT_MS);
    heartbeat.unref?.();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      try {
        res.end();
      } catch {
        // The response is already gone.
      }
    };

    req.on('close', cleanup);
    req.on('aborted', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  };
}

module.exports = {
  createSpotStreamMiddleware,
  parseIntervals,
  parseInstrument,
};
