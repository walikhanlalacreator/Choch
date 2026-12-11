import React, { useEffect, useMemo } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { RefreshCw, TriangleAlert } from 'lucide-react-native';
import { COLORS } from '@/src/constants';
import { useMarket } from '@/src/state/MarketContext';
import { CandleChart } from '@/src/components/CandleChart';
import { PriceHeader } from '@/src/components/PriceHeader';
import { StatusCard } from '@/src/components/StatusCard';
import { MtfCard } from '@/src/components/MtfCard';
import { TimeframeSelector } from '@/src/components/TimeframeSelector';
import { MarketSelector } from '@/src/components/MarketSelector';
import { NotificationBanner } from '@/src/components/NotificationBanner';
import { SignalRow } from '@/src/components/SignalRow';
import { SetupCard } from '@/src/components/SetupCard';
import { InstitutionalSummary } from '@/src/components/InstitutionalCard';
import { buildChartLevels } from '@/src/components/chartLevels';
import { Card, CardTitle, InfoRow, SectionLabel } from '@/src/components/ui';
import { displaySymbol } from '@/src/data/types';
import type { LiquidityTarget } from '@/src/engine/liquidity';

/**
 * One row of the liquidity map.
 *
 * The row shows the real price of the pool, where it comes from and how far
 * it is from the current price.
 */
function LiquidityMapRow({
  target,
  side,
}: {
  target: LiquidityTarget | null;
  side: 'BSL' | 'SSL';
}) {
  if (!target) {
    return (
      <InfoRow
        label={side === 'BSL' ? 'Buy-side liquidity' : 'Sell-side liquidity'}
        value="No untouched pool in range"
        valueColor={COLORS.faint}
      />
    );
  }
  const color = side === 'BSL' ? COLORS.up : COLORS.down;
  return (
    <>
      <InfoRow
        label={side === 'BSL' ? 'Buy-side liquidity' : 'Sell-side liquidity'}
        value={target.price.toFixed(2)}
        valueColor={color}
        mono
      />
      <InfoRow label="  source" value={target.label} valueColor={COLORS.muted} />
      <InfoRow
        label="  distance"
        value={`${target.distance.toFixed(2)} (${target.distancePercent.toFixed(2)}%)`}
        valueColor={COLORS.muted}
        mono
      />
    </>
  );
}

function formatTime(time: number): string {
  const date = new Date(time * 1000);
  return `${date.getUTCDate()}/${date.getUTCMonth() + 1} ${`${date.getUTCHours()}`.padStart(
    2,
    '0'
  )}:${`${date.getUTCMinutes()}`.padStart(2, '0')} UTC`;
}

export default function DashboardScreen() {
  const router = useRouter();
  const {
    timeframe,
    setTimeframe,
    market,
    mtf,
    signals,
    banner,
    dismissBanner,
    evaluate,
    setup,
    position,
    institutional,
    instrument,
  } = useMarket();
  const { snapshot, series, quote, loading, error, lastSync, refreshing } = market;
  const streamStatus = market.streamStatus;
  const latency = market.latency;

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

  useEffect(() => {
    if (!banner) return;
    const timer = setTimeout(dismissBanner, 12000);
    return () => clearTimeout(timer);
  }, [banner, dismissBanner]);

  const lastSweep = snapshot?.lastSweep ?? null;
  const activeSetup = snapshot?.activeSetup ?? null;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.titleRow}>
          <View style={styles.titleBlock}>
            <Text style={styles.title}>{instrument.shortLabel} CHoCH Detector</Text>
            <Text style={styles.subtitle}>
              Liquidity sweep → protected structure → genuine change of character
            </Text>
          </View>
          {refreshing ? (
            <ActivityIndicator size="small" color={COLORS.accent} />
          ) : (
            <RefreshCw size={16} color={COLORS.faint} />
          )}
        </View>

        <Card>
          <PriceHeader
            quote={quote}
            feed={series?.feed ?? null}
            loading={loading}
            lastSync={lastSync}
            streamStatus={streamStatus}
            latency={latency}
            candlesSynced={market.candlesSynced}
          />
          {series ? (
            <Text style={styles.spotNote}>
              Candle feed: {series.feed.description} · {series.feed.status.toUpperCase()}
              {series.feed.updatedAt
                ? ` · updated ${new Date(series.feed.updatedAt).toISOString().slice(11, 19)} UTC`
                : ''}
            </Text>
          ) : null}
          {series && !series.feed.signalEligible ? (
            <View style={styles.warnBox}>
              <TriangleAlert size={14} color={COLORS.yellow} />
              <Text style={styles.warnText}>
                This feed is not spot {instrument.symbol}. The detector still runs on it, but
                confirmed {instrument.symbol} signals and notifications are suppressed.
              </Text>
            </View>
          ) : null}
        </Card>

        {error ? (
          <View style={styles.errorBox}>
            <TriangleAlert size={16} color={COLORS.down} />
            <View style={styles.errorText}>
              <Text style={styles.errorTitle}>{instrument.symbol} data unavailable</Text>
              <Text style={styles.errorBody}>{error}</Text>
            </View>
          </View>
        ) : null}

        <MarketSelector />

        <TimeframeSelector value={timeframe} onChange={setTimeframe} />

        {banner ? (
          <NotificationBanner signal={banner} onDismiss={dismissBanner} symbol={instrument.symbol} />
        ) : null}

        <StatusCard snapshot={snapshot} />

        <SetupCard setup={setup} position={position} />

        <InstitutionalSummary read={institutional} />

        <Card>
          <CardTitle>Next liquidity targets</CardTitle>
          <Text style={styles.sectionNote}>
            The untouched pools above and below the price, nearest first. A pool that price
            already traded through is no longer a target.
          </Text>
          {setup ? (
            <>
              <View style={styles.divider} />
              <LiquidityMapRow target={setup.liquidity.nearestBsl} side="BSL" />
              <View style={styles.divider} />
              <LiquidityMapRow target={setup.liquidity.nearestSsl} side="SSL" />
              {setup.liquidity.bsl.slice(1, 4).map((target) => (
                <View key={target.id}>
                  <View style={styles.divider} />
                  <LiquidityMapRow target={target} side="BSL" />
                </View>
              ))}
              {setup.liquidity.ssl.slice(1, 4).map((target) => (
                <View key={target.id}>
                  <View style={styles.divider} />
                  <LiquidityMapRow target={target} side="SSL" />
                </View>
              ))}
            </>
          ) : (
            <Text style={styles.mutedText}>
              Waiting for the market data to build the liquidity map.
            </Text>
          )}
        </Card>

        <MtfCard
          state={mtf.state}
          loading={mtf.loading}
          mixedProviders={mtf.mixedProviders}
          sync={mtf.sync}
        />

        <Card style={styles.chartCard}>
          <CardTitle>
            {timeframe} · {displaySymbol(series?.feed)}
          </CardTitle>
          {loading && !series ? (
            <View style={styles.chartLoading}>
              <ActivityIndicator color={COLORS.accent} />
              <Text style={styles.chartLoadingText}>Loading market candles…</Text>
            </View>
          ) : (
            <CandleChart
              candles={series?.candles ?? []}
              swings={snapshot?.swings ?? []}
              sweeps={snapshot?.sweeps ?? []}
              potentialSweeps={snapshot?.potentialSweeps ?? []}
              chochs={snapshot?.chochs ?? []}
              levels={levels}
              height={300}
            />
          )}
        </Card>

        <Card>
          <CardTitle>Last liquidity sweep</CardTitle>
          {lastSweep ? (
            <>
              <InfoRow
                label="Side"
                value={lastSweep.side === 'BSL' ? 'Buy-side liquidity (BSL)' : 'Sell-side liquidity (SSL)'}
                valueColor={lastSweep.side === 'BSL' ? COLORS.down : COLORS.up}
              />
              <InfoRow label="Swept level" value={lastSweep.level.toFixed(2)} mono />
              <InfoRow label="Sweep price" value={lastSweep.sweepPrice.toFixed(2)} mono />
              <InfoRow label="Sweep candle" value={formatTime(lastSweep.time)} />
              <InfoRow
                label="Protected structure"
                value={
                  activeSetup?.protectedLevel
                    ? `${activeSetup.protectedType} @ ${activeSetup.protectedLevel.toFixed(2)}`
                    : 'Awaiting a valid protected swing'
                }
                valueColor={activeSetup?.protectedLevel ? COLORS.accent : undefined}
              />
            </>
          ) : (
            <Text style={styles.mutedText}>
              No confirmed liquidity sweep in the loaded history yet.
            </Text>
          )}
        </Card>

        <View style={styles.sectionHeader}>
          <SectionLabel>Recent confirmed signals</SectionLabel>
          <Pressable onPress={() => router.push('/(tabs)/setup')}>
            <Text style={styles.link}>Setup & targets</Text>
          </Pressable>
        </View>

        {signals.length === 0 ? (
          <Card>
            <Text style={styles.mutedText}>
              No CHoCH has been confirmed yet. The app only notifies after a candle closes
              beyond the protected structure.
            </Text>
          </Card>
        ) : (
          <View style={styles.list}>
            {signals.slice(0, 4).map((signal) => (
              <SignalRow
                key={signal.id}
                signal={signal}
                warnings={evaluate(signal.direction).warnings}
              />
            ))}
          </View>
        )}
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
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  titleBlock: {
    flex: 1,
    gap: 3,
  },
  title: {
    color: COLORS.text,
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  subtitle: {
    color: COLORS.faint,
    fontSize: 11.5,
  },
  spotNote: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 15,
  },
  warnBox: {
    flexDirection: 'row',
    gap: 8,
    backgroundColor: `${COLORS.yellow}18`,
    borderWidth: 1,
    borderColor: `${COLORS.yellow}55`,
    borderRadius: 10,
    padding: 10,
  },
  warnText: {
    flex: 1,
    color: COLORS.text,
    fontSize: 11,
    lineHeight: 15,
  },
  errorBox: {
    flexDirection: 'row',
    gap: 10,
    backgroundColor: `${COLORS.down}18`,
    borderWidth: 1,
    borderColor: `${COLORS.down}66`,
    borderRadius: 12,
    padding: 12,
  },
  errorText: {
    flex: 1,
    gap: 2,
  },
  errorTitle: {
    color: COLORS.down,
    fontSize: 12.5,
    fontWeight: '700',
  },
  errorBody: {
    color: COLORS.text,
    fontSize: 11.5,
  },
  chartCard: {
    paddingBottom: 10,
  },
  chartLoading: {
    height: 260,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  chartLoadingText: {
    color: COLORS.muted,
    fontSize: 12,
  },
  mutedText: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 17,
  },
  sectionNote: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 15,
    marginTop: 2,
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
    marginVertical: 4,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  link: {
    color: COLORS.accent,
    fontSize: 11.5,
    fontWeight: '600',
  },
  list: {
    gap: 8,
  },
});
