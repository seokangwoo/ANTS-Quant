import React, {useMemo, useState} from 'react';
import {ArrowDown, ArrowUp, ArrowUpRight} from 'lucide-react';
import type {OHLCVBar, RegressionResult} from '../utils/regressionEngine';
import {
  getDefaultSortDirection,
  sortSegments,
  type SegmentSortKey,
  type SortDirection,
} from '../utils/segmentSort';
import {formatInt, formatSlope} from '../utils/formatters';
import {SegmentStatsCharts} from './SegmentStatsCharts';

interface SegmentsViewProps {
  bars: OHLCVBar[];
  regResult: RegressionResult;
  currency: string;
  highlightedSegmentId: number | null;
  onJumpToSegment: (segmentId: number) => void;
}

type TouchFilter = 'all' | 'upper' | 'lower' | 'active';
type SlopeFilter = 'all' | 'up' | 'down';

export const SegmentsView: React.FC<SegmentsViewProps> = ({
  bars,
  regResult,
  currency,
  highlightedSegmentId,
  onJumpToSegment,
}) => {
  const [touchFilter, setTouchFilter] = useState<TouchFilter>('all');
  const [slopeFilter, setSlopeFilter] = useState<SlopeFilter>('all');
  const [minR2, setMinR2] = useState(0);
  const [sortKey, setSortKey] = useState<SegmentSortKey>('id');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [showCount, setShowCount] = useState(50);

  const handleSort = (key: SegmentSortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir(getDefaultSortDirection(key));
    }
  };

  const s = regResult.summary;

  const filtered = useMemo(() => {
    const base = regResult.segments
      .filter((seg) => (touchFilter === 'all' ? true : seg.touchType === touchFilter))
      .filter((seg) =>
        slopeFilter === 'all' ? true : slopeFilter === 'up' ? seg.slope >= 0 : seg.slope < 0,
      )
      .filter((seg) => seg.rSquared >= minR2);
    return sortSegments(base, sortKey, sortDir);
  }, [regResult.segments, touchFilter, slopeFilter, minR2, sortKey, sortDir]);

  const visible = filtered.slice(0, showCount);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          동적 회귀 채널 세그먼트 내역
        </h2>
        <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
          <span>총 {formatInt(s.totalSegments)}개</span>
          <span className="mx-1.5" aria-hidden="true">·</span>
          <span>상단 {formatInt(s.upperTouches)} / 하단 {formatInt(s.lowerTouches)}</span>
          <span className="mx-1.5" aria-hidden="true">·</span>
          <span>평균 W {s.avgWindow.toFixed(1)}봉</span>
          <span className="mx-1.5" aria-hidden="true">·</span>
          <span>평균 전진 {s.avgForwardDuration.toFixed(1)}봉</span>
          <span className="mx-1.5" aria-hidden="true">·</span>
          <span>평균 R² {s.avgRSquared.toFixed(3)}</span>
        </div>
      </div>

      {/* Summary KPI Row */}
      <div className="qa-kpi-grid grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-px border border-slate-200 dark:border-slate-800/80 rounded-lg bg-slate-200 dark:bg-slate-800/80 overflow-hidden">
        {[
          {label: '총 채널 수', value: `${formatInt(s.totalSegments)}개`},
          {label: '상단 / 하단 터치', value: `${s.upperTouches} / ${s.lowerTouches}`},
          {label: '평균 윈도우 (W)', value: `${s.avgWindow.toFixed(1)}봉`},
          {label: 'W 최소 ~ 최대', value: `${s.minWindowUsed} ~ ${s.maxWindowUsed}`},
          {label: '평균 전진 유지', value: `${s.avgForwardDuration.toFixed(1)}봉`},
          {label: '평균 결정계수 R²', value: s.avgRSquared.toFixed(3)},
        ].map((item) => (
          <div key={item.label} className="px-3 sm:px-3.5 py-2.5 sm:py-3 bg-white dark:bg-[#0E131A]">
            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {item.label}
            </div>
            <div className="mt-1 text-sm font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {item.value}
            </div>
          </div>
        ))}
      </div>

      {/* Distribution Diagnostics */}
      <SegmentStatsCharts segments={regResult.segments} />

      {/* Segment Table */}
      <div className="bg-white dark:bg-[#0E131A] border border-slate-200 dark:border-slate-800/80 rounded-lg overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800/80 bg-slate-50/70 dark:bg-[#111720]">
          <div className="flex items-baseline gap-2">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              세그먼트 목록 (행 클릭 시 차트로 이동)
            </h3>
            <span className="text-[11px] font-mono tabular-nums text-slate-500">
              {filtered.length}개
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-0.5 p-0.5 bg-slate-200/70 dark:bg-[#0B0F14] rounded-md">
              {(
                [
                  {v: 'all', l: '전체'},
                  {v: 'upper', l: '상단이탈'},
                  {v: 'lower', l: '하단이탈'},
                  {v: 'active', l: '활성'},
                ] as const
              ).map((item) => (
                <button
                  key={item.v}
                  type="button"
                  onClick={() => setTouchFilter(item.v)}
                  className={`px-2 py-1 text-[11px] font-medium rounded-[4px] cursor-pointer whitespace-nowrap ${
                    touchFilter === item.v
                      ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {item.l}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-0.5 p-0.5 bg-slate-200/70 dark:bg-[#0B0F14] rounded-md">
              {(
                [
                  {v: 'all', l: '모든 기울기'},
                  {v: 'up', l: '상승'},
                  {v: 'down', l: '하락'},
                ] as const
              ).map((item) => (
                <button
                  key={item.v}
                  type="button"
                  onClick={() => setSlopeFilter(item.v)}
                  className={`px-2 py-1 text-[11px] font-medium rounded-[4px] cursor-pointer whitespace-nowrap ${
                    slopeFilter === item.v
                      ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {item.l}
                </button>
              ))}
            </div>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
              <span>최소 R²</span>
              <select
                value={minR2}
                onChange={(e) => setMinR2(Number(e.target.value))}
                className="px-2 py-1 text-[11px] font-mono bg-white dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
              >
                <option value={0}>0.0+</option>
                <option value={0.3}>0.3+</option>
                <option value={0.5}>0.5+</option>
                <option value={0.7}>0.7+</option>
                <option value={0.85}>0.85+</option>
              </select>
            </label>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs font-mono tabular-nums border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800/80 text-[11px] font-sans text-slate-500 dark:text-slate-400 bg-slate-50/40 dark:bg-[#0B0F14]/40 whitespace-nowrap">
                {(
                  [
                    {key: 'id', label: 'ID', align: 'right', pad: 'pl-3.5 pr-2.5'},
                    {key: 'drawStart', label: '시작 (DrawStart)', align: 'left', pad: 'px-2.5'},
                    {key: 'anchorIdx', label: '앵커 (Anchor)', align: 'left', pad: 'px-2.5'},
                    {key: 'fitEnd', label: '최종적합 (FitEnd)', align: 'left', pad: 'px-2.5'},
                    {key: 'endIdx', label: '종료 (End)', align: 'left', pad: 'px-2.5'},
                    {key: 'windowUsed', label: 'W', align: 'right', pad: 'px-2.5'},
                    {key: 'forwardBars', label: '전진봉', align: 'right', pad: 'px-2.5'},
                    {key: 'anchorSlope', label: '앵커기울기', align: 'right', pad: 'px-2.5'},
                    {key: 'slope', label: '최종기울기', align: 'right', pad: 'px-2.5'},
                    {key: 'rSquared', label: 'R²', align: 'right', pad: 'px-2.5'},
                    {key: 'touchType', label: '결과', align: 'left', pad: 'px-2.5'},
                  ] satisfies ReadonlyArray<{
                    key: SegmentSortKey;
                    label: string;
                    align: 'left' | 'right';
                    pad: string;
                  }>
                ).map((col) => {
                  const active = sortKey === col.key;
                  return (
                    <th
                      key={col.key}
                      aria-sort={
                        active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'
                      }
                      className={`py-2.5 ${col.pad} ${
                        col.align === 'right' ? 'text-right' : 'text-left'
                      } font-medium`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSort(col.key)}
                        title={`${col.label} 정렬`}
                        className={`inline-flex items-center gap-0.5 cursor-pointer transition-colors hover:text-slate-900 dark:hover:text-slate-100 ${
                          col.align === 'right' ? 'justify-end' : 'justify-start'
                        } ${active ? 'text-blue-600 dark:text-blue-400 font-semibold' : ''}`}
                      >
                        <span>{col.label}</span>
                        {active &&
                          (sortDir === 'asc' ? (
                            <ArrowUp className="w-3 h-3 shrink-0" />
                          ) : (
                            <ArrowDown className="w-3 h-3 shrink-0" />
                          ))}
                      </button>
                    </th>
                  );
                })}
                <th className="py-2.5 pl-2.5 pr-3.5 text-right font-medium">보기</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={12} className="py-10 text-center font-sans text-slate-500">
                    필터 조건에 맞는 세그먼트가 없습니다.
                  </td>
                </tr>
              ) : (
                visible.map((seg) => {
                  const isHl = seg.id === highlightedSegmentId;
                  return (
                    <tr
                      key={seg.id}
                      onClick={() => onJumpToSegment(seg.id)}
                      className={`transition-colors cursor-pointer ${
                        isHl
                          ? 'bg-blue-500/10'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="py-2 pl-3.5 pr-2.5 text-right font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        #{seg.id}
                      </td>
                      <td className="py-2 px-2.5 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {bars[seg.drawStart]?.dateLabel.slice(0, 10)}
                      </td>
                      <td className="py-2 px-2.5 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {bars[seg.anchorIdx]?.dateLabel.slice(0, 10)}
                      </td>
                      <td className="py-2 px-2.5 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {bars[seg.fitEnd]?.dateLabel.slice(0, 10)}
                      </td>
                      <td className="py-2 px-2.5 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {bars[seg.endIdx]?.dateLabel.slice(0, 10)}
                      </td>
                      <td className="py-2 px-2.5 text-right text-slate-800 dark:text-slate-200">
                        {seg.windowUsed}
                      </td>
                      <td className="py-2 px-2.5 text-right text-slate-800 dark:text-slate-200">
                        {seg.forwardBars}
                      </td>
                      <td
                        className={`py-2 px-2.5 text-right whitespace-nowrap ${
                          seg.anchorSlope >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {formatSlope(seg.anchorSlope, currency)}
                      </td>
                      <td
                        className={`py-2 px-2.5 text-right whitespace-nowrap ${
                          seg.slope >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {formatSlope(seg.slope, currency)}
                      </td>
                      <td className="py-2 px-2.5 text-right text-slate-800 dark:text-slate-200">
                        {seg.rSquared.toFixed(3)}
                      </td>
                      <td
                        className={`py-2 px-2.5 font-medium whitespace-nowrap ${
                          seg.touchType === 'active'
                            ? 'text-blue-600 dark:text-blue-400'
                            : seg.touchType === 'upper'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {seg.touchType}
                      </td>
                      <td className="py-2 pl-2.5 pr-3.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onJumpToSegment(seg.id);
                          }}
                          aria-label={`채널 #${seg.id} 차트에서 보기`}
                          className="inline-flex items-center gap-0.5 text-blue-600 dark:text-blue-400 hover:underline font-sans text-[11px] cursor-pointer whitespace-nowrap"
                        >
                          차트
                          <ArrowUpRight className="w-3 h-3 shrink-0" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {filtered.length > showCount && (
          <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800/80 text-center">
            <button
              type="button"
              onClick={() => setShowCount((c) => c + 100)}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
            >
              더 보기 ({filtered.length - showCount}개 남음)
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
