import { useCallback, useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import {
  clampBarWidth,
  clampOffset,
  zoomOffset,
} from './chartViewport';

export interface ChartGestureState {
  barWidth: number;
  offset: number;
}

/** where a viewport change came from */
export type ChartGestureSource = 'pan' | 'zoom';

export interface ChartGestureOptions {
  /** the width of the plot area in pixels */
  plotWidth: number;
  /** the number of candles in the series */
  total: number;
  /** the live viewport state */
  stateRef: { current: ChartGestureState };
  /** called with the new viewport state */
  onChange: (state: ChartGestureState, source: ChartGestureSource) => void;
  /** called when the user starts dragging the chart */
  onPanStart?: () => void;
  /** called when the user stops dragging the chart */
  onPanEnd?: (offset: number) => void;
  /** called with the pointer position over the plot */
  onHover?: (x: number, y: number) => void;
  /**
   * Called with the position of a tap that did not move the chart.
   *
   * A tap is a click that did not turn into a drag, so the chart can select
   * the candle under the finger without fighting the pan gesture.
   */
  onTap?: (x: number, y: number) => void;
  /** the zoom factor of one wheel notch */
  zoomStep?: number;
}

interface DomNode {
  addEventListener?: (type: string, handler: (event: any) => void, options?: unknown) => void;
  removeEventListener?: (type: string, handler: (event: any) => void) => void;
  getBoundingClientRect?: () => { left: number; top: number };
  setPointerCapture?: (id: number) => void;
  releasePointerCapture?: (id: number) => void;
  style?: Record<string, string>;
}

/**
 * The mouse and touch gestures of the chart.
 *
 * On the web the gestures are handled with the pointer events of the
 * browser. They cover the mouse (click and drag), the touch (drag) and the
 * pinch (two pointers) with one code path, and they never let the page
 * scroll while the chart is being dragged.
 *
 * On a native platform the responder system of React Native is used, so the
 * chart also pans on a device.
 */
export function useChartGestures({
  plotWidth,
  total,
  stateRef,
  onChange,
  onPanStart,
  onPanEnd,
  onHover,
  onTap,
  zoomStep = 1.18,
}: ChartGestureOptions) {
  const nodeRef = useRef<DomNode | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const dragRef = useRef<{
    startX: number;
    startY: number;
    startOffset: number;
    moved: boolean;
    vertical: boolean;
    pinchStartDistance: number;
    pinchStartBarWidth: number;
  } | null>(null);

  const optionsRef = useRef({ plotWidth, total, onChange, onPanStart, onPanEnd, onHover, onTap, zoomStep });
  optionsRef.current = { plotWidth, total, onChange, onPanStart, onPanEnd, onHover, onTap, zoomStep };

  const applyZoom = useCallback((factor: number, anchorX: number) => {
    const options = optionsRef.current;
    const current = stateRef.current;
    const nextBarWidth = clampBarWidth(current.barWidth * factor);
    const raw = zoomOffset(current.offset, current.barWidth, nextBarWidth, anchorX);
    const nextOffset = clampOffset(raw, options.total, nextBarWidth, options.plotWidth);
    const next = { barWidth: nextBarWidth, offset: nextOffset };
    stateRef.current = next;
    options.onChange(next, 'zoom');
  }, [stateRef]);

  // --- web: pointer, wheel and hover -------------------------------------
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = nodeRef.current;
    if (!node || typeof node.addEventListener !== 'function') return;
    // The browser may still scroll the page vertically (the chart sits inside
    // a long page), but a horizontal drag belongs to the chart and never
    // scrolls anything.
    if (node.style) node.style.touchAction = 'pan-y';

    const localPoint = (event: any) => {
      const rect = node.getBoundingClientRect?.();
      if (!rect) return { x: 0, y: 0 };
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };

    const handleDown = (event: any) => {
      if (event.button !== undefined && event.button !== 0) return;
      const point = localPoint(event);
      pointers.current.set(event.pointerId, point);
      try {
        node.setPointerCapture?.(event.pointerId);
      } catch {
        // the browser refuses the capture when the pointer is gone
      }
      const current = stateRef.current;
      dragRef.current = {
        startX: point.x,
        startY: point.y,
        startOffset: current.offset,
        moved: false,
        vertical: false,
        pinchStartDistance: 0,
        pinchStartBarWidth: current.barWidth,
      };
      optionsRef.current.onPanStart?.();
      // A mouse drag must never select the text of the page. A finger may
      // scroll the page, so the touch gesture is left alone.
      if (event.pointerType === 'mouse' || event.pointerType === undefined) {
        event.preventDefault?.();
      }
    };

    const handleMove = (event: any) => {
      const point = localPoint(event);
      if (pointers.current.has(event.pointerId)) {
        pointers.current.set(event.pointerId, point);
      }
      optionsRef.current.onHover?.(point.x, point.y);

      const drag = dragRef.current;
      if (!drag) return;
      const active = [...pointers.current.values()];

      if (active.length >= 2) {
        const dx = active[0].x - active[1].x;
        const dy = active[0].y - active[1].y;
        const distance = Math.sqrt(dx * dx + dy * dy);
        if (!drag.pinchStartDistance) {
          drag.pinchStartDistance = distance;
          drag.pinchStartBarWidth = stateRef.current.barWidth;
          return;
        }
        const factor = drag.pinchStartDistance / Math.max(distance, 1);
        const options = optionsRef.current;
        const nextBarWidth = clampBarWidth(drag.pinchStartBarWidth * factor);
        const raw = zoomOffset(
          drag.startOffset,
          drag.pinchStartBarWidth,
          nextBarWidth,
          options.plotWidth / 2
        );
        const nextOffset = clampOffset(raw, options.total, nextBarWidth, options.plotWidth);
        const next = { barWidth: nextBarWidth, offset: nextOffset };
        stateRef.current = next;
        options.onChange(next, 'zoom');
        drag.moved = true;
        return;
      }

      const dx = point.x - drag.startX;
      const dy = point.y - drag.startY;
      // A finger that moves downwards scrolls the page, it does not move the
      // chart. Only a sideways drag pans the chart.
      if (event.pointerType === 'touch' && Math.abs(dy) > Math.abs(dx)) {
        drag.vertical = true;
      }
      if (drag.vertical) return;
      if (Math.abs(dx) > 1) drag.moved = true;
      const options = optionsRef.current;
      const barWidth = stateRef.current.barWidth;
      const nextOffset = clampOffset(
        drag.startOffset - dx / barWidth,
        options.total,
        barWidth,
        options.plotWidth
      );
      drag.startX = point.x;
      drag.startOffset = nextOffset;
      const next = { barWidth, offset: nextOffset };
      stateRef.current = next;
      options.onChange(next, 'pan');
    };

    const handleUp = (event: any) => {
      pointers.current.delete(event.pointerId);
      try {
        node.releasePointerCapture?.(event.pointerId);
      } catch {
        // the pointer was already released
      }
      if (pointers.current.size > 0) return;
      const drag = dragRef.current;
      dragRef.current = null;
      if (!drag) return;
      // A click that did not move the chart selects the candle under it.
      if (!drag.moved) {
        const point = localPoint(event);
        optionsRef.current.onTap?.(point.x, point.y);
      }
      optionsRef.current.onPanEnd?.(drag.startOffset);
    };

    const handleWheel = (event: any) => {
      event.preventDefault?.();
      const point = localPoint(event);
      const factor = event.deltaY > 0 ? 1 / zoomStep : zoomStep;
      applyZoom(factor, point.x);
    };

    const handleLeave = () => {
      optionsRef.current.onHover?.(-1, -1);
    };

    node.addEventListener('pointerdown', handleDown);
    node.addEventListener('pointermove', handleMove);
    node.addEventListener('pointerup', handleUp);
    node.addEventListener('pointercancel', handleUp);
    node.addEventListener('wheel', handleWheel, { passive: false });
    node.addEventListener('pointerleave', handleLeave);
    return () => {
      node.removeEventListener?.('pointerdown', handleDown);
      node.removeEventListener?.('pointermove', handleMove);
      node.removeEventListener?.('pointerup', handleUp);
      node.removeEventListener?.('pointercancel', handleUp);
      node.removeEventListener?.('wheel', handleWheel);
      node.removeEventListener?.('pointerleave', handleLeave);
      pointers.current.clear();
      dragRef.current = null;
    };
  }, [applyZoom, stateRef]);

  // --- native: the responder system ---------------------------------------
  const nativeStart = useRef<{
    pageX: number;
    offset: number;
    moved: boolean;
    locationX: number;
    pinchDistance?: number;
    pinchBarWidth?: number;
  } | null>(null);

  const onResponderGrant = useCallback((event: any) => {
    const touch = event.nativeEvent?.touches?.[0];
    const pageX = touch ? touch.pageX : event.nativeEvent?.pageX ?? 0;
    nativeStart.current = {
      pageX,
      offset: stateRef.current.offset,
      moved: false,
      locationX: event.nativeEvent?.locationX ?? 0,
    };
    optionsRef.current.onPanStart?.();
  }, [stateRef]);

  const onResponderMove = useCallback((event: any) => {
    const start = nativeStart.current;
    if (!start) return;
    const touches = event.nativeEvent?.touches ?? [];
    const options = optionsRef.current;

    if (touches.length >= 2) {
      const dx = touches[0].pageX - touches[1].pageX;
      const dy = touches[0].pageY - touches[1].pageY;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (!start.pinchDistance) {
        start.pinchDistance = distance;
        start.pinchBarWidth = stateRef.current.barWidth;
        return;
      }
      const factor = start.pinchDistance / Math.max(distance, 1);
      const current = stateRef.current;
      const nextBarWidth = clampBarWidth((start.pinchBarWidth ?? current.barWidth) * factor);
      const raw = zoomOffset(
        current.offset,
        current.barWidth,
        nextBarWidth,
        options.plotWidth / 2
      );
      const nextOffset = clampOffset(raw, options.total, nextBarWidth, options.plotWidth);
      const next = { barWidth: nextBarWidth, offset: nextOffset };
      stateRef.current = next;
      options.onChange(next, 'zoom');
      start.moved = true;
      return;
    }

    const pageX = touches.length ? touches[0].pageX : event.nativeEvent?.pageX ?? start.pageX;
    const locationX = touches.length ? touches[0].locationX : event.nativeEvent?.locationX;
    if (typeof locationX === 'number') start.locationX = locationX;
    const dx = pageX - start.pageX;
    if (Math.abs(dx) > 1) start.moved = true;
    const current = stateRef.current;
    const nextOffset = clampOffset(
      start.offset - dx / current.barWidth,
      options.total,
      current.barWidth,
      options.plotWidth
    );
    start.pageX = pageX;
    start.offset = nextOffset;
    const next = { barWidth: current.barWidth, offset: nextOffset };
    stateRef.current = next;
    options.onChange(next, 'pan');
  }, [stateRef]);

  /**
   * A vertical drag belongs to the page, not to the chart.
   *
   * The chart only asks for the gesture when it is dragged sideways, so the
   * page around the chart can still be scrolled with a finger.
   */
  const onResponderTerminationRequest = useCallback((event: any) => {
    const state = event.nativeEvent?.gestureState;
    if (!state) return false;
    return Math.abs(state.dy) > Math.abs(state.dx);
  }, []);

  const onResponderRelease = useCallback((event: any) => {
    const start = nativeStart.current;
    nativeStart.current = null;
    if (!start) return;
    // A tap that did not pan the chart selects the candle under the finger.
    if (!start.moved) {
      const locationX = event?.nativeEvent?.locationX ?? start.locationX;
      const locationY = event?.nativeEvent?.locationY ?? 0;
      optionsRef.current.onTap?.(locationX, locationY);
    }
    optionsRef.current.onPanEnd?.(start.offset);
  }, []);

  /** The ref for the interactive surface. */
  const surfaceRef = useCallback((node: unknown) => {
    nodeRef.current = (node as DomNode) ?? null;
  }, []);

  return {
    surfaceRef,
    nativeProps: {
      onStartShouldSetResponderCapture: () => true,
      onMoveShouldSetResponder: () => true,
      onResponderTerminationRequest,
      onResponderGrant,
      onResponderMove,
      onResponderRelease,
      onResponderTerminate: onResponderRelease,
    },
  };
}
