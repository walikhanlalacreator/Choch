import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants';
import type { LoggedSignal } from '../hooks/useSignalLog';
import { INSTRUMENT_LIST } from '../data/instruments';

function formatTime(time: number): string {
  const date = new Date(time * 1000);
  return `${date.getUTCDate()}/${date.getUTCMonth() + 1} ${`${date.getUTCHours()}`.padStart(
    2,
    '0'
  )}:${`${date.getUTCMinutes()}`.padStart(2, '0')} UTC`;
}

/**
 * The pair is shown as the market it belongs to, with the provider ticker
 * behind it, so the line stays readable while the origin of the data is never
 * lost.
 */
function symbolLabel(signal: LoggedSignal): string {
  const market = INSTRUMENT_LIST.find((m) => m.instrumentClass === signal.instrumentClass);
  if (market) return market.symbol;
  if (signal.instrumentClass.includes('gold')) return `XAU/USD · ${signal.instrument}`;
  return signal.instrument;
}

export function SignalRow({
  signal,
  warnings,
}: {
  signal: LoggedSignal;
  /** live higher timeframe warnings for this signal's direction */
  warnings?: string[];
}) {
  const bullish = signal.direction === 'bullish';
  const color = bullish ? COLORS.up : COLORS.down;
  const list = warnings ?? [];

  return (
    <View style={styles.row}>
      <View style={[styles.badge, { backgroundColor: `${color}22` }]}>
        <Text style={[styles.badgeText, { color }]}>
          {bullish ? 'BULL' : 'BEAR'}
        </Text>
      </View>
      <View style={styles.body}>
        <Text style={styles.title}>
          {bullish ? 'Bullish' : 'Bearish'} CHoCH · {signal.liquidity} swept
        </Text>
        <Text style={styles.detail}>
          sweep {signal.sweepPrice.toFixed(2)} · break {signal.protectedLevel.toFixed(2)} (
          {signal.protectedType}) · close {signal.chochClose.toFixed(2)}
        </Text>
        <Text style={styles.meta}>
          {signal.timeframe} · {formatTime(signal.time)} · {symbolLabel(signal)}
        </Text>
        {signal.withheld ? (
          <Text style={[styles.meta, { color: COLORS.yellow }]}>
            Confirmed on a non-spot feed - not published as a confirmed signal
          </Text>
        ) : null}
        {list.map((warning) => (
          <Text key={warning} style={[styles.meta, { color: COLORS.yellow }]}>
            {warning}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    backgroundColor: COLORS.panel,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
  },
  badge: {
    width: 46,
    paddingVertical: 6,
    borderRadius: 8,
    alignItems: 'center',
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '800',
  },
  body: {
    flex: 1,
    gap: 2,
  },
  title: {
    color: COLORS.text,
    fontSize: 13,
    fontWeight: '700',
  },
  detail: {
    color: COLORS.muted,
    fontSize: 11.5,
  },
  meta: {
    color: COLORS.faint,
    fontSize: 10.5,
  },
});
