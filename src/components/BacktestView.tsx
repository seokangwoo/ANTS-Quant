import React, {useMemo, useState} from 'react';
import {ArrowUpRight} from 'lucide-react';
import type {BacktestConfig, BacktestResult} from '../utils/backtestEngine';
import {formatInt, formatPct, formatPrice} from '../utils/formatters';
import type {AppThemeId} from '../utils/themes';
import {EquityChart} from './EquityChart';

interface BacktestViewProps {
  btResult: BacktestResult;
  btConfig: BacktestConfig;
  interval: string;
  currency: string;
  isDark: boolean;
  themeId?: AppThemeId;
  onJumpToSegment: (segmentId: number) => void;
}

export const BacktestView: React.FC<BacktestViewProps> = ({
  btResult,
  btConfig,
  interval,
  currency,
  isDark,
  themeId,
  onJumpToSegment,
}) => {
  const [dirFilter, setDirFilter] = useState<'ALL' | 'LONG' | 'SHORT'>('ALL');
  const [outcomeFilter, setOutcomeFilter] = useState<'ALL' | 'WIN' | 'LOSS'>('ALL');
  const [showCount, setShowCount] = useState(50);

  const s = btResult.summary;

  const attribution = useMemo(() => {
    const longs = btResult.trades.filter((t) => t.direction === 'LONG');
    const shorts = btResult.trades.filter((t) => t.direction === 'SHORT');
    const calc = (list: typeof longs) => {
      const wins = list.filter((t) => t.netReturnPct > 0).length;
      const avg = list.length > 0 ? list.reduce((a, t) => a + t.netReturnPct, 0) / list.length : 0;
      const avgBars = list.length > 0 ? list.reduce((a, t) => a + t.holdBars, 0) / list.length : 0;
      const best = list.length > 0 ? Math.max(...list.map((t) => t.netReturnPct)) : 0;
      const worst = list.length > 0 ? Math.min(...list.map((t) => t.netReturnPct)) : 0;
      return {
        count: list.length,
        winRate: list.length > 0 ? (wins / list.length) * 100 : 0,
        avg,
        avgBars,
        best,
        worst,
      };
    };
    return {long: calc(longs), short: calc(shorts)};
  }, [btResult.trades]);

  const filteredTrades = useMemo(() => {
    return [...btResult.trades]
      .reverse()
      .filter((t) => (dirFilter === 'ALL' ? true : t.direction === dirFilter))
      .filter((t) =>
        outcomeFilter === 'ALL'
          ? true
          : outcomeFilter === 'WIN'
            ? t.netReturnPct > 0
            : t.netReturnPct <= 0,
      );
  }, [btResult.trades, dirFilter, outcomeFilter]);

  const visibleTrades = filteredTrades.slice(0, showCount);

  return (
    <div className="space-y-4">
      {/* Header Metadata Strip */}
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          기울기 전략 백테스트 리포트
        </h2>
        <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
          <span>
            {s.actualStartDate} ~ {s.actualEndDate} ({formatInt(s.testedBars)}봉)
          </span>
          <span className="mx-1.5" aria-hidden="true">·</span>
          <span>{btConfig.positionMode === 'long_short' ? '롱·숏' : '롱 전용'}</span>
          <span className="mx-1.5" aria-hidden="true">·</span>
          <span>{btConfig.executionTiming === 'anchor_close' ? '앵커 종가' : '익일 시가'}</span>
          <span className="mx-1.5" aria-hidden="true">·</span>
          <span>수수료 {btConfig.feePct.toFixed(2)}%</span>
        </div>
      </div>

      {/* Primary KPI Strip */}
      <div className="qa-kpi-grid grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-px border border-slate-200 dark:border-slate-800/80 rounded-lg bg-slate-200 dark:bg-slate-800/80 overflow-hidden">
        {[
          {
            label: '전략 누적',
            val: formatPct(s.totalReturnPct),
            tone: s.totalReturnPct >= 0 ? 'pos' : 'neg',
          },
          {
            label: 'Buy & Hold',
            val: formatPct(s.benchmarkReturnPct),
            tone: s.benchmarkReturnPct >= 0 ? 'pos' : 'neg',
          },
          {
            label: '초과수익 (알파)',
            val: `${s.alphaPct >= 0 ? '+' : ''}${s.alphaPct.toFixed(2)}%p`,
            tone: s.alphaPct >= 0 ? 'pos' : 'neg',
          },
          {
            label: '연복리 (CAGR)',
            val: formatPct(s.cagrPct),
            tone: s.cagrPct >= 0 ? 'pos' : 'neg',
          },
          {
            label: '최대낙폭 (MDD)',
            val: formatPct(s.mddPct),
            tone: 'neg',
          },
          {
            label: 'Sharpe',
            val: s.sharpeRatio.toFixed(2),
            tone: s.sharpeRatio >= 1 ? 'pos' : 'neutral',
          },
          {
            label: '승률',
            val: `${s.winRatePct.toFixed(1)}%`,
            tone: s.winRatePct >= 50 ? 'pos' : 'neutral',
          },
          {
            label: 'Profit Factor',
            val: s.profitFactor.toFixed(2),
            tone: s.profitFactor >= 1.2 ? 'pos' : s.profitFactor < 1 ? 'neg' : 'neutral',
          },
        ].map((k) => (
          <div key={k.label} className="px-3 sm:px-3.5 py-2.5 sm:py-3 bg-white dark:bg-[#0E131A]">
            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{k.label}</div>
            <div
              className={`mt-1 text-sm font-mono font-semibold tabular-nums ${
                k.tone === 'pos'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : k.tone === 'neg'
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {k.val}
            </div>
          </div>
        ))}
      </div>

      {/* Synchronized Equity & Drawdown TradingView Chart */}
      <EquityChart equityCurve={btResult.equityCurve} interval={interval} isDark={isDark} themeId={themeId} />

      {/* Long / Short / Cash Attribution Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="p-4 bg-white dark:bg-[#0E131A] border border-slate-200 dark:border-slate-800/80 rounded-lg">
          <div className="flex items-baseline justify-between mb-2">
            <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
              LONG 거래 성과
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {attribution.long.count}건
            </span>
          </div>
          <div className="grid grid-cols-2 gap-y-1.5 text-[11px] font-mono tabular-nums">
            <span className="text-slate-500 font-sans">승률</span>
            <span className="text-right text-slate-900 dark:text-slate-100">
              {attribution.long.winRate.toFixed(1)}%
            </span>
            <span className="text-slate-500 font-sans">평균 순수익률</span>
            <span
              className={`text-right ${
                attribution.long.avg >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatPct(attribution.long.avg)}
            </span>
            <span className="text-slate-500 font-sans">평균 보유봉</span>
            <span className="text-right text-slate-900 dark:text-slate-100">
              {attribution.long.avgBars.toFixed(1)}봉
            </span>
            <span className="text-slate-500 font-sans">최고 / 최저</span>
            <span className="text-right text-slate-700 dark:text-slate-300">
              {formatPct(attribution.long.best, 1)} / {formatPct(attribution.long.worst, 1)}
            </span>
          </div>
        </div>

        <div className="p-4 bg-white dark:bg-[#0E131A] border border-slate-200 dark:border-slate-800/80 rounded-lg">
          <div className="flex items-baseline justify-between mb-2">
            <span className="text-xs font-semibold text-rose-600 dark:text-rose-400">
              SHORT 거래 성과
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {attribution.short.count}건
            </span>
          </div>
          <div className="grid grid-cols-2 gap-y-1.5 text-[11px] font-mono tabular-nums">
            <span className="text-slate-500 font-sans">승률</span>
            <span className="text-right text-slate-900 dark:text-slate-100">
              {attribution.short.count > 0 ? `${attribution.short.winRate.toFixed(1)}%` : '—'}
            </span>
            <span className="text-slate-500 font-sans">평균 순수익률</span>
            <span
              className={`text-right ${
                attribution.short.count === 0
                  ? 'text-slate-500'
                  : attribution.short.avg >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {attribution.short.count > 0 ? formatPct(attribution.short.avg) : '—'}
            </span>
            <span className="text-slate-500 font-sans">평균 보유봉</span>
            <span className="text-right text-slate-900 dark:text-slate-100">
              {attribution.short.count > 0 ? `${attribution.short.avgBars.toFixed(1)}봉` : '—'}
            </span>
            <span className="text-slate-500 font-sans">최고 / 최저</span>
            <span className="text-right text-slate-700 dark:text-slate-300">
              {attribution.short.count > 0
                ? `${formatPct(attribution.short.best, 1)} / ${formatPct(attribution.short.worst, 1)}`
                : '—'}
            </span>
          </div>
        </div>

        <div className="p-4 bg-white dark:bg-[#0E131A] border border-slate-200 dark:border-slate-800/80 rounded-lg">
          <div className="flex items-baseline justify-between mb-2">
            <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              노출 및 회전율
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              현재 {s.currentPosition}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-y-1.5 text-[11px] font-mono tabular-nums">
            <span className="text-slate-500 font-sans">총 거래 수</span>
            <span className="text-right text-slate-900 dark:text-slate-100">
              {formatInt(s.totalTrades)}회
            </span>
            <span className="text-slate-500 font-sans">평균 거래 수익률</span>
            <span
              className={`text-right ${
                s.avgTradeReturnPct >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatPct(s.avgTradeReturnPct)}
            </span>
            <span className="text-slate-500 font-sans">평균 보유 기간</span>
            <span className="text-right text-slate-900 dark:text-slate-100">
              {s.avgHoldBars.toFixed(1)}봉
            </span>
            <span className="text-slate-500 font-sans">현금 보유 비중</span>
            <span className="text-right text-slate-900 dark:text-slate-100">
              {s.cashHoldRatioPct.toFixed(1)}% ({formatInt(s.cashHoldBars)}봉)
            </span>
          </div>
        </div>
      </div>

      {/* Trade Ledger Table */}
      <div className="bg-white dark:bg-[#0E131A] border border-slate-200 dark:border-slate-800/80 rounded-lg overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800/80 bg-slate-50/70 dark:bg-[#111720]">
          <div className="flex items-baseline gap-2">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              거래 내역 (최신순)
            </h3>
            <span className="text-[11px] font-mono tabular-nums text-slate-500">
              {filteredTrades.length}건
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-0.5 p-0.5 bg-slate-200/70 dark:bg-[#0B0F14] rounded-md">
              {(['ALL', 'LONG', 'SHORT'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDirFilter(d)}
                  className={`px-2 py-1 text-[11px] font-medium rounded-[4px] cursor-pointer whitespace-nowrap ${
                    dirFilter === d
                      ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {d === 'ALL' ? '전체' : d}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-0.5 p-0.5 bg-slate-200/70 dark:bg-[#0B0F14] rounded-md">
              {(['ALL', 'WIN', 'LOSS'] as const).map((o) => (
                <button
                  key={o}
                  type="button"
                  onClick={() => setOutcomeFilter(o)}
                  className={`px-2 py-1 text-[11px] font-medium rounded-[4px] cursor-pointer whitespace-nowrap ${
                    outcomeFilter === o
                      ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {o === 'ALL' ? '모든 손익' : o === 'WIN' ? '수익' : '손실'}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs font-mono tabular-nums border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800/80 text-[11px] font-sans text-slate-500 dark:text-slate-400 bg-slate-50/40 dark:bg-[#0B0F14]/40">
                <th className="py-2.5 px-3 text-right font-medium">#</th>
                <th className="py-2.5 px-3 text-left font-medium">방향</th>
                <th className="py-2.5 px-3 text-left font-medium">진입일</th>
                <th className="py-2.5 px-3 text-left font-medium">청산일</th>
                <th className="py-2.5 px-3 text-right font-medium">진입가</th>
                <th className="py-2.5 px-3 text-right font-medium">청산가</th>
                <th className="py-2.5 px-3 text-right font-medium">보유봉</th>
                <th className="py-2.5 px-3 text-right font-medium">순수익률</th>
                <th className="py-2.5 px-3 text-right font-medium">누적수익률</th>
                <th className="py-2.5 px-3 text-left font-medium">채널</th>
                <th className="py-2.5 px-3 text-left font-medium">상태</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {visibleTrades.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-10 text-center font-sans text-slate-500">
                    선택한 조건에 해당하는 거래가 없습니다.
                  </td>
                </tr>
              ) : (
                visibleTrades.map((t) => (
                  <tr
                    key={t.id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-2 px-3 text-right text-slate-500">{t.id}</td>
                    <td
                      className={`py-2 px-3 font-semibold ${
                        t.direction === 'LONG'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {t.direction}
                    </td>
                    <td className="py-2 px-3 text-slate-700 dark:text-slate-300">
                      {t.entryDate.slice(0, 10)}
                    </td>
                    <td className="py-2 px-3 text-slate-700 dark:text-slate-300">
                      {t.exitDate.slice(0, 10)}
                    </td>
                    <td className="py-2 px-3 text-right text-slate-800 dark:text-slate-200">
                      {formatPrice(t.entryPrice, currency)}
                    </td>
                    <td className="py-2 px-3 text-right text-slate-800 dark:text-slate-200">
                      {formatPrice(t.exitPrice, currency)}
                    </td>
                    <td className="py-2 px-3 text-right text-slate-600 dark:text-slate-400">
                      {t.holdBars}
                    </td>
                    <td
                      className={`py-2 px-3 text-right font-semibold ${
                        t.netReturnPct > 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : t.netReturnPct < 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-500'
                      }`}
                    >
                      {formatPct(t.netReturnPct)}
                    </td>
                    <td className="py-2 px-3 text-right text-slate-700 dark:text-slate-300">
                      {formatPct(t.equityAfterPct)}
                    </td>
                    <td className="py-2 px-3">
                      <button
                        type="button"
                        onClick={() => onJumpToSegment(t.entrySegmentId)}
                        className="inline-flex items-center gap-0.5 text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        #{t.entrySegmentId}
                        <ArrowUpRight className="w-3 h-3" />
                      </button>
                    </td>
                    <td className="py-2 px-3 text-[11px] text-slate-500 dark:text-slate-400">
                      {t.status}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {filteredTrades.length > showCount && (
          <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800/80 text-center">
            <button
              type="button"
              onClick={() => setShowCount((c) => c + 100)}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
            >
              더 보기 ({filteredTrades.length - showCount}건 남음)
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
