import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RefreshCw, TriangleAlert } from 'lucide-react-native';
import { COLORS } from '@/src/constants';
import { useMarket } from '@/src/state/MarketContext';
import { Card, CardTitle, InfoRow, Pill, SectionLabel } from '@/src/components/ui';
import { SetupCard, TargetRow } from '@/src/components/SetupCard';
import { InstitutionalCard } from '@/src/components/InstitutionalCard';
import { ForensicCard } from '@/src/components/ForensicCard';
import { useForensicRead } from '@/src/hooks/useForensicRead';
import { MtfCard } from '@/src/components/MtfCard';
import { TimeframeSelector } from '@/src/components/TimeframeSelector';
import { MarketSelector } from '@/src/components/MarketSelector';
import { buildChartLevels } from '@/src/components/chartLevels';
import { CandleChart } from '@/src/components/CandleChart';
import { displaySymbol, INSTRUMENT_CLASS_LABEL } from '@/src/data/types';

function formatTime(time: number): string {
  const date = new Date(time * 1000);
  return `${date.getUTCDate()}/${date.getUTCMonth() + 1} ${`${date.getUTCHours()}`.padStart(
    2,
    '0'
  )}:${`${date.getUTCMinutes()}`.padStart(2, '0')} UTC`;
}

export default function SetupScreen() {
  const { timeframe, setTimeframe, market, mtf, setup, position, setupLog, risk, signals, institutional, instrument } =
    useMarket();
  const { snapshot, series, quote, loading, error, refreshing } = market;
  const forensic = useForensicRead();

  const [balanceInput, setBalanceInput] = useState(String(risk.settings.balance));
  const [riskInput, setRiskInput] = useState(String(risk.settings.riskPercent));

  useEffect(() => {
    setBalanceInput(String(risk.settings.balance));
    setRiskInput(String(risk.settings.riskPercent));
  }, [risk.settings.balance, risk.settings.riskPercent]);

  const commitRisk = () => {
    const balance = Number(balanceInput.replace(',', '.'));
    const percent = Number(riskInput.replace(',', '.'));
    risk.update({
      balance: Number.isFinite(balance) && balance > 0 ? balance : risk.settings.balance,
      riskPercent: Number.isFinite(percent) && percent > 0 ? percent : risk.settings.riskPercent,
    });
  };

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

  const price = quote?.price ?? setup?.price ?? null;
  const majorBias = mtf.state.majorBias;
  const biasColor =
    majorBias === 'bullish' ? COLORS.up : majorBias === 'bearish' ? COLORS.down : COLORS.muted;
  const biasLabel =
    majorBias === 'bullish' ? 'Bullish' : majorBias === 'bearish' ? 'Bearish' : 'Range';

  const lastSweep = snapshot?.lastSweep ?? null;
  const lastChoCH = snapshot?.lastChoCH ?? null;
  const preferredBias =
    setup?.action === 'BUY'
      ? 'Bullish (BUY setup)'
      : setup?.action === 'SELL'
        ? 'Bearish (SELL setup)'
        : setup?.direction === 'bullish'
          ? 'Bullish bias, waiting'
          : setup?.direction === 'bearish'
            ? 'Bearish bias, waiting'
            : 'Undecided';

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.titleRow}>
          <View style={styles.titleBlock}>
            <Text style={styles.title}>Next Liquidity & Signals</Text>
            <Text style={styles.subtitle}>
              Where liquidity rests, what was swept, and the next valid target
            </Text>
          </View>
          {refreshing ? (
            <Text style={styles.sync}>···</Text>
          ) : (
            <RefreshCw size={16} color={COLORS.faint} />
          )}
        </View>

        {error ? (
          <View style={styles.errorBox}>
            <TriangleAlert size={16} color={COLORS.down} />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}

        <Card>
          <View style={styles.header}>
            <CardTitle>Market</CardTitle>
            <Pill text={setup?.action ?? 'NO TRADE'} color={COLORS.muted} />
          </View>
          <InfoRow
            label="Instrument"
            value={
              series
                ? `${displaySymbol(series.feed)} · ${series.feed.instrument}`
                : instrument.symbol
            }
            valueColor={COLORS.text}
          />
          <InfoRow
            label="Feed class"
            value={series ? INSTRUMENT_CLASS_LABEL[series.feed.instrumentClass] : '—'}
            valueColor={
              series?.feed.instrumentClass === instrument.instrumentClass
                ? COLORS.up
                : COLORS.yellow
            }
          />
          <InfoRow
            label="Current price"
            value={price !== null ? price.toFixed(2) : '—'}
            valueColor={COLORS.text}
            mono
          />
          <InfoRow
            label="Market direction (4H)"
            value={biasLabel}
            valueColor={biasColor}
          />
          <InfoRow
            label="Last liquidity sweep"
            value={
              lastSweep
                ? `${lastSweep.side} @ ${lastSweep.level.toFixed(2)}`
                : 'None confirmed'
            }
            valueColor={lastSweep ? COLORS.yellow : COLORS.faint}
            mono
          />
          <InfoRow
            label="Confirmed CHoCH"
            value={
              lastChoCH
                ? `${lastChoCH.direction === 'bullish' ? 'Bullish' : 'Bearish'} @ ${lastChoCH.chochClose.toFixed(2)}`
                : 'None confirmed'
            }
            valueColor={
              lastChoCH
                ? lastChoCH.direction === 'bullish'
                  ? COLORS.up
                  : COLORS.down
                : COLORS.faint
            }
            mono
          />
          <InfoRow
            label="Preferred directional bias"
            value={preferredBias}
            valueColor={
              setup?.direction === 'bullish' ? COLORS.up : setup?.direction === 'bearish' ? COLORS.down : COLORS.muted
            }
          />
          {series && !series.feed.signalEligible ? (
            <View style={styles.warnBox}>
              <TriangleAlert size={14} color={COLORS.yellow} />
              <Text style={styles.warnText}>
                This feed is not spot XAU/USD. Setups are shown for research, but no XAU/USD
                signal is published and no notification is sent.
              </Text>
            </View>
          ) : null}
        </Card>

        <SetupCard setup={setup} position={position} />

        <ForensicCard read={forensic} />

        <InstitutionalCard read={institutional} />

        <Card>
          <CardTitle>Next liquidity targets</CardTitle>
          <Text style={styles.sectionNote}>
            The nearest untouched pool above and below the price. The nearest pool is not
            assumed to be reached first - the ranking decides which pool is significant.
          </Text>
          <View style={styles.divider} />
          <TargetRow target={setup?.liquidity.nearestBsl ?? null} side="BSL" />
          <View style={styles.divider} />
          <TargetRow target={setup?.liquidity.nearestSsl ?? null} side="SSL" />
          {setup?.tp1 ? (
            <>
              <View style={styles.divider} />
              <InfoRow
                label="Next liquidity target"
                value={`${setup.tp1.price.toFixed(2)} · ${setup.tp1.label}`}
                valueColor={COLORS.up}
                mono
              />
            </>
          ) : null}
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
            <Text style={styles.muted}>Loading candles…</Text>
          ) : (
            <CandleChart
              candles={series?.candles ?? []}
              swings={snapshot?.swings ?? []}
              sweeps={snapshot?.sweeps ?? []}
              potentialSweeps={snapshot?.potentialSweeps ?? []}
              chochs={snapshot?.chochs ?? []}
              levels={levels}
              height={320}
            />
          )}
          <View style={styles.legend}>
            <LegendDot color={COLORS.up} label="Entry / TP1 / next BSL" />
            <LegendDot color={COLORS.down} label="Stop-loss / next SSL" />
            <LegendDot color={COLORS.accent} label="TP2 / projected target" />
            <LegendDot color={COLORS.faint} label="Invalidation" />
            <LegendDot color={COLORS.bsl} label="Stop cluster above" />
            <LegendDot color={COLORS.ssl} label="Stop cluster below" />
          </View>
        </Card>

        <MarketSelector />

        <TimeframeSelector value={timeframe} onChange={setTimeframe} />

        <Card>
          <CardTitle>Risk management</CardTitle>
          <Text style={styles.sectionNote}>
            The stop always comes from the structural invalidation level, never from a fixed
            distance. The position size follows from that distance.
          </Text>
          <View style={styles.inputRow}>
            <View style={styles.inputBlock}>
              <Text style={styles.inputLabel}>Account balance</Text>
              <TextInput
                style={styles.input}
                value={balanceInput}
                onChangeText={setBalanceInput}
                onBlur={commitRisk}
                keyboardType="decimal-pad"
                placeholder="10000"
                placeholderTextColor={COLORS.faint}
              />
            </View>
            <View style={styles.inputBlock}>
              <Text style={styles.inputLabel}>Risk per trade %</Text>
              <TextInput
                style={styles.input}
                value={riskInput}
                onChangeText={setRiskInput}
                onBlur={commitRisk}
                keyboardType="decimal-pad"
                placeholder="0.5"
                placeholderTextColor={COLORS.faint}
              />
            </View>
          </View>
          {position ? (
            <InfoRow
              label="Suggested position"
              value={
                position.valid
                  ? `${position.units.toFixed(2)} ${instrument.unit}${
                      instrument.id === 'xauusd' ? ` · ${position.lots.toFixed(2)} lots` : ''
                    } · ${position.riskAmount.toFixed(2)} at risk`
                  : position.reason ?? '—'
              }
              valueColor={position.valid ? COLORS.text : COLORS.yellow}
              mono
            />
          ) : null}
          <Text style={styles.disclaimer}>
            Position sizing is an estimate for a standard{' '}
            {instrument.id === 'xauusd' ? '100 oz' : '1 coin'} contract. It does not
            guarantee a profit and it does not account for your broker's own contract
            specification.
          </Text>
        </Card>

        <View style={styles.sectionHeader}>
          <SectionLabel>Published setups</SectionLabel>
        </View>
        {setupLog.length === 0 ? (
          <Card>
            <Text style={styles.muted}>
              No setup has been published yet. Only a setup that reaches the BUY or SELL
              state enters this log.
            </Text>
          </Card>
        ) : (
          <View style={styles.list}>
            {setupLog.map((entry) => (
              <View key={entry.id} style={styles.logRow}>
                <View
                  style={[
                    styles.logBadge,
                    {
                      backgroundColor: `${entry.action === 'BUY' ? COLORS.up : COLORS.down}22`,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.logBadgeText,
                      { color: entry.action === 'BUY' ? COLORS.up : COLORS.down },
                    ]}
                  >
                    {entry.action}
                  </Text>
                </View>
                <View style={styles.logBody}>
                  <Text style={styles.logTitle}>
                    {entry.timeframe} · score {entry.score}/100 · R:R{' '}
                    {entry.riskReward.toFixed(2)}:1
                  </Text>
                  <Text style={styles.logMeta}>
                    entry {entry.entryLow.toFixed(2)}-{entry.entryHigh.toFixed(2)} · SL{' '}
                    {entry.stopLoss.toFixed(2)} · TP1{' '}
                    {entry.tp1 !== null ? entry.tp1.toFixed(2) : '—'} · TP2{' '}
                    {entry.tp2 !== null ? entry.tp2.toFixed(2) : '—'}
                  </Text>
                  <Text style={styles.logMeta}>
                    {entry.time ? formatTime(entry.time) : ''}
                    {entry.withheld ? ` · research only, not published as ${instrument.symbol}` : ''}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        )}

        <View style={styles.sectionHeader}>
          <SectionLabel>Confirmed CHoCH signals</SectionLabel>
        </View>
        {signals.length === 0 ? (
          <Card>
            <Text style={styles.muted}>No CHoCH has been confirmed yet.</Text>
          </Card>
        ) : (
          <View style={styles.list}>
            {signals.slice(0, 6).map((signal) => (
              <View key={signal.id} style={styles.logRow}>
                <View
                  style={[
                    styles.logBadge,
                    {
                      backgroundColor: `${
                        signal.direction === 'bullish' ? COLORS.up : COLORS.down
                      }22`,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.logBadgeText,
                      { color: signal.direction === 'bullish' ? COLORS.up : COLORS.down },
                    ]}
                  >
                    {signal.direction === 'bullish' ? 'BULL' : 'BEAR'}
                  </Text>
                </View>
                <View style={styles.logBody}>
                  <Text style={styles.logTitle}>
                    {signal.timeframe} · {signal.liquidity} swept
                  </Text>
                  <Text style={styles.logMeta}>
                    sweep {signal.sweepPrice.toFixed(2)} · break{' '}
                    {signal.protectedLevel.toFixed(2)} ({signal.protectedType}) · close{' '}
                    {signal.chochClose.toFixed(2)}
                  </Text>
                  <Text style={styles.logMeta}>{formatTime(signal.time)}</Text>
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <View style={styles.legendItem}>
      <View style={[styles.legendDot, { backgroundColor: color }]} />
      <Text style={styles.legendLabel}>{label}</Text>
    </View>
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
  },
  subtitle: {
    color: COLORS.faint,
    fontSize: 11.5,
  },
  sync: {
    color: COLORS.faint,
    fontSize: 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionNote: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 15,
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
    marginVertical: 4,
  },
  warnBox: {
    flexDirection: 'row',
    gap: 8,
    backgroundColor: `${COLORS.yellow}18`,
    borderWidth: 1,
    borderColor: `${COLORS.yellow}55`,
    borderRadius: 10,
    padding: 10,
    marginTop: 4,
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
    color: COLORS.text,
    fontSize: 11.5,
  },
  chartCard: {
    paddingBottom: 10,
  },
  legend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 6,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  legendDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  legendLabel: {
    color: COLORS.faint,
    fontSize: 10,
  },
  inputRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  inputBlock: {
    flex: 1,
    gap: 4,
  },
  inputLabel: {
    color: COLORS.muted,
    fontSize: 10.5,
  },
  input: {
    backgroundColor: COLORS.panelAlt,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: COLORS.text,
    fontSize: 13,
    fontVariant: ['tabular-nums'],
  },
  disclaimer: {
    color: COLORS.faint,
    fontSize: 9.5,
    lineHeight: 13,
    marginTop: 6,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  list: {
    gap: 8,
  },
  logRow: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    backgroundColor: COLORS.panel,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
  },
  logBadge: {
    width: 46,
    paddingVertical: 6,
    borderRadius: 8,
    alignItems: 'center',
  },
  logBadgeText: {
    fontSize: 10,
    fontWeight: '800',
  },
  logBody: {
    flex: 1,
    gap: 2,
  },
  logTitle: {
    color: COLORS.text,
    fontSize: 12.5,
    fontWeight: '700',
  },
  logMeta: {
    color: COLORS.faint,
    fontSize: 10.5,
    fontVariant: ['tabular-nums'],
  },
  muted: {
    color: COLORS.muted,
    fontSize: 12,
  },
});
