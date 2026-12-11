'use strict';

/**
 * The security helpers of the production server.
 *
 * Nothing here depends on Metro or on the development server: the production
 * process is a plain Node http(s) server. The helpers are deliberately
 * dependency-free so the deploy image stays small and auditable.
 */

/**
 * A small in-memory sliding window rate limiter.
 *
 * It keys on the client address (behind a proxy the forwarded address is used
 * instead). The window and the budget are configurable per route group. It is
 * intentionally in-memory: for a single instance it is enough, and it never
 * adds a paid dependency. A multi-instance deploy should move the counter to a
 * shared store, which is noted in the deploy documentation.
 */
function createRateLimiter({ windowMs, max }) {
  const hits = new Map();

  function prune(now, entry) {
    while (entry.length && now - entry[0] > windowMs) entry.shift();
  }

  return function check(key) {
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry) {
      entry = [];
      hits.set(key, entry);
    }
    prune(now, entry);
    if (entry.length >= max) {
      const retryAfterMs = windowMs - (now - entry[0]);
      return { allowed: false, retryAfterMs: Math.max(retryAfterMs, 0) };
    }
    entry.push(now);
    if (hits.size > 10000) {
      for (const [k, v] of hits) {
        if (!v.length || now - v[v.length - 1] > windowMs) hits.delete(k);
      }
    }
    return { allowed: true, retryAfterMs: 0 };
  };
}

/**
 * The address of the caller.
 *
 * On a managed host the TLS is terminated by the platform proxy, so the
 * original address is only in the forwarded header. The header is trusted
 * only for the first hop, as the proxy sets it.
 */
function clientAddress(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

/**
 * True when the request arrived over TLS.
 *
 * The platform terminates TLS, so the scheme is read from the forwarded
 * header when present. `TRUST_PROXY=0` disables that (direct TLS setups where
 * the Node process itself terminates TLS).
 */
function isSecure(req) {
  if (req.socket && req.socket.encrypted) return true;
  if (process.env.TRUST_PROXY === '0') return false;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') return proto.split(',')[0].trim() === 'https';
  return false;
}

/**
 * Parses the allowed origins.
 *
 * `*` allows any origin (the native app sends no Origin header at all). A
 * comma separated list allows exactly those origins, which is the recommended
 * setting for the web preview.
 */
function allowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS || '*';
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function originAllowed(origin) {
  const list = allowedOrigins();
  if (list.includes('*')) return true;
  if (!origin) return true; // native apps do not send an Origin header
  return list.includes(origin);
}

/**
 * Adds the security headers every response should carry.
 */
function applySecurityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  if (isSecure(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

/**
 * Handles the cross origin policy and the preflight.
 *
 * Returns true when the request was answered (a rejected origin or a
 * preflight), so the caller stops.
 */
function applyCors(req, res) {
  const origin = req.headers.origin;
  if (!originAllowed(origin)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'origin not allowed' }));
    return true;
  }
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
  res.setHeader('Access-Control-Max-Age', '600');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}

module.exports = {
  createRateLimiter,
  clientAddress,
  isSecure,
  allowedOrigins,
  originAllowed,
  applySecurityHeaders,
  applyCors,
};
