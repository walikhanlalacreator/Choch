import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutChangeEvent,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Svg, { Circle, Defs, G, Line, LinearGradient, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { LocateFixed, Maximize2, Radio, ZoomIn, ZoomOut } from 'lucide-react-native';
import { COLORS } from '../constants';
import type { Candle, ChoCHEvent, LiquiditySweep, SwingPoint } from '../types';
import type { ChartLevel } from './chartLevels';
import type { ChartIntelligence } from '../hooks/useChartIntelligence';
import {
  DEFAULT_ANNOTATIONS,
  liquidityLineStyle,
  type AnnotationVisibility,
} from './chartAnnotations';
import {
  useChartGestures,
  type ChartGestureSource,
  type ChartGestureState,
} from './chartInteraction';
import {
  AXIS_WIDTH,
  DEFAULT_BAR_WIDTH,
  PAD_LEFT,
  RIGHT_MARGIN,
  clampBarWidth,
  clampOffset,
  followOffset,
  indexAtX,
  visibleRange,
  xForIndex,
  zoomOffset,
} from './chartViewport';

interface Props {
  candles: Candle[];
  swings: SwingPoint[];
  sweeps: LiquiditySweep[];
  potentialSweeps: LiquiditySweep[];
  chochs: ChoCHEvent[];
  /** horizontal levels: entry zone, stop, targets, next liquidity */
  levels?: ChartLevel[];
  height?: number;
  /** draw the volume histogram under the price panel */
  showVolume?: boolean;
  /** the second opinion of the engine about the same candles */
  intelligence?: ChartIntelligence | null;
  /** which annotation categories are drawn */
  annotations?: AnnotationVisibility;
  /** the live price, when it is known */
  livePrice?: number | null;
  /** the index of the candle the user selected, when there is one */
  selectedIndex?: number | null;
  /** called with the index of the candle the user tapped */
  onSelectCandle?: (index: number) => void;
}

const BODY_WIDTH = 3.2;
const PAD_TOP = 10;
const PAD_BOTTOM = 18;
const VOLUME_RATIO = 0.16;
const VOLUME_GAP = 6;
const AXIS_TAG_HEIGHT = 15;
const AXIS_TAG_MIN_GAP = 16;
/** how many markers may carry a text label at the same time */
const MAX_LABELS = 4;
/** the zoom factor of one wheel notch or one button press */
const ZOOM_STEP = 1.18;

const MONO = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'ui-monospace, SFMono-Regular, Menlo, monospace',
}) as string;

function formatTime(time: number): string {
  const date = new Date(time * 1000);
  const hours = `${date.getUTCHours()}`.padStart(2, '0');
  const minutes = `${date.getUTCMinutes()}`.padStart(2, '0');
  const days = `${date.getUTCDate()}`.padStart(2, '0');
  const months = `${date.getUTCMonth() + 1}`.padStart(2, '0');
  return `${days}/${months} ${hours}:${minutes}`;
}

function formatDate(time: number): string {
  const date = new Date(time * 1000);
  const days = `${date.getUTCDate()}`.padStart(2, '0');
  const months = `${date.getUTCMonth() + 1}`.padStart(2, '0');
  return `${days}/${months}`;
}

/**
 * Chooses a price step that produces a readable number of gridlines.
 * The step is always a round number, so the axis reads like a real chart.
 */
function niceStep(range: number, targetLines: number): number {
  const raw = range / Math.max(1, targetLines);
  const magnitude = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
  const normalised = raw / magnitude;
  let step: number;
  if (normalised <= 1) step = 1;
  else if (normalised <= 2) step = 2;
  else if (normalised <= 2.5) step = 2.5;
  else if (normalised <= 5) step = 5;
  else step = 10;
  return step * magnitude;
}

interface AxisTag {
  key: string;
  price: number;
  y: number;
  text: string;
  color: string;
  /** the live price tag is drawn as a solid pill */
  solid?: boolean;
  muted?: boolean;
}

/**
 * Places the price tags on the right axis and pushes them apart so that two
 * levels that are close in price do not overlap.
 */
function layoutAxisTags(tags: AxisTag[]): AxisTag[] {
  const sorted = [...tags].sort((a, b) => a.y - b.y);
  for (let i = 1; i < sorted.length; i += 1) {
    const previous = sorted[i - 1];
    const current = sorted[i];
    const overlap = previous.y + AXIS_TAG_MIN_GAP - current.y;
    if (overlap > 0) current.y = previous.y + AXIS_TAG_MIN_GAP;
  }
  return sorted;
}

interface MarkerLabel {
  id: string;
  x: number;
  /** the preferred vertical position of the label */
  y: number;
  /** how far the label may be pushed away from its anchor */
  halfHeight: number;
  /** the width of the label in pixels */
  width: number;
  /** true when the label sits above its anchor */
  above: boolean;
}

/**
 * Resolves label collisions.
 *
 * Two markers that are close in price and close in time would draw their
 * labels on top of each other. Every label is therefore nudged vertically
 * until it no longer overlaps a label that was placed before it.
 */
function layoutMarkerLabels(labels: MarkerLabel[]): Map<string, number> {
  const placed = new Map<string, number>();
  const order = [...labels].sort((a, b) => a.x - b.x);
  for (const label of order) {
    let y = label.y;
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const clash = order.find((other) => {
        if (other.id === label.id) return false;
        const otherY = placed.get(other.id);
        if (otherY === undefined) return false;
        const dx = Math.abs(other.x - label.x);
        if (dx > (label.width + other.width) / 2 + 2) return false;
        return Math.abs(otherY - y) < label.halfHeight * 2 + 1;
      });
      if (!clash) break;
      const direction = label.above ? -1 : 1;
      y += direction * (label.halfHeight * 2 + 1);
    }
    placed.set(label.id, y);
  }
  return placed;
}

interface LevelLabel {
  id: string;
  /** the top edge of the label box */
  top: number;
  label: string;
  color: string;
}

/**
 * Places the labels of the horizontal levels on the left side.
 *
 * Two levels that are close in price would draw their labels on top of each
 * other, so every label is pushed away from the one above it until the label
 * boxes no longer overlap.
 */
function layoutLevelLabels(labels: LevelLabel[]): LevelLabel[] {
  const sorted = [...labels].sort((a, b) => a.top - b.top);
  const gap = 11;
  for (let i = 1; i < sorted.length; i += 1) {
    const previous = sorted[i - 1];
    const current = sorted[i];
    if (current.top - previous.top < gap) current.top = previous.top + gap;
  }
  return sorted;
}

/**
 * Finds the index of a candle with the given timestamp.
 */
function indexOfTime(candles: Candle[], time: number): number {
  let low = 0;
  let high = candles.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const value = candles[mid].time;
    if (value === time) return mid;
    if (value < time) low = mid + 1;
    else high = mid - 1;
  }
  return -1;
}

/**
 * One candle of the chart.
 *
 * The component is memoized, so a candle is only redrawn when its own
 * geometry really changed. While the forming candle grows, the history keeps
 * its elements and the screen is not rebuilt from scratch.
 */
const CandleGlyph = React.memo(function CandleGlyph({
  x,
  color,
  up,
  closed,
  high,
  low,
  bodyTop,
  bodyHeight,
}: {
  x: number;
  color: string;
  up: boolean;
  closed: boolean;
  high: number;
  low: number;
  bodyTop: number;
  bodyHeight: number;
}) {
  return (
    <G>
      <Line
        x1={x}
        x2={x}
        y1={high}
        y2={low}
        stroke={color}
        strokeWidth={1}
        opacity={closed ? 1 : 0.6}
      />
      <Rect
        x={x - BODY_WIDTH / 2}
        y={bodyTop}
        width={BODY_WIDTH}
        height={bodyHeight}
        fill={up ? COLORS.up : COLORS.down}
        opacity={closed ? 1 : 0.5}
        rx={0.8}
      />
    </G>
  );
});

/**
 * One column of the volume histogram.
 *
 * The component is memoized for the same reason as the candle.
 */
const VolumeGlyph = React.memo(function VolumeGlyph({
  x,
  up,
  closed,
  top,
  bottom,
}: {
  x: number;
  up: boolean;
  closed: boolean;
  top: number;
  bottom: number;
}) {
  return (
    <Rect
      x={x - BODY_WIDTH / 2}
      y={top}
      width={BODY_WIDTH}
      height={Math.max(0.5, bottom - top)}
      fill={up ? COLORS.up : COLORS.down}
      opacity={closed ? 0.28 : 0.16}
    />
  );
});

export function CandleChart({
  candles,
  swings,
  sweeps,
  potentialSweeps,
  chochs,
  levels = [],
  height = 320,
  showVolume = true,
  intelligence = null,
  annotations = DEFAULT_ANNOTATIONS,
  livePrice = null,
  selectedIndex = null,
  onSelectCandle,
}: Props) {
  const [layoutWidth, setLayoutWidth] = useState(0);
  const [barWidth, setBarWidth] = useState(DEFAULT_BAR_WIDTH);
  const [offset, setOffset] = useState(0);
  const [follow, setFollow] = useState(true);
  const [crosshair, setCrosshair] = useState<{ x: number; y: number } | null>(null);

  /**
   * The width of the plot area.
   *
   * The price axis is a separate column next to the plot, so the plot uses
   * the whole width it was given. Subtracting the axis here would leave an
   * empty strip between the newest candle and the axis.
   */
  const plotWidth = Math.max(120, layoutWidth);
  const total = candles.length;

  /**
   * The levels that are drawn.
   *
   * The setup levels can be switched off on their own. When the forensic
   * layer is present, the liquidity levels of the setup engine are left out,
   * because the liquidity map of the engine already draws them - with their
   * state and their weight.
   */
  const visibleLevels = useMemo(() => {
    let list = levels;
    if (!annotations.setup) {
      list = list.filter((level) => level.kind === 'bsl' || level.kind === 'ssl');
    }
    if (intelligence) {
      list = list.filter((level) => level.kind !== 'bsl' && level.kind !== 'ssl');
    }
    return list;
  }, [levels, annotations.setup, intelligence]);

  /**
   * The candle that sits at the left edge of the plot is remembered by its
   * timestamp, so a new candle that arrives while the user reads history
   * does not move the chart under the cursor.
   */
  const anchorRef = useRef<{ time: number; index: number } | null>(null);
  // --- the viewport follows the newest candles when Auto Follow is on -----
  useEffect(() => {
    if (!total) return;
    if (follow) {
      setOffset(followOffset(total, barWidth, plotWidth));
      anchorRef.current = null;
      return;
    }
    // The series slid (the window moved by one bar). The candle that was
    // under the cursor keeps its position on screen.
    const anchor = anchorRef.current;
    if (!anchor) return;
    const index = indexOfTime(candles, anchor.time);
    if (index < 0) return;
    if (index === anchor.index) return;
    const delta = index - anchor.index;
    anchorRef.current = { time: anchor.time, index };
    setOffset((current) => clampOffset(current + delta, total, barWidth, plotWidth));
  }, [candles, total, follow, barWidth, plotWidth]);

  const visible = useMemo(() => {
    const { first, last } = visibleRange(offset, barWidth, plotWidth, total);
    if (last < first) return { first: 0, last: -1, slice: [] as Candle[] };
    return { first, last, slice: candles.slice(first, last + 1) };
  }, [candles, offset, barWidth, plotWidth, total]);

  /**
   * The price scale of the plot.
   *
   * The scale is snapped to the grid of the axis, so the extremes of the
   * plot are gridlines too. A small move of the forming candle inside one
   * grid cell therefore leaves the scale untouched, and the history of the
   * chart does not have to be redrawn.
   */
  const { min, max, step: scaleStep } = useMemo(() => {
    let low = Infinity;
    let high = -Infinity;
    for (const candle of visible.slice) {
      if (candle.low < low) low = candle.low;
      if (candle.high > high) high = candle.high;
    }
    if (!Number.isFinite(low) || !Number.isFinite(high)) {
      return { min: 0, max: 1, step: 1 };
    }
    const candleRange = high - low || high * 0.001 || 1;
    // A level that sits far outside the candles would stretch the chart and
    // waste most of the panel. Only nearby levels are pulled into the range,
    // the rest is marked with an arrow at the edge of the panel.
    const reach = candleRange * 0.12;
    let paddedLow = low;
    let paddedHigh = high;
    for (const level of visibleLevels) {
      const candidates = [level.price];
      if (level.zoneLow !== undefined) candidates.push(level.zoneLow);
      if (level.zoneHigh !== undefined) candidates.push(level.zoneHigh);
      for (const price of candidates) {
        if (price < paddedLow && price >= low - reach) paddedLow = price;
        if (price > paddedHigh && price <= high + reach) paddedHigh = price;
      }
    }
    const padding = (paddedHigh - paddedLow) * 0.08 || high * 0.001;
    const rawLow = paddedLow - padding;
    const rawHigh = paddedHigh + padding;
    const step = niceStep(rawHigh - rawLow, 7);
    const snappedLow = Math.floor(rawLow / step) * step;
    const snappedHigh = Math.ceil(rawHigh / step) * step;
    return {
      min: snappedHigh > snappedLow ? snappedLow : rawLow,
      max: snappedHigh > snappedLow ? snappedHigh : rawHigh,
      step,
    };
  }, [visible.slice, visibleLevels]);

  const volumeActive = showVolume && visible.slice.some((candle) => (candle.volume ?? 0) > 0);
  const totalPlotHeight = height - PAD_TOP - PAD_BOTTOM;
  const volumeHeight = volumeActive ? Math.round(totalPlotHeight * VOLUME_RATIO) : 0;
  const priceHeight = totalPlotHeight - (volumeActive ? volumeHeight + VOLUME_GAP : 0);
  const volumeTop = PAD_TOP + priceHeight + VOLUME_GAP;

  const xFor = useCallback(
    (index: number) => xForIndex(offset, barWidth, index),
    [offset, barWidth]
  );
  const yFor = useCallback(
    (price: number) => PAD_TOP + ((max - price) / (max - min || 1)) * priceHeight,
    [max, min, priceHeight]
  );

  const maxVolume = useMemo(() => {
    let value = 0;
    for (const candle of visible.slice) value = Math.max(value, candle.volume ?? 0);
    return value;
  }, [visible.slice]);

  const volumeY = (candle: Candle) => {
    if (!maxVolume) return volumeTop + volumeHeight;
    const ratio = (candle.volume ?? 0) / maxVolume;
    return volumeTop + volumeHeight - ratio * volumeHeight;
  };

  const { gridPrices, axisLabels, priceDecimals } = useMemo(() => {
    // The scale was snapped to a step of the grid, so the same step is used
    // for the gridlines. The extremes of the plot are gridlines too.
    const step = scaleStep || niceStep(max - min, 7);
    const first = Math.ceil(min / step) * step;
    const prices: number[] = [];
    for (let price = first; price <= max; price += step) {
      prices.push(Number(price.toFixed(6)));
      if (prices.length > 24) break;
    }
    // The axis and the level tags use the same precision, so the right hand
    // column reads like one consistent price scale.
    const decimals = step >= 0.1 ? 2 : 3;
    const labels = prices.map((price) => ({
      price,
      text: price.toFixed(decimals),
    }));
    return { gridPrices: prices, axisLabels: labels, priceDecimals: decimals };
  }, [min, max, scaleStep]);

  const visibleSwings = useMemo(
    () => swings.filter((swing) => swing.index >= visible.first && swing.index <= visible.last),
    [swings, visible.first, visible.last]
  );
  const visibleSweeps = useMemo(
    () => sweeps.filter((sweep) => sweep.sweepIndex >= visible.first && sweep.sweepIndex <= visible.last),
    [sweeps, visible.first, visible.last]
  );
  const visiblePotentials = useMemo(
    () =>
      potentialSweeps.filter(
        (sweep) => sweep.sweepIndex >= visible.first && sweep.sweepIndex <= visible.last
      ),
    [potentialSweeps, visible.first, visible.last]
  );
  const visibleChoCHs = useMemo(
    () => chochs.filter((event) => event.chochIndex >= visible.first && event.chochIndex <= visible.last),
    [chochs, visible.first, visible.last]
  );

  // --- the second opinion of the engine --------------------------------------
  /**
   * The liquidity levels that are drawn.
   *
   * Only the levels that sit inside the visible price band are drawn. The
   * untouched ones keep their weight, everything that is already history is
   * faded and capped, so a long history cannot flood the chart.
   */
  const visibleLiquidity = useMemo(() => {
    if (!intelligence || !annotations.liquidity) return [];
    const inBand = intelligence.liquidity.levels.filter(
      (level) => level.price <= max && level.price >= min
    );
    const untouched = inBand.filter((level) => level.state === 'unswept');
    const history = inBand.filter((level) => level.state !== 'unswept');
    return [...untouched, ...history.slice(0, 8)];
  }, [intelligence, annotations.liquidity, min, max]);

  /**
   * The liquidity events with their evidence, limited to the visible range.
   */
  const visibleEvidence = useMemo(() => {
    if (!intelligence || !annotations.sweeps) return [];
    return intelligence.evidence
      .filter(
        (item) => item.breakoutIndex >= visible.first && item.breakoutIndex <= visible.last
      )
      .slice(-6);
  }, [intelligence, annotations.sweeps, visible.first, visible.last]);

  /**
   * The forensic structure events, limited to the visible range.
   */
  const visibleStructure = useMemo(() => {
    if (!intelligence || !annotations.structure) return [];
    return intelligence.structure
      .filter((item) => item.eventIndex >= visible.first && item.eventIndex <= visible.last)
      .slice(-6);
  }, [intelligence, annotations.structure, visible.first, visible.last]);
  /**
   * Only the newest markers carry a text label.
   *
   * The markers themselves are always drawn, so the history stays readable,
   * but the chart never fills up with the same label over and over.
   */
  const labelledEvidence = useMemo(
    () => new Set(visibleEvidence.slice(-2).map((item) => item.id)),
    [visibleEvidence]
  );
  const labelledStructure = useMemo(
    () => new Set(visibleStructure.slice(-2).map((item) => item.id)),
    [visibleStructure]
  );


  // --- the marker labels are laid out so that they never overlap ----------
  /**
   * How many markers may carry a text label.
   *
   * A narrow chart has no room for many labels, so fewer of them are drawn
   * there. The markers themselves are always drawn.
   */
  const labelBudget = plotWidth < 420 ? 2 : MAX_LABELS;

  const labelledSweeps = useMemo(
    () => visibleSweeps.slice(-labelBudget),
    [visibleSweeps, labelBudget]
  );
  const labelledChoCHs = useMemo(
    () => visibleChoCHs.slice(-labelBudget),
    [visibleChoCHs, labelBudget]
  );
  const labelledPotentials = useMemo(
    () => visiblePotentials.slice(-labelBudget),
    [visiblePotentials, labelBudget]
  );
  const labelledSwings = useMemo(
    () => new Set(visibleSwings.slice(-MAX_LABELS * 2).map((swing) => swing.id)),
    [visibleSwings]
  );

  const markerLabels = useMemo(() => {
    const labels: MarkerLabel[] = [];
    // The forensic layer carries its own labels, so the legacy labels of the
    // detector are left out when it is present. That keeps the chart free of
    // two labels for the same event.
    for (const sweep of intelligence ? [] : labelledSweeps) {
      const y = yFor(sweep.sweepPrice);
      const below = sweep.side === 'SSL';
      const text = `${sweep.side} swept`;
      labels.push({
        id: `sweep-${sweep.id}`,
        x: xFor(sweep.sweepIndex),
        y: below ? y + 13 : y - 10,
        halfHeight: 5,
        width: text.length * 3.4 + 6,
        above: !below,
      });
    }
    for (const event of intelligence ? [] : labelledChoCHs) {
      const y = yFor(event.protectedLevel);
      const above = event.direction === 'bullish';
      const text = above ? 'Bullish CHoCH' : 'Bearish CHoCH';
      labels.push({
        id: `choch-${event.id}`,
        x: xFor(event.chochIndex),
        y: above ? y - 11 : y + 16,
        halfHeight: 5,
        width: text.length * 3.7 + 8,
        above,
      });
    }
    for (const sweep of intelligence ? [] : labelledPotentials) {
      const y = yFor(sweep.sweepPrice);
      const below = sweep.side === 'SSL';
      labels.push({
        id: `pot-${sweep.id}`,
        x: xFor(sweep.sweepIndex),
        y: below ? y + 11 : y - 4,
        halfHeight: 4,
        width: sweep.side.length * 3.7 + 4,
        above: !below,
      });
    }
    // --- the labels of the forensic layer ------------------------------------
    for (const item of visibleEvidence) {
      if (!labelledEvidence.has(item.id)) continue;
      const y = yFor(item.breakoutPrice);
      const below = item.side === 'SSL';
      const text = item.label;
      labels.push({
        id: `evidence-${item.id}`,
        x: xFor(item.breakoutIndex) + 6,
        y: below ? y + 12 : y - 9,
        halfHeight: 5,
        width: text.length * 4.2 + 6,
        above: !below,
      });
    }
    for (const item of visibleStructure) {
      if (!labelledStructure.has(item.id)) continue;
      const price = item.protectedPrice ?? item.brokenPrice ?? 0;
      if (!price) continue;
      const y = yFor(price);
      const above = item.direction === 'bullish';
      const text =
        item.status === 'confirmed'
          ? `CHoCH ${item.protectedType ?? ''}`.trim()
          : item.status === 'potential'
            ? 'POT BRK'
            : item.status === 'failed'
              ? 'FAILED CHoCH'
              : 'BOS';
      labels.push({
        id: `struct-${item.id}`,
        x: xFor(item.eventIndex) + 6,
        y: above ? y - 12 : y + 17,
        halfHeight: 5,
        width: text.length * 4.2 + 8,
        above,
      });
    }
    return layoutMarkerLabels(labels);
  }, [
    labelledSweeps,
    labelledChoCHs,
    labelledPotentials,
    visibleEvidence,
    visibleStructure,
    labelledEvidence,
    labelledStructure,
    intelligence,
    min,
    max,
    offset,
    barWidth,
  ]);

  // --- zoom ----------------------------------------------------------------
  const applyZoom = useCallback(
    (factor: number, anchorX: number) => {
      const nextBarWidth = clampBarWidth(barWidth * factor);
      const raw = zoomOffset(offset, barWidth, nextBarWidth, anchorX);
      const nextOffset = clampOffset(raw, total, nextBarWidth, plotWidth);
      setBarWidth(nextBarWidth);
      setOffset(nextOffset);
    },
    [barWidth, offset, total, plotWidth]
  );

  const zoomBy = useCallback(
    (factor: number) => {
      const anchorX = plotWidth - RIGHT_MARGIN - barWidth / 2;
      applyZoom(factor, anchorX);
    },
    [applyZoom, plotWidth, barWidth]
  );

  const resetZoom = useCallback(() => {
    const nextBarWidth = DEFAULT_BAR_WIDTH;
    const anchorX = plotWidth - RIGHT_MARGIN - nextBarWidth / 2;
    const raw = zoomOffset(offset, barWidth, nextBarWidth, anchorX);
    setBarWidth(nextBarWidth);
    setOffset(clampOffset(raw, total, nextBarWidth, plotWidth));
  }, [offset, barWidth, total, plotWidth]);

  /**
   * Remembers the candle that sits at the left edge of the plot.
   *
   * When the next update arrives the series may have slid by one bar, so the
   * viewport is moved by the same amount and the candle the user is looking
   * at stays where it is.
   */
  const setAnchor = useCallback(
    (viewportOffset: number, viewportBarWidth: number) => {
      const index = Math.floor(
        indexAtX(viewportOffset, viewportBarWidth, 0)
      );
      const candle = candles[index];
      if (!candle) {
        anchorRef.current = null;
        return;
      }
      anchorRef.current = { time: candle.time, index };
    },
    [candles]
  );

  const goLive = useCallback(() => {
    setFollow(true);
    setOffset(followOffset(total, barWidth, plotWidth));
    anchorRef.current = null;
  }, [total, barWidth, plotWidth]);

  const toggleFollow = useCallback(() => {
    if (follow) {
      setFollow(false);
      // Remember where the user is, so the chart does not jump when the next
      // candle arrives.
      setAnchor(offset, barWidth);
      return;
    }
    goLive();
  }, [follow, goLive, offset, barWidth, setAnchor]);

  // --- the mouse and touch gestures ----------------------------------------
  const gestureStateRef = useRef<ChartGestureState>({ barWidth, offset });
  gestureStateRef.current = { barWidth, offset };

  const handleGestureChange = useCallback(
    (next: ChartGestureState, source: ChartGestureSource) => {
      setBarWidth(next.barWidth);
      setOffset(next.offset);
      // Moving the chart by hand takes the user out of the automatic mode,
      // so the viewport does not jump back to the newest candle.
      if (source === 'pan' && follow) {
        setFollow(false);
        anchorRef.current = null;
      }
    },
    [follow]
  );

  const handlePanEnd = useCallback(
    (panOffset: number) => {
      setAnchor(panOffset, gestureStateRef.current.barWidth);
    },
    [setAnchor]
  );

  const handleHover = useCallback((x: number, y: number) => {
    if (x < 0) {
      setCrosshair(null);
      return;
    }
    setCrosshair({
      x: Math.min(Math.max(x, 0), plotWidth),
      y: Math.min(Math.max(y, PAD_TOP), PAD_TOP + priceHeight),
    });
  }, [plotWidth, priceHeight]);

  /**
   * A tap that did not pan the chart selects the candle under it.
   *
   * The index is clamped to the visible window, so a tap on the empty space
   * of the axis still selects the nearest candle of the plot.
   */
  const handleTap = useCallback(
    (x: number) => {
      if (!onSelectCandle) return;
      const index = Math.round(indexAtX(offset, barWidth, x));
      const clamped = Math.min(visible.last, Math.max(visible.first, index));
      if (clamped < 0) return;
      onSelectCandle(clamped);
    },
    [onSelectCandle, offset, barWidth, visible.first, visible.last]
  );

  const { surfaceRef, nativeProps } = useChartGestures({
    plotWidth,
    total,
    stateRef: gestureStateRef,
    onChange: handleGestureChange,
    onPanEnd: handlePanEnd,
    onHover: handleHover,
    onTap: handleTap,
    zoomStep: ZOOM_STEP,
  });

  if (!candles.length) {
    return (
      <View style={[styles.empty, { height }]}>
        <Text style={styles.emptyText}>No candles available</Text>
      </View>
    );
  }

  const lastCandle = candles[candles.length - 1];
  const currentPrice = livePrice ?? lastCandle.close;
  const lastY = yFor(currentPrice);
  const lastUp = lastCandle.close >= lastCandle.open;

  const entryLevel = visibleLevels.find((level) => level.kind === 'entry') ?? null;
  const stopLevel = visibleLevels.find((level) => level.kind === 'stop') ?? null;
  const tp1Level = visibleLevels.find((level) => level.kind === 'tp1') ?? null;

  const hoverIndex = crosshair
    ? Math.min(
        visible.last,
        Math.max(visible.first, Math.round(indexAtX(offset, barWidth, crosshair.x)))
      )
    : -1;
  const hoverCandle = hoverIndex >= 0 ? candles[hoverIndex] : null;
  const hoverPrice = crosshair
    ? max - ((crosshair.y - PAD_TOP) / (priceHeight || 1)) * (max - min)
    : 0;

  const axisTags = useMemo(() => {
    const tags: AxisTag[] = [];
    const top = PAD_TOP;
    const bottom = PAD_TOP + priceHeight;
    const seen = new Set<string>();
    for (const level of visibleLevels) {
      if (level.kind === 'entry' || level.kind === 'orderBlock') continue;
      const y = yFor(level.price);
      if (y < top - 4 || y > bottom + 4) continue;
      // Two levels can share a price. The axis shows the price only once, so
      // the tags never sit on top of each other.
      const key = level.price.toFixed(priceDecimals);
      if (seen.has(key)) continue;
      seen.add(key);
      tags.push({
        key: level.id,
        price: level.price,
        y,
        text: key,
        color: level.color,
        muted: level.kind === 'invalidation',
      });
    }
    tags.push({
      key: 'last',
      price: currentPrice,
      y: lastY,
      text: currentPrice.toFixed(priceDecimals),
      color: lastUp ? COLORS.up : COLORS.down,
      solid: true,
    });
    return layoutAxisTags(tags);
  }, [visibleLevels, currentPrice, lastY, lastUp, min, max, priceDecimals, priceHeight]);

  const levelLabels = useMemo(() => {
    const entries: LevelLabel[] = [];
    for (const level of visibleLevels) {
      if (level.zoneLow !== undefined && level.zoneHigh !== undefined) {
        // A band is labelled above its top edge.
        entries.push({
          id: level.id,
          top: yFor(level.zoneHigh) - 9,
          label: level.label,
          color: level.color,
        });
        continue;
      }
      entries.push({
        id: level.id,
        top: yFor(level.price) - 9,
        label: level.label,
        color: level.color,
      });
    }
    // The promoted liquidity targets share the label column of the setup
    // levels, so the two never draw on top of each other.
    for (const level of visibleLiquidity) {
      if (level.emphasis !== 'primary') continue;
      entries.push({
        id: `liq-label-${level.id}`,
        top: yFor(level.price) - 9,
        label: `${level.side} ${level.price.toFixed(priceDecimals)}`,
        color: level.side === 'BSL' ? COLORS.bsl : COLORS.ssl,
      });
    }
    return layoutLevelLabels(entries);
  }, [visibleLevels, visibleLiquidity, min, max, priceHeight]);

  const legend = hoverCandle ?? lastCandle;
  const legendUp = legend.close >= legend.open;
  const legendChange = legend.open ? ((legend.close - legend.open) / legend.open) * 100 : 0;
  const visibleCandleCount = Math.max(1, Math.round(plotWidth / barWidth));

  const onLayout = (event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    if (!width) return;
    setLayoutWidth((current) => (Math.abs(current - width) > 0.5 ? width : current));
  };

  return (
    <View style={styles.wrapper}>
      {/* ---------------------------------------------------------------- */}
      {/* the viewport controls                                            */}
      {/* ---------------------------------------------------------------- */}
      <View style={styles.controls}>
        <View style={styles.controlGroup}>
          <Pressable
            onPress={() => zoomBy(1 / ZOOM_STEP)}
            style={styles.iconButton}
            accessibilityRole="button"
            accessibilityLabel="Zoom out"
          >
            <ZoomOut size={13} color={COLORS.muted} />
          </Pressable>
          <Pressable
            onPress={resetZoom}
            style={styles.iconButton}
            accessibilityRole="button"
            accessibilityLabel="Reset zoom"
          >
            <Maximize2 size={13} color={COLORS.muted} />
          </Pressable>
          <Pressable
            onPress={() => zoomBy(ZOOM_STEP)}
            style={styles.iconButton}
            accessibilityRole="button"
            accessibilityLabel="Zoom in"
          >
            <ZoomIn size={13} color={COLORS.muted} />
          </Pressable>
          <Text style={styles.zoomLabel}>{visibleCandleCount} bars</Text>
        </View>
        <View style={styles.controlGroup}>
          <Pressable
            onPress={toggleFollow}
            style={[styles.textButton, follow ? styles.textButtonActive : null]}
            accessibilityRole="button"
            accessibilityLabel="Auto follow"
          >
            <LocateFixed size={12} color={follow ? '#FFFFFF' : COLORS.muted} />
            <Text style={[styles.textButtonLabel, follow ? styles.textButtonLabelActive : null]}>
              AUTO
            </Text>
          </Pressable>
          <Pressable
            onPress={goLive}
            style={styles.liveButton}
            accessibilityRole="button"
            accessibilityLabel="Jump to the newest candles"
          >
            <Radio size={12} color="#FFFFFF" />
            <Text style={styles.liveLabel}>LIVE</Text>
          </Pressable>
        </View>
      </View>

      {/* ---------------------------------------------------------------- */}
      {/* OHLC legend                                                       */}
      {/* ---------------------------------------------------------------- */}
      <View style={styles.legend}>
        <View style={styles.legendRow}>
          <Text style={styles.legendTag}>{hoverIndex >= 0 ? 'HOVER' : 'LAST'}</Text>
          <Text style={styles.legendTime}>{formatTime(legend.time)}</Text>
          <Text style={styles.legendTag}>{follow ? 'FOLLOWING' : 'FREE'}</Text>
        </View>
        <View style={styles.legendRow}>
          <Text style={styles.legendItem}>
            O <Text style={styles.legendValue}>{legend.open.toFixed(priceDecimals)}</Text>
          </Text>
          <Text style={styles.legendItem}>
            H <Text style={styles.legendValue}>{legend.high.toFixed(priceDecimals)}</Text>
          </Text>
          <Text style={styles.legendItem}>
            L <Text style={styles.legendValue}>{legend.low.toFixed(priceDecimals)}</Text>
          </Text>
          <Text style={styles.legendItem}>
            C{' '}
            <Text style={[styles.legendValue, legendUp ? styles.up : styles.down]}>
              {legend.close.toFixed(priceDecimals)}
            </Text>
          </Text>
          <Text style={[styles.legendChange, legendUp ? styles.up : styles.down]}>
            {legendChange >= 0 ? '+' : ''}
            {legendChange.toFixed(2)}%
          </Text>
        </View>
      </View>

      <View style={styles.plotRow}>
        {/* ------------------------------------------------------------- */}
        {/* the price plot                                                */}
        {/* ------------------------------------------------------------- */}
        <View style={styles.plot} onLayout={onLayout}>
          <Svg width={plotWidth} height={height}>
            <Defs>
              <LinearGradient id="riskZone" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={COLORS.down} stopOpacity={0.26} />
                <Stop offset="1" stopColor={COLORS.down} stopOpacity={0.05} />
              </LinearGradient>
              <LinearGradient id="rewardZone" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={COLORS.up} stopOpacity={0.26} />
                <Stop offset="1" stopColor={COLORS.up} stopOpacity={0.05} />
              </LinearGradient>
            </Defs>

            {/* --- grid ----------------------------------------------- */}
            {gridPrices.map((price) => {
              const y = yFor(price);
              if (y > PAD_TOP + priceHeight + 0.5) return null;
              return (
                <Line
                  key={`grid-${price.toFixed(4)}`}
                  x1={PAD_LEFT}
                  x2={plotWidth}
                  y1={y}
                  y2={y}
                  stroke={COLORS.grid}
                  strokeWidth={1}
                />
              );
            })}

            {/* --- risk / reward zones ------------------------------ */}
            {entryLevel && stopLevel && (
              <Rect
                x={PAD_LEFT}
                y={Math.min(yFor(entryLevel.price), yFor(stopLevel.price))}
                width={plotWidth - PAD_LEFT}
                height={Math.abs(yFor(stopLevel.price) - yFor(entryLevel.price))}
                fill="url(#riskZone)"
              />
            )}
            {entryLevel && tp1Level && (
              <Rect
                x={PAD_LEFT}
                y={Math.min(yFor(entryLevel.price), yFor(tp1Level.price))}
                width={plotWidth - PAD_LEFT}
                height={Math.abs(yFor(tp1Level.price) - yFor(entryLevel.price))}
                fill="url(#rewardZone)"
              />
            )}

            {/* --- volume -------------------------------------------- */}
            {volumeActive &&
              visible.slice.map((candle, position) => {
                const index = visible.first + position;
                const x = xFor(index);
                const up = candle.close >= candle.open;
                const top = volumeY(candle);
                return (
                  <VolumeGlyph
                    key={`v-${candle.time}-${index}`}
                    x={x}
                    up={up}
                    closed={candle.closed}
                    top={top}
                    bottom={volumeTop + volumeHeight}
                  />
                );
              })}

            {/* --- the selected candle ------------------------------- */}
            {selectedIndex !== null &&
            selectedIndex >= visible.first &&
            selectedIndex <= visible.last ? (
              <Rect
                x={xFor(selectedIndex) - Math.max(barWidth * 0.42, 4)}
                y={PAD_TOP}
                width={Math.max(barWidth * 0.84, 8)}
                height={priceHeight}
                fill={COLORS.accent}
                opacity={0.16}
                rx={2}
              />
            ) : null}

            {/* --- candles ------------------------------------------ */}
            {visible.slice.map((candle, position) => {
              const index = visible.first + position;
              const x = xFor(index);
              const up = candle.close >= candle.open;
              const color = candle.closed ? (up ? COLORS.up : COLORS.down) : COLORS.accent;
              const bodyTop = yFor(Math.max(candle.open, candle.close));
              const bodyBottom = yFor(Math.min(candle.open, candle.close));
              const bodyHeight = Math.max(1.2, bodyBottom - bodyTop);
              return (
                <CandleGlyph
                  key={`c-${candle.time}-${index}`}
                  x={x}
                  color={color}
                  up={up}
                  closed={candle.closed}
                  high={yFor(candle.high)}
                  low={yFor(candle.low)}
                  bodyTop={bodyTop}
                  bodyHeight={bodyHeight}
                />
              );
            })}

            {/* --- swing levels ------------------------------------- */}
            {visibleSwings.map((swing) => {
              const x = xFor(swing.index);
              const y = yFor(swing.price);
              const color = swing.type === 'high' ? COLORS.bsl : COLORS.ssl;
              const offsetY = swing.type === 'high' ? -8 : 14;
              const labelled = labelledSwings.has(swing.id);
              return (
                <G key={swing.id}>
                  <Line
                    x1={x - 3.5}
                    x2={x + 3.5}
                    y1={y}
                    y2={y}
                    stroke={color}
                    strokeWidth={1.3}
                    opacity={0.85}
                  />
                  <Circle cx={x} cy={y} r={1.6} fill={color} opacity={0.9} />
                  {labelled && (
                    <SvgText
                      x={Math.min(Math.max(x, 12), plotWidth - 12)}
                      y={y + offsetY}
                      fill={color}
                      fontSize={6.5}
                      fontFamily={MONO}
                      textAnchor="middle"
                      opacity={0.75}
                    >
                      {swing.type === 'high' ? 'SH' : 'SL'}
                    </SvgText>
                  )}
                </G>
              );
            })}

            {/* --- the liquidity map ------------------------------------- */}
            {/* The untouched targets are drawn with a solid line, the other */}
            {/* levels are dashed and everything that is already history is   */}
            {/* dotted and faded, so the chart never shows every level with   */}
            {/* the same weight.                                              */}
            {visibleLiquidity.map((level) => {
              const y = yFor(level.price);
              if (y < PAD_TOP - 2 || y > PAD_TOP + priceHeight + 2) return null;
              const color = level.side === 'BSL' ? COLORS.bsl : COLORS.ssl;
              const style = liquidityLineStyle(level.emphasis);
              return (
                <G key={`liq-${level.id}`}>
                  <Line
                    x1={PAD_LEFT}
                    x2={plotWidth}
                    y1={y}
                    y2={y}
                    stroke={color}
                    strokeWidth={style.strokeWidth}
                    strokeDasharray={style.strokeDasharray}
                    opacity={level.opacity}
                  />
                </G>
              );
            })}

            {/* --- potential sweeps ---------------------------------- */}
            {(!intelligence ? visiblePotentials : []).map((sweep) => {
              const x = xFor(sweep.sweepIndex);
              const y = yFor(sweep.sweepPrice);
              const labelled = !intelligence && labelledPotentials.some((item) => item.id === sweep.id);
              const labelY = labelled ? markerLabels.get(`pot-${sweep.id}`) ?? y : y + 11;
              return (
                <G key={`pot-${sweep.id}`}>
                  <Line
                    x1={x - 3}
                    x2={x + 3}
                    y1={y}
                    y2={y}
                    stroke={COLORS.yellow}
                    strokeWidth={1.8}
                    strokeDasharray="2 2"
                    opacity={0.8}
                  />
                  {labelled && (
                    <SvgText
                      x={Math.min(Math.max(x, 12), plotWidth - 12)}
                      y={labelY}
                      fill={COLORS.yellow}
                      fontSize={6.5}
                      fontFamily={MONO}
                      textAnchor="middle"
                      opacity={0.8}
                    >
                      {sweep.side}?
                    </SvgText>
                  )}
                </G>
              );
            })}

            {/* --- confirmed sweeps ---------------------------------- */}
            {(!intelligence ? visibleSweeps : []).map((sweep) => {
              const x = xFor(sweep.sweepIndex);
              const y = yFor(sweep.sweepPrice);
              const labelled = !intelligence && labelledSweeps.some((item) => item.id === sweep.id);
              const label = `${sweep.side} swept`;
              const labelWidth = label.length * 3.4 + 6;
              const labelY = labelled ? markerLabels.get(`sweep-${sweep.id}`) ?? y : y;
              const labelX = Math.min(Math.max(x, labelWidth / 2 + 2), plotWidth - labelWidth / 2 - 2);
              return (
                <G key={`sweep-${sweep.id}`}>
                  <Line
                    x1={x - 3.5}
                    x2={x + 3.5}
                    y1={y}
                    y2={y}
                    stroke={COLORS.yellow}
                    strokeWidth={2.4}
                  />
                  <Circle
                    cx={x}
                    cy={y}
                    r={2.6}
                    fill={COLORS.bg}
                    stroke={COLORS.yellow}
                    strokeWidth={1.4}
                  />
                  {labelled && (
                    <>
                      <Rect
                        x={labelX - labelWidth / 2}
                        y={labelY - 7}
                        width={labelWidth}
                        height={9}
                        rx={2}
                        fill={COLORS.bg}
                      />
                      <SvgText
                        x={labelX}
                        y={labelY}
                        fill={COLORS.yellow}
                        fontSize={7}
                        fontWeight="bold"
                        fontFamily={MONO}
                        textAnchor="middle"
                      >
                        {label}
                      </SvgText>
                    </>
                  )}
                </G>
              );
            })}

            {/* --- CHoCH events --------------------------------------- */}
            {(!intelligence ? visibleChoCHs : []).map((event) => {
              const color = event.direction === 'bullish' ? COLORS.up : COLORS.down;
              const sweepX = xFor(event.sweep.sweepIndex);
              const chochX = xFor(event.chochIndex);
              const protectedY = yFor(event.protectedLevel);
              const sweptY = yFor(event.sweep.level);
              const labelAbove = event.direction === 'bullish';
              const label = labelAbove ? 'Bullish CHoCH' : 'Bearish CHoCH';
              const labelWidth = label.length * 3.7 + 8;
              const labelled = !intelligence && labelledChoCHs.some((item) => item.id === event.id);
              const labelY = labelled
                ? markerLabels.get(`choch-${event.id}`) ?? protectedY
                : labelAbove
                  ? protectedY - 11
                  : protectedY + 16;
              const labelX = Math.min(
                Math.max(chochX, labelWidth / 2 + 2),
                plotWidth - labelWidth / 2 - 2
              );
              return (
                <G key={`choch-${event.id}`}>
                  <Line
                    x1={sweepX}
                    x2={chochX}
                    y1={protectedY}
                    y2={protectedY}
                    stroke={color}
                    strokeWidth={1.3}
                    strokeDasharray="4 3"
                    opacity={0.9}
                  />
                  <Line
                    x1={sweepX}
                    x2={chochX}
                    y1={sweptY}
                    y2={protectedY}
                    stroke={color}
                    strokeWidth={1}
                    strokeDasharray="2 3"
                    opacity={0.65}
                  />
                  <Circle cx={chochX} cy={protectedY} r={3} fill={color} />
                  <Circle
                    cx={chochX}
                    cy={protectedY}
                    r={5.4}
                    fill="none"
                    stroke={color}
                    strokeWidth={1}
                    opacity={0.6}
                  />
                  {labelled && (
                    <>
                      <Rect
                        x={labelX - labelWidth / 2}
                        y={labelY - 8}
                        width={labelWidth}
                        height={10}
                        rx={2}
                        fill={COLORS.bg}
                      />
                      <SvgText
                        x={labelX}
                        y={labelY}
                        fill={color}
                        fontSize={7.5}
                        fontWeight="bold"
                        fontFamily={MONO}
                        textAnchor="middle"
                      >
                        {label}
                      </SvgText>
                    </>
                  )}
                </G>
              );
            })}

            {/* --- the forensic liquidity events ------------------------ */}
            {/* Every label of this layer carries the evidence of the event, */}
            {/* so a sweep is never drawn as a confirmed trap.                 */}
            {visibleEvidence.map((item) => {
              const x = xFor(item.breakoutIndex);
              const y = yFor(item.breakoutPrice);
              const levelY = yFor(item.originalLevel);
              const endX = xFor(item.reclaimIndex ?? item.breakoutIndex + 10);
              const color =
                item.status === 'suspected_trap'
                  ? COLORS.down
                  : item.status === 'trap_invalidated'
                    ? COLORS.faint
                    : COLORS.yellow;
              const label = item.label;
              const labelWidth = label.length * 4.2 + 6;
              const labelY = markerLabels.get(`evidence-${item.id}`) ?? y;
              // The label sits to the right of its marker, so it never fights
              // with the labels of the levels on the left of the plot.
              const labelX = Math.min(Math.max(x + 6, PAD_LEFT), plotWidth - labelWidth - 2);
              return (
                <G key={`evidence-${item.id}`}>
                  <Line
                    x1={x}
                    x2={Math.max(endX, x + 2)}
                    y1={levelY}
                    y2={levelY}
                    stroke={color}
                    strokeWidth={1}
                    strokeDasharray="3 2"
                    opacity={0.6}
                  />
                  <Line
                    x1={x - 3.5}
                    x2={x + 3.5}
                    y1={y}
                    y2={y}
                    stroke={color}
                    strokeWidth={2.2}
                  />
                  <Circle
                    cx={x}
                    cy={y}
                    r={2.6}
                    fill={COLORS.bg}
                    stroke={color}
                    strokeWidth={1.4}
                  />
                  {labelledEvidence.has(item.id) && (
                    <>
                      <Rect
                        x={labelX}
                        y={labelY - 7}
                        width={labelWidth}
                        height={9}
                        rx={2}
                        fill={COLORS.bg}
                        opacity={0.92}
                      />
                      <SvgText
                        x={labelX + 3}
                        y={labelY}
                        fill={color}
                        fontSize={6.8}
                        fontWeight="bold"
                        fontFamily={MONO}
                      >
                        {label}
                      </SvgText>
                    </>
                  )}
                </G>
              );
            })}

            {/* --- the forensic structure events ------------------------ */}
            {visibleStructure.map((item) => {
              const price = item.protectedPrice ?? item.brokenPrice;
              if (!price) return null;
              const x = xFor(item.eventIndex);
              const y = yFor(price);
              const color =
                item.status === 'confirmed'
                  ? item.direction === 'bullish'
                    ? COLORS.up
                    : COLORS.down
                  : item.status === 'potential'
                    ? COLORS.yellow
                    : item.status === 'failed'
                      ? COLORS.faint
                      : COLORS.muted;
              const sweepIndex = item.trapId
                ? (intelligence?.evidence ?? []).find((entry) => entry.id === item.trapId)
                    ?.breakoutIndex ?? null
                : null;
              const label =
                item.status === 'confirmed'
                  ? `CHoCH ${item.protectedType ?? ''}`.trim()
                  : item.status === 'potential'
                    ? 'POT BRK'
                    : item.status === 'failed'
                      ? 'FAILED CHoCH'
                      : 'BOS';
              const labelWidth = label.length * 4.2 + 8;
              const labelY = markerLabels.get(`struct-${item.id}`) ?? y;
              const labelX = Math.min(Math.max(x + 6, PAD_LEFT), plotWidth - labelWidth - 2);
              return (
                <G key={`struct-${item.id}`}>
                  {sweepIndex !== null && (
                    <Line
                      x1={xFor(sweepIndex)}
                      x2={x}
                      y1={y}
                      y2={y}
                      stroke={color}
                      strokeWidth={1.2}
                      strokeDasharray="4 3"
                      opacity={0.85}
                    />
                  )}
                  <Circle
                    cx={x}
                    cy={y}
                    r={item.status === 'confirmed' ? 3 : 2.2}
                    fill={item.status === 'confirmed' ? color : COLORS.bg}
                    stroke={color}
                    strokeWidth={1.2}
                  />
                  {item.status === 'confirmed' && (
                    <Circle
                      cx={x}
                      cy={y}
                      r={5.4}
                      fill="none"
                      stroke={color}
                      strokeWidth={1}
                      opacity={0.55}
                    />
                  )}
                  {labelledStructure.has(item.id) && (
                    <>
                      <Rect
                        x={labelX}
                        y={labelY - 8}
                        width={labelWidth}
                        height={10}
                        rx={2}
                        fill={COLORS.bg}
                        opacity={0.92}
                      />
                      <SvgText
                        x={labelX + 3}
                        y={labelY}
                        fill={color}
                        fontSize={7}
                        fontWeight="bold"
                        fontFamily={MONO}
                      >
                        {label}
                      </SvgText>
                    </>
                  )}
                </G>
              );
            })}

            {/* --- the setup levels ----------------------------------- */}
            {visibleLevels.map((level) => {
              const rawY = yFor(level.price);
              const plotTop = PAD_TOP;
              const plotBottom = PAD_TOP + priceHeight;
              const offScale = rawY < plotTop || rawY > plotBottom;
              const y = Math.min(plotBottom, Math.max(plotTop, rawY));
              if (level.zoneLow !== undefined && level.zoneHigh !== undefined) {
                const top = yFor(level.zoneHigh);
                const bottom = yFor(level.zoneLow);
                const bandTop = Math.min(top, bottom);
                const bandHeight = Math.max(2, Math.abs(bottom - top));
                if (bandTop > plotBottom || bandTop + bandHeight < plotTop) return null;
                return (
                  <G key={`level-${level.id}`}>
                    <Rect
                      x={PAD_LEFT}
                      y={bandTop}
                      width={plotWidth - PAD_LEFT}
                      height={bandHeight}
                      fill={level.color}
                      opacity={0.14}
                    />
                    <Line
                      x1={PAD_LEFT}
                      x2={plotWidth}
                      y1={bandTop}
                      y2={bandTop}
                      stroke={level.color}
                      strokeWidth={1.1}
                      strokeDasharray="5 3"
                    />
                    <Line
                      x1={PAD_LEFT}
                      x2={plotWidth}
                      y1={bandTop + bandHeight}
                      y2={bandTop + bandHeight}
                      stroke={level.color}
                      strokeWidth={1.1}
                      strokeDasharray="5 3"
                    />
                  </G>
                );
              }
              const dashed =
                level.kind === 'invalidation' || level.kind === 'bsl' || level.kind === 'ssl';
              return (
                <G key={`level-${level.id}`}>
                  <Line
                    x1={PAD_LEFT}
                    x2={plotWidth}
                    y1={y}
                    y2={y}
                    stroke={level.color}
                    strokeWidth={level.kind === 'stop' ? 1.6 : 1.2}
                    strokeDasharray={dashed ? '3 3' : undefined}
                    opacity={level.kind === 'invalidation' ? 0.7 : 0.95}
                  />
                  {offScale && (
                    <SvgText
                      x={plotWidth - 6}
                      y={rawY < plotTop ? plotTop + 8 : plotBottom - 4}
                      fill={level.color}
                      fontSize={8}
                      fontWeight="bold"
                      fontFamily={MONO}
                      textAnchor="end"
                      opacity={0.9}
                    >
                      {rawY < plotTop ? '▲' : '▼'}
                    </SvgText>
                  )}
                </G>
              );
            })}

            {/* --- the live price line --------------------------------- */}
            {/* It is drawn after the levels, so the current price is never */}
            {/* hidden behind a line of the history.                         */}
            <Line
              x1={PAD_LEFT}
              x2={plotWidth}
              y1={lastY}
              y2={lastY}
              stroke={lastUp ? COLORS.up : COLORS.down}
              strokeWidth={1}
              strokeDasharray="4 3"
              opacity={0.85}
            />

            {/* --- the level labels ------------------------------------ */}
            {/* They are drawn last, so no line of another level can run    */}
            {/* through a label.                                            */}
            {levelLabels.map((entry) => (
              <G key={`llabel-${entry.id}`}>
                <Rect
                  x={PAD_LEFT + 3}
                  y={entry.top}
                  width={entry.label.length * 3.9 + 8}
                  height={9}
                  rx={2}
                  fill={COLORS.bg}
                />
                <SvgText
                  x={PAD_LEFT + 7}
                  y={entry.top + 7}
                  fill={entry.color}
                  fontSize={7.5}
                  fontWeight="bold"
                  fontFamily={MONO}
                >
                  {entry.label}
                </SvgText>
              </G>
            ))}

            {/* --- the crosshair --------------------------------------- */}
            {crosshair && (
              <G>
                <Line
                  x1={crosshair.x}
                  x2={crosshair.x}
                  y1={PAD_TOP}
                  y2={PAD_TOP + priceHeight}
                  stroke={COLORS.faint}
                  strokeWidth={1}
                  strokeDasharray="3 3"
                />
                <Line
                  x1={PAD_LEFT}
                  x2={plotWidth}
                  y1={crosshair.y}
                  y2={crosshair.y}
                  stroke={COLORS.faint}
                  strokeWidth={1}
                  strokeDasharray="3 3"
                />
              </G>
            )}
          </Svg>

          {/* ---------------------------------------------------------- */}
          {/* the interaction surface                                   */}
          {/* ---------------------------------------------------------- */}
          <View
            ref={surfaceRef}
            style={styles.overlay}
            {...(Platform.OS === 'web' ? {} : nativeProps)}
          />
        </View>

        {/* ------------------------------------------------------------- */}
        {/* the price axis                                                 */}
        {/* ------------------------------------------------------------- */}
        <View style={[styles.axis, { width: AXIS_WIDTH, height }]} pointerEvents="none">
          <Svg width={AXIS_WIDTH} height={height}>
            <Rect x={0} y={0} width={AXIS_WIDTH} height={height} fill={COLORS.panelAlt} />
            <Line x1={0} y1={0} x2={0} y2={height} stroke={COLORS.border} strokeWidth={1} />
            {axisLabels.map((item) => {
              const y = yFor(item.price);
              if (y > PAD_TOP + priceHeight - 6 || y < PAD_TOP + 4) return null;
              // A level tag already shows this price.
              if (axisTags.some((tag) => Math.abs(tag.y - y) < 9)) return null;
              return (
                <SvgText
                  key={`ax-${item.price.toFixed(4)}`}
                  x={6}
                  y={y + 3}
                  fill={COLORS.faint}
                  fontSize={8.5}
                  fontFamily={MONO}
                >
                  {item.text}
                </SvgText>
              );
            })}
            {axisTags.map((tag) => (
              <G key={`tag-${tag.key}`}>
                <Rect
                  x={1}
                  y={tag.y - AXIS_TAG_HEIGHT / 2}
                  width={AXIS_WIDTH - 2}
                  height={AXIS_TAG_HEIGHT}
                  rx={2}
                  fill={tag.solid ? tag.color : COLORS.panel}
                  stroke={tag.solid ? tag.color : COLORS.border}
                  strokeWidth={1}
                  opacity={tag.solid ? 0.95 : 1}
                />
                <SvgText
                  x={6}
                  y={tag.y + 3}
                  fill={tag.solid ? '#08110C' : tag.color}
                  fontSize={8.5}
                  fontWeight={
                    tag.solid || tag.key === 'stop' || tag.key === 'tp1' ? 'bold' : 'normal'
                  }
                  fontFamily={MONO}
                  opacity={tag.muted ? 0.7 : 1}
                >
                  {tag.text}
                </SvgText>
              </G>
            ))}
            {crosshair && (
              <G>
                <Rect
                  x={1}
                  y={crosshair.y - AXIS_TAG_HEIGHT / 2}
                  width={AXIS_WIDTH - 2}
                  height={AXIS_TAG_HEIGHT}
                  rx={2}
                  fill={COLORS.muted}
                />
                <SvgText
                  x={6}
                  y={crosshair.y + 3}
                  fill="#0B0E13"
                  fontSize={8.5}
                  fontWeight="bold"
                  fontFamily={MONO}
                >
                  {hoverPrice.toFixed(priceDecimals)}
                </SvgText>
              </G>
            )}
          </Svg>
        </View>
      </View>

      {/* ----------------------------------------------------------------- */}
      {/* the time axis and the legend                                       */}
      {/* ----------------------------------------------------------------- */}
      <View style={styles.axisRow}>
        <Text style={styles.axisText}>
          {visible.slice.length ? formatDate(visible.slice[0].time) : ''}
        </Text>
        <Text style={styles.axisText}>
          {follow ? 'following the newest candles' : 'history · drag to pan'}
        </Text>
        <Text style={styles.axisText}>
          {visible.slice.length ? formatDate(visible.slice[visible.slice.length - 1].time) : ''}
        </Text>
      </View>

      <View style={styles.legendRow}>
        <View style={styles.legendItem}>
          <View style={[styles.dot, { backgroundColor: COLORS.yellow }]} />
          <Text style={styles.legendKey}>swept</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.dot, { backgroundColor: COLORS.bsl }]} />
          <Text style={styles.legendKey}>swing high</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.dot, { backgroundColor: COLORS.ssl }]} />
          <Text style={styles.legendKey}>swing low</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.dot, { backgroundColor: COLORS.up }]} />
          <Text style={styles.legendKey}>CHoCH</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.dot, { backgroundColor: COLORS.accent }]} />
          <Text style={styles.legendKey}>forming</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    width: '100%',
  },
  plotRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  plot: {
    position: 'relative',
    flex: 1,
    overflow: 'hidden',
  },
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'transparent',
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
    gap: 8,
  },
  controlGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  iconButton: {
    width: 26,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.panelAlt,
  },
  zoomLabel: {
    color: COLORS.faint,
    fontSize: 9.5,
    fontFamily: MONO,
    marginLeft: 2,
  },
  textButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    height: 24,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.panelAlt,
  },
  textButtonActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  textButtonLabel: {
    color: COLORS.muted,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  textButtonLabelActive: {
    color: '#FFFFFF',
  },
  liveButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    height: 24,
    borderRadius: 6,
    backgroundColor: COLORS.down,
  },
  liveLabel: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  axis: {
    borderLeftWidth: 1,
    borderLeftColor: COLORS.border,
  },
  legend: {
    marginBottom: 6,
    gap: 3,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  legendTag: {
    color: COLORS.faint,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  legendTime: {
    color: COLORS.muted,
    fontSize: 9.5,
    fontFamily: MONO,
    flex: 1,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  legendKey: {
    color: COLORS.faint,
    fontSize: 9,
  },
  legendValue: {
    color: COLORS.text,
    fontSize: 9.5,
    fontFamily: MONO,
  },
  legendChange: {
    fontSize: 9.5,
    fontFamily: MONO,
    fontWeight: '700',
  },
  up: {
    color: COLORS.up,
  },
  down: {
    color: COLORS.down,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  axisRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 3,
  },
  axisText: {
    color: COLORS.faint,
    fontSize: 9,
    fontFamily: MONO,
  },
  empty: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.panelAlt,
  },
  emptyText: {
    color: COLORS.muted,
    fontSize: 12,
  },
});
