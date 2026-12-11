import type { Timeframe } from '../../constants';
import type { Candle, LiquiditySide, SwingPoint } from '../../types';
import { atr } from '../../engine/atr';
import { findFairValueGaps, type FairValueGap } from '../../engine/fvg';
import { detectOrderBlocks, type OrderBlock } from '../orderBlocks/orderBlocks';
import {
  findProtectedStructure,
  sequenceDirection,
} from '../forensics/protectedStructure';
import type { ClassifiedLiquidity, LiquidityMap } from '../forensics/liquidityMap';
import type { TrapEvidence } from '../forensics/trapEvidence';
import type { StructureEvent } from '../forensics/structureEvents';
import type { MarketStateRead } from '../forensics/marketState';
import type { MtfValidation } from '../forensics/mtfValidation';

/**
 * The facts of the market that is on screen.
 *
 * The AI copilot is only allowed to speak about what is in this object. Every
 * number in here was read from the candles, the swings or the engine, so an
 * explanation can always be traced back to a price and an index.
 *
 * Nothing here is a forecast. Nothing here is an opinion about intent.
 */

/** The name of the UTC session a candle belongs to. */
export interface SessionFact {
  name: string;
  utcHour: number;
  /** the note that says the sessions are UTC blocks, not exchange sessions */
  note: string;
}

export interface CandleFact {
  index: number;
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  closed: boolean;
}

export interface LevelFact {
  price: number;
  label: string;
  class: string;
  state: string;
  distance: number;
  distancePercent: number;
  touches: number;
  sourceIndex: number | null;
}

export interface TrapFact {
  id: string;
  side: LiquiditySide;
  status: string;
  label: string;
  level: number;
  breakoutPrice: number;
  breakoutIndex: number;
  reclaimIndex: number | null;
  reclaimClose: number | null;
  penetrationAtr: number;
  rejectionEvidence: string;
  structureConfirmsReversal: boolean;
  structureNote: string;
  confirmed: boolean;
  suspected: boolean;
}

export interface StructureFact {
  id: string;
  direction: 'bullish' | 'bearish';
  kind: string;
  status: string;
  protectedPrice: number | null;
  protectedType: 'LH' | 'HL' | null;
  confirmationClose: number | null;
  breakIndex: number | null;
  timeframe: Timeframe;
  displacementBodyAtr: number | null;
  displacementConfirmed: boolean | null;
  retest: string;
  validation: string;
}

export interface GapFact {
  id: string;
  direction: string;
  top: number;
  bottom: number;
  index: number;
  filled: boolean;
  touches: number;
}

export interface OrderBlockFact {
  id: string;
  direction: string;
  zoneLow: number;
  zoneHigh: number;
  index: number;
  status: string;
  displacementAtr: number;
  age: number;
}

export interface MtfFrameFact {
  timeframe: Timeframe;
  role: string;
  trend: string;
  ready: boolean;
  agrees: boolean;
}

export interface SetupFact {
  action: string;
  direction: string;
  timeframe: string;
  quality: string;
  score: number;
  price: number;
  entryLow: number;
  entryHigh: number;
  stopLoss: number;
  invalidation: number;
  tp1: number | null;
  tp1Label: string | null;
  tp2: number | null;
  tp2Label: string | null;
  riskReward: number;
  reasons: string[];
  warnings: string[];
  /** the note that the score is a checklist, not a probability */
  scoreNote: string;
}

export interface HistoryFact {
  id: string;
  action: string;
  direction: string;
  timeframe: string;
  time: number;
  entryLow: number;
  entryHigh: number;
  stopLoss: number;
  tp1: number | null;
  tp2: number | null;
  riskReward: number;
  score: number;
  /** the outcome that the candles show, or null when it cannot be decided */
  outcome: 'win' | 'loss' | 'breakeven' | 'open' | 'unknown';
  outcomeNote: string;
}

export interface AiContext {
  instrument: {
    id: string;
    symbol: string;
    shortLabel: string;
    provider: string;
    providerInstrument: string;
    instrumentClass: string;
    description: string;
  };
  timeframe: Timeframe;
  price: number;
  /** the unix time (ms) of the newest closed candle */
  dataTimestamp: number | null;
  candlesLoaded: number;
  visible: { first: number; last: number };
  lastCandle: CandleFact | null;
  atr: number;
  spread: number | null;
  session: SessionFact;
  structure: {
    sequence: string;
    lastHigh: number | null;
    lastHighIndex: number | null;
    lastLow: number | null;
    lastLowIndex: number | null;
    /** the protected swing that a bullish break would have to break */
    protectedForBullish: { level: number; type: 'LH' | 'HL'; pivotIndex: number } | null;
    /** the protected swing that a bearish break would have to break */
    protectedForBearish: { level: number; type: 'LH' | 'HL'; pivotIndex: number } | null;
    note: string;
  };
  liquidity: {
    nearestBsl: LevelFact[];
    nearestSsl: LevelFact[];
    equalHighs: LevelFact[];
    equalLows: LevelFact[];
    swept: LevelFact[];
    invalidatedCount: number;
    total: number;
  };
  events: {
    traps: TrapFact[];
    structures: StructureFact[];
  };
  gaps: {
    fvg: GapFact[];
    orderBlocks: OrderBlockFact[];
  };
  mtf: {
    frames: MtfFrameFact[];
    majorBias: string;
    conflict: boolean;
    conflictingFrames: Timeframe[];
    framesReady: number;
  };
  setup: SetupFact | null;
  history: HistoryFact[];
  /** the data that is not available, listed instead of invented */
  missing: string[];
  marketState: MarketStateRead | null;
  /**
   * The raw candles and swings of the chart.
   *
   * They stay on the context because the candle explanation has to read the
   * candles around the selected one. They are never sent to the AI service -
   * only the facts above are.
   */
  candles: Candle[];
  swings: SwingPoint[];
}

export interface AiContextInput {
  instrument: {
    id: string;
    symbol: string;
    shortLabel: string;
    provider: string;
    providerInstrument: string;
    instrumentClass: string;
    description: string;
  };
  timeframe: Timeframe;
  candles: Candle[];
  swings: SwingPoint[];
  price: number;
  spread?: number | null;
  visible?: { first: number; last: number };
  liquidity?: LiquidityMap | null;
  evidence?: TrapEvidence[];
  structure?: StructureEvent[];
  marketState?: MarketStateRead | null;
  mtf?: MtfValidation | null;
  mtfFrames?: MtfFrameFact[];
  setup?: SetupFact | null;
  history?: HistoryFact[];
  dataTimestamp?: number | null;
}

/** The UTC session blocks, used as an approximation of the trading sessions. */
const SESSIONS: { name: string; from: number; to: number }[] = [
  { name: 'Asian', from: 0, to: 8 },
  { name: 'London', from: 8, to: 13 },
  { name: 'New York', from: 13, to: 21 },
  { name: 'Late', from: 21, to: 24 },
];

export function sessionOf(timeSeconds: number): SessionFact {
  const date = new Date(timeSeconds * 1000);
  const hour = date.getUTCHours();
  const session = SESSIONS.find((entry) => hour >= entry.from && hour < entry.to) ?? SESSIONS[0];
  return {
    name: session.name,
    utcHour: hour,
    note: 'The sessions are UTC blocks, not the exchange sessions of the venue',
  };
}

function levelFact(level: ClassifiedLiquidity): LevelFact {
  return {
    price: level.price,
    label: level.label,
    class: level.class,
    state: level.state,
    distance: level.distance,
    distancePercent: level.distancePercent,
    touches: level.touches,
    sourceIndex: level.sourceIndex,
  };
}

function trapFact(item: TrapEvidence): TrapFact {
  return {
    id: item.id,
    side: item.side,
    status: item.status,
    label: item.label,
    level: item.originalLevel,
    breakoutPrice: item.breakoutPrice,
    breakoutIndex: item.breakoutIndex,
    reclaimIndex: item.reclaimIndex,
    reclaimClose: item.reclaimClose,
    penetrationAtr: item.penetrationAtr,
    rejectionEvidence: item.rejectionEvidence,
    structureConfirmsReversal: item.structureConfirmsReversal,
    structureNote: item.structureNote,
    confirmed: item.confirmed,
    suspected: item.suspected,
  };
}

function structureFact(item: StructureEvent): StructureFact {
  return {
    id: item.id,
    direction: item.direction,
    kind: item.kind,
    status: item.status,
    protectedPrice: item.protectedPrice,
    protectedType: item.protectedType,
    confirmationClose: item.confirmationClose,
    breakIndex: item.breakIndex,
    timeframe: item.timeframe,
    displacementBodyAtr: item.displacement ? item.displacement.bodyAtr : null,
    displacementConfirmed: item.displacement ? item.displacement.isDisplacement : null,
    retest: item.retest,
    validation: item.validation,
  };
}

/**
 * Builds the facts of the market that is on screen.
 *
 * The builder never fails. When a piece of data is not available it is
 * written into `missing` instead of being replaced by a guess.
 */
export function buildAiContext(input: AiContextInput): AiContext {
  const candles = input.candles;
  const lastIndex = candles.length - 1;
  const missing: string[] = [];

  if (!candles.length) missing.push('There are no candles loaded');

  const lastClosed = candles.filter((candle) => candle.closed);
  const lastClosedIndex = lastClosed.length ? candles.indexOf(lastClosed[lastClosed.length - 1]) : -1;
  const lastCandle: CandleFact | null =
    lastIndex >= 0
      ? {
          index: lastIndex,
          time: candles[lastIndex].time,
          open: candles[lastIndex].open,
          high: candles[lastIndex].high,
          low: candles[lastIndex].low,
          close: candles[lastIndex].close,
          volume: candles[lastIndex].volume ?? null,
          closed: candles[lastIndex].closed,
        }
      : null;

  const atrValue = candles.length ? atr(candles, lastIndex, 14) : 0;
  const sequence = candles.length
    ? sequenceDirection(input.swings, lastIndex, 0.0006)
    : 'ambiguous';

  const highs = input.swings.filter((swing) => swing.type === 'high');
  const lows = input.swings.filter((swing) => swing.type === 'low');
  const lastHigh = highs.length ? highs[highs.length - 1] : null;
  const lastLow = lows.length ? lows[lows.length - 1] : null;

  const bullishStructure = findProtectedStructure(input.swings, lastIndex, 'bullish');
  const bearishStructure = findProtectedStructure(input.swings, lastIndex, 'bearish');

  const protectedForBullish =
    bullishStructure.level !== null && bullishStructure.swingType
      ? {
          level: bullishStructure.level,
          type: bullishStructure.swingType,
          pivotIndex: bullishStructure.pivotIndex ?? -1,
        }
      : null;
  const protectedForBearish =
    bearishStructure.level !== null && bearishStructure.swingType
      ? {
          level: bearishStructure.level,
          type: bearishStructure.swingType,
          pivotIndex: bearishStructure.pivotIndex ?? -1,
        }
      : null;

  // --- the gaps and the order blocks ---------------------------------------
  let fvg: GapFact[] = [];
  let orderBlocks: OrderBlockFact[] = [];
  if (candles.length >= 3) {
    try {
      fvg = findFairValueGaps(candles)
        .filter((gap) => !gap.filled)
        .slice(-6)
        .map((gap: FairValueGap) => ({
          id: gap.id,
          direction: gap.direction,
          top: gap.top,
          bottom: gap.bottom,
          index: gap.index,
          filled: gap.filled,
          touches: gap.touches,
        }));
    } catch {
      missing.push('The fair value gaps could not be computed');
    }
    try {
      orderBlocks = detectOrderBlocks(candles, input.swings)
        .filter((block: OrderBlock) => block.status === 'active')
        .slice(-6)
        .map((block) => ({
          id: block.id,
          direction: block.direction,
          zoneLow: block.zoneLow,
          zoneHigh: block.zoneHigh,
          index: block.index,
          status: block.status,
          displacementAtr: block.displacementAtr,
          age: block.age,
        }));
    } catch {
      missing.push('The order blocks could not be computed');
    }
  } else {
    missing.push('There are not enough candles for the fair value gaps or the order blocks');
  }

  // --- the liquidity --------------------------------------------------------
  const liquidity = input.liquidity;
  const equalHighs = liquidity
    ? liquidity.levels
        .filter((level) => level.class === 'equal_highs_lows' && level.side === 'BSL')
        .map(levelFact)
    : [];
  const equalLows = liquidity
    ? liquidity.levels
        .filter((level) => level.class === 'equal_highs_lows' && level.side === 'SSL')
        .map(levelFact)
    : [];
  if (!liquidity) missing.push('The liquidity map is not available');

  // --- the higher timeframes ------------------------------------------------
  const mtfFrames = input.mtfFrames ?? [];
  if (!mtfFrames.length) missing.push('The higher timeframes are not loaded');

  const visible = input.visible ?? {
    first: Math.max(0, lastIndex - 119),
    last: lastIndex,
  };

  const context: AiContext = {
    instrument: input.instrument,
    timeframe: input.timeframe,
    price: input.price,
    dataTimestamp:
      input.dataTimestamp ?? (lastClosedIndex >= 0 ? candles[lastClosedIndex].time * 1000 : null),
    candlesLoaded: candles.length,
    visible,
    lastCandle,
    atr: atrValue,
    spread: input.spread ?? null,
    session: lastCandle ? sessionOf(lastCandle.time) : sessionOf(Math.floor(Date.now() / 1000)),
    structure: {
      sequence,
      lastHigh: lastHigh ? lastHigh.price : null,
      lastHighIndex: lastHigh ? lastHigh.index : null,
      lastLow: lastLow ? lastLow.price : null,
      lastLowIndex: lastLow ? lastLow.index : null,
      protectedForBullish,
      protectedForBearish,
      note:
        'The protected swing is the level that carries the previous direction. Breaking it changes the character of the market, breaking anything else is a continuation.',
    },
    liquidity: {
      nearestBsl: liquidity ? liquidity.nearestBsl.map(levelFact) : [],
      nearestSsl: liquidity ? liquidity.nearestSsl.map(levelFact) : [],
      equalHighs,
      equalLows,
      swept: liquidity ? liquidity.swept.slice(-6).map(levelFact) : [],
      invalidatedCount: liquidity ? liquidity.invalidated.length : 0,
      total: liquidity ? liquidity.levels.length : 0,
    },
    events: {
      traps: (input.evidence ?? []).slice(0, 8).map(trapFact),
      structures: (input.structure ?? []).slice(0, 8).map(structureFact),
    },
    gaps: { fvg, orderBlocks },
    mtf: {
      frames: mtfFrames,
      majorBias: input.mtf ? input.mtf.majorBias : 'range',
      conflict: input.mtf ? input.mtf.conflict : false,
      conflictingFrames: input.mtf ? input.mtf.conflictingFrames : [],
      framesReady: input.mtf ? input.mtf.framesReady : 0,
    },
    setup: input.setup ?? null,
    history: input.history ?? [],
    missing,
    marketState: input.marketState ?? null,
    candles,
    swings: input.swings,
  };

  return context;
}
