import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { COLORS } from '@/src/constants';
import { useMarket } from '@/src/state/MarketContext';
import { CandleChart } from '@/src/components/CandleChart';
import { TimeframeSelector } from '@/src/components/TimeframeSelector';
import { MarketSelector } from '@/src/components/MarketSelector';
import { Card, CardTitle, InfoRow, Pill } from '@/src/components/ui';
import {
  detectOrderBlocks,
  orderBlockLevels,
  type OrderBlock,
  type OrderBlockStatus,
} from '@/src/features/orderBlocks/orderBlocks';
import { displaySymbol, INSTRUMENT_CLASS_LABEL } from '@/src/data/types';

const STATUS_COLOR: Record<OrderBlockStatus, string> = {
  active: COLORS.up,
  mitigated: COLORS.yellow,
  invalidated: COLORS.faint,
};

const STATUS_TEXT: Record<OrderBlockStatus, string> = {
  active: 'ACTIVE',
  mitigated: 'MITIGATED',
  invalidated: 'INVALIDATED',
};

function blockTime(time: number): string {
  return new Date(time * 1000).toISOString().slice(5, 16).replace('T', ' ');
}

export default function OrderBlocksScreen() {
  const { timeframe, setTimeframe, market, instrument } = useMarket();
  const { snapshot, series, loading } = market;

  const candles = series?.candles ?? [];
  const swings = snapshot?.swings ?? [];

  /**
   * The blocks are computed from the closed candles only, so they never change
   * while the newest candle grows and they never repaint.
   */
  const blocks = useMemo(() => detectOrderBlocks(candles, swings), [candles, swings]);

  const active = useMemo(() => blocks.filter((block) => block.status === 'active'), [blocks]);

  /**
   * Only the blocks that still matter are drawn, otherwise the chart would be
   * covered with zones of the far past.
   */
  const drawn = useMemo(() => {
    const keep = [...active, ...blocks.filter((block) => block.status === 'mitigated')];
    return keep.slice(0, 8);
  }, [active, blocks]);

  const levels = useMemo(
    () =>
      orderBlockLevels(drawn, {
        up: COLORS.up,
        down: COLORS.down,
        muted: COLORS.faint,
      }),
    [drawn]
  );

  const lastClose = candles.length ? candles[candles.length - 1].close : 0;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.title}>Order Blocks</Text>
          <Text style={styles.subtitle}>
            {series
              ? `${displaySymbol(series.feed)} · ${series.feed.provider} · ${INSTRUMENT_CLASS_LABEL[series.feed.instrumentClass]}`
              : instrument.symbol}{' '}
            · {timeframe} · {blocks.length} blocks · {active.length} active
          </Text>
          <Text style={styles.subtitle}>
            Last close {lastClose ? lastClose.toFixed(2) : '—'} · every block needs a confirmed
            structural break and a displacement of at least 1.2 ATR
          </Text>
        </View>

        <MarketSelector />

        <TimeframeSelector value={timeframe} onChange={setTimeframe} />

        <Card style={styles.chartCard}>
          {loading && !candles.length ? (
            <View style={styles.loading}>
              <Text style={styles.loadingText}>Loading candles…</Text>
            </View>
          ) : (
            <CandleChart
              candles={candles}
              swings={swings}
              sweeps={snapshot?.sweeps ?? []}
              potentialSweeps={snapshot?.potentialSweeps ?? []}
              chochs={snapshot?.chochs ?? []}
              levels={levels}
              height={420}
            />
          )}
          <Text style={styles.hint}>
            The green and red bands are the zones of the real order blocks. A band is drawn only
            when the origin of the block is proven by a closed candle, a confirmed swing and a
            displacement, so nothing on the chart is invented.
          </Text>
        </Card>

        <Card>
          <CardTitle>How a block is proven</CardTitle>
          <Text style={styles.hint}>
            A bullish block is the last down-close candle before an impulsive move that closes
            through a confirmed swing high. The move has to be large against the ATR of the
            series and the breaking candle has to have a real body. The bearish block is the
            mirror image. Only closed candles are read, so a block never repaints.
          </Text>
        </Card>

        <Card>
          <CardTitle>Blocks ({blocks.length})</CardTitle>
          {blocks.length === 0 ? (
            <Text style={styles.muted}>
              No order block is proven on this timeframe yet. The blocks appear when a displacement
              breaks a confirmed swing level.
            </Text>
          ) : (
            blocks.map((block) => (
              <View key={block.id} style={styles.block}>
                <View style={styles.blockHead}>
                  <Text
                    style={[
                      styles.blockTitle,
                      {
                        color:
                          block.direction === 'bullish' ? COLORS.up : COLORS.down,
                      },
                    ]}
                  >
                    {block.direction === 'bullish' ? 'Bullish OB' : 'Bearish OB'}
                  </Text>
                  <Pill
                    text={STATUS_TEXT[block.status]}
                    color={STATUS_COLOR[block.status]}
                  />
                </View>
                <InfoRow
                  label="Zone"
                  value={`${block.zoneLow.toFixed(2)} – ${block.zoneHigh.toFixed(2)}`}
                  mono
                />
                <InfoRow
                  label="Origin"
                  value={`${blockTime(block.time)} · ${block.age} bars ago`}
                  mono
                />
                <InfoRow
                  label="Structure broken"
                  value={block.brokenLevel.toFixed(2)}
                  valueColor={block.direction === 'bullish' ? COLORS.bsl : COLORS.ssl}
                  mono
                />
                <InfoRow
                  label="Displacement"
                  value={`${block.displacementAtr.toFixed(2)} ATR · bar ${block.displacementIndex}`}
                  mono
                />
                <InfoRow
                  label="Distance to price"
                  value={`${block.distance.toFixed(2)} (${block.distancePercent.toFixed(2)}%)`}
                  valueColor={block.distance >= 0 ? COLORS.text : COLORS.down}
                  mono
                />
                {block.mitigatedIndex !== null ? (
                  <InfoRow
                    label="Mitigated at"
                    value={`bar ${block.mitigatedIndex}`}
                    valueColor={COLORS.yellow}
                    mono
                  />
                ) : null}
                {block.invalidatedIndex !== null ? (
                  <InfoRow
                    label="Invalidated at"
                    value={`bar ${block.invalidatedIndex}`}
                    valueColor={COLORS.down}
                    mono
                  />
                ) : null}
              </View>
            ))
          )}
        </Card>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  content: {
    padding: 16,
    paddingBottom: 40,
    gap: 12,
  },
  header: {
    gap: 3,
  },
  title: {
    color: COLORS.text,
    fontSize: 20,
    fontWeight: '800',
  },
  subtitle: {
    color: COLORS.faint,
    fontSize: 11.5,
  },
  chartCard: {
    paddingBottom: 10,
  },
  loading: {
    height: 380,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingText: {
    color: COLORS.muted,
    fontSize: 12,
  },
  hint: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 15,
    marginTop: 8,
  },
  muted: {
    color: COLORS.muted,
    fontSize: 12,
  },
  block: {
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingTop: 8,
    gap: 4,
  },
  blockHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 2,
  },
  blockTitle: {
    fontSize: 12.5,
    fontWeight: '700',
  },
});
