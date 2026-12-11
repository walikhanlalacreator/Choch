import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants';
import {
  displaySymbol,
  INSTRUMENT_CLASS_LABEL,
  type MarketFeed,
  type Quote,
} from '../data/types';
import { LiveStatus } from './LiveStatus';
import { useInstrument } from '../state/InstrumentContext';
import type { LatencyBreakdown, StreamStatus } from '../state/SpotStreamContext';

interface Props {
  quote: Quote | null;
  feed: MarketFeed | null;
  loading: boolean;
  lastSync: number | null;
  /** the state of the live connection, when the app runs on the stream */
  streamStatus?: StreamStatus | null;
  /** the measured latency of the newest event */
  latency?: LatencyBreakdown | null;
  /** true when the candles on screen are in step with the provider */
  candlesSynced?: boolean;
}

function formatTime(ms: number): string {
  const date = new Date(ms);
  return `${`${date.getUTCHours()}`.padStart(2, '0')}:${`${date.getUTCMinutes()}`.padStart(
    2,
    '0'
  )}:${`${date.getUTCSeconds()}`.padStart(2, '0')} UTC`;
}

export function PriceHeader({
  quote,
  feed,
  loading,
  lastSync,
  streamStatus,
  latency,
  candlesSynced,
}: Props) {
  const price = quote?.price ?? null;
  const change = quote?.changePercent ?? null;
  const up = (change ?? 0) >= 0;
  const spread = quote?.spread ?? null;
  const spreadPercent = quote?.spreadPercent ?? null;
  const { instrument } = useInstrument();
  const isSpot = feed?.instrumentClass === instrument.instrumentClass;

  return (
    <View style={styles.container}>
      <View style={styles.left}>
        <Text style={styles.instrument} numberOfLines={1}>
          {feed ? displaySymbol(feed) : instrument.symbol}
        </Text>
        <Text style={styles.feed} numberOfLines={2}>
          {feed ? `${feed.provider} · ${feed.instrument}` : 'Connecting to market data...'}
        </Text>
        <Text style={styles.feed} numberOfLines={3}>
          {feed?.description ?? ''}
        </Text>
        <View style={styles.tags}>
          <Tag
            text={feed ? INSTRUMENT_CLASS_LABEL[feed.instrumentClass] : 'Unknown feed'}
            color={isSpot ? COLORS.up : COLORS.yellow}
          />
          {feed && !feed.signalEligible ? (
            <Tag text="NO SPOT SIGNALS" color={COLORS.down} />
          ) : null}
          {feed?.marketClosed ? <Tag text="MARKET CLOSED" color={COLORS.muted} /> : null}
          {feed?.delayed ? <Tag text="DELAYED" color={COLORS.yellow} /> : null}
        </View>
      </View>

      <View style={styles.right}>
        {loading && price === null ? (
          <ActivityIndicator color={COLORS.accent} />
        ) : (
          <Text style={styles.price}>{price === null ? '--' : price.toFixed(2)}</Text>
        )}
        {change !== null ? (
          <Text style={[styles.change, { color: up ? COLORS.up : COLORS.down }]}>
            {up ? '+' : ''}
            {change.toFixed(2)}%
          </Text>
        ) : null}
        {quote?.bid != null && quote?.ask != null ? (
          <Text style={styles.book} numberOfLines={1}>
            {quote.bid.toFixed(2)} / {quote.ask.toFixed(2)}
            {spread !== null ? ` · spr ${spread.toFixed(2)}` : ''}
            {spreadPercent !== null ? ` (${spreadPercent.toFixed(3)}%)` : ''}
          </Text>
        ) : null}
        <Text style={styles.sync} numberOfLines={2}>
          {quote ? `${quote.source} · ${quote.delayed ? 'DELAYED' : 'LIVE'}` : feed
            ? `${feed.provider} · ${feed.status.toUpperCase()}`
            : 'UNAVAILABLE'}
        </Text>
        <Text style={styles.sync} numberOfLines={2}>
          {quote
            ? `quote ${formatTime(quote.updatedAt)}`
            : feed?.updatedAt
              ? `data ${formatTime(feed.updatedAt)}`
              : 'no data'}
          {quote && feed ? ` · candles ${lastSync ? `synced ${formatTime(lastSync)}` : 'not synced'}` : ''}
        </Text>
      </View>

      {streamStatus && latency ? (
        <View style={styles.liveWrapper}>
          <LiveStatus
            status={streamStatus}
            latency={latency}
            candlesSynced={candlesSynced ?? streamStatus.candlesSynced}
          />
        </View>
      ) : null}
    </View>
  );
}

function Tag({ text, color }: { text: string; color: string }) {
  return (
    <View style={[styles.tag, { borderColor: `${color}66`, backgroundColor: `${color}18` }]}>
      <Text style={[styles.tagText, { color }]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
  },
  left: {
    flex: 1,
    // Without an explicit minimum the left column collapses to a single
    // character when the right column contains long provider strings.
    minWidth: 0,
    gap: 4,
  },
  right: {
    alignItems: 'flex-end',
    gap: 2,
    // The right column may shrink but must not push the left column out.
    flexShrink: 1,
    maxWidth: '58%',
  },
  liveWrapper: {
    flexBasis: '100%',
  },
  instrument: {
    color: COLORS.text,
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  feed: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 14,
  },
  tags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    marginTop: 2,
  },
  tag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  tagText: {
    fontSize: 8.5,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  price: {
    color: COLORS.text,
    fontSize: 26,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  change: {
    fontSize: 12.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  book: {
    color: COLORS.muted,
    fontSize: 10.5,
    fontVariant: ['tabular-nums'],
  },
  sync: {
    color: COLORS.faint,
    fontSize: 9.5,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
});
