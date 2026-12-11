import type { MarketFeed, Quote } from './types';

/**
 * Swissquote public BBO for XAU/USD.
 *
 * The direct endpoint does not send an `Access-Control-Allow-Origin` header,
 * so browsers cannot read it. A CORS bridge is used as a fallback and the
 * underlying provider (Swissquote) stays visible in the UI.
 */
const DIRECT = 'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD';
const BRIDGE = 'https://r.jina.ai/https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD';

export const SWISSQUOTE_FEED: MarketFeed = {
  id: 'swissquote-bbo-xauusd',
  provider: 'Swissquote',
  label: 'XAU/USD',
  instrument: 'XAU/USD',
  instrumentClass: 'spot_xauusd',
  description: 'Swissquote live BBO for spot XAU/USD with provider level spreads',
  status: 'live',
  updatedAt: null,
  delayed: false,
  marketClosed: false,
  signalEligible: false,
};

interface BboEntry {
  topo?: { platform?: string; server?: string };
  spreadProfilePrices?: {
    spreadProfile?: string;
    bidSpread?: number;
    askSpread?: number;
    bid?: number;
    ask?: number;
  }[];
  ts?: number;
}

function parse(payload: unknown): { bid: number; ask: number; ts: number; platform: string } {
  const entries = Array.isArray(payload) ? (payload as BboEntry[]) : [payload as BboEntry];
  let best: { bid: number; ask: number; ts: number; platform: string } | null = null;
  for (const entry of entries) {
    for (const profile of entry.spreadProfilePrices ?? []) {
      const bid = Number(profile.bid);
      const ask = Number(profile.ask);
      if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask < bid) continue;
      if (!best || ask - bid < best.ask - best.bid) {
        best = {
          bid,
          ask,
          ts: Number(entry.ts ?? 0),
          platform: entry.topo?.platform ?? 'Swissquote',
        };
      }
    }
  }
  if (!best) throw new Error('Swissquote returned no two sided quote');
  return best;
}

async function fetchJson(url: string, bridge: boolean): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, {
      // The direct endpoint sends no CORS headers, so a browser request is
      // always blocked. The bridge is used as the primary path and only the
      // "X-Return-Format" header is sent, because adding an Accept header
      // makes the bridge wrap the body in a JSON envelope.
      headers: bridge ? { 'X-Return-Format': 'text' } : { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    return parseBody(text);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The direct endpoint answers with a JSON array. The bridge can answer with
 * the same array, with a JSON envelope ({ code, data: { text } }) or with a
 * markdown rendering, depending on the headers it is given.
 */
function parseBody(raw: string): unknown {
  const trimmed = raw.trim();
  const start = trimmed.indexOf('{');
  const arrayStart = trimmed.indexOf('[');
  const from = start === -1 ? arrayStart : arrayStart === -1 ? start : Math.min(start, arrayStart);
  if (from === -1) throw new Error('unexpected payload');
  const parsed = JSON.parse(trimmed.slice(from)) as unknown;

  const envelope = parsed as { data?: { text?: unknown } };
  if (envelope && typeof envelope === 'object' && !Array.isArray(envelope)) {
    const inner = envelope.data?.text;
    if (typeof inner === 'string') return JSON.parse(inner);
  }
  return parsed;
}

export async function fetchSwissquoteQuote(): Promise<Quote> {
  let payload: unknown;
  try {
    // The bridge first: the direct endpoint is not CORS enabled.
    payload = await fetchJson(BRIDGE, true);
  } catch {
    payload = await fetchJson(DIRECT, false);
  }
  const { bid, ask, ts, platform } = parse(payload);
  const mid = (bid + ask) / 2;
  const spread = ask - bid;
  const updatedAt = ts || Date.now();
  // A quote older than a few minutes is a stale print. Older than a day it
  // means the market is closed, which is not the same as a delayed feed.
  const ageMs = Date.now() - updatedAt;
  return {
    symbol: 'XAU/USD',
    price: mid,
    changePercent: null,
    high24h: null,
    low24h: null,
    source: `Swissquote · ${platform}`,
    updatedAt,
    bid,
    ask,
    spread,
    spreadPercent: mid ? (spread / mid) * 100 : null,
    delayed: ageMs > 5 * 60 * 1000 && ageMs <= 24 * 60 * 60 * 1000,
  };
}
