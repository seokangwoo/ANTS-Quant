import React, {useState} from 'react';
import {ChevronDown, RotateCcw, X} from 'lucide-react';
import {
  DEFAULT_REGRESSION_CONFIG,
  type RegressionConfig,
} from '../utils/regressionEngine';
import {
  DEFAULT_BACKTEST_CONFIG,
  type BacktestConfig,
} from '../utils/backtestEngine';
import type {ChartDisplayOptions} from './RegressionChart';

interface ParameterSidebarProps {
  regConfig: RegressionConfig;
  onRegChange: (patch: Partial<RegressionConfig>) => void;
  btConfig: BacktestConfig;
  onBtChange: (patch: Partial<BacktestConfig>) => void;
  display: ChartDisplayOptions;
  onDisplayChange: (patch: Partial<ChartDisplayOptions>) => void;
  onResetAll: () => void;
  minDate: string;
  maxDate: string;
  onCloseMobile?: () => void;
}

interface SegmentedProps<T extends string> {
  label: string;
  value: T;
  options: Array<{value: T; label: string}>;
  onChange: (value: T) => void;
}

function Segmented<T extends string>({label, value, options, onChange}: SegmentedProps<T>) {
  return (
    <div className="space-y-1.5">
      <div className="text-[11px] font-medium text-slate-600 dark:text-slate-400">{label}</div>
      <div className="grid gap-1 p-0.5 bg-slate-100 dark:bg-[#0B0F14] rounded-md border border-slate-200 dark:border-slate-800" style={{gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))`}}>
        {options.map((opt) => {
          const active = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => onChange(opt.value)}
              aria-pressed={active}
              className={`px-2 py-1.5 text-[11px] font-medium rounded-[4px] transition-colors whitespace-nowrap truncate cursor-pointer ${
                active
                  ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface SliderRowProps {
  id: string;
  label: string;
  value: number;
  displayValue: string;
  min: number;
  max: number;
  step: number;
  onChange: (val: number) => void;
}

const SliderRow: React.FC<SliderRowProps> = ({
  id,
  label,
  value,
  displayValue,
  min,
  max,
  step,
  onChange,
}) => (
  <div className="space-y-1">
    <div className="flex items-center justify-between text-[11px]">
      <label htmlFor={id} className="text-slate-600 dark:text-slate-400">
        {label}
      </label>
      <span className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
        {displayValue}
      </span>
    </div>
    <input
      id={id}
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="w-full quant-slider"
    />
  </div>
);

interface SectionProps {
  title: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}

const Section: React.FC<SectionProps> = ({title, open, onToggle, children}) => (
  <div className="border-b border-slate-200 dark:border-slate-800/80">
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="w-full flex items-center justify-between px-4 py-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
    >
      <span>{title}</span>
      <ChevronDown
        className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
      />
    </button>
    {open && <div className="px-4 pb-4 pt-1 space-y-3">{children}</div>}
  </div>
);

export const ParameterSidebar: React.FC<ParameterSidebarProps> = ({
  regConfig,
  onRegChange,
  btConfig,
  onBtChange,
  display,
  onDisplayChange,
  onResetAll,
  minDate,
  maxDate,
  onCloseMobile,
}) => {
  const [openSec, setOpenSec] = useState({
    presets: true,
    channel: true,
    window: true,
    band: false,
    backtest: true,
    overlay: false,
  });

  const toggle = (key: keyof typeof openSec) =>
    setOpenSec((prev) => ({...prev, [key]: !prev[key]}));

  const applyPreset = (id: 'default' | 'counter' | 'long_only' | 'dynamic') => {
    if (id === 'default') {
      onRegChange({...DEFAULT_REGRESSION_CONFIG});
      onBtChange({...DEFAULT_BACKTEST_CONFIG, startDate: btConfig.startDate, endDate: btConfig.endDate});
    } else if (id === 'counter') {
      onRegChange({
        ...DEFAULT_REGRESSION_CONFIG,
        anchorMode: 'swing',
        breakRule: 'counter_trend',
        bandMultiplier: 2.1,
        minHoldBars: 3,
      });
      onBtChange({positionMode: 'long_only', executionTiming: 'anchor_close', feePct: 0.05});
    } else if (id === 'long_only') {
      onRegChange({
        ...DEFAULT_REGRESSION_CONFIG,
        anchorMode: 'swing',
        breakRule: 'both',
        touchSource: 'close',
        minHoldBars: 2,
      });
      onBtChange({positionMode: 'long_only', executionTiming: 'next_open', feePct: 0.05, cashAnnualYieldPct: 3.0});
    } else {
      onRegChange({
        ...DEFAULT_REGRESSION_CONFIG,
        anchorMode: 'dynamic',
        breakRule: 'both',
        baseWindow: 40,
        minWindow: 14,
        maxWindow: 90,
        backwardRatio: 1.0,
      });
      onBtChange({positionMode: 'long_short', executionTiming: 'anchor_close', feePct: 0.05});
    }
  };

  return (
    <aside
      aria-label="모델 및 백테스트 파라미터"
      className="flex flex-col h-full bg-white dark:bg-[#11161D] border-l border-slate-200 dark:border-slate-800/80 overflow-hidden"
    >
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-200 dark:border-slate-800/80 shrink-0">
        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
          파라미터 설정
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onResetAll}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-3 h-3" />
            초기화
          </button>
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="파라미터 패널 닫기"
              className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white rounded lg:hidden cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {/* Quick Strategy Presets */}
        <Section title="전략 프리셋" open={openSec.presets} onToggle={() => toggle('presets')}>
          <div className="grid grid-cols-2 gap-1.5">
            {[
              {id: 'default', label: '기본 스냅샷', sub: 'Swing · Both'},
              {id: 'counter', label: '추세 연장', sub: 'Counter · Long'},
              {id: 'long_only', label: '종가 롱전용', sub: 'Close · 3%현금'},
              {id: 'dynamic', label: '동적 윈도우', sub: 'Dynamic · Both'},
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p.id as 'default' | 'counter' | 'long_only' | 'dynamic')}
                className="text-left px-2.5 py-2 rounded-md border border-slate-200 dark:border-slate-800 hover:border-blue-500/60 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
              >
                <div className="text-[11px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                  {p.label}
                </div>
                <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
                  {p.sub}
                </div>
              </button>
            ))}
          </div>
        </Section>

        {/* Channel Anchor & Break Rules */}
        <Section title="채널 앵커 및 전환 규칙" open={openSec.channel} onToggle={() => toggle('channel')}>
          <Segmented
            label="신규 채널 시작점 (anchorMode)"
            value={regConfig.anchorMode}
            options={[
              {value: 'swing', label: '스윙 피벗'},
              {value: 'dynamic', label: '동적 윈도우'},
            ]}
            onChange={(anchorMode) => onRegChange({anchorMode})}
          />
          {regConfig.anchorMode === 'swing' && (
            <div className="grid grid-cols-2 gap-3 pt-0.5">
              <SliderRow
                id="swing-left"
                label="좌측 확인 (L)"
                value={regConfig.swingPivotLeft}
                displayValue={`${regConfig.swingPivotLeft}봉`}
                min={2}
                max={20}
                step={1}
                onChange={(swingPivotLeft) => onRegChange({swingPivotLeft})}
              />
              <SliderRow
                id="swing-right"
                label="우측 확인 (R)"
                value={regConfig.swingPivotRight}
                displayValue={`${regConfig.swingPivotRight}봉`}
                min={1}
                max={10}
                step={1}
                onChange={(swingPivotRight) => onRegChange({swingPivotRight})}
              />
            </div>
          )}
          <Segmented
            label="이탈 전환 조건 (breakRule)"
            value={regConfig.breakRule}
            options={[
              {value: 'both', label: '양방향 터치'},
              {value: 'counter_trend', label: '역추세만 전환'},
            ]}
            onChange={(breakRule) => onRegChange({breakRule})}
          />
        </Section>

        {/* Dynamic Window N(t) */}
        <Section title="동적 윈도우 N(t)" open={openSec.window} onToggle={() => toggle('window')}>
          <SliderRow
            id="base-window"
            label="기준 윈도우 (base)"
            value={regConfig.baseWindow}
            displayValue={`${regConfig.baseWindow}봉`}
            min={10}
            max={150}
            step={1}
            onChange={(baseWindow) => onRegChange({baseWindow})}
          />
          <div className="grid grid-cols-2 gap-3">
            <SliderRow
              id="min-window"
              label="최소 (min)"
              value={regConfig.minWindow}
              displayValue={`${regConfig.minWindow}`}
              min={5}
              max={60}
              step={1}
              onChange={(minWindow) =>
                onRegChange({minWindow, maxWindow: Math.max(minWindow, regConfig.maxWindow)})
              }
            />
            <SliderRow
              id="max-window"
              label="최대 (max)"
              value={regConfig.maxWindow}
              displayValue={`${regConfig.maxWindow}`}
              min={20}
              max={240}
              step={2}
              onChange={(maxWindow) =>
                onRegChange({maxWindow, minWindow: Math.min(regConfig.minWindow, maxWindow)})
              }
            />
          </div>
          <SliderRow
            id="baseline-lookback"
            label="기준선 Lookback"
            value={regConfig.baselineLookback}
            displayValue={`${regConfig.baselineLookback}봉`}
            min={5}
            max={60}
            step={1}
            onChange={(baselineLookback) => onRegChange({baselineLookback})}
          />
          <SliderRow
            id="volume-weight"
            label="거래량 가중치 α (RVOL)"
            value={regConfig.volumeWeight}
            displayValue={regConfig.volumeWeight.toFixed(2)}
            min={0}
            max={1.5}
            step={0.05}
            onChange={(volumeWeight) => onRegChange({volumeWeight})}
          />
          <SliderRow
            id="volatility-weight"
            label="변동성 가중치 β (ATR%)"
            value={regConfig.volatilityWeight}
            displayValue={regConfig.volatilityWeight.toFixed(2)}
            min={0}
            max={1.5}
            step={0.05}
            onChange={(volatilityWeight) => onRegChange({volatilityWeight})}
          />
          <Segmented
            label="고강도 시 반응 방향"
            value={regConfig.adaptationDirection}
            options={[
              {value: 'contract', label: '수축 (contract)'},
              {value: 'expand', label: '확장 (expand)'},
            ]}
            onChange={(adaptationDirection) => onRegChange({adaptationDirection})}
          />
        </Section>

        {/* Band & Touch Settings */}
        <Section title="밴드 및 판정 설정" open={openSec.band} onToggle={() => toggle('band')}>
          <SliderRow
            id="band-mult"
            label="표준편차 밴드 폭 (±σ)"
            value={regConfig.bandMultiplier}
            displayValue={`±${regConfig.bandMultiplier.toFixed(1)}σ`}
            min={0.8}
            max={3.8}
            step={0.1}
            onChange={(bandMultiplier) => onRegChange({bandMultiplier})}
          />
          <Segmented
            label="터치 판정 기준"
            value={regConfig.touchSource}
            options={[
              {value: 'wick', label: '꼬리 (wick)'},
              {value: 'close', label: '종가 (close)'},
            ]}
            onChange={(touchSource) => onRegChange({touchSource})}
          />
          <Segmented
            label="회귀 기준 가격"
            value={regConfig.priceSource}
            options={[
              {value: 'close', label: '종가 (close)'},
              {value: 'hlc3', label: 'HLC3'},
            ]}
            onChange={(priceSource) => onRegChange({priceSource})}
          />
          <SliderRow
            id="min-hold"
            label="최소 유지 봉수"
            value={regConfig.minHoldBars}
            displayValue={`${regConfig.minHoldBars}봉`}
            min={1}
            max={20}
            step={1}
            onChange={(minHoldBars) => onRegChange({minHoldBars})}
          />
          <SliderRow
            id="backward-ratio"
            label="백워드 표시 비율"
            value={regConfig.backwardRatio}
            displayValue={`${Math.round(regConfig.backwardRatio * 100)}%`}
            min={0.2}
            max={1.0}
            step={0.05}
            onChange={(backwardRatio) => onRegChange({backwardRatio})}
          />
        </Section>

        {/* Backtest Config */}
        <Section title="백테스트 설정" open={openSec.backtest} onToggle={() => toggle('backtest')}>
          <Segmented
            label="포지션 모드"
            value={btConfig.positionMode}
            options={[
              {value: 'long_short', label: '롱 · 숏'},
              {value: 'long_only', label: '롱 전용'},
            ]}
            onChange={(positionMode) => onBtChange({positionMode})}
          />
          <Segmented
            label="체결 시점"
            value={btConfig.executionTiming}
            options={[
              {value: 'anchor_close', label: '앵커 종가'},
              {value: 'next_open', label: '익일 시가'},
            ]}
            onChange={(executionTiming) => onBtChange({executionTiming})}
          />
          <SliderRow
            id="bt-fee"
            label="편도 수수료 + 슬리피지"
            value={btConfig.feePct}
            displayValue={`${btConfig.feePct.toFixed(2)}%`}
            min={0}
            max={0.5}
            step={0.01}
            onChange={(feePct) => onBtChange({feePct})}
          />
          <SliderRow
            id="bt-cash-yield"
            label="현금 보유 연이율"
            value={btConfig.cashAnnualYieldPct}
            displayValue={`${btConfig.cashAnnualYieldPct.toFixed(1)}%`}
            min={0}
            max={8}
            step={0.5}
            onChange={(cashAnnualYieldPct) => onBtChange({cashAnnualYieldPct})}
          />
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-600 dark:text-slate-400">테스트 구간</span>
              {(btConfig.startDate || btConfig.endDate) && (
                <button
                  type="button"
                  onClick={() => onBtChange({startDate: '', endDate: ''})}
                  className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  전체
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="date"
                aria-label="백테스트 시작일"
                min={minDate}
                max={maxDate}
                value={btConfig.startDate}
                onChange={(e) => onBtChange({startDate: e.target.value})}
                className="w-full px-2 py-1 text-[11px] font-mono tabular-nums bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200 focus:outline-none focus:border-blue-500"
              />
              <input
                type="date"
                aria-label="백테스트 종료일"
                min={minDate}
                max={maxDate}
                value={btConfig.endDate}
                onChange={(e) => onBtChange({endDate: e.target.value})}
                className="w-full px-2 py-1 text-[11px] font-mono tabular-nums bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>
        </Section>

        {/* Chart Overlay Display */}
        <Section title="차트 표시 옵션" open={openSec.overlay} onToggle={() => toggle('overlay')}>
          <Segmented
            label="회귀 채널 표시"
            value={display.channelVisibility}
            options={[
              {value: 'all', label: '전체'},
              {value: 'recent15', label: '15개'},
              {value: 'active', label: '활성'},
            ]}
            onChange={(channelVisibility) => onDisplayChange({channelVisibility})}
          />
          <div className="space-y-2 pt-1 text-xs text-slate-700 dark:text-slate-300">
            {[
              {key: 'showCenterLine', label: 'OLS 중심선 표시'},
              {key: 'showBands', label: '표준편차(±kσ) 밴드 표시'},
              {key: 'showChannelFill', label: '채널 내부 반투명 채움'},
              {key: 'showTouchMarkers', label: '밴드 터치 이탈 마커'},
              {key: 'showStrategySignals', label: '전략 진입 마커 (BUY / SHORT)'},
              {key: 'showSwingPivots', label: '확정 스윙 피벗 표시'},
              {key: 'showVolumePane', label: 'Pane 1: 거래량 · SMA'},
              {key: 'showWindowPane', label: 'Pane 2: 동적 윈도우 N(t) · ATR%'},
            ].map((item) => (
              <label key={item.key} className="flex items-center justify-between cursor-pointer select-none">
                <span className="text-[11px]">{item.label}</span>
                <input
                  type="checkbox"
                  checked={display[item.key as keyof ChartDisplayOptions] as boolean}
                  onChange={(e) =>
                    onDisplayChange({[item.key]: e.target.checked} as Partial<ChartDisplayOptions>)
                  }
                  className="accent-blue-600 w-3.5 h-3.5 rounded cursor-pointer"
                />
              </label>
            ))}
          </div>
        </Section>
      </div>
    </aside>
  );
};
