import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  createChart,
  type IChartApi,
  type ISeriesApi,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  type Time,
} from 'lightweight-charts';
import {AlertTriangle, RefreshCw} from 'lucide-react';
import type {OHLCVBar} from '../utils/regressionEngine';
import {
  computeValuationBands,
  type FundamentalAlignMode,
  type FundamentalsPayload,
  type MultipleMethod,
  type ValuationIndicator,
} from '../utils/valuationBandEngine';
import {
  formatEokWon,
  formatPct,
  formatPrice,
  formatSignedBandPos,
  getCandleColors,
  getSignedBandColorClass,
  type CandlePaletteMode,
} from '../utils/formatters';
import {getAppThemeSpec, type AppThemeId} from '../utils/themes';

interface ValuationBandViewProps {
  symbol: string;
  name: string;
  currency: string;
  bars: OHLCVBar[];
  isDark: boolean;
  themeId?: AppThemeId;
  candlePalette: CandlePaletteMode;
}

const BAND_COLORS = [
  '#0284c7', // -2.0σ / low
  '#0ea5e9', // -1.5σ
  '#10b981', // -1.0σ
  '#34d399', // -0.5σ
  '#f59e0b', // center (mean)
  '#fb923c', // +0.5σ
  '#f97316', // +1.0σ
  '#f43f5e', // +1.5σ
  '#dc2626', // +2.0σ / high
];

function getBandColor(line: {sigma?: number | null}, idx: number, total: number): string {
  if (line.sigma !== undefined && line.sigma !== null) {
    if (line.sigma <= -1.9) return '#0284c7';
    if (line.sigma <= -1.4) return '#0ea5e9';
    if (line.sigma <= -0.9) return '#10b981';
    if (line.sigma <= -0.4) return '#34d399';
    if (Math.abs(line.sigma) < 0.05) return '#f59e0b';
    if (line.sigma <= 0.6) return '#fb923c';
    if (line.sigma <= 1.1) return '#f97316';
    if (line.sigma <= 1.6) return '#f43f5e';
    return '#dc2626';
  }
  if (total <= 5) {
    return ['#0ea5e9', '#10b981', '#f59e0b', '#f97316', '#ef4444'][idx % 5];
  }
  return BAND_COLORS[idx % BAND_COLORS.length];
}

export const ValuationBandView: React.FC<ValuationBandViewProps> = ({
  symbol,
  name,
  currency,
  bars,
  isDark,
  themeId,
  candlePalette,
}) => {
  const [indicator, setIndicator] = useState<ValuationIndicator>('PER');
  const [alignMode, setAlignMode] = useState<FundamentalAlignMode>('annual_linear');
  const [multipleMethod, setMultipleMethod] = useState<MultipleMethod>('mean_sigma');
  const [customMultiplesInput, setCustomMultiplesInput] = useState('10, 15, 20, 25');
  const [extendConsensus, setExtendConsensus] = useState(true);
  const [bandWindow, setBandWindow] = useState<'all' | '10y' | '5y' | 'sync'>('all');
  const [priceType, setPriceType] = useState<'line' | 'candle'>('line');
  const [logScale, setLogScale] = useState(false);

  const [fundamentals, setFundamentals] = useState<FundamentalsPayload | null>(null);
  const [maxBars, setMaxBars] = useState<OHLCVBar[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [viewportTier, setViewportTier] = useState<'mobile' | 'tablet' | 'desktop'>(() => {
    if (typeof window === 'undefined') return 'desktop';
    if (window.innerWidth < 640) return 'mobile';
    if (window.innerWidth < 1024) return 'tablet';
    return 'desktop';
  });

  const chartElRef = useRef<HTMLDivElement | null>(null);
  const chartApiRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    const syncTier = () => {
      if (window.innerWidth < 640) setViewportTier('mobile');
      else if (window.innerWidth < 1024) setViewportTier('tablet');
      else setViewportTier('desktop');
    };
    window.addEventListener('resize', syncTier);
    return () => window.removeEventListener('resize', syncTier);
  }, []);

  const chartHeight = viewportTier === 'mobile' ? 380 : viewportTier === 'tablet' ? 440 : 500;

  const loadFundamentals = async (sym: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [fundResp, ohlcvResp] = await Promise.all([
        fetch(`/api/fundamentals?symbol=${encodeURIComponent(sym)}`),
        fetch(`/api/ohlcv?symbol=${encodeURIComponent(sym)}&range=max&interval=1d`).catch(() => null),
      ]);
      if (!fundResp.ok) {
        const err = (await fundResp.json().catch(() => ({}))) as {error?: string};
        setErrorMsg(err.error || '재무 및 밸류에이션 데이터를 불러오지 못했습니다.');
        setFundamentals(null);
        setMaxBars(null);
        return;
      }
      const data = (await fundResp.json()) as FundamentalsPayload;
      setFundamentals(data);
      if (ohlcvResp && ohlcvResp.ok) {
        const oJson = (await ohlcvResp.json()) as {bars?: OHLCVBar[]};
        if (Array.isArray(oJson.bars) && oJson.bars.length > 0) {
          setMaxBars(oJson.bars);
        } else {
          setMaxBars(null);
        }
      } else {
        setMaxBars(null);
      }
      // Automatically switch away from naver_default if foreign stock has no official WiseReport BandChart3 multiples
      if (data.officialMultiples.per.length === 0 && multipleMethod === 'naver_default') {
        setMultipleMethod('mean_sigma');
      }
    } catch {
      setErrorMsg('재무 데이터 서버 연결 중 오류가 발생했습니다.');
      setFundamentals(null);
      setMaxBars(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadFundamentals(symbol);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  const effectiveBars = useMemo(() => {
    if (bandWindow === 'sync' || !maxBars || maxBars.length === 0) {
      return bars;
    }
    const lastTs = maxBars[maxBars.length - 1].time;
    if (bandWindow === '5y') {
      const cutoff = lastTs - 5 * 365.25 * 86400;
      const sliced = maxBars.filter((b) => b.time >= cutoff);
      return sliced.length >= 20 ? sliced : maxBars;
    }
    if (bandWindow === '10y') {
      const cutoff = lastTs - 10 * 365.25 * 86400;
      const sliced = maxBars.filter((b) => b.time >= cutoff);
      return sliced.length >= 20 ? sliced : maxBars;
    }
    // 'all': start at the beginning of the earliest available annual fiscal year
    const firstAnnualDate = fundamentals?.annual?.[0]?.date;
    if (firstAnnualDate) {
      const parsedMs = Date.parse(`${firstAnnualDate}T00:00:00Z`);
      if (Number.isFinite(parsedMs)) {
        const cutoff = Math.floor(parsedMs / 1000) - 365 * 86400;
        const sliced = maxBars.filter((b) => b.time >= cutoff);
        if (sliced.length >= 20) return sliced;
      }
    }
    return maxBars;
  }, [bandWindow, maxBars, bars, fundamentals]);

  const bandResult = useMemo(() => {
    if (!fundamentals || fundamentals.isEtfOrIndex || effectiveBars.length === 0) return null;
    return computeValuationBands(effectiveBars, fundamentals, {
      indicator,
      alignMode,
      multipleMethod,
      customMultiplesInput,
      extendConsensus,
    });
  }, [
    fundamentals,
    effectiveBars,
    indicator,
    alignMode,
    multipleMethod,
    customMultiplesInput,
    extendConsensus,
  ]);

  // Mount & update 2-Pane TradingView Valuation Band Chart
  useEffect(() => {
    const el = chartElRef.current;
    if (!el || !bandResult || effectiveBars.length === 0) return;

    if (chartApiRef.current) {
      chartApiRef.current.remove();
      chartApiRef.current = null;
    }

    const resolvedThemeId: AppThemeId = themeId ?? (isDark ? 'dark' : 'light');
    const isCustomTheme = resolvedThemeId !== 'dark' && resolvedThemeId !== 'light';
    const spec = getAppThemeSpec(resolvedThemeId);

    const chart = createChart(el, {
      width: el.clientWidth,
      height: chartHeight,
      layout: {
        background: {
          type: ColorType.Solid,
          color: isCustomTheme ? spec.surface : isDark ? '#0D1219' : '#FFFFFF',
        },
        textColor: isCustomTheme ? spec.text : isDark ? '#94A3B8' : '#475569',
        fontFamily: '"JetBrains Mono", "Noto Sans KR", monospace',
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: {
          color: isCustomTheme
            ? spec.chartGrid
            : isDark
              ? 'rgba(148,163,184,0.07)'
              : 'rgba(15,23,42,0.05)',
        },
        horzLines: {
          color: isCustomTheme
            ? spec.chartGrid
            : isDark
              ? 'rgba(148,163,184,0.07)'
              : 'rgba(15,23,42,0.05)',
        },
      },
      rightPriceScale: {
        borderColor: isCustomTheme
          ? spec.border
          : isDark
            ? 'rgba(148,163,184,0.16)'
            : 'rgba(15,23,42,0.12)',
        minimumWidth: viewportTier === 'mobile' ? 70 : 108,
        mode: logScale ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
      },
      timeScale: {
        borderColor: isCustomTheme
          ? spec.border
          : isDark
            ? 'rgba(148,163,184,0.16)'
            : 'rgba(15,23,42,0.12)',
        minBarSpacing: 0.05,
      },
    });

    // Deduplicate daily OHLCV for date-string timeline
    const dayMap = new Map<string, OHLCVBar>();
    for (const b of effectiveBars) dayMap.set(b.dateLabel.slice(0, 10), b);
    const daily = Array.from(dayMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([ymd, bar]) => ({ymd: ymd as Time, bar}));

    const pal = getCandleColors(candlePalette);
    const useThemeCandles = isCustomTheme && spec.chartUp && spec.chartDown;
    const effCur = fundamentals?.currency || currency;
    const priceFmt = {
      type: 'price' as const,
      precision: effCur === 'KRW' ? 0 : 2,
      minMove: effCur === 'KRW' ? 1 : 0.01,
    };

    // Pane 0: Price + Bands
    if (priceType === 'candle') {
      const cs = chart.addSeries(
        CandlestickSeries,
        {
          upColor: useThemeCandles ? spec.chartUp : pal.upColor,
          downColor: useThemeCandles ? spec.chartDown : pal.downColor,
          borderVisible: resolvedThemeId === 'ebook' || resolvedThemeId === 'pda',
          borderUpColor: spec.chartWick ?? pal.upColor,
          borderDownColor: spec.chartWick ?? pal.downColor,
          wickUpColor: useThemeCandles ? (spec.chartWick ?? spec.chartUp) : pal.upColor,
          wickDownColor: useThemeCandles ? (spec.chartWick ?? spec.chartDown) : pal.downColor,
          priceFormat: priceFmt,
        },
        0,
      );
      cs.setData(
        daily.map((d) => ({
          time: d.ymd,
          open: d.bar.open,
          high: d.bar.high,
          low: d.bar.low,
          close: d.bar.close,
        })),
      );
    } else {
      const ps = chart.addSeries(
        LineSeries,
        {
          color: isCustomTheme ? spec.text : isDark ? '#F8FAFC' : '#0F172A',
          lineWidth: 2,
          priceFormat: priceFmt,
          title: '주가',
        },
        0,
      );
      ps.setData(daily.map((d) => ({time: d.ymd, value: d.bar.close})));
    }

    // Solid historical + dashed future bands
    bandResult.bandLines.forEach((line, idx) => {
      const color = getBandColor(line, idx, bandResult.bandLines.length);
      const isSigmaHalfStep =
        line.sigma !== undefined &&
        line.sigma !== null &&
        Math.abs((Math.abs(line.sigma) * 2) % 2 - 1) < 0.05;
      const showRightTag =
        bandResult.bandLines.length <= 5 || Boolean(line.isCenter) || !isSigmaHalfStep;

      const histSeries = chart.addSeries(
        LineSeries,
        {
          color,
          lineWidth: line.isCenter ? 2 : 1,
          lineStyle: line.isCenter ? LineStyle.Dashed : LineStyle.Solid,
          priceLineVisible: false,
          lastValueVisible: showRightTag,
          priceFormat: priceFmt,
          title: showRightTag ? line.shortTitle : undefined,
        },
        0,
      );
      histSeries.setData(
        line.historicalPoints.map((pt) =>
          pt.value !== undefined ? {time: pt.time as Time, value: pt.value} : {time: pt.time as Time},
        ),
      );

      if (line.futurePoints.length > 0) {
        const futSeries = chart.addSeries(
          LineSeries,
          {
            color,
            lineWidth: line.isCenter ? 2 : 1,
            lineStyle: LineStyle.Dashed,
            priceLineVisible: false,
            lastValueVisible: false,
            priceFormat: priceFmt,
          },
          0,
        );
        futSeries.setData(
          line.futurePoints.map((pt) =>
            pt.value !== undefined ? {time: pt.time as Time, value: pt.value} : {time: pt.time as Time},
          ),
        );
      }
    });

    // Pane 1: Implied Multiple Area + Center & ±1σ Reference Lines + Left-axis EPS/BPS
    const multSeries: ISeriesApi<'Area', Time> = chart.addSeries(
      AreaSeries,
      {
        lineColor: '#3b82f6',
        topColor: 'rgba(59, 130, 246, 0.25)',
        bottomColor: 'rgba(59, 130, 246, 0.02)',
        lineWidth: 2,
        title: bandResult.indicator,
      },
      1,
    );
    multSeries.setData(
      bandResult.impliedSeries.map((pt) =>
        pt.value !== undefined ? {time: pt.time as Time, value: pt.value} : {time: pt.time as Time},
      ),
    );
    const isSigmaMode =
      bandResult.multipleMethod === 'mean_sigma' ||
      bandResult.multipleMethod === 'log_sigma';
    if (bandResult.summary.medianMultiple !== null) {
      multSeries.createPriceLine({
        price: bandResult.summary.medianMultiple,
        color: '#f59e0b',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: isSigmaMode ? '평균' : '중앙',
      });
    }
    if (isSigmaMode) {
      const plus1 = bandResult.bandLines.find((b) => b.sigma === 1);
      const minus1 = bandResult.bandLines.find((b) => b.sigma === -1);
      if (plus1) {
        multSeries.createPriceLine({
          price: plus1.multiple,
          color: '#f97316',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: '+1σ',
        });
      }
      if (minus1) {
        multSeries.createPriceLine({
          price: minus1.multiple,
          color: '#10b981',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: '-1σ',
        });
      }
    }

    const metricSeries = chart.addSeries(
      LineSeries,
      {
        color: '#10b981',
        lineWidth: 1,
        priceScaleId: 'left',
        priceLineVisible: false,
        priceFormat: priceFmt,
        title: bandResult.indicator === 'PER' ? 'EPS' : 'BPS',
      },
      1,
    );
    metricSeries.setData(
      bandResult.metricSeries.map((pt) =>
        pt.value !== undefined ? {time: pt.time as Time, value: pt.value} : {time: pt.time as Time},
      ),
    );

    const panes = chart.panes();
    if (panes[0]) panes[0].setStretchFactor(0.66);
    if (panes[1]) {
      panes[1].setStretchFactor(0.34);
      panes[1].priceScale('left').applyOptions({
        visible: true,
        borderColor: isCustomTheme
          ? spec.border
          : isDark
            ? 'rgba(148,163,184,0.16)'
            : 'rgba(15,23,42,0.12)',
      });
    }

    chart.timeScale().fitContent();
    chartApiRef.current = chart;

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          chart.applyOptions({width: Math.floor(entry.contentRect.width)});
        }
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartApiRef.current = null;
    };
  }, [bandResult, effectiveBars, isDark, themeId, candlePalette, priceType, logScale, fundamentals, currency, chartHeight, viewportTier]);

  const s = bandResult?.summary;
  const effCurrency = fundamentals?.currency || currency;
  const annualRows = fundamentals?.annual ?? [];
  const annualSpanText =
    annualRows.length > 0
      ? `${annualRows.length}개년 (${annualRows[0].periodKey.slice(0, 4)}~${annualRows[annualRows.length - 1].periodKey.slice(0, 4)}${annualRows[annualRows.length - 1].isConsensus ? 'E' : ''})`
      : '0개년';

  return (
    <div className="space-y-4">
      {/* Control Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-3 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#0D1219]">
        <div className="flex flex-wrap items-center gap-2">
          {/* PER vs PBR Toggle */}
          <div
            role="group"
            aria-label="밸류에이션 지표"
            className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#0B0F14] rounded-md border border-slate-200 dark:border-slate-800"
          >
            {(['PER', 'PBR'] as ValuationIndicator[]).map((ind) => (
              <button
                key={ind}
                type="button"
                onClick={() => setIndicator(ind)}
                className={`px-3 py-1 text-xs font-semibold rounded-[4px] cursor-pointer ${
                  indicator === ind
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {ind} ({ind === 'PER' ? 'EPS' : 'BPS'})
              </button>
            ))}
          </div>

          {/* EPS/BPS Alignment Mode */}
          <div className="flex items-center gap-1.5">
            <label htmlFor="val-align-mode" className="text-[11px] text-slate-500">
              실적 정렬:
            </label>
            <select
              id="val-align-mode"
              value={alignMode}
              onChange={(e) => setAlignMode(e.target.value as FundamentalAlignMode)}
              className="px-2 py-1 text-xs rounded-md bg-slate-100 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-100"
            >
              <option value="annual_linear">연간 직선 (결산일 연결)</option>
              <option value="annual_step">연간 계단식 (가로 직선)</option>
              <option value="naver_monthly">월간 보간 (국내 72개월)</option>
            </select>
          </div>

          {/* Band History Window */}
          <div className="flex items-center gap-1.5">
            <label htmlFor="val-band-window" className="text-[11px] text-slate-500">
              분석 기간:
            </label>
            <select
              id="val-band-window"
              value={bandWindow}
              onChange={(e) =>
                setBandWindow(e.target.value as 'all' | '10y' | '5y' | 'sync')
              }
              className="px-2 py-1 text-xs rounded-md bg-slate-100 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-100"
            >
              <option value="all">최대 연도 ({annualSpanText})</option>
              <option value="10y">최근 10년</option>
              <option value="5y">최근 5년</option>
              <option value="sync">상단 차트 기간 동기화</option>
            </select>
          </div>

          {/* Multiple Method */}
          <div className="flex items-center gap-1.5">
            <label htmlFor="val-mult-method" className="text-[11px] text-slate-500">
              배수 산출:
            </label>
            <select
              id="val-mult-method"
              value={multipleMethod}
              onChange={(e) => setMultipleMethod(e.target.value as MultipleMethod)}
              className="px-2 py-1 text-xs rounded-md bg-slate-100 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-100"
            >
              <option value="mean_sigma">평균 ± 0.5σ (표준편차)</option>
              <option value="log_sigma">로그 평균 ± 0.5σ</option>
              <option value="quantile">역사적 분위수</option>
              <option value="naver_default">네이버 기본배수</option>
              <option value="custom">직접 입력</option>
            </select>
          </div>

          {multipleMethod === 'custom' && (
            <input
              type="text"
              value={customMultiplesInput}
              onChange={(e) => setCustomMultiplesInput(e.target.value)}
              aria-label="사용자 지정 배수 목록"
              placeholder="예: 10, 15, 20, 25"
              className="w-40 px-2 py-1 text-xs font-mono bg-slate-100 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 rounded-md"
            />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={extendConsensus}
              onChange={(e) => setExtendConsensus(e.target.checked)}
              className="accent-blue-600"
            />
            <span>미래 컨센서스 포함</span>
          </label>

          <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#0B0F14] rounded-md border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setPriceType('line')}
              className={`px-2 py-0.5 text-[11px] rounded-[4px] cursor-pointer ${
                priceType === 'line'
                  ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white'
                  : 'text-slate-500'
              }`}
            >
              종가선
            </button>
            <button
              type="button"
              onClick={() => setPriceType('candle')}
              className={`px-2 py-0.5 text-[11px] rounded-[4px] cursor-pointer ${
                priceType === 'candle'
                  ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white'
                  : 'text-slate-500'
              }`}
            >
              캔들
            </button>
          </div>

          <button
            type="button"
            aria-pressed={logScale}
            onClick={() => setLogScale((v) => !v)}
            className={`px-2.5 py-1 text-[11px] font-mono rounded-md border cursor-pointer ${
              logScale
                ? 'bg-blue-600 border-blue-600 text-white'
                : 'border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-[#0B0F14] text-slate-600 dark:text-slate-300'
            }`}
          >
            LOG
          </button>

          <button
            type="button"
            onClick={() => void loadFundamentals(symbol)}
            disabled={loading}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-slate-200 dark:border-slate-800 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>새로고침</span>
          </button>
        </div>
      </div>

      {/* Loading / Error / ETF States */}
      {loading && (
        <div className="p-8 text-center border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#0D1219] text-xs text-slate-500">
          연도기준 재무·컨센서스 및 최대 기간 주가 데이터를 불러오는 중입니다...
        </div>
      )}

      {!loading && errorMsg && (
        <div className="p-4 border border-red-500/30 rounded-lg bg-red-500/5 text-xs text-red-600 dark:text-red-400">
          {errorMsg}
        </div>
      )}

      {!loading && fundamentals?.isEtfOrIndex && (
        <div className="p-6 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#0D1219] text-center space-y-2">
          <div className="text-sm font-semibold text-slate-900 dark:text-white">
            {fundamentals.name} ({fundamentals.symbol})
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {fundamentals.message || 'ETF/ETN 또는 지수는 PER·PBR 밸류에이션 밴드 대상이 아닙니다.'}
          </p>
        </div>
      )}

      {/* Deficit Warning */}
      {!loading && s?.hasDeficitBars && indicator === 'PER' && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border border-amber-500/40 rounded-lg bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              적자(EPS ≤ 0) 구간이 포함되어 있습니다({s.deficitRatioPct.toFixed(1)}%). 적자 구간은 왜곡을 막기 위해 공백 처리되었으며, 순자산 기반인 <strong>PBR 밴드</strong> 확인을 권장합니다.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setIndicator('PBR')}
            className="px-2.5 py-1 text-[11px] font-medium bg-amber-600 text-white rounded hover:bg-amber-700 cursor-pointer"
          >
            PBR 밴드로 전환
          </button>
        </div>
      )}

      {/* 5-Column KPI Summary Strip */}
      {!loading && fundamentals && !fundamentals.isEtfOrIndex && s && (
        <div className="qa-kpi-grid grid grid-cols-2 lg:grid-cols-5 gap-px border border-slate-200 dark:border-slate-800 rounded-lg bg-slate-200 dark:bg-slate-800 overflow-hidden">
          <div className="px-3.5 sm:px-4 py-3 bg-white dark:bg-[#0D1219]">
            <div className="text-[11px] text-slate-500">현재 주가 · 평가 구간</div>
            <div className="text-base font-mono font-bold tabular-nums text-slate-900 dark:text-white mt-0.5">
              {formatPrice(s.currentPrice, effCurrency)}
            </div>
            <div className="text-[11px] text-blue-600 dark:text-blue-400 mt-0.5">
              {s.valuationZone}
            </div>
          </div>

          <div className="px-3.5 sm:px-4 py-3 bg-white dark:bg-[#0D1219]">
            <div className="text-[11px] text-slate-500">
              차트 적용 {indicator === 'PER' ? 'EPS' : 'BPS'} (연도기준)
            </div>
            <div className="text-base font-mono font-bold tabular-nums text-slate-900 dark:text-white mt-0.5">
              {formatPrice(s.alignedMetric, effCurrency)}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
              최신(TTM): {formatPrice(s.latestMetric, effCurrency)} · 추정(E):{' '}
              {formatPrice(s.forwardMetric, effCurrency)}
            </div>
          </div>

          <div className="px-3.5 sm:px-4 py-3 bg-white dark:bg-[#0D1219]">
            <div className="text-[11px] text-slate-500">차트 기준 {indicator} · 배당</div>
            <div className="text-base font-mono font-bold tabular-nums text-slate-900 dark:text-white mt-0.5">
              {s.alignedCurrentMultiple !== null
                ? `${s.alignedCurrentMultiple.toFixed(2)}배`
                : '—'}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
              TTM: {s.currentMultiple !== null ? `${s.currentMultiple.toFixed(2)}배` : '—'} · 배당{' '}
              {fundamentals.currentSnapshot.dividendYield !== null
                ? `${fundamentals.currentSnapshot.dividendYield.toFixed(2)}%`
                : '—'}
            </div>
          </div>

          <div className="px-3.5 sm:px-4 py-3 bg-white dark:bg-[#0D1219]">
            <div className="text-[11px] text-slate-500">
              {multipleMethod === 'mean_sigma' || multipleMethod === 'log_sigma'
                ? '역사적 평균 적정주가 · 괴리율'
                : '역사적 중앙값 적정주가 · 괴리율'}
            </div>
            <div className="text-base font-mono font-bold tabular-nums text-slate-900 dark:text-white mt-0.5">
              {formatPrice(s.fairPriceAtMedian, effCurrency)}
            </div>
            <div
              className={`text-[11px] font-mono tabular-nums mt-0.5 ${
                (s.fairPriceDivergencePct ?? 0) <= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-red-500 dark:text-red-400'
              }`}
            >
              괴리율 {formatPct(s.fairPriceDivergencePct, 1)} (
              {multipleMethod === 'mean_sigma' || multipleMethod === 'log_sigma'
                ? `평균 ${s.medianMultiple?.toFixed(2) ?? '—'}배${
                    s.stdMultiple !== null && multipleMethod === 'mean_sigma'
                      ? ` · σ ${s.stdMultiple.toFixed(2)}`
                      : ''
                  }`
                : `중앙 ${s.medianMultiple?.toFixed(2) ?? '—'}배`}
              )
            </div>
          </div>

          <div className="px-3.5 sm:px-4 py-3 bg-white dark:bg-[#0D1219] col-span-2 lg:col-span-1">
            <div className="text-[11px] text-slate-500">밴드 위치 (-100~+100%) · 목표가</div>
            <div className="text-base font-mono font-bold tabular-nums mt-0.5">
              <span
                className={
                  s.bandPercentilePct !== null &&
                  (s.bandPercentilePct < -100 || s.bandPercentilePct > 100 || s.bandPercentilePct <= -50 || s.bandPercentilePct >= 50)
                    ? getSignedBandColorClass(s.bandPercentilePct)
                    : 'text-slate-900 dark:text-white'
                }
              >
                {formatSignedBandPos(s.bandPercentilePct)}
              </span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
              목표가 {formatPrice(s.targetPrice, effCurrency)}
            </div>
          </div>
        </div>
      )}

      {/* 2-Pane TradingView Valuation Band Chart */}
      {!loading && bandResult && (
        <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#0D1219] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b border-slate-200 dark:border-slate-800/80 bg-slate-50/70 dark:bg-[#11161D] text-xs">
            <span className="font-semibold text-slate-900 dark:text-white">
              {name} ({symbol}) · 연도기준 {indicator} 밴드 · {annualSpanText}
            </span>
            <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 font-mono text-[11px]">
              {bandResult.bandLines.map((line, i) => (
                <span key={line.label} className="inline-flex items-center gap-1">
                  <span
                    className={`w-2.5 inline-block ${line.isCenter ? 'h-1' : 'h-0.5'}`}
                    style={{
                      backgroundColor: getBandColor(line, i, bandResult.bandLines.length),
                    }}
                  />
                  <span
                    className={
                      line.isCenter
                        ? 'font-bold text-amber-600 dark:text-amber-400'
                        : 'text-slate-600 dark:text-slate-300'
                    }
                  >
                    {line.label}
                  </span>
                </span>
              ))}
            </div>
          </div>
          <div ref={chartElRef} style={{height: `${chartHeight}px`}} className="w-full" />
        </section>
      )}

      {/* Annual Financial Results Table */}
      {!loading && fundamentals && !fundamentals.isEtfOrIndex && (
        <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#0D1219] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800/80">
            <div className="flex items-center gap-3">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                연간 재무실적 · {annualSpanText} (
                {fundamentals.market === 'KR'
                  ? 'Naver & WiseReport'
                  : 'SEC EDGAR 10-K & Naver'}
                )
              </h3>
              <span className="text-[11px] text-slate-500">
                {fundamentals.market === 'KR'
                  ? '단위: 억원 / 원 / 배 / %'
                  : '단위: 백만 USD / USD / 배 / % (액면분할 소급 조정)'}
              </span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right font-mono tabular-nums">
              <thead className="bg-slate-50 dark:bg-[#11161D] text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="text-left px-3 py-2 font-sans font-medium">결산기(연간)</th>
                  <th className="px-3 py-2 font-sans font-medium">매출액</th>
                  <th className="px-3 py-2 font-sans font-medium">영업이익</th>
                  <th className="px-3 py-2 font-sans font-medium">순이익</th>
                  <th className="px-3 py-2 font-sans font-medium">ROE(%)</th>
                  <th className="px-3 py-2 font-sans font-medium">EPS</th>
                  <th className="px-3 py-2 font-sans font-medium">BPS</th>
                  <th className="px-3 py-2 font-sans font-medium">PER(배)</th>
                  <th className="px-3 py-2 font-sans font-medium">PBR(배)</th>
                  <th className="px-3 py-2 font-sans font-medium">EV/EBITDA</th>
                  <th className="px-3 py-2 font-sans font-medium">배당(%)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {annualRows.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="px-4 py-6 text-center text-slate-500 font-sans">
                      연간 재무실적 테이블 데이터가 없습니다.
                    </td>
                  </tr>
                ) : (
                  annualRows.map((row) => (
                    <tr
                      key={row.periodKey}
                      className={
                        row.isConsensus
                          ? 'bg-blue-500/5 dark:bg-blue-500/10'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }
                    >
                      <td className="text-left px-3 py-2 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {row.periodKey}
                        {row.isConsensus ? ' (E)' : ''}
                      </td>
                      <td className="px-3 py-2">
                        {fundamentals.market === 'KR'
                          ? formatEokWon(row.revenue)
                          : formatPrice(row.revenue, 'USD')}
                      </td>
                      <td className="px-3 py-2">
                        {fundamentals.market === 'KR'
                          ? formatEokWon(row.operatingIncome)
                          : formatPrice(row.operatingIncome, 'USD')}
                      </td>
                      <td className="px-3 py-2">
                        {fundamentals.market === 'KR'
                          ? formatEokWon(row.netIncome)
                          : formatPrice(row.netIncome, 'USD')}
                      </td>
                      <td className="px-3 py-2">
                        {row.roe !== null ? `${row.roe.toFixed(2)}%` : '—'}
                      </td>
                      <td className="px-3 py-2">{formatPrice(row.eps, effCurrency)}</td>
                      <td className="px-3 py-2">{formatPrice(row.bps, effCurrency)}</td>
                      <td className="px-3 py-2">
                        {row.per !== null ? row.per.toFixed(2) : '—'}
                      </td>
                      <td className="px-3 py-2">
                        {row.pbr !== null ? row.pbr.toFixed(2) : '—'}
                      </td>
                      <td className="px-3 py-2">
                        {row.evEbitda !== null ? row.evEbitda.toFixed(2) : '—'}
                      </td>
                      <td className="px-3 py-2">
                        {row.dividendYield !== null ? `${row.dividendYield.toFixed(2)}%` : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
