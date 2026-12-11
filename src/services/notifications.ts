import { Platform } from 'react-native';
import type { LoggedSignal } from '../hooks/useSignalLog';

let configured = false;

async function ensurePermission(): Promise<boolean> {
  if (configured) return true;
  try {
    const Notifications = await import('expo-notifications');
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
    });
    if (Platform.OS === 'web') {
      configured = true;
      return false;
    }
    const existing = await Notifications.getPermissionsAsync();
    if (existing.granted) {
      configured = true;
      return true;
    }
    const requested = await Notifications.requestPermissionsAsync();
    configured = true;
    return requested.granted;
  } catch {
    configured = true;
    return false;
  }
}

export async function notifyChoCH(
  signal: LoggedSignal,
  warnings: string[] = [],
  symbol: string = 'XAU/USD'
): Promise<void> {
  const allowed = await ensurePermission();
  if (!allowed) return;
  try {
    const Notifications = await import('expo-notifications');
    const bullish = signal.direction === 'bullish';
    await Notifications.scheduleNotificationAsync({
      content: {
        title: `${symbol} ${bullish ? 'BULLISH' : 'BEARISH'} CHoCH CONFIRMED`,
        body: [
          `Instrument: ${signal.instrument}`,
          `Liquidity: ${signal.liquidity} swept`,
          `Sweep price: ${signal.sweepPrice.toFixed(2)}`,
          `CHoCH level: ${signal.protectedLevel.toFixed(2)}`,
          `Confirmation timeframe: ${signal.timeframe}`,
          `Confirmation candle: ${signal.chochClose.toFixed(2)}`,
          warnings.length ? `Warning: ${warnings[0]}` : 'Setup status: Confirmed',
        ].join('\n'),
        data: { signalId: signal.id },
      },
      trigger: null,
    });
  } catch {
    // notifications are best effort, the in-app banner is always shown
  }
}

/**
 * The notification of a published BUY or SELL setup.
 *
 * Only a setup that reached the BUY or SELL state is ever notified. A WAIT
 * or a NO TRADE never raises a notification, and the caller deduplicates by
 * the setup id so a setup is never announced twice.
 */
export async function notifySetup(
  setup: {
    action: 'BUY' | 'SELL';
    timeframe: string;
    entryLow: number;
    entryHigh: number;
    stopLoss: number;
    tp1: number | null;
    tp2: number | null;
    nextTarget: number | null;
    nextTargetLabel: string | null;
    riskReward: number;
    score: number;
    invalidation: number;
  },
  id: string,
  symbol: string = 'XAU/USD'
): Promise<void> {
  const allowed = await ensurePermission();
  if (!allowed) return;
  try {
    const Notifications = await import('expo-notifications');
    const bullish = setup.action === 'BUY';
    await Notifications.scheduleNotificationAsync({
      content: {
        title: `${symbol} ${setup.action} SETUP · ${setup.score}/100`,
        body: [
          `Entry zone: ${setup.entryLow.toFixed(2)} - ${setup.entryHigh.toFixed(2)}`,
          `Stop-loss: ${setup.stopLoss.toFixed(2)}`,
          `TP1: ${setup.tp1 !== null ? setup.tp1.toFixed(2) : '—'}`,
          `TP2: ${setup.tp2 !== null ? setup.tp2.toFixed(2) : '—'}`,
          `Next liquidity target: ${
            setup.nextTarget !== null
              ? `${setup.nextTarget.toFixed(2)}${setup.nextTargetLabel ? ` (${setup.nextTargetLabel})` : ''}`
              : '—'
          }`,
          `Timeframe: ${setup.timeframe}`,
          `Setup quality: ${setup.score}/100`,
          `Invalidation: close below ${setup.invalidation.toFixed(2)}`,
          `Risk to reward: ${setup.riskReward.toFixed(2)}:1`,
          bullish ? 'Invalidated by a close below the stop.' : 'Invalidated by a close above the stop.',
        ].join('\n'),
        data: { setupId: id },
      },
      trigger: null,
    });
  } catch {
    // notifications are best effort
  }
}
