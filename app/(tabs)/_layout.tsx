import React from 'react';
import { Tabs } from 'expo-router';
import { Activity, Boxes, CandlestickChart, LayoutDashboard, Target } from 'lucide-react-native';
import { MarketProvider } from '@/src/state/MarketContext';
import { SpotStreamProvider } from '@/src/state/SpotStreamContext';
import { COLORS } from '@/src/constants';

export default function TabLayout() {
  return (
    <SpotStreamProvider>
      <MarketProvider>
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarStyle: {
            backgroundColor: COLORS.panel,
            borderTopColor: COLORS.border,
            borderTopWidth: 1,
          },
          tabBarActiveTintColor: COLORS.accent,
          tabBarInactiveTintColor: COLORS.muted,
          tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: 'Dashboard',
            tabBarIcon: ({ color, size }) => <LayoutDashboard color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="chart"
          options={{
            title: 'Chart',
            tabBarIcon: ({ color, size }) => <CandlestickChart color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="setup"
          options={{
            title: 'Setup',
            tabBarIcon: ({ color, size }) => <Target color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="orderblocks"
          options={{
            title: 'Blocks',
            tabBarIcon: ({ color, size }) => <Boxes color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="signals"
          options={{
            title: 'Signals',
            tabBarIcon: ({ color, size }) => <Activity color={color} size={size} />,
          }}
        />
      </Tabs>
    </MarketProvider>
    </SpotStreamProvider>
  );
}
