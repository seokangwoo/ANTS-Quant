import React from 'react';
import {
  evalSegmentAt,
  type OHLCVBar,
  type RegressionConfig,
  type RegressionResult,
} from '../utils/regressionEngine';
import {formatPrice} from '../utils/formatters';

interface FormulaViewProps {
  symbol: string;
  name: string;
  currency: string;
  bars: OHLCVBar[];
  regConfig: RegressionConfig;
  regResult: RegressionResult;
}

export const FormulaView: React.FC<FormulaViewProps> = ({
  symbol,
  name,
  currency,
  bars,
  regConfig,
  regResult,
}) => {
  const lastIdx = Math.max(0, bars.length - 1);
  const lastBar = bars[lastIdx];
  const lastMetric = regResult.barMetrics[lastIdx];
  const activeSeg = regResult.segments[regResult.segments.length - 1] ?? null;
  const activeEval = activeSeg ? evalSegmentAt(activeSeg, lastIdx) : null;
  const totalBornOut = regResult.segments.reduce((acc, s) => acc + s.bornOutCount, 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900 dark:text-white">
          다이나믹 선형회귀 수식 및 인과성 검증 ({name} · {symbol})
        </h2>
        <span className="text-xs font-mono text-slate-500">
          Zero-Lookahead · Born-Out = {totalBornOut}건
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 1. Dynamic Window Formula */}
        <section className="p-4 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#0D1219] space-y-3">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
            1. 거래량 · 변동성 기반 동적 윈도우 W(t)
          </h3>
          <div className="p-3 rounded bg-slate-50 dark:bg-[#0B0F14] border border-slate-200/70 dark:border-slate-800 font-mono text-xs space-y-1.5 text-slate-800 dark:text-slate-200 overflow-x-auto whitespace-nowrap">
            <div>RVOL(t) = Volume(t) / SMA(Volume, L={regConfig.baselineLookback})</div>
            <div>VolRatio(t) = ATR%(t) / SMA(ATR%, L={regConfig.baselineLookback})</div>
            <div>
              I(t) = w_vol·ln(clamp(RVOL, 0.3, 3.0)) + w_atr·ln(clamp(VolRatio, 0.3, 3.0))
            </div>
            <div>
              W(t) = round(clamp(W_base · exp({regConfig.adaptationDirection === 'contract' ? '-' : '+'}0.65 · I(t)), {regConfig.minWindow}, {regConfig.maxWindow}))
            </div>
          </div>

          {lastBar && lastMetric && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-xs font-mono tabular-nums">
              <div className="p-2.5 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800">
                <div className="text-[10px] font-sans text-slate-500">RVOL(t)</div>
                <div className="font-semibold text-slate-900 dark:text-white">
                  {lastMetric.rvol.toFixed(3)}x
                </div>
              </div>
              <div className="p-2.5 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800">
                <div className="text-[10px] font-sans text-slate-500">VolRatio(t)</div>
                <div className="font-semibold text-slate-900 dark:text-white">
                  {lastMetric.volRatio.toFixed(3)}x
                </div>
              </div>
              <div className="p-2.5 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800">
                <div className="text-[10px] font-sans text-slate-500">강도 계수 I(t)</div>
                <div className="font-semibold text-blue-600 dark:text-blue-400">
                  {lastMetric.intensityFactor >= 0 ? '+' : ''}
                  {lastMetric.intensityFactor.toFixed(4)}
                </div>
              </div>
              <div className="p-2.5 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800">
                <div className="text-[10px] font-sans text-slate-500">산출 윈도우 W(t)</div>
                <div className="font-semibold text-sky-600 dark:text-sky-400">
                  {lastMetric.dynamicWindow}봉
                </div>
              </div>
            </div>
          )}
        </section>

        {/* 2. OLS & Band Channel Equations */}
        <section className="p-4 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#0D1219] space-y-3">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
            2. OLS 최소제곱 회귀 및 ±kσ 채널 경계
          </h3>
          <div className="p-3 rounded bg-slate-50 dark:bg-[#0B0F14] border border-slate-200/70 dark:border-slate-800 font-mono text-xs space-y-1.5 text-slate-800 dark:text-slate-200 overflow-x-auto whitespace-nowrap">
            <div>slope = Cov(x, y) / Var(x),  x = i - fitStart</div>
            <div>center(t) = slope · (t - fitStart) + intercept</div>
            <div>σ = sqrt(SSE / (N - 2)),  R² = 1 - SSE / SST</div>
            <div>Upper(t) / Lower(t) = center(t) ± {regConfig.bandMultiplier.toFixed(1)} · σ</div>
          </div>

          {activeSeg && activeEval && lastBar && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-xs font-mono tabular-nums">
              <div className="p-2.5 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800">
                <div className="text-[10px] font-sans text-slate-500">활성 세그먼트</div>
                <div className="font-semibold text-slate-900 dark:text-white">
                  #{activeSeg.id} (W={activeSeg.windowUsed})
                </div>
              </div>
              <div className="p-2.5 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800">
                <div className="text-[10px] font-sans text-slate-500">기울기 / R²</div>
                <div className="font-semibold text-slate-900 dark:text-white">
                  {activeSeg.slope.toFixed(2)} / {activeSeg.rSquared.toFixed(3)}
                </div>
              </div>
              <div className="p-2.5 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800">
                <div className="text-[10px] font-sans text-slate-500">상단 밴드</div>
                <div className="font-semibold text-amber-600 dark:text-amber-400">
                  {formatPrice(activeEval.upper, currency)}
                </div>
              </div>
              <div className="p-2.5 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800">
                <div className="text-[10px] font-sans text-slate-500">하단 밴드</div>
                <div className="font-semibold text-sky-600 dark:text-sky-400">
                  {formatPrice(activeEval.lower, currency)}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* 3. Causal Rules */}
      <section className="p-4 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#0D1219] space-y-2.5 text-xs">
        <h3 className="font-semibold text-slate-900 dark:text-white">
          3. 완전 인과성(Zero-Lookahead) 및 세그먼트 전환 불변식
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-slate-600 dark:text-slate-300">
          <div className="p-3 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800 space-y-1">
            <div className="font-semibold text-slate-900 dark:text-white">
              확정 스윙 피벗 인과성
            </div>
            <p className="leading-relaxed">
              좌측 {regConfig.swingPivotLeft}봉·우측 {regConfig.swingPivotRight}봉 피벗은 오직{' '}
              <code className="font-mono">pivotIdx + R ≤ anchorIdx</code>가 성립한 확정 피벗만 참조합니다.
            </p>
          </div>
          <div className="p-3 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800 space-y-1">
            <div className="font-semibold text-slate-900 dark:text-white">
              Born-Out = 0 불변식
            </div>
            <p className="leading-relaxed">
              신규 채널 생성 시 앵커 종가 및 기준가격이 반드시 자체 ±kσ 밴드 내부에 포함되도록 검증하며, 현재 전체{' '}
              <strong className="font-mono">{regResult.segments.length}</strong>개 채널 중 이탈 생성은{' '}
              <strong className="font-mono text-emerald-600 dark:text-emerald-400">{totalBornOut}</strong>건입니다.
            </p>
          </div>
          <div className="p-3 rounded bg-slate-50 dark:bg-[#11161D] border border-slate-200/70 dark:border-slate-800 space-y-1">
            <div className="font-semibold text-slate-900 dark:text-white">
              anchorSlope 보존 원칙
            </div>
            <p className="leading-relaxed">
              <code className="font-mono">counter_trend</code> 모드에서 추세 연장 시 <code className="font-mono">slope</code>는 재적합되지만 백테스트 시그널은 생성 시점의{' '}
              <code className="font-mono">anchorSlope</code>만 사용합니다.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
};
