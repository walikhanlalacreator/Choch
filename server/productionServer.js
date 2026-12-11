'use strict';

/**
 * The production server of the application.
 *
 * This is the standalone backend: it is a plain Node http(s) server that does
 * not depend on Metro, Expo, or the development server. It mounts exactly the
 * same verified middlewares that the dev server mounts, so the behaviour of
 * the market data and the AI bridge is identical in development and in
 * production.
 *
 * What this process adds on top of the middlewares:
 *  - HTTPS only when told to (TLS terminated by the platform proxy),
 *  - a strict origin policy and CORS preflight handling,
 *  - per-route rate limiting,
 *  - security headers,
 *  - a health endpoint for the platform probe,
 *  - request timeouts and a structured 404/500.
 *
 * The AI key is read only from the process environment (server/aiExplain.js);
 * it never reaches the client.
 */

const http = require('http');
const https = require('https');
const fs = require('fs');

const { createAiExplainMiddleware } = require('./aiExplain');
const { createSpotCandlesMiddleware } = require('./spotCandles');
const { createSpotStreamMiddleware } = require('./spotStreamRoute');
const {
  createRateLimiter,
  clientAddress,
  isSecure,
  applySecurityHeaders,
  applyCors,
} = require('./security');

const VERSION = require('../package.json').version;

/** The route budgets. They are generous for a real user, tight for a script. */
const LIMITS = {
  ai: createRateLimiter({ windowMs: 60_000, max: Number(process.env.RATE_LIMIT_AI || 30) }),
  data: createRateLimiter({ windowMs: 60_000, max: Number(process.env.RATE_LIMIT_DATA || 240) }),
  stream: createRateLimiter({ windowMs: 60_000, max: Number(process.env.RATE_LIMIT_STREAM || 30) }),
};

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

function requireHttps() {
  return process.env.REQUIRE_HTTPS === '1';
}

/** Returns the limiter to apply for a route, or null. */
function limiterFor(url) {
  if (url === '/api/ai-explain') return { name: 'ai', check: LIMITS.ai };
  if (url === '/api/spot-stream' || url.startsWith('/api/spot-stream?')) {
    return { name: 'stream', check: LIMITS.stream };
  }
  if (url.startsWith('/api/spot-candles') || url.startsWith('/api/spot-quote')) {
    return { name: 'data', check: LIMITS.data };
  }
  return null;
}

/**
 * Builds the request handler. Exported so the tests can mount it on an
 * ephemeral port without starting the whole process.
 */
function createApp() {
  const aiExplain = createAiExplainMiddleware();
  const spotCandles = createSpotCandlesMiddleware();
  const spotStream = createSpotStreamMiddleware();

  return function app(req, res) {
    applySecurityHeaders(req, res);

    // HTTPS only. The platform proxy terminates TLS and reports the scheme in
    // x-forwarded-proto; the health probe is exempt so the platform can still
    // check the process.
    const url = req.url || '';
    if (requireHttps() && url !== '/healthz' && !isSecure(req)) {
      sendJson(res, 426, { error: 'HTTPS is required' });
      return;
    }

    if (applyCors(req, res)) return;

    if (url === '/healthz' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        version: VERSION,
        uptime: Math.round(process.uptime()),
        aiConfigured: Boolean(process.env.AI_API_KEY),
        instruments: ['xauusd', 'btcusdt'],
      });
      return;
    }

    if (!url.startsWith('/api/')) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }

    const limiter = limiterFor(url);
    if (limiter) {
      const verdict = limiter.check(`${limiter.name}:${clientAddress(req)}`);
      if (!verdict.allowed) {
        res.setHeader('Retry-After', String(Math.ceil(verdict.retryAfterMs / 1000)));
        sendJson(res, 429, { error: 'too many requests', retryAfterMs: Math.round(verdict.retryAfterMs) });
        return;
      }
    }

    try {
      if (url === '/api/ai-explain') {
        if (req.method === 'OPTIONS') return; // handled by CORS
        const type = req.headers['content-type'] || '';
        if (req.method === 'POST' && !/^application\/json\b/i.test(type)) {
          sendJson(res, 415, { error: 'content type must be application/json' });
          return;
        }
        Promise.resolve(aiExplain(req, res)).catch((error) => {
          if (!res.headersSent) sendJson(res, 500, { error: String(error?.message || error) });
        });
        return;
      }

      if (url === '/api/spot-stream' || url.startsWith('/api/spot-stream?')) {
        Promise.resolve(spotStream(req, res)).catch(() => {
          try {
            res.end();
          } catch {
            /* the response is gone */
          }
        });
        return;
      }

      if (
        url === '/api/spot-candles' ||
        url.startsWith('/api/spot-candles?') ||
        url === '/api/spot-quote' ||
        url.startsWith('/api/spot-quote?')
      ) {
        Promise.resolve(spotCandles(req, res)).catch((error) => {
          if (!res.headersSent) sendJson(res, 502, { error: String(error?.message || error) });
        });
        return;
      }

      sendJson(res, 404, { error: 'not found' });
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: String(error?.message || error) });
      else {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
    }
  };
}

/**
 * Creates the server. HTTPS is used when TLS_KEY_PATH and TLS_CERT_PATH are
 * provided (the Node process terminates TLS); otherwise it is a plain http
 * server that assumes the platform terminates TLS in front of it.
 */
function createServer() {
  const handler = createApp();
  const keyPath = process.env.TLS_KEY_PATH;
  const certPath = process.env.TLS_CERT_PATH;
  const server =
    keyPath && certPath
      ? https.createServer(
          { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
          handler
        )
      : http.createServer(handler);

  // The AI bridge allows a 30s provider call; keep the request envelope a
  // little above it. The stream is a response stream, not a request body, so
  // this does not cut a live connection.
  server.requestTimeout = Number(process.env.REQUEST_TIMEOUT_MS || 40_000);
  server.headersTimeout = 20_000;
  server.keepAliveTimeout = 65_000;
  return server;
}

function start() {
  const port = Number(process.env.PORT || 8080);
  const server = createServer();
  server.listen(port, () => {
    const scheme = process.env.TLS_KEY_PATH ? 'https' : 'http';
    // eslint-disable-next-line no-console
    console.log(
      `[production] listening on ${scheme}://0.0.0.0:${port} · ` +
        `ai=${process.env.AI_API_KEY ? 'configured' : 'local-fallback'} · ` +
        `https-required=${requireHttps()}`
    );
  });

  const shutdown = (signal) => {
    // eslint-disable-next-line no-console
    console.log(`[production] ${signal} received, closing`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  return server;
}

if (require.main === module) {
  start();
}

module.exports = { createApp, createServer, start };
