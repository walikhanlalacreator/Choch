import type { ChartIntelligence } from '../hooks/useChartIntelligence';

/**
 * The annotation categories of the chart.
 *
 * Every category can be hidden on its own, so a reader who only wants the
 * structure can switch the liquidity off, and a reader who only wants the
 * liquidity can switch the markers off.
 */
export type AnnotationCategory = 'liquidity' | 'sweeps' | 'structure' | 'setup';

export interface AnnotationCategoryInfo {
  id: AnnotationCategory;
  label: string;
  /** the short label of the toggle */
  short: string;
}

export const ANNOTATION_CATEGORIES: AnnotationCategoryInfo[] = [
  { id: 'liquidity', label: 'Liquidity levels', short: 'LIQ' },
  { id: 'sweeps', label: 'Sweeps and traps', short: 'SWEEP' },
  { id: 'structure', label: 'Structure breaks', short: 'STRUCT' },
  { id: 'setup', label: 'Setup levels', short: 'SETUP' },
];

export type AnnotationVisibility = Record<AnnotationCategory, boolean>;

export const DEFAULT_ANNOTATIONS: AnnotationVisibility = {
  liquidity: true,
  sweeps: true,
  structure: true,
  setup: true,
};

/**
 * The line style of a liquidity level.
 *
 * The major, untouched levels are solid, the untouched levels that are not a
 * primary target are dashed, and everything that is history is dotted and
 * faded.
 */
export function liquidityLineStyle(emphasis: 'primary' | 'secondary' | 'faded'): {
  strokeDasharray?: string;
  strokeWidth: number;
} {
  if (emphasis === 'primary') return { strokeWidth: 1.5 };
  if (emphasis === 'secondary') return { strokeDasharray: '7 4', strokeWidth: 1 };
  return { strokeDasharray: '2 5', strokeWidth: 1 };
}

/**
 * The short label of a liquidity level.
 */
export function liquidityLabel(
  level: ChartIntelligence['liquidity']['levels'][number]
): string {
  const side = level.side === 'BSL' ? 'BSL' : 'SSL';
  if (level.state === 'invalidated') return `${side} invalid`;
  if (level.state === 'swept') return `${side} swept`;
  return `${side} ${level.price.toFixed(2)}`;
}
