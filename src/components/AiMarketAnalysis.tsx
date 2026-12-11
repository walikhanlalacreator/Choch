import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants';
import type { AiContext } from '../features/ai/context';
import {
  analyseInstitutional,
  buildScenarios,
  explainCandle,
  explainSignal,
  predictNextTargets,
  type Scenario,
} from '../features/ai/analysis';
import { Card, CardTitle, InfoRow, Pill, SectionLabel } from './ui';

/**
 * The panel of the analysis of the copilot.
 *
 * Everything in the panel was computed from the candles that are loaded. The
 * numbers carry their source, and the panel always shows the moment of the
 * data and the data that is missing.
 */

function fmtTime(value: number | null): string {
  if (!value) return 'unknown';
  return new Date(value).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

function stateColor(state: string): string {
  if (state.includes('BULLISH')) return COLORS.up;
  if (state.includes('BEARISH')) return COLORS.down;
  if (state === 'RANGING') return COLORS.muted;
  if (state === 'LIQUIDITY SWEEP') return COLORS.yellow;
  return COLORS.accent;
}

function ScenarioCard({ scenario }: { scenario: Scenario }) {
  const color = scenario.direction === 'bullish' ? COLORS.up : COLORS.down;
  return (
    <View style={styles.scenario}>
      <View style={styles.scenarioHead}>
        <Pill
          text={scenario.direction === 'bullish' ? 'Bullish case' : 'Bearish case'}
          color={color}
        />
      </View>
      <Text style={styles.scenarioHeadline}>{scenario.headline}</Text>
      {scenario.whatNeedsToHappen.map((line) => (
        <Text key={line} style={styles.bullet}>
          · {line}
        </Text>
      ))}
      {scenario.levelToReclaim !== null ? (
        <InfoRow
          label="Level to reclaim"
          value={scenario.levelToReclaim.toFixed(2)}
          mono
        />
      ) : null}
      {scenario.protectedLevelToBreak !== null ? (
        <InfoRow
          label="Protected level to break"
          value={scenario.protectedLevelToBreak.toFixed(2)}
          mono
        />
      ) : null}
      {scenario.nextTarget ? (
        <InfoRow
          label="Next target in this direction"
          value={`${scenario.nextTarget.side} ${scenario.nextTarget.price.toFixed(2)}`}
          valueColor={scenario.nextTarget.side === 'BSL' ? COLORS.bsl : COLORS.ssl}
          mono
        />
      ) : (
        <InfoRow label="Next target in this direction" value="no untouched pool in range" />
      )}
      <SectionLabel>What would confirm it</SectionLabel>
      {scenario.confirmation.map((line) => (
        <Text key={line} style={styles.bullet}>
          · {line}
        </Text>
      ))}
      <SectionLabel>What would invalidate it</SectionLabel>
      {scenario.invalidations.map((line) => (
        <Text key={line} style={styles.bullet}>
          · {line}
        </Text>
      ))}
      <Text style={styles.note}>{scenario.note}</Text>
    </View>
  );
}

export function AiMarketAnalysis({
  context,
  selectedIndex,
}: {
  context: AiContext | null;
  selectedIndex: number | null;
}) {
  if (!context) {
    return (
      <Card>
        <CardTitle>AI MARKET ANALYSIS</CardTitle>
        <Text style={styles.muted}>Waiting for the market data.</Text>
      </Card>
    );
  }

  const state = context.marketState;
  const institutional = analyseInstitutional(context);
  const targets = predictNextTargets(context);
  const scenarios = buildScenarios(context);
  const signal = explainSignal(context);
  const candle = selectedIndex === null ? null : explainCandle(context, selectedIndex);

  return (
    <Card>
      <CardTitle>AI MARKET ANALYSIS</CardTitle>

      <View style={styles.pillRow}>
        <Pill text={context.instrument.symbol} color={COLORS.accent} />
        <Pill text={context.timeframe} color={COLORS.muted} />
        {state ? (
          <Pill text={state.state} color={stateColor(state.state)} />
        ) : (
          <Pill text="state unknown" color={COLORS.muted} />
        )}
      </View>

      <Text style={styles.muted}>
        {context.instrument.description} · {context.instrument.providerInstrument} ·{' '}
        {context.instrument.provider}
      </Text>

      <InfoRow label="Price" value={context.price.toFixed(2)} mono />
      <InfoRow label="ATR (14)" value={context.atr.toFixed(2)} mono />
      <InfoRow
        label="Spread"
        value={context.spread === null ? 'not available' : context.spread.toFixed(2)}
        mono
      />
      <InfoRow label="Candles loaded" value={String(context.candlesLoaded)} mono />
      <InfoRow label="UTC session" value={`${context.session.name} (${context.session.utcHour}h)`} />
      <InfoRow label="Data timestamp" value={fmtTime(context.dataTimestamp)} mono />
      <Text style={styles.faint}>{context.session.note}</Text>

      {context.missing.length ? (
        <>
          <SectionLabel>Missing data</SectionLabel>
          {context.missing.map((line) => (
            <Text key={line} style={styles.missing}>
              · {line}
            </Text>
          ))}
        </>
      ) : null}

      <View style={styles.divider} />

      <SectionLabel>What the structure says</SectionLabel>
      <Text style={styles.body}>
        The swing sequence is {context.structure.sequence}. The last confirmed high is{' '}
        {context.structure.lastHigh === null ? 'not defined' : context.structure.lastHigh.toFixed(2)}{' '}
        and the last confirmed low is{' '}
        {context.structure.lastLow === null ? 'not defined' : context.structure.lastLow.toFixed(2)}.
      </Text>
      {context.structure.protectedForBullish ? (
        <InfoRow
          label="Protected lower high"
          value={context.structure.protectedForBullish.level.toFixed(2)}
          valueColor={COLORS.bsl}
          mono
        />
      ) : (
        <InfoRow label="Protected lower high" value="not identified" />
      )}
      {context.structure.protectedForBearish ? (
        <InfoRow
          label="Protected higher low"
          value={context.structure.protectedForBearish.level.toFixed(2)}
          valueColor={COLORS.ssl}
          mono
        />
      ) : (
        <InfoRow label="Protected higher low" value="not identified" />
      )}
      <Text style={styles.faint}>{context.structure.note}</Text>

      {state ? (
        <>
          <Text style={styles.body}>{state.reason}</Text>
          {state.evidence.slice(0, 3).map((line) => (
            <Text key={line} style={styles.bullet}>
              · {line}
            </Text>
          ))}
        </>
      ) : null}

      <View style={styles.divider} />

      <SectionLabel>Next liquidity targets</SectionLabel>
      {targets.nearestBsl ? (
        <InfoRow
          label={`Nearest BSL · ${targets.nearestBsl.label}`}
          value={`${targets.nearestBsl.price.toFixed(2)} · ${targets.nearestBsl.distance.toFixed(2)} away`}
          valueColor={COLORS.bsl}
          mono
        />
      ) : null}
      {targets.nearestSsl ? (
        <InfoRow
          label={`Nearest SSL · ${targets.nearestSsl.label}`}
          value={`${targets.nearestSsl.price.toFixed(2)} · ${targets.nearestSsl.distance.toFixed(2)} away`}
          valueColor={COLORS.ssl}
          mono
        />
      ) : null}
      {!targets.nearestBsl && !targets.nearestSsl ? (
        <Text style={styles.muted}>There is no untouched pool in range.</Text>
      ) : null}
      {targets.mostLikely ? (
        <InfoRow
          label="More likely target"
          value={`${targets.mostLikely.side} ${targets.mostLikely.price.toFixed(2)}`}
          mono
        />
      ) : null}
      {targets.alternative ? (
        <InfoRow
          label="Alternative target"
          value={`${targets.alternative.side} ${targets.alternative.price.toFixed(2)}`}
          mono
        />
      ) : null}
      <InfoRow label="Lean of the market" value={targets.bias} valueColor={COLORS.accent} />
      <Text style={styles.body}>{targets.biasReason}</Text>
      <SectionLabel>What invalidates the bias</SectionLabel>
      {targets.invalidations.map((line) => (
        <Text key={line} style={styles.bullet}>
          · {line}
        </Text>
      ))}
      <Text style={styles.note}>{targets.note}</Text>

      <View style={styles.divider} />

      <SectionLabel>Institutional reading</SectionLabel>
      <InfoRow
        label="AMD phase"
        value={institutional.amd.phase}
        valueColor={institutional.amd.phase === 'not determinable' ? COLORS.muted : COLORS.accent}
      />
      <InfoRow label="Confidence" value={institutional.amd.confidence} />
      {institutional.amd.evidence.map((line) => (
        <Text key={line} style={styles.bullet}>
          · {line}
        </Text>
      ))}
      <Text style={styles.body}>{institutional.amd.note}</Text>
      {institutional.sections.slice(0, 4).map((section) => (
        <View key={section.title} style={styles.section}>
          <SectionLabel>{section.title}</SectionLabel>
          {section.lines.slice(0, 3).map((line) => (
            <Text key={line} style={styles.bullet}>
              · {line}
            </Text>
          ))}
        </View>
      ))}
      <Text style={styles.note}>{institutional.disclaimer}</Text>

      <View style={styles.divider} />

      <SectionLabel>Scenarios</SectionLabel>
      <Text style={styles.body}>{scenarios.note}</Text>
      <ScenarioCard scenario={scenarios.bullish} />
      <ScenarioCard scenario={scenarios.bearish} />

      <View style={styles.divider} />

      <SectionLabel>Signal reasoning</SectionLabel>
      <Text style={styles.body}>{signal.headline}</Text>
      {signal.why.map((line) => (
        <Text key={line} style={styles.bullet}>
          · {line}
        </Text>
      ))}
      <InfoRow label="Liquidity swept" value={signal.swept} />
      <InfoRow label="Level broken" value={signal.brokenLevel} />
      {signal.confirmations.map((line) => (
        <Text key={line} style={styles.bullet}>
          · {line}
        </Text>
      ))}
      <InfoRow label="Entry" value={signal.entry} />
      <InfoRow label="Stop" value={signal.stop} />
      {signal.targets.map((line) => (
        <Text key={line} style={styles.bullet}>
          · {line}
        </Text>
      ))}
      <InfoRow label="Reward to risk" value={signal.riskReward} mono />
      <SectionLabel>Risks</SectionLabel>
      {signal.risks.map((line) => (
        <Text key={line} style={styles.bullet}>
          · {line}
        </Text>
      ))}
      <SectionLabel>Invalidations</SectionLabel>
      {signal.invalidations.map((line) => (
        <Text key={line} style={styles.bullet}>
          · {line}
        </Text>
      ))}
      <Text style={styles.note}>{signal.note}</Text>

      <View style={styles.divider} />

      <SectionLabel>Selected candle</SectionLabel>
      {!candle ? (
        <Text style={styles.muted}>
          Tap a candle on the chart to have it explained. Nothing is selected right now.
        </Text>
      ) : (
        <>
          <InfoRow
            label="Candle"
            value={`index ${candle.index} · ${new Date(candle.time * 1000)
              .toISOString()
              .slice(0, 16)
              .replace('T', ' ')} UTC`}
            mono
          />
          <SectionLabel>Before</SectionLabel>
          {candle.before.map((line) => (
            <Text key={line} style={styles.bullet}>
              · {line}
            </Text>
          ))}
          <SectionLabel>During</SectionLabel>
          {candle.during.map((line) => (
            <Text key={line} style={styles.bullet}>
              · {line}
            </Text>
          ))}
          <SectionLabel>After</SectionLabel>
          {candle.after.map((line) => (
            <Text key={line} style={styles.bullet}>
              · {line}
            </Text>
          ))}
          <InfoRow label="Liquidity taken" value={candle.liquidityTaken} />
          <InfoRow label="Sweep or trap" value={candle.sweepOrTrap} />
          <InfoRow label="Displacement" value={candle.displacement} />
          <InfoRow label="Structure change" value={candle.structureChange} />
          <InfoRow label="CHoCH" value={candle.choch} />
          <InfoRow label="Protected structure" value={candle.protectedBroken} />
          <SectionLabel>What it means</SectionLabel>
          {candle.meaning.map((line) => (
            <Text key={line} style={styles.bullet}>
              · {line}
            </Text>
          ))}
          <SectionLabel>Confirmed</SectionLabel>
          {candle.confirmed.length ? (
            candle.confirmed.map((line) => (
              <Text key={line} style={styles.confirmed}>
                · {line}
              </Text>
            ))
          ) : (
            <Text style={styles.muted}>Nothing was confirmed on this candle.</Text>
          )}
          <SectionLabel>Hypotheses</SectionLabel>
          {candle.hypotheses.map((line) => (
            <Text key={line} style={styles.bullet}>
              · {line}
            </Text>
          ))}
        </>
      )}

      <View style={styles.divider} />

      <SectionLabel>Historical signal review</SectionLabel>
      {!context.history.length ? (
        <Text style={styles.muted}>
          No setup has been published on this instrument yet, so there is no history to review.
        </Text>
      ) : (
        <>
          {context.history.slice(0, 6).map((fact) => (
            <InfoRow
              key={fact.id}
              label={`${fact.action} · ${fact.timeframe}`}
              value={`${fact.outcome} · ${fact.outcomeNote}`}
              valueColor={
                fact.outcome === 'win'
                  ? COLORS.up
                  : fact.outcome === 'loss'
                    ? COLORS.down
                    : COLORS.muted
              }
            />
          ))}
          <Text style={styles.note}>
            These are observations about past candles. A single failed trade is not a reason to
            change a parameter of the engine, and nothing here changes one.
          </Text>
        </>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  muted: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 17,
  },
  faint: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 15,
  },
  body: {
    color: COLORS.text,
    fontSize: 12,
    lineHeight: 17,
  },
  bullet: {
    color: COLORS.muted,
    fontSize: 11.5,
    lineHeight: 16,
  },
  confirmed: {
    color: COLORS.up,
    fontSize: 11.5,
    lineHeight: 16,
  },
  missing: {
    color: COLORS.yellow,
    fontSize: 11.5,
    lineHeight: 16,
  },
  note: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 15,
    fontStyle: 'italic',
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
    marginVertical: 4,
  },
  section: {
    gap: 3,
    marginTop: 4,
  },
  scenario: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    padding: 10,
    gap: 5,
    marginTop: 6,
    backgroundColor: COLORS.panelAlt,
  },
  scenarioHead: {
    flexDirection: 'row',
  },
  scenarioHeadline: {
    color: COLORS.text,
    fontSize: 12.5,
    fontWeight: '700',
    lineHeight: 17,
  },
});
