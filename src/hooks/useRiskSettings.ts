import { useCallback, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DEFAULT_RISK_SETTINGS, type RiskSettings } from '../engine/risk';
import { getInstrument, type InstrumentId } from '../data/instruments';

/**
 * Storage key.
 *
 * Every market keeps its own risk settings, because the size of a contract
 * and the value of a unit differ between a troy ounce of gold and a coin of
 * bitcoin.
 */
function storageKey(instrumentId: InstrumentId): string {
  return `${getInstrument(instrumentId).storagePrefix}.risk.settings.v1`;
}

/**
 * The default settings of a market.
 *
 * Gold is traded in lots of one hundred troy ounces, bitcoin in coins of one
 * bitcoin. The risk of one percent of a thousand coins is a very different
 * position than the risk of one percent of a hundred ounces.
 */
export function defaultRiskSettings(instrumentId: InstrumentId): RiskSettings {
  if (instrumentId === 'btcusdt') {
    return {
      balance: DEFAULT_RISK_SETTINGS.balance,
      riskPercent: DEFAULT_RISK_SETTINGS.riskPercent,
      contractSize: 1,
      ounceValue: 1,
    };
  }
  return { ...DEFAULT_RISK_SETTINGS };
}

/**
 * The user's account settings.
 *
 * The values are stored on the device so the position size survives a restart.
 * The default risk of 0.5% per trade is deliberately conservative.
 */
export function useRiskSettings(instrumentId: InstrumentId = 'xauusd') {
  const [settings, setSettings] = useState<RiskSettings>(() =>
    defaultRiskSettings(instrumentId)
  );
  const [loaded, setLoaded] = useState(false);

  const key = storageKey(instrumentId);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(key)
      .then((raw) => {
        if (cancelled || !raw) return;
        const parsed = JSON.parse(raw) as Partial<RiskSettings>;
        setSettings((current) => ({
          balance:
            typeof parsed.balance === 'number' && parsed.balance > 0
              ? parsed.balance
              : current.balance,
          riskPercent:
            typeof parsed.riskPercent === 'number' && parsed.riskPercent > 0
              ? parsed.riskPercent
              : current.riskPercent,
          contractSize:
            typeof parsed.contractSize === 'number' && parsed.contractSize > 0
              ? parsed.contractSize
              : current.contractSize,
          ounceValue:
            typeof parsed.ounceValue === 'number' && parsed.ounceValue > 0
              ? parsed.ounceValue
              : current.ounceValue,
        }));
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [key, instrumentId]);

  const update = useCallback(
    (next: Partial<RiskSettings>) => {
      setSettings((current) => {
        const merged = { ...current, ...next };
        AsyncStorage.setItem(key, JSON.stringify(merged)).catch(() => undefined);
        return merged;
      });
    },
    [key]
  );

  return { settings, update, loaded };
}
