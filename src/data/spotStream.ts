import { resolveServerBaseUrl } from './serverUrl';
import { createSseParser, createUtf8Decoder, type StreamEnvelope } from './streamFormat';

/**
 * The client of the live market data stream.
 *
 * The app does not poll. It opens one long lived connection to the server and
 * receives the bars and the quotes of the provider as they are published. The
 * server itself holds the genuine provider websocket, so every event that
 * arrives here was published by the provider moments earlier.
 *
 * The transport is a chunked HTTP response:
 *
 *  - on the web the body is read with the stream reader of `fetch`,
 *  - on native the same response is read with `XMLHttpRequest`, which
 *    delivers the text of the response while it is still arriving.
 *
 * Both are the same HTTP stream, so the app behaves the same on both
 * platforms.
 */

export type SpotStreamEventName = 'snapshot' | 'bar' | 'quote' | 'status' | 'warning';

export interface SpotStreamBarPayload {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  /** false while the bar is still forming */
  closed?: boolean;
}

export interface SpotStreamBarEvent {
  interval: string;
  bar: SpotStreamBarPayload;
  previous: SpotStreamBarPayload | null;
  /** unix seconds at which the forming bar closes */
  barCloseTime: number | null;
  /** the moment the server received the event, in unix ms */
  serverReceivedAt: number;
}

export interface SpotStreamQuotePayload {
  price: number;
  bid: number | null;
  ask: number | null;
  changePercent: number | null;
  volume: number | null;
  /** provider timestamp of the tick, in unix ms */
  providerTime: number | null;
  serverReceivedAt: number;
}

export interface SpotStreamStatusPayload {
  provider?: string;
  instrument?: string;
  connection?: 'live' | 'reconnecting' | 'disconnected' | 'connecting' | null;
  lastEventAt?: number | null;
  lastBarAt?: number | null;
  lastQuoteAt?: number | null;
  reconnects?: number;
  intervals?: string[];
}

export interface SpotStreamSnapshotEvent {
  provider: string;
  instrument: string;
  intervals: string[];
  series: Record<string, SpotStreamBarPayload[]>;
  quote: SpotStreamQuotePayload | null;
  status: SpotStreamStatusPayload | null;
  serverReceivedAt: number;
}

export interface SpotStreamHandlers {
  onOpen?: () => void;
  onSnapshot?: (event: SpotStreamSnapshotEvent) => void;
  onBar?: (event: SpotStreamBarEvent) => void;
  onQuote?: (event: SpotStreamQuotePayload) => void;
  onStatus?: (event: SpotStreamStatusPayload) => void;
  onWarning?: (message: string) => void;
  onClose?: (reason: string) => void;
  onError?: (error: Error) => void;
}

/** The reconnect backoff, in milliseconds. */
export const STREAM_BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000];

/** How long the client waits for the headers of the stream. */
const OPEN_TIMEOUT_MS = 20000;

function isWebRuntime(): boolean {
  return typeof window !== 'undefined' && typeof window.document !== 'undefined';
}

/**
 * The client of the live stream.
 *
 * The client reconnects on its own with an exponential backoff and reports
 * every state change, so the interface can show whether the data is live,
 * delayed or disconnected.
 */
export class SpotStreamClient {
  private readonly intervals: string[];
  /** the market the stream belongs to */
  private readonly instrument: string;
  private readonly handlers: SpotStreamHandlers;
  private stopped = false;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private abort: AbortController | null = null;
  private xhr: XMLHttpRequest | null = null;

  constructor(intervals: string[], handlers: SpotStreamHandlers, instrument = 'xauusd') {
    this.intervals = intervals;
    this.handlers = handlers;
    this.instrument = instrument;
  }

  /** Opens the stream. Safe to call more than once. */
  start(): void {
    if (this.stopped) return;
    this.open();
  }

  /** Closes the stream and stops the reconnect. */
  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.abort?.abort();
    this.abort = null;
    if (this.xhr) {
      try {
        this.xhr.abort();
      } catch {
        // The request is already gone.
      }
      this.xhr = null;
    }
  }

  /** The state of the connection, for the interface. */
  get connected(): boolean {
    return this.attempt === 0 && !this.stopped;
  }

  private url(): string {
    const base = resolveServerBaseUrl();
    const list = this.intervals.length ? this.intervals.join(',') : '15m';
    return `${base}/api/spot-stream?instrument=${encodeURIComponent(
      this.instrument
    )}&intervals=${encodeURIComponent(list)}`;
  }

  private scheduleReconnect(reason: string): void {
    if (this.stopped) return;
    const delay = STREAM_BACKOFF_MS[Math.min(this.attempt, STREAM_BACKOFF_MS.length - 1)];
    this.attempt += 1;
    this.handlers.onClose?.(reason);
    this.handlers.onStatus?.({ connection: 'reconnecting' });
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.open();
    }, delay);
  }

  private dispatch(event: StreamEnvelope): void {
    const payload = event.data as Record<string, unknown>;
    switch (event.event) {
      case 'snapshot':
        this.handlers.onSnapshot?.(payload as unknown as SpotStreamSnapshotEvent);
        return;
      case 'bar':
        this.handlers.onBar?.(payload as unknown as SpotStreamBarEvent);
        return;
      case 'quote':
        this.handlers.onQuote?.(payload as unknown as SpotStreamQuotePayload);
        return;
      case 'status':
        this.handlers.onStatus?.((payload?.status as SpotStreamStatusPayload) ?? {});
        return;
      case 'warning':
        // A warning carries the status of the connection as well, so the
        // interface never keeps a state that the server has already left.
        if (payload?.status) {
          this.handlers.onStatus?.(payload.status as SpotStreamStatusPayload);
        }
        if (typeof payload?.message === 'string') this.handlers.onWarning?.(payload.message);
        return;
      default:
        return;
    }
  }

  private open(): void {
    if (this.stopped) return;
    if (isWebRuntime()) {
      void this.openWithFetch();
      return;
    }
    this.openWithXhr();
  }

  /**
   * The web transport: the body of the response is read while it arrives.
   */
  private async openWithFetch(): Promise<void> {
    const controller = new AbortController();
    this.abort = controller;
    const parser = createSseParser();
    const decoder = createUtf8Decoder();
    try {
      const response = await fetch(this.url(), {
        headers: { Accept: 'text/event-stream' },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = response.body;
      if (!body) throw new Error('the response carries no stream');
      this.attempt = 0;
      this.handlers.onOpen?.();
      const reader = body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value);
        if (!text) continue;
        for (const event of parser.push(text)) this.dispatch(event);
      }
      for (const event of parser.flush()) this.dispatch(event);
      this.scheduleReconnect('the stream ended');
    } catch (error) {
      if (this.stopped) return;
      const reason = error instanceof Error ? error.message : String(error);
      this.handlers.onError?.(error instanceof Error ? error : new Error(reason));
      this.scheduleReconnect(reason);
    } finally {
      if (this.abort === controller) this.abort = null;
    }
  }

  /**
   * The native transport: the text of the response is read while it arrives.
   *
   * React Native delivers the body of a response in parts and keeps them in
   * `responseText`, so the stream is read from the length that was already
   * processed.
   */
  private openWithXhr(): void {
    const xhr = new XMLHttpRequest();
    this.xhr = xhr;
    const parser = createSseParser();
    let processed = 0;
    let opened = false;

    const openTimer = setTimeout(() => {
      if (!opened) {
        try {
          xhr.abort();
        } catch {
          // The request is already gone.
        }
      }
    }, OPEN_TIMEOUT_MS);

    xhr.onreadystatechange = () => {
      if (xhr.readyState === 2) {
        if (xhr.status >= 400) {
          clearTimeout(openTimer);
          this.handlers.onError?.(new Error(`HTTP ${xhr.status}`));
          this.scheduleReconnect(`HTTP ${xhr.status}`);
        }
        return;
      }
      if (xhr.readyState === 3) {
        const text = xhr.responseText ?? '';
        if (text.length > processed) {
          const chunk = text.slice(processed);
          processed = text.length;
          for (const event of parser.push(chunk)) this.dispatch(event);
        }
        if (!opened) {
          opened = true;
          clearTimeout(openTimer);
          this.attempt = 0;
          this.handlers.onOpen?.();
        }
        return;
      }
      if (xhr.readyState === 4) {
        clearTimeout(openTimer);
        const text = xhr.responseText ?? '';
        if (text.length > processed) {
          for (const event of parser.push(text.slice(processed))) this.dispatch(event);
        }
        for (const event of parser.flush()) this.dispatch(event);
        if (!opened) {
          this.scheduleReconnect(`the stream ended (HTTP ${xhr.status})`);
          return;
        }
        this.scheduleReconnect('the stream ended');
      }
    };

    xhr.onerror = () => {
      clearTimeout(openTimer);
      this.handlers.onError?.(new Error('the connection failed'));
      this.scheduleReconnect('the connection failed');
    };

    try {
      xhr.open('GET', this.url(), true);
      xhr.setRequestHeader('Accept', 'text/event-stream');
      xhr.send();
    } catch (error) {
      clearTimeout(openTimer);
      this.handlers.onError?.(error instanceof Error ? error : new Error(String(error)));
      this.scheduleReconnect('the request could not be sent');
    }
  }
}
