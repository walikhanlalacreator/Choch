import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { COLORS } from '@/src/constants';
import { useMarket } from '@/src/state/MarketContext';
import { SignalRow } from '@/src/components/SignalRow';
import { MarketSelector } from '@/src/components/MarketSelector';
import { Card, CardTitle, InfoRow, SectionLabel } from '@/src/components/ui';

export default function SignalsScreen() {
  const { timeframe, market, backtest, signals, evaluate, instrument } = useMarket();

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.title}>Signals & statistics</Text>
          <Text style={styles.subtitle}>
            Every entry below was produced by a closed candle, never by a wick.
          </Text>
        </View>

        <MarketSelector />

        <SectionLabel>Confirmed CHoCH events</SectionLabel>
        {signals.some((signal) => signal.withheld) ? (
          <View style={styles.warnBox}>
            <Text style={styles.warnText}>
              Some events below were detected on a feed that is not spot {instrument.symbol}. They
              are listed for research only and were never published as {instrument.symbol}
              signals.
            </Text>
          </View>
        ) : null}
        {signals.length === 0 ? (
          <Card>
            <Text style={styles.muted}>
              No CHoCH has been confirmed on this device yet. A signal is only created after
              price sweeps liquidity, the protected swing is identified and a candle closes
              beyond it.
            </Text>
          </Card>
        ) : (
          <View style={styles.list}>
            {signals.map((signal) => (
              <SignalRow
                key={signal.id}
                signal={signal}
                warnings={evaluate(signal.direction).warnings}
              />
            ))}
          </View>
        )}

        <SectionLabel>Historical validation ({timeframe})</SectionLabel>
        <Card>
          <CardTitle>Detector statistics on loaded history</CardTitle>
          {backtest ? (
            <>
              <InfoRow label="Candles analysed" value={`${backtest.bars}`} mono />
              <InfoRow label="Confirmed liquidity sweeps" value={`${backtest.confirmedSweeps}`} mono />
              <InfoRow label="Potential sweeps (pending)" value={`${backtest.potentialSweeps}`} mono />
              <InfoRow
                label="False breakouts (never closed back)"
                value={`${backtest.falseBreakouts}`}
                mono
              />
              <InfoRow label="Confirmed CHoCH events" value={`${backtest.confirmedChoCH}`} mono />
              <InfoRow
                label="Bullish / Bearish"
                value={`${backtest.bullish} / ${backtest.bearish}`}
                mono
              />
              <InfoRow label="Invalid setups" value={`${backtest.invalidSetups}`} mono />
              <InfoRow
                label="Follow-through rate (not a win rate)"
                value={
                  backtest.followThroughRate === null
                    ? 'Not enough confirmed events'
                    : `${backtest.followThroughRate.toFixed(1)}% (${
                        backtest.successful
                      }/${backtest.evaluated})`
                }
                valueColor={backtest.followThroughRate === null ? COLORS.muted : COLORS.text}
                mono
              />
              <InfoRow
                label="Not invalidated within 20 candles"
                value={`${backtest.notInvalidated}/${backtest.evaluated}`}
                mono
              />
              <Text style={styles.criteria}>{backtest.criteria}</Text>
            </>
          ) : (
            <Text style={styles.muted}>Waiting for market history…</Text>
          )}
        </Card>

        <SectionLabel>Trade model results ({timeframe})</SectionLabel>
        <Card>
          <CardTitle>Entry, exit and risk</CardTitle>
          {backtest ? (
            <>
              <InfoRow label="Trades (entry on CHoCH close)" value={`${backtest.tradeCount}`} mono />
              <InfoRow
                label="Win rate (stop vs 2R target)"
                value={
                  backtest.winRate === null
                    ? 'Not enough trades'
                    : `${backtest.winRate.toFixed(1)}% (${backtest.wins}W / ${backtest.losses}L)`
                }
                mono
              />
              <InfoRow
                label="Total R"
                value={backtest.totalR.toFixed(2)}
                valueColor={backtest.totalR >= 0 ? COLORS.up : COLORS.down}
                mono
              />
              <InfoRow
                label="Average R per trade"
                value={
                  backtest.averageR === null ? '--' : backtest.averageR.toFixed(3)
                }
                mono
              />
              <InfoRow
                label="Average win / average loss"
                value={`${
                  backtest.averageWinR === null ? '--' : backtest.averageWinR.toFixed(2)
                } / ${backtest.averageLossR === null ? '--' : backtest.averageLossR.toFixed(2)}`}
                mono
              />
              <InfoRow
                label="Max drawdown"
                value={`${backtest.maxDrawdownR.toFixed(2)} R`}
                valueColor={backtest.maxDrawdownR > 0 ? COLORS.down : COLORS.text}
                mono
              />
              <InfoRow
                label="Profit factor"
                value={
                  backtest.profitFactor === null
                    ? 'No losing trades'
                    : backtest.profitFactor.toFixed(2)
                }
                mono
              />
              <InfoRow
                label="Spread + slippage per trade"
                value={`${backtest.spreadUsed.toFixed(2)} + ${backtest.slippageUsed.toFixed(2)} ${instrument.id === 'btcusdt' ? 'USDT' : 'USD'}`}
                mono
              />
              <InfoRow
                label="In-sample (first 60%)"
                value={
                  backtest.inSample.trades
                    ? `${backtest.inSample.winRate?.toFixed(1) ?? '--'}% · ${
                        backtest.inSample.totalR.toFixed(2)
                      } R · DD ${backtest.inSample.maxDrawdownR.toFixed(2)} R`
                    : 'No trades'
                }
                mono
              />
              <InfoRow
                label="Out-of-sample (last 40%)"
                value={
                  backtest.outOfSample.trades
                    ? `${backtest.outOfSample.winRate?.toFixed(1) ?? '--'}% · ${
                        backtest.outOfSample.totalR.toFixed(2)
                      } R · DD ${backtest.outOfSample.maxDrawdownR.toFixed(2)} R`
                    : 'No trades'
                }
                mono
              />
              <Text style={styles.criteria}>{backtest.tradeModel}</Text>
              <Text style={styles.criteria}>{backtest.spreadAssumption}</Text>
            </>
          ) : (
            <Text style={styles.muted}>Waiting for market history…</Text>
          )}
        </Card>

        <Card>
          <CardTitle>How a signal is produced</CardTitle>
          <Text style={styles.steps}>
            1. A confirmed swing high (BSL) or swing low (SSL) is registered as a liquidity
            pool.{'\n'}
            2. Price pierces that pool. A wick alone is only a potential sweep (yellow) until
            a candle closes back inside the level.{'\n'}
            3. The most recent valid protected swing is identified: the lower high that
            protected the bearish structure (bullish CHoCH) or the higher low that protected
            the bullish structure (bearish CHoCH). Flat or ambiguous structures are
            rejected.{'\n'}
            4. A candle must CLOSE beyond that protected swing. A break in the direction of
            the prevailing trend is a BOS, not a CHoCH, and is ignored.{'\n'}
            5. Only then is the CHoCH confirmed and a notification is raised.
          </Text>
          <Text style={styles.disclaimer}>
            Historical results describe a rule based detector on past data. They are not a
            forecast and not a guarantee of future accuracy.
          </Text>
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
  list: {
    gap: 8,
  },
  warnBox: {
    backgroundColor: `${COLORS.yellow}18`,
    borderWidth: 1,
    borderColor: `${COLORS.yellow}55`,
    borderRadius: 10,
    padding: 10,
  },
  warnText: {
    color: COLORS.text,
    fontSize: 11,
    lineHeight: 15,
  },
  muted: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 17,
  },
  criteria: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 15,
    marginTop: 6,
  },
  steps: {
    color: COLORS.text,
    fontSize: 12,
    lineHeight: 18,
  },
  disclaimer: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 15,
    marginTop: 4,
  },
});
