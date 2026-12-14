export interface OHLCVBar {
  time: number; // Unix seconds (UTC)
  dateLabel: string; // 'YYYY-MM-DD' or 'YYYY-MM-DD HH:mm'
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type AdaptationDirection = 'contract' | 'expand';
export type TouchSource = 'wick' | 'close';
export type PriceSource = 'close' | 'hlc3';
export type BreakRule = 'both' | 'counter_trend';
export type AnchorMode = 'swing' | 'dynamic';

export interface RegressionConfig {
  baseWindow: number;
  minWindow: number;
  maxWindow: number;
  baselineLookback: number;
  volumeWeight: number;
  volatilityWeight: number;
  adaptationDirection: AdaptationDirection;
  bandMultiplier: number;
  backwardRatio: number;
  touchSource: TouchSource;
  minHoldBars: number;
  priceSource: PriceSource;
  breakRule: BreakRule;
  anchorMode: AnchorMode;
  swingPivotLeft: number;
  swingPivotRight: number;
}

export const DEFAULT_REGRESSION_CONFIG: RegressionConfig = {
  baseWindow: 40,
  minWindow: 14,
  maxWindow: 90,
  baselineLookback: 20,
  volumeWeight: 0.45,
  volatilityWeight: 0.55,
  adaptationDirection: 'contract',
  bandMultiplier: 2.0,
  backwardRatio: 1.0,
  touchSource: 'wick',
  minHoldBars: 1,
  priceSource: 'close',
  breakRule: 'both',
  anchorMode: 'swing',
  swingPivotLeft: 5,
  swingPivotRight: 2,
};

export interface BarMetrics {
  index: number;
  price: number;
  tr: number;
  atr: number;
  atrPct: number;
  atrPctBaseline: number;
  volRatio: number;
  volSma: number;
  rvolRaw: number;
  rvol: number;
  intensityFactor: number;
  dynamicWindow: number;
}

export type SegmentTouchType = 'upper' | 'lower' | 'active';

export interface RegressionSegment {
  id: number;
  anchorIdx: number;
  fitStart: number;
  fitEnd: number;
  drawStart: number;
  endIdx: number;
  windowUsed: number;
  backwardBars: number;
  overlapBars: number;
  forwardBars: number;
  anchorSlope: number;
  slope: number;
  intercept: number;
  stdDev: number;
  rSquared: number;
  bandMultiplier: number;
  touchType: SegmentTouchType;
  touchPrice: number | null;
  rvolAtAnchor: number;
  volRatioAtAnchor: number;
  colorIndex: number;
  bornOutCount: number;
}

export interface RegressionSummary {
  totalSegments: number;
  upperTouches: number;
  lowerTouches: number;
  avgWindow: number;
  minWindowUsed: number;
  maxWindowUsed: number;
  avgForwardDuration: number;
  avgOverlapBars: number;
  avgRSquared: number;
}

export interface RegressionResult {
  barMetrics: BarMetrics[];
  segments: RegressionSegment[];
  highPivots: number[];
  lowPivots: number[];
  summary: RegressionSummary;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function getSourcePrice(bar: OHLCVBar, source: PriceSource): number {
  if (source === 'hlc3') {
    return (bar.high + bar.low + bar.close) / 3;
  }
  return bar.close;
}

export function evalSegmentAt(
  seg: RegressionSegment,
  barIndex: number,
): {center: number; upper: number; lower: number} {
  const x = barIndex - seg.fitStart;
  const center = seg.slope * x + seg.intercept;
  const band = seg.bandMultiplier * seg.stdDev;
  return {
    center,
    upper: center + band,
    lower: center - band,
  };
}

function fitOLS(
  prices: number[],
  fitStart: number,
  fitEnd: number,
): {slope: number; intercept: number; stdDev: number; rSquared: number} {
  const n = fitEnd - fitStart + 1;
  if (n <= 1) {
    return {
      slope: 0,
      intercept: prices[fitStart] ?? 0,
      stdDev: 0,
      rSquared: 0,
    };
  }

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += i;
    sumY += prices[fitStart + i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let covXY = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - meanX;
    const dy = prices[fitStart + i] - meanY;
    covXY += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  const slope = varX > 1e-12 ? covXY / varX : 0;
  const intercept = meanY - slope * meanX;

  let sse = 0;
  for (let i = 0; i < n; i++) {
    const pred = slope * i + intercept;
    const err = prices[fitStart + i] - pred;
    sse += err * err;
  }

  const dof = n > 2 ? n - 2 : n;
  const stdDev = Math.sqrt(sse / dof);
  const rSquared = varY > 1e-12 ? clamp(1 - sse / varY, 0, 1) : 0;

  return {slope, intercept, stdDev, rSquared};
}

export function computeConfirmedPivots(
  bars: OHLCVBar[],
  leftBars: number,
  rightBars: number,
): {highPivots: number[]; lowPivots: number[]} {
  const highPivots: number[] = [];
  const lowPivots: number[] = [];
  const L = Math.max(1, leftBars);
  const R = Math.max(1, rightBars);

  for (let i = L; i < bars.length - R; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - L; j <= i + R; j++) {
      if (j === i) continue;
      if (bars[j].high > bars[i].high) isHigh = false;
      if (bars[j].low < bars[i].low) isLow = false;
      if (j > i && bars[j].high === bars[i].high) isHigh = false;
      if (j > i && bars[j].low === bars[i].low) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) highPivots.push(i);
    if (isLow) lowPivots.push(i);
  }

  return {highPivots, lowPivots};
}

export function computeDynamicRegression(
  bars: OHLCVBar[],
  config: RegressionConfig,
): RegressionResult {
  if (bars.length === 0) {
    return {
      barMetrics: [],
      segments: [],
      highPivots: [],
      lowPivots: [],
      summary: {
        totalSegments: 0,
        upperTouches: 0,
        lowerTouches: 0,
        avgWindow: 0,
        minWindowUsed: 0,
        maxWindowUsed: 0,
        avgForwardDuration: 0,
        avgOverlapBars: 0,
        avgRSquared: 0,
      },
    };
  }

  const minW = Math.max(5, Math.min(config.minWindow, config.maxWindow));
  const maxW = Math.max(minW, Math.max(config.minWindow, config.maxWindow));
  const baseW = clamp(config.baseWindow, minW, maxW);
  const lookback = Math.max(5, config.baselineLookback);
  const atrPeriod = 14;

  const prices = bars.map((b) => getSourcePrice(b, config.priceSource));
  const trs: number[] = new Array(bars.length).fill(0);
  const atrs: number[] = new Array(bars.length).fill(0);
  const atrPcts: number[] = new Array(bars.length).fill(0);
  const volSmas: number[] = new Array(bars.length).fill(0);

  let volSum = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (i === 0) {
      trs[i] = Math.max(b.high - b.low, 1e-9);
      atrs[i] = trs[i];
    } else {
      const prevClose = bars[i - 1].close;
      trs[i] = Math.max(
        b.high - b.low,
        Math.abs(b.high - prevClose),
        Math.abs(b.low - prevClose),
      );
      if (i < atrPeriod) {
        let sumTr = 0;
        for (let j = 0; j <= i; j++) sumTr += trs[j];
        atrs[i] = sumTr / (i + 1);
      } else {
        atrs[i] = (atrs[i - 1] * (atrPeriod - 1) + trs[i]) / atrPeriod;
      }
    }
    atrPcts[i] = b.close > 1e-9 ? atrs[i] / b.close : 0;

    volSum += b.volume;
    if (i >= lookback) {
      volSum -= bars[i - lookback].volume;
    }
    volSmas[i] = volSum / Math.min(i + 1, lookback);
  }

  const barMetrics: BarMetrics[] = new Array(bars.length);
  let atrPctSum = 0;

  for (let i = 0; i < bars.length; i++) {
    atrPctSum += atrPcts[i];
    if (i >= lookback) {
      atrPctSum -= atrPcts[i - lookback];
    }
    const atrPctBaseline = atrPctSum / Math.min(i + 1, lookback);
    const volRatio = atrPctBaseline > 1e-9 ? atrPcts[i] / atrPctBaseline : 1;
    const rvolRaw = volSmas[i] > 1e-9 ? bars[i].volume / volSmas[i] : 1;
    const rvol = rvolRaw > 0 ? rvolRaw : 1;

    // I(t) = w_vol * ln(clamp(RVOL, 0.3, 3.0)) + w_atr * ln(clamp(VolRatio, 0.3, 3.0))
    const clampedRvol = clamp(rvol, 0.3, 3.0);
    const clampedVolRatio = clamp(volRatio, 0.3, 3.0);
    const intensityFactor =
      config.volumeWeight * Math.log(clampedRvol) +
      config.volatilityWeight * Math.log(clampedVolRatio);

    // W(t) = round(clamp(W_base * exp(∓ 0.65 * I(t)), W_min, W_max))
    const sign = config.adaptationDirection === 'contract' ? -1 : 1;
    const rawWindow = baseW * Math.exp(sign * 0.65 * intensityFactor);
    const dynamicWindow = Math.round(clamp(rawWindow, minW, maxW));

    barMetrics[i] = {
      index: i,
      price: prices[i],
      tr: trs[i],
      atr: atrs[i],
      atrPct: atrPcts[i],
      atrPctBaseline,
      volRatio,
      volSma: volSmas[i],
      rvolRaw,
      rvol,
      intensityFactor,
      dynamicWindow,
    };
  }

  // Causal swing pivots (confirmed strictly when p + swingR <= t, zero lookahead)
  const swingL = Math.round(clamp(config.swingPivotLeft ?? 5, 2, 20));
  const swingR = Math.round(clamp(config.swingPivotRight ?? 2, 1, 10));
  const {highPivots, lowPivots} = computeConfirmedPivots(bars, swingL, swingR);
  const minSwingSpan = Math.max(swingR + 2, 6);
  const maxSwingLookback = Math.max(120, maxW * 2);

  const segments: RegressionSegment[] = [];
  const holdBars = Math.max(1, config.minHoldBars);
  let anchorIdx = Math.min(bars.length - 1, Math.max(8, baseW - 1));
  let prevBreakType: 'upper' | 'lower' | null = null;
  let segId = 1;

  while (anchorIdx < bars.length) {
    const metricsAtAnchor = barMetrics[anchorIdx];
    let W = metricsAtAnchor.dynamicWindow;
    let fitEnd = anchorIdx;
    let fitStart = Math.max(0, fitEnd - W + 1);
    let fit = fitOLS(prices, fitStart, fitEnd);

    const evalFitAt = (
      idx: number,
      fs = fitStart,
      f = fit,
    ): {center: number; upper: number; lower: number} => {
      const center = f.slope * (idx - fs) + f.intercept;
      const band = config.bandMultiplier * f.stdDev;
      return {
        center,
        upper: center + band,
        lower: center - band,
      };
    };

    const anchorSrc = prices[anchorIdx];
    const anchorClose = bars[anchorIdx].close;
    const isAnchorContained = (
      ev: {upper: number; lower: number},
      requireCloseAlso: boolean,
    ) => {
      const srcIn = anchorSrc <= ev.upper && anchorSrc >= ev.lower;
      const closeIn = anchorClose <= ev.upper && anchorClose >= ev.lower;
      return requireCloseAlso ? srcIn && closeIn : srcIn;
    };

    let anchorEval = evalFitAt(anchorIdx);
    let usedSwingAnchor = false;

    if (config.anchorMode === 'swing' && prevBreakType !== null) {
      // Strictly causal: only pivots confirmed at or before anchorIdx (p + swingR <= anchorIdx)
      const pivotList = prevBreakType === 'upper' ? lowPivots : highPivots;
      const minAllowedIdx = Math.max(0, anchorIdx - maxSwingLookback);
      const preferredMaxIdx = anchorIdx - (minSwingSpan - 1);
      const closestMaxIdx = anchorIdx - Math.max(swingR, 2);

      const pickContainedPivot = (requireCloseAlso: boolean): boolean => {
        for (let k = pivotList.length - 1; k >= 0; k--) {
          const p = pivotList[k];
          if (p + swingR > anchorIdx) continue;
          if (p < minAllowedIdx) break;
          if (p <= preferredMaxIdx) {
            const f = fitOLS(prices, p, fitEnd);
            const ev = evalFitAt(anchorIdx, p, f);
            if (isAnchorContained(ev, requireCloseAlso)) {
              fitStart = p;
              W = fitEnd - fitStart + 1;
              fit = f;
              anchorEval = ev;
              return true;
            }
          }
        }
        for (let k = pivotList.length - 1; k >= 0; k--) {
          const p = pivotList[k];
          if (p + swingR > anchorIdx) continue;
          if (p < minAllowedIdx) break;
          if (p <= closestMaxIdx && p > preferredMaxIdx) {
            const f = fitOLS(prices, p, fitEnd);
            const ev = evalFitAt(anchorIdx, p, f);
            if (isAnchorContained(ev, requireCloseAlso)) {
              fitStart = p;
              W = fitEnd - fitStart + 1;
              fit = f;
              anchorEval = ev;
              return true;
            }
          }
        }
        return false;
      };

      usedSwingAnchor = pickContainedPivot(true) || pickContainedPivot(false);
    }

    // Zero born-out invariant: ensure anchor bar is contained inside its own ±k·σ bands
    if (!isAnchorContained(anchorEval, true)) {
      let matched = false;
      const shrinkStart = Math.min(W - 1, baseW);
      for (let w = shrinkStart; w >= 3; w--) {
        const fs = Math.max(0, fitEnd - w + 1);
        const f = fitOLS(prices, fs, fitEnd);
        const ev = evalFitAt(anchorIdx, fs, f);
        if (isAnchorContained(ev, true)) {
          W = w;
          fitStart = fs;
          fit = f;
          anchorEval = ev;
          matched = true;
          usedSwingAnchor = false;
          break;
        }
      }
      if (!matched && !isAnchorContained(anchorEval, false)) {
        for (let w = shrinkStart; w >= 3; w--) {
          const fs = Math.max(0, fitEnd - w + 1);
          const f = fitOLS(prices, fs, fitEnd);
          const ev = evalFitAt(anchorIdx, fs, f);
          if (isAnchorContained(ev, false)) {
            W = w;
            fitStart = fs;
            fit = f;
            anchorEval = ev;
            usedSwingAnchor = false;
            break;
          }
        }
      }
    }

    const bornOutCount = isAnchorContained(anchorEval, false) ? 0 : 1;
    const anchorSlope = fit.slope;
    const backwardBars = usedSwingAnchor
      ? W
      : Math.max(4, Math.round(W * config.backwardRatio));
    const drawStart = usedSwingAnchor
      ? fitStart
      : Math.max(0, fitEnd - backwardBars + 1);

    const prevSeg = segments.length > 0 ? segments[segments.length - 1] : null;
    const overlapBars = prevSeg ? Math.max(0, prevSeg.endIdx - drawStart + 1) : 0;

    let endIdx = bars.length - 1;
    let touchType: SegmentTouchType = 'active';
    let touchPrice: number | null = null;

    const anchorHighCheck =
      config.touchSource === 'wick' ? bars[anchorIdx].high : bars[anchorIdx].close;
    const anchorLowCheck =
      config.touchSource === 'wick' ? bars[anchorIdx].low : bars[anchorIdx].close;
    let wasInsideUpper = anchorLowCheck < anchorEval.upper;
    let wasInsideLower = anchorHighCheck > anchorEval.lower;

    for (let t = anchorIdx + 1; t < bars.length; t++) {
      let ev = evalFitAt(t);
      const evPrev = evalFitAt(t - 1);

      const highCheck = config.touchSource === 'wick' ? bars[t].high : bars[t].close;
      const lowCheck = config.touchSource === 'wick' ? bars[t].low : bars[t].close;
      const prevHighCheck =
        config.touchSource === 'wick' ? bars[t - 1].high : bars[t - 1].close;
      const prevLowCheck =
        config.touchSource === 'wick' ? bars[t - 1].low : bars[t - 1].close;

      const physUpper = lowCheck <= ev.upper && highCheck >= ev.upper;
      const physLower = lowCheck <= ev.lower && highCheck >= ev.lower;
      const crossUpper = prevLowCheck <= evPrev.upper && lowCheck > ev.upper;
      const crossLower = prevHighCheck >= evPrev.lower && highCheck < ev.lower;

      if (lowCheck < ev.upper) wasInsideUpper = true;
      if (highCheck > ev.lower) wasInsideLower = true;

      if (t - anchorIdx < holdBars) {
        continue;
      }

      const rawHitUpper =
        physUpper || crossUpper || (wasInsideUpper && highCheck >= ev.upper);
      const rawHitLower =
        physLower || crossLower || (wasInsideLower && lowCheck <= ev.lower);

      if (config.breakRule === 'counter_trend') {
        if (fit.slope > 0) {
          if (rawHitLower) {
            touchType = 'lower';
            touchPrice = lowCheck;
            endIdx = t;
            break;
          }
          if (rawHitUpper || highCheck >= ev.upper) {
            // Trend continuation: extend fitEnd in-place while anchorSlope remains frozen
            fitEnd = t;
            fit = fitOLS(prices, fitStart, fitEnd);
            ev = evalFitAt(t);
            if (lowCheck < ev.upper) wasInsideUpper = true;
            if (highCheck > ev.lower) wasInsideLower = true;
          }
          continue;
        }
        if (fit.slope < 0) {
          if (rawHitUpper) {
            touchType = 'upper';
            touchPrice = highCheck;
            endIdx = t;
            break;
          }
          if (rawHitLower || lowCheck <= ev.lower) {
            fitEnd = t;
            fit = fitOLS(prices, fitStart, fitEnd);
            ev = evalFitAt(t);
            if (lowCheck < ev.upper) wasInsideUpper = true;
            if (highCheck > ev.lower) wasInsideLower = true;
          }
          continue;
        }
      }

      if (rawHitUpper || rawHitLower) {
        if (rawHitUpper && rawHitLower) {
          const upperExcess = highCheck - ev.upper;
          const lowerExcess = ev.lower - lowCheck;
          touchType = upperExcess >= lowerExcess ? 'upper' : 'lower';
        } else {
          touchType = rawHitUpper ? 'upper' : 'lower';
        }
        touchPrice = touchType === 'upper' ? highCheck : lowCheck;
        endIdx = t;
        break;
      }
    }

    const {slope, intercept, stdDev, rSquared} = fit;

    segments.push({
      id: segId,
      anchorIdx,
      fitStart,
      fitEnd,
      drawStart,
      endIdx,
      windowUsed: W,
      backwardBars,
      overlapBars,
      forwardBars: endIdx - anchorIdx,
      anchorSlope,
      slope,
      intercept,
      stdDev,
      rSquared,
      bandMultiplier: config.bandMultiplier,
      touchType,
      touchPrice,
      rvolAtAnchor: metricsAtAnchor.rvol,
      volRatioAtAnchor: metricsAtAnchor.volRatio,
      colorIndex: (segId - 1) % 6,
      bornOutCount,
    });

    if (touchType === 'active' || endIdx >= bars.length - 1) {
      break;
    }

    prevBreakType = touchType;
    anchorIdx = endIdx;
    segId++;
  }

  const totalSegments = segments.length;
  const upperTouches = segments.filter((s) => s.touchType === 'upper').length;
  const lowerTouches = segments.filter((s) => s.touchType === 'lower').length;

  const avgWindow =
    totalSegments > 0
      ? segments.reduce((acc, s) => acc + s.windowUsed, 0) / totalSegments
      : 0;
  const minWindowUsed =
    totalSegments > 0 ? Math.min(...segments.map((s) => s.windowUsed)) : 0;
  const maxWindowUsed =
    totalSegments > 0 ? Math.max(...segments.map((s) => s.windowUsed)) : 0;
  const avgForwardDuration =
    totalSegments > 0
      ? segments.reduce((acc, s) => acc + s.forwardBars, 0) / totalSegments
      : 0;
  const overlapSegments = segments.slice(1);
  const avgOverlapBars =
    overlapSegments.length > 0
      ? overlapSegments.reduce((acc, s) => acc + s.overlapBars, 0) / overlapSegments.length
      : 0;
  const avgRSquared =
    totalSegments > 0
      ? segments.reduce((acc, s) => acc + s.rSquared, 0) / totalSegments
      : 0;

  return {
    barMetrics,
    segments,
    highPivots,
    lowPivots,
    summary: {
      totalSegments,
      upperTouches,
      lowerTouches,
      avgWindow,
      minWindowUsed,
      maxWindowUsed,
      avgForwardDuration,
      avgOverlapBars,
      avgRSquared,
    },
  };
}
