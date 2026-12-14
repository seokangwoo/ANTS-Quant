import type {OHLCVBar, RegressionSegment} from './regressionEngine';

export type PositionMode = 'long_short' | 'long_only';
export type ExecutionTiming = 'anchor_close' | 'next_open';

export interface BacktestConfig {
  positionMode: PositionMode;
  executionTiming: ExecutionTiming;
  feePct: number; // one-way fee + slippage in % (e.g. 0.05 means 0.05%)
  cashAnnualYieldPct: number; // optional annualized yield while holding Cash (default 0%)
  startDate: string; // YYYY-MM-DD or '' for earliest
  endDate: string; // YYYY-MM-DD or '' for latest
}

export const DEFAULT_BACKTEST_CONFIG: BacktestConfig = {
  positionMode: 'long_short',
  executionTiming: 'anchor_close',
  feePct: 0.05,
  cashAnnualYieldPct: 0,
  startDate: '',
  endDate: '',
};

export type TradeDirection = 'LONG' | 'SHORT';

export interface StrategySignal {
  barIdx: number;
  time: number;
  dateLabel: string;
  action: TradeDirection | 'FLAT';
  segmentId: number;
  slope: number;
  price: number;
}

export interface BacktestTrade {
  id: number;
  direction: TradeDirection;
  entryIdx: number;
  exitIdx: number;
  entryDate: string;
  exitDate: string;
  entryPrice: number;
  exitPrice: number;
  entrySegmentId: number;
  exitSegmentId: number | null;
  entrySlope: number;
  holdBars: number;
  grossReturnPct: number;
  netReturnPct: number;
  equityAfterPct: number; // cumulative return % after this trade
  status: 'CLOSED' | 'OPEN';
}

export interface EquityPoint {
  index: number;
  time: number;
  dateLabel: string;
  strategyPct: number;
  benchmarkPct: number;
  drawdownPct: number;
  position: TradeDirection | 'FLAT';
}

export interface BacktestSummary {
  totalReturnPct: number;
  benchmarkReturnPct: number;
  alphaPct: number;
  cagrPct: number;
  mddPct: number;
  sharpeRatio: number;
  winRatePct: number;
  profitFactor: number;
  totalTrades: number;
  longTrades: number;
  shortTrades: number;
  avgTradeReturnPct: number;
  avgHoldBars: number;
  cashHoldBars: number;
  cashHoldRatioPct: number;
  currentPosition: TradeDirection | 'FLAT';
  actualStartDate: string;
  actualEndDate: string;
  testedBars: number;
}

export interface BacktestResult {
  signals: StrategySignal[];
  trades: BacktestTrade[];
  equityCurve: EquityPoint[];
  summary: BacktestSummary;
}

export function runSlopeBacktest(
  bars: OHLCVBar[],
  segments: RegressionSegment[],
  config: BacktestConfig,
  interval = '1d',
): BacktestResult {
  const emptyResult: BacktestResult = {
    signals: [],
    trades: [],
    equityCurve: [],
    summary: {
      totalReturnPct: 0,
      benchmarkReturnPct: 0,
      alphaPct: 0,
      cagrPct: 0,
      mddPct: 0,
      sharpeRatio: 0,
      winRatePct: 0,
      profitFactor: 0,
      totalTrades: 0,
      longTrades: 0,
      shortTrades: 0,
      avgTradeReturnPct: 0,
      avgHoldBars: 0,
      cashHoldBars: 0,
      cashHoldRatioPct: 0,
      currentPosition: 'FLAT',
      actualStartDate: bars[0]?.dateLabel.slice(0, 10) ?? '',
      actualEndDate: bars[bars.length - 1]?.dateLabel.slice(0, 10) ?? '',
      testedBars: 0,
    },
  };

  if (bars.length < 2 || segments.length === 0) {
    return emptyResult;
  }

  // Resolve requested [startDate .. endDate] indices
  let rangeStartIdx = 0;
  let rangeEndIdx = bars.length - 1;

  if (config.startDate) {
    const foundStart = bars.findIndex(
      (b) => b.dateLabel.slice(0, 10) >= config.startDate,
    );
    if (foundStart === -1) {
      return emptyResult;
    }
    rangeStartIdx = foundStart;
  }

  if (config.endDate) {
    let foundEnd = -1;
    for (let i = bars.length - 1; i >= 0; i--) {
      if (bars[i].dateLabel.slice(0, 10) <= config.endDate) {
        foundEnd = i;
        break;
      }
    }
    if (foundEnd === -1 || foundEnd <= rangeStartIdx) {
      return emptyResult;
    }
    rangeEndIdx = foundEnd;
  }

  if (rangeEndIdx - rangeStartIdx < 1) {
    return emptyResult;
  }

  const feeRate = Math.max(0, config.feePct) / 100;
  const signals: StrategySignal[] = [];
  const signalAtBar = new Map<number, StrategySignal>();

  const desiredForSlope = (
    slope: number,
    fallback: TradeDirection | 'FLAT',
  ): TradeDirection | 'FLAT' => {
    if (slope > 0) return 'LONG';
    if (slope < 0) return config.positionMode === 'long_short' ? 'SHORT' : 'FLAT';
    return fallback;
  };

  let prevDesired: TradeDirection | 'FLAT' = 'FLAT';

  // If user selected a test start date after segment #1's anchor, adopt the latest active segment's regime at rangeStartIdx
  let activeAtRangeStart: RegressionSegment | undefined;
  for (let s = segments.length - 1; s >= 0; s--) {
    if (segments[s].anchorIdx <= rangeStartIdx && segments[s].endIdx >= rangeStartIdx) {
      activeAtRangeStart = segments[s];
      break;
    }
  }
  if (activeAtRangeStart && activeAtRangeStart.anchorIdx < rangeStartIdx) {
    const startSlope = activeAtRangeStart.anchorSlope;
    const initialDesired = desiredForSlope(startSlope, 'FLAT');
    if (initialDesired !== 'FLAT') {
      const execPrice =
        config.executionTiming === 'anchor_close'
          ? bars[rangeStartIdx].close
          : bars[rangeStartIdx].open;
      const initSig: StrategySignal = {
        barIdx: rangeStartIdx,
        time: bars[rangeStartIdx].time,
        dateLabel: bars[rangeStartIdx].dateLabel,
        action: initialDesired,
        segmentId: activeAtRangeStart.id,
        slope: startSlope,
        price: execPrice,
      };
      signals.push(initSig);
      signalAtBar.set(rangeStartIdx, initSig);
      prevDesired = initialDesired;
    }
  }

  for (const seg of segments) {
    const execIdx =
      config.executionTiming === 'anchor_close'
        ? seg.anchorIdx
        : seg.anchorIdx + 1;

    if (execIdx < rangeStartIdx || execIdx > rangeEndIdx) {
      continue;
    }

    const entrySlope = seg.anchorSlope;
    const desired = desiredForSlope(entrySlope, prevDesired);
    if (desired === prevDesired) {
      continue;
    }

    const execPrice =
      config.executionTiming === 'anchor_close'
        ? bars[execIdx].close
        : bars[execIdx].open;

    const sig: StrategySignal = {
      barIdx: execIdx,
      time: bars[execIdx].time,
      dateLabel: bars[execIdx].dateLabel,
      action: desired,
      segmentId: seg.id,
      slope: entrySlope,
      price: execPrice,
    };

    if (signalAtBar.has(execIdx)) {
      const idx = signals.findIndex((s) => s.barIdx === execIdx);
      if (idx >= 0) signals[idx] = sig;
    } else {
      signals.push(sig);
    }
    signalAtBar.set(execIdx, sig);
    prevDesired = desired;
  }

  const actualStartDate = bars[rangeStartIdx].dateLabel.slice(0, 10);
  const actualEndDate = bars[rangeEndIdx].dateLabel.slice(0, 10);
  const testedBars = rangeEndIdx - rangeStartIdx + 1;

  if (signals.length === 0) {
    const benchBase = bars[rangeStartIdx].close;
    const eq: EquityPoint[] = [];
    for (let i = rangeStartIdx; i <= rangeEndIdx; i++) {
      eq.push({
        index: i,
        time: bars[i].time,
        dateLabel: bars[i].dateLabel,
        strategyPct: 0,
        benchmarkPct:
          benchBase > 0 ? ((bars[i].close - benchBase) / benchBase) * 100 : 0,
        drawdownPct: 0,
        position: 'FLAT',
      });
    }
    return {
      ...emptyResult,
      equityCurve: eq,
      summary: {
        ...emptyResult.summary,
        benchmarkReturnPct: eq[eq.length - 1]?.benchmarkPct ?? 0,
        alphaPct: -(eq[eq.length - 1]?.benchmarkPct ?? 0),
        actualStartDate,
        actualEndDate,
        testedBars,
        cashHoldBars: testedBars,
        cashHoldRatioPct: 100,
      },
    };
  }

  const firstEntryIdx = signals[0].barIdx;
  const benchmarkBasePrice =
    config.executionTiming === 'anchor_close'
      ? bars[rangeStartIdx].close
      : bars[rangeStartIdx].open;

  let equity = 1.0;
  let peakEquity = 1.0;
  let maxDrawdown = 0;

  let activePos: TradeDirection | 'FLAT' = 'FLAT';
  let openTrade: {
    id: number;
    direction: TradeDirection;
    entryIdx: number;
    entryDate: string;
    entryPrice: number;
    entrySegmentId: number;
    entrySlope: number;
    entryEquityBeforeFee: number;
  } | null = null;

  const trades: BacktestTrade[] = [];
  const equityCurve: EquityPoint[] = [];
  const barReturns: number[] = [];
  let tradeCounter = 1;

  const periodsPerYear =
    interval === '1wk'
      ? 52
      : interval === '1mo'
        ? 12
        : interval === '60m'
          ? 252 * 6.5
          : 252;
  const cashRatePerBar =
    Math.max(0, config.cashAnnualYieldPct || 0) / 100 / periodsPerYear;
  let cashHoldBars = 0;

  for (let i = rangeStartIdx; i <= rangeEndIdx; i++) {
    const bar = bars[i];
    const prevEquity = equity;
    const benchmarkPct =
      benchmarkBasePrice > 0
        ? ((bar.close - benchmarkBasePrice) / benchmarkBasePrice) * 100
        : 0;

    if (i < firstEntryIdx) {
      cashHoldBars++;
      if (i > rangeStartIdx && cashRatePerBar > 0) {
        equity = equity * (1 + cashRatePerBar);
      }
      equityCurve.push({
        index: i,
        time: bar.time,
        dateLabel: bar.dateLabel,
        strategyPct: (equity - 1) * 100,
        benchmarkPct,
        drawdownPct: 0,
        position: 'FLAT',
      });
      continue;
    }

    const sig = signalAtBar.get(i);

    if (config.executionTiming === 'anchor_close') {
      if (i > firstEntryIdx) {
        if (activePos !== 'FLAT') {
          const prevClose = bars[i - 1].close;
          const r =
            prevClose > 0
              ? activePos === 'LONG'
                ? (bar.close - prevClose) / prevClose
                : (prevClose - bar.close) / prevClose
              : 0;
          equity = Math.max(0.0001, equity * (1 + r));
        } else {
          cashHoldBars++;
          if (cashRatePerBar > 0) {
            equity = equity * (1 + cashRatePerBar);
          }
        }
      }

      if (sig) {
        if (openTrade && activePos !== 'FLAT') {
          equity = Math.max(0.0001, equity * (1 - feeRate));
          const grossRet =
            openTrade.direction === 'LONG'
              ? (sig.price - openTrade.entryPrice) / openTrade.entryPrice
              : (openTrade.entryPrice - sig.price) / openTrade.entryPrice;
          const netRet = (1 + grossRet) * Math.pow(1 - feeRate, 2) - 1;
          trades.push({
            id: openTrade.id,
            direction: openTrade.direction,
            entryIdx: openTrade.entryIdx,
            exitIdx: i,
            entryDate: openTrade.entryDate,
            exitDate: bar.dateLabel,
            entryPrice: openTrade.entryPrice,
            exitPrice: sig.price,
            entrySegmentId: openTrade.entrySegmentId,
            exitSegmentId: sig.segmentId,
            entrySlope: openTrade.entrySlope,
            holdBars: Math.max(1, i - openTrade.entryIdx),
            grossReturnPct: grossRet * 100,
            netReturnPct: netRet * 100,
            equityAfterPct: (equity - 1) * 100,
            status: 'CLOSED',
          });
          openTrade = null;
        }

        if (sig.action !== 'FLAT') {
          equity = Math.max(0.0001, equity * (1 - feeRate));
          openTrade = {
            id: tradeCounter++,
            direction: sig.action,
            entryIdx: i,
            entryDate: bar.dateLabel,
            entryPrice: sig.price,
            entrySegmentId: sig.segmentId,
            entrySlope: sig.slope,
            entryEquityBeforeFee: equity,
          };
          activePos = sig.action;
        } else {
          activePos = 'FLAT';
        }
      }
    } else {
      // next_open execution
      if (i > firstEntryIdx && activePos !== 'FLAT') {
        const prevClose = bars[i - 1].close;
        const gapRet =
          prevClose > 0
            ? activePos === 'LONG'
              ? (bar.open - prevClose) / prevClose
              : (prevClose - bar.open) / prevClose
            : 0;
        equity = Math.max(0.0001, equity * (1 + gapRet));
      }

      if (sig) {
        if (openTrade && activePos !== 'FLAT') {
          equity = Math.max(0.0001, equity * (1 - feeRate));
          const grossRet =
            openTrade.direction === 'LONG'
              ? (sig.price - openTrade.entryPrice) / openTrade.entryPrice
              : (openTrade.entryPrice - sig.price) / openTrade.entryPrice;
          const netRet = (1 + grossRet) * Math.pow(1 - feeRate, 2) - 1;
          trades.push({
            id: openTrade.id,
            direction: openTrade.direction,
            entryIdx: openTrade.entryIdx,
            exitIdx: i,
            entryDate: openTrade.entryDate,
            exitDate: bar.dateLabel,
            entryPrice: openTrade.entryPrice,
            exitPrice: sig.price,
            entrySegmentId: openTrade.entrySegmentId,
            exitSegmentId: sig.segmentId,
            entrySlope: openTrade.entrySlope,
            holdBars: Math.max(1, i - openTrade.entryIdx),
            grossReturnPct: grossRet * 100,
            netReturnPct: netRet * 100,
            equityAfterPct: (equity - 1) * 100,
            status: 'CLOSED',
          });
          openTrade = null;
        }

        if (sig.action !== 'FLAT') {
          equity = Math.max(0.0001, equity * (1 - feeRate));
          openTrade = {
            id: tradeCounter++,
            direction: sig.action,
            entryIdx: i,
            entryDate: bar.dateLabel,
            entryPrice: sig.price,
            entrySegmentId: sig.segmentId,
            entrySlope: sig.slope,
            entryEquityBeforeFee: equity,
          };
          activePos = sig.action;
        } else {
          activePos = 'FLAT';
        }
      }

      if (activePos !== 'FLAT' && bar.open > 0) {
        const intraRet =
          activePos === 'LONG'
            ? (bar.close - bar.open) / bar.open
            : (bar.open - bar.close) / bar.open;
        equity = Math.max(0.0001, equity * (1 + intraRet));
      } else if (activePos === 'FLAT' && i > firstEntryIdx) {
        cashHoldBars++;
        if (cashRatePerBar > 0) {
          equity = equity * (1 + cashRatePerBar);
        }
      }
    }

    if (i > rangeStartIdx && prevEquity > 0) {
      barReturns.push((equity - prevEquity) / prevEquity);
    }

    if (equity > peakEquity) {
      peakEquity = equity;
    }
    const ddPct = peakEquity > 0 ? ((equity - peakEquity) / peakEquity) * 100 : 0;
    if (ddPct < maxDrawdown) {
      maxDrawdown = ddPct;
    }

    equityCurve.push({
      index: i,
      time: bar.time,
      dateLabel: bar.dateLabel,
      strategyPct: (equity - 1) * 100,
      benchmarkPct,
      drawdownPct: ddPct,
      position: activePos,
    });
  }

  // Mark-to-market open position at rangeEndIdx
  if (openTrade && activePos !== 'FLAT') {
    const lastBar = bars[rangeEndIdx];
    const grossRet =
      openTrade.direction === 'LONG'
        ? (lastBar.close - openTrade.entryPrice) / openTrade.entryPrice
        : (openTrade.entryPrice - lastBar.close) / openTrade.entryPrice;
    const netRet = (1 + grossRet) * (1 - feeRate) - 1;
    trades.push({
      id: openTrade.id,
      direction: openTrade.direction,
      entryIdx: openTrade.entryIdx,
      exitIdx: rangeEndIdx,
      entryDate: openTrade.entryDate,
      exitDate: lastBar.dateLabel,
      entryPrice: openTrade.entryPrice,
      exitPrice: lastBar.close,
      entrySegmentId: openTrade.entrySegmentId,
      exitSegmentId: null,
      entrySlope: openTrade.entrySlope,
      holdBars: Math.max(1, rangeEndIdx - openTrade.entryIdx),
      grossReturnPct: grossRet * 100,
      netReturnPct: netRet * 100,
      equityAfterPct: (equity - 1) * 100,
      status: rangeEndIdx === bars.length - 1 ? 'OPEN' : 'CLOSED',
    });
  }

  const lastPoint = equityCurve[equityCurve.length - 1];
  const totalReturnPct = lastPoint ? lastPoint.strategyPct : 0;
  const benchmarkReturnPct = lastPoint ? lastPoint.benchmarkPct : 0;
  const alphaPct = totalReturnPct - benchmarkReturnPct;

  const elapsedYears = Math.max(
    1 / 365.25,
    (bars[rangeEndIdx].time - bars[rangeStartIdx].time) / (86400 * 365.25),
  );
  const cagrPct =
    equity > 0 ? (Math.pow(equity, 1 / elapsedYears) - 1) * 100 : -100;

  let sharpeRatio = 0;
  if (barReturns.length > 2) {
    const mean = barReturns.reduce((a, b) => a + b, 0) / barReturns.length;
    const variance =
      barReturns.reduce((acc, r) => acc + (r - mean) * (r - mean), 0) /
      (barReturns.length - 1);
    const std = Math.sqrt(variance);
    if (std > 1e-12) {
      sharpeRatio = (mean / std) * Math.sqrt(periodsPerYear);
    }
  }

  const totalTrades = trades.length;
  const wins = trades.filter((t) => t.netReturnPct > 0);
  const losses = trades.filter((t) => t.netReturnPct < 0);
  const winRatePct = totalTrades > 0 ? (wins.length / totalTrades) * 100 : 0;

  const grossWins = wins.reduce((acc, t) => acc + t.netReturnPct, 0);
  const grossLosses = Math.abs(losses.reduce((acc, t) => acc + t.netReturnPct, 0));
  const profitFactor =
    grossLosses > 1e-9 ? grossWins / grossLosses : grossWins > 0 ? 99.9 : 0;

  const longTrades = trades.filter((t) => t.direction === 'LONG').length;
  const shortTrades = trades.filter((t) => t.direction === 'SHORT').length;
  const avgTradeReturnPct =
    totalTrades > 0
      ? trades.reduce((acc, t) => acc + t.netReturnPct, 0) / totalTrades
      : 0;
  const avgHoldBars =
    totalTrades > 0
      ? trades.reduce((acc, t) => acc + t.holdBars, 0) / totalTrades
      : 0;
  const activeSpanBars = Math.max(1, testedBars - 1);
  const cashHoldRatioPct = Math.min(100, (cashHoldBars / activeSpanBars) * 100);

  return {
    signals,
    trades,
    equityCurve,
    summary: {
      totalReturnPct,
      benchmarkReturnPct,
      alphaPct,
      cagrPct,
      mddPct: maxDrawdown,
      sharpeRatio,
      winRatePct,
      profitFactor,
      totalTrades,
      longTrades,
      shortTrades,
      avgTradeReturnPct,
      avgHoldBars,
      cashHoldBars,
      cashHoldRatioPct,
      currentPosition: activePos,
      actualStartDate,
      actualEndDate,
      testedBars,
    },
  };
}
