import React, {useEffect, useRef, useState} from 'react';
import {Loader2, Moon, Search, SlidersHorizontal, Sun, X} from 'lucide-react';
import type {CandlePaletteMode} from '../utils/formatters';

export interface SymbolSearchItem {
  symbol: string;
  displayCode: string;
  name: string;
  market: string;
  currency: string;
  isDomestic: boolean;
}

const QUICK_PRESETS: SymbolSearchItem[] = [
  {symbol: '005930', displayCode: '005930', name: '삼성전자', market: '코스피', currency: 'KRW', isDomestic: true},
  {symbol: '000660', displayCode: '000660', name: 'SK하이닉스', market: '코스피', currency: 'KRW', isDomestic: true},
  {symbol: '035420', displayCode: '035420', name: 'NAVER', market: '코스피', currency: 'KRW', isDomestic: true},
  {symbol: 'NVDA.O', displayCode: 'NVDA.O', name: '엔비디아', market: 'NASDAQ', currency: 'USD', isDomestic: false},
  {symbol: 'TSLA.O', displayCode: 'TSLA.O', name: '테슬라', market: 'NASDAQ', currency: 'USD', isDomestic: false},
  {symbol: 'AAPL.O', displayCode: 'AAPL.O', name: '애플', market: 'NASDAQ', currency: 'USD', isDomestic: false},
  {symbol: 'SPY', displayCode: 'SPY', name: 'SPY ETF', market: 'AMEX', currency: 'USD', isDomestic: false},
];

const RANGES = [
  {value: '1mo', label: '1M'},
  {value: '3mo', label: '3M'},
  {value: '6mo', label: '6M'},
  {value: '1y', label: '1Y'},
  {value: '2y', label: '2Y'},
  {value: '3y', label: '3Y'},
  {value: '5y', label: '5Y'},
  {value: '10y', label: '10Y'},
  {value: 'max', label: 'MAX'},
];

const INTERVALS = [
  {value: '60m', label: '60분'},
  {value: '1d', label: '일봉'},
  {value: '1wk', label: '주봉'},
  {value: '1mo', label: '월봉'},
];

interface SymbolSearchBarProps {
  currentSymbol: string;
  range: string;
  interval: string;
  loading: boolean;
  isDark: boolean;
  candlePalette: CandlePaletteMode;
  sidebarOpen: boolean;
  showSidebarToggle?: boolean;
  isScannerTab?: boolean;
  onSelectSymbol: (item: SymbolSearchItem) => void;
  onRangeChange: (range: string) => void;
  onIntervalChange: (interval: string) => void;
  onToggleTheme: () => void;
  onToggleCandlePalette: () => void;
  onToggleSidebar: () => void;
}

function filterPresetsByQuery(q: string): SymbolSearchItem[] {
  const low = q.toLowerCase();
  return QUICK_PRESETS.filter(
    (p) =>
      p.name.toLowerCase().includes(low) ||
      p.symbol.toLowerCase().includes(low) ||
      p.displayCode.toLowerCase().includes(low),
  );
}

export const SymbolSearchBar: React.FC<SymbolSearchBarProps> = ({
  currentSymbol,
  range,
  interval,
  loading,
  isDark,
  candlePalette,
  sidebarOpen,
  showSidebarToggle = true,
  isScannerTab = false,
  onSelectSymbol,
  onRangeChange,
  onIntervalChange,
  onToggleTheme,
  onToggleCandlePalette,
  onToggleSidebar,
}) => {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<SymbolSearchItem[]>(QUICK_PRESETS);
  const [resultsQuery, setResultsQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setResults(QUICK_PRESETS);
      setResultsQuery('');
      setIsSearching(false);
      setActiveIndex(0);
      return;
    }

    const controller = new AbortController();
    setIsSearching(true);
    // Avoid flashing unrelated stale presets while searching a new stock name
    const localHits = filterPresetsByQuery(trimmed);
    if (resultsQuery !== trimmed) {
      setResults(localHits);
      setActiveIndex(0);
    }

    const timer = window.setTimeout(async () => {
      try {
        const resp = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`, {
          signal: controller.signal,
        });
        if (!resp.ok) {
          if (!controller.signal.aborted) {
            setResults(localHits);
            setResultsQuery(trimmed);
            setIsSearching(false);
          }
          return;
        }
        const data = (await resp.json()) as {results?: SymbolSearchItem[]};
        if (controller.signal.aborted) return;
        const nextResults = Array.isArray(data.results) ? data.results : [];
        setResults(nextResults);
        setResultsQuery(trimmed);
        setActiveIndex(0);
        setIsSearching(false);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!controller.signal.aborted) {
          setResults(localHits);
          setResultsQuery(trimmed);
          setIsSearching(false);
        }
      }
    }, 120);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, open]);

  const chooseItem = (item: SymbolSearchItem) => {
    onSelectSymbol(item);
    setQuery('');
    setResults(QUICK_PRESETS);
    setResultsQuery('');
    setOpen(false);
    setActiveIndex(0);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;

    let candidates = resultsQuery === trimmed ? results : [];
    if (resultsQuery !== trimmed) {
      setIsSearching(true);
      try {
        const resp = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`);
        if (resp.ok) {
          const data = (await resp.json()) as {results?: SymbolSearchItem[]};
          if (Array.isArray(data.results)) {
            candidates = data.results;
            setResults(candidates);
            setResultsQuery(trimmed);
          }
        }
      } catch {
        // fall through to ticker fallback
      } finally {
        setIsSearching(false);
      }
    }

    if (candidates.length > 0) {
      const picked = candidates[activeIndex] ?? candidates[0];
      chooseItem(picked);
      return;
    }

    const upper = trimmed.toUpperCase();
    if (/^[A-Z0-9.^=_-]{1,24}$/i.test(upper)) {
      const isDom = /^\d{6}(\.(KS|KQ))?$/i.test(upper);
      chooseItem({
        symbol: upper,
        displayCode: upper,
        name: upper,
        market: isDom ? 'KRX' : 'US',
        currency: isDom ? 'KRW' : 'USD',
        isDomestic: isDom,
      });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (!open || results.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((idx) => (idx + 1) % results.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((idx) => (idx - 1 + results.length) % results.length);
    }
  };

  const trimmedQuery = query.trim();

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b border-slate-200 dark:border-slate-800/80 bg-white dark:bg-[#11161D]">
      {/* Left: Naver Search + Quick Presets */}
      <div className="flex flex-wrap items-center gap-2 min-w-0 w-full xl:w-auto">
        <div ref={boxRef} className="relative w-full sm:w-72 md:w-80 shrink-0">
          <form onSubmit={(e) => void handleSubmit(e)}>
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onFocus={() => setOpen(true)}
              onChange={(e) => {
                setQuery(e.target.value);
                setOpen(true);
              }}
              onKeyDown={handleKeyDown}
              placeholder="종목명·티커 검색 (삼성전자, 엔비디아, NVDA.O)"
              aria-label="종목 검색"
              aria-autocomplete="list"
              aria-expanded={open}
              className="w-full pl-8 pr-8 py-1.5 text-xs bg-slate-100 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
            />
            {isSearching ? (
              <Loader2
                aria-label="티커 검색 중"
                className="w-3.5 h-3.5 text-blue-500 animate-spin absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              />
            ) : (
              query.length > 0 && (
                <button
                  type="button"
                  aria-label="검색어 지우기"
                  onClick={() => {
                    setQuery('');
                    setResults(QUICK_PRESETS);
                    setResultsQuery('');
                    setOpen(true);
                    inputRef.current?.focus();
                  }}
                  className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )
            )}
          </form>

          {open && (
            <div
              role="listbox"
              aria-label="검색된 종목 목록"
              className="absolute left-0 right-0 mt-1 max-h-80 overflow-y-auto bg-white dark:bg-[#151C25] border border-slate-200 dark:border-slate-700 rounded-md shadow-lg z-50"
            >
              <div className="px-3 py-1.5 border-b border-slate-100 dark:border-slate-800 text-[10px] text-slate-500 dark:text-slate-400 flex items-center justify-between">
                <span>
                  {!trimmedQuery
                    ? '자주 찾는 종목'
                    : isSearching
                      ? `‘${trimmedQuery}’ 티커 불러오는 중...`
                      : `‘${trimmedQuery}’ 검색 결과 · 클릭하여 티커 선택`}
                </span>
                {trimmedQuery && !isSearching && results.length > 0 && (
                  <span className="font-mono tabular-nums">{results.length}건</span>
                )}
              </div>

              {results.length === 0 ? (
                <div className="px-3 py-3 text-xs text-slate-500 dark:text-slate-400">
                  {isSearching
                    ? '종목명으로 티커를 조회하고 있습니다...'
                    : '일치하는 종목이 없습니다. 다른 종목명이나 티커를 입력하세요.'}
                </div>
              ) : (
                results.map((item, idx) => {
                  const isHighlighted = idx === activeIndex;
                  return (
                    <button
                      key={`${item.symbol}-${item.market}`}
                      type="button"
                      role="option"
                      aria-selected={isHighlighted}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => chooseItem(item)}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-xs cursor-pointer transition-colors ${
                        isHighlighted
                          ? 'bg-blue-50 dark:bg-blue-500/15'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                          {item.name}
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                          {item.market}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums">
                        <span className="px-1.5 py-0.5 text-[11px] font-semibold rounded bg-slate-100 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-700 text-blue-600 dark:text-blue-400">
                          {item.symbol}
                        </span>
                        <span className="text-[10px] text-slate-400 w-7 text-right">
                          {item.currency}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Quick Presets */}
        <div className="hidden 2xl:flex items-center gap-0.5 text-xs">
          {QUICK_PRESETS.map((preset) => {
            const active =
              currentSymbol.toUpperCase() === preset.symbol.toUpperCase() ||
              currentSymbol.toUpperCase().replace(/\.(KS|KQ)$/, '') === preset.symbol;
            return (
              <button
                key={preset.symbol}
                type="button"
                onClick={() => onSelectSymbol(preset)}
                className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-slate-200 text-slate-900 dark:bg-slate-800 dark:text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/50'
                }`}
              >
                {preset.name}
              </button>
            );
          })}
        </div>
      </div>

      {/* Right: Range, Interval, Candle Palette, Theme, Parameter Drawer */}
      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0 max-w-full">
        {isScannerTab && (
          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
            스캔 기준:
          </span>
        )}
        <div
          role="group"
          aria-label="조회 기간"
          className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#0B0F14] rounded-md border border-slate-200 dark:border-slate-800 overflow-x-auto max-w-full"
        >
          {RANGES.map((r) => (
            <button
              key={r.value}
              type="button"
              disabled={loading}
              onClick={() => onRangeChange(r.value)}
              className={`px-1.5 sm:px-2 py-1 text-[10px] sm:text-[11px] font-mono font-medium rounded-[4px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                range === r.value
                  ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>

        <div
          role="group"
          aria-label="봉 간격"
          className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#0B0F14] rounded-md border border-slate-200 dark:border-slate-800"
        >
          {INTERVALS.map((iv) => (
            <button
              key={iv.value}
              type="button"
              disabled={loading}
              onClick={() => onIntervalChange(iv.value)}
              className={`px-2 py-1 text-[11px] font-medium rounded-[4px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                interval === iv.value
                  ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {iv.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={onToggleCandlePalette}
          title="캔들 색상 팔레트 전환 (한국식 적/청 ↔ 미국식 녹/적)"
          className="inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-[#0B0F14] hover:bg-slate-200/80 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
        >
          {candlePalette === 'kr' ? (
            <>
              <span className="text-red-500">적</span>
              <span className="text-slate-400">/</span>
              <span className="text-blue-500">청</span>
            </>
          ) : (
            <>
              <span className="text-emerald-500">녹</span>
              <span className="text-slate-400">/</span>
              <span className="text-red-500">적</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={isDark ? '라이트 모드로 전환' : '다크 모드로 전환'}
          className="p-1.5 text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-[#0B0F14] hover:bg-slate-200/80 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-md transition-colors cursor-pointer shrink-0"
        >
          {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
        </button>

        {showSidebarToggle && (
          <button
            type="button"
            onClick={onToggleSidebar}
            aria-expanded={sidebarOpen}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium border rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              sidebarOpen
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-slate-100 dark:bg-[#0B0F14] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-200/80 dark:hover:bg-slate-800'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>파라미터</span>
          </button>
        )}
      </div>
    </div>
  );
};
