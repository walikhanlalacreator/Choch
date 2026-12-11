import type { InstrumentClass } from './types';

/**
 * The markets the app can analyse.
 *
 * Every market carries its own identity, its own provider instrument, its own
 * trading rules and its own numbers. Nothing in the app may assume that the
 * market is gold: the price unit, the spread, the session rules and the risk
 * model all differ between a troy ounce of gold and a coin of bitcoin.
 */
export type InstrumentId = 'xauusd' | 'btcusdt';

export interface InstrumentConfig {
  id: InstrumentId;
  /** the symbol shown in the interface */
  symbol: string;
  /** short label used in the market selector */
  shortLabel: string;
  /** the class of the instrument, which decides whether signals may be issued */
  instrumentClass: InstrumentClass;
  /** the provider that publishes the data */
  provider: string;
  /** the instrument exactly as the provider trades it */
  providerInstrument: string;
  description: string;
  /** how many decimals a price is shown with */
  decimals: number;
  /** the unit the risk and the position size are measured in */
  unit: string;
  /** true when the market trades around the clock */
  continuous: boolean;
  /** the spread that is assumed when no live quote is available */
  defaultSpread: number;
  /** the largest spread that still allows a setup, in price units */
  maxSpread: number;
  /** the slippage that is assumed per side, in price units */
  slippage: number;
  /** the trading fee of one side, in percent of the notional */
  feePercentPerSide: number;
  /** the prefix of the storage keys, so the markets never share their history */
  storagePrefix: string;
  /** the round numbers that act as liquidity in this market */
  roundNumbers: number[];
}

export const INSTRUMENTS: Record<InstrumentId, InstrumentConfig> = {
  xauusd: {
    id: 'xauusd',
    symbol: 'XAU/USD',
    shortLabel: 'Gold',
    instrumentClass: 'spot_xauusd',
    provider: 'TradingView',
    providerInstrument: 'OANDA:XAUUSD',
    description: 'TradingView OANDA:XAUUSD spot FX candles (USD per troy ounce)',
    decimals: 2,
    unit: 'oz',
    continuous: false,
    defaultSpread: 0.3,
    maxSpread: 0.6,
    slippage: 0.1,
    feePercentPerSide: 0,
    storagePrefix: 'gold',
    roundNumbers: [100, 50],
  },
  btcusdt: {
    id: 'btcusdt',
    symbol: 'BTC/USDT',
    shortLabel: 'BTC/USDT',
    instrumentClass: 'spot_btcusdt',
    provider: 'TradingView',
    providerInstrument: 'BINANCE:BTCUSDT',
    description: 'TradingView BINANCE:BTCUSDT spot crypto candles (USDT per coin)',
    decimals: 2,
    unit: 'BTC',
    continuous: true,
    defaultSpread: 5,
    maxSpread: 40,
    slippage: 2,
    feePercentPerSide: 0.1,
    storagePrefix: 'btc',
    roundNumbers: [10000, 5000, 1000],
  },
};

export const INSTRUMENT_LIST: InstrumentConfig[] = [INSTRUMENTS.xauusd, INSTRUMENTS.btcusdt];

/** The market the app starts with. */
export const DEFAULT_INSTRUMENT_ID: InstrumentId = 'xauusd';

export function isInstrumentId(value: unknown): value is InstrumentId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(INSTRUMENTS, value);
}

export function getInstrument(id: InstrumentId): InstrumentConfig {
  return INSTRUMENTS[id];
}

/**
 * Formats a price in the units of the market.
 *
 * Gold is quoted with two decimals of a dollar per ounce, bitcoin with two
 * decimals of a dollar per coin.
 */
export function formatPrice(value: number, instrument: InstrumentConfig | InstrumentId): string {
  const config = typeof instrument === 'string' ? INSTRUMENTS[instrument] : instrument;
  if (!Number.isFinite(value)) return '-';
  return value.toFixed(config.decimals);
}
