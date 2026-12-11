import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants';
import { Card, CardTitle, InfoRow, Pill } from './ui';
import type { SetupSignal } from '../engine/setupSignal';
import type { LiquidityTarget } from '../engine/liquidity';
import type { PositionSize } from '../engine/risk';
import { useInstrument } from '../state/InstrumentContext';

function actionColor(action: SetupSignal['action']): string {
  if (action === 'BUY') return COLORS.up;
  if (action === 'SELL') return COLORS.down;
  if (action === 'WAIT') return COLORS.yellow;
  return COLORS.muted;
}

function qualityLabel(quality: SetupSignal['quality']): string {
  if (quality === 'strong') return 'Strong setup';
  if (quality === 'valid') return 'Valid setup';
  return 'Weak setup';
}

export function SetupCard({
  setup,
  position,
}: {
  setup: SetupSignal | null;
  position: PositionSize | null;
}) {
  if (!setup) {
    return (
      <Card>
        <CardTitle>Signal status</CardTitle>
        <Text style={styles.muted}>Waiting for market data…</Text>
      </Card>
    );
  }

  const color = actionColor(setup.action);
  const tradable = setup.action === 'BUY' || setup.action === 'SELL';
  const { instrument } = useInstrument();

  return (
    <Card>
      <View style={styles.header}>
        <CardTitle>Signal status</CardTitle>
        <Pill text={setup.action} color={color} />
      </View>

      <View style={styles.scoreRow}>
        <Text style={[styles.score, { color }]}>{setup.score}</Text>
        <Text style={styles.scoreMax}>/ 100</Text>
        <View style={styles.scoreMeta}>
          <Text style={styles.scoreLabel}>{qualityLabel(setup.quality)}</Text>
          <Text style={styles.scoreHint}>
            A transparent checklist score, not a probability of profit.
          </Text>
        </View>
      </View>

      <View style={styles.breakdown}>
        <ScoreRow label="Liquidity sweep quality" value={setup.breakdown.sweep} max={20} />
        <ScoreRow label="CHoCH confirmation" value={setup.breakdown.choch} max={25} />
        <ScoreRow
          label="Higher timeframe alignment"
          value={setup.breakdown.higherTimeframe}
          max={20}
        />
        <ScoreRow label="Entry quality / FVG retest" value={setup.breakdown.entry} max={15} />
        <ScoreRow label="Liquidity target quality" value={setup.breakdown.target} max={10} />
        <ScoreRow
          label="Spread and volatility"
          value={setup.breakdown.execution}
          max={10}
        />
      </View>

      {tradable ? (
        <>
          <View style={styles.divider} />
          <InfoRow
            label="Entry zone"
            value={`${setup.entryLow.toFixed(2)} - ${setup.entryHigh.toFixed(2)}`}
            valueColor={color}
            mono
          />
          <InfoRow label="Stop-loss" value={setup.stopLoss.toFixed(2)} valueColor={COLORS.down} mono />
          <InfoRow
            label="Setup invalidation"
            value={setup.invalidation.toFixed(2)}
            valueColor={COLORS.muted}
            mono
          />
          <InfoRow
            label="TP1 (nearest target)"
            value={setup.tp1 ? `${setup.tp1.price.toFixed(2)}` : '—'}
            valueColor={COLORS.up}
            mono
          />
          <InfoRow
            label="TP2 (next pool)"
            value={setup.tp2 ? `${setup.tp2.price.toFixed(2)}` : '—'}
            valueColor={COLORS.accent}
            mono
          />
          <InfoRow
            label="Next liquidity target"
            value={setup.nextTarget ? `${setup.nextTarget.price.toFixed(2)}` : '—'}
            valueColor={COLORS.up}
            mono
          />
          <InfoRow
            label="Risk to reward"
            value={`${setup.riskReward.toFixed(2)} : 1`}
            valueColor={setup.riskReward >= 1.5 ? COLORS.up : COLORS.yellow}
            mono
          />
          <InfoRow
            label="Risk per unit"
            value={`${setup.riskDistance.toFixed(2)} (${setup.cost.toFixed(2)} cost)`}
            valueColor={COLORS.muted}
            mono
          />
          {position ? (
            <>
              <InfoRow
                label="Position size"
                value={
                  position.valid
                    ? `${position.units.toFixed(2)} ${instrument.unit}${
                        instrument.id === 'xauusd' ? ` (${position.lots.toFixed(2)} lots)` : ''
                      }`
                    : '—'
                }
                valueColor={position.valid ? COLORS.text : COLORS.muted}
                mono
              />
              <InfoRow
                label="Money at risk"
                value={
                  position.valid ? `${position.riskAmount.toFixed(2)}` : position.reason ?? '—'
                }
                valueColor={position.valid ? COLORS.muted : COLORS.yellow}
                mono
              />
            </>
          ) : null}
        </>
      ) : null}

      {setup.reasons.length ? (
        <View style={styles.reasons}>
          {setup.reasons.map((reason) => (
            <Text key={reason} style={styles.reason}>
              • {reason}
            </Text>
          ))}
        </View>
      ) : null}

      {setup.warnings.length ? (
        <View style={styles.reasons}>
          {setup.warnings.map((warning) => (
            <Text key={warning} style={[styles.reason, { color: COLORS.faint }]}>
              • {warning}
            </Text>
          ))}
        </View>
      ) : null}

      <Text style={styles.disclaimer}>
        A setup score is not a guarantee. Every position can lose money, and the app never
        promises that a target will be reached.
      </Text>
    </Card>
  );
}

function ScoreRow({ label, value, max }: { label: string; value: number; max: number }) {
  const ratio = max > 0 ? value / max : 0;
  const color = ratio >= 0.7 ? COLORS.up : ratio >= 0.4 ? COLORS.yellow : COLORS.faint;
  return (
    <View style={styles.scoreRowItem}>
      <Text style={styles.scoreRowLabel}>{label}</Text>
      <View style={styles.scoreTrack}>
        <View
          style={[styles.scoreFill, { width: `${Math.round(ratio * 100)}%`, backgroundColor: color }]}
        />
      </View>
      <Text style={[styles.scoreValue, { color }]}>
        {value}/{max}
      </Text>
    </View>
  );
}

export function TargetRow({
  target,
  side,
}: {
  target: LiquidityTarget | null;
  side: 'BSL' | 'SSL';
}) {
  const color = side === 'BSL' ? COLORS.up : COLORS.down;
  if (!target) {
    return (
      <InfoRow
        label={side === 'BSL' ? 'Nearest BSL' : 'Nearest SSL'}
        value="No untouched pool in range"
        valueColor={COLORS.faint}
      />
    );
  }
  return (
    <>
      <InfoRow
        label={side === 'BSL' ? 'Nearest BSL' : 'Nearest SSL'}
        value={target.price.toFixed(2)}
        valueColor={color}
        mono
      />
      <InfoRow label="  source" value={target.label} valueColor={COLORS.muted} />
      <InfoRow
        label="  distance / touches"
        value={`${target.distance.toFixed(2)} (${target.distancePercent.toFixed(2)}%) · ${target.touches} touch${
          target.touches === 1 ? '' : 'es'
        }`}
        valueColor={COLORS.muted}
        mono
      />
      <InfoRow
        label="  ranking score"
        value={`${target.score}/100${target.external ? ' · external' : ''}`}
        valueColor={COLORS.muted}
        mono
      />
    </>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  scoreRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
  },
  score: {
    fontSize: 30,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  scoreMax: {
    color: COLORS.faint,
    fontSize: 13,
    fontWeight: '700',
  },
  scoreMeta: {
    flex: 1,
    marginLeft: 6,
  },
  scoreLabel: {
    color: COLORS.text,
    fontSize: 12.5,
    fontWeight: '700',
  },
  scoreHint: {
    color: COLORS.faint,
    fontSize: 9.5,
    lineHeight: 13,
  },
  breakdown: {
    gap: 5,
    marginTop: 6,
  },
  scoreRowItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  scoreRowLabel: {
    color: COLORS.muted,
    fontSize: 10.5,
    flex: 1,
  },
  scoreTrack: {
    width: 74,
    height: 5,
    borderRadius: 3,
    backgroundColor: COLORS.panelAlt,
    overflow: 'hidden',
  },
  scoreFill: {
    height: 5,
    borderRadius: 3,
  },
  scoreValue: {
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    width: 40,
    textAlign: 'right',
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
    marginVertical: 4,
  },
  reasons: {
    marginTop: 4,
    gap: 2,
  },
  reason: {
    color: COLORS.yellow,
    fontSize: 10.5,
    lineHeight: 15,
  },
  disclaimer: {
    color: COLORS.faint,
    fontSize: 9.5,
    lineHeight: 13,
    marginTop: 6,
  },
  muted: {
    color: COLORS.muted,
    fontSize: 12,
  },
});
