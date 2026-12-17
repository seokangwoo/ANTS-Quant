import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDynamicRegression,
  DEFAULT_REGRESSION_CONFIG,
  evalSegmentAt,
  type OHLCVBar,
  type RegressionSegment,
} from './regressionEngine';
import {DEFAULT_BACKTEST_CONFIG, runSlopeBacktest} from './backtestEngine';
import {
  buildValuationPercentileLookup,
  calcBandSignedPosition,
  computeSegmentValuationDetail,
  computeValuationBands,
  parseCustomMultiples,
  trimBarsToAnnualHistory,
  type FundamentalsPayload,
} from './valuationBandEngine';
import {getDefaultSortDirection, sortSegments} from './segmentSort';
import {
  BATCH_INTER_CHUNK_DELAY_MS,
  BATCH_MAX_RETRIES,
  BATCH_RETRY_DELAY_MS,
  buildScannedRow,
  calcEpsGrowth,
  chunkItems,
  computeRegOverlayPercentile,
  computeScannerValuationStats,
  DEFAULT_SCAN_CHUNK_SIZE,
  fetchWithRetry,
  filterMarketCandidates,
  formatSnapshotTimestamp,
  getDefaultScannerSortAsc,
  isDefaultScannerParams,
  normalizeKrMarketItems,
  normalizeSnapshotScannedRows,
  normalizeUsMarketItems,
  runChunksWithConcurrency,
  sortCandidateRows,
  sortScannedRows,
  type FilterableMarketItem,
  type MarketCandidate,
  type ScannedRow,
  type SortablePreviewLike,
  type SortableScannedLike,
} from './scannerUtils';
import {parseOHLCVCsv} from './csvParser';
import {
  buildAnalysisContextJson,
  buildAnalysisContextMarkdown,
} from './contextExporter';
import {formatSignedBandPos, formatUsdScale} from './formatters';
import {
  APP_THEMES,
  getAppThemeSpec,
  isValidAppTheme,
  THEME_ORDER,
} from './themes';
import {
  computeEpsGrowthFields,
  empiricalMidRankPercentile,
  extractEpsPairFromAnnualEntries,
  extractUsEpsPair,
  fetchYahooSummaryForEps,
  handleApiRequest,
  normalizeSymbolInput,
  parseKoreanNumber,
  resetYahooAuthCache,
  toYahooTicker,
} from '../api/marketApi';
import {onRequest as pagesOnRequest} from '../../functions/api/[[path]]';
import workerEntry from '../../worker';

function makeSyntheticTrendBars(count: number): OHLCVBar[] {
  const bars: OHLCVBar[] = [];
  const startMs = Date.UTC(2024, 0, 2);
  let price = 50000;
  for (let i = 0; i < count; i++) {
    const t = Math.floor((startMs + i * 86400 * 1000) / 1000);
    const d = new Date(t * 1000).toISOString().slice(0, 10);
    const wave = Math.sin(i / 8) * 1400 + Math.cos(i / 17) * 900;
    const open = price;
    const close = Math.max(10000, 50000 + i * 180 + wave);
    const high = Math.max(open, close) + 450;
    const low = Math.min(open, close) - 420;
    const volume = i === 65 ? 90_000_000 : 12_000_000 + (i % 7) * 800_000;
    bars.push({time: t, dateLabel: d, open, high, low, close, volume});
    price = close;
  }
  return bars;
}

test('OLS exact linear ramp yields R^2 = 1 and slope matching step increment', () => {
  const bars: OHLCVBar[] = [];
  const startMs = Date.UTC(2025, 0, 1);
  for (let i = 0; i < 45; i++) {
    const c = 1000 + i * 25;
    const t = Math.floor((startMs + i * 86400 * 1000) / 1000);
    bars.push({
      time: t,
      dateLabel: new Date(t * 1000).toISOString().slice(0, 10),
      open: c,
      high: c,
      low: c,
      close: c,
      volume: 1000,
    });
  }
  const res = computeDynamicRegression(bars, {
    ...DEFAULT_REGRESSION_CONFIG,
    baseWindow: 20,
    minWindow: 10,
    maxWindow: 40,
  });
  assert.ok(res.segments.length >= 1);
  const seg = res.segments[0];
  assert.ok(Math.abs(seg.rSquared - 1) < 1e-6);
  assert.ok(Math.abs(seg.slope - 25) < 1e-6);
  assert.equal(seg.bornOutCount, 0);

  // With tiny symmetric wiggle strictly within ±2σ, remains a single active segment
  const quietBars = bars.map((b, idx) => {
    const wiggle = idx % 2 === 0 ? 1 : -1;
    const c = b.close + wiggle;
    return {...b, open: c, high: c + 0.2, low: c - 0.2, close: c};
  });
  const quietRes = computeDynamicRegression(quietBars, {
    ...DEFAULT_REGRESSION_CONFIG,
    baseWindow: 20,
    minWindow: 10,
    maxWindow: 40,
  });
  assert.equal(quietRes.segments.length, 1);
  assert.ok(quietRes.segments[0].rSquared > 0.9999);
});

test('Dynamic window I(t) contracts on RVOL/ATR spike and expands in expand mode', () => {
  const bars = makeSyntheticTrendBars(90);
  const contractRes = computeDynamicRegression(bars, {
    ...DEFAULT_REGRESSION_CONFIG,
    adaptationDirection: 'contract',
  });
  const expandRes = computeDynamicRegression(bars, {
    ...DEFAULT_REGRESSION_CONFIG,
    adaptationDirection: 'expand',
  });
  // Bar 65 has an intentional 7x volume spike
  assert.ok(contractRes.barMetrics[65].rvol > 2.0);
  assert.ok(contractRes.barMetrics[65].dynamicWindow < DEFAULT_REGRESSION_CONFIG.baseWindow);
  assert.ok(expandRes.barMetrics[65].dynamicWindow > DEFAULT_REGRESSION_CONFIG.baseWindow);
});

test('Zero born-out invariant & causal anchorSlope preservation on counter_trend', () => {
  const bars = makeSyntheticTrendBars(180);
  const bothRes = computeDynamicRegression(bars, {
    ...DEFAULT_REGRESSION_CONFIG,
    breakRule: 'both',
    anchorMode: 'swing',
  });
  const ctRes = computeDynamicRegression(bars, {
    ...DEFAULT_REGRESSION_CONFIG,
    breakRule: 'counter_trend',
    anchorMode: 'swing',
  });

  for (const seg of [...bothRes.segments, ...ctRes.segments]) {
    assert.equal(seg.bornOutCount, 0, `Segment #${seg.id} must have bornOutCount === 0`);
    const ev = evalSegmentAt(seg, seg.anchorIdx);
    assert.ok(
      bars[seg.anchorIdx].close <= ev.upper + 1e-6 &&
        bars[seg.anchorIdx].close >= ev.lower - 1e-6,
    );
  }
  // Counter-trend typically extends segments longer so count <= both
  assert.ok(ctRes.segments.length <= bothRes.segments.length);
});

test('Backtest uses frozen anchorSlope, supports long_only vs long_short & cash yield', () => {
  const bars = makeSyntheticTrendBars(160);
  const reg = computeDynamicRegression(bars, DEFAULT_REGRESSION_CONFIG);
  const ls = runSlopeBacktest(bars, reg.segments, {
    ...DEFAULT_BACKTEST_CONFIG,
    positionMode: 'long_short',
    executionTiming: 'anchor_close',
  });
  const lo = runSlopeBacktest(bars, reg.segments, {
    ...DEFAULT_BACKTEST_CONFIG,
    positionMode: 'long_only',
    executionTiming: 'next_open',
    cashAnnualYieldPct: 3.0,
  });

  assert.equal(ls.equityCurve.length, bars.length);
  assert.equal(lo.summary.shortTrades, 0);
  assert.ok(ls.trades.length >= 1);
  // Every trade entrySlope must equal its entry segment's anchorSlope
  for (const tr of ls.trades) {
    const seg = reg.segments.find((s) => s.id === tr.entrySegmentId);
    assert.ok(seg);
    assert.equal(tr.entrySlope, seg.anchorSlope);
  }
});

test('Valuation band handles deficit EPS without bridging positive values and emits WhitespaceData', () => {
  const bars: OHLCVBar[] = [];
  const startMs = Date.UTC(2024, 0, 2);
  for (let i = 0; i < 60; i++) {
    const t = Math.floor((startMs + i * 86400 * 1000) / 1000);
    bars.push({
      time: t,
      dateLabel: new Date(t * 1000).toISOString().slice(0, 10),
      open: 100,
      high: 105,
      low: 95,
      close: 100 + i * 0.5,
      volume: 10000,
    });
  }

  const fundamentals: FundamentalsPayload = {
    symbol: 'TEST',
    market: 'KR',
    name: '테스트종목',
    currency: 'KRW',
    isEtfOrIndex: false,
    currentSnapshot: {
      price: 130,
      per: null,
      eps: -5,
      forwardPer: 20,
      forwardEps: 6.5,
      pbr: 1.5,
      bps: 86,
      dividendYield: 0,
      dps: 0,
      targetPrice: 160,
      recommMean: 4.0,
    },
    officialMultiples: {per: [10, 15, 20, 25], pbr: [0.8, 1.2, 1.6, 2.0]},
    monthlySeries: [
      {
        date: '2024-01-02',
        timestamp: bars[0].time,
        isFuture: false,
        price: 100,
        impliedEps: -10, // Deficit
        impliedBps: 80,
      },
      {
        date: '2024-03-01',
        timestamp: bars[59].time,
        isFuture: false,
        price: 130,
        impliedEps: 10,
        impliedBps: 90,
      },
      {
        date: '2027-12-31',
        timestamp: Math.floor(Date.UTC(2027, 11, 31) / 1000),
        isFuture: true,
        price: null,
        impliedEps: 12,
        impliedBps: 105,
      },
    ],
    annual: [],
    quarterly: [],
  };

  const perRes = computeValuationBands(bars, fundamentals, {
    indicator: 'PER',
    alignMode: 'naver_monthly',
    multipleMethod: 'naver_default',
    customMultiplesInput: '',
    extendConsensus: true,
  });

  assert.equal(perRes.summary.hasDeficitBars, true);
  // First point has impliedEps <= 0 -> band value must be undefined (WhitespaceData)
  assert.equal(perRes.bandLines[0].historicalPoints[0].value, undefined);
  // Midpoint near deficit should not bridge smoothly above zero where anchor is negative
  assert.equal(perRes.bandLines[0].historicalPoints[10].value, undefined);
  // Future consensus extends out
  assert.ok(perRes.bandLines[0].futurePoints.length > 2);

  // PBR remains positive across all bars & supports 0.5-sigma bands centered on historical mean
  const pbrSigmaRes = computeValuationBands(bars, fundamentals, {
    indicator: 'PBR',
    alignMode: 'naver_monthly',
    multipleMethod: 'mean_sigma',
    customMultiplesInput: '',
    extendConsensus: false,
  });
  assert.equal(pbrSigmaRes.summary.hasDeficitBars, false);
  assert.ok(typeof pbrSigmaRes.bandLines[0].historicalPoints[0].value === 'number');
  assert.ok(pbrSigmaRes.bandLines.some((b) => b.sigma === 0 && b.isCenter));
  assert.ok(pbrSigmaRes.bandLines.some((b) => b.sigma === 0.5));
  assert.ok(pbrSigmaRes.bandLines.some((b) => b.sigma === -0.5));

  const logSigmaRes = computeValuationBands(bars, fundamentals, {
    indicator: 'PBR',
    alignMode: 'naver_monthly',
    multipleMethod: 'log_sigma',
    customMultiplesInput: '',
    extendConsensus: false,
  });
  assert.equal(logSigmaRes.bandLines.length, 9);
  assert.deepEqual(
    logSigmaRes.bandLines.map((b) => b.sigma),
    [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2],
  );
  assert.deepEqual(parseCustomMultiples('30, 10, 20, 20, -5'), [10, 20, 30]);
});

test('Annual-basis bands span multi-year history, cut off stale pre-anchor bars, and respect extendConsensus', () => {
  const bars: OHLCVBar[] = [];
  // 2016..2026 monthly-spaced daily bars (~11 years)
  for (let yr = 2016; yr <= 2026; yr++) {
    for (let m = 1; m <= 12; m += 3) {
      const ymd = `${yr}-${String(m).padStart(2, '0')}-15`;
      const t = Math.floor(Date.parse(`${ymd}T00:00:00Z`) / 1000);
      const c = 100 + (yr - 2016) * 25 + m;
      bars.push({time: t, dateLabel: ymd, open: c, high: c, low: c, close: c, volume: 10000});
    }
  }

  // Annual anchors start at 2020-12-31 (so 2016..2019 are >370d prior -> WhitespaceData)
  const fundamentals: FundamentalsPayload = {
    symbol: 'ANNUALTEST',
    market: 'US',
    name: '연간테스트',
    currency: 'USD',
    isEtfOrIndex: false,
    currentSnapshot: {
      price: 360,
      per: null,
      eps: null,
      forwardPer: null,
      forwardEps: null,
      pbr: null,
      bps: null,
      dividendYield: null,
      dps: null,
      targetPrice: 400,
      recommMean: 4.5,
    },
    officialMultiples: {per: [], pbr: []},
    monthlySeries: [],
    annual: [
      {periodKey: '2020.12', date: '2020-12-31', isConsensus: false, revenue: 100, operatingIncome: 20, netIncome: 15, roe: 15, eps: 10, bps: 50, per: 20, pbr: 4, evEbitda: null, dividendYield: null, dps: null},
      {periodKey: '2022.12', date: '2022-12-31', isConsensus: false, revenue: 140, operatingIncome: 30, netIncome: 22, roe: 18, eps: 15, bps: 70, per: 17, pbr: 3.6, evEbitda: null, dividendYield: null, dps: null},
      {periodKey: '2024.12', date: '2024-12-31', isConsensus: false, revenue: 180, operatingIncome: 45, netIncome: 34, roe: 21, eps: 20, bps: 90, per: 15, pbr: 3.3, evEbitda: null, dividendYield: null, dps: null},
      {periodKey: '2025.12', date: '2025-12-31', isConsensus: false, revenue: 210, operatingIncome: 52, netIncome: 40, roe: 22, eps: 24, bps: 105, per: 14, pbr: 3.1, evEbitda: null, dividendYield: null, dps: null},
      {periodKey: '2027.12', date: '2027-12-31', isConsensus: true, revenue: 260, operatingIncome: 70, netIncome: 55, roe: 25, eps: 32, bps: 130, per: 11, pbr: 2.7, evEbitda: null, dividendYield: null, dps: null},
    ],
    quarterly: [],
  };

  const withCons = computeValuationBands(bars, fundamentals, {
    indicator: 'PER',
    alignMode: 'annual_linear',
    multipleMethod: 'mean_sigma',
    customMultiplesInput: '',
    extendConsensus: true,
  });

  // Bars from 2016..2019 (~16 bars) are pre-FY2020 and should be WhitespaceData (undefined)
  assert.equal(withCons.impliedSeries[0].value, undefined);
  assert.equal(withCons.bandLines[0].historicalPoints[0].value, undefined);
  // Bars in FY2020 (within 370d of 2020-12-31) resolve cleanly
  const idx2020 = bars.findIndex((b) => b.dateLabel.startsWith('2020-01'));
  assert.ok(typeof withCons.impliedSeries[idx2020].value === 'number');
  // Consensus extends into 2027
  assert.ok(withCons.bandLines[0].futurePoints.length > 5);
  // Forward metric falls back to 2027(E) EPS = 32 when snapshot.forwardEps is null
  assert.equal(withCons.summary.forwardMetric, 32);
  assert.equal(withCons.summary.latestMetric, 24);

  const noCons = computeValuationBands(bars, fundamentals, {
    indicator: 'PER',
    alignMode: 'annual_step',
    multipleMethod: 'mean_sigma',
    customMultiplesInput: '',
    extendConsensus: false,
  });
  assert.equal(noCons.bandLines[0].futurePoints.length, 0);
  // In annual_step, every bar within fiscal year 2025 has constant EPS = 24 (flat straight line)
  const idx2025a = bars.findIndex((b) => b.dateLabel === '2025-01-15');
  const idx2025b = bars.findIndex((b) => b.dateLabel === '2025-10-15');
  assert.equal(noCons.impliedSeries[idx2025a].baseMetric, 24);
  assert.equal(noCons.impliedSeries[idx2025b].baseMetric, 24);
  // In annual_step without consensus, 2026 bar holds 2025 realized EPS = 24
  assert.equal(noCons.summary.alignedMetric, 24);

  // Verify bar-index linear interpolation has zero weekend/calendar kinks
  const weekendBars: OHLCVBar[] = [
    // Thu, Fri, Mon (3 calendar days!), Tue
    {time: Date.UTC(2025, 0, 2) / 1000, dateLabel: '2025-01-02', open: 100, high: 100, low: 100, close: 100, volume: 1000},
    {time: Date.UTC(2025, 0, 3) / 1000, dateLabel: '2025-01-03', open: 100, high: 100, low: 100, close: 100, volume: 1000},
    {time: Date.UTC(2025, 0, 6) / 1000, dateLabel: '2025-01-06', open: 100, high: 100, low: 100, close: 100, volume: 1000},
    {time: Date.UTC(2025, 0, 7) / 1000, dateLabel: '2025-01-07', open: 100, high: 100, low: 100, close: 100, volume: 1000},
  ];
  const wkFund: FundamentalsPayload = {
    ...fundamentals,
    annual: [
      {periodKey: '2025.01.02', date: '2025-01-02', isConsensus: false, revenue: null, operatingIncome: null, netIncome: null, roe: null, eps: 10, bps: 50, per: null, pbr: null, evEbitda: null, dividendYield: null, dps: null},
      {periodKey: '2025.01.07', date: '2025-01-07', isConsensus: false, revenue: null, operatingIncome: null, netIncome: null, roe: null, eps: 40, bps: 80, per: null, pbr: null, evEbitda: null, dividendYield: null, dps: null},
    ],
  };
  const wkRes = computeValuationBands(weekendBars, wkFund, {
    indicator: 'PER',
    alignMode: 'annual_linear',
    multipleMethod: 'custom',
    customMultiplesInput: '10',
    extendConsensus: false,
  });
  const vals = wkRes.impliedSeries.map((p) => p.baseMetric as number);
  // Equal bar-index steps: 10, 20, 30, 40 (no 3x jump across weekend!)
  assert.ok(Math.abs(vals[1] - vals[0] - 10) < 1e-6);
  assert.ok(Math.abs(vals[2] - vals[1] - 10) < 1e-6);
  assert.ok(Math.abs(vals[3] - vals[2] - 10) < 1e-6);
});

test('Segment PER/PBR percentile lookup ranks realized history and computes anchor/end/avg modes', () => {
  const bars: OHLCVBar[] = [];
  const startMs = Date.UTC(2024, 0, 2);
  // 20 daily bars with rising close price 100..290 against constant EPS=10, BPS=50
  for (let i = 0; i < 20; i++) {
    const t = Math.floor((startMs + i * 86400 * 1000) / 1000);
    const c = 100 + i * 10;
    bars.push({
      time: t,
      dateLabel: new Date(t * 1000).toISOString().slice(0, 10),
      open: c,
      high: c,
      low: c,
      close: c,
      volume: 1000,
    });
  }
  const fund: FundamentalsPayload = {
    symbol: 'PCTTEST',
    market: 'KR',
    name: '분위테스트',
    currency: 'KRW',
    isEtfOrIndex: false,
    currentSnapshot: {
      price: 290,
      per: 29,
      eps: 10,
      forwardPer: null,
      forwardEps: null,
      pbr: 5.8,
      bps: 50,
      dividendYield: null,
      dps: null,
      targetPrice: null,
      recommMean: null,
    },
    officialMultiples: {per: [], pbr: []},
    monthlySeries: [],
    annual: [
      {periodKey: '2024.12', date: '2024-12-31', isConsensus: false, revenue: null, operatingIncome: null, netIncome: null, roe: null, eps: 10, bps: 50, per: null, pbr: null, evEbitda: null, dividendYield: null, dps: null},
    ],
    quarterly: [],
  };

  const lookup = buildValuationPercentileLookup(bars, fund);
  assert.equal(lookup.perSampleCount, 20);
  assert.equal(lookup.pbrSampleCount, 20);

  const endMode = computeSegmentValuationDetail(0, 19, bars, lookup, 'end');
  const anchorMode = computeSegmentValuationDetail(0, 19, bars, lookup, 'anchor');
  const avgMode = computeSegmentValuationDetail(0, 19, bars, lookup, 'avg');

  // Lowest multiple (bar 0: 10x) -> 0.5/20 = 2.5%; highest (bar 19: 29x) -> 19.5/20 = 97.5%
  assert.ok(Math.abs((anchorMode.selected.perPct ?? 0) - 2.5) < 1e-6);
  assert.ok(Math.abs((endMode.selected.perPct ?? 0) - 97.5) < 1e-6);
  assert.ok(Math.abs((avgMode.selected.perPct ?? 0) - 50.0) < 1e-6);
  assert.equal(endMode.selected.perMult, 29);
  assert.ok(Math.abs((endMode.selected.pbrMult ?? 0) - 5.8) < 1e-6);
});

test('CSV parser and context exporter handle valid OHLCV data cleanly', () => {
  const rows = ['Date,Open,High,Low,Close,Volume'];
  for (let i = 0; i < 25; i++) {
    const d = `2026-01-${String(i + 1).padStart(2, '0')}`;
    rows.push(`${d},${1000 + i},${1020 + i},${990 + i},${1010 + i},${100000 + i * 1000}`);
  }
  const parsed = parseOHLCVCsv(rows.join('\n'));
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.bars.length, 25);

  const reg = computeDynamicRegression(parsed.bars, {
    ...DEFAULT_REGRESSION_CONFIG,
    baseWindow: 15,
    minWindow: 8,
  });
  const bt = runSlopeBacktest(parsed.bars, reg.segments, DEFAULT_BACKTEST_CONFIG);
  const md = buildAnalysisContextMarkdown({
    name: '삼성전자',
    displayCode: '005930',
    currency: 'KRW',
    range: '1y',
    interval: '1d',
    bars: parsed.bars,
    regConfig: {...DEFAULT_REGRESSION_CONFIG, baseWindow: 15, minWindow: 8},
    regResult: reg,
    btConfig: DEFAULT_BACKTEST_CONFIG,
    btResult: bt,
    includeEngineSpec: true,
  });
  assert.ok(md.includes('# Quantitative Analysis 분석 컨텍스트 (삼성전자 · 005930)'));
  assert.ok(md.includes('## 6. 핵심 엔진 수식 명세'));

  const jsonStr = buildAnalysisContextJson({
    name: '삼성전자',
    displayCode: '005930',
    currency: 'KRW',
    range: '1y',
    interval: '1d',
    bars: parsed.bars,
    regConfig: {...DEFAULT_REGRESSION_CONFIG, baseWindow: 15, minWindow: 8},
    regResult: reg,
    btConfig: DEFAULT_BACKTEST_CONFIG,
    btResult: bt,
  });
  const jsonObj = JSON.parse(jsonStr);
  assert.equal(jsonObj.meta.displayCode, '005930');
});

test('sortSegments orders numeric, date-index, and touchType fields correctly', () => {
  const makeSeg = (
    id: number,
    drawStart: number,
    rSquared: number,
    slope: number,
    touchType: RegressionSegment['touchType'],
  ): RegressionSegment => ({
    id,
    drawStart,
    fitStart: drawStart,
    anchorIdx: drawStart + 10,
    fitEnd: drawStart + 12,
    endIdx: drawStart + 14,
    windowUsed: 15 + id,
    backwardBars: 10,
    overlapBars: 2,
    forwardBars: 5 - id,
    anchorSlope: slope * 1.1,
    slope,
    intercept: 100,
    stdDev: 2,
    rSquared,
    bandMultiplier: 2,
    touchType,
    touchPrice: null,
    rvolAtAnchor: 1,
    volRatioAtAnchor: 1,
    colorIndex: 0,
    bornOutCount: 0,
  });

  const segments = [
    makeSeg(1, 10, 0.45, -12, 'lower'),
    makeSeg(2, 30, 0.92, 35, 'upper'),
    makeSeg(3, 50, 0.71, 8, 'active'),
  ];

  assert.deepEqual(
    sortSegments(segments, 'id', 'desc').map((s) => s.id),
    [3, 2, 1],
  );
  assert.deepEqual(
    sortSegments(segments, 'rSquared', 'desc').map((s) => s.id),
    [2, 3, 1],
  );
  assert.deepEqual(
    sortSegments(segments, 'slope', 'asc').map((s) => s.id),
    [1, 3, 2],
  );
  assert.deepEqual(
    sortSegments(segments, 'touchType', 'asc').map((s) => s.id),
    [3, 2, 1],
  );
  assert.equal(getDefaultSortDirection('touchType'), 'asc');
  assert.equal(getDefaultSortDirection('rSquared'), 'desc');
});

test('computeRegOverlayPercentile and scanner sorting rank channel position and nullable percentiles', () => {
  // Synthetic bars where close oscillates around slope 10*i + 100, finishing right near upper band
  const bars: OHLCVBar[] = [];
  const startMs = Date.UTC(2025, 0, 2);
  for (let i = 0; i < 15; i++) {
    const t = Math.floor((startMs + i * 86400 * 1000) / 1000);
    const center = 100 + i * 10;
    const offset = i === 14 ? 8 : (i % 3 === 0 ? -4 : i % 3 === 1 ? 0 : 4);
    const c = center + offset;
    bars.push({
      time: t,
      dateLabel: new Date(t * 1000).toISOString().slice(0, 10),
      open: c,
      high: c + 1,
      low: c - 1,
      close: c,
      volume: 1000,
    });
  }
  const seg: RegressionSegment = {
    id: 1,
    drawStart: 0,
    fitStart: 0,
    anchorIdx: 5,
    fitEnd: 14,
    endIdx: 14,
    windowUsed: 15,
    backwardBars: 5,
    overlapBars: 0,
    forwardBars: 9,
    anchorSlope: 10,
    slope: 10,
    intercept: 100,
    stdDev: 4,
    rSquared: 0.98,
    bandMultiplier: 2, // upper = center + 8, lower = center - 8 -> bar 14 close = upper -> bandPosPct = 100%
    touchType: 'active',
    touchPrice: null,
    rvolAtAnchor: 1,
    volRatioAtAnchor: 1,
    colorIndex: 0,
    bornOutCount: 0,
  };

  const regPct = computeRegOverlayPercentile(bars, [seg]);
  assert.equal(regPct.sampleCount, 15);
  assert.ok(Math.abs((regPct.bandPosPct ?? 0) - 100) < 1e-6);
  // Bar 14 has strictly the highest normalized ratio across all 15 bars -> mid-rank = 14.5/15 = 96.67%
  assert.ok(Math.abs((regPct.regOverlayPct ?? 0) - (14.5 / 15) * 100) < 1e-6);

  const rows: SortableScannedLike[] = [
    {
      symbol: '005930',
      name: '삼성전자',
      closePrice: 70000,
      marketCap: 4000000,
      position: 'LONG',
      totalReturnPct: 25,
      alphaPct: 10,
      activeSlopePct: 0.4,
      activeRSquared: 0.85,
      perPct: 12,
      pbrPct: 45,
      regOverlayPct: 18,
      rvol: 1.4,
      winRatePct: 62,
      mddPct: -8,
    },
    {
      symbol: '000660',
      name: 'SK하이닉스',
      closePrice: 200000,
      marketCap: 1400000,
      position: 'SHORT',
      totalReturnPct: 40,
      alphaPct: 22,
      activeSlopePct: -0.2,
      activeRSquared: 0.72,
      perPct: null,
      pbrPct: 80,
      regOverlayPct: 92,
      rvol: 1.8,
      winRatePct: 70,
      mddPct: -12,
    },
    {
      symbol: '035420',
      name: 'NAVER',
      closePrice: 190000,
      marketCap: 300000,
      position: 'FLAT',
      totalReturnPct: 5,
      alphaPct: -3,
      activeSlopePct: 0.1,
      activeRSquared: 0.5,
      perPct: 55,
      pbrPct: 15,
      regOverlayPct: 50,
      rvol: 0.9,
      winRatePct: 50,
      mddPct: -4,
    },
  ];

  // Null perPct always stays at the bottom in both asc and desc
  assert.deepEqual(
    sortScannedRows(rows, 'perPct', true).map((r) => r.symbol),
    ['005930', '035420', '000660'],
  );
  assert.deepEqual(
    sortScannedRows(rows, 'perPct', false).map((r) => r.symbol),
    ['035420', '005930', '000660'],
  );
  assert.deepEqual(
    sortScannedRows(rows, 'regOverlayPct', true).map((r) => r.symbol),
    ['005930', '035420', '000660'],
  );
  assert.deepEqual(
    sortScannedRows(rows, 'position', false).map((r) => r.symbol),
    ['005930', '035420', '000660'],
  );
  assert.equal(getDefaultScannerSortAsc('perPct'), true);
  assert.equal(getDefaultScannerSortAsc('regOverlayPct'), true);
  assert.equal(getDefaultScannerSortAsc('alphaPct'), false);

  const preview: SortablePreviewLike[] = [
    {symbol: '005930', name: '삼성전자', market: 'KOSPI', closePrice: 70000, changePct: 1.5, tradingValue: 9000, marketCap: 4000000},
    {symbol: '247540', name: '에코프로비엠', market: 'KOSDAQ', closePrice: 150000, changePct: -2.1, tradingValue: 3000, marketCap: 150000},
  ];
  assert.deepEqual(
    sortCandidateRows(preview, 'changePct', false).map((r) => r.symbol),
    ['005930', '247540'],
  );
  assert.deepEqual(
    sortCandidateRows(preview, 'market', true).map((r) => r.symbol),
    ['247540', '005930'],
  );
});

test('filterMarketCandidates supports KR + US exchanges, ETF/stock distinction, and USD scale formatting', () => {
  const krItems: Array<FilterableMarketItem & {symbol: string}> = [
    {symbol: '005930', market: 'KOSPI', stockEndType: 'stock', tradeStop: false, marketCap: 4000000, tradingValue: 9000},
    {symbol: '069500', market: 'KOSPI', stockEndType: 'etf', tradeStop: false, marketCap: 200000, tradingValue: 13000},
    {symbol: '247540', market: 'KOSDAQ', stockEndType: 'stock', tradeStop: false, marketCap: 150000, tradingValue: 3000},
    {symbol: '999999', market: 'KOSDAQ', stockEndType: 'stock', tradeStop: true, marketCap: 10000, tradingValue: 100},
  ];

  assert.deepEqual(
    filterMarketCandidates(krItems, {
      marketFilter: 'ALL',
      typeFilter: 'ALL',
      excludeHalted: true,
      minCap: 5000,
      minTrdVal: 50,
    }).map((i) => i.symbol),
    ['005930', '069500', '247540'],
  );

  assert.deepEqual(
    filterMarketCandidates(krItems, {
      marketFilter: 'ALL',
      typeFilter: 'etf',
      excludeHalted: true,
      minCap: 5000,
      minTrdVal: 50,
    }).map((i) => i.symbol),
    ['069500'],
  );

  const usItems: Array<FilterableMarketItem & {symbol: string}> = [
    {symbol: 'AAPL.O', market: 'NASDAQ', stockEndType: 'stock', tradeStop: false, marketCap: 4921323, tradingValue: 14033},
    {symbol: 'BRKb', market: 'NYSE', stockEndType: 'stock', tradeStop: false, marketCap: 787141, tradingValue: 2100},
    {symbol: 'SPY', market: 'AMEX', stockEndType: 'etf', tradeStop: false, marketCap: 783600, tradingValue: 43156},
    {symbol: 'TQQQ', market: 'AMEX', stockEndType: 'etf', tradeStop: false, marketCap: 0, tradingValue: 0},
  ];

  assert.deepEqual(
    filterMarketCandidates(usItems, {
      marketFilter: 'ALL',
      typeFilter: 'ALL',
      excludeHalted: true,
      minCap: 20000,
      minTrdVal: 50,
    }).map((i) => i.symbol),
    ['AAPL.O', 'BRKb', 'SPY'],
  );

  assert.deepEqual(
    filterMarketCandidates(usItems, {
      marketFilter: 'NYSE',
      typeFilter: 'stock',
      excludeHalted: true,
      minCap: 0,
      minTrdVal: 0,
    }).map((i) => i.symbol),
    ['BRKb'],
  );

  assert.deepEqual(
    filterMarketCandidates(usItems, {
      marketFilter: 'ALL',
      typeFilter: 'etf',
      excludeHalted: true,
      minCap: 0,
      minTrdVal: 0,
    }).map((i) => i.symbol),
    ['SPY', 'TQQQ'],
  );

  assert.equal(formatUsdScale(4_921_323), '$4.92T');
  assert.equal(formatUsdScale(38_023), '$38.0B');
  assert.equal(formatUsdScale(850), '$850M');
  assert.equal(formatUsdScale(0, true), '—');

  assert.deepEqual(
    chunkItems(['A', 'B', 'C', 'D', 'E'], 2),
    [['A', 'B'], ['C', 'D'], ['E']],
  );
});

test('themes module defines default dark/light and all 7 retro/editorial themes cleanly', () => {
  assert.deepEqual(THEME_ORDER, [
    'dark',
    'light',
    'crt',
    'win95',
    'synthwave',
    'ebook',
    'pda',
    'bloomberg',
    'pixel',
  ]);
  for (const id of THEME_ORDER) {
    assert.equal(isValidAppTheme(id), true);
    const spec = getAppThemeSpec(id);
    assert.equal(spec.id, id);
    assert.ok(spec.shortLabel.length > 0);
    assert.ok(spec.bg.length > 0);
    assert.ok(spec.text.length > 0);
  }
  assert.equal(isValidAppTheme('unknown-theme'), false);
  assert.equal(APP_THEMES.crt.isDarkSurface, true);
  assert.equal(APP_THEMES.ebook.isDarkSurface, false);
  assert.equal(APP_THEMES.win95.isDarkSurface, false);
  assert.equal(APP_THEMES.bloomberg.isDarkSurface, true);
});

test('Web-standard marketApi helpers parse numbers, normalize symbols, and compute mid-rank percentiles', () => {
  assert.equal(parseKoreanNumber('1,234.5원'), 1234.5);
  assert.equal(parseKoreanNumber('-12.3%'), -12.3);
  assert.equal(parseKoreanNumber('N/A'), null);
  assert.equal(parseKoreanNumber('-'), null);

  assert.deepEqual(normalizeSymbolInput('005930.KS'), {
    queryId: '005930',
    isDomestic: true,
    isIndex: false,
    displayCode: '005930',
    currency: 'KRW',
  });
  assert.deepEqual(normalizeSymbolInput('^KS11'), {
    queryId: 'KOSPI',
    isDomestic: true,
    isIndex: true,
    displayCode: 'KOSPI',
    currency: 'KRW',
  });
  assert.deepEqual(normalizeSymbolInput('BRKb'), {
    queryId: 'BRKb',
    isDomestic: false,
    isIndex: false,
    displayCode: 'BRKb',
    currency: 'USD',
  });
  assert.equal(toYahooTicker('BRKb'), 'BRK-B');
  assert.equal(toYahooTicker('AAPL.O'), 'AAPL');
  assert.equal(empiricalMidRankPercentile([10, 20, 30, 40], 20), 37.5);
});

test('handleApiRequest and Cloudflare Pages Function handle health, validation errors, OPTIONS, and 404 without Node APIs', async () => {
  const healthRes = await handleApiRequest(new Request('https://example.com/api/health'));
  assert.equal(healthRes.status, 200);
  assert.deepEqual(await healthRes.json(), {ok: true});

  const invalidOhlcv = await handleApiRequest(
    new Request('https://example.com/api/ohlcv?symbol=BAD$SYM!'),
  );
  assert.equal(invalidOhlcv.status, 400);

  const invalidBatch = await handleApiRequest(
    new Request('https://example.com/api/batch-ohlcv', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({symbols: []}),
    }),
  );
  assert.equal(invalidBatch.status, 400);

  const invalidKrVal = await handleApiRequest(
    new Request('https://example.com/api/batch-kr-valuation', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({symbols: ['AAPL']}),
    }),
  );
  assert.equal(invalidKrVal.status, 400);

  const unknownRes = await handleApiRequest(new Request('https://example.com/api/nonexistent'));
  assert.equal(unknownRes.status, 404);

  const emptySearchRes = await handleApiRequest(new Request('https://example.com/api/search'));
  assert.equal(emptySearchRes.status, 200);
  const emptySearchBody = (await emptySearchRes.json()) as {results: Array<{symbol: string}>};
  assert.ok(emptySearchBody.results.some((r) => r.symbol === '005930'));

  const optionsRes = await pagesOnRequest({
    request: new Request('https://example.com/api/health', {method: 'OPTIONS'}),
    env: {},
    params: {path: ['health']},
    waitUntil: () => {},
    next: async () => new Response('next'),
  });
  assert.equal(optionsRes.status, 204);

  const pagesHealthRes = await pagesOnRequest({
    request: new Request('https://example.com/api/health'),
    env: {},
    params: {path: ['health']},
    waitUntil: () => {},
    next: async () => new Response('next'),
  });
  assert.equal(pagesHealthRes.status, 200);
  assert.deepEqual(await pagesHealthRes.json(), {ok: true});
});

test('Cloudflare Worker entrypoint routes /api/* to marketApi and static paths to env.ASSETS', async () => {
  let assetCalls = 0;
  const mockEnv = {
    ASSETS: {
      fetch: async (req: Request | string) => {
        assetCalls++;
        const url = typeof req === 'string' ? req : req.url;
        return new Response(`ASSET:${new URL(url).pathname}`, {status: 200});
      },
    },
  };
  const mockCtx = {waitUntil: () => {}};

  const apiHealth = await workerEntry.fetch(
    new Request('https://quant.antsinvest.workers.dev/api/health'),
    mockEnv,
    mockCtx,
  );
  assert.equal(apiHealth.status, 200);
  assert.deepEqual(await apiHealth.json(), {ok: true});
  assert.equal(assetCalls, 0);

  const apiOptions = await workerEntry.fetch(
    new Request('https://quant.antsinvest.workers.dev/api/ohlcv', {method: 'OPTIONS'}),
    mockEnv,
    mockCtx,
  );
  assert.equal(apiOptions.status, 204);
  assert.equal(assetCalls, 0);

  const staticHome = await workerEntry.fetch(
    new Request('https://quant.antsinvest.workers.dev/'),
    mockEnv,
    mockCtx,
  );
  assert.equal(staticHome.status, 200);
  assert.equal(await staticHome.text(), 'ASSET:/');
  assert.equal(assetCalls, 1);

  const noAssets = await workerEntry.fetch(
    new Request('https://quant.antsinvest.workers.dev/app.js'),
    {},
    mockCtx,
  );
  assert.equal(noAssets.status, 404);
});

test('Batch scanner constants, 503 retry logic, and bounded chunk concurrency work cleanly', async () => {
  assert.ok(DEFAULT_SCAN_CHUNK_SIZE <= 10 && DEFAULT_SCAN_CHUNK_SIZE >= 1);
  assert.equal(BATCH_INTER_CHUNK_DELAY_MS, 150);
  assert.equal(BATCH_RETRY_DELAY_MS, 500);
  assert.equal(BATCH_MAX_RETRIES, 2);

  // 503 retry up to 2 times -> succeeds on 3rd attempt
  let calls = 0;
  const okAfterRetries = await fetchWithRetry(
    'https://example.com/api/batch-ohlcv',
    {method: 'POST'},
    {
      maxRetries: 2,
      retryDelayMs: 5,
      fetchImpl: async () => {
        calls++;
        if (calls < 3) return new Response('busy', {status: 503});
        return new Response(JSON.stringify({ok: true}), {status: 200});
      },
    },
  );
  assert.equal(calls, 3);
  assert.equal(okAfterRetries.status, 200);

  // Stops after maxRetries when 503 persists
  let failCalls = 0;
  const still503 = await fetchWithRetry(
    'https://example.com/api/batch-ohlcv',
    {method: 'POST'},
    {
      maxRetries: 2,
      retryDelayMs: 5,
      fetchImpl: async () => {
        failCalls++;
        return new Response('busy', {status: 503});
      },
    },
  );
  assert.equal(failCalls, 3);
  assert.equal(still503.status, 503);

  // Sequential chunk execution (concurrency: 1) never overlaps
  let active = 0;
  let maxActive = 0;
  const order: number[] = [];
  await runChunksWithConcurrency(
    [['A'], ['B'], ['C']],
    async (_chunk, idx) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      order.push(idx);
      active--;
      return idx;
    },
    {concurrency: 1, delayBetweenChunksMs: 5},
  );
  assert.equal(maxActive, 1);
  assert.deepEqual(order, [0, 1, 2]);
});

test('subrequestSafe caps batch symbols at 15, restricts redundant fetches, and hits Cloudflare Cache API', async () => {
  const origFetch = globalThis.fetch;
  const origCaches = (globalThis as {caches?: unknown}).caches;
  const edgeStore = new Map<string, Response>();
  let externalFetches = 0;

  (globalThis as {caches?: unknown}).caches = {
    default: {
      match: async (req: Request | string) => {
        const key = typeof req === 'string' ? req : req.url;
        const hit = edgeStore.get(key);
        return hit ? hit.clone() : undefined;
      },
      put: async (req: Request | string, res: Response) => {
        const key = typeof req === 'string' ? req : req.url;
        edgeStore.set(key, res.clone());
      },
    },
  };

  globalThis.fetch = (async () => {
    externalFetches++;
    return new Response(
      JSON.stringify([
        {localDate: '20261211', openPrice: 100, highPrice: 105, lowPrice: 99, closePrice: 102, accumulatedTradingVolume: 1000},
        {localDate: '20261212', openPrice: 102, highPrice: 108, lowPrice: 101, closePrice: 106, accumulatedTradingVolume: 1200},
      ]),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    );
  }) as typeof fetch;

  try {
    // 20 unique 6-digit symbols -> capped to 15 under subrequestSafe: true
    const symbols20 = Array.from({length: 20}, (_, i) => `99${String(i).padStart(4, '0')}`);
    const batchResp = await handleApiRequest(
      new Request('https://quant.antsinvest.workers.dev/api/batch-ohlcv', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({symbols: symbols20, range: '1mo', interval: '1d'}),
      }),
      {subrequestSafe: true},
    );
    assert.equal(batchResp.status, 200);
    const body = (await batchResp.json()) as {count: number};
    assert.equal(body.count, 15);
    assert.equal(externalFetches, 15);

    // Individual OHLCV cached in caches.default -> second call makes 0 external fetches
    const singleResp = await handleApiRequest(
      new Request('https://quant.antsinvest.workers.dev/api/ohlcv?symbol=990000&range=1mo&interval=1d'),
      {subrequestSafe: true},
    );
    assert.equal(singleResp.status, 200);
    // 1 fetch max for stock name metadata only (0 OHLCV fetches because OHLCV hit caches.default)
    assert.ok(externalFetches <= 16);
  } finally {
    globalThis.fetch = origFetch;
    if (origCaches === undefined) {
      delete (globalThis as {caches?: unknown}).caches;
    } else {
      (globalThis as {caches?: unknown}).caches = origCaches;
    }
  }
});

test('GET /api/snapshot validates market parameter, handles raw.githubusercontent primary + jsDelivr fallback, and caches in Worker edge cache', async () => {
  const origFetch = globalThis.fetch;
  const origCaches = (globalThis as {caches?: unknown}).caches;
  const edgeStore = new Map<string, Response>();
  const pendingWaitUntil: Promise<unknown>[] = [];
  const fetchedCalls: Array<{url: string; init?: RequestInit}> = [];

  (globalThis as {caches?: unknown}).caches = {
    default: {
      match: async (req: Request | string) => {
        const key = typeof req === 'string' ? req : req.url;
        const hit = edgeStore.get(key);
        return hit ? hit.clone() : undefined;
      },
      put: async (req: Request | string, res: Response) => {
        const key = typeof req === 'string' ? req : req.url;
        edgeStore.set(key, res.clone());
      },
    },
  };

  let primaryMode: '200' | '404' | '429' | 'throw' = '200';
  let fallbackMode: '200' | '404' | '500' | 'throw' = '200';
  const sampleSnapshot = {
    market: 'KR',
    generatedAt: '2026-12-16T07:05:00.000Z',
    range: '2y',
    interval: '1d',
    totalCandidates: 1,
    count: 1,
    rows: [],
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    fetchedCalls.push({url, init});
    const mode = url.includes('cdn.jsdelivr.net') ? fallbackMode : primaryMode;
    if (mode === 'throw') throw new Error('network error');
    if (mode === '404') return new Response('Not Found', {status: 404});
    if (mode === '429') return new Response('Rate Limited', {status: 429});
    if (mode === '500') return new Response('Upstream error', {status: 500});
    return new Response(JSON.stringify(sampleSnapshot), {
      status: 200,
      headers: {'Content-Type': 'application/json'},
    });
  }) as typeof fetch;

  try {
    // 1. Invalid or missing market parameter -> 400 with 0 upstream fetches
    const badMissing = await handleApiRequest(new Request('https://example.com/api/snapshot'));
    assert.equal(badMissing.status, 400);
    const badMarket = await handleApiRequest(new Request('https://example.com/api/snapshot?market=jp'));
    assert.equal(badMarket.status, 400);
    assert.equal(fetchedCalls.length, 0);

    // 2. Primary 404 -> 404 JSON error immediately (does not hit jsDelivr fallback)
    primaryMode = '404';
    const res404 = await handleApiRequest(new Request('https://example.com/api/snapshot?market=us'));
    assert.equal(res404.status, 404);
    assert.deepEqual(await res404.json(), {error: '스냅샷이 아직 생성되지 않았습니다.'});
    assert.equal(fetchedCalls.length, 1);
    assert.equal(
      fetchedCalls[0].url,
      'https://raw.githubusercontent.com/seokangwoo/ANTS-Quant/snapshots/snapshot_us.json',
    );
    assert.equal(fetchedCalls[0].init?.redirect, 'follow');
    assert.equal(fetchedCalls[0].init?.cache, undefined);

    // 3. Primary 429 -> falls back to cdn.jsdelivr.net and succeeds when fallback is 200
    primaryMode = '429';
    fallbackMode = '200';
    const resFallback200 = await handleApiRequest(
      new Request('https://example.com/api/snapshot?market=us&refresh=1'),
    );
    assert.equal(resFallback200.status, 200);
    assert.equal(resFallback200.headers.get('Cache-Control'), 'public, max-age=180');
    assert.equal(fetchedCalls.length, 3);
    assert.equal(
      fetchedCalls[1].url,
      'https://raw.githubusercontent.com/seokangwoo/ANTS-Quant/snapshots/snapshot_us.json',
    );
    assert.equal(fetchedCalls[1].init?.cache, 'no-store');
    assert.equal(
      fetchedCalls[2].url,
      'https://cdn.jsdelivr.net/gh/seokangwoo/ANTS-Quant@snapshots/snapshot_us.json',
    );
    assert.equal(fetchedCalls[2].init?.cache, 'no-store');

    // 4. Primary 429 + Fallback 500 or throw -> 502
    primaryMode = '429';
    fallbackMode = '500';
    const res502a = await handleApiRequest(new Request('https://example.com/api/snapshot?market=kr'));
    assert.equal(res502a.status, 502);
    primaryMode = 'throw';
    fallbackMode = 'throw';
    const res502b = await handleApiRequest(new Request('https://example.com/api/snapshot?market=kr'));
    assert.equal(res502b.status, 502);

    // 5. Primary 200 (case-insensitive market=KR) -> 200 + Cache-Control + Worker edge cache hit
    primaryMode = '200';
    const callsBefore200 = fetchedCalls.length;
    const workerRes1 = await workerEntry.fetch(
      new Request('https://quant.antsinvest.workers.dev/api/snapshot?market=KR'),
      {},
      {waitUntil: (p) => pendingWaitUntil.push(p)},
    );
    assert.equal(workerRes1.status, 200);
    assert.equal(workerRes1.headers.get('Content-Type'), 'application/json; charset=utf-8');
    assert.equal(workerRes1.headers.get('Cache-Control'), 'public, max-age=180');
    assert.deepEqual(await workerRes1.json(), sampleSnapshot);
    assert.equal(fetchedCalls.length, callsBefore200 + 1);
    assert.equal(
      fetchedCalls[fetchedCalls.length - 1].url,
      'https://raw.githubusercontent.com/seokangwoo/ANTS-Quant/snapshots/snapshot_kr.json',
    );

    await Promise.all(pendingWaitUntil);

    // 6. Second identical request hits Worker caches.default -> 0 extra upstream fetches
    const workerRes2 = await workerEntry.fetch(
      new Request('https://quant.antsinvest.workers.dev/api/snapshot?market=KR'),
      {},
      {waitUntil: (p) => pendingWaitUntil.push(p)},
    );
    assert.equal(workerRes2.status, 200);
    assert.deepEqual(await workerRes2.json(), sampleSnapshot);
    assert.equal(fetchedCalls.length, callsBefore200 + 1);
  } finally {
    globalThis.fetch = origFetch;
    if (origCaches === undefined) {
      delete (globalThis as {caches?: unknown}).caches;
    } else {
      (globalThis as {caches?: unknown}).caches = origCaches;
    }
  }
});

test('Snapshot shared helpers normalize candidates, detect default params, and build ScannedRow parity', () => {
  assert.equal(
    isDefaultScannerParams('2y', '1d', DEFAULT_REGRESSION_CONFIG, DEFAULT_BACKTEST_CONFIG),
    true,
  );
  assert.equal(
    isDefaultScannerParams('1y', '1d', DEFAULT_REGRESSION_CONFIG, DEFAULT_BACKTEST_CONFIG),
    false,
  );
  assert.equal(
    isDefaultScannerParams(
      '2y',
      '1d',
      {...DEFAULT_REGRESSION_CONFIG, baseWindow: 50},
      DEFAULT_BACKTEST_CONFIG,
    ),
    false,
  );
  assert.equal(
    isDefaultScannerParams('2y', '1d', DEFAULT_REGRESSION_CONFIG, {
      ...DEFAULT_BACKTEST_CONFIG,
      positionMode: 'long_only',
    }),
    false,
  );
  assert.match(formatSnapshotTimestamp('2026-12-16T07:05:00.000Z'), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);

  const krNorm = normalizeKrMarketItems([
    {
      symbol: '000660',
      name: 'SK하이닉스',
      market: 'KOSPI',
      stockEndType: 'stock',
      closePrice: 200000,
      changePct: 1.5,
      volume: 100000,
      tradingValueEok: 2000,
      marketCapEok: 1400000,
      tradeStop: false,
    },
    {
      symbol: '005930',
      name: '삼성전자',
      market: 'KOSPI',
      stockEndType: 'stock',
      closePrice: 70000,
      changePct: 0.5,
      volume: 200000,
      tradingValueEok: 3000,
      marketCapEok: 4000000,
      tradeStop: false,
    },
  ]);
  assert.deepEqual(
    krNorm.map((c) => c.symbol),
    ['005930', '000660'],
  );

  const usNorm = normalizeUsMarketItems([
    {
      symbol: 'SPY',
      displayCode: 'SPY',
      name: 'SPDR S&P 500',
      market: 'AMEX',
      stockEndType: 'etf',
      closePrice: 600,
      changePct: 0.4,
      volume: 500000,
      tradingValueMillionUsd: 30000,
      marketCapMillionUsd: 600000,
      tradeStop: false,
    },
  ]);
  assert.equal(usNorm[0].stockEndType, 'etf');

  const bars = makeSyntheticTrendBars(80);
  const candidate: MarketCandidate = krNorm[0];
  const row = buildScannedRow(
    candidate,
    bars,
    {
      perPct: 25,
      perMult: 11.2,
      pbrPct: 40,
      pbrMult: 1.3,
      annualCount: 5,
      annualSpan: '2021~2025',
      prevEps: 4950,
      estEps: 9900,
    },
    DEFAULT_REGRESSION_CONFIG,
    DEFAULT_BACKTEST_CONFIG,
    '1d',
  );
  assert.ok(row);
  assert.equal(row.symbol, '005930');
  assert.equal(row.perPct, 25);
  assert.equal(row.prevEps, 4950);
  assert.equal(row.estEps, 9900);
  assert.equal(row.epsGrowthPct, 100);
  assert.equal(row.epsStatus, 'NORMAL');
  assert.ok(row.segmentsCount >= 1);
  assert.ok(row.regOverlayPct !== null);
});

test('calcEpsGrowth handles all 5 statuses, sorting keeps NO_DATA at bottom, and KR/US EPS parsers extract prev/est cleanly', () => {
  assert.deepEqual(calcEpsGrowth(1000, 1500), {status: 'NORMAL', pct: 50, sortValue: 50});
  assert.deepEqual(calcEpsGrowth(1000, 750), {status: 'NORMAL', pct: -25, sortValue: -25});
  assert.deepEqual(calcEpsGrowth(-500, 200), {
    status: 'TURNAROUND',
    pct: null,
    sortValue: 1_000_000_000,
  });
  assert.deepEqual(calcEpsGrowth(500, -100), {
    status: 'DEFICIT_TURN',
    pct: null,
    sortValue: -999_999_999,
  });
  assert.deepEqual(calcEpsGrowth(-500, -100), {
    status: 'DEFICIT_CONT',
    pct: null,
    sortValue: -1_000_000_000,
  });
  assert.deepEqual(calcEpsGrowth(null, 1000), {status: 'NO_DATA', pct: null, sortValue: null});
  assert.deepEqual(calcEpsGrowth(1000, undefined), {status: 'NO_DATA', pct: null, sortValue: null});

  // Sorting on epsGrowthPct (default descending, NO_DATA always pushed to bottom)
  assert.equal(getDefaultScannerSortAsc('epsGrowthPct'), false);
  const baseRow: Omit<SortableScannedLike, 'symbol' | 'name' | 'prevEps' | 'estEps'> = {
    closePrice: 10000,
    marketCap: 1000,
    position: 'LONG',
    totalReturnPct: 10,
    alphaPct: 5,
    activeSlopePct: 0.1,
    activeRSquared: 0.8,
    perPct: 50,
    pbrPct: 50,
    regOverlayPct: 50,
    rvol: 1,
    winRatePct: 50,
    mddPct: -5,
  };
  const epsRows: SortableScannedLike[] = [
    {...baseRow, symbol: 'NODATA', name: '미집계', prevEps: null, estEps: null},
    {...baseRow, symbol: 'DEF_CONT', name: '적자지속', prevEps: -50, estEps: -10},
    {...baseRow, symbol: 'NORM_POS', name: '고성장', prevEps: 100, estEps: 180},
    {...baseRow, symbol: 'TURN', name: '흑전', prevEps: -20, estEps: 40},
    {...baseRow, symbol: 'DEF_TURN', name: '적전', prevEps: 100, estEps: -10},
  ];
  assert.deepEqual(
    sortScannedRows(epsRows, 'epsGrowthPct', false).map((r) => r.symbol),
    ['TURN', 'NORM_POS', 'DEF_TURN', 'DEF_CONT', 'NODATA'],
  );
  assert.deepEqual(
    sortScannedRows(epsRows, 'epsGrowthPct', true).map((r) => r.symbol),
    ['DEF_CONT', 'DEF_TURN', 'NORM_POS', 'TURN', 'NODATA'],
  );

  // KR annual entries parser extracts last realized & earliest consensus
  const krPair = extractEpsPairFromAnnualEntries([
    {periodKey: '202412', isConsensus: false, eps: 4950},
    {periodKey: '202512', isConsensus: false, eps: 6564},
    {periodKey: '202612', isConsensus: true, eps: 45394},
    {periodKey: '202712', isConsensus: true, eps: 51000},
  ]);
  assert.deepEqual(krPair, {prevEps: 6564, estEps: 45394});
  assert.equal(computeEpsGrowthFields(krPair.prevEps, krPair.estEps).epsGrowthPct, 591.6);

  // US parser handles Yahoo earningsTrend 0y/-1y + trailingEps/forwardEps + Naver cnsEps
  const usTrendPair = extractUsEpsPair({
    yahooSummary: {
      earningsTrend: {
        trend: [
          {period: '0y', earningsEstimate: {avg: {raw: 9.6}, yearAgoEps: {raw: 8.0}}},
          {period: '-1y', earningsEstimate: {avg: {raw: 8.0}}},
        ],
      },
    },
  });
  assert.deepEqual(usTrendPair, {prevEps: 8.0, estEps: 9.6});

  const usStatsPair = extractUsEpsPair({
    yahooSummary: {
      defaultKeyStatistics: {
        trailingEps: {raw: 6.1},
        forwardEps: {raw: 7.32},
      },
    },
  });
  assert.deepEqual(usStatsPair, {prevEps: 6.1, estEps: 7.32});

  const usNaverPair = extractUsEpsPair({
    basicInfoMap: new Map([
      ['eps', '5.00'],
      ['cnsEps', '6.50'],
    ]),
  });
  assert.deepEqual(usNaverPair, {prevEps: 5, estEps: 6.5});

  const usMixedAnnualPair = extractUsEpsPair({
    annualEntries: [
      {periodKey: '2024', isConsensus: false, eps: 4.1},
      {periodKey: '2025', isConsensus: false, eps: 5.0},
      {periodKey: '202612', isConsensus: true, eps: 6.25},
    ],
  });
  assert.deepEqual(usMixedAnnualPair, {prevEps: 5.0, estEps: 6.25});

  // Snapshot mapper preserves precomputed fields or resolves from prev/est while zeroing ETFs
  const snapMapped = normalizeSnapshotScannedRows([
    {
      ...(baseRow as ScannedRow),
      symbol: '005930',
      displayCode: '005930',
      name: '삼성전자',
      market: 'KOSPI',
      stockEndType: 'stock',
      changePct: 1,
      volume: 1000,
      tradingValue: 100,
      tradeStop: false,
      atrPct: 1,
      segmentsCount: 2,
      perMult: 10,
      pbrMult: 1,
      annualCount: 4,
      annualSpan: '2023~2026E',
      bandPosPct: 50,
      prevEps: 1000,
      estEps: 1250,
    },
    {
      ...(baseRow as ScannedRow),
      symbol: '069500',
      displayCode: '069500',
      name: 'KODEX 200',
      market: 'KOSPI',
      stockEndType: 'etf',
      changePct: 0.5,
      volume: 1000,
      tradingValue: 100,
      tradeStop: false,
      atrPct: 1,
      segmentsCount: 2,
      perMult: null,
      pbrMult: null,
      annualCount: 0,
      annualSpan: '',
      bandPosPct: 50,
      prevEps: 100,
      estEps: 200,
    },
  ]);
  assert.equal(snapMapped[0].epsGrowthPct, 25);
  assert.equal(snapMapped[0].epsStatus, 'NORMAL');
  assert.equal(snapMapped[1].epsStatus, 'NO_DATA');
  assert.equal(snapMapped[1].prevEps, null);
});

test('Yahoo cookie+crumb helper & /api/batch-us-valuation extract estEps only when !subrequestSafe and fail safely', async () => {
  const origFetch = globalThis.fetch;
  resetYahooAuthCache();

  const seenUrls: string[] = [];
  const seenHeaders: Array<{url: string; cookie: string | null; ua: string | null}> = [];
  let crumbVersion = 1;
  let forceFirstSummary401 = false;
  let yahooFailureMode: 'none' | '404' | 'throw' = 'none';

  const naverDailyBars = Array.from({length: 30}, (_, idx) => {
    const dt = new Date(Date.UTC(2024, 0, 2 + idx));
    const ymd = dt.toISOString().slice(0, 10).replace(/-/g, '');
    return {
      localDate: ymd,
      openPrice: 180 + idx,
      highPrice: 182 + idx,
      lowPrice: 179 + idx,
      closePrice: 180 + idx,
      accumulatedTradingVolume: 1_000_000,
    };
  });

  const makeNaverAnnualJson = () => ({
    trTitleList: [
      {key: '202312', isConsensus: 'N'},
      {key: '202412', isConsensus: 'N'},
    ],
    rowList: [
      {
        title: 'PER',
        columns: {
          '202312': {value: '28.0'},
          '202412': {value: '25.0'},
        },
      },
      {
        title: 'PBR',
        columns: {
          '202312': {value: '40.0'},
          '202412': {value: '42.0'},
        },
      },
    ],
  });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    seenUrls.push(url);
    const hdrs = new Headers(init?.headers);
    seenHeaders.push({
      url,
      cookie: hdrs.get('Cookie'),
      ua: hdrs.get('User-Agent'),
    });

    if (url === 'https://fc.yahoo.com') {
      return new Response('', {
        status: 404,
        headers: {'set-cookie': `A3=cookie_v${crumbVersion}; Expires=Wed, 21 Oct 2030 07:28:00 GMT; Path=/`},
      });
    }
    if (url === 'https://query1.finance.yahoo.com/v1/test/getcrumb') {
      return new Response(`crumb_v${crumbVersion}`, {status: 200});
    }
    if (url.startsWith('https://query1.finance.yahoo.com/v10/finance/quoteSummary/')) {
      if (yahooFailureMode === '404') {
        return new Response('Not Found', {status: 404});
      }
      if (yahooFailureMode === 'throw') {
        throw new Error('Yahoo network timeout');
      }
      if (forceFirstSummary401) {
        forceFirstSummary401 = false;
        crumbVersion = 2;
        return new Response('Unauthorized', {status: 401});
      }
      return new Response(
        JSON.stringify({
          quoteSummary: {
            result: [
              {
                earningsTrend: {
                  trend: [
                    {
                      period: '0y',
                      earningsEstimate: {
                        avg: {raw: 8.4},
                        yearAgoEps: {raw: 7.0},
                      },
                    },
                  ],
                },
                defaultKeyStatistics: {
                  trailingEps: {raw: 7.0},
                  forwardEps: {raw: 9.1},
                },
              },
            ],
          },
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      );
    }

    if (url.includes('api.stock.naver.com/chart/foreign/item/')) {
      return new Response(JSON.stringify(naverDailyBars), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }
    if (url.includes('/finance/annual')) {
      return new Response(JSON.stringify(makeNaverAnnualJson()), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }
    if (url.includes('/basic')) {
      return new Response(
        JSON.stringify({
          closePrice: '200.00',
          stockItemTotalInfos: [
            {code: 'per', value: '28.5'},
            {code: 'pbr', value: '42.0'},
            {code: 'eps', value: '7.00'},
            {code: 'bps', value: '4.76'},
          ],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      );
    }
    if (url.includes('sec.gov/')) {
      return new Response('{}', {status: 404});
    }
    return new Response('{}', {status: 404});
  }) as typeof fetch;

  try {
    // 1. Direct helper: fetches cookie+crumb, sends them, and caches for second call
    const s1 = await fetchYahooSummaryForEps('AAPL');
    assert.ok(s1);
    assert.equal(
      seenUrls.filter((u) => u === 'https://fc.yahoo.com').length,
      1,
    );
    assert.equal(
      seenUrls.filter((u) => u === 'https://query1.finance.yahoo.com/v1/test/getcrumb').length,
      1,
    );
    const firstSummaryCall = seenHeaders.find((h) => h.url.includes('/quoteSummary/AAPL'));
    assert.ok(firstSummaryCall?.cookie?.includes('A3=cookie_v1'));
    assert.ok(firstSummaryCall?.ua?.includes('Mozilla/5.0'));
    assert.ok(firstSummaryCall?.url.includes('crumb=crumb_v1'));

    // Cached reuse
    await fetchYahooSummaryForEps('MSFT');
    assert.equal(
      seenUrls.filter((u) => u === 'https://fc.yahoo.com').length,
      1,
    );

    // 2. 401 invalidates cache & re-issues cookie+crumb once
    forceFirstSummary401 = true;
    const sRetry = await fetchYahooSummaryForEps('NVDA');
    assert.ok(sRetry);
    assert.equal(
      seenUrls.filter((u) => u === 'https://fc.yahoo.com').length,
      2,
    );
    const nvdaCalls = seenHeaders.filter((h) => h.url.includes('/quoteSummary/NVDA'));
    assert.equal(nvdaCalls.length, 2);
    assert.ok(nvdaCalls[1].url.includes('crumb=crumb_v2'));

    // 3. subrequestSafe=true NEVER calls Yahoo Finance APIs
    const urlsBeforeSafe = seenUrls.length;
    const safeResp = await handleApiRequest(
      new Request('https://example.com/api/batch-us-valuation', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({symbols: ['MSFT.O']}),
      }),
      {subrequestSafe: true},
    );
    assert.equal(safeResp.status, 200);
    const safeJson = (await safeResp.json()) as {
      results: Record<string, {perPct: number | null; prevEps: number | null; estEps: number | null; epsStatus: string}>;
    };
    const safeNewUrls = seenUrls.slice(urlsBeforeSafe);
    assert.equal(
      safeNewUrls.some((u) => u.includes('yahoo.com')),
      false,
    );
    assert.equal(safeJson.results['MSFT.O'].estEps, null);
    assert.equal(safeJson.results['MSFT.O'].epsStatus, 'NO_DATA');
    assert.ok(safeJson.results['MSFT.O'].perPct !== null);

    // 4. subrequestSafe=false fetches Yahoo quoteSummary (mapping BRKb -> BRK-B via toYahooTicker) and populates estEps & epsGrowthPct
    const fullResp = await handleApiRequest(
      new Request('https://example.com/api/batch-us-valuation', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({symbols: ['BRKb.N']}),
      }),
      {subrequestSafe: false},
    );
    assert.equal(fullResp.status, 200);
    const fullJson = (await fullResp.json()) as {
      results: Record<
        string,
        {
          perPct: number | null;
          pbrPct: number | null;
          prevEps: number | null;
          estEps: number | null;
          epsGrowthPct: number | null;
          epsStatus: string;
        }
      >;
    };
    const brk = fullJson.results['BRKb.N'];
    assert.ok(seenUrls.some((u) => u.includes('/quoteSummary/BRK-B?')));
    assert.ok(brk.perPct !== null);
    assert.ok(brk.pbrPct !== null);
    assert.equal(brk.estEps, 8.4);
    assert.equal(brk.epsStatus, 'NORMAL');
    assert.ok(brk.epsGrowthPct !== null);

    // 5. Yahoo 404/timeout fails gracefully without breaking valuation or prevEps
    yahooFailureMode = '404';
    const failResp = await handleApiRequest(
      new Request('https://example.com/api/batch-us-valuation', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({symbols: ['GOOGL.O']}),
      }),
      {subrequestSafe: false},
    );
    assert.equal(failResp.status, 200);
    const failJson = (await failResp.json()) as {
      results: Record<string, {perPct: number | null; pbrPct: number | null; estEps: number | null; epsStatus: string}>;
    };
    assert.ok(failJson.results['GOOGL.O'].perPct !== null);
    assert.ok(failJson.results['GOOGL.O'].pbrPct !== null);
    assert.equal(failJson.results['GOOGL.O'].estEps, null);
    assert.equal(failJson.results['GOOGL.O'].epsStatus, 'NO_DATA');
  } finally {
    resetYahooAuthCache();
    globalThis.fetch = origFetch;
  }
});

test('calcBandSignedPosition uses unclamped -100~+100 scale, matches scanner vs ValuationBandView to the decimal, and sorts signed values cleanly', () => {
  // 1. Core calcBandSignedPosition cases: low=-100, mid=0, high=+100, breakouts=-150/+200, invalid=null
  assert.equal(calcBandSignedPosition(10, 10, 20), -100);
  assert.equal(calcBandSignedPosition(15, 10, 20), 0);
  assert.equal(calcBandSignedPosition(20, 10, 20), 100);
  assert.equal(calcBandSignedPosition(7.5, 10, 20), -150);
  assert.equal(calcBandSignedPosition(25, 10, 20), 200);
  assert.equal(calcBandSignedPosition(15, 20, 10), null);
  assert.equal(calcBandSignedPosition(15, 10, 10), null);
  assert.equal(calcBandSignedPosition(Number.NaN, 10, 20), null);
  assert.equal(calcBandSignedPosition(15, Number.POSITIVE_INFINITY, 20), null);

  // Formatting helper
  assert.equal(formatSignedBandPos(-150), '-150.0%');
  assert.equal(formatSignedBandPos(-0.02), '0.0%');
  assert.equal(formatSignedBandPos(0), '0.0%');
  assert.equal(formatSignedBandPos(42.5), '+42.5%');
  assert.equal(formatSignedBandPos(200), '+200.0%');
  assert.equal(formatSignedBandPos(null), '—');

  // 2. Decimal-identical parity between computeScannerValuationStats (scanner) and computeValuationBands (band view)
  const bars: OHLCVBar[] = [];
  for (let yr = 2020; yr <= 2026; yr++) {
    for (let m = 1; m <= 12; m++) {
      const ymd = `${yr}-${String(m).padStart(2, '0')}-15`;
      const t = Math.floor(Date.parse(`${ymd}T00:00:00Z`) / 1000);
      // Last bar jumps sharply above historical bands to test unclamped > +100% breakout parity
      const isLast = yr === 2026 && m === 12;
      const c = isLast ? 520 : 120 + (yr - 2020) * 18 + Math.sin(m) * 8;
      bars.push({time: t, dateLabel: ymd, open: c, high: c, low: c, close: c, volume: 10000});
    }
  }

  const annualEntries = [
    {periodKey: '202212', date: '2022-12-31', isConsensus: false, eps: 10, bps: 80},
    {periodKey: '202412', date: '2024-12-31', isConsensus: false, eps: 14, bps: 100},
    {periodKey: '202512', date: '2025-12-31', isConsensus: false, eps: 16, bps: 115},
    {periodKey: '202612', date: '2026-12-31', isConsensus: true, eps: 20, bps: 130},
  ];

  const payload: FundamentalsPayload = {
    symbol: 'PARITY',
    market: 'KR',
    name: '일치테스트',
    currency: 'KRW',
    isEtfOrIndex: false,
    currentSnapshot: {
      price: bars[bars.length - 1].close,
      per: 99, // Verify alignedCurrentMultiple uses chart interpolation consistently
      eps: 1,
      forwardPer: null,
      forwardEps: null,
      pbr: 99,
      bps: 1,
      dividendYield: null,
      dps: null,
      targetPrice: null,
      recommMean: null,
    },
    officialMultiples: {per: [], pbr: []},
    monthlySeries: [],
    annual: annualEntries.map((a) => ({
      ...a,
      revenue: null,
      operatingIncome: null,
      netIncome: null,
      roe: null,
      per: null,
      pbr: null,
      evEbitda: null,
      dividendYield: null,
      dps: null,
    })),
    quarterly: [],
  };

  const trimmed = trimBarsToAnnualHistory(bars, payload);
  const bandPer = computeValuationBands(trimmed, payload, {
    indicator: 'PER',
    alignMode: 'annual_linear',
    multipleMethod: 'mean_sigma',
    customMultiplesInput: '',
    extendConsensus: true,
  });
  const bandPbr = computeValuationBands(trimmed, payload, {
    indicator: 'PBR',
    alignMode: 'annual_linear',
    multipleMethod: 'mean_sigma',
    customMultiplesInput: '',
    extendConsensus: true,
  });

  const scanPer = computeScannerValuationStats(bars, annualEntries, 'PER');
  const scanPbr = computeScannerValuationStats(bars, annualEntries, 'PBR');

  assert.equal(scanPer.pct, bandPer.summary.bandPercentilePct);
  assert.equal(scanPer.mult, bandPer.summary.alignedCurrentMultiple);
  assert.equal(scanPbr.pct, bandPbr.summary.bandPercentilePct);
  assert.equal(scanPbr.mult, bandPbr.summary.alignedCurrentMultiple);
  assert.ok((scanPer.pct ?? 0) > 100); // Unclamped upper breakout verified!

  // 3. Sorting signed perPct values (-150 < -100 < 0 < +100 < +200, null always at bottom)
  const base: Omit<SortableScannedLike, 'symbol' | 'name' | 'perPct'> = {
    closePrice: 10000,
    marketCap: 1000,
    position: 'LONG',
    totalReturnPct: 10,
    alphaPct: 5,
    activeSlopePct: 0.1,
    activeRSquared: 0.8,
    pbrPct: 0,
    regOverlayPct: 50,
    rvol: 1,
    winRatePct: 50,
    mddPct: -5,
  };
  const signedRows: SortableScannedLike[] = [
    {...base, symbol: 'TOP', name: '초고평가', perPct: 200},
    {...base, symbol: 'NULL', name: '미산출', perPct: null},
    {...base, symbol: 'MID', name: '중간', perPct: 0},
    {...base, symbol: 'LOW_OUT', name: '초저평가', perPct: -150},
    {...base, symbol: 'LOW', name: '하단', perPct: -100},
    {...base, symbol: 'HIGH', name: '상단', perPct: 100},
  ];
  assert.deepEqual(
    sortScannedRows(signedRows, 'perPct', true).map((r) => r.symbol),
    ['LOW_OUT', 'LOW', 'MID', 'HIGH', 'TOP', 'NULL'],
  );
  assert.deepEqual(
    sortScannedRows(signedRows, 'perPct', false).map((r) => r.symbol),
    ['TOP', 'HIGH', 'MID', 'LOW', 'LOW_OUT', 'NULL'],
  );
});






