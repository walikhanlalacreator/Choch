import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants';
import type { MtfState } from '../engine/mtf';
import { Card, CardTitle, InfoRow, Pill } from './ui';

function trendColor(trend: string): string {
  if (trend === 'bullish') return COLORS.up;
  if (trend === 'bearish') return COLORS.down;
  return COLORS.muted;
}

export function MtfCard({
  state,
  loading,
  mixedProviders,
  sync,
}: {
  state: MtfState;
  loading: boolean;
  mixedProviders?: boolean;
  sync?: { ok: boolean; issues: string[] };
}) {
  return (
    <Card>
      <View style={styles.header}>
        <CardTitle>Multi timeframe structure</CardTitle>
        <Pill
          text={
            loading && !state.complete
              ? 'LOADING'
              : !state.complete
                ? 'PARTIAL'
                : sync && !sync.ok
                  ? 'NOT SYNCED'
                  : 'ALL FRAMES'
          }
          color={
            !state.complete
              ? COLORS.yellow
              : sync && !sync.ok
                ? COLORS.down
                : COLORS.up
          }
        />
      </View>

      {state.frames.map((frame) => (
        <InfoRow
          key={frame.timeframe}
          label={`${frame.timeframe} · ${frame.role}`}
          value={
            frame.ready
              ? frame.trend === 'bullish'
                ? 'Bullish'
                : frame.trend === 'bearish'
                  ? 'Bearish'
                  : 'Range'
              : 'No data'
          }
          valueColor={frame.ready ? trendColor(frame.trend) : COLORS.faint}
        />
      ))}

      {mixedProviders ? (
        <Text style={[styles.note, { color: COLORS.yellow }]}>
          The higher timeframes come from a different provider than the active feed. Their
          structure is shown for context only.
        </Text>
      ) : null}

      {sync && !sync.ok ? (
        <>
          <Text style={[styles.note, { color: COLORS.down }]}>
            The timeframes do not describe the same market, so no signal is issued.
          </Text>
          {sync.issues.map((issue) => (
            <Text key={issue} style={[styles.note, { color: COLORS.down }]}>
              • {issue}
            </Text>
          ))}
        </>
      ) : null}

      <Text style={styles.note}>
        Higher timeframes set direction. The execution timeframe never overrules them - a
        conflict is reported as a warning, never as a forced signal.
      </Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  note: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 15,
    marginTop: 4,
  },
});
