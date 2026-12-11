import React, { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { COLORS } from '@/src/constants';
import { useMarket } from '@/src/state/MarketContext';
import { CandleChart } from '@/src/components/CandleChart';
import { TimeframeSelector } from '@/src/components/TimeframeSelector';
import { MarketSelector } from '@/src/components/MarketSelector';
import { buildChartLevels } from '@/src/components/chartLevels';
import {
  AnnotationToggles,
  ChartIntelligencePanel,
} from '@/src/components/ChartIntelligencePanel';
import {
  DEFAULT_ANNOTATIONS,
  type AnnotationCategory,
  type AnnotationVisibility,
} from '@/src/components/chartAnnotations';
import { useChartIntelligence } from '@/src/hooks/useChartIntelligence';
import { useAiContext } from '@/src/hooks/useAiContext';
import { useAiChat } from '@/src/hooks/useAiChat';
import { AiMarketAnalysis } from '@/src/components/AiMarketAnalysis';
import { AiChat } from '@/src/components/AiChat';
import { Card, CardTitle, InfoRow } from '@/src/components/ui';
import { InstitutionalCard } from '@/src/components/InstitutionalCard';
import { displaySymbol, INSTRUMENT_CLASS_LABEL } from '@/src/data/types';

export default function ChartScreen() {
  const { timeframe, setTimeframe, market, setup, institutional, instrument } = useMarket();
  const { snapshot, series, loading } = market;
  const intelligence = useChartIntelligence();
  const { context: aiContext } = useAiContext();
  const chat = useAiChat();
  const [annotations, setAnnotations] = useState<AnnotationVisibility>(DEFAULT_ANNOTATIONS);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  // The selection belongs to the candle series, so it is dropped when the
  // market or the timeframe changes - the index of the old series would point
  // at a different candle.
  useEffect(() => {
    setSelectedIndex(null);
  }, [instrument.id, timeframe]);

  const toggleAnnotation = (category: AnnotationCategory) => {
    setAnnotations((current) => ({ ...current, [category]: !current[category] }));
  };

  const swings = snapshot?.swings ?? [];
  const lastHighs = swings.filter((s) => s.type === 'high').slice(-6).reverse();
  const lastLows = swings.filter((s) => s.type === 'low').slice(-6).reverse();

  const levels = useMemo(() => {
    if (!setup) return [];
    return buildChartLevels({
      action: setup.action,
      direction: setup.direction,
      entryLow: setup.entryLow,
      entryHigh: setup.entryHigh,
      stopLoss: setup.stopLoss,
      invalidation: setup.invalidation,
      tp1: setup.tp1,
      tp2: setup.tp2,
      nextBsl: setup.liquidity.nearestBsl,
      nextSsl: setup.liquidity.nearestSsl,
      liquidityMap: {
        bsl: setup.liquidity.bsl.slice(0, 6),
        ssl: setup.liquidity.ssl.slice(0, 6),
      },
      institutional,
      colors: {
        up: COLORS.up,
        down: COLORS.down,
        bsl: COLORS.bsl,
        ssl: COLORS.ssl,
        accent: COLORS.accent,
        muted: COLORS.faint,
      },
    });
  }, [setup, institutional]);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.title}>Chart</Text>
          <Text style={styles.subtitle}>
            {series
              ? `${displaySymbol(series.feed)} · ${series.feed.provider} · ${series.feed.instrument} · ${INSTRUMENT_CLASS_LABEL[series.feed.instrumentClass]}`
              : instrument.symbol}{' '}
            · {series?.feed.status.toUpperCase() ?? '—'} · {series?.candles.length ?? 0} candles
            loaded
          </Text>
          {series ? (
            <Text style={styles.subtitle}>
              {series.feed.description}
              {series.feed.updatedAt
                ? ` · updated ${new Date(series.feed.updatedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`
                : ''}
            </Text>
          ) : null}
        </View>

        <MarketSelector />

        <TimeframeSelector value={timeframe} onChange={setTimeframe} />

        <AnnotationToggles annotations={annotations} onToggle={toggleAnnotation} />

        <Card style={styles.chartCard}>
          {loading && !series ? (
            <View style={styles.loading}>
              <Text style={styles.loadingText}>Loading candles…</Text>
            </View>
          ) : (
            <CandleChart
              candles={series?.candles ?? []}
              swings={swings}
              sweeps={snapshot?.sweeps ?? []}
              potentialSweeps={snapshot?.potentialSweeps ?? []}
              chochs={snapshot?.chochs ?? []}
              levels={levels}
              height={420}
              intelligence={intelligence}
              annotations={annotations}
              livePrice={intelligence?.price ?? null}
              selectedIndex={selectedIndex}
              onSelectCandle={setSelectedIndex}
            />
          )}
          <Text style={styles.hint}>
            Drag the chart to inspect older candles, scroll or pinch to zoom. AUTO follows the
            newest candle, LIVE jumps back to it. Markers are drawn only from confirmed,
            closed candles. The liquidity map draws the nearest untouched targets with a solid
            line and fades everything that was already taken. Tap a candle to have it explained.
          </Text>
        </Card>

        <AiMarketAnalysis context={aiContext} selectedIndex={selectedIndex} />

        <AiChat
          context={aiContext}
          messages={chat.messages}
          busy={chat.busy}
          onAsk={(question) => void chat.ask(aiContext, question)}
        />

        <ChartIntelligencePanel intelligence={intelligence} />

        <InstitutionalCard read={institutional} />

        <Card>
          <CardTitle>Ranked liquidity map</CardTitle>
          <Text style={styles.hint}>
            Every untouched pool, nearest first. A pool that price already traded through is
            no longer a target, so it is not listed.
          </Text>
          {!setup ? (
            <Text style={styles.muted}>Waiting for the market data.</Text>
          ) : (
            <>
              <View style={styles.divider} />
              {setup.liquidity.bsl.length === 0 && setup.liquidity.ssl.length === 0 ? (
                <Text style={styles.muted}>No untouched pool in range.</Text>
              ) : null}
              {setup.liquidity.bsl.slice(0, 8).map((target) => (
                <InfoRow
                  key={target.id}
                  label={`BSL · ${target.label}`}
                  value={`${target.price.toFixed(2)} · ${target.distance.toFixed(2)} (${target.distancePercent.toFixed(2)}%)`}
                  valueColor={COLORS.bsl}
                  mono
                />
              ))}
              {setup.liquidity.ssl.slice(0, 8).map((target) => (
                <InfoRow
                  key={target.id}
                  label={`SSL · ${target.label}`}
                  value={`${target.price.toFixed(2)} · ${target.distance.toFixed(2)} (${target.distancePercent.toFixed(2)}%)`}
                  valueColor={COLORS.ssl}
                  mono
                />
              ))}
            </>
          )}
        </Card>

        <Card>
          <CardTitle>Liquidity pools above price (BSL)</CardTitle>
          {lastHighs.length === 0 ? (
            <Text style={styles.muted}>No confirmed swing highs yet.</Text>
          ) : (
            lastHighs.map((swing) => (
              <InfoRow
                key={swing.id}
                label={`Swing high${swing.swept ? ' (swept)' : ''}`}
                value={swing.price.toFixed(2)}
                valueColor={swing.swept ? COLORS.faint : COLORS.bsl}
                mono
              />
            ))
          )}
        </Card>

        <Card>
          <CardTitle>Liquidity pools below price (SSL)</CardTitle>
          {lastLows.length === 0 ? (
            <Text style={styles.muted}>No confirmed swing lows yet.</Text>
          ) : (
            lastLows.map((swing) => (
              <InfoRow
                key={swing.id}
                label={`Swing low${swing.swept ? ' (swept)' : ''}`}
                value={swing.price.toFixed(2)}
                valueColor={swing.swept ? COLORS.faint : COLORS.ssl}
                mono
              />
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
  zoomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  zoomButtons: {
    flexDirection: 'row',
    gap: 6,
  },
  zoomButton: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: COLORS.panelAlt,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  zoomButtonActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  zoomLabel: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: '700',
  },
  zoomLabelActive: {
    color: '#FFFFFF',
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
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
    marginVertical: 6,
  },
});
