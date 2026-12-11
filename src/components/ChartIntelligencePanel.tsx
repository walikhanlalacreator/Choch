import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants';
import type { ChartIntelligence } from '../hooks/useChartIntelligence';
import {
  ANNOTATION_CATEGORIES,
  type AnnotationCategory,
  type AnnotationVisibility,
} from './chartAnnotations';
import { Card, CardTitle, InfoRow, Pill, SectionLabel } from './ui';

/**
 * The switches that hide one annotation category of the chart.
 */
export function AnnotationToggles({
  annotations,
  onToggle,
}: {
  annotations: AnnotationVisibility;
  onToggle: (category: AnnotationCategory) => void;
}) {
  return (
    <View style={styles.toggleRow}>
      {ANNOTATION_CATEGORIES.map((category) => {
        const active = annotations[category.id];
        return (
          <Pressable
            key={category.id}
            onPress={() => onToggle(category.id)}
            style={[styles.toggle, active ? styles.toggleActive : null]}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={`${category.label} annotations`}
          >
            <Text style={[styles.toggleLabel, active ? styles.toggleLabelActive : null]}>
              {category.short}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function stateColor(state: string): string {
  if (state.includes('BULLISH')) return COLORS.up;
  if (state.includes('BEARISH')) return COLORS.down;
  if (state === 'RANGING') return COLORS.muted;
  if (state === 'LIQUIDITY SWEEP') return COLORS.yellow;
  return COLORS.accent;
}

function classLabel(value: string): string {
  if (value === 'major_external') return 'major external';
  if (value === 'equal_highs_lows') return 'equal highs / lows';
  return 'minor internal';
}

/**
 * The second opinion of the engine, written out.
 *
 * Every line of this panel is backed by a price and an index of the candles
 * that are on screen. Nothing here is a prediction.
 */
export function ChartIntelligencePanel({
  intelligence,
}: {
  intelligence: ChartIntelligence | null;
}) {
  if (!intelligence) {
    return (
      <Card>
        <CardTitle>Chart intelligence</CardTitle>
        <Text style={styles.muted}>Waiting for the market data.</Text>
      </Card>
    );
  }

  const { state, liquidity, evidence, structure } = intelligence;
  const latestEvidence = evidence.length ? evidence[0] : null;
  const latestStructure = structure.length ? structure[0] : null;

  return (
    <Card>
      <CardTitle>Chart intelligence</CardTitle>

      <View style={styles.stateRow}>
        <Pill text={state.state} color={stateColor(state.state)} />
        <Pill
          text={`${state.confidence} confidence`}
          color={state.confidence === 'high' ? COLORS.up : COLORS.muted}
        />
        {state.ranging ? <Pill text="no direction" color={COLORS.muted} /> : null}
      </View>
      <Text style={styles.reason}>{state.reason}</Text>
      {state.evidence.map((line) => (
        <Text key={line} style={styles.evidenceLine}>
          · {line}
        </Text>
      ))}

      <View style={styles.divider} />

      <SectionLabel>Nearest untouched targets</SectionLabel>
      {liquidity.nearestBsl.length === 0 && liquidity.nearestSsl.length === 0 ? (
        <Text style={styles.muted}>There is no untouched pool in range.</Text>
      ) : null}
      {liquidity.nearestBsl.map((level, index) => (
        <InfoRow
          key={`bsl-${level.id}`}
          label={`BSL ${index + 1} · ${classLabel(level.class)}`}
          value={`${level.price.toFixed(2)} · ${level.distance.toFixed(2)} away · ${level.touches} touch(es)`}
          valueColor={COLORS.bsl}
          mono
        />
      ))}
      {liquidity.nearestSsl.map((level, index) => (
        <InfoRow
          key={`ssl-${level.id}`}
          label={`SSL ${index + 1} · ${classLabel(level.class)}`}
          value={`${level.price.toFixed(2)} · ${level.distance.toFixed(2)} away · ${level.touches} touch(es)`}
          valueColor={COLORS.ssl}
          mono
        />
      ))}
      {liquidity.swept.length || liquidity.invalidated.length ? (
        <Text style={styles.faded}>
          {liquidity.swept.length} swept and {liquidity.invalidated.length} invalidated level(s)
          are faded on the chart.
        </Text>
      ) : null}

      <View style={styles.divider} />

      <SectionLabel>Liquidity event evidence</SectionLabel>
      {!latestEvidence ? (
        <Text style={styles.muted}>No liquidity event in the loaded history.</Text>
      ) : (
        <>
          <InfoRow
            label="Original liquidity level"
            value={`${latestEvidence.originalLevel.toFixed(2)} (${latestEvidence.side})`}
            mono
          />
          <InfoRow
            label="Breakout price"
            value={`${latestEvidence.breakoutPrice.toFixed(2)} · ${latestEvidence.penetrationAtr.toFixed(2)} ATR`}
            mono
          />
          <InfoRow
            label="Reclaim candle"
            value={
              latestEvidence.reclaimIndex === null
                ? 'none yet'
                : `close ${(latestEvidence.reclaimClose ?? 0).toFixed(2)}`
            }
            mono
          />
          <InfoRow label="Rejection evidence" value={latestEvidence.rejectionEvidence} />
          <InfoRow
            label="Classification"
            value={
              latestEvidence.confirmed
                ? `${latestEvidence.label} (confirmed)`
                : latestEvidence.suspected
                  ? `${latestEvidence.label} (suspected)`
                  : latestEvidence.label
            }
            valueColor={latestEvidence.suspected ? COLORS.down : COLORS.yellow}
          />
          <InfoRow
            label="Structure confirms reversal"
            value={
              latestEvidence.structureConfirmsReversal
                ? 'yes'
                : latestEvidence.structureNote
            }
            valueColor={latestEvidence.structureConfirmsReversal ? COLORS.up : COLORS.muted}
          />
        </>
      )}

      <View style={styles.divider} />

      <SectionLabel>Structure validation</SectionLabel>
      {!latestStructure ? (
        <Text style={styles.muted}>No structure event in the loaded history.</Text>
      ) : (
        <>
          <InfoRow
            label="Protected swing"
            value={
              latestStructure.protectedPrice === null
                ? 'not identified'
                : `${latestStructure.protectedPrice.toFixed(2)} (${latestStructure.protectedType ?? 'n/a'})`
            }
            mono
          />
          <InfoRow
            label="Broken structure price"
            value={
              latestStructure.brokenPrice === null
                ? 'not broken'
                : latestStructure.brokenPrice.toFixed(2)
            }
            mono
          />
          <InfoRow
            label="Confirmation close"
            value={
              latestStructure.confirmationClose === null
                ? 'no completed close'
                : `${latestStructure.confirmationClose.toFixed(2)} · ${latestStructure.timeframe}`
            }
            mono
          />
          <InfoRow
            label="Displacement"
            value={
              latestStructure.displacement
                ? `${latestStructure.displacement.bodyAtr.toFixed(2)} ATR body · ${latestStructure.displacement.closeStrength.toFixed(2)} close strength${latestStructure.displacement.isDisplacement ? ' · confirmed' : ' · weak'}`
                : 'no break candle'
            }
          />
          <InfoRow
            label="Validation status"
            value={latestStructure.validation}
            valueColor={
              latestStructure.status === 'confirmed'
                ? COLORS.up
                : latestStructure.status === 'failed'
                  ? COLORS.down
                  : COLORS.muted
            }
          />
        </>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  stateRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  reason: {
    color: COLORS.text,
    fontSize: 12,
    lineHeight: 17,
  },
  evidenceLine: {
    color: COLORS.muted,
    fontSize: 11,
    lineHeight: 16,
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
    marginVertical: 4,
  },
  muted: {
    color: COLORS.muted,
    fontSize: 12,
  },
  faded: {
    color: COLORS.faint,
    fontSize: 10.5,
  },
  toggleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  toggle: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.panelAlt,
  },
  toggleActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  toggleLabel: {
    color: COLORS.muted,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  toggleLabelActive: {
    color: '#FFFFFF',
  },
});
