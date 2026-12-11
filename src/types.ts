export interface Candle {
  /** unix seconds */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  /** false while the candle is still forming (live) */
  closed: boolean;
}

export type SwingType = 'high' | 'low';

export interface SwingPoint {
  id: string;
  type: SwingType;
  /** index of the pivot candle inside the series */
  index: number;
  /** index at which the pivot became confirmed (index + right) */
  confirmedIndex: number;
  price: number;
  time: number;
  /** liquidity level consumed by a confirmed sweep */
  swept: boolean;
  /** swing currently protecting an active setup - it is structure, not liquidity */
  protected?: boolean;
}

export type LiquiditySide = 'BSL' | 'SSL';

export interface LiquiditySweep {
  id: string;
  side: LiquiditySide;
  status: 'confirmed' | 'potential';
  /** the liquidity level that was taken */
  level: number;
  /** index of the candle that pierced the level */
  sweepIndex: number;
  /** index of the candle that closed back inside the level */
  confirmIndex: number;
  /** extreme price reached on the sweep candle */
  sweepPrice: number;
  time: number;
}

export interface ChoCHEvent {
  id: string;
  direction: 'bullish' | 'bearish';
  sweep: LiquiditySweep;
  /** the protected swing that had to be broken */
  protectedLevel: number;
  protectedType: 'LH' | 'HL';
  /** index of the candle that closed beyond the protected level */
  chochIndex: number;
  /** close of the confirming candle */
  chochClose: number;
  time: number;
  timeframe: string;
}

export type InvalidReason =
  | 'no_protected_swing'
  | 'ambiguous_structure'
  | 'trend_not_opposing'
  | 'bos_continuation'
  | 'structure_invalid'
  | 'superseded'
  | 'expired';

export interface InvalidSetup {
  id: string;
  reason: InvalidReason;
  side: LiquiditySide | null;
  index: number;
  time: number;
  detail: string;
}

export type SetupStatus =
  | 'WAITING FOR LIQUIDITY'
  | 'LIQUIDITY SWEEP DETECTED'
  | 'WAITING FOR CHoCH'
  | 'BULLISH CHoCH CONFIRMED'
  | 'BEARISH CHoCH CONFIRMED'
  | 'NO VALID SETUP';

export type MarketTrend = 'bullish' | 'bearish' | 'range';

export interface ActiveSetup {
  sweep: LiquiditySweep;
  /** frozen protected swing level (LH for bullish CHoCH, HL for bearish CHoCH) */
  protectedLevel: number | null;
  protectedType: 'LH' | 'HL' | null;
  protectedPivotIndex: number | null;
  /** direction the structure has to break for the CHoCH to be valid */
  breakDirection: 'up' | 'down';
  trendAtSweep: MarketTrend;
  status: SetupStatus;
  createdIndex: number;
  expiresAtIndex: number;
}

export interface EngineSnapshot {
  candles: Candle[];
  swings: SwingPoint[];
  sweeps: LiquiditySweep[];
  potentialSweeps: LiquiditySweep[];
  chochs: ChoCHEvent[];
  invalidSetups: InvalidSetup[];
  activeSetup: ActiveSetup | null;
  trend: MarketTrend;
  status: SetupStatus;
  lastSweep: LiquiditySweep | null;
  lastChoCH: ChoCHEvent | null;
  /** pierced levels that never closed back inside (failed / false breakouts) */
  cancelledPotentials: number;
}
