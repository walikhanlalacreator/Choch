import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS, TIMEFRAMES, type Timeframe } from '../constants';

export function TimeframeSelector({
  value,
  onChange,
}: {
  value: Timeframe;
  onChange: (timeframe: Timeframe) => void;
}) {
  return (
    <View style={styles.container}>
      {TIMEFRAMES.map((timeframe) => {
        const active = timeframe === value;
        return (
          <Pressable
            key={timeframe}
            onPress={() => onChange(timeframe)}
            style={[styles.item, active ? styles.itemActive : null]}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            <Text style={[styles.label, active ? styles.labelActive : null]}>
              {timeframe}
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
