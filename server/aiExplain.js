'use strict';

/**
 * The server side AI bridge.
 *
 * The copilot of the application may use a language model to phrase what the
 * deterministic engine already knows, but the key never leaves the server:
 * it is read from the environment of the Node process that serves the app, so
 * it is never part of the JavaScript bundle, of the web export or of the
 * Android package.
 *
 * The model only ever receives the grounded facts that the frontend computed
 * from the candles. It is not allowed to produce numbers, and the answer of
 * the model is shown next to the deterministic answer, never instead of it.
 */

const MAX_BODY_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 30000;

/** The instruction that keeps the model inside the facts. */
const SYSTEM_PROMPT = [
  'You are the analysis copilot of a trading application.',
  'You will receive JSON facts that were computed from real market candles.',
  'Rules you must follow without exception:',
  '1. Use only the values that are in the facts. Never invent a price, a level, a time or a number.',
  '2. If a fact is missing or listed in "missing", say that the data is missing. Never fill the gap.',
  '3. Never claim to know who was in the market, what orders exist or what the intent is.',
  '4. Never promise a price move, never give a probability, never guarantee an outcome.',
  '5. Keep a confirmed fact separate from a hypothesis.',
  '6. Answer in the language of the question, in at most six short lines.',
].join('\n');

/** Reads the body of the request. */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('the request body is too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

/**
 * The model configuration.
 *
 * Everything comes from the server environment. The names do not carry the
 * EXPO_PUBLIC_ prefix, so Metro never inlines them into the bundle.
 */
function modelConfig() {
  const key = process.env.AI_API_KEY;
  if (!key) return null;
  const base = (process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = process.env.AI_MODEL || 'gpt-4o-mini';
  return { key, base, model };
}

/**
 * The facts that may be sent to the model.
 *
 * Only the plain facts travel. The candles themselves never leave the
 * device, because the summary of the chart is enough to phrase an answer.
 */
function sanitizeFacts(facts) {
  if (!facts || typeof facts !== 'object') return {};
  const allowed = [
    'instrument',
    'timeframe',
    'price',
    'dataTimestamp',
    'candlesLoaded',
    'atr',
    'spread',
    'session',
    'structure',
    'liquidity',
    'events',
    'gaps',
    'mtf',
    'setup',
    'marketState',
    'missing',
    'deterministic',
  ];
  const out = {};
  for (const key of allowed) {
    if (facts[key] !== undefined) out[key] = facts[key];
  }
  return out;
}

/**
 * Asks the model to phrase an answer from the facts.
 */
async function askModel(config, question, facts) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetch(`${config.base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.key}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0.2,
        max_tokens: 600,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: JSON.stringify({ question, facts }),
          },
        ],
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`the model returned HTTP ${response.status} ${detail.slice(0, 200)}`);
    }

    const payload = await response.json();
    const text = payload?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('the model returned no text');
    }
    return text.trim();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The middleware of the route.
 *
 * Without a key on the server the route answers with `{ source: "local" }`,
 * so the application falls back to the deterministic explanation of the
 * engine. The route never fails the request because of the model.
 */
function createAiExplainMiddleware() {
  return async function aiExplainMiddleware(req, res) {
    try {
      if (req.method !== 'POST') {
        res.statusCode = 405;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'only POST is allowed' }));
        return;
      }

      const body = await readBody(req);
      const question = typeof body.question === 'string' ? body.question.slice(0, 500) : '';
      if (!question) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'the question is missing' }));
        return;
      }

      const config = modelConfig();
      if (!config) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify({ source: 'local', reason: 'no model is configured on the server' }));
        return;
      }

      const facts = sanitizeFacts(body.facts);
      try {
        const text = await askModel(config, question, facts);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify({ source: 'ai', text, model: config.model }));
      } catch (error) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(
          JSON.stringify({
            source: 'local',
            reason: String((error && error.message) || error),
          })
        );
      }
    } catch (error) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: String((error && error.message) || error) }));
    }
  };
}

module.exports = {
  SYSTEM_PROMPT,
  sanitizeFacts,
  createAiExplainMiddleware,
};
