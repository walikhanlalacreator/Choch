import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants';
import type { LatencyBreakdown, StreamStatus } from '../state/SpotStreamContext';

/**
 * The live state of the data connection.
 *
 * The four states are derived from what really happened:
 *
 *  - `LIVE`         the connection is open and events arrive,
 *  - `DELAYED`      the connection is open but the newest event is older
 *                   than it should be,
 *  - `RECONNECTING` the connection was lost and a retry is running,
 *  - `DISCONNECTED` there is no connection at all.
 *
 * The delay is the measured age of the newest event, never the polling
 * interval of the app.
 */

/** The age of the newest event above which the feed counts as delayed. */
const DELAYED_AFTER_MS = 10000;

/** How often the age of the feed is refreshed. */
const TICK_MS = 1000;

export interface LiveStatusProps {
  status: StreamStatus;
  latency: LatencyBreakdown;
  /** true when the candles on screen are in step with the provider */
  candlesSynced: boolean;
}

type Label = { text: string; color: string };

function labelFor(
  status: StreamStatus,
  ageMs: number | null
): Label {
  if (status.connection === 'disconnected') {
    return { text: 'DISCONNECTED', color: COLORS.down };
  }
  if (status.connection === 'reconnecting') {
    return { text: 'RECONNECTING', color: COLORS.yellow };
  }
  if (status.connection === 'connecting') {
    return { text: 'CONNECTING', color: COLORS.muted };
  }
  if (ageMs !== null && ageMs > DELAYED_AFTER_MS) {
    return { text: 'DELAYED', color: COLORS.yellow };
  }
  return { text: 'LIVE', color: COLORS.up };
}

function formatAge(ms: number | null): string {
  if (ms === null) return '--';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

function formatPart(value: number | null): string {
  if (value === null) return '--';
  if (value < 1000) return `${Math.round(value)}ms`;
  return `${(value / 1000).toFixed(2)}s`;
}

export function LiveStatus({ status, latency, candlesSynced }: LiveStatusProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const ageMs = status.lastEventAt === null ? null : Math.max(0, now - status.lastEventAt);
  const label = labelFor(status, ageMs);

  return (
    <View style={styles.container}>
      <View style={styles.row}>
        <View style={[styles.dot, { backgroundColor: label.color }]} />
        <Text style={[styles.label, { color: label.color }]}>{label.text}</Text>
        <Text style={styles.meta} numberOfLines={1}>
          {status.provider} · {status.instrument}
        </Text>
      </View>

      <Text style={styles.meta} numberOfLines={2}>
        event age {formatAge(ageMs)}
        {status.lastBarAt ? ` · bar ${formatAge(Math.max(0, now - status.lastBarAt))} ago` : ''}
        {status.lastQuoteAt
          ? ` · quote ${formatAge(Math.max(0, now - status.lastQuoteAt))} ago`
          : ''}
        {status.reconnects ? ` · ${status.reconnects} reconnects` : ''}
      </Text>

      <Text style={styles.latency} numberOfLines={2}>
        provider {formatPart(latency.provider)} · network {formatPart(latency.network)} · app{' '}
        {formatPart(latency.processing)} · total {formatPart(latency.total)}
      </Text>

      <Text style={styles.meta} numberOfLines={2}>
        candles {candlesSynced ? 'in step with the provider' : 'resyncing'}
        {status.message ? ` · ${status.message}` : ''}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 2,
    marginTop: 6,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  label: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  meta: {
    color: COLORS.faint,
    fontSize: 9.5,
    fontWeight: '600',
    letterSpacing: 0.3,
    flexShrink: 1,
  },
  latency: {
    color: COLORS.muted,
    fontSize: 9.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
