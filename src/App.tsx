import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {AlertCircle, RefreshCw} from 'lucide-react';
import {
  computeDynamicRegression,
  DEFAULT_REGRESSION_CONFIG,
  evalSegmentAt,
  type OHLCVBar,
  type RegressionConfig,
} from './utils/regressionEngine';
import {
  DEFAULT_BACKTEST_CONFIG,
  runSlopeBacktest,
  type BacktestConfig,
} from './utils/backtestEngine';
import {
  formatInt,
  formatPct,
  formatPrice,
  getCandleColors,
  intervalToKorean,
  rangeToLabel,
  type CandlePaletteMode,
} from './utils/formatters';
import {Header, type AppTab} from './components/Header';
import {SymbolSearchBar, type SymbolSearchItem} from './components/SymbolSearchBar';
import {
  DEFAULT_DISPLAY,
  RegressionChart,
  type ChartDisplayOptions,
} from './components/RegressionChart';
import {ParameterSidebar} from './components/ParameterSidebar';
import {ValuationBandView} from './components/ValuationBandView';
import {KrMarketScannerView} from './components/KrMarketScannerView';
import {SegmentsView} from './components/SegmentsView';
import {BacktestView} from './components/BacktestView';
import {FormulaView} from './components/FormulaView';
import {ThemeFooter} from './components/ThemeFooter';
import {APP_THEMES, isValidAppTheme, type AppThemeId} from './utils/themes';

const STORAGE_KEY = 'dynregress:prefs:v2';

interface PersistedPrefs {
  isDark?: boolean;
  theme?: AppThemeId;
  candlePalette?: CandlePaletteMode;
  range?: string;
  interval?: string;
  regConfig?: RegressionConfig;
  btConfig?: BacktestConfig;
  display?: ChartDisplayOptions;
  symbolMeta?: SymbolSearchItem;
}

function loadPrefs(): PersistedPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as PersistedPrefs;
  } catch {
    return {};
  }
}

const DEFAULT_SYMBOL: SymbolSearchItem = {
  symbol: '005930',
  displayCode: '005930',
  name: '삼성전자',
  market: '코스피',
  currency: 'KRW',
  isDomestic: true,
};

export default function App() {
  const saved = useMemo(() => loadPrefs(), []);

  const [theme, setTheme] = useState<AppThemeId>(() => {
    if (isValidAppTheme(saved.theme)) return saved.theme;
    return saved.isDark === false ? 'light' : 'dark';
  });
  const isDark = APP_THEMES[theme].isDarkSurface;
  const [candlePalette, setCandlePalette] = useState<CandlePaletteMode>(
    saved.candlePalette ?? 'kr',
  );
  const [activeTab, setActiveTab] = useState<AppTab>('chart');
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );
  const [scannerSidebarOpen, setScannerSidebarOpen] = useState<boolean>(false);

  const [symbolMeta, setSymbolMeta] = useState<SymbolSearchItem>(
    saved.symbolMeta ?? DEFAULT_SYMBOL,
  );
  const [range, setRange] = useState<string>(saved.range ?? '2y');
  const [interval, setInterval] = useState<string>(saved.interval ?? '1d');
  const [bars, setBars] = useState<OHLCVBar[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [regConfig, setRegConfig] = useState<RegressionConfig>(
    saved.regConfig ?? DEFAULT_REGRESSION_CONFIG,
  );
  const [btConfig, setBtConfig] = useState<BacktestConfig>(
    saved.btConfig ?? DEFAULT_BACKTEST_CONFIG,
  );
  const [display, setDisplay] = useState<ChartDisplayOptions>(
    saved.display ?? DEFAULT_DISPLAY,
  );

  const [highlightedSegmentId, setHighlightedSegmentId] = useState<number | null>(null);
  const [focusRequest, setFocusRequest] = useState<{segmentId: number; nonce: number} | null>(
    null,
  );

  // Sync Tailwind dark class and custom theme attribute
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    if (isDark) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [theme, isDark]);

  // Persist user preferences in localStorage
  useEffect(() => {
    try {
      const payload: PersistedPrefs = {
        isDark,
        theme,
        candlePalette,
        range,
        interval,
        regConfig,
        btConfig,
        display,
        symbolMeta,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore quota errors
    }
  }, [isDark, theme, candlePalette, range, interval, regConfig, btConfig, display, symbolMeta]);

  // Responsive desktop/mobile sidebar sync
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const syncViewport = (matches: boolean) => {
      setIsDesktop(matches);
      if (!matches) setSidebarOpen(false);
    };
    syncViewport(mq.matches);
    const onChange = (e: MediaQueryListEvent) => syncViewport(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const activeOpen = activeTab === 'scanner' ? scannerSidebarOpen : sidebarOpen;
    if (!activeOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isDesktop) {
        if (activeTab === 'scanner') setScannerSidebarOpen(false);
        else setSidebarOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTab, sidebarOpen, scannerSidebarOpen, isDesktop]);

  // Live Naver Finance OHLCV fetcher
  const loadOHLCV = useCallback(
    async (item: SymbolSearchItem, nextRange: string, nextInterval: string) => {
      setLoading(true);
      setErrorMsg(null);
      setHighlightedSegmentId(null);

      try {
        const resp = await fetch(
          `/api/ohlcv?symbol=${encodeURIComponent(item.symbol)}&range=${encodeURIComponent(nextRange)}&interval=${encodeURIComponent(nextInterval)}`,
        );
        const data = (await resp.json()) as {
          symbol?: string;
          displayCode?: string;
          name?: string;
          currency?: string;
          market?: string;
          bars?: OHLCVBar[];
          error?: string;
        };
        if (!resp.ok || !Array.isArray(data.bars) || data.bars.length === 0) {
          setErrorMsg(data.error || `${item.name} (${item.symbol}) 시세 데이터를 조회할 수 없습니다.`);
          return;
        }
        setSymbolMeta({
          symbol: data.symbol || item.symbol,
          displayCode: data.displayCode || item.displayCode,
          name: data.name || item.name,
          market: data.market || item.market,
          currency: data.currency || item.currency,
          isDomestic: item.isDomestic,
        });
        setBars(data.bars);
        setBtConfig((prev) => ({...prev, startDate: '', endDate: ''}));
      } catch {
        setErrorMsg('네이버 금융 시세 서버에 연결할 수 없습니다.');
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // Initial real data fetch on mount
  useEffect(() => {
    void loadOHLCV(symbolMeta, range, interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSelectSymbol = useCallback(
    (item: SymbolSearchItem) => {
      setSymbolMeta(item);
      if (activeTab === 'scanner') {
        setActiveTab('chart');
      }
      void loadOHLCV(item, range, interval);
    },
    [activeTab, loadOHLCV, range, interval],
  );

  const handleRangeChange = useCallback(
    (nextRange: string) => {
      setRange(nextRange);
      void loadOHLCV(symbolMeta, nextRange, interval);
    },
    [loadOHLCV, symbolMeta, interval],
  );

  const handleIntervalChange = useCallback(
    (nextInterval: string) => {
      setInterval(nextInterval);
      void loadOHLCV(symbolMeta, range, nextInterval);
    },
    [loadOHLCV, symbolMeta, range],
  );

  const regResult = useMemo(
    () => computeDynamicRegression(bars, regConfig),
    [bars, regConfig],
  );

  const btResult = useMemo(
    () => runSlopeBacktest(bars, regResult.segments, btConfig, interval),
    [bars, regResult.segments, btConfig, interval],
  );

  const handleRegChange = useCallback((patch: Partial<RegressionConfig>) => {
    setRegConfig((prev) => ({...prev, ...patch}));
  }, []);

  const handleBtChange = useCallback((patch: Partial<BacktestConfig>) => {
    setBtConfig((prev) => ({...prev, ...patch}));
  }, []);

  const handleDisplayChange = useCallback((patch: Partial<ChartDisplayOptions>) => {
    setDisplay((prev) => ({...prev, ...patch}));
  }, []);

  const handleResetAll = useCallback(() => {
    setRegConfig(DEFAULT_REGRESSION_CONFIG);
    setBtConfig(DEFAULT_BACKTEST_CONFIG);
    setDisplay(DEFAULT_DISPLAY);
    setHighlightedSegmentId(null);
  }, []);

  const handleJumpToSegment = useCallback((segmentId: number) => {
    setHighlightedSegmentId(segmentId);
    setActiveTab('chart');
    setFocusRequest({segmentId, nonce: Date.now()});
  }, []);

  const handleSelectScannerStock = useCallback(
    (item: SymbolSearchItem) => {
      setSymbolMeta(item);
      setActiveTab('chart');
      void loadOHLCV(item, range, interval);
    },
    [loadOHLCV, range, interval],
  );

  const lastIdx = bars.length - 1;
  const lastBar = bars[lastIdx];
  const prevBar = lastIdx > 0 ? bars[lastIdx - 1] : lastBar;
  const dayChgPct =
    lastBar && prevBar && prevBar.close > 0
      ? ((lastBar.close - prevBar.close) / prevBar.close) * 100
      : 0;
  const lastMetric = regResult.barMetrics[lastIdx];
  const activeSeg = regResult.segments[regResult.segments.length - 1] ?? null;
  const activeEval = activeSeg && lastBar ? evalSegmentAt(activeSeg, lastIdx) : null;
  const bandPosPct =
    activeEval && lastBar && activeEval.upper - activeEval.center > 1e-9
      ? ((lastBar.close - activeEval.center) / (activeEval.upper - activeEval.center)) * 100
      : 0;
  const slopePctPerBar =
    activeSeg && lastBar && lastBar.close > 0 ? (activeSeg.slope / lastBar.close) * 100 : 0;

  const minDate = bars[0]?.dateLabel.slice(0, 10) ?? '';
  const maxDate = lastBar?.dateLabel.slice(0, 10) ?? '';
  const recentSegments = useMemo(
    () => [...regResult.segments].slice(-6).reverse(),
    [regResult.segments],
  );
  const recentTrades = useMemo(
    () => [...btResult.trades].slice(-6).reverse(),
    [btResult.trades],
  );
  const candleColors = getCandleColors(candlePalette);

  const showSidebarToggle =
    activeTab === 'chart' ||
    activeTab === 'scanner' ||
    activeTab === 'backtest' ||
    activeTab === 'segments';
  const effectiveSidebarOpen =
    activeTab === 'scanner' ? scannerSidebarOpen : sidebarOpen;
  const handleToggleSidebar = useCallback(() => {
    if (activeTab === 'scanner') setScannerSidebarOpen((s) => !s);
    else setSidebarOpen((s) => !s);
  }, [activeTab]);

  return (
    <div className="qa-app-shell min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-[#0B0F14] dark:text-slate-100">
      <div id="crt-overlay" aria-hidden="true" />
      <Header activeTab={activeTab} onSelectTab={setActiveTab} />

      <SymbolSearchBar
        currentSymbol={symbolMeta.symbol}
        range={range}
        interval={interval}
        loading={loading}
        isDark={isDark}
        candlePalette={candlePalette}
        sidebarOpen={effectiveSidebarOpen}
        showSidebarToggle={showSidebarToggle}
        isScannerTab={activeTab === 'scanner'}
        onSelectSymbol={handleSelectSymbol}
        onRangeChange={handleRangeChange}
        onIntervalChange={handleIntervalChange}
        onToggleTheme={() => setTheme((cur) => (APP_THEMES[cur].isDarkSurface ? 'light' : 'dark'))}
        onToggleCandlePalette={() =>
          setCandlePalette((p) => (p === 'kr' ? 'us' : 'kr'))
        }
        onToggleSidebar={handleToggleSidebar}
      />

      {/* Workspace Body */}
      <div className="flex-1 flex min-w-0">
        <main className="flex-1 min-w-0 p-2.5 sm:p-4 space-y-3 sm:space-y-4 overflow-x-hidden">
          {/* Single-stock Metadata Header Line (hidden on market-wide scanner tab) */}
          {activeTab !== 'scanner' && (
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                <h1 className="text-lg font-display font-bold tracking-tight text-slate-900 dark:text-white">
                  {symbolMeta.name}
                </h1>
                <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  <span>{symbolMeta.displayCode}</span>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span>{symbolMeta.market}</span>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span>{symbolMeta.currency}</span>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span>
                    {rangeToLabel(range)} {intervalToKorean(interval)}
                  </span>
                  {bars.length > 0 && (
                    <>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span>
                        {minDate} ~ {maxDate} ({formatInt(bars.length)}봉)
                      </span>
                    </>
                  )}
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span>네이버 금융 실시간</span>
                </div>
              </div>

              <button
                type="button"
                disabled={loading}
                onClick={() => void loadOHLCV(symbolMeta, range, interval)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                <span>시세 새로고침</span>
              </button>
            </div>
          )}

          {errorMsg && activeTab !== 'scanner' && (
            <div className="flex items-center gap-2 px-3.5 py-2.5 text-xs text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/30 rounded-md">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {activeTab === 'chart' && (
            <div className="space-y-4">
              {/* 6-Column Primary KPI Strip */}
              <div className="qa-kpi-grid grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-px border border-slate-200 dark:border-slate-800/80 rounded-lg bg-slate-200 dark:bg-slate-800/80 overflow-hidden">
                <div className="px-3 sm:px-3.5 py-2.5 sm:py-3 bg-white dark:bg-[#0E131A]">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    최신 종가 ({maxDate.slice(5) || '—'})
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 font-mono tabular-nums">
                    <span className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                      {lastBar ? formatPrice(lastBar.close, symbolMeta.currency) : '—'}
                    </span>
                    <span
                      className={`text-xs font-semibold ${
                        dayChgPct >= 0 ? candleColors.upClass : candleColors.downClass
                      }`}
                    >
                      {lastBar ? formatPct(dayChgPct) : ''}
                    </span>
                  </div>
                </div>

                <div className="px-3 sm:px-3.5 py-2.5 sm:py-3 bg-white dark:bg-[#0E131A]">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    활성 채널 · R²
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 font-mono tabular-nums">
                    <span className="text-sm sm:text-base font-bold text-slate-900 dark:text-white shrink-0">
                      {activeSeg ? `#${activeSeg.id}` : '—'}
                    </span>
                    <span className="text-[11px] text-slate-600 dark:text-slate-300 shrink-0">
                      {activeSeg ? `R² ${activeSeg.rSquared.toFixed(3)}` : ''}
                    </span>
                    <span
                      className={`text-[11px] shrink-0 ${
                        bandPosPct >= 0
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-sky-600 dark:text-sky-400'
                      }`}
                    >
                      {activeSeg ? formatPct(bandPosPct, 1) : ''}
                    </span>
                  </div>
                </div>

                <div className="px-3 sm:px-3.5 py-2.5 sm:py-3 bg-white dark:bg-[#0E131A]">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    현재 기울기 / 봉
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 font-mono tabular-nums">
                    <span
                      className={`text-sm sm:text-base font-bold ${
                        (activeSeg?.slope ?? 0) >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {activeSeg ? activeSeg.slope.toFixed(2) : '—'}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {activeSeg ? formatPct(slopePctPerBar, 3) : ''}
                    </span>
                  </div>
                </div>

                <div className="px-3 sm:px-3.5 py-2.5 sm:py-3 bg-white dark:bg-[#0E131A]">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    RVOL · ATR% · N(t)
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 font-mono tabular-nums text-xs font-semibold text-slate-900 dark:text-white">
                    <span>{lastMetric ? `${lastMetric.rvol.toFixed(2)}x` : '—'}</span>
                    <span className="text-slate-400" aria-hidden="true">·</span>
                    <span>{lastMetric ? `${(lastMetric.atrPct * 100).toFixed(2)}%` : '—'}</span>
                    <span className="text-slate-400" aria-hidden="true">·</span>
                    <span className="text-blue-600 dark:text-blue-400">
                      {lastMetric ? `${lastMetric.dynamicWindow}봉` : '—'}
                    </span>
                  </div>
                </div>

                <div className="px-3 sm:px-3.5 py-2.5 sm:py-3 bg-white dark:bg-[#0E131A]">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    전략 수익률 vs B&H
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 font-mono tabular-nums">
                    <span
                      className={`text-sm sm:text-base font-bold ${
                        btResult.summary.totalReturnPct >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {formatPct(btResult.summary.totalReturnPct, 1)}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      / {formatPct(btResult.summary.benchmarkReturnPct, 1)}
                    </span>
                  </div>
                </div>

                <div className="px-3 sm:px-3.5 py-2.5 sm:py-3 bg-white dark:bg-[#0E131A]">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    포지션 · MDD
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-mono tabular-nums">
                    <span
                      className={`text-sm font-bold ${
                        btResult.summary.currentPosition === 'LONG'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : btResult.summary.currentPosition === 'SHORT'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-500'
                      }`}
                    >
                      {btResult.summary.currentPosition}
                    </span>
                    <span className="text-xs text-rose-600 dark:text-rose-400">
                      MDD {formatPct(btResult.summary.mddPct, 1)}
                    </span>
                  </div>
                </div>
              </div>

              {loading && bars.length === 0 ? (
                <div className="h-[440px] sm:h-[540px] lg:h-[650px] flex items-center justify-center border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#0D1219] text-xs text-slate-500 px-4 text-center">
                  네이버 금융에서 {symbolMeta.name} ({symbolMeta.symbol}) 시계열을 불러오는 중입니다...
                </div>
              ) : (
                <RegressionChart
                  bars={bars}
                  interval={interval}
                  currency={symbolMeta.currency}
                  isDark={isDark}
                  themeId={theme}
                  candlePalette={candlePalette}
                  regConfig={regConfig}
                  regResult={regResult}
                  signals={btResult.signals}
                  display={display}
                  highlightedSegmentId={highlightedSegmentId}
                  focusRequest={focusRequest}
                  onSelectSegment={setHighlightedSegmentId}
                  onUpdateRegConfig={handleRegChange}
                />
              )}

              {/* Compact Bottom Summary Grids */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                <div className="bg-white dark:bg-[#0E131A] border border-slate-200 dark:border-slate-800/80 rounded-lg overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-200 dark:border-slate-800/80">
                    <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      최근 회귀 채널 세그먼트
                    </h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('segments')}
                      className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      전체 {regResult.segments.length}개 보기
                    </button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs font-mono tabular-nums">
                      <thead>
                        <tr className="border-b border-slate-100 dark:border-slate-800/80 text-[11px] font-sans text-slate-500">
                          <th className="py-2 px-3 text-right font-medium">ID</th>
                          <th className="py-2 px-3 text-left font-medium">시작</th>
                          <th className="py-2 px-3 text-left font-medium">종료</th>
                          <th className="py-2 px-3 text-right font-medium">W</th>
                          <th className="py-2 px-3 text-right font-medium">전진</th>
                          <th className="py-2 px-3 text-right font-medium">기울기</th>
                          <th className="py-2 px-3 text-right font-medium">R²</th>
                          <th className="py-2 px-3 text-left font-medium">이탈</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                        {recentSegments.map((seg) => (
                          <tr
                            key={seg.id}
                            onClick={() => handleJumpToSegment(seg.id)}
                            className={`cursor-pointer transition-colors ${
                              highlightedSegmentId === seg.id
                                ? 'bg-blue-500/10'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <td className="py-1.5 px-3 text-right font-semibold">#{seg.id}</td>
                            <td className="py-1.5 px-3">{bars[seg.drawStart]?.dateLabel.slice(0, 10)}</td>
                            <td className="py-1.5 px-3">{bars[seg.endIdx]?.dateLabel.slice(0, 10)}</td>
                            <td className="py-1.5 px-3 text-right">{seg.windowUsed}</td>
                            <td className="py-1.5 px-3 text-right">{seg.forwardBars}</td>
                            <td
                              className={`py-1.5 px-3 text-right ${
                                seg.slope >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {seg.slope.toFixed(2)}
                            </td>
                            <td className="py-1.5 px-3 text-right">{seg.rSquared.toFixed(3)}</td>
                            <td className="py-1.5 px-3">{seg.touchType}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="bg-white dark:bg-[#0E131A] border border-slate-200 dark:border-slate-800/80 rounded-lg overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-200 dark:border-slate-800/80">
                    <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      최근 기울기 전략 거래
                    </h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('backtest')}
                      className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      전체 {btResult.trades.length}건 분석
                    </button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs font-mono tabular-nums">
                      <thead>
                        <tr className="border-b border-slate-100 dark:border-slate-800/80 text-[11px] font-sans text-slate-500">
                          <th className="py-2 px-3 text-right font-medium">#</th>
                          <th className="py-2 px-3 text-left font-medium">방향</th>
                          <th className="py-2 px-3 text-left font-medium">진입일</th>
                          <th className="py-2 px-3 text-left font-medium">청산일</th>
                          <th className="py-2 px-3 text-right font-medium">보유</th>
                          <th className="py-2 px-3 text-right font-medium">순수익률</th>
                          <th className="py-2 px-3 text-right font-medium">누적</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                        {recentTrades.map((t) => (
                          <tr
                            key={t.id}
                            onClick={() => handleJumpToSegment(t.entrySegmentId)}
                            className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40"
                          >
                            <td className="py-1.5 px-3 text-right text-slate-500">{t.id}</td>
                            <td
                              className={`py-1.5 px-3 font-semibold ${
                                t.direction === 'LONG'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {t.direction}
                            </td>
                            <td className="py-1.5 px-3">{t.entryDate.slice(0, 10)}</td>
                            <td className="py-1.5 px-3">{t.exitDate.slice(0, 10)}</td>
                            <td className="py-1.5 px-3 text-right">{t.holdBars}</td>
                            <td
                              className={`py-1.5 px-3 text-right font-semibold ${
                                t.netReturnPct >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {formatPct(t.netReturnPct)}
                            </td>
                            <td className="py-1.5 px-3 text-right">{formatPct(t.equityAfterPct)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'valuation' && (
            <ValuationBandView
              symbol={symbolMeta.symbol}
              name={symbolMeta.name}
              currency={symbolMeta.currency}
              bars={bars}
              isDark={isDark}
              themeId={theme}
              candlePalette={candlePalette}
            />
          )}

          {activeTab === 'scanner' && (
            <KrMarketScannerView
              range={range}
              interval={interval}
              regConfig={regConfig}
              btConfig={btConfig}
              candlePalette={candlePalette}
              onSelectStock={handleSelectScannerStock}
            />
          )}

          {activeTab === 'segments' && (
            <SegmentsView
              bars={bars}
              regResult={regResult}
              currency={symbolMeta.currency}
              highlightedSegmentId={highlightedSegmentId}
              onJumpToSegment={handleJumpToSegment}
            />
          )}

          {activeTab === 'backtest' && (
            <BacktestView
              btResult={btResult}
              btConfig={btConfig}
              interval={interval}
              currency={symbolMeta.currency}
              isDark={isDark}
              themeId={theme}
              onJumpToSegment={handleJumpToSegment}
            />
          )}

          {activeTab === 'formula' && (
            <FormulaView
              symbol={symbolMeta.symbol}
              name={symbolMeta.name}
              currency={symbolMeta.currency}
              bars={bars}
              regConfig={regConfig}
              regResult={regResult}
            />
          )}
        </main>

        {/* Single ParameterSidebar mounted cleanly for desktop vs mobile drawer */}
        {showSidebarToggle && effectiveSidebarOpen && isDesktop && (
          <div className="w-[300px] xl:w-[320px] shrink-0 sticky top-12 h-[calc(100vh-3rem)]">
            <ParameterSidebar
              regConfig={regConfig}
              onRegChange={handleRegChange}
              btConfig={btConfig}
              onBtChange={handleBtChange}
              display={display}
              onDisplayChange={handleDisplayChange}
              onResetAll={handleResetAll}
              minDate={minDate}
              maxDate={maxDate}
            />
          </div>
        )}

        {showSidebarToggle && effectiveSidebarOpen && !isDesktop && (
          <div className="fixed inset-0 z-50 flex justify-end">
            <button
              type="button"
              aria-label="파라미터 패널 닫기 배경"
              onClick={() => {
                if (activeTab === 'scanner') setScannerSidebarOpen(false);
                else setSidebarOpen(false);
              }}
              className="flex-1 bg-black/50 backdrop-blur-xs cursor-pointer"
            />
            <div className="w-[310px] max-w-[85vw] h-full shadow-2xl">
              <ParameterSidebar
                regConfig={regConfig}
                onRegChange={handleRegChange}
                btConfig={btConfig}
                onBtChange={handleBtChange}
                display={display}
                onDisplayChange={handleDisplayChange}
                onResetAll={handleResetAll}
                minDate={minDate}
                maxDate={maxDate}
                onCloseMobile={() => {
                  if (activeTab === 'scanner') setScannerSidebarOpen(false);
                  else setSidebarOpen(false);
                }}
              />
            </div>
          </div>
        )}
      </div>

      <ThemeFooter theme={theme} onSelectTheme={setTheme} />
    </div>
  );
}
