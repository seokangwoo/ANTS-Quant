import React, {useEffect, useMemo, useRef, useState} from 'react';
import {ArrowDown, ArrowUp, Globe2, Play, RefreshCw, Square} from 'lucide-react';
import {
  type OHLCVBar,
  type RegressionConfig,
} from '../utils/regressionEngine';
import {type BacktestConfig} from '../utils/backtestEngine';
import {
  BATCH_INTER_CHUNK_DELAY_MS,
  BATCH_MAX_RETRIES,
  BATCH_RETRY_DELAY_MS,
  buildScannedRow,
  chunkItems,
  DEFAULT_SCAN_CHUNK_SIZE,
  fetchWithRetry,
  filterMarketCandidates,
  formatSnapshotTimestamp,
  getDefaultScannerSortAsc,
  isDefaultScannerParams,
  normalizeKrMarketItems,
  normalizeSnapshotScannedRows,
  normalizeUsMarketItems,
  resolveEpsGrowthFromRow,
  runChunksWithConcurrency,
  sortCandidateRows,
  sortScannedRows,
  type MarketAssetTypeFilter,
  type MarketCandidate,
  type MarketRegion,
  type MarketSnapshotPayload,
  type PreviewSortField,
  type RawKrMarketItem,
  type RawUsMarketItem,
  type ScannedRow,
  type ScannerSortField,
  type ValuationPercentileItem,
} from '../utils/scannerUtils';
import {
  formatEokWon,
  formatPct,
  formatPrice,
  formatSignedBandPos,
  formatUsdScale,
  getCandleColors,
  getSignedBandColorClass,
  intervalToKorean,
  rangeToLabel,
  type CandlePaletteMode,
} from '../utils/formatters';
import type {SymbolSearchItem} from './SymbolSearchBar';

export type {MarketCandidate, MarketSnapshotPayload, ScannedRow};

interface KrMarketScannerViewProps {
  range: string;
  interval: string;
  regConfig: RegressionConfig;
  btConfig: BacktestConfig;
  candlePalette: CandlePaletteMode;
  onSelectStock: (item: SymbolSearchItem) => void;
}

type SignalFilter = 'ALL' | 'LONG' | 'SHORT' | 'ALPHA' | 'UNDERVALUED' | 'REG_LOW';

const SCAN_CHUNK_SIZE = DEFAULT_SCAN_CHUNK_SIZE;

const SCAN_SORT_OPTIONS: ReadonlyArray<{
  key: ScannerSortField;
  label: string;
  align: 'left' | 'right';
  pad: string;
}> = [
  {key: 'name', label: '종목', align: 'left', pad: 'pl-3 pr-2'},
  {key: 'closePrice', label: '현재가', align: 'right', pad: 'px-2'},
  {key: 'marketCap', label: '시총', align: 'right', pad: 'px-2'},
  {key: 'position', label: '포지션', align: 'right', pad: 'px-2'},
  {key: 'totalReturnPct', label: '전략수익률', align: 'right', pad: 'px-2'},
  {key: 'alphaPct', label: '알파(%p)', align: 'right', pad: 'px-2'},
  {key: 'activeSlopePct', label: '기울기(%/봉)', align: 'right', pad: 'px-2'},
  {key: 'activeRSquared', label: 'R²', align: 'right', pad: 'px-2'},
  {key: 'perPct', label: 'PER 위치', align: 'right', pad: 'px-2'},
  {key: 'pbrPct', label: 'PBR 위치', align: 'right', pad: 'px-2'},
  {key: 'epsGrowthPct', label: 'EPS성장(E)', align: 'right', pad: 'px-2'},
  {key: 'regOverlayPct', label: 'Reg 분위', align: 'right', pad: 'px-2'},
  {key: 'rvol', label: 'RVOL', align: 'right', pad: 'px-2'},
  {key: 'winRatePct', label: '승률', align: 'right', pad: 'px-2'},
  {key: 'mddPct', label: 'MDD', align: 'right', pad: 'pl-2 pr-3'},
];

const PREVIEW_SORT_OPTIONS: ReadonlyArray<{
  key: PreviewSortField;
  label: string;
  align: 'left' | 'right';
  pad: string;
}> = [
  {key: 'name', label: '종목', align: 'left', pad: 'pl-3 pr-2'},
  {key: 'market', label: '구분', align: 'right', pad: 'px-2'},
  {key: 'closePrice', label: '현재가', align: 'right', pad: 'px-2'},
  {key: 'changePct', label: '등락률', align: 'right', pad: 'px-2'},
  {key: 'tradingValue', label: '거래대금', align: 'right', pad: 'px-2'},
  {key: 'marketCap', label: '시가총액', align: 'right', pad: 'pl-2 pr-3'},
];

function getPctColorClass(pct: number | null): string {
  if (pct === null) return 'text-slate-400 dark:text-slate-500';
  if (pct <= 25) return 'text-emerald-600 dark:text-emerald-400 font-semibold';
  if (pct >= 75) return 'text-rose-600 dark:text-rose-400 font-semibold';
  return 'text-slate-700 dark:text-slate-200';
}

function formatEpsDisplayValue(eps: number, currency: string): string {
  if (currency === 'KRW') {
    return `${Math.round(eps).toLocaleString('ko-KR')}원`;
  }
  return `$${eps.toLocaleString('en-US', {maximumFractionDigits: 2})}`;
}

function getEpsGrowthDisplay(
  row: ScannedRow,
  currency: string,
): {text: string; className: string; title: string} {
  if (row.stockEndType === 'etf') {
    return {
      text: '—',
      className: 'text-slate-400 dark:text-slate-500',
      title: 'ETF 상품은 추정 EPS 성장률을 제공하지 않습니다.',
    };
  }
  const res = resolveEpsGrowthFromRow(row);
  const pairSuffix =
    row.prevEps != null && row.estEps != null
      ? ` (직전 ${formatEpsDisplayValue(row.prevEps, currency)} → 추정 ${formatEpsDisplayValue(row.estEps, currency)})`
      : '';

  if (res.status === 'TURNAROUND') {
    return {
      text: '흑자전환',
      className: 'text-emerald-600 dark:text-emerald-400 font-semibold',
      title: `추정 EPS 흑자전환${pairSuffix}`,
    };
  }
  if (res.status === 'DEFICIT_TURN') {
    return {
      text: '적자전환',
      className: 'text-rose-600 dark:text-rose-400 font-semibold',
      title: `추정 EPS 적자전환${pairSuffix}`,
    };
  }
  if (res.status === 'DEFICIT_CONT') {
    return {
      text: '적자지속',
      className: 'text-slate-400 dark:text-slate-500',
      title: `추정 EPS 적자지속${pairSuffix}`,
    };
  }
  if (res.status === 'NORMAL' && res.pct !== null) {
    return {
      text: `${res.pct > 0 ? '+' : ''}${res.pct.toFixed(1)}%`,
      className:
        res.pct >= 0
          ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
          : 'text-rose-600 dark:text-rose-400 font-semibold',
      title: `추정 EPS YoY 성장률 ${res.pct > 0 ? '+' : ''}${res.pct.toFixed(1)}%${pairSuffix}`,
    };
  }
  return {
    text: '—',
    className: 'text-slate-400 dark:text-slate-500',
    title: '추정 EPS(E) 데이터 없음',
  };
}

export const KrMarketScannerView: React.FC<KrMarketScannerViewProps> = ({
  range,
  interval,
  regConfig,
  btConfig,
  candlePalette,
  onSelectStock,
}) => {
  const [region, setRegion] = useState<MarketRegion>('KR');
  const [marketList, setMarketList] = useState<MarketCandidate[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanProgress, setScanProgress] = useState<{done: number; total: number} | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [snapshotMeta, setSnapshotMeta] = useState<{
    generatedAt: string;
    market: MarketRegion;
    count: number;
  } | null>(null);
  const [snapshotNotice, setSnapshotNotice] = useState<string | null>(null);

  const [marketFilter, setMarketFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<MarketAssetTypeFilter>('ALL');
  const [minCap, setMinCap] = useState(5000);
  const [minTrdVal, setMinTrdVal] = useState(50);
  const [excludeHalted, setExcludeHalted] = useState(true);
  const [signalFilter, setSignalFilter] = useState<SignalFilter>('ALL');
  const [previewLimit, setPreviewLimit] = useState(100);
  const [scannedLimit, setScannedLimit] = useState(250);

  const [sortBy, setSortBy] = useState<ScannerSortField>('alphaPct');
  const [sortAsc, setSortAsc] = useState(false);

  const [previewSortBy, setPreviewSortBy] = useState<PreviewSortField>('marketCap');
  const [previewSortAsc, setPreviewSortAsc] = useState(false);

  const [scannedRows, setScannedRows] = useState<ScannedRow[]>([]);
  const scanAbortRef = useRef<AbortController | null>(null);
  const listReqIdRef = useRef(0);
  const snapshotReqIdRef = useRef(0);
  const activeListPromiseRef = useRef<Promise<MarketCandidate[]> | null>(null);

  const isDefaultParams = useMemo(
    () => isDefaultScannerParams(range, interval, regConfig, btConfig),
    [range, interval, regConfig, btConfig],
  );
  const paramSig = useMemo(
    () => JSON.stringify([range, interval, regConfig, btConfig]),
    [range, interval, regConfig, btConfig],
  );
  const prevParamSigRef = useRef<string | null>(null);

  const currency = region === 'US' ? 'USD' : 'KRW';

  const formatCap = (val: number, isEtf = false): string => {
    if (region === 'KR') return formatEokWon(val);
    return formatUsdScale(val, isEtf);
  };

  const formatTrdVal = (val: number, isEtf = false): string => {
    if (region === 'KR') return formatEokWon(val);
    return formatUsdScale(val, isEtf);
  };

  const loadMarketList = (
    targetRegion: MarketRegion,
    refresh = false,
  ): Promise<MarketCandidate[]> => {
    const reqId = ++listReqIdRef.current;
    setListLoading(true);
    setErrorMsg(null);
    const refreshFlag = refresh ? '1' : '0';

    const task = (async (): Promise<MarketCandidate[]> => {
      try {
        if (targetRegion === 'KR') {
          const [kospiResp, kosdaqResp] = await Promise.all([
            fetch(`/api/kr-market-list?market=KOSPI&refresh=${refreshFlag}`),
            fetch(`/api/kr-market-list?market=KOSDAQ&refresh=${refreshFlag}`),
          ]);
          if (!kospiResp.ok || !kosdaqResp.ok) throw new Error('시장 목록 응답 오류');
          const [kospiData, kosdaqData] = (await Promise.all([
            kospiResp.json(),
            kosdaqResp.json(),
          ])) as [{items?: RawKrMarketItem[]}, {items?: RawKrMarketItem[]}];
          if (reqId !== listReqIdRef.current) return [];

          const normalized = normalizeKrMarketItems([
            ...(kospiData.items ?? []),
            ...(kosdaqData.items ?? []),
          ]);
          setMarketList(normalized);
          return normalized;
        }

        const firstResp = await fetch(`/api/us-market-list?part=1&refresh=${refreshFlag}`);
        if (!firstResp.ok) throw new Error('시장 목록 응답 오류');
        const firstData = (await firstResp.json()) as {
          items?: RawUsMarketItem[];
          totalStockPages?: number;
          hasMoreParts?: boolean;
        };
        if (reqId !== listReqIdRef.current) return [];

        const allRawItems: RawUsMarketItem[] = [...(firstData.items ?? [])];
        if (firstData.hasMoreParts && firstData.totalStockPages && firstData.totalStockPages > 35) {
          const totalParts = Math.min(10, Math.ceil(firstData.totalStockPages / 35));
          const extraCalls: Array<Promise<{items?: RawUsMarketItem[]} | null>> = [];
          for (let part = 2; part <= totalParts; part++) {
            extraCalls.push(
              fetch(`/api/us-market-list?part=${part}&refresh=${refreshFlag}`)
                .then((r) => (r.ok ? (r.json() as Promise<{items?: RawUsMarketItem[]}>) : null))
                .catch(() => null),
            );
          }
          const extraPayloads = await Promise.all(extraCalls);
          if (reqId !== listReqIdRef.current) return [];
          for (const payload of extraPayloads) {
            if (payload?.items) {
              allRawItems.push(...payload.items);
            }
          }
        }

        const normalized = normalizeUsMarketItems(allRawItems);
        setMarketList(normalized);
        return normalized;
      } catch {
        if (reqId !== listReqIdRef.current) return [];
        setErrorMsg(
          targetRegion === 'US'
            ? '미국시장(NASDAQ·NYSE·AMEX) 전종목·ETF 목록을 불러오지 못했습니다.'
            : '코스피·코스닥 전종목·ETF 시세 목록을 불러오지 못했습니다.',
        );
        return [];
      } finally {
        if (reqId === listReqIdRef.current) {
          setListLoading(false);
        }
      }
    })();

    activeListPromiseRef.current = task;
    return task;
  };

  const stockCount = useMemo(
    () => marketList.filter((m) => m.stockEndType === 'stock').length,
    [marketList],
  );
  const etfCount = useMemo(
    () => marketList.filter((m) => m.stockEndType === 'etf').length,
    [marketList],
  );

  const filteredCandidates = useMemo(() => {
    const base = filterMarketCandidates(marketList, {
      marketFilter,
      typeFilter,
      excludeHalted,
      minCap,
      minTrdVal,
    });
    return sortCandidateRows(base, previewSortBy, previewSortAsc);
  }, [
    marketList,
    marketFilter,
    typeFilter,
    excludeHalted,
    minCap,
    minTrdVal,
    previewSortBy,
    previewSortAsc,
  ]);

  const stopBatchScan = () => {
    scanAbortRef.current?.abort();
  };

  const runBatchScan = async (
    overrideTargets?: MarketCandidate[],
    overrideRegion?: MarketRegion,
  ) => {
    const targets = overrideTargets ?? filteredCandidates;
    if (targets.length === 0) return;

    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;

    const scanRegion = overrideRegion ?? region;
    setScanLoading(true);
    setErrorMsg(null);
    setSnapshotMeta(null);
    if (!overrideTargets) {
      setSnapshotNotice(null);
    }
    setScannedRows([]);
    setScannedLimit(250);
    setScanProgress({done: 0, total: targets.length});

    const chunks = chunkItems(targets, SCAN_CHUNK_SIZE);
    let completed = 0;

    try {
      await runChunksWithConcurrency(
        chunks,
        async (chunk) => {
          if (controller.signal.aborted) return;

          const allSymbols = chunk.map((t) => t.symbol);
          const stockSymbols = chunk
            .filter((t) => t.stockEndType !== 'etf')
            .map((t) => t.symbol);

          const valuationEndpoint =
            scanRegion === 'US' ? '/api/batch-us-valuation' : '/api/batch-kr-valuation';

          const retryOpts = {
            maxRetries: BATCH_MAX_RETRIES,
            retryDelayMs: BATCH_RETRY_DELAY_MS,
            retryStatuses: [503],
          };

          const ohlcvResp = await fetchWithRetry(
            '/api/batch-ohlcv',
            {
              method: 'POST',
              headers: {'Content-Type': 'application/json'},
              body: JSON.stringify({symbols: allSymbols, range, interval}),
              signal: controller.signal,
            },
            retryOpts,
          );

          if (!ohlcvResp.ok) throw new Error('일괄 스캔 오류');
          const payload = (await ohlcvResp.json()) as {
            results: Record<string, OHLCVBar[]>;
          };

          let valMap: Record<string, ValuationPercentileItem> = {};
          if (stockSymbols.length > 0 && !controller.signal.aborted) {
            const valResp = await fetchWithRetry(
              valuationEndpoint,
              {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({symbols: stockSymbols}),
                signal: controller.signal,
              },
              retryOpts,
            ).catch(() => null);

            if (valResp && valResp.ok) {
              const valPayload = (await valResp.json()) as {
                results?: Record<string, ValuationPercentileItem>;
              };
              valMap = valPayload?.results ?? {};
            }
          }

          const chunkRows: ScannedRow[] = [];
          for (const stock of chunk) {
            const row = buildScannedRow(
              stock,
              payload.results[stock.symbol],
              valMap[stock.symbol],
              regConfig,
              btConfig,
              interval,
            );
            if (row) chunkRows.push(row);
          }

          completed += chunk.length;
          setScanProgress({done: completed, total: targets.length});
          if (chunkRows.length > 0) {
            setScannedRows((prev) => [...prev, ...chunkRows]);
          }
        },
        {
          concurrency: 1,
          delayBetweenChunksMs: BATCH_INTER_CHUNK_DELAY_MS,
          signal: controller.signal,
        },
      );
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setErrorMsg('일괄 OHLCV 조회 및 백테스트 스캔 중 오류가 발생했습니다.');
      }
    } finally {
      setScanLoading(false);
    }
  };

  const loadSnapshotOrFallback = async (
    targetRegion: MarketRegion,
    opts?: {
      autoFallback?: boolean;
      fallbackCandidatesPromise?: Promise<MarketCandidate[]>;
      filterOverrides?: {
        marketFilter: string;
        typeFilter: MarketAssetTypeFilter;
        excludeHalted: boolean;
        minCap: number;
        minTrdVal: number;
        previewSortBy: PreviewSortField;
        previewSortAsc: boolean;
      };
    },
  ): Promise<boolean> => {
    const snapReqId = ++snapshotReqIdRef.current;
    setSnapshotLoading(true);
    setSnapshotNotice(null);

    const runFallbackIfRequested = async () => {
      if (snapReqId === snapshotReqIdRef.current) {
        setSnapshotLoading(false);
      }
      if (!opts?.autoFallback) return;
      const candidatePool = opts.fallbackCandidatesPromise
        ? await opts.fallbackCandidatesPromise
        : marketList;
      if (snapReqId !== snapshotReqIdRef.current) return;
      const f = opts.filterOverrides ?? {
        marketFilter,
        typeFilter,
        excludeHalted,
        minCap,
        minTrdVal,
        previewSortBy,
        previewSortAsc,
      };
      const fallbackTargets = sortCandidateRows(
        filterMarketCandidates(candidatePool, {
          marketFilter: f.marketFilter,
          typeFilter: f.typeFilter,
          excludeHalted: f.excludeHalted,
          minCap: f.minCap,
          minTrdVal: f.minTrdVal,
        }),
        f.previewSortBy,
        f.previewSortAsc,
      );
      if (fallbackTargets.length > 0) {
        await runBatchScan(fallbackTargets, targetRegion);
      }
    };

    try {
      const resp = await fetch(`/api/snapshot?market=${targetRegion.toLowerCase()}`);
      if (snapReqId !== snapshotReqIdRef.current) return false;

      if (resp.ok) {
        const payload = (await resp.json()) as Partial<MarketSnapshotPayload>;
        if (Array.isArray(payload.rows) && payload.rows.length > 0 && payload.generatedAt) {
          const normalizedRows = normalizeSnapshotScannedRows(payload.rows);
          setScannedRows(normalizedRows);
          setScannedLimit(250);
          setSnapshotMeta({
            generatedAt: payload.generatedAt,
            market: targetRegion,
            count: normalizedRows.length,
          });
          setScanProgress(null);
          setErrorMsg(null);
          setSnapshotLoading(false);
          return true;
        }
      }

      setSnapshotMeta(null);
      setSnapshotNotice(
        resp.status === 404
          ? '정적 스냅샷이 아직 생성되지 않아 실시간 청크 스캔으로 자동 전환합니다.'
          : '정적 스냅샷을 불러오지 못해 실시간 청크 스캔으로 자동 전환합니다.',
      );

      await runFallbackIfRequested();
      return false;
    } catch {
      if (snapReqId !== snapshotReqIdRef.current) return false;
      setSnapshotMeta(null);
      setSnapshotNotice('정적 스냅샷을 불러오지 못해 실시간 청크 스캔으로 자동 전환합니다.');
      await runFallbackIfRequested();
      return false;
    } finally {
      if (snapReqId === snapshotReqIdRef.current) {
        setSnapshotLoading(false);
      }
    }
  };

  useEffect(() => {
    const listPromise = loadMarketList('KR', false);
    if (isDefaultParams) {
      void loadSnapshotOrFallback('KR', {
        autoFallback: true,
        fallbackCandidatesPromise: listPromise,
      });
    } else {
      setSnapshotNotice(
        '커스텀 기간·봉·파라미터가 선택되었습니다. "실시간 재스캔" 버튼을 눌러 현재 설정으로 스캔하세요.',
      );
    }
    return () => {
      snapshotReqIdRef.current++;
      scanAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (prevParamSigRef.current === null || prevParamSigRef.current === paramSig) {
      prevParamSigRef.current = paramSig;
      return;
    }
    prevParamSigRef.current = paramSig;

    scanAbortRef.current?.abort();
    setScanLoading(false);
    setScanProgress(null);

    if (!isDefaultParams) {
      snapshotReqIdRef.current++;
      setSnapshotLoading(false);
      setSnapshotMeta(null);
      setScannedRows([]);
      setSnapshotNotice(
        '커스텀 기간·봉·파라미터가 적용되었습니다. "실시간 재스캔" 버튼을 눌러 현재 조건으로 스캔하세요.',
      );
      return;
    }

    setSnapshotNotice(null);
    void loadSnapshotOrFallback(region, {
      autoFallback: true,
      fallbackCandidatesPromise: activeListPromiseRef.current ?? Promise.resolve(marketList),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramSig]);

  const handleRegionSwitch = (nextRegion: MarketRegion) => {
    if (nextRegion === region) return;
    scanAbortRef.current?.abort();
    snapshotReqIdRef.current++;
    setScanLoading(false);
    setSnapshotLoading(false);
    setScanProgress(null);
    setScannedRows([]);
    setScannedLimit(250);
    setMarketList([]);
    setSnapshotMeta(null);
    setSnapshotNotice(null);
    setRegion(nextRegion);
    setMarketFilter('ALL');
    setTypeFilter('ALL');
    setSignalFilter('ALL');
    setPreviewLimit(100);
    setPreviewSortBy('marketCap');
    setPreviewSortAsc(false);

    const nextMinCap = nextRegion === 'KR' ? 5000 : 20000;
    const nextMinTrdVal = 50;
    setMinCap(nextMinCap);
    setMinTrdVal(nextMinTrdVal);

    const listPromise = loadMarketList(nextRegion, false);
    if (isDefaultParams) {
      void loadSnapshotOrFallback(nextRegion, {
        autoFallback: true,
        fallbackCandidatesPromise: listPromise,
        filterOverrides: {
          marketFilter: 'ALL',
          typeFilter: 'ALL',
          excludeHalted,
          minCap: nextMinCap,
          minTrdVal: nextMinTrdVal,
          previewSortBy: 'marketCap',
          previewSortAsc: false,
        },
      });
    } else {
      setSnapshotNotice(
        '커스텀 기간·봉·파라미터가 적용되었습니다. "실시간 재스캔" 버튼을 눌러 현재 조건으로 스캔하세요.',
      );
    }
  };

  const displayedRows = useMemo(() => {
    const base = scannedRows.filter((r) => {
      if (marketFilter !== 'ALL' && r.market !== marketFilter) return false;
      if (typeFilter !== 'ALL' && r.stockEndType !== typeFilter) return false;
      if (excludeHalted && r.tradeStop) return false;
      if (r.marketCap < minCap) return false;
      if (r.tradingValue < minTrdVal) return false;
      if (signalFilter === 'LONG') return r.position === 'LONG';
      if (signalFilter === 'SHORT') return r.position === 'SHORT';
      if (signalFilter === 'ALPHA') return r.alphaPct > 0;
      if (signalFilter === 'UNDERVALUED') {
        return (
          (r.perPct !== null && r.perPct <= -40) ||
          (r.pbrPct !== null && r.pbrPct <= -40)
        );
      }
      if (signalFilter === 'REG_LOW') {
        return r.regOverlayPct !== null && r.regOverlayPct <= 25;
      }
      return true;
    });
    return sortScannedRows(base, sortBy, sortAsc);
  }, [
    scannedRows,
    marketFilter,
    typeFilter,
    excludeHalted,
    minCap,
    minTrdVal,
    signalFilter,
    sortBy,
    sortAsc,
  ]);

  const visibleScannedRows = useMemo(
    () => displayedRows.slice(0, scannedLimit),
    [displayedRows, scannedLimit],
  );

  const toggleSort = (col: ScannerSortField) => {
    if (sortBy === col) {
      setSortAsc((v) => !v);
    } else {
      setSortBy(col);
      setSortAsc(getDefaultScannerSortAsc(col));
    }
  };

  const togglePreviewSort = (col: PreviewSortField) => {
    if (previewSortBy === col) {
      setPreviewSortAsc((v) => !v);
    } else {
      setPreviewSortBy(col);
      setPreviewSortAsc(col === 'name' || col === 'market');
    }
  };

  const selectCandidate = (item: MarketCandidate) => {
    onSelectStock({
      symbol: item.symbol,
      displayCode: item.displayCode,
      name: item.name,
      market: item.stockEndType === 'etf' ? 'ETF' : item.market,
      currency,
      isDomestic: region === 'KR',
    });
  };

  const marketChoices =
    region === 'KR'
      ? (['ALL', 'KOSPI', 'KOSDAQ'] as const)
      : (['ALL', 'NASDAQ', 'NYSE', 'AMEX'] as const);

  const capPresets =
    region === 'KR'
      ? [
          {label: '10조+', cap: 100000, trd: 100},
          {label: '1조+', cap: 10000, trd: 50},
          {label: '5,000억+', cap: 5000, trd: 50},
          {label: '전종목', cap: 0, trd: 0},
        ]
      : [
          {label: '$100B+', cap: 100000, trd: 100},
          {label: '$20B+', cap: 20000, trd: 50},
          {label: '$10B+', cap: 10000, trd: 20},
          {label: '전종목', cap: 0, trd: 0},
        ];

  const candleColors = getCandleColors(candlePalette);
  const progressPct =
    scanProgress && scanProgress.total > 0
      ? Math.min(100, Math.round((scanProgress.done / scanProgress.total) * 100))
      : 0;

  return (
    <div className="space-y-3 sm:space-y-4">
      {/* Scanner Filter & Batch Run Bar */}
      <section className="p-3 sm:p-4 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#0D1219] space-y-3">
        {/* Top Region Switch + Title + Action Buttons */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="스캔 시장 국가 선택"
                className="inline-flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#0B0F14] rounded-md border border-slate-200 dark:border-slate-800 shrink-0"
              >
                <button
                  type="button"
                  onClick={() => handleRegionSwitch('KR')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-[4px] cursor-pointer whitespace-nowrap transition-colors ${
                    region === 'KR'
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <span>한국시장 (KR)</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleRegionSwitch('US')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-[4px] cursor-pointer whitespace-nowrap transition-colors ${
                    region === 'US'
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Globe2 className="w-3.5 h-3.5" />
                  <span>미국시장 (US)</span>
                </button>
              </div>

              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {region === 'KR'
                  ? '코스피·코스닥 전종목 · ETF 퀀트 스캐너'
                  : '미국 (NASDAQ·NYSE·AMEX) 전종목 · ETF 퀀트 스캐너'}
              </h2>
              <span className="text-[11px] text-blue-600 dark:text-blue-400">
                스캔 기준:{' '}
                <span className="font-mono">
                  {rangeToLabel(range)} {intervalToKorean(interval)}
                </span>
              </span>
              {snapshotMeta && (
                <span
                  data-testid="snapshot-badge"
                  className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono rounded border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                >
                  스냅샷 기준: {formatSnapshotTimestamp(snapshotMeta.generatedAt)}
                </span>
              )}
              {snapshotLoading && (
                <span className="text-[11px] text-blue-600 dark:text-blue-400">
                  스냅샷 불러오는 중...
                </span>
              )}
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400">
              {listLoading ? (
                <span>
                  {region === 'US'
                    ? '미국 상장 주식·ETF 전체 목록을 불러오는 중입니다...'
                    : '코스피·코스닥 전체 종목·ETF 목록을 불러오는 중입니다...'}
                </span>
              ) : (
                <>
                  상장 주식 {stockCount.toLocaleString('ko-KR')} + ETF{' '}
                  {etfCount.toLocaleString('ko-KR')} (전체{' '}
                  {marketList.length.toLocaleString('ko-KR')}) 중 조건 통과{' '}
                  <strong className="font-mono text-slate-800 dark:text-slate-200">
                    {filteredCandidates.length.toLocaleString('ko-KR')}개
                  </strong>{' '}
                  · {region === 'US' ? 'SEC 10-K·Naver' : 'WiseReport·Naver'} 기반 PER·PBR·Reg 분위 산출
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadMarketList(region, true)}
              disabled={listLoading || scanLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-800 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${listLoading ? 'animate-spin' : ''}`} />
              <span>시세 목록 갱신</span>
            </button>
            {scanLoading ? (
              <button
                type="button"
                onClick={stopBatchScan}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-rose-600 hover:bg-rose-700 rounded-md cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                <span>
                  스캔 중지 ({scanProgress?.done.toLocaleString('ko-KR') ?? 0} /{' '}
                  {scanProgress?.total.toLocaleString('ko-KR') ?? 0})
                </span>
              </button>
            ) : (
              <>
                {isDefaultParams && (
                  <button
                    type="button"
                    onClick={() =>
                      void loadSnapshotOrFallback(region, {
                        autoFallback: true,
                        fallbackCandidatesPromise:
                          activeListPromiseRef.current ?? Promise.resolve(marketList),
                      })
                    }
                    disabled={snapshotLoading}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 rounded-md cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${snapshotLoading ? 'animate-spin' : ''}`} />
                    <span>스냅샷 조회</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void runBatchScan()}
                  disabled={listLoading || filteredCandidates.length === 0}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>실시간 재스캔</span>
                </button>
              </>
            )}
          </div>
        </div>

        {snapshotNotice && (
          <div className="px-3 py-2 border border-amber-500/30 rounded-md bg-amber-500/10 text-xs text-amber-700 dark:text-amber-300">
            {snapshotNotice}
          </div>
        )}

        {scanLoading && scanProgress && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400">
              <span>
                {region === 'US' ? '미국' : '국내'} 시세·회귀·밸류 분위 스캔 진행 중 (
                {scanProgress.done.toLocaleString('ko-KR')} /{' '}
                {scanProgress.total.toLocaleString('ko-KR')})
              </span>
              <span>{progressPct}%</span>
            </div>
            <div className="h-1.5 w-full bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 dark:bg-blue-500 transition-all duration-200"
                style={{width: `${progressPct}%`}}
              />
            </div>
          </div>
        )}

        {/* Filter Controls */}
        <div className="flex flex-wrap items-center gap-2 sm:gap-3 pt-2 border-t border-slate-100 dark:border-slate-800/70 text-xs">
          <div
            className="flex items-center gap-1 overflow-x-auto max-w-full"
            role="group"
            aria-label="시장 구분"
          >
            {marketChoices.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMarketFilter(m)}
                className={`px-2.5 py-1 rounded border cursor-pointer whitespace-nowrap shrink-0 ${
                  marketFilter === m
                    ? 'border-blue-500 bg-blue-600 text-white'
                    : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                }`}
              >
                {m === 'ALL' ? '전체 시장' : m}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1" role="group" aria-label="상품 구분">
            {(
              [
                {id: 'ALL', label: '전체'},
                {id: 'stock', label: '주식'},
                {id: 'etf', label: 'ETF'},
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTypeFilter(t.id)}
                className={`px-2.5 py-1 rounded border cursor-pointer whitespace-nowrap ${
                  typeFilter === t.id
                    ? 'border-blue-500 bg-blue-600 text-white'
                    : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <span>{region === 'KR' ? '최소 시총(억):' : '최소 시총($M):'}</span>
              <input
                type="number"
                min={0}
                step={region === 'KR' ? 1000 : 5000}
                value={minCap}
                onChange={(e) => setMinCap(Math.max(0, Number(e.target.value) || 0))}
                className="w-24 px-2 py-1 font-mono bg-slate-100 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 rounded"
              />
            </label>

            <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <span>{region === 'KR' ? '최소 거래대금(억):' : '최소 거래대금($M):'}</span>
              <input
                type="number"
                min={0}
                step={10}
                value={minTrdVal}
                onChange={(e) => setMinTrdVal(Math.max(0, Number(e.target.value) || 0))}
                className="w-20 px-2 py-1 font-mono bg-slate-100 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 rounded"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="시총 필터 프리셋">
            {capPresets.map((p) => {
              const active = minCap === p.cap && minTrdVal === p.trd;
              return (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    setMinCap(p.cap);
                    setMinTrdVal(p.trd);
                  }}
                  className={`px-2 py-1 text-[11px] rounded border cursor-pointer whitespace-nowrap ${
                    active
                      ? 'border-blue-500/70 bg-blue-500/15 text-blue-600 dark:text-blue-400 font-semibold'
                      : 'border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={excludeHalted}
              onChange={(e) => setExcludeHalted(e.target.checked)}
              className="accent-blue-600"
            />
            <span>거래정지 제외</span>
          </label>
        </div>
      </section>

      {errorMsg && (
        <div className="p-3 border border-red-500/30 rounded-lg bg-red-500/10 text-xs text-red-500">
          {errorMsg}
        </div>
      )}

      {/* Results Section */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#0D1219] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2.5 border-b border-slate-200 dark:border-slate-800/80">
          <div className="text-xs font-semibold text-slate-900 dark:text-white">
            {scannedRows.length > 0
              ? `${region === 'US' ? '미국' : '한국'} 백테스트 · 밸류·회귀 분위 랭킹 (${displayedRows.length.toLocaleString('ko-KR')}개)`
              : `${region === 'US' ? '미국' : '한국'} 조건 통과 목록 (${Math.min(previewLimit, filteredCandidates.length).toLocaleString('ko-KR')} / ${filteredCandidates.length.toLocaleString('ko-KR')}개 — 일괄 스캔으로 전수 분석)`}
          </div>

          {scannedRows.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 text-[11px]">
              {(
                [
                  {id: 'ALL', label: '전체'},
                  {id: 'LONG', label: 'LONG 포지션'},
                  {id: 'SHORT', label: 'SHORT 포지션'},
                  {id: 'ALPHA', label: '알파 > 0'},
                  {id: 'UNDERVALUED', label: '저PER·PBR (≤-40%)'},
                  {id: 'REG_LOW', label: 'Reg 하단 (≤25%)'},
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSignalFilter(f.id)}
                  className={`px-2 py-1 rounded border cursor-pointer whitespace-nowrap ${
                    signalFilter === f.id
                      ? 'border-blue-500 bg-blue-600 text-white'
                      : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Mobile Sort Control (< 768px) */}
        <div className="md:hidden flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-100 dark:border-slate-800/70 bg-slate-50/70 dark:bg-[#11161D] text-xs">
          <span className="text-[11px] text-slate-500 dark:text-slate-400 shrink-0">정렬 기준</span>
          <div className="flex items-center gap-1.5 min-w-0">
            {scannedRows.length > 0 ? (
              <>
                <select
                  aria-label="모바일 스캔 결과 정렬 기준"
                  value={sortBy}
                  onChange={(e) => {
                    const col = e.target.value as ScannerSortField;
                    setSortBy(col);
                    setSortAsc(getDefaultScannerSortAsc(col));
                  }}
                  className="px-2 py-1 text-xs rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F14] text-slate-800 dark:text-slate-100"
                >
                  {SCAN_SORT_OPTIONS.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setSortAsc((v) => !v)}
                  aria-label={sortAsc ? '오름차순 (클릭 시 내림차순)' : '내림차순 (클릭 시 오름차순)'}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F14] text-slate-700 dark:text-slate-200 cursor-pointer shrink-0"
                >
                  {sortAsc ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />}
                  <span>{sortAsc ? '오름' : '내림'}</span>
                </button>
              </>
            ) : (
              <>
                <select
                  aria-label="모바일 후보 목록 정렬 기준"
                  value={previewSortBy}
                  onChange={(e) => {
                    const col = e.target.value as PreviewSortField;
                    setPreviewSortBy(col);
                    setPreviewSortAsc(col === 'name' || col === 'market');
                  }}
                  className="px-2 py-1 text-xs rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F14] text-slate-800 dark:text-slate-100"
                >
                  {PREVIEW_SORT_OPTIONS.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setPreviewSortAsc((v) => !v)}
                  aria-label={previewSortAsc ? '오름차순 (클릭 시 내림차순)' : '내림차순 (클릭 시 오름차순)'}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F14] text-slate-700 dark:text-slate-200 cursor-pointer shrink-0"
                >
                  {previewSortAsc ? (
                    <ArrowUp className="w-3.5 h-3.5" />
                  ) : (
                    <ArrowDown className="w-3.5 h-3.5" />
                  )}
                  <span>{previewSortAsc ? '오름' : '내림'}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Mobile Card View (< 768px) */}
        <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800/70">
          {scannedRows.length > 0 ? (
            displayedRows.length === 0 ? (
              <div className="py-10 px-4 text-center text-xs text-slate-500">
                선택한 필터 조건에 해당하는 종목이 없습니다.
              </div>
            ) : (
              <>
                {visibleScannedRows.map((row) => (
                  <button
                    key={row.symbol}
                    type="button"
                    onClick={() => selectCandidate(row)}
                    className="w-full text-left p-3 hover:bg-blue-500/5 active:bg-blue-500/10 space-y-2 cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {row.name}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 truncate">
                          {row.displayCode} · {row.market}
                          {row.stockEndType === 'etf' && (
                            <span className="ml-1 text-amber-600 dark:text-amber-400 font-semibold">
                              · ETF
                            </span>
                          )}{' '}
                          · {formatCap(row.marketCap, row.stockEndType === 'etf')}
                        </div>
                      </div>
                      <div className="text-right font-mono tabular-nums shrink-0">
                        <div className="text-sm font-bold text-slate-900 dark:text-white">
                          {formatPrice(row.closePrice, currency)}
                        </div>
                        <div
                          className={`text-[11px] ${
                            row.changePct >= 0 ? candleColors.upClass : candleColors.downClass
                          }`}
                        >
                          {formatPct(row.changePct, 2)}
                        </div>
                      </div>
                    </div>

                    {/* Quant & Percentile Summary Grid */}
                    <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono tabular-nums">
                      <div className="p-1.5 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800/80">
                        <div className="text-[10px] font-sans text-slate-500">PER 위치</div>
                        <div>
                          <span className={getSignedBandColorClass(row.perPct)}>
                            {formatSignedBandPos(row.perPct)}
                          </span>
                        </div>
                      </div>
                      <div className="p-1.5 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800/80">
                        <div className="text-[10px] font-sans text-slate-500">PBR 위치</div>
                        <div>
                          <span className={getSignedBandColorClass(row.pbrPct)}>
                            {formatSignedBandPos(row.pbrPct)}
                          </span>
                        </div>
                      </div>
                      <div className="p-1.5 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800/80">
                        <div className="text-[10px] font-sans text-slate-500">EPS성장(E)</div>
                        <div className={getEpsGrowthDisplay(row, currency).className}>
                          {getEpsGrowthDisplay(row, currency).text}
                        </div>
                      </div>
                      <div className="p-1.5 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800/80">
                        <div className="text-[10px] font-sans text-slate-500">Reg 분위</div>
                        <div className={getPctColorClass(row.regOverlayPct)}>
                          {row.regOverlayPct !== null ? `${row.regOverlayPct.toFixed(1)}%` : '—'}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      <div className="flex items-center gap-2">
                        <span
                          className={`font-semibold ${
                            row.position === 'LONG'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : row.position === 'SHORT'
                                ? 'text-red-500 dark:text-red-400'
                                : 'text-slate-400'
                          }`}
                        >
                          {row.position}
                        </span>
                        <span
                          className={
                            row.totalReturnPct >= 0
                              ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                              : 'text-red-500 dark:text-red-400 font-semibold'
                          }
                        >
                          수익 {formatPct(row.totalReturnPct, 1)}
                        </span>
                        <span
                          className={
                            row.alphaPct >= 0 ? 'text-blue-600 dark:text-blue-400 font-semibold' : ''
                          }
                        >
                          알파 {row.alphaPct > 0 ? '+' : ''}
                          {row.alphaPct.toFixed(1)}%p
                        </span>
                      </div>
                      <span className="text-slate-500">
                        R² {row.activeRSquared.toFixed(2)} · MDD {formatPct(row.mddPct, 1)}
                      </span>
                    </div>
                  </button>
                ))}
                {displayedRows.length > scannedLimit && (
                  <div className="flex items-center justify-center py-2.5 bg-slate-50/60 dark:bg-[#0B0F14]/60 text-xs">
                    <button
                      type="button"
                      onClick={() => setScannedLimit((n) => n + 250)}
                      className="text-blue-600 dark:text-blue-400 hover:underline font-medium cursor-pointer"
                    >
                      +250개 더 보기 ({(displayedRows.length - scannedLimit).toLocaleString('ko-KR')}개 남음)
                    </button>
                  </div>
                )}
              </>
            )
          ) : (
            <>
              {filteredCandidates.slice(0, previewLimit).map((item) => (
                <button
                  key={item.symbol}
                  type="button"
                  onClick={() => selectCandidate(item)}
                  className="w-full text-left flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-blue-500/5 active:bg-blue-500/10 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {item.name}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 truncate">
                      {item.displayCode} · {item.market}
                      {item.stockEndType === 'etf' && (
                        <span className="ml-1 text-amber-600 dark:text-amber-400 font-semibold">
                          · ETF
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="text-right font-mono tabular-nums shrink-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {formatPrice(item.closePrice, currency)}
                      <span
                        className={`ml-1.5 text-[11px] ${
                          item.changePct >= 0 ? candleColors.upClass : candleColors.downClass
                        }`}
                      >
                        {formatPct(item.changePct, 2)}
                      </span>
                    </div>
                    <div className="text-[10px] font-sans text-slate-500">
                      시총 {formatCap(item.marketCap, item.stockEndType === 'etf')} · 대금{' '}
                      {formatTrdVal(item.tradingValue, item.stockEndType === 'etf')}
                    </div>
                  </div>
                </button>
              ))}
              {filteredCandidates.length > previewLimit && (
                <div className="flex items-center justify-center py-2.5 bg-slate-50/60 dark:bg-[#0B0F14]/60 text-xs">
                  <button
                    type="button"
                    onClick={() => setPreviewLimit((n) => n + 200)}
                    className="text-blue-600 dark:text-blue-400 hover:underline font-medium cursor-pointer"
                  >
                    +200개 더 보기 ({(filteredCandidates.length - previewLimit).toLocaleString('ko-KR')}개 남음)
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Tablet & Desktop Table View (>= 768px) */}
        <div className="hidden md:block overflow-x-auto">
          {scannedRows.length > 0 ? (
            <>
            <table className="w-full text-xs text-right font-mono tabular-nums border-collapse">
              <thead className="bg-slate-50 dark:bg-[#11161D] text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800 whitespace-nowrap">
                <tr>
                  {SCAN_SORT_OPTIONS.map((col) => {
                    const active = sortBy === col.key;
                    return (
                      <th
                        key={col.key}
                        aria-sort={
                          active ? (sortAsc ? 'ascending' : 'descending') : 'none'
                        }
                        className={`py-2.5 ${col.pad} ${
                          col.align === 'left' ? 'text-left' : 'text-right'
                        } font-sans font-medium`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleSort(col.key)}
                          title={`${col.label} 정렬`}
                          className={`inline-flex items-center gap-0.5 cursor-pointer transition-colors hover:text-slate-900 dark:hover:text-white ${
                            col.align === 'left' ? 'justify-start' : 'justify-end'
                          } ${active ? 'text-blue-600 dark:text-blue-400 font-semibold' : ''}`}
                        >
                          <span>{col.label}</span>
                          {active &&
                            (sortAsc ? (
                              <ArrowUp className="w-3 h-3 shrink-0" />
                            ) : (
                              <ArrowDown className="w-3 h-3 shrink-0" />
                            ))}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {displayedRows.length === 0 ? (
                  <tr>
                    <td colSpan={SCAN_SORT_OPTIONS.length} className="py-10 text-center font-sans text-slate-500">
                      선택한 필터 조건에 해당하는 종목이 없습니다.
                    </td>
                  </tr>
                ) : (
                  visibleScannedRows.map((row) => (
                    <tr
                      key={row.symbol}
                      onClick={() => selectCandidate(row)}
                      className="hover:bg-blue-500/5 dark:hover:bg-blue-500/10 cursor-pointer"
                    >
                      <td className="text-left pl-3 pr-2 py-2 font-sans whitespace-nowrap max-w-[210px]">
                        <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                          {row.name}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500">
                          {row.displayCode} · {row.market}
                          {row.stockEndType === 'etf' && (
                            <span className="ml-1 text-amber-600 dark:text-amber-400 font-semibold">
                              · ETF
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap">
                        <div>{formatPrice(row.closePrice, currency)}</div>
                        <div
                          className={`text-[10px] ${
                            row.changePct >= 0 ? candleColors.upClass : candleColors.downClass
                          }`}
                        >
                          {formatPct(row.changePct, 2)}
                        </div>
                      </td>
                      <td className="px-2 py-2 font-sans whitespace-nowrap">
                        {formatCap(row.marketCap, row.stockEndType === 'etf')}
                      </td>
                      <td className="px-2 py-2 font-semibold whitespace-nowrap">
                        <span
                          className={
                            row.position === 'LONG'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : row.position === 'SHORT'
                                ? 'text-red-500 dark:text-red-400'
                                : 'text-slate-400'
                          }
                        >
                          {row.position}
                        </span>
                      </td>
                      <td
                        className={`px-2 py-2 font-semibold whitespace-nowrap ${
                          row.totalReturnPct >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-red-500 dark:text-red-400'
                        }`}
                      >
                        {formatPct(row.totalReturnPct, 1)}
                      </td>
                      <td
                        className={`px-2 py-2 font-semibold whitespace-nowrap ${
                          row.alphaPct >= 0
                            ? 'text-blue-600 dark:text-blue-400'
                            : 'text-slate-500'
                        }`}
                      >
                        {row.alphaPct > 0 ? '+' : ''}
                        {row.alphaPct.toFixed(1)}%p
                      </td>
                      <td
                        className={`px-2 py-2 whitespace-nowrap ${
                          row.activeSlopePct >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-red-500 dark:text-red-400'
                        }`}
                      >
                        {formatPct(row.activeSlopePct, 3)}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap">
                        {row.activeRSquared.toFixed(3)}
                      </td>
                      <td
                        className="px-2 py-2 whitespace-nowrap"
                        title={
                          row.stockEndType === 'etf'
                            ? 'ETF 상품은 PER 데이터를 제공하지 않습니다.'
                            : row.annualSpan
                              ? `연도기준 ${row.annualCount}개년 (${row.annualSpan}) PER 밴드 위치 (-100% 하단 ~ +100% 상단)`
                              : '연도기준 PER 밴드 위치'
                        }
                      >
                        {row.perPct !== null ? (
                          <>
                            <span className={getSignedBandColorClass(row.perPct)}>
                              {formatSignedBandPos(row.perPct)}
                            </span>
                            {row.perMult !== null && (
                              <span className="ml-1 text-[10px] text-slate-400 dark:text-slate-500">
                                ({row.perMult.toFixed(1)}x)
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500">—</span>
                        )}
                      </td>
                      <td
                        className="px-2 py-2 whitespace-nowrap"
                        title={
                          row.stockEndType === 'etf'
                            ? 'ETF 상품은 PBR 데이터를 제공하지 않습니다.'
                            : row.annualSpan
                              ? `연도기준 ${row.annualCount}개년 (${row.annualSpan}) PBR 밴드 위치 (-100% 하단 ~ +100% 상단)`
                              : '연도기준 PBR 밴드 위치'
                        }
                      >
                        {row.pbrPct !== null ? (
                          <>
                            <span className={getSignedBandColorClass(row.pbrPct)}>
                              {formatSignedBandPos(row.pbrPct)}
                            </span>
                            {row.pbrMult !== null && (
                              <span className="ml-1 text-[10px] text-slate-400 dark:text-slate-500">
                                ({row.pbrMult.toFixed(2)}x)
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500">—</span>
                        )}
                      </td>
                      {(() => {
                        const epsDisplay = getEpsGrowthDisplay(row, currency);
                        return (
                          <td
                            className="px-2 py-2 whitespace-nowrap"
                            title={epsDisplay.title}
                          >
                            <span className={epsDisplay.className}>{epsDisplay.text}</span>
                          </td>
                        );
                      })()}
                      <td
                        className="px-2 py-2 whitespace-nowrap"
                        title={
                          row.regOverlayPct !== null && row.bandPosPct !== null
                            ? `회귀 채널(Reg Overlay) 역사적 상대분위 ${row.regOverlayPct.toFixed(1)}% · 현재 밴드 내 위치 ${row.bandPosPct.toFixed(1)}% (0%=하단, 50%=중심선, 100%=상단)`
                            : '회귀 채널 위치 산출 불가'
                        }
                      >
                        {row.regOverlayPct !== null ? (
                          <>
                            <span className={getPctColorClass(row.regOverlayPct)}>
                              {row.regOverlayPct.toFixed(1)}%
                            </span>
                            {row.bandPosPct !== null && (
                              <span className="ml-1 text-[10px] text-slate-400 dark:text-slate-500">
                                ({Math.round(row.bandPosPct)}%)
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500">—</span>
                        )}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap">{row.rvol.toFixed(2)}x</td>
                      <td className="px-2 py-2 whitespace-nowrap">{row.winRatePct.toFixed(1)}%</td>
                      <td className="pl-2 pr-3 py-2 text-red-500 dark:text-red-400 whitespace-nowrap">
                        {formatPct(row.mddPct, 1)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            {displayedRows.length > scannedLimit && (
              <div className="flex items-center justify-center gap-3 py-2.5 border-t border-slate-100 dark:border-slate-800/60 bg-slate-50/60 dark:bg-[#0B0F14]/60 text-xs">
                <button
                  type="button"
                  onClick={() => setScannedLimit((n) => n + 250)}
                  className="text-blue-600 dark:text-blue-400 hover:underline font-medium cursor-pointer"
                >
                  +250개 더 보기 ({(displayedRows.length - scannedLimit).toLocaleString('ko-KR')}개 남음)
                </button>
              </div>
            )}
          </>
          ) : (
            <>
              <table className="w-full text-xs text-right font-mono tabular-nums border-collapse">
                <thead className="bg-slate-50 dark:bg-[#11161D] text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800 whitespace-nowrap">
                  <tr>
                    {PREVIEW_SORT_OPTIONS.map((col) => {
                      const active = previewSortBy === col.key;
                      return (
                        <th
                          key={col.key}
                          aria-sort={
                            active ? (previewSortAsc ? 'ascending' : 'descending') : 'none'
                          }
                          className={`py-2 ${col.pad} ${
                            col.align === 'left' ? 'text-left' : 'text-right'
                          } font-sans font-medium`}
                        >
                          <button
                            type="button"
                            onClick={() => togglePreviewSort(col.key)}
                            title={`${col.label} 정렬`}
                            className={`inline-flex items-center gap-0.5 cursor-pointer transition-colors hover:text-slate-900 dark:hover:text-white ${
                              col.align === 'left' ? 'justify-start' : 'justify-end'
                            } ${active ? 'text-blue-600 dark:text-blue-400 font-semibold' : ''}`}
                          >
                            <span>{col.label}</span>
                            {active &&
                              (previewSortAsc ? (
                                <ArrowUp className="w-3 h-3 shrink-0" />
                              ) : (
                                <ArrowDown className="w-3 h-3 shrink-0" />
                              ))}
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                  {filteredCandidates.slice(0, previewLimit).map((item) => (
                    <tr
                      key={item.symbol}
                      onClick={() => selectCandidate(item)}
                      className="hover:bg-blue-500/5 dark:hover:bg-blue-500/10 cursor-pointer"
                    >
                      <td className="text-left pl-3 pr-2 py-2 font-sans max-w-[280px]">
                        <div className="truncate">
                          <span className="font-medium text-slate-900 dark:text-slate-100">
                            {item.name}
                          </span>{' '}
                          <span className="text-[11px] font-mono text-slate-500">
                            {item.displayCode}
                          </span>
                        </div>
                      </td>
                      <td className="px-2 py-2 text-slate-500 whitespace-nowrap">
                        {item.market}
                        {item.stockEndType === 'etf' && (
                          <span className="ml-1 text-amber-600 dark:text-amber-400 font-semibold">
                            · ETF
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap">
                        {formatPrice(item.closePrice, currency)}
                      </td>
                      <td
                        className={`px-2 py-2 whitespace-nowrap ${
                          item.changePct >= 0 ? candleColors.upClass : candleColors.downClass
                        }`}
                      >
                        {formatPct(item.changePct, 2)}
                      </td>
                      <td className="px-2 py-2 font-sans whitespace-nowrap">
                        {formatTrdVal(item.tradingValue, item.stockEndType === 'etf')}
                      </td>
                      <td className="pl-2 pr-3 py-2 font-sans whitespace-nowrap">
                        {formatCap(item.marketCap, item.stockEndType === 'etf')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {filteredCandidates.length > previewLimit && (
                <div className="flex items-center justify-center gap-3 py-2.5 border-t border-slate-100 dark:border-slate-800/60 bg-slate-50/60 dark:bg-[#0B0F14]/60 text-xs">
                  <button
                    type="button"
                    onClick={() => setPreviewLimit((n) => n + 200)}
                    className="text-blue-600 dark:text-blue-400 hover:underline font-medium cursor-pointer"
                  >
                    +200개 더 보기 ({(filteredCandidates.length - previewLimit).toLocaleString('ko-KR')}개 남음)
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
};
