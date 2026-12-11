import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants';
import type { LoggedSignal } from '../hooks/useSignalLog';

export function NotificationBanner({
  signal,
  onDismiss,
  symbol = 'XAU/USD',
}: {
  signal: LoggedSignal;
  onDismiss: () => void;
  symbol?: string;
}) {
  const bullish = signal.direction === 'bullish';
  const color = bullish ? COLORS.up : COLORS.down;

  return (
    <View style={[styles.container, { borderColor: color }]}>
      <View style={styles.header}>
        <Text style={[styles.title, { color }]}>
          {symbol} {bullish ? 'BULLISH' : 'BEARISH'} CHoCH CONFIRMED
        </Text>
        <Pressable onPress={onDismiss} hitSlop={10}>
          <Text style={styles.close}>✕</Text>
        </Pressable>
      </View>
      <Text style={styles.line}>
        Liquidity: {signal.liquidity} swept
      </Text>
      <Text style={styles.line}>Sweep price: {signal.sweepPrice.toFixed(2)}</Text>
      <Text style={styles.line}>
        CHoCH level: {signal.protectedLevel.toFixed(2)} ({signal.protectedType})
      </Text>
      <Text style={styles.line}>Confirmation timeframe: {signal.timeframe}</Text>
      <Text style={styles.line}>
        Confirmation candle: close {signal.chochClose.toFixed(2)}
      </Text>
      <Text style={styles.line}>Setup status: Confirmed</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: COLORS.panel,
    borderRadius: 12,
    borderWidth: 1.5,
    padding: 12,
    gap: 3,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  title: {
    fontSize: 12.5,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  close: {
    color: COLORS.muted,
    fontSize: 14,
    fontWeight: '700',
    paddingHorizontal: 4,
  },
  line: {
    color: COLORS.text,
    fontSize: 12,
  },
});
