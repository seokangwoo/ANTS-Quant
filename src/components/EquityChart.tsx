import React, {useEffect, useRef, useState} from 'react';
import {
  AreaSeries,
  ColorType,
  createChart,
  type IChartApi,
  type ISeriesApi,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type {EquityPoint} from '../utils/backtestEngine';
import {formatPct} from '../utils/formatters';
import {getAppThemeSpec, type AppThemeId} from '../utils/themes';

interface EquityChartProps {
  equityCurve: EquityPoint[];
  interval: string;
  isDark: boolean;
  themeId?: AppThemeId;
}

function toChartTime(pt: EquityPoint, interval: string): Time {
  if (interval === '60m') {
    return pt.time as UTCTimestamp;
  }
  return pt.dateLabel.slice(0, 10) as Time;
}

export const EquityChart: React.FC<EquityChartProps> = ({
  equityCurve,
  interval,
  isDark,
  themeId,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const stratSeriesRef = useRef<ISeriesApi<'Area', Time> | null>(null);
  const benchSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
  const ddSeriesRef = useRef<ISeriesApi<'Area', Time> | null>(null);
  const [logMode, setLogMode] = useState(false);
  const [chartHeight, setChartHeight] = useState<number>(() =>
    typeof window !== 'undefined' && window.innerWidth < 640 ? 280 : 360,
  );

  useEffect(() => {
    const sync = () => setChartHeight(window.innerWidth < 640 ? 280 : 360);
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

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
        fontFamily: '"JetBrains Mono", monospace',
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
      },
      timeScale: {
        borderColor: isCustomTheme
          ? spec.border
          : isDark
            ? 'rgba(148,163,184,0.16)'
            : 'rgba(15,23,42,0.12)',
        timeVisible: interval === '60m',
      },
    });

    const stratSeries = chart.addSeries(
      AreaSeries,
      {
        lineColor: '#3b82f6',
        topColor: 'rgba(59, 130, 246, 0.28)',
        bottomColor: 'rgba(59, 130, 246, 0.02)',
        lineWidth: 2,
        title: '전략 누적',
      },
      0,
    );
    const benchSeries = chart.addSeries(
      LineSeries,
      {
        color: '#94a3b8',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        title: 'B&H',
      },
      0,
    );
    const ddSeries = chart.addSeries(
      AreaSeries,
      {
        lineColor: '#ef4444',
        topColor: 'rgba(239, 68, 68, 0.04)',
        bottomColor: 'rgba(239, 68, 68, 0.30)',
        lineWidth: 1,
        title: '낙폭(%)',
      },
      1,
    );

    chartRef.current = chart;
    stratSeriesRef.current = stratSeries;
    benchSeriesRef.current = benchSeries;
    ddSeriesRef.current = ddSeries;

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
      chartRef.current = null;
      stratSeriesRef.current = null;
      benchSeriesRef.current = null;
      ddSeriesRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const resolvedThemeId: AppThemeId = themeId ?? (isDark ? 'dark' : 'light');
    const isCustomTheme = resolvedThemeId !== 'dark' && resolvedThemeId !== 'light';
    const spec = getAppThemeSpec(resolvedThemeId);

    chart.applyOptions({
      height: chartHeight,
      layout: {
        background: {
          type: ColorType.Solid,
          color: isCustomTheme ? spec.surface : isDark ? '#0D1219' : '#FFFFFF',
        },
        textColor: isCustomTheme ? spec.text : isDark ? '#94A3B8' : '#475569',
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
        mode: logMode ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
      },
      timeScale: {
        borderColor: isCustomTheme
          ? spec.border
          : isDark
            ? 'rgba(148,163,184,0.16)'
            : 'rgba(15,23,42,0.12)',
        timeVisible: interval === '60m',
      },
    });

    stratSeriesRef.current?.applyOptions({
      lineColor: isCustomTheme ? spec.accent : '#3b82f6',
    });

    const panes = chart.panes();
    if (panes[0]) panes[0].setStretchFactor(0.72);
    if (panes[1]) panes[1].setStretchFactor(0.28);
  }, [isDark, themeId, logMode, interval, chartHeight]);

  useEffect(() => {
    const chart = chartRef.current;
    const strat = stratSeriesRef.current;
    const bench = benchSeriesRef.current;
    const dd = ddSeriesRef.current;
    if (!chart || !strat || !bench || !dd) return;

    const dedup = new Map<string | number, EquityPoint>();
    for (const pt of equityCurve) {
      dedup.set(toChartTime(pt, interval) as string | number, pt);
    }
    const clean = Array.from(dedup.values()).sort((a, b) => a.time - b.time);

    strat.setData(
      clean.map((pt) => ({
        time: toChartTime(pt, interval),
        value: logMode ? Math.max(0.05, 1 + pt.strategyPct / 100) : pt.strategyPct,
      })),
    );
    bench.setData(
      clean.map((pt) => ({
        time: toChartTime(pt, interval),
        value: logMode ? Math.max(0.05, 1 + pt.benchmarkPct / 100) : pt.benchmarkPct,
      })),
    );
    dd.setData(
      clean.map((pt) => ({
        time: toChartTime(pt, interval),
        value: pt.drawdownPct,
      })),
    );
    chart.timeScale().fitContent();
  }, [equityCurve, interval, logMode]);

  const last = equityCurve[equityCurve.length - 1];

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#0D1219] overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800/80 bg-slate-50/70 dark:bg-[#11161D]">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <span className="font-semibold text-slate-900 dark:text-white">
            누적 수익률 및 낙폭 (TradingView)
          </span>
          {last && (
            <div className="flex items-center gap-3 font-mono tabular-nums text-[11px]">
              <span className="text-blue-600 dark:text-blue-400">
                전략 {formatPct(last.strategyPct)}
              </span>
              <span className="text-slate-500">B&H {formatPct(last.benchmarkPct)}</span>
              <span className="text-red-500 dark:text-red-400">
                DD {formatPct(last.drawdownPct)}
              </span>
            </div>
          )}
        </div>
        <div className="flex items-center gap-1 p-0.5 bg-slate-200/70 dark:bg-[#0B0F14] rounded-md border border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setLogMode(false)}
            className={`px-2 py-0.5 text-[11px] font-medium rounded-[4px] cursor-pointer ${
              !logMode
                ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            선형 (%)
          </button>
          <button
            type="button"
            onClick={() => setLogMode(true)}
            className={`px-2 py-0.5 text-[11px] font-medium rounded-[4px] cursor-pointer ${
              logMode
                ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            로그 (배수)
          </button>
        </div>
      </div>
      <div ref={containerRef} style={{height: `${chartHeight}px`}} className="w-full" />
    </div>
  );
};
