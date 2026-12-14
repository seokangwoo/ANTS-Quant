import React from 'react';

export type AppTab =
  | 'chart'
  | 'valuation'
  | 'scanner'
  | 'segments'
  | 'backtest'
  | 'formula';

interface HeaderProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
}

const NAV_TABS: Array<{id: AppTab; label: string}> = [
  {id: 'chart', label: '차트 오버레이'},
  {id: 'valuation', label: 'PER·PBR 밴드'},
  {id: 'scanner', label: '시장 스캐너'},
  {id: 'segments', label: '세그먼트 로그'},
  {id: 'backtest', label: '전략 테스트'},
  {id: 'formula', label: '다이나믹 수식'},
];

export const Header: React.FC<HeaderProps> = ({activeTab, onSelectTab}) => {
  return (
    <header className="sticky top-0 z-30 flex flex-wrap sm:flex-nowrap items-center justify-between gap-x-3 sm:gap-6 sm:h-12 px-3 sm:px-5 border-b border-slate-200 dark:border-slate-800/90 bg-white/95 dark:bg-[#0D1219]/95 backdrop-blur-xs">
      {/* Zone 1: Wordmark */}
      <a
        href="#top"
        onClick={(e) => {
          e.preventDefault();
          onSelectTab('chart');
        }}
        className="qa-brand font-display text-[15px] font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 h-11 sm:h-auto flex items-center"
      >
        Quantitative Analysis
      </a>

      {/* Zone 2: 6 single-line nav links */}
      <nav
        aria-label="주요 분석 메뉴"
        className="order-2 w-full sm:w-auto flex items-center gap-3 sm:gap-5 min-w-0 overflow-x-auto border-t sm:border-t-0 border-slate-200 dark:border-slate-800/80 -mx-3 px-3 sm:mx-0 sm:px-0 text-[12px] sm:text-[13px] font-medium"
      >
        {NAV_TABS.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => onSelectTab(tab.id)}
              className={`relative py-2.5 sm:py-3.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                active
                  ? 'text-slate-900 dark:text-white font-semibold'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {tab.label}
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 right-0 bottom-0 h-[2px] bg-blue-600 dark:bg-blue-400"
                />
              )}
            </button>
          );
        })}
      </nav>
    </header>
  );
};
