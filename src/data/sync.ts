import type { Timeframe } from '../constants';
import { TF_SECONDS } from '../constants';
import type { InstrumentClass, MarketFeed } from './types';

export interface FrameInfo {
  timeframe: Timeframe;
  feed: MarketFeed;
  /** unix seconds of the newest bar */
  lastTime: number;
  /** unix seconds of the newest closed bar */
  lastClosedTime: number;
}

export interface SyncResult {
  /** true when every frame comes from the same provider and instrument */
  sameProvider: boolean;
  /** true when every frame is a spot XAU/USD feed */
  allSpot: boolean;
  /** true when the newest bars of the frames are aligned to the same market */
  aligned: boolean;
  /** true when nothing blocks the use of the higher timeframes */
  ok: boolean;
  /** the reasons the frames disagree, for the user interface */
  issues: string[];
}

/**
 * Checks that the higher timeframes really describe the same market.
 *
 * Two frames that come from different providers, or that are not spot gold,
 * or whose newest bars belong to different moments of the market, must not be
 * mixed. A setup that is judged against a mismatched higher timeframe is
 * reported as a conflict instead of a signal.
 */
export function checkFrameSync(
  frames: FrameInfo[],
  expectedClass: InstrumentClass = 'spot_xauusd'
): SyncResult {
  const issues: string[] = [];

  if (frames.length < 2) {
    return { sameProvider: true, allSpot: true, aligned: true, ok: true, issues };
  }

  const providerIds = new Set(frames.map((frame) => frame.feed.id));
  const instruments = new Set(frames.map((frame) => frame.feed.instrument));
  const sameProvider = providerIds.size === 1 && instruments.size === 1;
  if (providerIds.size > 1) {
    issues.push(
      `The timeframes come from different providers: ${[...providerIds].join(', ')}`
    );
  }
  if (instruments.size > 1) {
    issues.push(
      `The timeframes come from different instruments: ${[...instruments].join(', ')}`
    );
  }

  const allSpot = frames.every((frame) => frame.feed.instrumentClass === expectedClass);
  if (!allSpot) {
    issues.push('Not every timeframe is a spot feed of the selected market');
  }

  // The newest closed bars have to describe the same moment of the market.
  //
  // The newest closed bar of a coarse frame always ends earlier than the
  // newest closed bar of a fine frame, because the coarse bar only closes at
  // its own boundary. What has to be checked is that no frame falls behind by
  // more than one of its own bars: a 4H frame whose newest closed bar ends
  // more than four hours behind the newest frame is genuinely stale, while a
  // 4H frame that ends two hours behind is exactly what a healthy 4H series
  // looks like in the middle of a 4H bar.
  const reference = Math.max(
    ...frames.map((frame) => frame.lastClosedTime + TF_SECONDS[frame.timeframe])
  );

  const lagging = frames.filter((frame) => {
    if (!frame.lastClosedTime) return true;
    const end = frame.lastClosedTime + TF_SECONDS[frame.timeframe];
    // The bar closes at the end of its interval, so a healthy frame is never
    // a full interval behind the reference.
    return reference - end >= TF_SECONDS[frame.timeframe];
  });
  const aligned = lagging.length === 0;
  for (const frame of lagging) {
    if (!frame.lastClosedTime) {
      issues.push(`${frame.timeframe} has no closed bar to compare`);
      continue;
    }
    const behind = Math.round(
      (reference - (frame.lastClosedTime + TF_SECONDS[frame.timeframe])) / 60
    );
    issues.push(`${frame.timeframe} is ${behind} min behind the newest frame`);
  }

  return { sameProvider, allSpot, aligned, ok: sameProvider && allSpot && aligned, issues };
}
