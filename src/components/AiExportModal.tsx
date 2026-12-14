import React, {useMemo, useState} from 'react';
import {Check, Copy, Download, X} from 'lucide-react';
import {
  buildAnalysisContextJson,
  buildAnalysisContextMarkdown,
  buildMetricsCsv,
} from '../utils/contextExporter';
import type {OHLCVBar, RegressionConfig, RegressionResult} from '../utils/regressionEngine';
import type {BacktestConfig, BacktestResult} from '../utils/backtestEngine';

interface AiExportModalProps {
  open: boolean;
  onClose: () => void;
  name: string;
  displayCode: string;
  currency: string;
  range: string;
  interval: string;
  bars: OHLCVBar[];
  regConfig: RegressionConfig;
  regResult: RegressionResult;
  btConfig: BacktestConfig;
  btResult: BacktestResult;
}

export const AiExportModal: React.FC<AiExportModalProps> = ({
  open,
  onClose,
  name,
  displayCode,
  currency,
  range,
  interval,
  bars,
  regConfig,
  regResult,
  btConfig,
  btResult,
}) => {
  const [format, setFormat] = useState<'markdown' | 'json'>('markdown');
  const [segCount, setSegCount] = useState(25);
  const [tradeCount, setTradeCount] = useState(25);
  const [barCount, setBarCount] = useState(60);
  const [includeEngineSpec, setIncludeEngineSpec] = useState(true);
  const [copied, setCopied] = useState(false);

  const outputText = useMemo(() => {
    const input = {
      name,
      displayCode,
      currency,
      range,
      interval,
      bars,
      regConfig,
      regResult,
      btConfig,
      btResult,
      recentSegmentsCount: segCount,
      recentTradesCount: tradeCount,
      recentBarsCount: barCount,
      includeEngineSpec,
    };
    return format === 'markdown'
      ? buildAnalysisContextMarkdown(input)
      : buildAnalysisContextJson(input);
  }, [
    format,
    name,
    displayCode,
    currency,
    range,
    interval,
    bars,
    regConfig,
    regResult,
    btConfig,
    btResult,
    segCount,
    tradeCount,
    barCount,
    includeEngineSpec,
  ]);

  if (!open) return null;

  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(outputText);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = outputText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const triggerDownload = (content: string, filename: string, mime: string) => {
    const blob = new Blob([content], {type: mime});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="AI 분석 컨텍스트 내보내기"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-4xl max-h-[88vh] flex flex-col bg-white dark:bg-[#0D1219] border border-slate-200 dark:border-slate-800 rounded-lg shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              AI 내보내기 ({name} · {displayCode})
            </h2>
            <p className="text-[11px] text-slate-500">
              현재 파라미터, 세그먼트, 매매내역 및 시계열 요약을 Markdown 또는 JSON으로 추출합니다.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#11161D] text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-0.5 p-0.5 bg-slate-200/70 dark:bg-[#0B0F14] rounded-md">
              <button
                type="button"
                onClick={() => setFormat('markdown')}
                className={`px-2.5 py-1 text-[11px] font-medium rounded-[4px] cursor-pointer ${
                  format === 'markdown'
                    ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Markdown 프롬프트
              </button>
              <button
                type="button"
                onClick={() => setFormat('json')}
                className={`px-2.5 py-1 text-[11px] font-medium rounded-[4px] cursor-pointer ${
                  format === 'json'
                    ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                JSON
              </button>
            </div>

            <label className="flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-400">
              <span>채널</span>
              <select
                value={segCount}
                onChange={(e) => setSegCount(Number(e.target.value))}
                className="px-1.5 py-0.5 font-mono bg-white dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 rounded"
              >
                <option value={15}>15</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
              </select>
            </label>

            <label className="flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-400">
              <span>거래</span>
              <select
                value={tradeCount}
                onChange={(e) => setTradeCount(Number(e.target.value))}
                className="px-1.5 py-0.5 font-mono bg-white dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 rounded"
              >
                <option value={15}>15</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
              </select>
            </label>

            <label className="flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-400">
              <span>OHLCV</span>
              <select
                value={barCount}
                onChange={(e) => setBarCount(Number(e.target.value))}
                className="px-1.5 py-0.5 font-mono bg-white dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 rounded"
              >
                <option value={30}>30봉</option>
                <option value={60}>60봉</option>
                <option value={120}>120봉</option>
              </select>
            </label>

            {format === 'markdown' && (
              <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeEngineSpec}
                  onChange={(e) => setIncludeEngineSpec(e.target.checked)}
                  className="accent-blue-600"
                />
                <span>엔진 수식 포함</span>
              </label>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={copyText}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? '복사됨' : '클립보드 복사'}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                triggerDownload(
                  outputText,
                  `QuantitativeAnalysis_${displayCode}.${format === 'markdown' ? 'md' : 'json'}`,
                  format === 'markdown' ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8',
                )
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-slate-200 dark:border-slate-800 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>.{format === 'markdown' ? 'md' : 'json'}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                triggerDownload(
                  buildMetricsCsv(bars, regResult),
                  `QuantitativeAnalysis_${displayCode}_metrics.csv`,
                  'text/csv;charset=utf-8',
                )
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-slate-200 dark:border-slate-800 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>전체 CSV</span>
            </button>
          </div>
        </div>

        <pre className="flex-1 overflow-auto p-4 text-[11px] font-mono leading-relaxed text-slate-800 dark:text-slate-200 bg-slate-50/40 dark:bg-[#0B0F14] whitespace-pre-wrap">
          {outputText}
        </pre>
      </div>
    </div>
  );
};
