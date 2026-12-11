import { DEFAULT_CONFIG, type DetectorConfig } from '../constants';
import type {
  ActiveSetup,
  Candle,
  ChoCHEvent,
  EngineSnapshot,
  InvalidReason,
  InvalidSetup,
  LiquiditySide,
  LiquiditySweep,
  MarketTrend,
  SetupStatus,
  SwingPoint,
} from '../types';
import { buildSwing, isPivotHigh, isPivotLow } from './pivots';
import {
  computeTrend,
  findProtectedSwingForBearishChoCH,
  findProtectedSwingForBullishChoCH,
} from './structure';

interface PendingSweep {
  id: string;
  side: LiquiditySide;
  level: number;
  swingId: string;
  sweepIndex: number;
  sweepPrice: number;
  time: number;
}

/**
 * Incremental, non-repainting detector.
 *
 * Every event is derived only from candles that were already closed when the event
 * was produced, therefore the engine can be replayed bar by bar without look-ahead.
 */
export class ChoCHDetector {
  private config: DetectorConfig;

  private candles: Candle[] = [];
  private swings: SwingPoint[] = [];
  private pending: PendingSweep[] = [];
  private sweeps: LiquiditySweep[] = [];
  private chochs: ChoCHEvent[] = [];
  private invalidSetups: InvalidSetup[] = [];
  private setup: ActiveSetup | null = null;
  private lastPivotIndexProcessed = -1;
  private trend: MarketTrend = 'range';
  private cancelledPotentials = 0;
  private counter = 0;

  constructor(config: Partial<DetectorConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}-${this.counter}`;
  }

  getConfig(): DetectorConfig {
    return this.config;
  }

  updateConfig(config: Partial<DetectorConfig>): void {
    this.config = { ...this.config, ...config };
  }

  /** Feed one closed candle. Live (still forming) candles are ignored on purpose. */
  update(candle: Candle): void {
    if (!candle.closed) return;
    const index = this.candles.length;
    this.candles.push(candle);

    this.detectPivots(index);
    this.trend = computeTrend(this.swings, index, this.config.minSwingPct);
    this.resolvePendingSweeps(index);
    // the CHoCH check runs before new sweeps so that a candle which breaks the
    // protected structure is never preempted by a liquidity event on the same bar
    this.advanceSetup(index);
    this.detectSweeps(index);
  }

  /** Replay a whole series through the detector (bar by bar). */
  static replay(candles: Candle[], config: Partial<DetectorConfig> = {}): ChoCHDetector {
    const detector = new ChoCHDetector(config);
    for (const candle of candles) detector.update(candle);
    return detector;
  }

  private detectPivots(index: number): void {
    const { pivotLeft, pivotRight } = this.config;
    const k = index - pivotRight;
    if (k <= this.lastPivotIndexProcessed) return;
    if (k < pivotLeft) {
      this.lastPivotIndexProcessed = k;
      return;
    }
    for (let p = Math.max(this.lastPivotIndexProcessed + 1, pivotLeft); p <= k; p++) {
      if (isPivotHigh(this.candles, p, pivotLeft, pivotRight)) {
        this.swings.push(buildSwing(this.candles, p, 'high', p + pivotRight));
      }
      if (isPivotLow(this.candles, p, pivotLeft, pivotRight)) {
        this.swings.push(buildSwing(this.candles, p, 'low', p + pivotRight));
      }
    }
    this.lastPivotIndexProcessed = k;
  }

  private resolvePendingSweeps(index: number): void {
    const remaining: PendingSweep[] = [];
    for (const pending of this.pending) {
      const candle = this.candles[index];
      const closedBackInside =
        pending.side === 'BSL' ? candle.close < pending.level : candle.close > pending.level;
      if (closedBackInside) {
        this.confirmSweep(pending, index);
        continue;
      }
      if (index - pending.sweepIndex > this.config.maxPendingBars) {
        this.cancelledPotentials += 1;
        continue;
      }
      remaining.push(pending);
    }
    this.pending = remaining;
  }

  private detectSweeps(index: number): void {
    const candle = this.candles[index];

    const highs = this.swings.filter(
      (s) =>
        s.type === 'high' &&
        !s.swept &&
        !s.protected &&
        s.index < index &&
        s.confirmedIndex <= index
    );
    const lows = this.swings.filter(
      (s) =>
        s.type === 'low' && !s.swept && !s.protected && s.index < index && s.confirmedIndex <= index
    );

    const highCandidates = highs
      .filter((s) => s.price < candle.high)
      .sort((a, b) => b.price - a.price);
    const lowCandidates = lows
      .filter((s) => s.price > candle.low)
      .sort((a, b) => a.price - b.price);

    const highLevel = highCandidates[0];
    if (highLevel) {
      if (candle.close < highLevel.price) {
        this.confirmSweep(
          {
            id: this.nextId('pend'),
            side: 'BSL',
            level: highLevel.price,
            swingId: highLevel.id,
            sweepIndex: index,
            sweepPrice: candle.high,
            time: candle.time,
          },
          index
        );
      } else if (!this.pending.some((p) => p.swingId === highLevel.id)) {
        this.pending.push({
          id: this.nextId('pend'),
          side: 'BSL',
          level: highLevel.price,
          swingId: highLevel.id,
          sweepIndex: index,
          sweepPrice: candle.high,
          time: candle.time,
        });
      }
    }

    const lowLevel = lowCandidates[0];
    if (lowLevel) {
      if (candle.close > lowLevel.price) {
        this.confirmSweep(
          {
            id: this.nextId('pend'),
            side: 'SSL',
            level: lowLevel.price,
            swingId: lowLevel.id,
            sweepIndex: index,
            sweepPrice: candle.low,
            time: candle.time,
          },
          index
        );
      } else if (!this.pending.some((p) => p.swingId === lowLevel.id)) {
        this.pending.push({
          id: this.nextId('pend'),
          side: 'SSL',
          level: lowLevel.price,
          swingId: lowLevel.id,
          sweepIndex: index,
          sweepPrice: candle.low,
          time: candle.time,
        });
      }
    }
  }

  private confirmSweep(pending: PendingSweep, confirmIndex: number): void {
    // every swing sitting on the same price is consumed by this sweep
    for (const swing of this.swings) {
      if (Math.abs(swing.price - pending.level) < 1e-6) swing.swept = true;
    }

    const sweep: LiquiditySweep = {
      id: this.nextId('sweep'),
      side: pending.side,
      status: 'confirmed',
      level: pending.level,
      sweepIndex: pending.sweepIndex,
      confirmIndex,
      sweepPrice: pending.sweepPrice,
      time: pending.time,
    };
    this.sweeps.push(sweep);
    this.startSetup(sweep, confirmIndex);
  }

  private startSetup(sweep: LiquiditySweep, index: number): void {
    const current = this.setup;
    if (
      current &&
      (current.status === 'WAITING FOR CHoCH' || current.status === 'LIQUIDITY SWEEP DETECTED') &&
      current.sweep.side === sweep.side
    ) {
      // Another sweep on the same side does not cancel the setup: price keeps taking
      // liquidity on the same side of the structure while the protected swing is intact.
      current.sweep = sweep;
      current.expiresAtIndex = index + this.config.maxSetupBars;
      return;
    }

    if (current && current.status !== 'BULLISH CHoCH CONFIRMED' && current.status !== 'BEARISH CHoCH CONFIRMED') {
      const previousPivot = this.swings.find(
        (s) =>
          s.index === current.protectedPivotIndex &&
          s.type === (current.protectedType === 'LH' ? 'high' : 'low')
      );
      if (previousPivot) previousPivot.protected = false;
      this.invalidSetups.push({
        id: this.nextId('invalid'),
        reason: 'superseded',
        side: current.sweep.side,
        index,
        time: sweep.time,
        detail: 'Setup replaced by a liquidity sweep on the opposite side',
      });
    }

    const breakDirection = sweep.side === 'BSL' ? 'down' : 'up';
    this.setup = {
      sweep,
      protectedLevel: null,
      protectedType: sweep.side === 'BSL' ? 'HL' : 'LH',
      protectedPivotIndex: null,
      breakDirection,
      trendAtSweep: this.trend,
      status: 'LIQUIDITY SWEEP DETECTED',
      createdIndex: index,
      expiresAtIndex: index + this.config.maxSetupBars,
    };
  }

  private advanceSetup(index: number): void {
    const setup = this.setup;
    if (!setup) return;
    if (
      setup.status === 'BULLISH CHoCH CONFIRMED' ||
      setup.status === 'BEARISH CHoCH CONFIRMED' ||
      setup.status === 'NO VALID SETUP'
    ) {
      return;
    }

    if (setup.protectedLevel === null) {
      const result =
        setup.breakDirection === 'up'
          ? findProtectedSwingForBullishChoCH(
              this.candles,
              this.swings,
              setup.sweep.sweepIndex,
              index - 1,
              this.config.minSwingPct
            )
          : findProtectedSwingForBearishChoCH(
              this.candles,
              this.swings,
              setup.sweep.sweepIndex,
              index - 1,
              this.config.minSwingPct
            );

      if (result.ok) {
        setup.protectedLevel = result.level;
        setup.protectedType = result.type;
        setup.protectedPivotIndex = result.pivotIndex;
        setup.status = 'WAITING FOR CHoCH';
        const pivot = this.swings.find(
          (s) => s.index === result.pivotIndex && s.type === (result.type === 'LH' ? 'high' : 'low')
        );
        if (pivot) pivot.protected = true;
      } else if (result.reason === 'ambiguous_structure' || result.reason === 'bos_continuation') {
        this.rejectSetup(index, result.reason, result.detail);
        return;
      }
    }

    if (setup.protectedLevel === null) return;

    const candle = this.candles[index];
    if (index <= setup.sweep.sweepIndex) return;

    if (setup.breakDirection === 'up') {
      if (candle.close > setup.protectedLevel) {
        this.confirmChoCH('bullish', setup, index);
        return;
      }
      if (candle.close < setup.sweep.level) {
        this.rejectSetup(index, 'structure_invalid', 'Price closed back below the swept liquidity level');
        return;
      }
    } else {
      if (candle.close < setup.protectedLevel) {
        this.confirmChoCH('bearish', setup, index);
        return;
      }
      if (candle.close > setup.sweep.level) {
        this.rejectSetup(index, 'structure_invalid', 'Price closed back above the swept liquidity level');
        return;
      }
    }

    if (index > setup.expiresAtIndex) {
      this.rejectSetup(index, 'expired', 'Setup exceeded the maximum candle limit');
    }
  }

  private confirmChoCH(direction: 'bullish' | 'bearish', setup: ActiveSetup, index: number): void {
    const candle = this.candles[index];
    const event: ChoCHEvent = {
      id: this.nextId('choch'),
      direction,
      sweep: setup.sweep,
      protectedLevel: setup.protectedLevel as number,
      protectedType: setup.protectedType as 'LH' | 'HL',
      chochIndex: index,
      chochClose: candle.close,
      time: candle.time,
      timeframe: 'live',
    };
    this.chochs.push(event);
    setup.status = direction === 'bullish' ? 'BULLISH CHoCH CONFIRMED' : 'BEARISH CHoCH CONFIRMED';
    setup.expiresAtIndex = Number.MAX_SAFE_INTEGER;
  }

  private rejectSetup(index: number, reason: InvalidReason, detail: string): void {
    const setup = this.setup;
    if (!setup) return;
    this.invalidSetups.push({
      id: this.nextId('invalid'),
      reason,
      side: setup.sweep.side,
      index,
      time: setup.sweep.time,
      detail,
    });
    setup.status = 'NO VALID SETUP';
    setup.protectedLevel = null;
    const pivot = this.swings.find((s) => s.index === setup.protectedPivotIndex);
    if (pivot) pivot.protected = false;
  }

  getSnapshot(): EngineSnapshot {
    const status: SetupStatus = this.setup ? this.setup.status : 'WAITING FOR LIQUIDITY';
    const lastSweep = this.sweeps.length ? this.sweeps[this.sweeps.length - 1] : null;
    const lastChoCH = this.chochs.length ? this.chochs[this.chochs.length - 1] : null;
    const potentialSweeps: LiquiditySweep[] = this.pending.map((pending) => ({
      id: pending.id,
      side: pending.side,
      status: 'potential',
      level: pending.level,
      sweepIndex: pending.sweepIndex,
      confirmIndex: pending.sweepIndex,
      sweepPrice: pending.sweepPrice,
      time: pending.time,
    }));
    return {
      candles: this.candles,
      swings: this.swings,
      sweeps: this.sweeps,
      potentialSweeps,
      chochs: this.chochs,
      invalidSetups: this.invalidSetups,
      activeSetup: this.setup,
      trend: this.trend,
      status,
      lastSweep,
      lastChoCH,
      cancelledPotentials: this.cancelledPotentials,
    };
  }
}
