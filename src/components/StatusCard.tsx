import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants';
import type { EngineSnapshot, SetupStatus } from '../types';
import { Card, CardTitle, InfoRow, Pill } from './ui';

export function statusColor(status: SetupStatus): string {
  switch (status) {
    case 'BULLISH CHoCH CONFIRMED':
      return COLORS.up;
    case 'BEARISH CHoCH CONFIRMED':
      return COLORS.down;
    case 'WAITING FOR CHoCH':
      return COLORS.accent;
    case 'LIQUIDITY SWEEP DETECTED':
      return COLORS.yellow;
    case 'NO VALID SETUP':
      return COLORS.faint;
    default:
      return COLORS.muted;
  }
}

function formatTime(time: number): string {
  const date = new Date(time * 1000);
  return `${date.getUTCDate()}/${date.getUTCMonth() + 1} ${`${date.getUTCHours()}`.padStart(
    2,
    '0'
  )}:${`${date.getUTCMinutes()}`.padStart(2, '0')} UTC`;
}

export function StatusCard({ snapshot }: { snapshot: EngineSnapshot | null }) {
  const status = snapshot?.status ?? 'WAITING FOR LIQUIDITY';
  const trend = snapshot?.trend ?? 'range';
  const setup = snapshot?.activeSetup ?? null;
  const lastSweep = snapshot?.lastSweep ?? null;
  const lastChoCH = snapshot?.lastChoCH ?? null;

  const trendColor =
    trend === 'bullish' ? COLORS.up : trend === 'bearish' ? COLORS.down : COLORS.muted;

  return (
    <Card>
      <View style={styles.header}>
        <CardTitle>Setup status</CardTitle>
        <Pill text={status} color={statusColor(status)} />
      </View>

      <InfoRow
        label="Market structure"
        value={trend === 'bullish' ? 'Bullish' : trend === 'bearish' ? 'Bearish' : 'Range'}
        valueColor={trendColor}
      />

      <InfoRow
        label="Last liquidity sweep"
        value={
          lastSweep
            ? `${lastSweep.side} @ ${lastSweep.level.toFixed(2)}`
            : 'None detected yet'
        }
        valueColor={lastSweep ? (lastSweep.side === 'BSL' ? COLORS.down : COLORS.up) : undefined}
      />

      {lastSweep ? (
        <InfoRow
          label="Sweep direction"
          value={
            lastSweep.side === 'BSL'
              ? 'Buy-side liquidity swept (bearish risk)'
              : 'Sell-side liquidity swept (bullish risk)'
          }
        />
      ) : null}

      <InfoRow
        label="Protected structure"
        value={
          setup?.protectedLevel
            ? `${setup.protectedType} ${setup.protectedLevel.toFixed(2)}`
            : setup
              ? 'Not identified yet'
              : 'No active setup'
        }
        valueColor={setup?.protectedLevel ? COLORS.accent : undefined}
      />

      <InfoRow
        label="CHoCH status"
        value={
          lastChoCH
            ? `${lastChoCH.direction === 'bullish' ? 'Bullish' : 'Bearish'} confirmed`
            : 'No CHoCH confirmed yet'
        }
        valueColor={
          lastChoCH
            ? lastChoCH.direction === 'bullish'
              ? COLORS.up
              : COLORS.down
            : undefined
        }
      />

      {lastChoCH ? (
        <InfoRow
          label="Last confirmed CHoCH"
          value={`${lastChoCH.direction === 'bullish' ? 'Bullish' : 'Bearish'} @ ${lastChoCH.chochClose.toFixed(
            2
          )} (${formatTime(lastChoCH.time)})`}
        />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
});
