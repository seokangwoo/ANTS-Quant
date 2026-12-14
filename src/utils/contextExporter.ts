import type {BacktestConfig, BacktestResult} from './backtestEngine';
import {
  evalSegmentAt,
  type OHLCVBar,
  type RegressionConfig,
  type RegressionResult,
} from './regressionEngine';
import {
  formatInt,
  formatPct,
  formatPrice,
  intervalToKorean,
  rangeToLabel,
} from './formatters';

export interface ContextExportInput {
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
  recentSegmentsCount?: number;
  recentTradesCount?: number;
  recentBarsCount?: number;
  includeEngineSpec?: boolean;
}

export function buildMetricsCsv(
  bars: OHLCVBar[],
  regResult: RegressionResult,
  limit?: number,
): string {
  const start = limit && limit > 0 ? Math.max(0, bars.length - limit) : 0;
  const lines = ['Date,Open,High,Low,Close,Volume,RVOL,ATRPct,DynWindow'];
  for (let i = start; i < bars.length; i++) {
    const b = bars[i];
    const m = regResult.barMetrics[i];
    lines.push(
      [
        b.dateLabel,
        b.open,
        b.high,
        b.low,
        b.close,
        Math.round(b.volume),
        m ? m.rvol.toFixed(3) : '1.000',
        m ? (m.atrPct * 100).toFixed(3) : '0.000',
        m ? m.dynamicWindow : 0,
      ].join(','),
    );
  }
  return lines.join('\n');
}

export function buildAnalysisContextMarkdown(input: ContextExportInput): string {
  const {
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
    recentSegmentsCount = 25,
    recentTradesCount = 25,
    recentBarsCount = 60,
    includeEngineSpec = false,
  } = input;

  if (bars.length === 0) {
    return `# Quantitative Analysis 분석 컨텍스트 (${name} · ${displayCode})\n\n데이터가 없습니다.`;
  }

  const lastIdx = bars.length - 1;
  const lastBar = bars[lastIdx];
  const lastMetric = regResult.barMetrics[lastIdx];
  const activeSeg = regResult.segments[regResult.segments.length - 1];
  const firstDate = bars[0].dateLabel;
  const lastDate = lastBar.dateLabel;

  let channelLines = '- **현재 활성 채널**: 없음';
  if (activeSeg) {
    const ev = evalSegmentAt(activeSeg, lastIdx);
    const halfBand = Math.max(1e-9, ev.upper - ev.center);
    const posPct = ((lastBar.close - ev.center) / halfBand) * 100;
    const slopePctPerBar = lastBar.close > 0 ? (activeSeg.slope / lastBar.close) * 100 : 0;
    channelLines = [
      `- **현재 활성 채널 (#${activeSeg.id})**: 시작 ${bars[activeSeg.drawStart]?.dateLabel} → 앵커 ${bars[activeSeg.anchorIdx]?.dateLabel} → 현재 ${lastDate} (R²=${activeSeg.rSquared.toFixed(3)})`,
      `- **현재 밴드 범위 (±${activeSeg.bandMultiplier.toFixed(1)}σ)**: 하단 ${formatPrice(ev.lower, currency)} · 중심 ${formatPrice(ev.center, currency)} · 상단 ${formatPrice(ev.upper, currency)}`,
      `- **채널 내 위치 (-100%~+100% 기준)**: ${formatPct(posPct, 1)}`,
      `- **현재 기울기**: ${activeSeg.slope.toFixed(2)} / 봉 (${formatPct(slopePctPerBar, 3)}/봉) · 앵커 시점 기울기: ${activeSeg.anchorSlope.toFixed(2)} / 봉`,
    ].join('\n');
  }

  const anchorDesc =
    regConfig.anchorMode === 'swing'
      ? `상단 돌파 시 직전 확정 스윙 저가, 하단 돌파 시 직전 확정 스윙 고가 — 좌 ${regConfig.swingPivotLeft}봉 · 우 ${regConfig.swingPivotRight}봉 확인`
      : '돌파 시점의 동적 윈도우 N(t) 기준 백워드 시작점';

  const breakDesc =
    regConfig.breakRule === 'both'
      ? '상·하단 어느 쪽이든 터치 시 절단·재생성'
      : '추세 반대 밴드 터치 시에만 절단·재생성 (동일 방향 돌파 시 적합 연장)';

  const s = regResult.summary;
  const recentSegs = regResult.segments.slice(-recentSegmentsCount);
  const segRows = recentSegs
    .map((seg) => {
      const ds = bars[seg.drawStart]?.dateLabel ?? '';
      const an = bars[seg.anchorIdx]?.dateLabel ?? '';
      const fe = bars[seg.fitEnd]?.dateLabel ?? '';
      const en = bars[seg.endIdx]?.dateLabel ?? '';
      return `| #${seg.id} | ${ds} | ${an} | ${fe} | ${en} | ${seg.windowUsed} | ${seg.forwardBars} | ${seg.anchorSlope.toFixed(2)} | ${seg.slope.toFixed(2)} | ${seg.rSquared.toFixed(3)} | ${seg.touchType} |`;
    })
    .join('\n');

  const b = btResult.summary;
  const recentTrades = btResult.trades.slice(-recentTradesCount);
  const tradeRows = recentTrades
    .map(
      (t) =>
        `| ${t.id} | ${t.direction} | ${t.entryDate} | ${t.exitDate} | ${formatPrice(t.entryPrice, currency)} | ${formatPrice(t.exitPrice, currency)} | ${t.holdBars} | ${formatPct(t.netReturnPct, 2)} | ${formatPct(t.equityAfterPct, 2)} | ${t.status} |`,
    )
    .join('\n');

  const csvBlock = buildMetricsCsv(bars, regResult, recentBarsCount);
  const actualBarsExported = Math.min(bars.length, recentBarsCount);

  const sections = [
    `# Quantitative Analysis 분석 컨텍스트 (${name} · ${displayCode})`,
    '',
    '> 동적 선형회귀 채널 오버레이 및 기울기 전략 백테스트 시스템(Quantitative Analysis)에서 추출한 분석 스냅샷입니다.',
    '',
    '## 1. 종목 및 현재 채널 스냅샷',
    `- **종목 / 티커**: ${name} (${displayCode})`,
    `- **통화 / 타임프레임**: ${currency} / ${rangeToLabel(range)} · ${intervalToKorean(interval)}`,
    `- **전체 데이터 기간**: ${firstDate} ~ ${lastDate} (${formatInt(bars.length)}봉)`,
    `- **최신 봉 (${lastDate})**: 시 ${formatPrice(lastBar.open, currency)} / 고 ${formatPrice(lastBar.high, currency)} / 저 ${formatPrice(lastBar.low, currency)} / 종 ${formatPrice(lastBar.close, currency)} / 거래량 ${formatInt(lastBar.volume)}`,
    `- **최신 지표**: RVOL ${lastMetric.rvol.toFixed(2)}x · ATR% ${(lastMetric.atrPct * 100).toFixed(2)}% · 동적 윈도우 N(t)=${lastMetric.dynamicWindow}봉`,
    channelLines,
    `- **현재 전략 포지션**: ${b.currentPosition}`,
    '',
    '## 2. 모델 파라미터 및 규칙',
    `- **신규 채널 참조 시작점 (anchorMode)**: \`${regConfig.anchorMode}\` (${anchorDesc})`,
    `- **채널 이탈 전환 조건 (breakRule)**: \`${regConfig.breakRule}\` (${breakDesc})`,
    `- **동적 윈도우 설정**: 기준 ${regConfig.baseWindow}봉 (범위 ${regConfig.minWindow}~${regConfig.maxWindow}봉), 기준선 Lookback ${regConfig.baselineLookback}봉, α(RVOL)=${regConfig.volumeWeight.toFixed(2)}, β(ATR%)=${regConfig.volatilityWeight.toFixed(2)}, 방향=\`${regConfig.adaptationDirection}\``,
    `- **밴드/판정 설정**: 폭 ±${regConfig.bandMultiplier.toFixed(1)}σ, 터치 기준=\`${regConfig.touchSource}\`, 회귀 가격=\`${regConfig.priceSource}\`, 최소 유지 봉수=${regConfig.minHoldBars}봉, 백워드 비율=${Math.round(regConfig.backwardRatio * 100)}%`,
    `- **백테스트 설정**: 포지션 모드=\`${btConfig.positionMode}\`, 체결 시점=\`${btConfig.executionTiming}\`, 편도 수수료=${btConfig.feePct.toFixed(2)}%, 현금 연이율=${btConfig.cashAnnualYieldPct.toFixed(1)}%, 테스트 구간=${b.actualStartDate} ~ ${b.actualEndDate} (${b.testedBars}봉)`,
    '',
    `## 3. 세그먼트 요약 및 최근 채널 목록 (최근 ${recentSegs.length}개)`,
    `- **총 채널 수**: ${s.totalSegments}개 (상단터치 ${s.upperTouches}회 / 하단터치 ${s.lowerTouches}회) · 평균 윈도우 ${s.avgWindow.toFixed(1)}봉 · 평균 전진 유지 ${s.avgForwardDuration.toFixed(1)}봉 · 평균 R² ${s.avgRSquared.toFixed(3)}`,
    '',
    '| ID | 시작(DrawStart) | 앵커(Anchor) | 최종적합(FitEnd) | 종료(End) | W | 전진봉 | 앵커기울기 | 최종기울기 | R² | 결과 |',
    '|---:|:---|:---|:---|:---|---:|---:|---:|---:|---:|:---|',
    segRows,
    '',
    `## 4. 기울기 전략 백테스트 요약 및 최근 거래 (최근 ${recentTrades.length}건)`,
    `- **전략 누적 수익률**: ${formatPct(b.totalReturnPct)} vs **B&H**: ${formatPct(b.benchmarkReturnPct)} (**알파**: ${b.alphaPct > 0 ? '+' : ''}${b.alphaPct.toFixed(2)}%p)`,
    `- **CAGR**: ${formatPct(b.cagrPct)} · **MDD**: ${formatPct(b.mddPct)} · **Sharpe**: ${b.sharpeRatio.toFixed(2)} · **승률**: ${b.winRatePct.toFixed(1)}% · **Profit Factor**: ${b.profitFactor.toFixed(2)} · **총 거래**: ${b.totalTrades}회 (Long ${b.longTrades} / Short ${b.shortTrades}, 현금비중 ${b.cashHoldRatioPct.toFixed(1)}%)`,
    '',
    '| # | 방향 | 진입일 | 청산일 | 진입가 | 청산가 | 보유봉 | 순수익률(%) | 누적수익률(%) | 상태 |',
    '|---:|:---|:---|:---|---:|---:|---:|---:|---:|:---|',
    tradeRows || '| - | - | - | - | - | - | - | - | - | 없음 |',
    '',
    `## 5. OHLCV 및 동적 지표 시계열 (${actualBarsExported}봉)`,
    '```csv',
    csvBlock,
    '```',
  ];

  if (includeEngineSpec) {
    sections.push(
      '',
      '## 6. 핵심 엔진 수식 명세 (Zero-Lookahead)',
      '```text',
      'I(t) = w_vol * ln(clamp(RVOL(t), 0.3, 3.0)) + w_atr * ln(clamp(VolRatio(t), 0.3, 3.0))',
      'W(t) = round(clamp(W_base * exp(∓ 0.65 * I(t)), W_min, W_max))',
      'OLS on [fitStart .. fitEnd] -> center ± k*stdDev, bornOut = 0 guaranteed at anchorIdx',
      'Backtest entry signal uses strictly seg.anchorSlope (frozen at anchorIdx)',
      '```',
    );
  }

  return sections.join('\n');
}

export function buildAnalysisContextJson(input: ContextExportInput): string {
  const {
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
    recentSegmentsCount = 25,
    recentTradesCount = 25,
    recentBarsCount = 60,
  } = input;

  return JSON.stringify(
    {
      meta: {
        name,
        displayCode,
        currency,
        range,
        interval,
        barCount: bars.length,
        exportedAt: new Date().toISOString(),
      },
      regConfig,
      btConfig,
      regressionSummary: regResult.summary,
      backtestSummary: btResult.summary,
      recentSegments: regResult.segments.slice(-recentSegmentsCount),
      recentTrades: btResult.trades.slice(-recentTradesCount),
      recentBars: bars.slice(-recentBarsCount).map((b, idx) => {
        const globalIdx = Math.max(0, bars.length - recentBarsCount) + idx;
        const m = regResult.barMetrics[globalIdx];
        return {
          ...b,
          rvol: m?.rvol ?? 1,
          atrPct: m ? m.atrPct * 100 : 0,
          dynamicWindow: m?.dynamicWindow ?? 0,
        };
      }),
    },
    null,
    2,
  );
}
