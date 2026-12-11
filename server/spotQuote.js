'use strict';

/**
 * Server side access to the genuine spot quote of a market.
 *
 * Gold is served from the TradingView CFD scanner, which publishes a two
 * sided market for the real spot gold pair. Bitcoin is served from the OKX
 * spot ticker, because OKX publishes the bid and the ask of the real spot
 * pair `BTC-USDT`. Neither of them is a perpetual future.
 */

const SCANNER = 'https://scanner.tradingview.com/cfd/scan';
const TICKERS = ['OANDA:XAUUSD', 'FX_IDC:XAUUSD', 'PEPPERSTONE:XAUUSD'];

/** The OKX instruments that serve the spot tick of a market. */
const OKX_TICKERS = {
  btcusdt: { instId: 'BTC-USDT', instType: 'SPOT' },
};

/**
 * The OKX spot ticker of a market.
 * Resolves with { symbol, price, bid, ask, spread, spreadPercent, source }.
 */
async function loadOkxSpotQuote(instrumentId, options = {}) {
  const ticker = OKX_TICKERS[instrumentId];
  if (!ticker) throw new Error(`no OKX spot ticker for ${instrumentId}`);
  const timeoutMs = options.timeoutMs ?? 12000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(
      `https://www.okx.com/api/v5/market/ticker?instId=${ticker.instId}`,
      { headers: { Accept: 'application/json' }, signal: controller.signal }
    );
    if (!response.ok) throw new Error(`OKX HTTP ${response.status}`);
    const payload = await response.json();
    if (payload?.code !== '0') throw new Error(`OKX error ${payload?.code ?? 'unknown'}`);
    const row = payload?.data?.[0];
    if (!row) throw new Error('OKX returned no ticker');

    // The instrument class is checked, so a perpetual future can never be
    // served under the name of the spot market.
    if (row.instType && row.instType !== ticker.instType) {
      throw new Error(`OKX returned ${row.instType} for ${ticker.instId}`);
    }

    const bid = Number(row.bidPx);
    const ask = Number(row.askPx);
    const last = Number(row.last);
    const twoSided =
      Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid;
    const price = twoSided ? (bid + ask) / 2 : last;
    if (!Number.isFinite(price) || price <= 0) throw new Error('OKX ticker carries no price');

    const spread = twoSided ? ask - bid : null;
    const changePercent = Number(row.open24h)
      ? ((price - Number(row.open24h)) / Number(row.open24h)) * 100
      : null;

    return {
      symbol: ticker.instId,
      price,
      bid: twoSided ? bid : null,
      ask: twoSided ? ask : null,
      spread,
      spreadPercent: spread !== null && price ? (spread / price) * 100 : null,
      high24h: Number.isFinite(Number(row.high24h)) ? Number(row.high24h) : null,
      low24h: Number.isFinite(Number(row.low24h)) ? Number(row.low24h) : null,
      changePercent: Number.isFinite(changePercent) ? changePercent : null,
      source: `OKX · ${ticker.instType}`,
      delayed: false,
      updatedAt: Date.now(),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Returns the tightest two sided spot quote.
 * Resolves with { symbol, bid, ask, mid, spread, spreadPercent, source, delayed }.
 */
async function loadSpotQuote(options = {}) {
  const instrumentId = options.instrumentId ?? 'xauusd';
  if (OKX_TICKERS[instrumentId]) return loadOkxSpotQuote(instrumentId, options);

  const timeoutMs = options.timeoutMs ?? 12000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(SCANNER, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({
        symbols: { tickers: TICKERS, query: { types: [] } },
        columns: ['name', 'close', 'bid', 'ask', 'description', 'update_mode', 'high', 'low'],
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`scanner HTTP ${response.status}`);
    const payload = await response.json();
    const rows = payload?.data ?? [];
    if (!rows.length) throw new Error('scanner returned no rows');

    const quotes = rows
      .map((row) => {
        const [name, close, bid, ask, description, updateMode, high, low] = row.d ?? [];
        const bidValue = Number(bid);
        const askValue = Number(ask);
        const closeValue = Number(close);
        const twoSided =
          Number.isFinite(bidValue) &&
          Number.isFinite(askValue) &&
          bidValue > 0 &&
          askValue >= bidValue;
        return {
          name: String(name ?? 'XAUUSD'),
          description: String(description ?? ''),
          updateMode: String(updateMode ?? ''),
          source: `TradingView · ${row.s}`,
          bid: twoSided ? bidValue : null,
          ask: twoSided ? askValue : null,
          close: Number.isFinite(closeValue) ? closeValue : null,
          high: Number.isFinite(Number(high)) ? Number(high) : null,
          low: Number.isFinite(Number(low)) ? Number(low) : null,
        };
      })
      .filter((entry) => entry.close !== null && entry.close > 0);

    if (!quotes.length) throw new Error('scanner returned no usable XAU/USD quote');

    const twoSided = quotes.filter((entry) => entry.bid !== null && entry.ask !== null);
    const pool = twoSided.length ? twoSided : quotes;
    const best = pool.reduce((acc, entry) => {
      if (!acc) return entry;
      const accSpread = acc.bid !== null && acc.ask !== null ? acc.ask - acc.bid : Infinity;
      const entrySpread = entry.bid !== null && entry.ask !== null ? entry.ask - entry.bid : Infinity;
      return entrySpread < accSpread ? entry : acc;
    }, pool[0]);

    const bid = best.bid;
    const ask = best.ask;
    const spread = bid !== null && ask !== null ? ask - bid : null;
    const mid = bid !== null && ask !== null ? (bid + ask) / 2 : best.close;

    return {
      symbol: best.name,
      price: mid,
      bid,
      ask,
      spread,
      spreadPercent: spread !== null && mid ? (spread / mid) * 100 : null,
      high24h: best.high,
      low24h: best.low,
      source: best.source,
      delayed: best.updateMode === 'endofday' || best.updateMode === 'delayed',
      updatedAt: Date.now(),
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { loadSpotQuote };
