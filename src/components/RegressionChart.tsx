import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  HistogramSeries,
  type IChartApi,
  type IPrimitivePaneRenderer,
  type IPrimitivePaneView,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type ISeriesPrimitive,
  LineSeries,
  LineStyle,
  type Logical,
  PriceScaleMode,
  type SeriesAttachedParameter,
  type SeriesMarker,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  evalSegmentAt,
  type AnchorMode,
  type BreakRule,
  type OHLCVBar,
  type RegressionConfig,
  type RegressionResult,
  type RegressionSegment,
} from '../utils/regressionEngine';
import type {StrategySignal} from '../utils/backtestEngine';
import {
  formatInt,
  formatPct,
  formatPrice,
  formatVolume,
  getCandleColors,
  type CandlePaletteMode,
} from '../utils/formatters';
import {getAppThemeSpec, type AppThemeId} from '../utils/themes';

export interface ChartDisplayOptions {
  channelVisibility: 'all' | 'recent15' | 'active';
  showCenterLine: boolean;
  showBands: boolean;
  showChannelFill: boolean;
  showTouchMarkers: boolean;
  showStrategySignals: boolean;
  showSwingPivots: boolean;
  showVolumePane: boolean;
  showWindowPane: boolean;
}

export const DEFAULT_DISPLAY: ChartDisplayOptions = {
  channelVisibility: 'all',
  showCenterLine: true,
  showBands: true,
  showChannelFill: true,
  showTouchMarkers: true,
  showStrategySignals: true,
  showSwingPivots: false,
  showVolumePane: true,
  showWindowPane: true,
};

interface RegressionChartProps {
  bars: OHLCVBar[];
  interval: string;
  currency: string;
  isDark: boolean;
  themeId?: AppThemeId;
  candlePalette: CandlePaletteMode;
  regConfig: RegressionConfig;
  regResult: RegressionResult;
  signals: StrategySignal[];
  display: ChartDisplayOptions;
  highlightedSegmentId: number | null;
  focusRequest: {segmentId: number; nonce: number} | null;
  onSelectSegment: (segmentId: number | null) => void;
  onUpdateRegConfig: (patch: Partial<RegressionConfig>) => void;
}

interface ChannelPaletteEntry {
  stroke: string;
  band: string;
  fill: string;
  fillStrong: string;
}

const CHANNEL_PALETTE_DARK: ChannelPaletteEntry[] = [
  {stroke: '#60a5fa', band: 'rgba(96, 165, 250, 0.78)', fill: 'rgba(59, 130, 246, 0.08)', fillStrong: 'rgba(59, 130, 246, 0.17)'},
  {stroke: '#fbbf24', band: 'rgba(251, 191, 36, 0.78)', fill: 'rgba(245, 158, 11, 0.08)', fillStrong: 'rgba(245, 158, 11, 0.17)'},
  {stroke: '#2dd4bf', band: 'rgba(45, 212, 191, 0.78)', fill: 'rgba(20, 184, 166, 0.08)', fillStrong: 'rgba(20, 184, 166, 0.17)'},
  {stroke: '#c084fc', band: 'rgba(192, 132, 252, 0.78)', fill: 'rgba(168, 85, 247, 0.08)', fillStrong: 'rgba(168, 85, 247, 0.17)'},
  {stroke: '#fb923c', band: 'rgba(251, 146, 60, 0.78)', fill: 'rgba(249, 115, 22, 0.08)', fillStrong: 'rgba(249, 115, 22, 0.17)'},
  {stroke: '#38bdf8', band: 'rgba(56, 189, 248, 0.78)', fill: 'rgba(14, 165, 233, 0.08)', fillStrong: 'rgba(14, 165, 233, 0.17)'},
];

const CHANNEL_PALETTE_LIGHT: ChannelPaletteEntry[] = [
  {stroke: '#2563eb', band: 'rgba(37, 99, 235, 0.78)', fill: 'rgba(37, 99, 235, 0.07)', fillStrong: 'rgba(37, 99, 235, 0.15)'},
  {stroke: '#d97706', band: 'rgba(217, 119, 6, 0.78)', fill: 'rgba(217, 119, 6, 0.07)', fillStrong: 'rgba(217, 119, 6, 0.15)'},
  {stroke: '#0d9488', band: 'rgba(13, 148, 136, 0.78)', fill: 'rgba(13, 148, 136, 0.07)', fillStrong: 'rgba(13, 148, 136, 0.15)'},
  {stroke: '#9333ea', band: 'rgba(147, 51, 234, 0.78)', fill: 'rgba(147, 51, 234, 0.07)', fillStrong: 'rgba(147, 51, 234, 0.15)'},
  {stroke: '#ea580c', band: 'rgba(234, 88, 12, 0.78)', fill: 'rgba(234, 88, 12, 0.07)', fillStrong: 'rgba(234, 88, 12, 0.15)'},
  {stroke: '#0284c7', band: 'rgba(2, 132, 199, 0.78)', fill: 'rgba(2, 132, 199, 0.07)', fillStrong: 'rgba(2, 132, 199, 0.15)'},
];

function toChartTime(bar: OHLCVBar, interval: string): Time {
  if (interval === '60m') {
    return bar.time as UTCTimestamp;
  }
  return bar.dateLabel.slice(0, 10) as Time;
}

interface PrimitiveState {
  bars: OHLCVBar[];
  segments: RegressionSegment[];
  highPivots: number[];
  lowPivots: number[];
  display: ChartDisplayOptions;
  isDark: boolean;
  labelBg?: string;
  highlightedSegmentId: number | null;
}

class RegressionChannelsPrimitive implements ISeriesPrimitive<Time> {
  private _attached: SeriesAttachedParameter<Time, SeriesType> | null = null;
  private _state: PrimitiveState;
  private _paneViews: IPrimitivePaneView[];

  constructor(initialState: PrimitiveState) {
    this._state = initialState;
    this._paneViews = [new RegressionChannelsPaneView(() => this._attached, () => this._state)];
  }

  updateState(next: PrimitiveState): void {
    this._state = next;
    this._attached?.requestUpdate();
  }

  attached(param: SeriesAttachedParameter<Time, SeriesType>): void {
    this._attached = param;
  }

  detached(): void {
    this._attached = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this._paneViews;
  }
}

class RegressionChannelsPaneView implements IPrimitivePaneView {
  constructor(
    private getAttached: () => SeriesAttachedParameter<Time, SeriesType> | null,
    private getState: () => PrimitiveState,
  ) {}

  zOrder(): 'bottom' {
    return 'bottom';
  }

  renderer(): IPrimitivePaneRenderer | null {
    const attached = this.getAttached();
    const state = this.getState();
    if (!attached || state.bars.length === 0) return null;

    return {
      draw: (target) => {
        const {chart, series} = attached;
        const timeScale = chart.timeScale();
        const visibleRange = timeScale.getVisibleLogicalRange();
        const minVis = visibleRange ? Math.floor(visibleRange.from) - 5 : 0;
        const maxVis = visibleRange ? Math.ceil(visibleRange.to) + 5 : state.bars.length - 1;

        const palette = state.isDark ? CHANNEL_PALETTE_DARK : CHANNEL_PALETTE_LIGHT;
        let segsToDraw = state.segments;
        if (state.display.channelVisibility === 'active' && segsToDraw.length > 0) {
          segsToDraw = [segsToDraw[segsToDraw.length - 1]];
        } else if (state.display.channelVisibility === 'recent15') {
          segsToDraw = segsToDraw.slice(-15);
        }

        const activeSegId =
          state.segments.length > 0 ? state.segments[state.segments.length - 1].id : null;
        const visibleSegs = segsToDraw.filter(
          (s) => s.endIdx >= minVis && s.drawStart <= maxVis,
        );

        target.useMediaCoordinateSpace(({context: ctx}) => {
          ctx.save();
          const denseAlpha = visibleSegs.length > 35 ? 0.45 : 0.78;

          for (let sIdx = 0; sIdx < visibleSegs.length; sIdx++) {
            const seg = visibleSegs[sIdx];
            const isHighlighted = state.highlightedSegmentId === seg.id;
            const isLatest = seg.id === activeSegId;
            const dimmed =
              state.highlightedSegmentId !== null && !isHighlighted;

            const pal = palette[seg.colorIndex % palette.length];
            const xStart = timeScale.logicalToCoordinate(seg.drawStart as Logical);
            const xEnd = timeScale.logicalToCoordinate(seg.endIdx as Logical);
            const xAnchor = timeScale.logicalToCoordinate(seg.anchorIdx as Logical);
            if (xStart === null || xEnd === null) continue;

            const evStart = evalSegmentAt(seg, seg.drawStart);
            const evEnd = evalSegmentAt(seg, seg.endIdx);
            const evAnchor = evalSegmentAt(seg, seg.anchorIdx);

            const yStartU = series.priceToCoordinate(evStart.upper);
            const yStartC = series.priceToCoordinate(evStart.center);
            const yStartL = series.priceToCoordinate(evStart.lower);
            const yEndU = series.priceToCoordinate(evEnd.upper);
            const yEndC = series.priceToCoordinate(evEnd.center);
            const yEndL = series.priceToCoordinate(evEnd.lower);
            const yAnchorC = series.priceToCoordinate(evAnchor.center);

            if (
              yStartU === null ||
              yStartC === null ||
              yStartL === null ||
              yEndU === null ||
              yEndC === null ||
              yEndL === null
            ) {
              continue;
            }

            ctx.globalAlpha = dimmed
              ? 0.18
              : isHighlighted || isLatest
                ? 1
                : denseAlpha;

            // 1. Translucent band fill
            if (state.display.showChannelFill) {
              ctx.beginPath();
              ctx.moveTo(xStart, yStartU);
              ctx.lineTo(xEnd, yEndU);
              ctx.lineTo(xEnd, yEndL);
              ctx.lineTo(xStart, yStartL);
              ctx.closePath();
              ctx.fillStyle = isHighlighted || isLatest ? pal.fillStrong : pal.fill;
              ctx.fill();
            }

            // 2. Overlap highlight zone with previous segment
            if (seg.overlapBars > 0 && sIdx > 0) {
              const prev = visibleSegs[sIdx - 1];
              if (prev && prev.endIdx >= seg.drawStart) {
                const xOvEnd = timeScale.logicalToCoordinate(prev.endIdx as Logical);
                if (xOvEnd !== null && xOvEnd > xStart) {
                  const evOvEnd = evalSegmentAt(seg, prev.endIdx);
                  const yOvU = series.priceToCoordinate(evOvEnd.upper);
                  const yOvL = series.priceToCoordinate(evOvEnd.lower);
                  if (yOvU !== null && yOvL !== null) {
                    ctx.beginPath();
                    ctx.moveTo(xStart, yStartU);
                    ctx.lineTo(xOvEnd, yOvU);
                    ctx.lineTo(xOvEnd, yOvL);
                    ctx.lineTo(xStart, yStartL);
                    ctx.closePath();
                    ctx.fillStyle = state.isDark
                      ? 'rgba(255,255,255,0.035)'
                      : 'rgba(15,23,42,0.035)';
                    ctx.fill();
                  }
                }
              }
            }

            // 3. Upper & Lower ±kσ dashed bands
            if (state.display.showBands) {
              ctx.save();
              ctx.setLineDash([4, 3]);
              ctx.lineWidth = isHighlighted ? 1.8 : isLatest ? 1.4 : 1.0;
              ctx.strokeStyle = pal.band;
              ctx.beginPath();
              ctx.moveTo(xStart, yStartU);
              ctx.lineTo(xEnd, yEndU);
              ctx.moveTo(xStart, yStartL);
              ctx.lineTo(xEnd, yEndL);
              ctx.stroke();
              ctx.restore();
            }

            // 4. Solid Centerline
            if (state.display.showCenterLine) {
              ctx.save();
              ctx.setLineDash([]);
              ctx.lineWidth = isHighlighted ? 2.2 : isLatest ? 1.8 : 1.25;
              ctx.strokeStyle = pal.stroke;
              ctx.beginPath();
              ctx.moveTo(xStart, yStartC);
              ctx.lineTo(xEnd, yEndC);
              ctx.stroke();
              ctx.restore();
            }

            // 5. Anchor tick mark on centerline
            if (xAnchor !== null && yAnchorC !== null) {
              ctx.fillStyle = pal.stroke;
              ctx.beginPath();
              ctx.arc(xAnchor, yAnchorC, isHighlighted || isLatest ? 3.5 : 2.5, 0, Math.PI * 2);
              ctx.fill();
            }

            // 6. Touch breakout triangle marker at endIdx
            if (
              state.display.showTouchMarkers &&
              seg.touchType !== 'active' &&
              seg.touchPrice !== null
            ) {
              const yTouch = series.priceToCoordinate(seg.touchPrice);
              if (yTouch !== null) {
                const isUp = seg.touchType === 'upper';
                const r = isHighlighted ? 5.5 : 4.2;
                ctx.fillStyle = isUp ? '#f59e0b' : '#38bdf8';
                ctx.beginPath();
                if (isUp) {
                  ctx.moveTo(xEnd, yTouch - r - 2);
                  ctx.lineTo(xEnd - r, yTouch - r * 2.2 - 2);
                  ctx.lineTo(xEnd + r, yTouch - r * 2.2 - 2);
                } else {
                  ctx.moveTo(xEnd, yTouch + r + 2);
                  ctx.lineTo(xEnd - r, yTouch + r * 2.2 + 2);
                  ctx.lineTo(xEnd + r, yTouch + r * 2.2 + 2);
                }
                ctx.closePath();
                ctx.fill();
              }
            }

            // 7. Highlighted or active channel inline tag
            if (isHighlighted || isLatest) {
              const label = `#${seg.id} R²=${seg.rSquared.toFixed(2)}`;
              ctx.font = '600 10px "JetBrains Mono", monospace';
              const tw = ctx.measureText(label).width + 10;
              const lx = Math.max(8, xEnd - tw - 4);
              const ly = Math.max(8, yEndU - 18);
              ctx.fillStyle =
                state.labelBg ??
                (state.isDark ? 'rgba(13, 18, 25, 0.88)' : 'rgba(255,255,255,0.92)');
              ctx.strokeStyle = pal.stroke;
              ctx.lineWidth = 1;
              ctx.fillRect(lx, ly, tw, 15);
              ctx.strokeRect(lx, ly, tw, 15);
              ctx.fillStyle = pal.stroke;
              ctx.fillText(label, lx + 5, ly + 11);
            }
          }

          // Confirmed Swing Pivots (optional)
          if (state.display.showSwingPivots) {
            ctx.globalAlpha = 0.85;
            ctx.font = '600 9px "JetBrains Mono", monospace';
            for (const pIdx of state.highPivots) {
              if (pIdx < minVis || pIdx > maxVis) continue;
              const px = timeScale.logicalToCoordinate(pIdx as Logical);
              const py = series.priceToCoordinate(state.bars[pIdx].high);
              if (px !== null && py !== null) {
                ctx.fillStyle = '#f59e0b';
                ctx.beginPath();
                ctx.arc(px, py - 5, 2.3, 0, Math.PI * 2);
                ctx.fill();
              }
            }
            for (const pIdx of state.lowPivots) {
              if (pIdx < minVis || pIdx > maxVis) continue;
              const px = timeScale.logicalToCoordinate(pIdx as Logical);
              const py = series.priceToCoordinate(state.bars[pIdx].low);
              if (px !== null && py !== null) {
                ctx.fillStyle = '#38bdf8';
                ctx.beginPath();
                ctx.arc(px, py + 5, 2.3, 0, Math.PI * 2);
                ctx.fill();
              }
            }
          }

          ctx.restore();
        });
      },
    };
  }
}

export const RegressionChart: React.FC<RegressionChartProps> = ({
  bars,
  interval,
  currency,
  isDark,
  themeId,
  candlePalette,
  regConfig,
  regResult,
  signals,
  display,
  highlightedSegmentId,
  focusRequest,
  onSelectSegment,
  onUpdateRegConfig,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick', Time> | null>(null);
  const volSeriesRef = useRef<ISeriesApi<'Histogram', Time> | null>(null);
  const volSmaSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
  const winSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
  const atrSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
  const primitiveRef = useRef<RegressionChannelsPrimitive | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);

  const [logScale, setLogScale] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [viewportTier, setViewportTier] = useState<'mobile' | 'tablet' | 'desktop'>(() => {
    if (typeof window === 'undefined') return 'desktop';
    if (window.innerWidth < 640) return 'mobile';
    if (window.innerWidth < 1024) return 'tablet';
    return 'desktop';
  });
  const barsRef = useRef(bars);
  barsRef.current = bars;

  useEffect(() => {
    const syncTier = () => {
      if (window.innerWidth < 640) setViewportTier('mobile');
      else if (window.innerWidth < 1024) setViewportTier('tablet');
      else setViewportTier('desktop');
    };
    window.addEventListener('resize', syncTier);
    return () => window.removeEventListener('resize', syncTier);
  }, []);

  const chartHeight = useMemo(() => {
    if (viewportTier === 'mobile') {
      let h = 300;
      if (display.showVolumePane) h += 75;
      if (display.showWindowPane) h += 85;
      return h;
    }
    if (viewportTier === 'tablet') {
      let h = 360;
      if (display.showVolumePane) h += 90;
      if (display.showWindowPane) h += 100;
      return h;
    }
    let h = 420;
    if (display.showVolumePane) h += 110;
    if (display.showWindowPane) h += 120;
    return h;
  }, [viewportTier, display.showVolumePane, display.showWindowPane]);

  // Create chart once & tear down on unmount
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const resolvedThemeId: AppThemeId = themeId ?? (isDark ? 'dark' : 'light');
    const isCustomTheme = resolvedThemeId !== 'dark' && resolvedThemeId !== 'light';
    const spec = getAppThemeSpec(resolvedThemeId);

    const chart = createChart(el, {
      width: el.clientWidth,
      height: chartHeight,
      layout: {
        background: {
          type: ColorType.Solid,
          color: isCustomTheme ? spec.surface : isDark ? '#0D1219' : '#FFFFFF',
        },
        textColor: isCustomTheme ? spec.text : isDark ? '#94A3B8' : '#475569',
        fontFamily: '"JetBrains Mono", "Noto Sans KR", monospace',
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: {
          color: isCustomTheme
            ? spec.chartGrid
            : isDark
              ? 'rgba(148,163,184,0.07)'
              : 'rgba(15,23,42,0.05)',
        },
        horzLines: {
          color: isCustomTheme
            ? spec.chartGrid
            : isDark
              ? 'rgba(148,163,184,0.07)'
              : 'rgba(15,23,42,0.05)',
        },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: isCustomTheme
            ? spec.accent
            : isDark
              ? 'rgba(148,163,184,0.35)'
              : 'rgba(15,23,42,0.28)',
        },
        horzLine: {
          color: isCustomTheme
            ? spec.accent
            : isDark
              ? 'rgba(148,163,184,0.35)'
              : 'rgba(15,23,42,0.28)',
        },
      },
      rightPriceScale: {
        borderColor: isCustomTheme
          ? spec.border
          : isDark
            ? 'rgba(148,163,184,0.16)'
            : 'rgba(15,23,42,0.12)',
        minimumWidth: viewportTier === 'mobile' ? 56 : 76,
      },
      timeScale: {
        borderColor: isCustomTheme
          ? spec.border
          : isDark
            ? 'rgba(148,163,184,0.16)'
            : 'rgba(15,23,42,0.12)',
        timeVisible: interval === '60m',
        secondsVisible: false,
      },
    });

    const candleSeries = chart.addSeries(
      CandlestickSeries,
      {
        upColor: '#ef4444',
        downColor: '#3b82f6',
        borderVisible: false,
        wickUpColor: '#ef4444',
        wickDownColor: '#3b82f6',
      },
      0,
    );

    const primitive = new RegressionChannelsPrimitive({
      bars: [],
      segments: [],
      highPivots: [],
      lowPivots: [],
      display,
      isDark,
      labelBg: isCustomTheme ? spec.surface : undefined,
      highlightedSegmentId: null,
    });
    candleSeries.attachPrimitive(primitive);

    const markersPlugin = createSeriesMarkers(candleSeries, []);

    const volSeries = chart.addSeries(
      HistogramSeries,
      {
        priceFormat: {type: 'volume'},
        priceLineVisible: false,
        lastValueVisible: false,
      },
      1,
    );
    const volSmaSeries = chart.addSeries(
      LineSeries,
      {
        color: '#f59e0b',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      },
      1,
    );

    const winSeries = chart.addSeries(
      LineSeries,
      {
        color: '#38bdf8',
        lineWidth: 2,
        priceLineVisible: false,
        priceFormat: {type: 'price', precision: 0, minMove: 1},
        title: 'N(t)',
      },
      2,
    );
    const atrSeries = chart.addSeries(
      LineSeries,
      {
        color: '#f472b6',
        lineWidth: 1,
        priceScaleId: 'left',
        priceLineVisible: false,
        title: 'ATR%',
      },
      2,
    );

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volSeriesRef.current = volSeries;
    volSmaSeriesRef.current = volSmaSeries;
    winSeriesRef.current = winSeries;
    atrSeriesRef.current = atrSeries;
    primitiveRef.current = primitive;
    markersPluginRef.current = markersPlugin;

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          chart.applyOptions({width: Math.floor(entry.contentRect.width)});
        }
      }
    });
    ro.observe(el);

    chart.subscribeCrosshairMove((param) => {
      if (param.logical !== undefined && param.logical !== null) {
        const idx = Math.round(param.logical);
        if (idx >= 0 && idx < barsRef.current.length) {
          setHoverIdx(idx);
          return;
        }
      }
      setHoverIdx(null);
    });

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volSeriesRef.current = null;
      volSmaSeriesRef.current = null;
      winSeriesRef.current = null;
      atrSeriesRef.current = null;
      primitiveRef.current = null;
      markersPluginRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update theme, candle palette, log scale, and pane proportions dynamically
  useEffect(() => {
    const chart = chartRef.current;
    const candle = candleSeriesRef.current;
    if (!chart || !candle) return;

    const pal = getCandleColors(candlePalette);
    const resolvedThemeId: AppThemeId = themeId ?? (isDark ? 'dark' : 'light');
    const isCustomTheme = resolvedThemeId !== 'dark' && resolvedThemeId !== 'light';
    const spec = getAppThemeSpec(resolvedThemeId);

    chart.applyOptions({
      height: chartHeight,
      layout: {
        background: {
          type: ColorType.Solid,
          color: isCustomTheme ? spec.surface : isDark ? '#0D1219' : '#FFFFFF',
        },
        textColor: isCustomTheme ? spec.text : isDark ? '#94A3B8' : '#475569',
      },
      grid: {
        vertLines: {
          color: isCustomTheme
            ? spec.chartGrid
            : isDark
              ? 'rgba(148,163,184,0.07)'
              : 'rgba(15,23,42,0.05)',
        },
        horzLines: {
          color: isCustomTheme
            ? spec.chartGrid
            : isDark
              ? 'rgba(148,163,184,0.07)'
              : 'rgba(15,23,42,0.05)',
        },
      },
      crosshair: {
        vertLine: {
          color: isCustomTheme
            ? spec.accent
            : isDark
              ? 'rgba(148,163,184,0.35)'
              : 'rgba(15,23,42,0.28)',
        },
        horzLine: {
          color: isCustomTheme
            ? spec.accent
            : isDark
              ? 'rgba(148,163,184,0.35)'
              : 'rgba(15,23,42,0.28)',
        },
      },
      rightPriceScale: {
        borderColor: isCustomTheme
          ? spec.border
          : isDark
            ? 'rgba(148,163,184,0.16)'
            : 'rgba(15,23,42,0.12)',
        minimumWidth: viewportTier === 'mobile' ? 56 : 76,
        mode: logScale ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
      },
      timeScale: {
        borderColor: isCustomTheme
          ? spec.border
          : isDark
            ? 'rgba(148,163,184,0.16)'
            : 'rgba(15,23,42,0.12)',
        timeVisible: interval === '60m',
      },
    });

    const useThemeCandles = isCustomTheme && spec.chartUp && spec.chartDown;
    candle.applyOptions({
      upColor: useThemeCandles ? spec.chartUp : pal.upColor,
      downColor: useThemeCandles ? spec.chartDown : pal.downColor,
      borderVisible: resolvedThemeId === 'ebook' || resolvedThemeId === 'pda',
      borderUpColor: spec.chartWick ?? pal.wickUpColor,
      borderDownColor: spec.chartWick ?? pal.wickDownColor,
      wickUpColor: useThemeCandles ? (spec.chartWick ?? spec.chartUp) : pal.wickUpColor,
      wickDownColor: useThemeCandles ? (spec.chartWick ?? spec.chartDown) : pal.wickDownColor,
      priceFormat: {
        type: 'price',
        precision: currency === 'KRW' ? 0 : 2,
        minMove: currency === 'KRW' ? 1 : 0.01,
      },
    });

    const panes = chart.panes();
    if (panes[0]) {
      panes[0].setStretchFactor(0.62);
    }
    if (panes[1]) {
      panes[1].setVisible(display.showVolumePane);
      panes[1].setStretchFactor(0.18);
    }
    if (panes[2]) {
      panes[2].setVisible(display.showWindowPane);
      panes[2].setStretchFactor(0.20);
      panes[2].priceScale('left').applyOptions({
        visible: true,
        borderColor: isCustomTheme
          ? spec.border
          : isDark
            ? 'rgba(148,163,184,0.16)'
            : 'rgba(15,23,42,0.12)',
      });
    }
  }, [isDark, themeId, candlePalette, logScale, interval, currency, chartHeight, viewportTier, display.showVolumePane, display.showWindowPane]);

  // Feed data & strategy markers
  useEffect(() => {
    const chart = chartRef.current;
    const candle = candleSeriesRef.current;
    const vol = volSeriesRef.current;
    const volSma = volSmaSeriesRef.current;
    const win = winSeriesRef.current;
    const atr = atrSeriesRef.current;
    const markersPlugin = markersPluginRef.current;
    if (!chart || !candle || !vol || !volSma || !win || !atr || !markersPlugin) return;

    const pal = getCandleColors(candlePalette);

    // Ensure strictly ascending unique Time keys for lightweight-charts
    const uniqueIndices: number[] = [];
    const seenKeys = new Set<string | number>();
    for (let i = 0; i < bars.length; i++) {
      const t = toChartTime(bars[i], interval);
      const key = typeof t === 'object' ? JSON.stringify(t) : t;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        uniqueIndices.push(i);
      }
    }

    const candleData = uniqueIndices.map((i) => {
      const b = bars[i];
      return {
        time: toChartTime(b, interval),
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      };
    });

    const volData = uniqueIndices.map((i) => {
      const b = bars[i];
      return {
        time: toChartTime(b, interval),
        value: b.volume,
        color: b.close >= b.open ? pal.volUp : pal.volDown,
      };
    });

    const volSmaData = uniqueIndices.map((i) => ({
      time: toChartTime(bars[i], interval),
      value: regResult.barMetrics[i]?.volSma ?? 0,
    }));

    const winData = uniqueIndices.map((i) => ({
      time: toChartTime(bars[i], interval),
      value: regResult.barMetrics[i]?.dynamicWindow ?? regConfig.baseWindow,
    }));

    const atrData = uniqueIndices.map((i) => ({
      time: toChartTime(bars[i], interval),
      value: Number((((regResult.barMetrics[i]?.atrPct ?? 0) * 100)).toFixed(3)),
    }));

    candle.setData(candleData);
    vol.setData(volData);
    volSma.setData(volSmaData);
    win.setData(winData);
    atr.setData(atrData);

    if (display.showStrategySignals) {
      const markerList: SeriesMarker<Time>[] = [];
      for (const sig of signals) {
        const b = bars[sig.barIdx];
        if (!b) continue;
        if (sig.action === 'LONG') {
          markerList.push({
            time: toChartTime(b, interval),
            position: 'belowBar',
            color: '#10b981',
            shape: 'arrowUp',
            text: 'BUY',
          });
        } else if (sig.action === 'SHORT') {
          markerList.push({
            time: toChartTime(b, interval),
            position: 'aboveBar',
            color: '#ef4444',
            shape: 'arrowDown',
            text: 'SHORT',
          });
        } else {
          markerList.push({
            time: toChartTime(b, interval),
            position: 'aboveBar',
            color: '#94a3b8',
            shape: 'circle',
            text: 'CASH',
          });
        }
      }
      markersPlugin.setMarkers(markerList);
    } else {
      markersPlugin.setMarkers([]);
    }

    if (bars.length > 0) {
      const visibleCount = Math.min(bars.length, 150);
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, bars.length - visibleCount - 2),
        to: bars.length + 3,
      });
    }
  }, [bars, interval, candlePalette, regResult, regConfig.baseWindow, signals, display.showStrategySignals]);

  // Sync primitive state when segments / highlight / theme / display changes
  useEffect(() => {
    const resolvedThemeId: AppThemeId = themeId ?? (isDark ? 'dark' : 'light');
    const isCustomTheme = resolvedThemeId !== 'dark' && resolvedThemeId !== 'light';
    const spec = getAppThemeSpec(resolvedThemeId);

    primitiveRef.current?.updateState({
      bars,
      segments: regResult.segments,
      highPivots: regResult.highPivots,
      lowPivots: regResult.lowPivots,
      display,
      isDark,
      labelBg: isCustomTheme ? spec.surface : undefined,
      highlightedSegmentId,
    });
  }, [bars, regResult, display, isDark, themeId, highlightedSegmentId]);

  // Focus chart window when user jumps to a segment
  useEffect(() => {
    if (!focusRequest || !chartRef.current || bars.length === 0) return;
    const seg = regResult.segments.find((s) => s.id === focusRequest.segmentId);
    if (!seg) return;
    const from = Math.max(0, seg.drawStart - 12);
    const to = Math.min(bars.length + 2, seg.endIdx + 12);
    chartRef.current.timeScale().setVisibleLogicalRange({from, to});
  }, [focusRequest, regResult.segments, bars.length]);

  const activeBarIdx = hoverIdx !== null ? hoverIdx : Math.max(0, bars.length - 1);
  const inspectBar = bars[activeBarIdx];
  const prevInspectBar = activeBarIdx > 0 ? bars[activeBarIdx - 1] : inspectBar;
  const barChangePct =
    inspectBar && prevInspectBar && prevInspectBar.close > 0
      ? ((inspectBar.close - prevInspectBar.close) / prevInspectBar.close) * 100
      : 0;
  const inspectMetric = regResult.barMetrics[activeBarIdx];

  // All overlapping segments passing through the inspected bar
  const overlappingAtCursor = useMemo(() => {
    return regResult.segments
      .filter((s) => activeBarIdx >= s.drawStart && activeBarIdx <= s.endIdx)
      .slice(-6)
      .reverse();
  }, [regResult.segments, activeBarIdx]);

  const primarySeg =
    (highlightedSegmentId !== null
      ? regResult.segments.find((s) => s.id === highlightedSegmentId)
      : undefined) ??
    overlappingAtCursor[0] ??
    regResult.segments[regResult.segments.length - 1] ??
    null;

  const candleColors = getCandleColors(candlePalette);

  const zoomToRecent = (count: number | null) => {
    if (!chartRef.current || bars.length === 0) return;
    if (count === null) {
      chartRef.current.timeScale().fitContent();
    } else {
      chartRef.current.timeScale().setVisibleLogicalRange({
        from: Math.max(0, bars.length - count),
        to: bars.length + 2,
      });
    }
  };

  return (
    <section
      data-testid="regression-chart-container"
      data-segment-count={regResult.segments.length}
      className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#0D1219] overflow-hidden"
    >
      {/* Chart HUD Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 sm:px-3.5 py-2 sm:py-2.5 border-b border-slate-200 dark:border-slate-800/80 bg-slate-50/70 dark:bg-[#11161D]">
        {/* Left: Instant Anchor Mode & Break Rule Toggles */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="채널 시작점 기준"
            className="flex items-center gap-0.5 p-0.5 bg-slate-200/70 dark:bg-[#0B0F14] rounded-md border border-slate-200 dark:border-slate-800"
          >
            {(
              [
                {value: 'swing', label: '직전 고·저점'},
                {value: 'dynamic', label: '다이나믹'},
              ] as Array<{value: AnchorMode; label: string}>
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => onUpdateRegConfig({anchorMode: opt.value})}
                className={`px-2 py-1 text-[11px] font-medium rounded-[4px] whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  regConfig.anchorMode === opt.value
                    ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div
            role="group"
            aria-label="채널 돌파 전환 규칙"
            className="flex items-center gap-0.5 p-0.5 bg-slate-200/70 dark:bg-[#0B0F14] rounded-md border border-slate-200 dark:border-slate-800"
          >
            {(
              [
                {value: 'both', label: '상·하단 모두'},
                {value: 'counter_trend', label: '역방향 돌파만'},
              ] as Array<{value: BreakRule; label: string}>
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => onUpdateRegConfig({breakRule: opt.value})}
                className={`px-2 py-1 text-[11px] font-medium rounded-[4px] whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  regConfig.breakRule === opt.value
                    ? 'bg-white dark:bg-[#1B2430] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {highlightedSegmentId !== null && (
            <button
              type="button"
              onClick={() => onSelectSegment(null)}
              className="px-2 py-1 text-[11px] font-medium rounded-md border border-blue-500/40 text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 whitespace-nowrap shrink-0 cursor-pointer"
            >
              강조 해제 (#{highlightedSegmentId})
            </button>
          )}
        </div>

        {/* Right: Zoom & Scale controls */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {[
            {label: '60봉', count: 60},
            {label: '150봉', count: 150},
            {label: '전체', count: null},
          ].map((z) => (
            <button
              key={z.label}
              type="button"
              onClick={() => zoomToRecent(z.count)}
              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F14] text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700 font-mono whitespace-nowrap shrink-0 cursor-pointer"
            >
              {z.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setLogScale((v) => !v)}
            className={`px-2 py-1 rounded border font-mono whitespace-nowrap shrink-0 cursor-pointer ${
              logScale
                ? 'border-blue-500 bg-blue-600 text-white'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F14] text-slate-600 dark:text-slate-300'
            }`}
          >
            LOG
          </button>
        </div>
      </div>

      {/* Crosshair OHLCV + Overlapping Channels Inspector Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 sm:px-3.5 py-2 border-b border-slate-200/70 dark:border-slate-800/60 text-[11px] font-mono tabular-nums">
        {inspectBar ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 dark:text-slate-300">
            <span className="font-semibold text-slate-900 dark:text-white">
              {inspectBar.dateLabel}
            </span>
            <span>시 {formatPrice(inspectBar.open, currency)}</span>
            <span>고 {formatPrice(inspectBar.high, currency)}</span>
            <span>저 {formatPrice(inspectBar.low, currency)}</span>
            <span className={barChangePct >= 0 ? candleColors.upClass : candleColors.downClass}>
              종 {formatPrice(inspectBar.close, currency)} ({formatPct(barChangePct, 2)})
            </span>
            <span>거래량 {formatVolume(inspectBar.volume)}</span>
            {inspectMetric && (
              <span className="text-sky-600 dark:text-sky-400">
                N(t)={inspectMetric.dynamicWindow}봉 · RVOL {inspectMetric.rvol.toFixed(2)}x · ATR% {(inspectMetric.atrPct * 100).toFixed(2)}%
              </span>
            )}
          </div>
        ) : (
          <span className="text-slate-400">데이터 없음</span>
        )}

        {/* Overlapping Channels at Cursor */}
        <div className="flex flex-wrap items-center gap-1.5">
          {overlappingAtCursor.length > 0 && (
            <span className="text-slate-400 dark:text-slate-500 mr-0.5">겹침 채널:</span>
          )}
          {overlappingAtCursor.map((seg) => {
            const active = primarySeg?.id === seg.id;
            return (
              <button
                key={seg.id}
                type="button"
                onClick={() => onSelectSegment(highlightedSegmentId === seg.id ? null : seg.id)}
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-400 font-semibold'
                    : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:border-slate-400'
                }`}
              >
                #{seg.id} W={seg.windowUsed} R²={seg.rSquared.toFixed(2)}
              </button>
            );
          })}
          {primarySeg && (
            <span className="text-slate-500 dark:text-slate-400 ml-1">
              기울기 {primarySeg.slope >= 0 ? '+' : ''}
              {primarySeg.slope.toFixed(2)}/봉 · 전진 {formatInt(primarySeg.forwardBars)}봉
            </span>
          )}
        </div>
      </div>

      {/* TradingView Lightweight Charts v5 Canvas Mount */}
      <div
        ref={containerRef}
        style={{height: `${chartHeight}px`}}
        className="w-full relative"
      />
    </section>
  );
};
