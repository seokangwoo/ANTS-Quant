import {
  computeDynamicRegression,
  DEFAULT_REGRESSION_CONFIG,
  evalSegmentAt,
  type OHLCVBar,
  type RegressionConfig,
  type RegressionSegment,
} from './regressionEngine';
import {
  DEFAULT_BACKTEST_CONFIG,
  runSlopeBacktest,
  type BacktestConfig,
} from './backtestEngine';
export {
  calcBandSignedPosition,
  computeScannerValuationStats,
  type ScannerAnnualEntry,
} from './valuationBandEngine';

export interface RegOverlayPercentileResult {
  regOverlayPct: number | null;
  bandPosPct: number | null;
  sampleCount: number;
}

export function computeEmpiricalMidRankPct(values: number[], target: number): number | null {
  if (values.length === 0 || !Number.isFinite(target)) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;

  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  const lower = lo;

  lo = lower;
  hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  const upper = lo;

  const midRank = lower + 0.5 * (upper - lower);
  return Math.max(0, Math.min(100, (midRank / n) * 100));
}

/**
 * Computes where the latest bar sits on the active Dynamic Regression Overlay
 * channel, both as:
 * - regOverlayPct: empirical 0-100% percentile of normalized channel position
 *   (close - lower) / (upper - lower) across all bars in the scan
 * - bandPosPct: raw channel band position % (0% = lower band, 50% = centerline, 100% = upper band)
 */
export function computeRegOverlayPercentile(
  bars: OHLCVBar[],
  segments: RegressionSegment[],
): RegOverlayPercentileResult {
  if (bars.length === 0 || segments.length === 0) {
    return {regOverlayPct: null, bandPosPct: null, sampleCount: 0};
  }

  const ratiosByBar = new Map<number, number>();
  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    const startBar = Math.max(0, sIdx === 0 ? seg.drawStart : seg.anchorIdx + 1);
    const endBar = Math.min(bars.length - 1, seg.endIdx);
    for (let i = startBar; i <= endBar; i++) {
      const ev = evalSegmentAt(seg, i);
      const width = ev.upper - ev.lower;
      if (width <= 1e-9 || !Number.isFinite(width)) continue;
      ratiosByBar.set(i, (bars[i].close - ev.lower) / width);
    }
  }

  const lastIdx = bars.length - 1;
  const activeSeg = segments[segments.length - 1];
  const lastEv = evalSegmentAt(activeSeg, lastIdx);
  const lastWidth = lastEv.upper - lastEv.lower;
  if (lastWidth <= 1e-9 || !Number.isFinite(lastWidth)) {
    return {regOverlayPct: null, bandPosPct: null, sampleCount: ratiosByBar.size};
  }

  const currentRatio = (bars[lastIdx].close - lastEv.lower) / lastWidth;
  ratiosByBar.set(lastIdx, currentRatio);

  const allRatios = Array.from(ratiosByBar.values());
  const regOverlayPct = computeEmpiricalMidRankPct(allRatios, currentRatio);

  return {
    regOverlayPct,
    bandPosPct: currentRatio * 100,
    sampleCount: allRatios.length,
  };
}

export type EpsGrowthStatus =
  | 'NORMAL'
  | 'TURNAROUND'
  | 'DEFICIT_TURN'
  | 'DEFICIT_CONT'
  | 'NO_DATA';

export interface EpsGrowthResult {
  status: EpsGrowthStatus;
  pct: number | null;
  sortValue: number | null;
}

export function calcEpsGrowth(prevEps?: number | null, estEps?: number | null): EpsGrowthResult {
  if (prevEps == null || estEps == null || !Number.isFinite(prevEps) || !Number.isFinite(estEps)) {
    return {status: 'NO_DATA' as const, pct: null, sortValue: null};
  }
  if (prevEps <= 0 && estEps > 0) {
    return {status: 'TURNAROUND' as const, pct: null, sortValue: 1_000_000_000};
  }
  if (prevEps > 0 && estEps <= 0) {
    return {status: 'DEFICIT_TURN' as const, pct: null, sortValue: -999_999_999};
  }
  if (prevEps <= 0 && estEps <= 0) {
    return {status: 'DEFICIT_CONT' as const, pct: null, sortValue: -1_000_000_000};
  }
  const pct = Number((((estEps - prevEps) / prevEps) * 100).toFixed(1));
  return {status: 'NORMAL' as const, pct, sortValue: pct};
}

export function resolveEpsGrowthFromRow(row: {
  prevEps?: number | null;
  estEps?: number | null;
  epsGrowthPct?: number | null;
  epsStatus?: EpsGrowthStatus;
}): EpsGrowthResult {
  if (
    row.prevEps != null &&
    row.estEps != null &&
    Number.isFinite(row.prevEps) &&
    Number.isFinite(row.estEps)
  ) {
    return calcEpsGrowth(row.prevEps, row.estEps);
  }
  if (row.epsStatus === 'TURNAROUND') {
    return {status: 'TURNAROUND', pct: null, sortValue: 1_000_000_000};
  }
  if (row.epsStatus === 'DEFICIT_TURN') {
    return {status: 'DEFICIT_TURN', pct: null, sortValue: -999_999_999};
  }
  if (row.epsStatus === 'DEFICIT_CONT') {
    return {status: 'DEFICIT_CONT', pct: null, sortValue: -1_000_000_000};
  }
  if (typeof row.epsGrowthPct === 'number' && Number.isFinite(row.epsGrowthPct)) {
    return {status: 'NORMAL', pct: row.epsGrowthPct, sortValue: row.epsGrowthPct};
  }
  return {status: 'NO_DATA', pct: null, sortValue: null};
}

export type MarketRegion = 'KR' | 'US';

export type ScannerSortField =
  | 'name'
  | 'closePrice'
  | 'marketCap'
  | 'position'
  | 'totalReturnPct'
  | 'alphaPct'
  | 'activeSlopePct'
  | 'activeRSquared'
  | 'perPct'
  | 'pbrPct'
  | 'epsGrowthPct'
  | 'regOverlayPct'
  | 'rvol'
  | 'winRatePct'
  | 'mddPct';

export type PreviewSortField =
  | 'name'
  | 'market'
  | 'closePrice'
  | 'changePct'
  | 'tradingValue'
  | 'marketCap';

export interface SortableScannedLike {
  symbol: string;
  name: string;
  closePrice: number;
  marketCap: number;
  position: 'LONG' | 'SHORT' | 'FLAT';
  totalReturnPct: number;
  alphaPct: number;
  activeSlopePct: number;
  activeRSquared: number;
  perPct: number | null;
  pbrPct: number | null;
  prevEps?: number | null;
  estEps?: number | null;
  epsGrowthPct?: number | null;
  epsStatus?: EpsGrowthStatus;
  regOverlayPct: number | null;
  rvol: number;
  winRatePct: number;
  mddPct: number;
}

export interface SortablePreviewLike {
  symbol: string;
  name: string;
  market: string;
  closePrice: number;
  changePct: number;
  tradingValue: number;
  marketCap: number;
}

export function getDefaultScannerSortAsc(field: ScannerSortField): boolean {
  return (
    field === 'name' ||
    field === 'perPct' ||
    field === 'pbrPct' ||
    field === 'regOverlayPct'
  );
}

const POSITION_RANK: Record<'LONG' | 'SHORT' | 'FLAT', number> = {
  LONG: 2,
  FLAT: 1,
  SHORT: 0,
};

export function sortScannedRows<T extends SortableScannedLike>(
  rows: T[],
  sortBy: ScannerSortField,
  sortAsc: boolean,
): T[] {
  const dir = sortAsc ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (sortBy === 'name') {
      const cmp = a.name.localeCompare(b.name, 'ko');
      return cmp !== 0 ? cmp * dir : b.marketCap - a.marketCap;
    }
    if (sortBy === 'position') {
      const diff = (POSITION_RANK[a.position] ?? 0) - (POSITION_RANK[b.position] ?? 0);
      return diff !== 0 ? diff * dir : b.alphaPct - a.alphaPct;
    }
    if (sortBy === 'perPct' || sortBy === 'pbrPct' || sortBy === 'regOverlayPct') {
      const va = a[sortBy];
      const vb = b[sortBy];
      if (va === null && vb === null) return b.marketCap - a.marketCap;
      if (va === null) return 1; // push missing percentiles to bottom regardless of direction
      if (vb === null) return -1;
      if (va !== vb) return (va - vb) * dir;
      return b.marketCap - a.marketCap;
    }
    if (sortBy === 'epsGrowthPct') {
      const va = resolveEpsGrowthFromRow(a).sortValue;
      const vb = resolveEpsGrowthFromRow(b).sortValue;
      if (va === null && vb === null) return b.marketCap - a.marketCap;
      if (va === null) return 1; // push NO_DATA to bottom regardless of direction
      if (vb === null) return -1;
      if (va !== vb) return (va - vb) * dir;
      return b.marketCap - a.marketCap;
    }
    const diff = a[sortBy] - b[sortBy];
    return diff !== 0 ? diff * dir : b.marketCap - a.marketCap;
  });
}

export function sortCandidateRows<T extends SortablePreviewLike>(
  rows: T[],
  sortBy: PreviewSortField,
  sortAsc: boolean,
): T[] {
  const dir = sortAsc ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (sortBy === 'name') {
      const cmp = a.name.localeCompare(b.name, 'ko');
      return cmp !== 0 ? cmp * dir : b.marketCap - a.marketCap;
    }
    if (sortBy === 'market') {
      const cmp = a.market.localeCompare(b.market);
      return cmp !== 0 ? cmp * dir : b.marketCap - a.marketCap;
    }
    const diff = a[sortBy] - b[sortBy];
    return diff !== 0 ? diff * dir : b.marketCap - a.marketCap;
  });
}

export type MarketAssetTypeFilter = 'ALL' | 'stock' | 'etf';

export interface FilterableMarketItem {
  market: string;
  stockEndType?: 'stock' | 'etf';
  tradeStop: boolean;
  marketCap: number;
  tradingValue: number;
}

export function filterMarketCandidates<T extends FilterableMarketItem>(
  items: T[],
  opts: {
    marketFilter: string;
    typeFilter: MarketAssetTypeFilter;
    excludeHalted: boolean;
    minCap: number;
    minTrdVal: number;
  },
): T[] {
  return items.filter((item) => {
    if (opts.marketFilter !== 'ALL' && item.market !== opts.marketFilter) return false;
    const itemType = item.stockEndType ?? 'stock';
    if (opts.typeFilter !== 'ALL' && itemType !== opts.typeFilter) return false;
    if (opts.excludeHalted && item.tradeStop) return false;
    if (item.marketCap < opts.minCap) return false;
    if (item.tradingValue < opts.minTrdVal) return false;
    return true;
  });
}

export const DEFAULT_SCAN_CHUNK_SIZE = 8;
export const BATCH_INTER_CHUNK_DELAY_MS = 150;
export const BATCH_RETRY_DELAY_MS = 500;
export const BATCH_MAX_RETRIES = 2;

export function chunkItems<T>(items: T[], chunkSize: number): T[][] {
  const size = Math.max(1, Math.floor(chunkSize));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, {once: true});
  });
}

export async function fetchWithRetry(
  input: RequestInfo | URL,
  init: RequestInit = {},
  options: {
    maxRetries?: number;
    retryDelayMs?: number;
    retryStatuses?: number[];
    fetchImpl?: typeof fetch;
  } = {},
): Promise<Response> {
  const maxRetries = Math.max(0, options.maxRetries ?? BATCH_MAX_RETRIES);
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? BATCH_RETRY_DELAY_MS);
  const retryStatuses = options.retryStatuses ?? [503];
  const fetchImpl = options.fetchImpl ?? fetch;
  const signal = init.signal ?? undefined;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      const resp = await fetchImpl(input, init);
      if (retryStatuses.includes(resp.status) && attempt < maxRetries) {
        await waitWithAbort(retryDelayMs, signal);
        continue;
      }
      return resp;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      if (attempt < maxRetries) {
        await waitWithAbort(retryDelayMs, signal);
        continue;
      }
      throw err;
    }
  }

  throw new Error('Retry loop exhausted');
}

export async function runChunksWithConcurrency<T, R>(
  chunks: T[][],
  worker: (chunk: T[], index: number) => Promise<R>,
  options: {
    concurrency?: number;
    delayBetweenChunksMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<R[]> {
  if (chunks.length === 0) return [];
  const concurrency = Math.max(1, Math.min(2, options.concurrency ?? 1));
  const delayMs = Math.max(0, options.delayBetweenChunksMs ?? BATCH_INTER_CHUNK_DELAY_MS);
  const signal = options.signal;

  const results: R[] = new Array(chunks.length);
  let nextIdx = 0;

  const runners = Array.from({length: Math.min(concurrency, chunks.length)}, async () => {
    while (true) {
      if (signal?.aborted) break;
      const currentIdx = nextIdx++;
      if (currentIdx >= chunks.length) break;
      results[currentIdx] = await worker(chunks[currentIdx], currentIdx);
      if (delayMs > 0 && currentIdx < chunks.length - 1 && !signal?.aborted) {
        await waitWithAbort(delayMs, signal);
      }
    }
  });

  await Promise.all(runners);
  return results;
}

export interface MarketCandidate {
  symbol: string;
  displayCode: string;
  name: string;
  englishName?: string;
  market: string;
  stockEndType: 'stock' | 'etf';
  closePrice: number;
  changePct: number;
  volume: number;
  tradingValue: number; // KR: 억원, US: 백만 USD ($M)
  marketCap: number; // KR: 억원, US: 백만 USD ($M)
  tradeStop: boolean;
}

export interface RawKrMarketItem {
  symbol: string;
  name: string;
  market: 'KOSPI' | 'KOSDAQ';
  stockEndType?: 'stock' | 'etf';
  closePrice: number;
  changePct: number;
  volume: number;
  tradingValueEok: number;
  marketCapEok: number;
  tradeStop: boolean;
}

export interface RawUsMarketItem {
  symbol: string;
  displayCode: string;
  name: string;
  englishName?: string;
  market: 'NASDAQ' | 'NYSE' | 'AMEX';
  stockEndType?: 'stock' | 'etf';
  closePrice: number;
  changePct: number;
  volume: number;
  tradingValueMillionUsd: number;
  marketCapMillionUsd: number;
  tradeStop: boolean;
}

export interface ValuationPercentileItem {
  perPct: number | null;
  perMult: number | null;
  pbrPct: number | null;
  pbrMult: number | null;
  annualCount: number;
  annualSpan: string;
  prevEps?: number | null;
  estEps?: number | null;
  epsGrowthPct?: number | null;
  epsStatus?: EpsGrowthStatus;
}

export interface ScannedRow extends MarketCandidate {
  rvol: number;
  atrPct: number;
  activeSlopePct: number;
  activeRSquared: number;
  position: 'LONG' | 'SHORT' | 'FLAT';
  totalReturnPct: number;
  alphaPct: number;
  winRatePct: number;
  mddPct: number;
  segmentsCount: number;
  perPct: number | null;
  perMult: number | null;
  pbrPct: number | null;
  pbrMult: number | null;
  annualCount: number;
  annualSpan: string;
  prevEps?: number | null;
  estEps?: number | null;
  epsGrowthPct?: number | null;
  epsStatus?: EpsGrowthStatus;
  regOverlayPct: number | null;
  bandPosPct: number | null;
}

export interface MarketSnapshotPayload {
  market: MarketRegion;
  generatedAt: string;
  range: string;
  interval: string;
  totalCandidates: number;
  count: number;
  rows: ScannedRow[];
}

export function normalizeKrMarketItems(rawItems: RawKrMarketItem[]): MarketCandidate[] {
  const mergedMap = new Map<string, MarketCandidate>();
  for (const item of rawItems) {
    if (mergedMap.has(item.symbol)) continue;
    mergedMap.set(item.symbol, {
      symbol: item.symbol,
      displayCode: item.symbol,
      name: item.name,
      market: item.market,
      stockEndType: item.stockEndType === 'etf' ? 'etf' : 'stock',
      closePrice: item.closePrice,
      changePct: item.changePct,
      volume: item.volume,
      tradingValue: item.tradingValueEok,
      marketCap: item.marketCapEok,
      tradeStop: item.tradeStop,
    });
  }
  return Array.from(mergedMap.values()).sort((a, b) => b.marketCap - a.marketCap);
}

export function normalizeUsMarketItems(rawItems: RawUsMarketItem[]): MarketCandidate[] {
  const mergedMap = new Map<string, MarketCandidate>();
  for (const item of rawItems) {
    if (mergedMap.has(item.symbol)) continue;
    mergedMap.set(item.symbol, {
      symbol: item.symbol,
      displayCode: item.displayCode || item.symbol,
      name: item.name,
      englishName: item.englishName,
      market: item.market,
      stockEndType: item.stockEndType === 'etf' ? 'etf' : 'stock',
      closePrice: item.closePrice,
      changePct: item.changePct,
      volume: item.volume,
      tradingValue: item.tradingValueMillionUsd,
      marketCap: item.marketCapMillionUsd,
      tradeStop: item.tradeStop,
    });
  }
  return Array.from(mergedMap.values()).sort((a, b) => b.marketCap - a.marketCap);
}

export function buildScannedRow(
  stock: MarketCandidate,
  bars: OHLCVBar[] | undefined,
  val: ValuationPercentileItem | undefined,
  regConfig: RegressionConfig,
  btConfig: BacktestConfig,
  interval: string,
): ScannedRow | null {
  if (!bars || bars.length < 30) return null;
  const reg = computeDynamicRegression(bars, regConfig);
  const bt = runSlopeBacktest(bars, reg.segments, btConfig, interval);
  const lastIdx = bars.length - 1;
  const lastBar = bars[lastIdx];
  const lastMetric = reg.barMetrics[lastIdx];
  const activeSeg = reg.segments[reg.segments.length - 1];
  if (activeSeg) evalSegmentAt(activeSeg, lastIdx);

  const activeSlopePct =
    activeSeg && lastBar.close > 0 ? (activeSeg.slope / lastBar.close) * 100 : 0;

  const regOverlay = computeRegOverlayPercentile(bars, reg.segments);
  const effectiveVal = stock.stockEndType === 'etf' ? undefined : val;
  const epsRes = effectiveVal
    ? resolveEpsGrowthFromRow(effectiveVal)
    : {status: 'NO_DATA' as const, pct: null, sortValue: null};

  return {
    ...stock,
    rvol: lastMetric?.rvol ?? 1,
    atrPct: (lastMetric?.atrPct ?? 0) * 100,
    activeSlopePct,
    activeRSquared: activeSeg?.rSquared ?? 0,
    position: bt.summary.currentPosition,
    totalReturnPct: bt.summary.totalReturnPct,
    alphaPct: bt.summary.alphaPct,
    winRatePct: bt.summary.winRatePct,
    mddPct: bt.summary.mddPct,
    segmentsCount: reg.segments.length,
    perPct: effectiveVal?.perPct ?? null,
    perMult: effectiveVal?.perMult ?? null,
    pbrPct: effectiveVal?.pbrPct ?? null,
    pbrMult: effectiveVal?.pbrMult ?? null,
    annualCount: effectiveVal?.annualCount ?? 0,
    annualSpan: effectiveVal?.annualSpan ?? '',
    prevEps: effectiveVal?.prevEps ?? null,
    estEps: effectiveVal?.estEps ?? null,
    epsGrowthPct: epsRes.pct,
    epsStatus: epsRes.status,
    regOverlayPct: regOverlay.regOverlayPct,
    bandPosPct: regOverlay.bandPosPct,
  };
}

export function normalizeSnapshotScannedRows(rows: ScannedRow[]): ScannedRow[] {
  return rows.map((row) => {
    if (row.stockEndType === 'etf') {
      return {
        ...row,
        prevEps: null,
        estEps: null,
        epsGrowthPct: null,
        epsStatus: 'NO_DATA' as const,
      };
    }
    const epsRes = resolveEpsGrowthFromRow(row);
    return {
      ...row,
      prevEps: row.prevEps ?? null,
      estEps: row.estEps ?? null,
      epsGrowthPct: epsRes.pct,
      epsStatus: epsRes.status,
    };
  });
}

export function isDefaultScannerParams(
  range: string,
  interval: string,
  regConfig: RegressionConfig,
  btConfig: BacktestConfig,
): boolean {
  if (range !== '2y' || interval !== '1d') return false;
  const regKeys = Object.keys(DEFAULT_REGRESSION_CONFIG) as Array<keyof RegressionConfig>;
  for (const key of regKeys) {
    if (regConfig[key] !== DEFAULT_REGRESSION_CONFIG[key]) return false;
  }
  const btKeys = Object.keys(DEFAULT_BACKTEST_CONFIG) as Array<keyof BacktestConfig>;
  for (const key of btKeys) {
    if (btConfig[key] !== DEFAULT_BACKTEST_CONFIG[key]) return false;
  }
  return true;
}

export function formatSnapshotTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}



