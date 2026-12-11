import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants';
import { Card, CardTitle, InfoRow, Pill } from './ui';
import type { ForensicRead } from '../features/forensics/analyzer';
import type { MarketEventLabel } from '../features/forensics/events';

/**
 * The forensic card.
 *
 * It shows what the forensic engine found in the market that is on screen:
 * the label of the current market event, the checklist score with its parts,
 * the verdict of the structure engine and the reasons a trade was refused.
 *
 * The score is a checklist of the conditions that are met. It is not a
 * probability of profit, and the text of the card says so.
 */

const LABEL_COLOR: Record<MarketEventLabel, string> = {
  'POTENTIAL SWEEP': COLORS.yellow,
  'CONFIRMED SWEEP': COLORS.yellow,
  'SUSPECTED TRAP': COLORS.accent,
  'BULLISH CHoCH CONFIRMED': COLORS.up,
  'BEARISH CHoCH CONFIRMED': COLORS.down,
  'RETEST VALIDATED': COLORS.up,
  'FAILED CHoCH': COLORS.down,
  'CONTINUATION BOS': COLORS.muted,
  'NO VALID SETUP': COLORS.muted,
};

const RETEST_TEXT: Record<string, string> = {
  pending: 'Still waiting for the retest',
  rejected: 'Retested and rejected - the level held',
  accepted: 'Retested and accepted - no follow through yet',
  invalidated: 'The structure was invalidated after the confirmation',
  no_retest: 'The level has not been retested yet',
};

export function ForensicCard({ read }: { read: ForensicRead | null }) {
  if (!read) {
    return (
      <Card>
        <CardTitle>Forensic read</CardTitle>
        <Text style={styles.note}>Waiting for the market data of this instrument.</Text>
      </Card>
    );
  }

  const actionColor =
    read.action === 'BUY'
      ? COLORS.up
      : read.action === 'SELL'
        ? COLORS.down
        : read.action === 'WAIT'
          ? COLORS.yellow
          : COLORS.muted;

  const labelColor = LABEL_COLOR[read.label];
  const breakdown = read.quality.breakdown;

  return (
    <Card>
      <View style={styles.header}>
        <CardTitle>Forensic read</CardTitle>
        <Pill text={read.action} color={actionColor} />
      </View>

      <Text style={styles.note}>
        The engine does not stop at &quot;the liquidity was taken&quot;. It investigates what happened
        to the level afterwards and decides whether the structure really changed.
      </Text>

      <View style={styles.labelBox}>
        <Pill text={read.label} color={labelColor} />
      </View>

      <InfoRow
        label="Liquidity event"
        value={
          read.sweep
            ? `${read.sweep.side} @ ${read.sweep.level.toFixed(2)} · ${read.sweep.status.replace(/_/g, ' ')}`
            : 'None confirmed'
        }
        valueColor={read.sweep ? COLORS.yellow : COLORS.faint}
        mono
      />
      <InfoRow
        label="Structure verdict"
        value={
          read.structural
            ? read.structural.kind === 'reversal_choch'
              ? read.structural.valid
                ? `Reversal · ${read.structural.swingType} @ ${read.structural.level?.toFixed(2)}`
                : 'Reversal level, but no completed close beyond it'
              : 'Continuation of the trend, not a reversal'
            : 'No structure was evaluated'
        }
        valueColor={
          read.structural?.kind === 'reversal_choch' && read.structural.valid
            ? read.direction === 'bullish'
              ? COLORS.up
              : COLORS.down
            : COLORS.muted
        }
      />
      <InfoRow
        label="Displacement"
        value={
          read.displacement
            ? read.displacement.isDisplacement
              ? `Confirmed · body ${read.displacement.bodyAtr.toFixed(2)} ATR · ${read.displacement.consecutive} candles`
              : `Not confirmed · ${read.displacement.reason}`
            : 'No break to measure'
        }
        valueColor={read.displacement?.isDisplacement ? COLORS.up : COLORS.muted}
      />
      <InfoRow
        label="Retest"
        value={RETEST_TEXT[read.retest?.status ?? 'pending']}
        valueColor={
          read.retest?.status === 'rejected'
            ? COLORS.up
            : read.retest?.status === 'invalidated'
              ? COLORS.down
              : COLORS.muted
        }
      />
      <InfoRow
        label="Higher timeframes"
        value={
          read.mtf
            ? read.mtf.conflict
              ? `Conflict on ${read.mtf.conflictingFrames.join(', ')}`
              : read.mtf.aligned
                ? `Aligned · ${read.mtf.framesReady} frame(s) read`
                : `${read.mtf.framesReady} frame(s) read, no clear direction`
            : 'No higher timeframe data'
        }
        valueColor={read.mtf?.conflict ? COLORS.down : read.mtf?.aligned ? COLORS.up : COLORS.muted}
      />

      <View style={styles.divider} />

      <View style={styles.header}>
        <Text style={styles.scoreLabel}>Quality checklist</Text>
        <Text style={styles.scoreValue}>{read.quality.score}/100</Text>
      </View>
      <ScoreBar label="Sweep" value={breakdown.sweep} max={20} />
      <ScoreBar label="Reclaim" value={breakdown.reclaim} max={15} />
      <ScoreBar label="Displacement" value={breakdown.displacement} max={20} />
      <ScoreBar label="Structure" value={breakdown.structure} max={20} />
      <ScoreBar label="Retest" value={breakdown.retest} max={15} />
      <ScoreBar label="Higher TF" value={breakdown.higherTimeframe} max={10} />
      <Text style={styles.note}>
        The score counts the conditions that are met. It is not a probability of profit, and it can
        never rescue a failed mandatory condition.
      </Text>

      {read.structural?.valid ? (
        <>
          <View style={styles.divider} />
          <InfoRow
            label="Entry zone"
            value={`${read.entryLow.toFixed(2)} - ${read.entryHigh.toFixed(2)}`}
            valueColor={COLORS.text}
            mono
          />
          <InfoRow
            label="Entry price"
            value={
              read.action === 'WAIT'
                ? `${read.entry.toFixed(2)} · waiting for the retrace`
                : read.entry.toFixed(2)
            }
            valueColor={read.action === 'WAIT' ? COLORS.yellow : COLORS.text}
            mono
          />
          <InfoRow
            label="Structural stop"
            value={read.stopLoss.toFixed(2)}
            valueColor={COLORS.down}
            mono
          />
          <InfoRow
            label="First target"
            value={read.tp1 !== null ? read.tp1.toFixed(2) : 'No untouched pool'}
            valueColor={read.tp1 !== null ? COLORS.up : COLORS.faint}
            mono
          />
          <InfoRow
            label="Net reward to risk"
            value={`${read.riskReward.toFixed(2)}:1`}
            valueColor={read.riskReward >= 1.5 ? COLORS.up : COLORS.yellow}
            mono
          />
        </>
      ) : null}

      <View style={styles.divider} />

      {read.reasons.map((reason) => (
        <View key={reason} style={styles.reasonRow}>
          <Text style={styles.bullet}>·</Text>
          <Text style={styles.reason}>{reason}</Text>
        </View>
      ))}
      {read.warnings.map((warning) => (
        <View key={warning} style={styles.reasonRow}>
          <Text style={[styles.bullet, { color: COLORS.yellow }]}>!</Text>
          <Text style={[styles.reason, { color: COLORS.yellow }]}>{warning}</Text>
        </View>
      ))}

      <Text style={styles.disclaimer}>
        Historical rules applied to closed candles. This is a measurement of a rule based engine,
        not a promise of profit.
      </Text>
    </Card>
  );
}

function ScoreBar({
  label,
  value,
  max,
}: {
  label: string;
  value: number;
  max: number;
}) {
  const ratio = Math.max(0, Math.min(1, value / max));
  return (
    <View style={styles.scoreRow}>
      <Text style={styles.scoreName}>{label}</Text>
      <View style={styles.track}>
        <View
          style={[
            styles.fill,
            {
              width: `${ratio * 100}%`,
              backgroundColor: ratio >= 0.7 ? COLORS.up : ratio >= 0.35 ? COLORS.yellow : COLORS.faint,
            },
          ]}
        />
      </View>
      <Text style={styles.scorePart}>
        {value}/{max}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  labelBox: {
    flexDirection: 'row',
    marginBottom: 2,
  },
  note: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 15,
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
    marginVertical: 6,
  },
  scoreLabel: {
    color: COLORS.text,
    fontSize: 12,
    fontWeight: '700',
  },
  scoreValue: {
    color: COLORS.text,
    fontSize: 12,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  scoreRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  scoreName: {
    width: 86,
    color: COLORS.muted,
    fontSize: 10.5,
  },
  track: {
    flex: 1,
    height: 5,
    borderRadius: 3,
    backgroundColor: COLORS.panelAlt,
    overflow: 'hidden',
  },
  fill: {
    height: 5,
    borderRadius: 3,
  },
  scorePart: {
    width: 44,
    textAlign: 'right',
    color: COLORS.faint,
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  reasonRow: {
    flexDirection: 'row',
    gap: 6,
  },
  bullet: {
    color: COLORS.muted,
    fontSize: 11,
    lineHeight: 15,
  },
  reason: {
    flex: 1,
    color: COLORS.muted,
    fontSize: 11,
    lineHeight: 15,
  },
  disclaimer: {
    color: COLORS.faint,
    fontSize: 9.5,
    lineHeight: 13,
    marginTop: 6,
  },
});
