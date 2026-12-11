/**
 * Notification gate for confirmed CHoCH events.
 *
 * The engine can replay the same event many times (every refresh, every
 * re-mount, every timeframe switch). A signal must notify exactly once, so
 * the "have we already seen this event" bookkeeping lives here, in a pure
 * module that can be unit tested without a React renderer.
 */
export class SignalGate {
  private readonly seen = new Set<string>();

  /** Marks an event as already handled without notifying. */
  mark(id: string): void {
    this.seen.add(id);
  }

  /** Marks a batch of events as already handled. */
  markAll(ids: Iterable<string>): void {
    for (const id of ids) this.seen.add(id);
  }

  /** True when the event has not been handled yet. */
  isNew(id: string): boolean {
    return !this.seen.has(id);
  }

  /**
   * Returns true the first time an event id is passed and false on every
   * later call with the same id. The id is marked as handled on the first
   * call, so a repeated event never notifies twice.
   */
  consume(id: string): boolean {
    if (this.seen.has(id)) return false;
    this.seen.add(id);
    return true;
  }

  /** Number of distinct events handled so far. */
  get size(): number {
    return this.seen.size;
  }

  clear(): void {
    this.seen.clear();
  }
}

/**
 * Builds a stable, globally unique id for a confirmed CHoCH.
 *
 * The engine id is a per-series counter, so `choch-7` on the 5m series and
 * `choch-7` on the 15m series are different events. The composite id uses
 * the confirming candle timestamp and the structure that was broken, which
 * is stable across refreshes and unique per series.
 */
export function signalId(
  seriesKey: string,
  event: { time: number; direction: string; chochClose: number; protectedLevel: number }
): string {
  return `${seriesKey}|${event.time}|${event.direction}|${event.chochClose}|${event.protectedLevel}`;
}

/**
 * Merges a freshly detected event into an existing signal list.
 *
 * The newest event comes first, duplicates are removed by id and the list is
 * capped, so replaying the same history twice produces the same list.
 */
export function mergeSignals<T extends { id: string }>(
  existing: T[],
  incoming: T[],
  limit = 60
): T[] {
  const seen = new Set<string>();
  const merged: T[] = [];
  for (const item of [...incoming, ...existing]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
    if (merged.length >= limit) break;
  }
  return merged;
}
