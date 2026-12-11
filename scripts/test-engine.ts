/* eslint-disable no-console */
import { ChoCHDetector } from '../src/engine/detector';
import type { Candle, EngineSnapshot, MarketTrend } from '../src/types';
import { DEFAULT_CONFIG } from '../src/constants';
import { buildMtfState, evaluateSignal } from '../src/engine/mtf';
import { isSignalEligible } from '../src/data/market';
import { TWELVE_FEED } from '../src/data/twelvedata';
import { YAHOO_FEED } from '../src/data/yahoo';
import { OKX_FEED } from '../src/data/okx';
import { classifyFeedStatus, isWeekendClosed, resample } from '../src/data/types';
import { mergeSignals, signalId, SignalGate } from '../src/engine/signalGate';
import { computeTrend } from '../src/engine/structure';
import { quoteFromSeries } from '../src/hooks/useMarketData';

let failures = 0;
let checks = 0;

function assert(condition: boolean, message: string): void {
  checks += 1;
  if (!condition) {
    failures += 1;
    console.error(`  FAIL: ${message}`);
  } else {
    console.log(`  ok: ${message}`);
  }
}

type Row = [number, number, number, number];

function series(rows: Row[]): Candle[] {
  return rows.map((row, index) => ({
    time: 1700000000 + index * 300,
    open: row[0],
    high: row[1],
    low: row[2],
    close: row[3],
    closed: true,
  }));
}

function run(candles: Candle[]) {
  return ChoCHDetector.replay(candles, DEFAULT_CONFIG).getSnapshot();
}

/** Overrides the reported trend so a timeframe bias can be asserted directly. */
function withTrend(snapshot: EngineSnapshot, trend: MarketTrend): EngineSnapshot {
  return { ...snapshot, trend };
}

/* ------------------------------------------------------------------ */
/* Scenario 1: bullish SSL sweep -> close above protected lower high  */
/* ------------------------------------------------------------------ */
const bullishRows: Row[] = [
  [2010, 2011, 2007, 2008],
  [2008, 2010, 2006, 2007],
  [2006, 2012, 2005, 2007], // swing high 2012 (pivot)
  [2007, 2009, 2002, 2003],
  [2003, 2005, 2000, 2001],
  [2001, 2003, 1997, 1999], // swing low 1997 (pivot)
  [1999, 2003, 1998, 2002],
  [2002, 2004, 1998, 1998],
  [1998, 2006, 1997, 2005], // swing high 2006 -> lower high (pivot)
  [2005, 2005, 1997, 1997],
  [1997, 1998, 1997, 1997],
  [1996, 1997, 1994, 1995], // swing low 1994 (pivot)
  [1995, 1997, 1996, 1996],
  [1996, 1999, 1995, 1997],
  [1997, 1998, 1993, 1997], // SSL sweep of 1994, closes back above
  [1997, 2000, 1996, 1999],
  [1999, 2004, 1998, 2003],
  [2003, 2008, 2002, 2004],
  [2004, 2010, 2003, 2009], // close above protected LH 2006 -> bullish CHoCH
];

function testBullish(): void {
  console.log('\n[bullish] SSL sweep followed by close above protected lower high');
  const snap = run(series(bullishRows));
  assert(snap.sweeps.length >= 1, `confirmed sweep detected (got ${snap.sweeps.length})`);
  assert(
    snap.sweeps.some((s) => s.side === 'SSL' && s.level <= 1994),
    'a sell-side liquidity sweep below 1994 was detected'
  );
  assert(snap.chochs.length === 1, `one CHoCH confirmed (got ${snap.chochs.length})`);
  assert(snap.chochs[0]?.direction === 'bullish', 'CHoCH is bullish');
  assert(snap.chochs[0]?.protectedLevel === 2006, 'protected level is the lower high 2006');
  assert(snap.chochs[0]?.protectedType === 'LH', 'protected swing typed as LH');
  assert(snap.chochs[0]?.chochIndex === 18, `CHoCH candle index 18 (got ${snap.chochs[0]?.chochIndex})`);
  assert(snap.chochs[0]?.chochClose === 2009, 'CHoCH close is the candle close 2009');
  assert(
    snap.chochs[0]?.sweep.side === 'SSL',
    'the CHoCH is linked to a sell-side liquidity sweep'
  );
}

/* ------------------------------------------------------------------ */
/* Scenario 2: bearish BSL sweep -> close below protected higher low   */
/* ------------------------------------------------------------------ */
const bearishRows: Row[] = [
  [1985, 1990, 1984, 1989],
  [1989, 1991, 1988, 1990],
  [1990, 1993, 1990, 1992], // swing high 1993 (pivot)
  [1992, 1992, 1990, 1991],
  [1991, 1991, 1989, 1990], // swing low 1989 (pivot)
  [1990, 1992, 1990, 1991],
  [1991, 1996, 1990, 1995], // swing high 1996 (pivot) -> higher high
  [1995, 1996, 1994, 1995],
  [1995, 1995, 1993, 1994],
  [1994, 1994, 1992, 1993], // swing low 1992 (pivot) -> higher low
  [1993, 1994, 1992, 1993],
  [1996, 1998, 1995, 1995], // BSL sweep of 1996, closes back below
  [1995, 1996, 1993, 1994],
  [1994, 1995, 1990, 1991], // close below protected higher low 1992
];

function testBearish(): void {
  console.log('\n[bearish] BSL sweep followed by close below protected higher low');
  const snap = run(series(bearishRows));
  assert(snap.sweeps.length >= 1, `confirmed sweep detected (got ${snap.sweeps.length})`);
  assert(
    snap.sweeps.some((s) => s.side === 'BSL' && s.level === 1996),
    'a buy-side liquidity sweep at 1996 was detected'
  );
  assert(snap.chochs.length === 1, `one CHoCH confirmed (got ${snap.chochs.length})`);
  assert(snap.chochs[0]?.direction === 'bearish', 'CHoCH is bearish');
  assert(snap.chochs[0]?.protectedLevel === 1992, `protected level is the higher low 1992 (got ${snap.chochs[0]?.protectedLevel})`);
  assert(snap.chochs[0]?.protectedType === 'HL', 'protected swing typed as HL');
  assert(snap.chochs[0]?.chochIndex === 13, `CHoCH candle index 13 (got ${snap.chochs[0]?.chochIndex})`);
  assert(snap.chochs[0]?.chochClose === 1991, 'CHoCH close is the candle close 1991');
  assert(snap.chochs[0]?.sweep.side === 'BSL', 'the CHoCH is linked to a buy-side liquidity sweep');
}

/* ------------------------------------------------------------------ */
/* Scenario 3: wick-only break must NOT confirm a CHoCH                */
/* ------------------------------------------------------------------ */
function testWickOnlyBreak(): void {
  console.log('\n[false breakout] wick above the protected level without a close');
  const rows = bullishRows.slice();
  rows[18] = [2004, 2009, 2003, 2004];
  const snap = run(series(rows));
  assert(snap.sweeps.length >= 1, 'sweep still detected');
  assert(snap.chochs.length === 0, `no CHoCH on wick-only break (got ${snap.chochs.length})`);
  assert(snap.status !== 'BULLISH CHoCH CONFIRMED', 'status is not a confirmed CHoCH');
}

/* ------------------------------------------------------------------ */
/* Scenario 4: sideways / ambiguous structure is rejected               */
/* ------------------------------------------------------------------ */
function testSideways(): void {
  console.log('\n[sideways] flat structure must not produce a CHoCH');
  const rows: Row[] = [];
  for (let i = 0; i < 40; i++) {
    const base = 2000 + (i % 2 === 0 ? 1 : -1);
    rows.push([base, base + 1, base - 1, base]);
  }
  const snap = run(series(rows));
  assert(snap.chochs.length === 0, `no CHoCH in a range market (got ${snap.chochs.length})`);
  assert(snap.trend === 'range', `structure reported as range (got ${snap.trend})`);
}

/* ------------------------------------------------------------------ */
/* Scenario 5: multiple sweeps on the same series                       */
/* ------------------------------------------------------------------ */
function testMultipleSweeps(): void {
  console.log('\n[multiple sweeps] every confirmed sweep is recorded, setups do not stack');
  const rows: Row[] = [
    [2010, 2011, 2007, 2008],
    [2008, 2010, 2006, 2007],
    [2006, 2012, 2005, 2007],
    [2007, 2009, 2002, 2003],
    [2003, 2005, 2000, 2001],
    [2001, 2003, 1997, 1999],
    [1999, 2003, 1998, 2002],
    [2002, 2004, 1998, 1998],
    [1998, 2006, 1997, 2005],
    [2005, 2005, 1997, 1997],
    [1997, 1998, 1997, 1997],
    [1996, 1997, 1994, 1995],
    [1995, 1997, 1996, 1996],
    [1996, 1999, 1995, 1997],
    [1997, 1998, 1993, 1997], // SSL sweep
    [1997, 2000, 1996, 1999],
    [1999, 2004, 1998, 2003],
    [2003, 2008, 2002, 2004],
    [2004, 2010, 2003, 2009], // bullish CHoCH close
    [2009, 2014, 2008, 2013], // new swing high 2014
    [2013, 2014, 2008, 2009],
    [2009, 2010, 2004, 2005],
    [2005, 2006, 2002, 2003], // lower low
    [2003, 2004, 1999, 2000],
    [2000, 2003, 1998, 2001],
    [2001, 2006, 2000, 2005], // rally back above the higher low 2000
    [2005, 2018, 2004, 2017], // BSL sweep above 2014
    [2017, 2018, 2008, 2009], // closes back below -> BSL confirmed, then breaks below HL
    [2009, 2010, 1995, 1996], // close below the protected higher low -> bearish CHoCH
  ];
  const snap = run(series(rows));
  assert(snap.sweeps.length >= 2, `at least two sweeps recorded (got ${snap.sweeps.length})`);
  assert(snap.chochs.length >= 1, `at least one CHoCH recorded (got ${snap.chochs.length})`);
  assert(
    snap.invalidSetups.some((s) => s.reason === 'superseded'),
    'the first setup was closed when a new sweep arrived'
  );
}

/* ------------------------------------------------------------------ */
/* Scenario 6: no look-ahead / no repainting                            */
/* ------------------------------------------------------------------ */
function testNoRepaint(): void {
  console.log('\n[look-ahead] events never change when future candles arrive');
  const candles = series(bullishRows);
  const full = run(candles);
  for (let cut = 8; cut < candles.length; cut++) {
    const partial = run(candles.slice(0, cut));
    for (const event of partial.chochs) {
      const same = full.chochs.find((c) => c.chochIndex === event.chochIndex);
      assert(
        !!same &&
          same.direction === event.direction &&
          same.protectedLevel === event.protectedLevel &&
          same.chochClose === event.chochClose,
        `CHoCH at ${event.chochIndex} is identical with more data available`
      );
    }
    for (const sweep of partial.sweeps) {
      const same = full.sweeps.find((s) => s.sweepIndex === sweep.sweepIndex);
      assert(
        !!same && same.side === sweep.side && same.level === sweep.level,
        `sweep at ${sweep.sweepIndex} is identical with more data available`
      );
    }
  }
}

/* ------------------------------------------------------------------ */
/* Scenario 7: closed candles only - a live candle cannot trigger events */
/* ------------------------------------------------------------------ */
function testLiveCandleIgnored(): void {
  console.log('\n[live candle] an unfinished candle never confirms anything');
  const candles = series(bullishRows);
  const detector = new ChoCHDetector(DEFAULT_CONFIG);
  for (const candle of candles.slice(0, 18)) detector.update(candle);
  const before = detector.getSnapshot();
  detector.update({ ...candles[18], closed: false });
  const after = detector.getSnapshot();
  assert(before.chochs.length === 0, 'no CHoCH before the final closed candle');
  assert(after.chochs.length === 0, 'a live candle does not create a CHoCH');
  detector.update(candles[18]);
  assert(detector.getSnapshot().chochs.length === 1, 'the closed candle confirms the CHoCH');
}

/* ------------------------------------------------------------------ */
/* Scenario 8: setup expiry                                            */
/* ------------------------------------------------------------------ */
function testExpiry(): void {
  console.log('\n[expiry] a setup that never breaks is invalidated');
  const rows = bullishRows.slice(0, 15);
  for (let i = 0; i < 25; i++) {
    rows.push([1997, 1999, 1996, 1998]);
  }
  const snap = run(series(rows));
  assert(
    snap.invalidSetups.some((s) => s.reason === 'expired'),
    `an expired setup is recorded (got ${snap.invalidSetups.map((s) => s.reason).join(', ')})`
  );
  assert(snap.chochs.length === 0, 'no CHoCH after expiry');
}

/* ------------------------------------------------------------------ */
/* Scenario 9: BOS continuation must be rejected                        */
/* ------------------------------------------------------------------ */
function testBosContinuation(): void {
  console.log('\n[BOS] breaking a higher high is a BOS, not a CHoCH');
  // structure: higher high 2012 -> higher low 2000 -> higher high 2016 -> higher low 2005
  // the SSL sweep then the close above 2016 is a BOS continuation, never a CHoCH
  const rows: Row[] = [
    [2010, 2011, 2007, 2008],
    [2008, 2010, 2006, 2007],
    [2006, 2012, 2005, 2007], // swing high 2012
    [2007, 2009, 2004, 2005],
    [2005, 2005, 2000, 2001],
    [2001, 2004, 2000, 2003], // swing low 2000
    [2003, 2016, 2002, 2015], // swing high 2016 (HH)
    [2015, 2016, 2004, 2005],
    [2005, 2005, 2002, 2003],
    [2003, 2003, 2001, 2002], // swing low 2001
    [2002, 2002, 1999, 2000], // SSL sweep of 2001
    [2000, 2001, 1999, 2000],
    [2000, 2017, 1999, 2016], // closes above 2016 -> BOS, not CHoCH
  ];
  const snap = run(series(rows));
  assert(snap.chochs.length === 0, `no CHoCH for a BOS continuation (got ${snap.chochs.length})`);
  assert(
    snap.invalidSetups.some((s) => s.reason === 'bos_continuation'),
    `the setup is rejected as BOS continuation (got ${snap.invalidSetups.map((s) => s.reason).join(', ')})`
  );
}

/* ------------------------------------------------------------------ */
/* Scenario 10: missing / empty data must not crash                     */
/* ------------------------------------------------------------------ */
function testMissingData(): void {
  console.log('\n[missing data] empty and partial series are handled safely');
  const empty = run([]);
  assert(empty.chochs.length === 0, 'no CHoCH from an empty series');
  assert(empty.status === 'WAITING FOR LIQUIDITY', 'empty series reports the waiting status');
  const partial = run(series(bullishRows.slice(0, 5)));
  assert(partial.chochs.length === 0, 'no CHoCH from an insufficient series');
  assert(partial.trend === 'range', 'insufficient structure is reported as a range');
}


/* ------------------------------------------------------------------ */
/* Scenario 11: consecutive sweeps on the same side                     */
/* ------------------------------------------------------------------ */
function testConsecutiveSameSideSweeps(): void {
  console.log('\n[consecutive sweeps] same side sweeps refresh the setup, opposite side supersedes');
  const detector = new ChoCHDetector(DEFAULT_CONFIG);
  const candles = series(bullishRows);
  for (const candle of candles) detector.update(candle);
  const afterFirst = detector.getSnapshot();
  assert(afterFirst.chochs.length === 1, 'the first CHoCH is confirmed');

  // a second SSL sweep below the same area must not cancel the confirmed setup
  const more = series([
    [2009, 2014, 2008, 2013],
    [2013, 2014, 2008, 2009],
    [2009, 2010, 2004, 2005],
    [2005, 2006, 2002, 2003],
    [2003, 2004, 1999, 2000],
    [2000, 2003, 1998, 2001],
    [2001, 2006, 2000, 2005],
  ]);
  const base = candles[candles.length - 1].time;
  const shifted = more.map((candle, index) => ({ ...candle, time: base + (index + 1) * 300 }));
  for (const candle of shifted) detector.update(candle);
  const after = detector.getSnapshot();
  assert(
    after.chochs.length === 1,
    `the confirmed CHoCH is not withdrawn by a later sweep (got ${after.chochs.length})`
  );
  assert(
    after.chochs[0]?.protectedLevel === 2006,
    'the confirmed CHoCH keeps its protected level'
  );
  assert(
    after.sweeps.length >= 1,
    `sweeps are still recorded (got ${after.sweeps.length})`
  );
  assert(
    !after.invalidSetups.some((s) => s.reason === 'superseded' && s.index < 18),
    'the confirmed setup was not marked as superseded'
  );
}

/* ------------------------------------------------------------------ */
/* Scenario 12: multiple swing highs and lows around the sweep          */
/* ------------------------------------------------------------------ */
function testMultipleSwingLevels(): void {
  console.log('\n[multiple swings] every swing at the same price is consumed together');
  const rows: Row[] = [
    [2010, 2011, 2007, 2008],
    [2008, 2010, 2006, 2007],
    [2006, 2012, 2005, 2007],
    [2007, 2009, 2002, 2003],
    [2003, 2005, 2000, 2001],
    [2001, 2003, 1997, 1999],
    [1999, 2003, 1998, 2002],
    [2002, 2004, 1998, 1998],
    [1998, 2006, 1997, 2005],
    [2005, 2005, 1997, 1997],
    [1997, 1998, 1997, 1997],
    [1996, 1997, 1994, 1995],
    [1995, 1997, 1996, 1996],
    [1996, 1999, 1995, 1997],
    [1997, 1998, 1993, 1997],
    [1997, 2000, 1996, 1999],
    [1999, 2004, 1998, 2003],
    [2003, 2008, 2002, 2004],
    [2004, 2010, 2003, 2009],
  ];
  const snap = run(series(rows));
  assert(snap.sweeps.length >= 1, 'the sweep is detected');
  const swept = snap.swings.filter((s) => s.swept);
  assert(swept.length >= 2, `at least two swings were consumed (got ${swept.length})`);
  const sweptPrices = new Set(swept.map((swing) => swing.price));
  const sameLevel = snap.swings.filter((swing) => sweptPrices.has(swing.price));
  assert(
    sameLevel.length >= 2,
    'at least two swings share a swept price'
  );
  assert(
    new Set(swept.map((swing) => swing.price)).size < sameLevel.length,
    'the swept prices contain duplicates that were consumed together'
  );
  assert(
    sameLevel.every((swing) => swing.swept),
    'every swing sharing a swept price is consumed together'
  );
}

/* ------------------------------------------------------------------ */
/* Scenario 13: weak / shallow structural break is rejected              */
/* ------------------------------------------------------------------ */
function testWeakStructure(): void {
  console.log('\n[weak structure] a shallow leg below the protected swing is rejected');
  const rows: Row[] = [
    [2010, 2011, 2007, 2008],
    [2008, 2010, 2006, 2007],
    [2006, 2012, 2005, 2007],
    [2007, 2009, 2002, 2003],
    [2003, 2005, 2000, 2001],
    [2001, 2003, 1997, 1999],
    [1999, 2003, 1998, 2002],
    [2002, 2004, 1998, 1998],
    [1998, 2006, 1997, 2005],
    [2005, 2005, 1997, 1997],
    [1997, 1998, 1997, 1997],
    [1996, 1997, 1994, 1995],
    [1995, 1997, 1996, 1996],
    [1996, 1999, 1995, 1997],
    [1997, 1998, 1993, 1997],
    [1997, 2000, 1996, 1999],
    [1999, 2004, 1998, 2003],
    [2003, 2004, 2002, 2003],
    [2004, 2004, 2003, 2003],
  ];
  const snap = run(series(rows));
  assert(
    snap.chochs.length === 0,
    `no CHoCH when the structure is too weak (got ${snap.chochs.length})`
  );
  assert(
    snap.status !== 'BULLISH CHoCH CONFIRMED',
    `the weak setup is never confirmed (got ${snap.status})`
  );
  assert(
    !snap.invalidSetups.some((s) => s.reason === 'ambiguous_structure' && s.index > 14),
    'no ambiguous structure rejection is raised for the shallow leg'
  );
}

/* ------------------------------------------------------------------ */
/* Scenario 14: a false CHoCH candidate must never become a signal      */
/* ------------------------------------------------------------------ */
function testFalseChoCH(): void {
  console.log('\n[false CHoCH] a break back through the swept level invalidates the setup');
  const rows = bullishRows.slice(0, 17);
  rows.push([1999, 2000, 1985, 1986]);
  const snap = run(series(rows));
  assert(snap.chochs.length === 0, `no CHoCH after the structure failed (got ${snap.chochs.length})`);
  assert(
    snap.invalidSetups.some((s) => s.reason === 'structure_invalid'),
    `the setup is marked structurally invalid (got ${snap.invalidSetups.map((s) => s.reason).join(', ')})`
  );
}

/* ------------------------------------------------------------------ */
/* Scenario 15: trend continuation after a sweep is not a CHoCH         */
/* ------------------------------------------------------------------ */
function testTrendContinuation(): void {
  console.log('\n[continuation] a sweep inside an intact trend never produces a CHoCH');
  const rows: Row[] = [
    [2000, 2002, 1998, 2001],
    [2001, 2003, 1999, 2002],
    [2002, 2006, 2001, 2005], // swing high 2006
    [2005, 2006, 2002, 2003],
    [2003, 2005, 2000, 2001],
    [2001, 2003, 1999, 2002], // swing low 1999
    [2002, 2004, 2001, 2003],
    [2003, 2007, 2002, 2006], // swing high 2007 -> higher high
    [2006, 2007, 2003, 2004],
    [2004, 2005, 2002, 2003], // swing low 2002 -> higher low
    [2003, 2005, 2001, 2004], // sweeps 2002, closes back above
    [2004, 2008, 2003, 2007], // closes above 2007 -> BOS continuation
  ];
  const snap = run(series(rows));
  assert(snap.chochs.length === 0, `no CHoCH in a clean uptrend (got ${snap.chochs.length})`);
  assert(
    snap.status !== 'BULLISH CHoCH CONFIRMED' && snap.status !== 'BEARISH CHoCH CONFIRMED',
    `the continuation is never confirmed as a CHoCH (got ${snap.status})`
  );
  assert(
    snap.chochs.length === 0,
    `the continuation never produces a CHoCH (got ${snap.chochs.length})`
  );
}

/* ------------------------------------------------------------------ */
/* Scenario 16: historical replay is deterministic                       */
/* ------------------------------------------------------------------ */
function testHistoricalReplay(): void {
  console.log('\n[replay] replaying the same history twice produces identical events');
  const candles = series(bullishRows);
  const a = run(candles);
  const b = run(candles);
  assert(a.chochs.length === b.chochs.length, 'the CHoCH count is stable');
  assert(
    a.chochs.every((event, index) => event.id === b.chochs[index].id),
    'event ids are deterministic across replays'
  );
  assert(
    a.invalidSetups.length === b.invalidSetups.length,
    'the invalidation count is stable'
  );
}

/* ------------------------------------------------------------------ */
/* Scenario 17: the protected swing is excluded from liquidity scanning */
/* ------------------------------------------------------------------ */
function testProtectedSwingExcluded(): void {
  console.log('\n[protected swing] the protected swing is structure, not liquidity');
  const candles = series(bullishRows);
  const detector = new ChoCHDetector(DEFAULT_CONFIG);
  for (const candle of candles) detector.update(candle);
  const snap = detector.getSnapshot();
  const protectedSwings = snap.swings.filter((s) => s.protected);
  assert(protectedSwings.length >= 1, 'the protected swing is marked');
  assert(
    protectedSwings.every((s) => !s.swept),
    'the protected swing was never consumed as liquidity'
  );
}

/* ------------------------------------------------------------------ */
/* Scenario 18: multi timeframe conflict is a warning, not a signal     */
/* ------------------------------------------------------------------ */
function testMtfConflict(): void {
  console.log('\n[MTF] a lower timeframe CHoCH against the higher timeframe is a warning');
  const bullishSnapshot = run(series(bullishRows));
  const bearishSnapshot = run(series(bearishRows));
  const state = buildMtfState({
    '4H': withTrend(bearishSnapshot, 'bearish'),
    '1H': withTrend(bearishSnapshot, 'bearish'),
    '15m': withTrend(bullishSnapshot, 'bullish'),
    '5m': withTrend(bullishSnapshot, 'bullish'),
  });
  const evaluation = evaluateSignal('bullish', state, '5m');
  assert(evaluation.conflict === true, 'the bullish 5m CHoCH conflicts with the bearish 4H');
  assert(evaluation.warnings.length > 0, 'a warning is produced');
  assert(evaluation.against === '4H', 'the highest timeframe is used for the comparison');

  const aligned = evaluateSignal('bearish', state, '5m');
  assert(aligned.conflict === false, 'a bearish 5m CHoCH agrees with the bearish 4H');
}

/* ------------------------------------------------------------------ */
/* Scenario 19: instrument class gates confirmed XAU/USD signals         */
/* ------------------------------------------------------------------ */
function testSignalEligibility(): void {
  console.log('\n[eligibility] only spot XAU/USD feeds may issue confirmed signals');
  assert(isSignalEligible(null) === false, 'no feed is never eligible');
  assert(
    isSignalEligible({
      ...TWELVE_FEED,
      id: 'x',
      provider: 'x',
      label: 'x',
      instrument: 'x',
      instrumentClass: 'spot_xauusd',
      description: 'x',
      status: 'live',
      updatedAt: null,
      delayed: false,
      signalEligible: true,
    }) === true,
    'a spot XAU/USD feed is eligible'
  );
  assert(
    isSignalEligible({
      ...YAHOO_FEED,
      id: 'x',
      provider: 'x',
      label: 'x',
      instrument: 'x',
      instrumentClass: 'futures_gold',
      description: 'x',
      status: 'live',
      updatedAt: null,
      delayed: false,
      signalEligible: true,
    }) === false,
    'a futures feed is never eligible even when mislabelled'
  );
  assert(
    isSignalEligible({
      ...OKX_FEED,
      id: 'x',
      provider: 'x',
      label: 'x',
      instrument: 'x',
      instrumentClass: 'tokenized_gold',
      description: 'x',
      status: 'live',
      updatedAt: null,
      delayed: false,
      signalEligible: false,
    }) === false,
    'a tokenized gold feed is never eligible'
  );
}

/* ------------------------------------------------------------------ */
/* Scenario 20: candle resampling aggregates the higher timeframe bar   */
/* ------------------------------------------------------------------ */
function testResample(): void {
  console.log('\n[data] hourly candles aggregate into a correct 4H bar');
  const hourly: Candle[] = [];
  const base = Math.floor(1700000000 / 14400) * 14400;
  for (let i = 0; i < 8; i++) {
    hourly.push({
      time: base + i * 3600,
      open: 100 + i,
      high: 110 + i,
      low: 90 + i,
      close: 105 + i,
      volume: 10,
      closed: true,
    });
  }
  const fourHour = resample(hourly, 14400);
  assert(fourHour.length === 2, 'eight hourly candles become two 4H candles');
  assert(fourHour[0].open === 100, 'the 4H open is the first hourly open');
  assert(fourHour[0].high === 113, 'the 4H high is the highest hourly high');
  assert(fourHour[0].low === 90, 'the 4H low is the lowest hourly low');
  assert(fourHour[0].close === 108, 'the 4H close is the last hourly close');
  assert(fourHour[0].volume === 40, 'the 4H volume is the sum of the hourly volumes');
  assert(
    fourHour.every((candle) => candle.time % 14400 === 0),
    'every 4H candle is aligned to the 4H boundary'
  );
}

/* ------------------------------------------------------------------ */
/* Scenario 21: a higher timeframe is never overruled by a lower one   */
/* ------------------------------------------------------------------ */
function testHigherTimeframeWins(): void {
  console.log('\n[MTF] the highest timeframe always decides');
  const bullishSnapshot = run(series(bullishRows));
  const bearishSnapshot = run(series(bearishRows));
  const state = buildMtfState({
    '4H': withTrend(bullishSnapshot, 'bullish'),
    '1H': withTrend(bullishSnapshot, 'bullish'),
    '15m': withTrend(bearishSnapshot, 'bearish'),
    '5m': withTrend(bearishSnapshot, 'bearish'),
  });
  const evaluation = evaluateSignal('bearish', state, '5m');
  assert(evaluation.against === '4H', 'the 4H frame is the reference');
  assert(evaluation.conflict === true, 'the bearish 5m CHoCH conflicts with the bullish 4H');
  assert(
    evaluation.warnings.some((warning) => warning.includes('1H')),
    'the disagreeing 1H frame is reported as a warning'
  );
  assert(
    !evaluation.warnings.some((warning) => warning.startsWith('5m')),
    'the execution timeframe never warns about itself'
  );

  const noData = evaluateSignal('bullish', buildMtfState({}), '5m');
  assert(noData.against === null, 'without higher frames there is no reference frame');
  assert(noData.warnings.length > 0, 'the missing higher timeframe is reported');
  assert(noData.conflict === false, 'missing data is not treated as a conflict');
}

/* ------------------------------------------------------------------ */
/* Scenario 22: a confirmed CHoCH never notifies twice                   */
/* ------------------------------------------------------------------ */
function testNoRepeatedNotifications(): void {
  console.log('\n[notifications] the same event never notifies twice');
  const gate = new SignalGate();
  assert(gate.consume('event-1') === true, 'the first occurrence is handled');
  assert(gate.consume('event-1') === false, 'a repeated occurrence is ignored');
  assert(gate.consume('event-1') === false, 'a third occurrence is still ignored');
  assert(gate.consume('event-2') === true, 'a different event is handled');
  assert(gate.size === 2, 'the gate remembers two distinct events');

  gate.mark('event-3');
  assert(gate.isNew('event-3') === false, 'a marked event is not new');
  assert(gate.consume('event-3') === false, 'a marked event is not handled again');

  gate.markAll(['a', 'b', 'c']);
  assert(gate.size === 6, 'markAll adds every id');
  gate.clear();
  assert(gate.size === 0, 'clear resets the gate');
  assert(gate.consume('event-1') === true, 'after a clear the event is new again');
}

/* ------------------------------------------------------------------ */
/* Scenario 23: replaying the same history produces the same signal list */
/* ------------------------------------------------------------------ */
function testSignalListIsStable(): void {
  console.log('\n[signals] replaying the history produces a stable signal list');
  const events = [
    { id: 'a', direction: 'bullish' as const },
    { id: 'b', direction: 'bearish' as const },
    { id: 'c', direction: 'bullish' as const },
  ];
  const first = mergeSignals([], events);
  const second = mergeSignals(first, events);
  assert(first.length === 3, 'all three events are stored');
  assert(second.length === 3, 'the replay does not duplicate the events');
  assert(
    second.every((item, index) => item.id === first[index].id),
    'the order is stable across replays'
  );

  const newest = mergeSignals(first, [{ id: 'd', direction: 'bearish' as const }]);
  assert(newest[0].id === 'd', 'the newest event comes first');
  assert(newest.length === 4, 'the existing events are kept');

  const capped = mergeSignals([], events, 2);
  assert(capped.length === 2, 'the list is capped at the given limit');
}

/* ------------------------------------------------------------------ */
/* Scenario 24: signal ids are unique per series                        */
/* ------------------------------------------------------------------ */
function testSignalIdUniqueness(): void {
  console.log('\n[signals] two timeframes never share a signal id');
  const event = {
    time: 1700000100,
    direction: 'bullish' as const,
    chochClose: 2005,
    protectedLevel: 2000,
  };
  const a = signalId('5m|feed-a', event);
  const b = signalId('15m|feed-a', event);
  assert(a !== b, 'the same event on two timeframes has two ids');
  assert(a === signalId('5m|feed-a', event), 'the same event keeps a stable id');
  assert(
    signalId('5m|feed-a', { ...event, chochClose: 2006 }) !== a,
    'a different confirming close is a different signal'
  );
  assert(
    signalId('5m|feed-b', event) !== a,
    'a different feed is a different signal'
  );
  assert(
    signalId('5m|feed-a', { ...event, time: event.time + 300 }) !== a,
    'a different confirming candle is a different signal'
  );
}

function testFeedStatus(): void {
  console.log('\n[feed] the feed status reflects freshness, not provider faults');
  // A fixed Wednesday, so the weekend rule does not influence the result.
  const wednesday = new Date('2024-01-03T12:00:00Z');
  const now = wednesday.getTime();
  const fiveMinutes = 300;

  const live = classifyFeedStatus(now - fiveMinutes * 1000 * 0.5, fiveMinutes, now, wednesday);
  assert(live.status === 'live', 'a bar that just closed is live');
  assert(!live.delayed, 'a live feed is not delayed');
  assert(!live.marketClosed, 'a live feed is not closed');

  const delayed = classifyFeedStatus(now - fiveMinutes * 1000 * 3, fiveMinutes, now, wednesday);
  assert(delayed.status === 'delayed', 'a few stale bars are delayed');
  assert(delayed.delayed, 'a delayed feed reports delayed');
  assert(!delayed.marketClosed, 'a delayed feed is not closed');

  const stale = classifyFeedStatus(now - 48 * 60 * 60 * 1000, fiveMinutes, now, wednesday);
  assert(stale.status === 'closed', 'a day without a new bar while open is closed');
  assert(stale.delayed, 'a stale feed is reported as delayed');
  assert(!stale.marketClosed, 'a stale provider feed is not a closed market');

  const saturday = new Date('2024-01-06T12:00:00Z');
  const weekend = classifyFeedStatus(
    saturday.getTime() - 60 * 60 * 1000,
    fiveMinutes,
    saturday.getTime(),
    saturday
  );
  assert(weekend.status === 'closed', 'an old bar on a Saturday is a closed market');
  assert(!weekend.delayed, 'a closed market is not reported as delayed');
  assert(weekend.marketClosed, 'a closed market reports marketClosed');

  const sundayNight = new Date('2024-01-07T23:00:00Z');
  assert(!isWeekendClosed(sundayNight), 'the market reopens on Sunday evening');
  const monday = new Date('2024-01-08T12:00:00Z');
  assert(!isWeekendClosed(monday), 'Monday is a trading day');
  assert(isWeekendClosed(saturday), 'Saturday is closed');

  const missing = classifyFeedStatus(null, fiveMinutes, now, wednesday);
  assert(missing.status === 'unavailable', 'a feed without data is unavailable');
  assert(!missing.marketClosed, 'an unavailable feed is not closed');
}

function testQuoteFallback(): void {
  console.log('\n[quote] a candle close can stand in for a missing live quote');
  const candles: Candle[] = [
    { time: 1700000000, open: 100, high: 101, low: 99, close: 100, closed: true },
    { time: 1700000300, open: 100, high: 103, low: 99.5, close: 102, closed: true },
    { time: 1700000600, open: 102, high: 104, low: 101, close: 103, closed: false },
  ];
  const quote = quoteFromSeries({
    candles,
    feed: YAHOO_FEED,
    lastClosedTime: 1700000300,
    lastUpdate: 1700000600,
  });
  assert(quote !== null, 'a fallback quote is produced');
  assert(quote?.price === 102, 'the fallback price is the last closed close');
  assert(quote?.bid === null, 'the fallback quote has no bid');
  assert(quote?.ask === null, 'the fallback quote has no ask');
  assert(
    !!quote?.source.includes('candle close'),
    'the fallback quote says it came from a candle close'
  );
  assert(
    quote !== null &&
      quote.changePercent !== null &&
      Math.abs(quote.changePercent - 2) < 1e-9,
    'the fallback change is measured against the previous close'
  );
  assert(
    quoteFromSeries({
      candles: [],
      feed: YAHOO_FEED,
      lastClosedTime: 0,
      lastUpdate: 0,
    }) === null,
    'an empty series produces no fallback quote'
  );
}

function testTrendWindows(): void {
  console.log('\n[trend] three confirmed swings are compared, not just two');
  const swing = (index: number, type: 'high' | 'low', price: number) => ({
    id: `s${index}`,
    type,
    index,
    confirmedIndex: index,
    price,
    time: index,
    swept: false,
  });

  const swings = [
    swing(1, 'high', 110),
    swing(2, 'low', 90),
    swing(3, 'high', 108),
    swing(4, 'low', 95),
    swing(5, 'high', 118),
    swing(6, 'low', 104),
  ];
  const trend = computeTrend(swings, swings.length - 1, 0.001);
  assert(
    trend === 'bullish',
    'a market whose last three highs and lows both rise is bullish'
  );

  const down = [
    swing(1, 'high', 90),
    swing(2, 'low', 110),
    swing(3, 'high', 95),
    swing(4, 'low', 105),
    swing(5, 'high', 82),
    swing(6, 'low', 96),
  ];
  assert(
    computeTrend(down, down.length - 1, 0.001) === 'bearish',
    'the mirrored structure is bearish'
  );

  const flat = [swing(1, 'high', 110), swing(2, 'low', 90)];
  assert(
    computeTrend(flat, 2, 0.001) === 'range',
    'a flat two-swing window is a range'
  );

  assert(
    computeTrend([swing(1, 'high', 110)], 1, 0.001) === 'range',
    'a single swing is not enough to call a trend'
  );
}

function runAll(): void {
  testBullish();
  testBearish();
  testWickOnlyBreak();
  testSideways();
  testMultipleSweeps();
  testNoRepaint();
  testLiveCandleIgnored();
  testExpiry();
  testBosContinuation();
  testMissingData();
  testConsecutiveSameSideSweeps();
  testMultipleSwingLevels();
  testWeakStructure();
  testFalseChoCH();
  testTrendContinuation();
  testHistoricalReplay();
  testProtectedSwingExcluded();
  testMtfConflict();
  testSignalEligibility();
  testResample();
  testHigherTimeframeWins();
  testNoRepeatedNotifications();
  testSignalListIsStable();
  testSignalIdUniqueness();
  testFeedStatus();
  testQuoteFallback();
  testTrendWindows();
  console.log(`\n${checks - failures}/${checks} checks passed`);
  if (failures > 0) process.exit(1);
}

runAll();
