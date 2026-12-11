import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants';
import type {
  FlowAnalysis,
  InstitutionalRead,
  RestingPool,
  StopCluster,
  TrappedCohort,
} from '../engine/institutional';
import { Card, CardTitle, InfoRow, Pill, SectionLabel } from './ui';

/**
 * A compact summary of the institutional read.
 *
 * It answers the same five questions in a few lines, so the dashboard shows
 * the state of the market at a glance.
 */
export function InstitutionalSummary({ read }: { read: InstitutionalRead | null }) {
  if (!read) {
    return (
      <Card>
        <CardTitle>Institutional read</CardTitle>
        <Text style={styles.muted}>Waiting for the market data.</Text>
      </Card>
    );
  }

  const flow = read.flow;
  const flowColor =
    flow.state === 'accumulating'
      ? COLORS.up
      : flow.state === 'distributing'
        ? COLORS.down
        : COLORS.muted;
  const flowLabel =
    flow.state === 'accumulating'
      ? 'Accumulating'
      : flow.state === 'distributing'
        ? 'Distributing'
        : 'No clear footprint';

  const trapped = read.trapped[0] ?? null;
  const resting = read.resting[0] ?? null;
  const stops = read.stopClusters[0] ?? null;
  const projection = read.projection;

  return (
    <Card>
      <View style={styles.header}>
        <CardTitle>Institutional read</CardTitle>
        <Pill
          text={projection ? `${projection.side} ${projection.confidence}` : 'NO TARGET'}
          color={projection ? COLORS.accent : COLORS.muted}
        />
      </View>
      <Text style={styles.note}>
        Where the liquidity sits and which side the money is on. Estimates from the confirmed
        structure, never a promise that a level is reached.
      </Text>
      <View style={styles.divider} />
      <InfoRow
        label="Retail trapped"
        value={
          trapped
            ? `${trapped.side === 'shorts' ? 'Shorts' : 'Longs'} at ${trapped.entryLevel.toFixed(2)}`
            : 'No crowd stuck'
        }
        valueColor={trapped ? COLORS.yellow : COLORS.muted}
        mono
      />
      <InfoRow
        label="Institutional liquidity rests"
        value={
          resting
            ? `${resting.target.side} ${resting.target.price.toFixed(2)} · ${resting.strength}/100`
            : 'No pool in range'
        }
        valueColor={resting ? COLORS.accent : COLORS.muted}
        mono
      />
      <InfoRow
        label="Stops concentrated"
        value={
          stops
            ? `${stops.side} near ${stops.price.toFixed(2)} · ${Math.round(
                stops.concentration * 100
              )}% of the stops`
            : 'No cluster in range'
        }
        valueColor={stops ? (stops.side === 'BSL' ? COLORS.bsl : COLORS.ssl) : COLORS.muted}
        mono
      />
      <InfoRow label="Large participants" value={flowLabel} valueColor={flowColor} />
      <InfoRow
        label="Next target"
        value={
          projection
            ? `${projection.side} ${projection.target.price.toFixed(2)} · ${projection.confidence}/100`
            : 'No untouched pool'
        }
        valueColor={projection ? (projection.side === 'BSL' ? COLORS.up : COLORS.down) : COLORS.muted}
        mono
      />
    </Card>
  );
}

/**
 * The institutional read of the market.
 *
 * Five questions are answered with the data that is really on the screen:
 * where retail is trapped, where institutional liquidity rests, where the
 * stops are concentrated, whether the large participants are accumulating or
 * distributing and where the next liquidity target is likely to be.
 *
 * Every number is a measurement or an estimate of a measurement. None of it
 * promises that a level is reached or that a position pays off.
 */
export function InstitutionalCard({ read }: { read: InstitutionalRead | null }) {
  if (!read) {
    return (
      <Card>
        <CardTitle>Institutional read</CardTitle>
        <Text style={styles.muted}>Waiting for the market data.</Text>
      </Card>
    );
  }

  return (
    <Card>
      <View style={styles.header}>
        <CardTitle>Institutional read</CardTitle>
        <Pill
          text={read.projection ? `${read.projection.side} ${read.projection.confidence}` : 'NO READ'}
          color={read.projection ? COLORS.accent : COLORS.muted}
        />
      </View>
      <Text style={styles.note}>
        Estimates from the confirmed structure and the money flow of the last candles. They
        describe where liquidity sits, they never promise that a level is reached.
      </Text>

      <View style={styles.divider} />
      <SectionLabel>Where retail is trapped</SectionLabel>
      <TrappedRows trapped={read.trapped} price={read.price} />

      <View style={styles.divider} />
      <SectionLabel>Where institutional liquidity rests</SectionLabel>
      <RestingRows resting={read.resting} />

      <View style={styles.divider} />
      <SectionLabel>Where the stops are concentrated</SectionLabel>
      <StopClusterRows clusters={read.stopClusters} />

      <View style={styles.divider} />
      <SectionLabel>Accumulating or distributing</SectionLabel>
      <FlowRows flow={read.flow} />

      <View style={styles.divider} />
      <SectionLabel>Where the next target is likely to be</SectionLabel>
      <ProjectionRows read={read} />
    </Card>
  );
}

function TrappedRows({ trapped, price }: { trapped: TrappedCohort[]; price: number }) {
  if (!trapped.length) {
    return <Text style={styles.muted}>No confirmed sweep that left a crowd stuck.</Text>;
  }
  return (
    <>
      {trapped.slice(0, 3).map((cohort) => (
        <View key={cohort.id} style={styles.block}>
          <InfoRow
            label={`${cohort.side === 'shorts' ? 'Shorts' : 'Longs'} stuck at ${cohort.entryLevel.toFixed(2)}`}
            value={cohort.exitTarget ? `exit near ${cohort.exitTarget.price.toFixed(2)}` : 'no exit pool in range'}
            valueColor={cohort.side === 'shorts' ? COLORS.down : COLORS.up}
            mono
          />
          <InfoRow
            label="  filled"
            value={`${cohort.barsAgo} bars ago · ${cohort.confirmed ? 'CHoCH confirmed' : 'no CHoCH yet'}`}
            valueColor={COLORS.muted}
          />
          {cohort.exitDistance !== null ? (
            <InfoRow
              label="  distance to the exit"
              value={`${cohort.exitDistance.toFixed(2)} (${(
                (cohort.exitDistance / (price || 1)) *
                100
              ).toFixed(2)}%)`}
              valueColor={COLORS.muted}
              mono
            />
          ) : null}
          <Text style={styles.reason}>{cohort.reason}</Text>
        </View>
      ))}
    </>
  );
}

function RestingRows({ resting }: { resting: RestingPool[] }) {
  if (!resting.length) {
    return <Text style={styles.muted}>No untouched pool in range.</Text>;
  }
  return (
    <>
      {resting.slice(0, 5).map((pool) => (
        <View key={pool.target.id} style={styles.block}>
          <InfoRow
            label={`${pool.target.side} · ${pool.target.label}`}
            value={`${pool.target.price.toFixed(2)} · ${pool.target.distance.toFixed(2)} away`}
            valueColor={pool.target.side === 'BSL' ? COLORS.up : COLORS.down}
            mono
          />
          <InfoRow
            label="  strength"
            value={`${pool.strength}/100 · ${pool.tier}`}
            valueColor={pool.tier === 'institutional' ? COLORS.accent : COLORS.muted}
            mono
          />
          <Text style={styles.reason}>{pool.reasons.join(' ')}</Text>
        </View>
      ))}
    </>
  );
}

function StopClusterRows({ clusters }: { clusters: StopCluster[] }) {
  if (!clusters.length) {
    return <Text style={styles.muted}>No stop cluster in range.</Text>;
  }
  return (
    <>
      {clusters.slice(0, 4).map((cluster) => (
        <View key={cluster.id} style={styles.block}>
          <InfoRow
            label={`${cluster.side} stops near ${cluster.price.toFixed(2)}`}
            value={`${cluster.distance.toFixed(2)} (${cluster.distancePercent.toFixed(2)}%) away`}
            valueColor={cluster.side === 'BSL' ? COLORS.up : COLORS.down}
            mono
          />
          <InfoRow
            label="  cluster"
            value={`${cluster.levels} levels · ${cluster.touches} touches · ${Math.round(
              cluster.concentration * 100
            )}% of the stops`}
            valueColor={COLORS.muted}
            mono
          />
          <Text style={styles.reason}>
            {cluster.sources.join(' + ')} · band {cluster.bandLow.toFixed(2)}–
            {cluster.bandHigh.toFixed(2)} · strength {cluster.strength}/100
          </Text>
        </View>
      ))}
    </>
  );
}

function FlowRows({ flow }: { flow: FlowAnalysis }) {
  const color =
    flow.state === 'accumulating' ? COLORS.up : flow.state === 'distributing' ? COLORS.down : COLORS.muted;
  const label =
    flow.state === 'accumulating'
      ? 'Accumulating'
      : flow.state === 'distributing'
        ? 'Distributing'
        : 'No clear footprint';
  return (
    <>
      <InfoRow label="Read" value={`${label} · ${flow.strength}/100`} valueColor={color} />
      <InfoRow
        label="  price / flow over the window"
        value={`${flow.priceChange.toFixed(2)}% / ${(flow.flowChange * 100).toFixed(1)}%`}
        valueColor={COLORS.muted}
        mono
      />
      <InfoRow
        label="  divergence"
        value={flow.divergence ? 'Yes - price and money flow part company' : 'No'}
        valueColor={flow.divergence ? COLORS.yellow : COLORS.muted}
      />
      <InfoRow
        label="  basis"
        value={flow.basis === 'volume' ? 'Traded volume' : 'Candle range (no volume in this feed)'}
        valueColor={COLORS.muted}
      />
      {flow.evidence.map((line) => (
        <Text key={line} style={styles.reason}>
          {line}
        </Text>
      ))}
    </>
  );
}

function ProjectionRows({ read }: { read: InstitutionalRead }) {
  const projection = read.projection;
  if (!projection) {
    return <Text style={styles.muted}>No untouched pool in range.</Text>;
  }
  return (
    <>
      <InfoRow
        label={`Most likely next target (${projection.side})`}
        value={`${projection.target.price.toFixed(2)} · ${projection.target.label}`}
        valueColor={projection.side === 'BSL' ? COLORS.up : COLORS.down}
        mono
      />
      <InfoRow
        label="  confidence"
        value={`${projection.confidence}/100 · ${projection.target.distance.toFixed(2)} away`}
        valueColor={COLORS.muted}
        mono
      />
      <Text style={styles.reason}>{projection.reasons.join(' ')}</Text>
      {projection.alternative ? (
        <>
          <View style={styles.divider} />
          <InfoRow
            label={`Alternative on the other side (${projection.alternative.target.side})`}
            value={`${projection.alternative.target.price.toFixed(2)} · ${projection.alternative.confidence}/100`}
            valueColor={projection.alternative.target.side === 'BSL' ? COLORS.up : COLORS.down}
            mono
          />
        </>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  block: {
    gap: 4,
    marginTop: 6,
  },
  note: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 15,
  },
  reason: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 15,
    marginTop: 2,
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
