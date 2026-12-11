import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  DEFAULT_INSTRUMENT_ID,
  getInstrument,
  INSTRUMENT_LIST,
  isInstrumentId,
  type InstrumentConfig,
  type InstrumentId,
} from '../data/instruments';

/**
 * The market the app analyses.
 *
 * The selected market decides the data, the rules and the history. Every
 * layer below reads it, so nothing can mix two markets.
 */
interface InstrumentContextValue {
  /** the id of the selected market */
  instrumentId: InstrumentId;
  /** the configuration of the selected market */
  instrument: InstrumentConfig;
  /** every market the app can analyse */
  markets: InstrumentConfig[];
  /** selects a market */
  setInstrument: (id: InstrumentId) => void;
}

const InstrumentContext = createContext<InstrumentContextValue | null>(null);

/**
 * The selected market is stored, so the app opens on the market the user
 * worked with last. The key is separate from the signal history of the two
 * markets, so it can never mix them.
 */
const STORAGE_KEY = 'app.selected.instrument.v1';

export function InstrumentProvider({ children }: { children: React.ReactNode }) {
  const [instrumentId, setInstrumentId] = useState<InstrumentId>(DEFAULT_INSTRUMENT_ID);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(STORAGE_KEY)
      .then((raw) => {
        if (cancelled || !raw) return;
        if (isInstrumentId(raw)) setInstrumentId(raw);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const setInstrument = useCallback((id: InstrumentId) => {
    setInstrumentId(id);
    AsyncStorage.setItem(STORAGE_KEY, id).catch(() => undefined);
  }, []);

  const value = useMemo<InstrumentContextValue>(
    () => ({
      instrumentId,
      instrument: getInstrument(instrumentId),
      markets: INSTRUMENT_LIST,
      setInstrument,
    }),
    [instrumentId, setInstrument]
  );

  return <InstrumentContext.Provider value={value}>{children}</InstrumentContext.Provider>;
}

export function useInstrument(): InstrumentContextValue {
  const value = useContext(InstrumentContext);
  if (!value) {
    // The provider is optional, so the app still works without it.
    return {
      instrumentId: DEFAULT_INSTRUMENT_ID,
      instrument: getInstrument(DEFAULT_INSTRUMENT_ID),
      markets: INSTRUMENT_LIST,
      setInstrument: () => undefined,
    };
  }
  return value;
}
