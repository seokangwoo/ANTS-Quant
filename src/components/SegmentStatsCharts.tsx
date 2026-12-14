import React, {useMemo} from 'react';
import type {RegressionSegment} from '../utils/regressionEngine';

interface SegmentStatsChartsProps {
  segments: RegressionSegment[];
}

export const SegmentStatsCharts: React.FC<SegmentStatsChartsProps> = ({segments}) => {
  const stats = useMemo(() => {
    const r2Bins = Array.from({length: 10}, (_, i) => ({
      label: `${(i * 0.1).toFixed(1)}`,
      count: 0,
    }));
    const fwdLabels = ['1', '2', '3-4', '5-8', '9-15', '16-30', '31+'];
    const fwdBins = fwdLabels.map((label) => ({label, count: 0}));

    let posSlope = 0;
    let negSlope = 0;
    let upper = 0;
    let lower = 0;

    for (const s of segments) {
      const rIdx = Math.min(9, Math.max(0, Math.floor(s.rSquared * 10)));
      r2Bins[rIdx].count++;

      const f = s.forwardBars;
      const fIdx =
        f <= 1 ? 0 : f === 2 ? 1 : f <= 4 ? 2 : f <= 8 ? 3 : f <= 15 ? 4 : f <= 30 ? 5 : 6;
      fwdBins[fIdx].count++;

      if (s.slope >= 0) posSlope++;
      else negSlope++;

      if (s.touchType === 'upper') upper++;
      else if (s.touchType === 'lower') lower++;
    }

    const maxR2 = Math.max(1, ...r2Bins.map((b) => b.count));
    const maxFwd = Math.max(1, ...fwdBins.map((b) => b.count));
    return {r2Bins, fwdBins, maxR2, maxFwd, posSlope, negSlope, upper, lower};
  }, [segments]);

  const totalTouches = Math.max(1, stats.upper + stats.lower);
  const upperPct = (stats.upper / totalTouches) * 100;
  const totalSlopes = Math.max(1, stats.posSlope + stats.negSlope);
  const posPct = (stats.posSlope / totalSlopes) * 100;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
      {/* R² Distribution */}
      <div className="p-4 bg-white dark:bg-[#0E131A] border border-slate-200 dark:border-slate-800/80 rounded-lg">
        <div className="flex items-baseline justify-between mb-3">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            결정계수 (R²) 분포
          </h3>
          <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            0.0 — 1.0
          </span>
        </div>
        <div className="flex items-end gap-1.5 h-24">
          {stats.r2Bins.map((bin, idx) => {
            const pct = (bin.count / stats.maxR2) * 100;
            return (
              <div key={bin.label} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                <div
                  title={`R² ${bin.label}~${((idx + 1) * 0.1).toFixed(1)}: ${bin.count}개`}
                  className="w-full bg-blue-500/75 dark:bg-blue-400/75 rounded-t-[2px] transition-opacity hover:opacity-100 opacity-85"
                  style={{height: `${Math.max(bin.count > 0 ? 5 : 0, pct)}%`}}
                />
                <span className="text-[9px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {idx % 2 === 0 ? bin.label : ''}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Forward Hold Duration */}
      <div className="p-4 bg-white dark:bg-[#0E131A] border border-slate-200 dark:border-slate-800/80 rounded-lg">
        <div className="flex items-baseline justify-between mb-3">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            전진 유지 봉수 분포
          </h3>
          <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            단위: 봉
          </span>
        </div>
        <div className="flex items-end gap-2 h-24">
          {stats.fwdBins.map((bin) => {
            const pct = (bin.count / stats.maxFwd) * 100;
            return (
              <div key={bin.label} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                <span className="text-[9px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {bin.count > 0 ? bin.count : ''}
                </span>
                <div
                  className="w-full bg-violet-500/75 dark:bg-violet-400/75 rounded-t-[2px]"
                  style={{height: `${Math.max(bin.count > 0 ? 5 : 0, pct * 0.78)}%`}}
                />
                <span className="text-[9px] font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                  {bin.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Break & Slope Balance */}
      <div className="p-4 bg-white dark:bg-[#0E131A] border border-slate-200 dark:border-slate-800/80 rounded-lg flex flex-col justify-between gap-4">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
          이탈 방향 및 기울기 비중
        </h3>
        <div className="space-y-4">
          <div>
            <div className="flex justify-between text-[11px] font-mono tabular-nums mb-1.5">
              <span className="text-emerald-600 dark:text-emerald-400">
                상단 이탈 {stats.upper} ({upperPct.toFixed(1)}%)
              </span>
              <span className="text-rose-600 dark:text-rose-400">
                하단 이탈 {stats.lower} ({(100 - upperPct).toFixed(1)}%)
              </span>
            </div>
            <div className="w-full h-2.5 bg-rose-500/60 rounded overflow-hidden">
              <div
                className="h-full bg-emerald-500/80"
                style={{width: `${upperPct}%`}}
              />
            </div>
          </div>
          <div>
            <div className="flex justify-between text-[11px] font-mono tabular-nums mb-1.5">
              <span className="text-sky-600 dark:text-sky-400">
                상승 기울기 {stats.posSlope} ({posPct.toFixed(1)}%)
              </span>
              <span className="text-amber-600 dark:text-amber-400">
                하락 기울기 {stats.negSlope} ({(100 - posPct).toFixed(1)}%)
              </span>
            </div>
            <div className="w-full h-2.5 bg-amber-500/60 rounded overflow-hidden">
              <div
                className="h-full bg-sky-500/80"
                style={{width: `${posPct}%`}}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
