import type {OHLCVBar} from './regressionEngine';

export type ValuationIndicator = 'PER' | 'PBR';
export type FundamentalAlignMode =
  | 'naver_monthly'
  | 'annual_linear'
  | 'annual_step'
  | 'quarterly_ttm';
export type MultipleMethod =
  | 'mean_sigma'
  | 'log_sigma'
  | 'quantile'
  | 'naver_default'
  | 'custom';

export interface FundamentalPeriod {
  periodKey: string; // e.g. '2024.12' or '2025.03'
  date: string; // YYYY-MM-DD period end
  isConsensus: boolean;
  revenue: number | null;
  operatingIncome: number | null;
  netIncome: number | null;
  roe: number | null;
  eps: number | null;
  bps: number | null;
  per: number | null;
  pbr: number | null;
  evEbitda: number | null;
  dividendYield: number | null;
  dps: number | null;
}

export interface WiseReportMonthlyPoint {
  date: string; // YYYY-MM-DD
  timestamp: number; // UTC sec
  isFuture: boolean;
  price: number | null;
  impliedEps: number | null;
  impliedBps: number | null;
}

export interface FundamentalsPayload {
  symbol: string;
  market: 'KR' | 'US';
  name: string;
  currency: string;
  isEtfOrIndex: boolean;
  message?: string;
  currentSnapshot: {
    price: number | null;
    per: number | null;
    eps: number | null;
    forwardPer: number | null;
    forwardEps: number | null;
    pbr: number | null;
    bps: number | null;
    dividendYield: number | null;
    dps: number | null;
    targetPrice: number | null;
    recommMean: number | null;
  };
  officialMultiples: {
    per: number[];
    pbr: number[];
  };
  monthlySeries: WiseReportMonthlyPoint[];
  annual: FundamentalPeriod[];
  quarterly: FundamentalPeriod[];
}

export interface ValuationBandLine {
  label: string;
  shortTitle: string;
  multiple: number;
  sigma?: number | null;
  isCenter?: boolean;
  historicalPoints: Array<{time: string; value?: number}>;
  futurePoints: Array<{time: string; value?: number}>;
}

export interface ValuationMultiplePoint {
  time: string;
  value?: number; // undefined -> WhitespaceData
  baseMetric: number | null;
  close: number | null;
  isFuture: boolean;
}

export interface ValuationBandSummary {
  currentPrice: number | null;
  valuationZone: string;
  latestMetric: number | null; // latest realized TTM EPS or BPS
  alignedMetric: number | null; // metric at last historical chart date
  forwardMetric: number | null; // consensus EPS or BPS
  currentMultiple: number | null; // current TTM PER or PBR
  alignedCurrentMultiple: number | null; // current price / alignedMetric
  forwardMultiple: number | null;
  medianMultiple: number | null; // center multiple (mean for sigma modes, median otherwise)
  meanMultiple: number | null;
  stdMultiple: number | null;
  currentSigma: number | null;
  fairPriceAtMedian: number | null;
  fairPriceDivergencePct: number | null; // (price - fair)/fair * 100
  bandPercentilePct: number | null;
  targetPrice: number | null;
  hasDeficitBars: boolean;
  deficitRatioPct: number;
}

export interface ValuationBandResult {
  indicator: ValuationIndicator;
  alignMode: FundamentalAlignMode;
  multipleMethod: MultipleMethod;
  multiplesUsed: number[];
  bandLines: ValuationBandLine[];
  impliedSeries: ValuationMultiplePoint[];
  metricSeries: Array<{time: string; value?: number}>;
  summary: ValuationBandSummary;
}

interface AnchorMetric {
  date: string;
  ts: number;
  value: number | null;
  isConsensus: boolean;
}

function toUtcSec(ymd: string): number {
  const parts = ymd.slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return 0;
  return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / 1000);
}

function fromUtcSecToYmd(sec: number): string {
  const d = new Date(sec * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDaysYmd(ymd: string, days: number): string {
  const ts = toUtcSec(ymd) + days * 86400;
  return fromUtcSecToYmd(ts);
}

/**
 * Resolve metric value by calendar timestamp for step mode (each fiscal year holds its own
 * constant value across [prevAnchor + 1d .. currAnchor]) or fallback linear mode.
 */
function resolveMetricAtDate(
  targetTs: number,
  anchors: AnchorMetric[],
  stepOnly: boolean,
  preGraceSec = 370 * 86400,
): number | null {
  if (anchors.length === 0) return null;
  if (targetTs < anchors[0].ts - preGraceSec) {
    return null;
  }
  if (targetTs <= anchors[0].ts) {
    return anchors[0].value;
  }
  const last = anchors[anchors.length - 1];
  if (targetTs >= last.ts) {
    return last.value;
  }

  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i];
    const b = anchors[i + 1];
    if (targetTs > a.ts && targetTs <= b.ts) {
      if (stepOnly) {
        return b.value === null ? null : b.value <= 0 ? 0 : b.value;
      }
      if (a.value === null || b.value === null) return null;
      // Preserve deficit <= 0 strictly without positive smoothing across zero
      if (a.value <= 0 || b.value <= 0) {
        const distA = targetTs - a.ts;
        const distB = b.ts - targetTs;
        const nearest = distA <= distB ? a.value : b.value;
        return nearest <= 0 ? 0 : nearest;
      }
      const span = b.ts - a.ts;
      if (span <= 0) return a.value;
      const ratio = (targetTs - a.ts) / span;
      return a.value + (b.value - a.value) * ratio;
    }
  }
  return null;
}

interface IndexedAnchor extends AnchorMetric {
  xIdx: number;
}

/**
 * Map anchor timestamps to fractional bar indices on the chart timeline so linear interpolation
 * produces mathematically straight lines on bar-index-spaced TradingView charts (no weekend kinks).
 */
function buildIndexedAnchors(
  anchors: AnchorMetric[],
  timelineTs: number[],
): IndexedAnchor[] {
  if (anchors.length === 0 || timelineTs.length === 0) return [];
  const lastIdx = timelineTs.length - 1;
  const avgSecPerBar =
    lastIdx > 0 ? Math.max(86400, (timelineTs[lastIdx] - timelineTs[0]) / lastIdx) : 86400;

  return anchors.map((a) => {
    let xIdx = 0;
    if (a.ts <= timelineTs[0]) {
      xIdx = (a.ts - timelineTs[0]) / avgSecPerBar;
    } else if (a.ts >= timelineTs[lastIdx]) {
      xIdx = lastIdx + (a.ts - timelineTs[lastIdx]) / avgSecPerBar;
    } else {
      // Binary search for bracketing bars
      let lo = 0;
      let hi = lastIdx;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (timelineTs[mid] <= a.ts) lo = mid;
        else hi = mid;
      }
      const span = timelineTs[hi] - timelineTs[lo];
      xIdx = span > 0 ? lo + (a.ts - timelineTs[lo]) / span : lo;
    }
    return {...a, xIdx};
  });
}

function resolveMetricAtBarIndex(
  idx: number,
  targetTs: number,
  indexedAnchors: IndexedAnchor[],
  preGraceSec: number,
): number | null {
  if (indexedAnchors.length === 0) return null;
  if (targetTs < indexedAnchors[0].ts - preGraceSec) {
    return null;
  }
  if (idx <= indexedAnchors[0].xIdx) {
    return indexedAnchors[0].value;
  }
  const last = indexedAnchors[indexedAnchors.length - 1];
  if (idx >= last.xIdx) {
    return last.value;
  }
  for (let i = 0; i < indexedAnchors.length - 1; i++) {
    const a = indexedAnchors[i];
    const b = indexedAnchors[i + 1];
    if (idx >= a.xIdx && idx <= b.xIdx) {
      if (a.value === null || b.value === null) return null;
      if (a.value <= 0 || b.value <= 0) {
        const distA = idx - a.xIdx;
        const distB = b.xIdx - idx;
        const nearest = distA <= distB ? a.value : b.value;
        return nearest <= 0 ? 0 : nearest;
      }
      const span = b.xIdx - a.xIdx;
      if (span <= 0) return a.value;
      const ratio = (idx - a.xIdx) / span;
      return a.value + (b.value - a.value) * ratio;
    }
  }
  return null;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

export function parseCustomMultiples(raw: string): number[] {
  const nums = raw
    .split(/[,\s]+/)
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0 && n < 5000);
  return Array.from(new Set(nums)).slice(0, 6).sort((a, b) => a - b);
}

export function calcBandSignedPosition(
  value: number,
  lowBand: number,
  highBand: number,
): number | null {
  if (
    !Number.isFinite(value) ||
    !Number.isFinite(lowBand) ||
    !Number.isFinite(highBand) ||
    highBand <= lowBand
  ) {
    return null;
  }
  const mid = (lowBand + highBand) / 2;
  const halfSpan = (highBand - lowBand) / 2;
  if (halfSpan <= 0 || !Number.isFinite(halfSpan)) return null;
  const pct = Number((((value - mid) / halfSpan) * 100).toFixed(1));
  return pct === 0 ? 0 : pct;
}

function computeZoneLabel(
  price: number | null,
  bandValues: number[],
  currentSigma: number | null,
): {label: string; percentilePct: number | null} {
  if (price === null || bandValues.length === 0) {
    return {label: '산출 불가', percentilePct: null};
  }
  const sorted = [...bandValues].filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (sorted.length === 0) {
    return {label: '적자/산출 불가', percentilePct: null};
  }
  const minV = sorted[0];
  const maxV = sorted[sorted.length - 1];
  const pct = calcBandSignedPosition(price, minV, maxV);

  if (currentSigma !== null && Number.isFinite(currentSigma)) {
    const sigStr = `${currentSigma >= 0 ? '+' : ''}${currentSigma.toFixed(2)}σ`;
    if (currentSigma <= -1.5) return {label: `${sigStr} · 극단 저평가`, percentilePct: pct};
    if (currentSigma <= -0.5) return {label: `${sigStr} · 저평가 구간`, percentilePct: pct};
    if (currentSigma < 0.5) return {label: `${sigStr} · 역사적 평균권`, percentilePct: pct};
    if (currentSigma < 1.5) return {label: `${sigStr} · 할증 구간`, percentilePct: pct};
    return {label: `${sigStr} · 극단 고평가`, percentilePct: pct};
  }

  if (price <= minV) return {label: '최저 밴드 하회 (극단 저평가)', percentilePct: pct};
  if (price >= maxV) return {label: '최고 밴드 상회 (고평가)', percentilePct: pct};
  if (pct === null) return {label: '단일 밴드 (산출 불가)', percentilePct: null};
  if (pct < -50) return {label: '하단 밴드 (저평가 구간)', percentilePct: pct};
  if (pct < 10) return {label: '중하단 (적정 ~ 완만 저평가)', percentilePct: pct};
  if (pct < 60) return {label: '중상단 (적정 ~ 완만 할증)', percentilePct: pct};
  return {label: '상단 밴드 (고평가 구간)', percentilePct: pct};
}

export function computeValuationBands(
  bars: OHLCVBar[],
  fundamentals: FundamentalsPayload,
  options: {
    indicator: ValuationIndicator;
    alignMode: FundamentalAlignMode;
    multipleMethod: MultipleMethod;
    customMultiplesInput: string;
    extendConsensus: boolean;
  },
): ValuationBandResult {
  const {indicator, alignMode, multipleMethod, customMultiplesInput, extendConsensus} = options;

  // Build sorted anchors according to alignMode
  let anchors: AnchorMetric[] = [];

  if (alignMode === 'naver_monthly' && fundamentals.monthlySeries.length > 0) {
    anchors = fundamentals.monthlySeries
      .map((pt) => {
        const raw = indicator === 'PER' ? pt.impliedEps : pt.impliedBps;
        return {
          date: pt.date,
          ts: pt.timestamp,
          value: raw === null ? null : raw <= 0 ? 0 : raw,
          isConsensus: pt.isFuture,
        };
      })
      .filter((a) => a.value !== null && a.ts > 0)
      .sort((a, b) => a.ts - b.ts);
  }

  if (anchors.length === 0) {
    const sourcePeriods =
      alignMode === 'quarterly_ttm' && fundamentals.quarterly.length > 0
        ? fundamentals.quarterly
        : fundamentals.annual;
    const sortedPeriods = [...sourcePeriods].sort((a, b) => a.date.localeCompare(b.date));

    if (alignMode === 'quarterly_ttm' && indicator === 'PER') {
      // Rolling 4-quarter sum EPS when available
      for (let i = 0; i < sortedPeriods.length; i++) {
        const p = sortedPeriods[i];
        let val: number | null = null;
        if (i >= 3) {
          const slice = sortedPeriods.slice(i - 3, i + 1);
          if (slice.every((q) => q.eps !== null)) {
            val = slice.reduce((acc, q) => acc + (q.eps ?? 0), 0);
          }
        }
        if (val === null && p.eps !== null) {
          val = p.eps * 4;
        }
        if (val !== null) {
          anchors.push({
            date: p.date,
            ts: toUtcSec(p.date),
            value: val <= 0 ? 0 : val,
            isConsensus: p.isConsensus,
          });
        }
      }
    } else {
      for (const p of sortedPeriods) {
        const raw = indicator === 'PER' ? p.eps : p.bps;
        if (raw !== null) {
          anchors.push({
            date: p.date,
            ts: toUtcSec(p.date),
            value: raw <= 0 ? 0 : raw,
            isConsensus: p.isConsensus,
          });
        }
      }
    }
  }

  // Deduplicate anchors with same date
  const anchorMap = new Map<string, AnchorMetric>();
  for (const a of anchors) {
    anchorMap.set(a.date, a);
  }
  const sortedAllAnchors = Array.from(anchorMap.values()).sort((a, b) => a.ts - b.ts);
  const realizedOnly = sortedAllAnchors.filter((a) => !a.isConsensus);
  const cleanAnchors =
    !extendConsensus && realizedOnly.length > 0 ? realizedOnly : sortedAllAnchors;
  const stepOnly = alignMode === 'annual_step';
  const preGraceSec =
    (alignMode === 'annual_linear' || alignMode === 'annual_step' ? 370 : 40) * 86400;

  // Deduplicate daily timeline strings (chart uses daily YYYY-MM-DD for valuation bands)
  const dayBarMap = new Map<string, OHLCVBar>();
  for (const b of bars) {
    const ymd = b.dateLabel.slice(0, 10);
    dayBarMap.set(ymd, b);
  }
  const dailyBars = Array.from(dayBarMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([ymd, bar]) => ({ymd, ts: toUtcSec(ymd), bar}));

  const lastHistTs = dailyBars.length > 0 ? dailyBars[dailyBars.length - 1].ts : 0;
  const lastHistYmd = dailyBars.length > 0 ? dailyBars[dailyBars.length - 1].ymd : '';

  // Build future timeline dates first so bar-index interpolation spans seamlessly through future consensus
  const futureSlots: Array<{ymd: string; ts: number}> = [];
  if (extendConsensus && lastHistTs > 0) {
    const futureAnchors = cleanAnchors.filter((a) => a.ts > lastHistTs);
    const maxFutureTs =
      futureAnchors.length > 0
        ? futureAnchors[futureAnchors.length - 1].ts
        : lastHistTs + 365 * 2 * 86400;

    const slotSet = new Map<string, number>();
    let cursorTs = lastHistTs + 30 * 86400;
    while (cursorTs <= maxFutureTs) {
      const ymd = fromUtcSecToYmd(cursorTs);
      if (ymd > lastHistYmd) slotSet.set(ymd, cursorTs);
      cursorTs += 30 * 86400;
    }
    for (const fa of futureAnchors) {
      if (fa.date > lastHistYmd) {
        slotSet.set(fa.date, fa.ts);
      }
      if (stepOnly) {
        const nextYmd = addDaysYmd(fa.date, 1);
        const nextTs = fa.ts + 86400;
        if (nextYmd > lastHistYmd && nextTs <= maxFutureTs) {
          slotSet.set(nextYmd, nextTs);
        }
      }
    }
    for (const [ymd, ts] of Array.from(slotSet.entries()).sort((a, b) => a[1] - b[1])) {
      futureSlots.push({ymd, ts});
    }
  }

  const fullTimelineTs = [
    ...dailyBars.map((d) => d.ts),
    ...futureSlots.map((f) => f.ts),
  ];
  const indexedAnchors = stepOnly ? [] : buildIndexedAnchors(cleanAnchors, fullTimelineTs);

  const resolveForIndex = (idx: number, ts: number): number | null =>
    stepOnly
      ? resolveMetricAtDate(ts, cleanAnchors, true, preGraceSec)
      : resolveMetricAtBarIndex(idx, ts, indexedAnchors, preGraceSec);

  // Build historical timeline points
  const impliedSeries: ValuationMultiplePoint[] = [];
  const metricSeries: Array<{time: string; value?: number}> = [];
  const realizedMultiples: number[] = [];
  let deficitCount = 0;

  for (let i = 0; i < dailyBars.length; i++) {
    const row = dailyBars[i];
    const metricVal = resolveForIndex(i, row.ts);
    const isDeficit = metricVal !== null && metricVal <= 0;
    if (isDeficit) deficitCount++;

    if (metricVal !== null && metricVal > 0 && row.bar.close > 0) {
      const mult = row.bar.close / metricVal;
      if (Number.isFinite(mult) && mult > 0 && mult < 1000) {
        realizedMultiples.push(mult);
        impliedSeries.push({
          time: row.ymd,
          value: mult,
          baseMetric: metricVal,
          close: row.bar.close,
          isFuture: false,
        });
      } else {
        impliedSeries.push({
          time: row.ymd,
          baseMetric: metricVal,
          close: row.bar.close,
          isFuture: false,
        });
      }
      metricSeries.push({time: row.ymd, value: metricVal});
    } else {
      // Deficit / null -> explicit whitespace gap in chart series
      impliedSeries.push({
        time: row.ymd,
        baseMetric: metricVal,
        close: row.bar.close,
        isFuture: false,
      });
      metricSeries.push({
        time: row.ymd,
        value: metricVal !== null ? 0 : undefined,
      });
    }
  }

  const futureDates: Array<{ymd: string; ts: number; metricVal: number | null}> = [];
  for (let j = 0; j < futureSlots.length; j++) {
    const slot = futureSlots[j];
    const val = resolveForIndex(dailyBars.length + j, slot.ts);
    futureDates.push({ymd: slot.ymd, ts: slot.ts, metricVal: val});
    metricSeries.push({
      time: slot.ymd,
      value: val !== null ? Math.max(0, val) : undefined,
    });
    impliedSeries.push({
      time: slot.ymd,
      baseMetric: val,
      close: null,
      isFuture: true,
    });
  }

  // Determine historical statistics & active multiples
  const sortedRealized = [...realizedMultiples].sort((a, b) => a - b);
  const medianRealized =
    sortedRealized.length > 0 ? percentile(sortedRealized, 0.5) : null;

  const meanRealized =
    realizedMultiples.length > 0
      ? realizedMultiples.reduce((a, b) => a + b, 0) / realizedMultiples.length
      : null;
  const stdRealized =
    realizedMultiples.length > 1 && meanRealized !== null
      ? Math.sqrt(
          realizedMultiples.reduce(
            (acc, v) => acc + (v - meanRealized) * (v - meanRealized),
            0,
          ) /
            (realizedMultiples.length - 1),
        )
      : null;

  const logVals = realizedMultiples.filter((v) => v > 0).map((v) => Math.log(v));
  const logMean =
    logVals.length > 0 ? logVals.reduce((a, b) => a + b, 0) / logVals.length : null;
  const logStd =
    logVals.length > 1 && logMean !== null
      ? Math.sqrt(
          logVals.reduce((acc, v) => acc + (v - logMean) * (v - logMean), 0) /
            (logVals.length - 1),
        )
      : null;

  interface BandSpec {
    multiple: number;
    sigma: number | null;
    label: string;
    shortTitle: string;
    isCenter: boolean;
  }

  let bandSpecs: BandSpec[] = [];
  const SIGMA_STEPS = [-2.0, -1.5, -1.0, -0.5, 0, 0.5, 1.0, 1.5, 2.0];

  if (multipleMethod === 'naver_default') {
    const official =
      indicator === 'PER'
        ? fundamentals.officialMultiples.per
        : fundamentals.officialMultiples.pbr;
    if (official.length >= 2) {
      bandSpecs = [...official]
        .sort((a, b) => a - b)
        .map((m) => ({
          multiple: m,
          sigma: null,
          label: `${m.toFixed(indicator === 'PER' ? 1 : 2)}배`,
          shortTitle: `${m.toFixed(1)}x`,
          isCenter: false,
        }));
    }
  }

  if (
    multipleMethod === 'mean_sigma' ||
    (multipleMethod === 'naver_default' && bandSpecs.length === 0)
  ) {
    if (meanRealized !== null && stdRealized !== null && stdRealized > 0) {
      for (const k of SIGMA_STEPS) {
        const mult = Number((meanRealized + k * stdRealized).toFixed(2));
        if (mult <= 0) continue;
        const kTxt = k === 0 ? '평균' : `${k > 0 ? '+' : ''}${k.toFixed(1)}σ`;
        const axisTxt =
          k === 0 ? '평균' : `${k > 0 ? '+' : ''}${Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1)}σ`;
        bandSpecs.push({
          multiple: mult,
          sigma: k,
          label: `${kTxt} (${mult.toFixed(indicator === 'PER' ? 1 : 2)}배)`,
          shortTitle: axisTxt,
          isCenter: k === 0,
        });
      }
    }
    if (bandSpecs.length === 0) {
      const fb = indicator === 'PER' ? [8, 12, 16, 20, 24] : [0.8, 1.2, 1.6, 2.0, 2.4];
      bandSpecs = fb.map((m, idx) => ({
        multiple: m,
        sigma: null,
        label: `${m.toFixed(1)}배`,
        shortTitle: `${m.toFixed(1)}x`,
        isCenter: idx === Math.floor(fb.length / 2),
      }));
    }
  } else if (multipleMethod === 'log_sigma') {
    if (logMean !== null && logStd !== null && logStd > 0) {
      for (const k of SIGMA_STEPS) {
        const mult = Number(Math.exp(logMean + k * logStd).toFixed(2));
        if (!Number.isFinite(mult) || mult <= 0) continue;
        const kTxt = k === 0 ? '평균' : `${k > 0 ? '+' : ''}${k.toFixed(1)}σ`;
        const axisTxt =
          k === 0 ? '평균' : `${k > 0 ? '+' : ''}${Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1)}σ`;
        bandSpecs.push({
          multiple: mult,
          sigma: k,
          label: `${kTxt} (${mult.toFixed(indicator === 'PER' ? 1 : 2)}배)`,
          shortTitle: axisTxt,
          isCenter: k === 0,
        });
      }
    } else if (meanRealized !== null) {
      const m = Number(meanRealized.toFixed(2));
      bandSpecs = [
        {
          multiple: m,
          sigma: 0,
          label: `평균 (${m.toFixed(2)}배)`,
          shortTitle: `평균 ${m.toFixed(2)}x`,
          isCenter: true,
        },
      ];
    }
  } else if (multipleMethod === 'quantile') {
    const qList =
      sortedRealized.length > 4
        ? [0.02, 0.25, 0.5, 0.75, 0.98].map((p) => ({
            p,
            m: Number(percentile(sortedRealized, p).toFixed(2)),
          }))
        : (indicator === 'PER' ? [8, 12, 16, 20, 24] : [0.8, 1.2, 1.6, 2.0, 2.4]).map(
            (m, i) => ({p: [0.02, 0.25, 0.5, 0.75, 0.98][i], m}),
          );
    bandSpecs = qList.map(({p, m}) => ({
      multiple: m,
      sigma: null,
      label: `P${Math.round(p * 100)} (${m.toFixed(indicator === 'PER' ? 1 : 2)}배)`,
      shortTitle: `P${Math.round(p * 100)} ${m.toFixed(1)}x`,
      isCenter: p === 0.5,
    }));
  } else if (multipleMethod === 'custom') {
    const parsed = parseCustomMultiples(customMultiplesInput);
    const list =
      parsed.length > 0
        ? parsed
        : indicator === 'PER'
          ? [10, 15, 20, 25]
          : [0.8, 1.2, 1.6, 2.0];
    bandSpecs = list.map((m) => ({
      multiple: m,
      sigma: null,
      label: `${m.toFixed(indicator === 'PER' ? 1 : 2)}배`,
      shortTitle: `${m.toFixed(1)}x`,
      isCenter: false,
    }));
  }

  const multiplesUsed = bandSpecs.map((s) => s.multiple);

  // Construct historical + future dashed band lines
  const lastHistPoint =
    dailyBars.length > 0 ? dailyBars[dailyBars.length - 1] : null;
  const lastHistMetric =
    lastHistPoint && dailyBars.length > 0
      ? resolveForIndex(dailyBars.length - 1, lastHistPoint.ts)
      : null;

  const bandLines: ValuationBandLine[] = bandSpecs.map((spec) => {
    const mult = spec.multiple;
    const historicalPoints = dailyBars.map((row, i) => {
      const mVal = resolveForIndex(i, row.ts);
      if (mVal === null || mVal <= 0) {
        return {time: row.ymd}; // WhitespaceData gap during deficit
      }
      return {time: row.ymd, value: mVal * mult};
    });

    const futurePoints: Array<{time: string; value?: number}> = [];
    if (extendConsensus && futureDates.length > 0) {
      if (lastHistPoint && lastHistMetric !== null && lastHistMetric > 0) {
        futurePoints.push({
          time: lastHistPoint.ymd,
          value: lastHistMetric * mult,
        });
      }
      for (const fd of futureDates) {
        if (fd.metricVal === null || fd.metricVal <= 0) {
          futurePoints.push({time: fd.ymd});
        } else {
          futurePoints.push({time: fd.ymd, value: fd.metricVal * mult});
        }
      }
    }

    return {
      label: spec.label,
      shortTitle: spec.shortTitle,
      multiple: mult,
      sigma: spec.sigma,
      isCenter: spec.isCenter,
      historicalPoints,
      futurePoints,
    };
  });

  const latestRealizedAnnual = [...fundamentals.annual]
    .reverse()
    .find((a) => !a.isConsensus && (indicator === 'PER' ? a.eps !== null : a.bps !== null));
  const nextConsensusAnnual = fundamentals.annual.find(
    (a) => a.isConsensus && (indicator === 'PER' ? a.eps !== null : a.bps !== null),
  );

  const currentPrice =
    bars.length > 0 ? bars[bars.length - 1].close : fundamentals.currentSnapshot.price;
  const latestMetric =
    indicator === 'PER'
      ? fundamentals.currentSnapshot.eps ?? latestRealizedAnnual?.eps ?? lastHistMetric
      : fundamentals.currentSnapshot.bps ?? latestRealizedAnnual?.bps ?? lastHistMetric;
  const alignedMetric = lastHistMetric ?? latestMetric;
  const forwardMetric =
    indicator === 'PER'
      ? fundamentals.currentSnapshot.forwardEps ?? nextConsensusAnnual?.eps ?? null
      : nextConsensusAnnual?.bps ??
        fundamentals.annual[fundamentals.annual.length - 1]?.bps ??
        null;

  const currentMultiple =
    indicator === 'PER'
      ? fundamentals.currentSnapshot.per ??
        (currentPrice && latestMetric && latestMetric > 0
          ? currentPrice / latestMetric
          : null)
      : fundamentals.currentSnapshot.pbr ??
        (currentPrice && latestMetric && latestMetric > 0
          ? currentPrice / latestMetric
          : null);

  const alignedCurrentMultiple =
    currentPrice !== null && alignedMetric !== null && alignedMetric > 0
      ? currentPrice / alignedMetric
      : currentMultiple;

  const forwardMultiple =
    indicator === 'PER'
      ? fundamentals.currentSnapshot.forwardPer ??
        (currentPrice && forwardMetric && forwardMetric > 0
          ? currentPrice / forwardMetric
          : null)
      : currentPrice && forwardMetric && forwardMetric > 0
        ? currentPrice / forwardMetric
        : null;

  const centerMultiple =
    multipleMethod === 'log_sigma' && logMean !== null
      ? Math.exp(logMean)
      : multipleMethod === 'mean_sigma' && meanRealized !== null
        ? meanRealized
        : medianRealized;

  let currentSigma: number | null = null;
  if (alignedCurrentMultiple !== null && alignedCurrentMultiple > 0) {
    if (multipleMethod === 'log_sigma' && logMean !== null && logStd !== null && logStd > 0) {
      currentSigma = (Math.log(alignedCurrentMultiple) - logMean) / logStd;
    } else if (meanRealized !== null && stdRealized !== null && stdRealized > 0) {
      currentSigma = (alignedCurrentMultiple - meanRealized) / stdRealized;
    }
  }

  const fairPriceAtMedian =
    centerMultiple !== null && alignedMetric !== null && alignedMetric > 0
      ? centerMultiple * alignedMetric
      : null;

  const fairPriceDivergencePct =
    currentPrice !== null && fairPriceAtMedian !== null && fairPriceAtMedian > 0
      ? ((currentPrice - fairPriceAtMedian) / fairPriceAtMedian) * 100
      : null;

  const currentBandPrices =
    alignedMetric !== null && alignedMetric > 0
      ? multiplesUsed.map((m) => alignedMetric * m)
      : [];
  const zone = computeZoneLabel(
    currentPrice,
    currentBandPrices,
    multipleMethod === 'mean_sigma' || multipleMethod === 'log_sigma'
      ? currentSigma
      : null,
  );

  const deficitRatioPct =
    dailyBars.length > 0 ? (deficitCount / dailyBars.length) * 100 : 0;

  return {
    indicator,
    alignMode,
    multipleMethod,
    multiplesUsed,
    bandLines,
    impliedSeries,
    metricSeries,
    summary: {
      currentPrice,
      valuationZone: zone.label,
      latestMetric,
      alignedMetric,
      forwardMetric,
      currentMultiple,
      alignedCurrentMultiple,
      forwardMultiple,
      medianMultiple: centerMultiple,
      meanMultiple: meanRealized,
      stdMultiple: stdRealized,
      currentSigma,
      fairPriceAtMedian,
      fairPriceDivergencePct,
      bandPercentilePct: zone.percentilePct,
      targetPrice: fundamentals.currentSnapshot.targetPrice,
      hasDeficitBars: deficitCount > 0 || (latestMetric !== null && latestMetric <= 0),
      deficitRatioPct,
    },
  };
}

export interface DailyValuationLookupEntry {
  multiple: number;
  percentilePct: number;
}

export interface ValuationPercentileLookup {
  perByDate: Map<string, DailyValuationLookupEntry>;
  pbrByDate: Map<string, DailyValuationLookupEntry>;
  perSampleCount: number;
  pbrSampleCount: number;
  annualCount: number;
  annualSpan: string;
}

export type SegmentValuationPointMode = 'end' | 'anchor' | 'avg';

export interface SegmentValuationCell {
  perPct: number | null;
  perMult: number | null;
  pbrPct: number | null;
  pbrMult: number | null;
}

export interface SegmentValuationDetail {
  selected: SegmentValuationCell;
  anchor: SegmentValuationCell;
  end: SegmentValuationCell;
}

export function trimBarsToAnnualHistory(
  bars: OHLCVBar[],
  fundamentals: FundamentalsPayload,
): OHLCVBar[] {
  if (bars.length === 0) return bars;
  const firstAnnualDate = fundamentals.annual?.[0]?.date;
  if (!firstAnnualDate) return bars;
  const parsedMs = Date.parse(`${firstAnnualDate}T00:00:00Z`);
  if (!Number.isFinite(parsedMs)) return bars;
  const cutoff = Math.floor(parsedMs / 1000) - 365 * 86400;
  const sliced = bars.filter((b) => b.time >= cutoff);
  return sliced.length >= 20 ? sliced : bars;
}

function buildEmpiricalPercentileMap(
  series: ValuationMultiplePoint[],
): Map<string, DailyValuationLookupEntry> {
  const valid = series.filter(
    (pt): pt is ValuationMultiplePoint & {value: number} =>
      !pt.isFuture && pt.value !== undefined && Number.isFinite(pt.value) && pt.value > 0,
  );
  const map = new Map<string, DailyValuationLookupEntry>();
  if (valid.length === 0) return map;

  const sorted = valid.map((v) => v.value).sort((a, b) => a - b);
  const n = sorted.length;

  const lowerBound = (target: number): number => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const upperBound = (target: number): number => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] <= target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  for (const pt of valid) {
    const lo = lowerBound(pt.value);
    const hi = upperBound(pt.value);
    const midRank = lo + 0.5 * (hi - lo);
    const percentilePct = Math.max(0, Math.min(100, (midRank / n) * 100));
    map.set(pt.time, {
      multiple: pt.value,
      percentilePct,
    });
  }
  return map;
}

export function buildValuationPercentileLookup(
  maxBars: OHLCVBar[],
  fundamentals: FundamentalsPayload,
): ValuationPercentileLookup {
  const trimmed = trimBarsToAnnualHistory(maxBars, fundamentals);
  const perRes = computeValuationBands(trimmed, fundamentals, {
    indicator: 'PER',
    alignMode: 'annual_linear',
    multipleMethod: 'quantile',
    customMultiplesInput: '',
    extendConsensus: true,
  });
  const pbrRes = computeValuationBands(trimmed, fundamentals, {
    indicator: 'PBR',
    alignMode: 'annual_linear',
    multipleMethod: 'quantile',
    customMultiplesInput: '',
    extendConsensus: true,
  });

  const perByDate = buildEmpiricalPercentileMap(perRes.impliedSeries);
  const pbrByDate = buildEmpiricalPercentileMap(pbrRes.impliedSeries);

  const annualRows = fundamentals.annual ?? [];
  const annualSpan =
    annualRows.length > 0
      ? `${annualRows[0].periodKey.slice(0, 4)}~${annualRows[annualRows.length - 1].periodKey.slice(0, 4)}${annualRows[annualRows.length - 1].isConsensus ? 'E' : ''}`
      : '';

  return {
    perByDate,
    pbrByDate,
    perSampleCount: perByDate.size,
    pbrSampleCount: pbrByDate.size,
    annualCount: annualRows.length,
    annualSpan,
  };
}

export function lookupValuationByDate(
  map: Map<string, DailyValuationLookupEntry>,
  ymd: string,
): DailyValuationLookupEntry | null {
  if (map.size === 0 || !ymd) return null;
  const key = ymd.slice(0, 10);
  const exact = map.get(key);
  if (exact) return exact;

  // Fallback up to 10 prior days (e.g., holiday/weekend bar or slight timestamp offset)
  const baseTs = toUtcSec(key);
  if (!baseTs) return null;
  for (let d = 1; d <= 10; d++) {
    const prevKey = fromUtcSecToYmd(baseTs - d * 86400);
    const hit = map.get(prevKey);
    if (hit) return hit;
  }
  return null;
}

export function computeSegmentValuationDetail(
  anchorIdx: number,
  endIdx: number,
  bars: OHLCVBar[],
  lookup: ValuationPercentileLookup,
  pointMode: SegmentValuationPointMode,
): SegmentValuationDetail {
  const readBarCell = (idx: number): SegmentValuationCell => {
    const b = bars[idx];
    if (!b) return {perPct: null, perMult: null, pbrPct: null, pbrMult: null};
    const per = lookupValuationByDate(lookup.perByDate, b.dateLabel);
    const pbr = lookupValuationByDate(lookup.pbrByDate, b.dateLabel);
    return {
      perPct: per?.percentilePct ?? null,
      perMult: per?.multiple ?? null,
      pbrPct: pbr?.percentilePct ?? null,
      pbrMult: pbr?.multiple ?? null,
    };
  };

  const anchor = readBarCell(anchorIdx);
  const end = readBarCell(endIdx);

  if (pointMode === 'anchor') {
    return {selected: anchor, anchor, end};
  }
  if (pointMode === 'end') {
    return {selected: end, anchor, end};
  }

  // 'avg': average across unique trading dates in [anchorIdx .. endIdx]
  const lo = Math.max(0, Math.min(anchorIdx, endIdx));
  const hi = Math.min(bars.length - 1, Math.max(anchorIdx, endIdx));
  const seenDates = new Set<string>();
  let perSum = 0;
  let perMultSum = 0;
  let perN = 0;
  let pbrSum = 0;
  let pbrMultSum = 0;
  let pbrN = 0;

  for (let i = lo; i <= hi; i++) {
    const ymd = bars[i]?.dateLabel.slice(0, 10);
    if (!ymd || seenDates.has(ymd)) continue;
    seenDates.add(ymd);
    const per = lookupValuationByDate(lookup.perByDate, ymd);
    if (per) {
      perSum += per.percentilePct;
      perMultSum += per.multiple;
      perN++;
    }
    const pbr = lookupValuationByDate(lookup.pbrByDate, ymd);
    if (pbr) {
      pbrSum += pbr.percentilePct;
      pbrMultSum += pbr.multiple;
      pbrN++;
    }
  }

  return {
    selected: {
      perPct: perN > 0 ? perSum / perN : null,
      perMult: perN > 0 ? perMultSum / perN : null,
      pbrPct: pbrN > 0 ? pbrSum / pbrN : null,
      pbrMult: pbrN > 0 ? pbrMultSum / pbrN : null,
    },
    anchor,
    end,
  };
}

export interface ScannerAnnualEntry {
  periodKey: string;
  date: string;
  isConsensus: boolean;
  eps: number | null;
  bps: number | null;
}

/**
 * Shared scanner & band-view valuation calculation using the exact default
 * ValuationBandView configuration (annual_linear, mean_sigma, extendConsensus=true, all window).
 */
export function computeScannerValuationStats(
  rawBars: OHLCVBar[],
  annualEntries: ReadonlyArray<ScannerAnnualEntry>,
  indicator: ValuationIndicator,
): {pct: number | null; mult: number | null} {
  if (rawBars.length === 0 || annualEntries.length === 0) {
    return {pct: null, mult: null};
  }
  const annual: FundamentalPeriod[] = annualEntries.map((a) => ({
    periodKey: a.periodKey,
    date: a.date,
    isConsensus: a.isConsensus,
    revenue: null,
    operatingIncome: null,
    netIncome: null,
    roe: null,
    eps: a.eps,
    bps: a.bps,
    per: null,
    pbr: null,
    evEbitda: null,
    dividendYield: null,
    dps: null,
  }));

  const payload: FundamentalsPayload = {
    symbol: '',
    market: 'KR',
    name: '',
    currency: 'KRW',
    isEtfOrIndex: false,
    currentSnapshot: {
      price: rawBars[rawBars.length - 1]?.close ?? null,
      per: null,
      eps: null,
      forwardPer: null,
      forwardEps: null,
      pbr: null,
      bps: null,
      dividendYield: null,
      dps: null,
      targetPrice: null,
      recommMean: null,
    },
    officialMultiples: {per: [], pbr: []},
    monthlySeries: [],
    annual,
    quarterly: [],
  };

  const trimmed = trimBarsToAnnualHistory(rawBars, payload);
  const res = computeValuationBands(trimmed, payload, {
    indicator,
    alignMode: 'annual_linear',
    multipleMethod: 'mean_sigma',
    customMultiplesInput: '',
    extendConsensus: true,
  });

  return {
    pct: res.summary.bandPercentilePct,
    mult: res.summary.alignedCurrentMultiple,
  };
}


