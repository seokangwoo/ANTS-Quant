import React from 'react';
import {APP_THEMES, THEME_ORDER, type AppThemeId} from '../utils/themes';

interface ThemeFooterProps {
  theme: AppThemeId;
  onSelectTheme: (theme: AppThemeId) => void;
}

export const ThemeFooter: React.FC<ThemeFooterProps> = ({theme, onSelectTheme}) => {
  return (
    <footer className="border-t border-slate-200 dark:border-slate-800/90 bg-white dark:bg-[#0D1219] px-3 sm:px-5 py-3">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div
          className="flex flex-wrap items-center gap-1.5 sm:gap-2"
          role="group"
          aria-label="하단 디스플레이 테마 선택"
        >
          <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mr-1">
            Display_Theme:
          </span>
          {THEME_ORDER.map((id) => {
            const spec = APP_THEMES[id];
            const active = theme === id;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={active}
                title={spec.label}
                onClick={() => onSelectTheme(id)}
                className="qa-theme-btn rounded-[3px] whitespace-nowrap shrink-0"
              >
                {spec.shortLabel}
              </button>
            );
          })}
        </div>

        <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
          Quantitative Analysis
        </div>
      </div>
    </footer>
  );
};
