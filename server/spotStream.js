'use strict';

/**
 * The live market data hub.
 *
 * The provider (TradingView) publishes the OANDA:XAUUSD spot chart through a
 * genuine WebSocket. This module keeps exactly one chart socket and one quote
 * socket alive inside the server process and fans the events out to every
 * subscriber (the app connects through `/api/spot-stream`).
 *
 * Nothing is simulated and nothing is polled:
 *
 *  - `timescale_update` frames carry the history of a chart session and the
 *    birth of a new bar,
 *  - `du` frames carry the live forming bar of a chart session,
 *  - `qsd` frames carry the live tick of the quote session.
 *
 * The frames are routed by the session id they belong to, so all four
 * timeframes of the app share a single provider connection.
 */

const WebSocket = require('ws');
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
} = require('./spotSeries');

/** How many bars the hub keeps per timeframe. */
const HISTORY_BARS = 600;

/** The reconnect backoff, in milliseconds. */
const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000];

/** The quote session asks for these fields. */
const QUOTE_FIELDS = [
  'lp',
  'bid',
  'ask',
  'ch',
  'chp',
  'volume',
  'lp_time',
  'bid_time',
  'ask_time',
  'spread',
];

function frame(method, params) {
  const payload = JSON.stringify({ m: method, p: params });
  return `~m~${payload.length}~m~${payload}`;
}

/**
 * Splits a raw socket message into its frames.
 *
 * The provider packs several frames into one message and separates them with
 * a length prefix.
 */
function parseFrames(text) {
  const messages = [];
  for (const chunk of String(text).split(/~m~\d+~m~/).slice(1)) {
    try {
      messages.push(JSON.parse(chunk));
    } catch {
      // A frame that is not valid JSON is not usable and is skipped.
    }
  }
  return messages;
}

/**
 * Reads the bars of a chart frame.
 *
 * A chart frame carries the bars as `{ i, v }` entries, where `v` is the bar
 * tuple `[time, open, high, low, close, volume]`.
 */
function readBars(node) {
  const entries = node?.s;
  if (!Array.isArray(entries)) return [];
  const bars = [];
  for (const entry of entries) {
    const values = entry?.v;
    if (!Array.isArray(values) || values.length < 5) continue;
    bars.push({ index: Number(entry.i), values });
  }
  return bars;
}

/** Turns a raw bar tuple into a candle. */
function toCandle(values) {
  const candle = {
    time: Number(values[0]),
    open: Number(values[1]),
    high: Number(values[2]),
    low: Number(values[3]),
    close: Number(values[4]),
    volume: Number.isFinite(Number(values[5])) ? Number(values[5]) : undefined,
  };
  if (![candle.time, candle.open, candle.high, candle.low, candle.close].every((value) =>
    Number.isFinite(value)
  )) {
    return null;
  }
  return candle;
}

/**
 * One chart session of the provider.
 *
 * The session keeps the bars it has seen, addressed by the moment the bar
 * opened. The provider addresses its bars by an index instead, but that index
 * restarts at zero every time the connection is rebuilt. A session that was
 * keyed by the index therefore stops accepting updates after a reconnect: the
 * provider reports the forming bar with an index that is lower than the one
 * the session remembers, and the update is dropped as if it were old history.
 * Addressing the bars by their time makes the session survive a reconnect,
 * because the time of a bar never changes.
 */
class ChartSession {
  constructor(hub, interval) {
    this.hub = hub;
    this.interval = interval;
    this.id = `cs_${this.hub?.instrument?.id ?? 'spot'}_${this.interval.replace(/[^a-z0-9]/gi, '')}_${Math.random().toString(36).slice(2, 9)}`;
    /** the bars by the moment they opened */
    this.bars = new Map();
    /** the opening time of the newest bar */
    this.lastTime = 0;
    /** the close time of the forming bar, as published by the provider */
    this.barCloseTime = 0;
  }

  get seconds() {
    return INTERVAL_SECONDS[this.interval];
  }

  /**
   * Applies a chart frame.
   *
   * Returns the tail of the series when the frame changed it, so the hub can
   * publish an event. A frame that only repeats an older bar does not produce an
   * event: the finalized bars of the series are never rewritten.
   */
  apply(bars, barCloseTime) {
    let changed = false;
    for (const bar of bars) {
      const candle = toCandle(bar.values);
      if (!candle) continue;
      if (candle.time <= 0 || candle.open <= 0 || candle.close <= 0) continue;
      if (candle.high < candle.low) continue;
      if (candle.high < Math.max(candle.open, candle.close)) continue;
      if (candle.low > Math.min(candle.open, candle.close)) continue;
      // A bar that opened before the newest known bar is a finalized bar. The
      // provider only repeats it when it corrects its own history, and a
      // finalized bar is never rewritten here.
      if (candle.time < this.lastTime) continue;
      const known = this.bars.get(candle.time);
      if (
        known &&
        known.time === candle.time &&
        known.open === candle.open &&
        known.high === candle.high &&
        known.low === candle.low &&
        known.close === candle.close &&
        known.volume === candle.volume
      ) {
        continue;
      }
      this.bars.set(candle.time, candle);
      if (candle.time > this.lastTime) this.lastTime = candle.time;
      changed = true;
    }

    // The session keeps a bounded history, so the oldest bars fall out and the
    // memory of the process stays flat over a long run.
    this.prune();

    if (Number.isFinite(barCloseTime) && barCloseTime > 0) {
      if (barCloseTime !== this.barCloseTime) {
        this.barCloseTime = barCloseTime;
        changed = true;
      }
    }

    if (!changed) return null;
    return this.tail();
  }

  /**
   * The two newest bars of the series.
   *
   * The newest bar is the one that is still forming. The bar before it is
   * final, and its values are published together with the new bar so the
   * client can close it with the numbers the provider ended it with.
   *
   * The `closed` flag tells the client whether the newest bar is still forming.
   * It is derived from the boundary of the interval, so a bar is never closed
   * before the provider closed it and never left open after.
   */
  tail() {
    const newest = this.bars.get(this.lastTime);
    if (!newest) return null;
    const previous = this.previousBar();
    const nowSeconds = Math.floor(Date.now() / 1000);
    return {
      bar: { ...newest, closed: !(nowSeconds - newest.time < this.seconds) },
      previous: previous ? { ...previous, closed: true } : null,
      barCloseTime: this.barCloseTime,
    };
  }

  /** The bar that opened before the newest one. */
  previousBar() {
    let previous = null;
    for (const candle of this.bars.values()) {
      if (candle.time >= this.lastTime) continue;
      if (!previous || candle.time > previous.time) previous = candle;
    }
    return previous;
  }

  /** Drops the oldest bars, so the history stays bounded. */
  prune() {
    if (this.bars.size <= HISTORY_BARS) return;
    const times = Array.from(this.bars.keys()).sort((a, b) => a - b);
    for (const time of times.slice(0, times.length - HISTORY_BARS)) {
      this.bars.delete(time);
    }
  }

  /** Every bar of the session, oldest first. */
  series() {
    const out = Array.from(this.bars.values()).sort((a, b) => a.time - b.time);
    // The session keeps a bounded history, so the oldest bars fall out.
    if (out.length > HISTORY_BARS) return out.slice(out.length - HISTORY_BARS);
    return out;
  }
}

/**
 * The live hub.
 *
 * One instance lives in the server process. It owns the provider sockets and
 * publishes the events to its subscribers.
 */
class SpotStreamHub {
  constructor(instrumentId = DEFAULT_INSTRUMENT) {
    /** the market this hub streams */
    this.instrument = getInstrument(instrumentId);
    /** the chart session per interval */
    this.sessions = new Map();
    /** the newest quote of the provider */
    this.quote = null;
    /** the merged quote fields of the provider, per symbol */
    this.quoteFields = {};
    /** the subscribers of the hub */
    this.subscribers = new Set();

    this.chartSocket = null;
    this.quoteSocket = null;
    this.chartOpen = false;
    this.quoteOpen = false;
    this.chartAttempt = 0;
    this.quoteAttempt = 0;
    this.chartTimer = null;
    this.quoteTimer = null;

    this.connectionState = 'connecting';
    this.lastEventAt = 0;
    this.lastBarAt = 0;
    this.lastQuoteAt = 0;
    this.reconnects = 0;
    this.started = false;
  }

  /** Starts the provider sockets. Safe to call more than once. */
  start() {
    if (this.started) return;
    this.started = true;
    for (const interval of Object.keys(RESOLUTION)) {
      this.sessions.set(interval, new ChartSession(this, interval));
    }
    this.openChartSocket();
    this.openQuoteSocket();
  }

  /** The intervals the hub streams. */
  get intervals() {
    return Array.from(this.sessions.keys());
  }

  /**
   * Subscribes to the hub.
   *
   * The subscriber receives the events of the requested intervals. The
   * subscriber is called with the raw event object.
   */
  subscribe(intervals, listener) {
    this.start();
    const wanted = new Set(
      intervals.filter((interval) => isSupportedInterval(interval))
    );
    if (!wanted.size) wanted.add('15m');
    const entry = { intervals: wanted, listener };
    this.subscribers.add(entry);
    return () => {
      this.subscribers.delete(entry);
    };
  }

  /** Publishes an event to every subscriber that asked for its interval. */
  publish(event) {
    for (const entry of this.subscribers) {
      if (event.interval && !entry.intervals.has(event.interval)) continue;
      try {
        entry.listener(event);
      } catch {
        // A failing subscriber must never break the hub.
      }
    }
  }

  /**
   * The status of the connection to the provider.
   *
   * It carries the moments that the latency display needs: the last event
   * that arrived at all, the last bar update and the last quote.
   */
  status() {
    // The state is derived from the sockets themselves, so it never claims a
    // live connection that the provider has already closed.
    let connection = this.connectionState;
    if (this.chartOpen && this.quoteOpen) connection = 'live';
    else if (!this.chartOpen && !this.quoteOpen) connection = 'disconnected';
    else connection = 'reconnecting';
    return {
      provider: 'TradingView',
      instrument: this.instrument.symbol,
      instrumentId: this.instrument.id,
      instrumentClass: this.instrument.instrumentClass,
      connection,
      lastEventAt: this.lastEventAt || null,
      lastBarAt: this.lastBarAt || null,
      lastQuoteAt: this.lastQuoteAt || null,
      reconnects: this.reconnects,
      intervals: this.intervals,
    };
  }

  /* ---------------------------------------------------------------- */
  /* the chart socket                                                 */
  /* ---------------------------------------------------------------- */

  openChartSocket() {
    if (this.chartTimer) {
      clearTimeout(this.chartTimer);
      this.chartTimer = null;
    }
    this.connectionState = this.chartAttempt ? 'reconnecting' : 'connecting';

    let socket;
    try {
      socket = new WebSocket(TV_WS_URL, {
        headers: { Origin: TV_ORIGIN, 'User-Agent': 'Mozilla/5.0' },
      });
    } catch (error) {
      this.scheduleChartReconnect(error);
      return;
    }
    this.chartSocket = socket;

    socket.on('open', () => {
      this.chartAttempt = 0;
      this.chartOpen = true;
      this.connectionState = 'live';
      this.publish({ type: 'status', connection: 'live' });
      socket.send(frame('set_auth_token', ['unauthorized_user_token']));
      for (const session of this.sessions.values()) {
        socket.send(frame('chart_create_session', [session.id, '']));
        socket.send(
          frame('resolve_symbol', [
            session.id,
            'symbol_1',
            `={"symbol":"${this.instrument.symbol}","adjustment":"splits","session":"regular"}`,
          ])
        );
        socket.send(
          frame('create_series', [
            session.id,
            's1',
            's1',
            'symbol_1',
            RESOLUTION[session.interval],
            HISTORY_BARS,
            '',
          ])
        );
      }
    });

    socket.on('message', (data) => {
      for (const message of parseFrames(data)) {
        if (message.m === 'timescale_update' || message.m === 'du') {
          this.handleChartFrame(message);
          continue;
        }
        if (
          message.m === 'critical_error' ||
          message.m === 'protocol_error' ||
          message.m === 'series_error'
        ) {
          const reason = JSON.stringify(message.p ?? {}).slice(0, 160);
          this.publish({
            type: 'warning',
            message: `provider error: ${message.m} ${reason}`,
          });
        }
      }
    });

    socket.on('error', (error) => {
      this.publish({ type: 'warning', message: `provider socket error: ${error?.message ?? error}` });
    });

    socket.on('close', () => {
      if (this.chartSocket === socket) {
        this.chartSocket = null;
        this.chartOpen = false;
      }
      this.scheduleChartReconnect(new Error('provider socket closed'));
    });
  }

  scheduleChartReconnect(error) {
    this.reconnects += 1;
    const delay = BACKOFF_MS[Math.min(this.chartAttempt, BACKOFF_MS.length - 1)];
    this.chartAttempt += 1;
    this.connectionState = 'reconnecting';
    this.publish({
      type: 'status',
      connection: 'reconnecting',
      retryInMs: delay,
      message: error?.message ?? 'reconnecting',
    });
    if (this.chartTimer) clearTimeout(this.chartTimer);
    this.chartTimer = setTimeout(() => {
      this.chartTimer = null;
      this.openChartSocket();
    }, delay);
    this.chartTimer.unref?.();
  }

  handleChartFrame(message) {
    const sessionId = message.p?.[0];
    const session = this.findSession(sessionId);
    if (!session) return;
    const node = message.p?.[1]?.s1;
    const bars = readBars(node);
    const barCloseTime = Number(node?.lbs?.bar_close_time);
    const tail = session.apply(bars, barCloseTime);
    if (!tail) return;

    const now = Date.now();
    this.lastEventAt = now;
    this.lastBarAt = now;

    // A bar that was closed since the previous event is published with its
    // final numbers, so the client never has to guess the close of a bar.
    this.publish({
      type: 'bar',
      interval: session.interval,
      bar: tail.bar,
      previous: tail.previous,
      barCloseTime: tail.barCloseTime || null,
      serverReceivedAt: now,
    });
  }

  findSession(sessionId) {
    for (const session of this.sessions.values()) {
      if (session.id === sessionId) return session;
    }
    return null;
  }

  /* ---------------------------------------------------------------- */
  /* the quote socket                                                 */
  /* ---------------------------------------------------------------- */

  openQuoteSocket() {
    if (this.quoteTimer) {
      clearTimeout(this.quoteTimer);
      this.quoteTimer = null;
    }
    const sessionId = `qs_${Math.random().toString(36).slice(2, 10)}`;
    let socket;
    try {
      socket = new WebSocket(TV_WS_URL, {
        headers: { Origin: TV_ORIGIN, 'User-Agent': 'Mozilla/5.0' },
      });
    } catch (error) {
      this.scheduleQuoteReconnect(error);
      return;
    }
    this.quoteSocket = socket;

    socket.on('open', () => {
      this.quoteAttempt = 0;
      this.quoteOpen = true;
      socket.send(frame('set_auth_token', ['unauthorized_user_token']));
      socket.send(frame('quote_create_session', [sessionId]));
      socket.send(frame('quote_add_symbols', [sessionId, this.instrument.symbol]));
      // Without the fast symbols request the provider refuses the session.
      socket.send(frame('quote_fast_symbols', [sessionId, this.instrument.symbol]));
      socket.send(
        frame('quote_set_fields', [sessionId, this.instrument.symbol, ...QUOTE_FIELDS])
      );
      // The state of the connection is derived from the sockets themselves, so
      // the client has to learn that the quote socket is back.
      this.publish({ type: 'status', connection: this.status().connection });
    });

    socket.on('message', (data) => {
      for (const message of parseFrames(data)) {
        if (message.m !== 'qsd') continue;
        // The payload carries the symbol and the fields that changed:
        // `p = [sessionId, { n: symbol, s: 'ok', v: { lp, bid, ask, ... } }]`.
        // The provider publishes the fields in separate frames, so the fields
        // are merged into the quote that is kept for the symbol.
        const body = message.p?.[1];
        const fields = body?.v;
        if (!fields || typeof fields !== 'object') continue;
        const symbol = typeof body.n === 'string' ? body.n : this.instrument.symbol;
        const merged = { ...(this.quoteFields[symbol] ?? {}), ...fields };
        this.quoteFields[symbol] = merged;

        const price = Number(merged.lp);
        if (!Number.isFinite(price) || price <= 0) continue;
        const now = Date.now();
        const quote = {
          price,
          bid: Number.isFinite(Number(merged.bid)) ? Number(merged.bid) : null,
          ask: Number.isFinite(Number(merged.ask)) ? Number(merged.ask) : null,
          changePercent: Number.isFinite(Number(merged.chp)) ? Number(merged.chp) : null,
          volume: Number.isFinite(Number(merged.volume)) ? Number(merged.volume) : null,
          providerTime: Number.isFinite(Number(merged.lp_time))
            ? Number(merged.lp_time) * 1000
            : null,
          serverReceivedAt: now,
        };
        this.quote = quote;
        this.lastEventAt = now;
        this.lastQuoteAt = now;
        this.publish({ type: 'quote', quote, serverReceivedAt: now });
      }
    });

    socket.on('error', (error) => {
      this.publish({ type: 'warning', message: `quote socket error: ${error?.message ?? error}` });
    });

    socket.on('close', () => {
      if (this.quoteSocket === socket) {
        this.quoteSocket = null;
        this.quoteOpen = false;
      }
      this.scheduleQuoteReconnect(new Error('quote socket closed'));
    });
  }

  scheduleQuoteReconnect(error) {
    const delay = BACKOFF_MS[Math.min(this.quoteAttempt, BACKOFF_MS.length - 1)];
    this.quoteAttempt += 1;
    this.publish({
      type: 'warning',
      message: `quote reconnect in ${delay}ms: ${error?.message ?? 'closed'}`,
    });
    if (this.quoteTimer) clearTimeout(this.quoteTimer);
    this.quoteTimer = setTimeout(() => {
      this.quoteTimer = null;
      this.openQuoteSocket();
    }, delay);
    this.quoteTimer.unref?.();
  }

  /* ---------------------------------------------------------------- */
  /* the series of a timeframe                                         */
  /* ---------------------------------------------------------------- */

  /**
   * The verified series of a timeframe.
   *
   * The bars of the session are validated with the same rules that the REST
   * endpoint uses, so a streamed series and a fetched series are identical.
   */
  series(interval) {
    const session = this.sessions.get(interval);
    if (!session) return [];
    const raw = session.series();
    if (!raw.length) return [];
    let candles;
    try {
      candles = toVerifiedCandles(
        raw.map((candle) => [candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume]),
        interval,
        this.instrument.id
      );
    } catch {
      return [];
    }
    const nowSeconds = Math.floor(Date.now() / 1000);
    return candles.map((candle, index) => {
      const isLast = index === candles.length - 1;
      const closed = !(isLast && nowSeconds - candle.time < session.seconds);
      return { ...candle, closed };
    });
  }

  /** The newest quote of the provider. */
  currentQuote() {
    return this.quote;
  }
}

const hubs = new Map();

/**
 * The hub of a market.
 *
 * Every market owns its own hub, its own provider sockets and its own series,
 * so the data of two markets can never be mixed.
 */
function getSpotStreamHub(instrumentId = DEFAULT_INSTRUMENT) {
  const instrument = getInstrument(instrumentId);
  if (!hubs.has(instrument.id)) hubs.set(instrument.id, new SpotStreamHub(instrument.id));
  return hubs.get(instrument.id);
}

module.exports = {
  SpotStreamHub,
  ChartSession,
  getSpotStreamHub,
  getInstrument,
  INSTRUMENTS,
  parseFrames,
  readBars,
  toCandle,
  BACKOFF_MS,
  HISTORY_BARS,
  TV_SYMBOL,
  TV_ORIGIN,
  TV_WS_URL,
};
