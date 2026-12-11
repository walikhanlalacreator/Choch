import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants';
import { useInstrument } from '../state/InstrumentContext';

export function MarketSelector() {
  const { instrumentId, markets, setInstrument } = useInstrument();
  return (
    <View style={styles.container}>
      {markets.map((market) => {
        const active = market.id === instrumentId;
        return (
          <Pressable
            key={market.id}
            onPress={() => setInstrument(market.id)}
            style={[styles.item, active ? styles.itemActive : null]}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            <Text style={[styles.label, active ? styles.labelActive : null]}>
              {market.shortLabel}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    backgroundColor: COLORS.panelAlt,
    borderRadius: 12,
    padding: 4,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 4,
  },
  item: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 9,
    alignItems: 'center',
  },
  itemActive: {
    backgroundColor: COLORS.accent,
  },
  label: {
    color: COLORS.muted,
    fontSize: 13,
    fontWeight: '700',
  },
  labelActive: {
    color: '#FFFFFF',
  },
});
