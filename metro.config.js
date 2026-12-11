const { getDefaultConfig } = require('expo/metro-config');
const { createSpotCandlesMiddleware } = require('./server/spotCandles');
const { createSpotStreamMiddleware } = require('./server/spotStreamRoute');
const { createAiExplainMiddleware } = require('./server/aiExplain');

const config = getDefaultConfig(__dirname);

/**
 * The TradingView chart socket refuses connections that do not carry a
 * TradingView owned Origin header, and a browser cannot set that header.
 * The dev server therefore proxies the genuine OANDA:XAUUSD spot series
 * server side, and the app only ever receives verified JSON candles.
 *
 * The same proxy publishes the live stream of the provider as a chunked HTTP
 * stream, because the dev server cannot host a websocket of its own.
 */
config.server.enhanceMiddleware = (metroMiddleware) => {
  const spotCandles = createSpotCandlesMiddleware();
  const spotStream = createSpotStreamMiddleware();
  const aiExplain = createAiExplainMiddleware();
  return function enhancedMiddleware(req, res, next) {
    const url = req.url || '';
    if (url === '/api/ai-explain') {
      aiExplain(req, res);
      return;
    }
    if (url === '/api/spot-stream' || url.startsWith('/api/spot-stream?')) {
      spotStream(req, res);
      return;
    }
    if (
      url === '/api/spot-candles' ||
      url.startsWith('/api/spot-candles?') ||
      url === '/api/spot-quote' ||
      url.startsWith('/api/spot-quote?')
    ) {
      spotCandles(req, res);
      return;
    }
    return metroMiddleware(req, res, next);
  };
};

module.exports = config;
