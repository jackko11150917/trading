import { useEffect, useId, useRef } from 'react';
import {
  ColorType,
  createChart,
  type IChartApi,
  type Time,
} from 'lightweight-charts';
import type { Candle, EquityPoint, PositionSide } from '../../shared/types';

export function EquityChart({ data }: { data: EquityPoint[] }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const chart = createChart(containerRef.current, {
      layout: {
        background: { type: ColorType.Solid, color: '#0c1017' },
        textColor: '#7f8ea3',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 10,
      },
      grid: {
        vertLines: { color: '#131b28' },
        horzLines: { color: '#131b28' },
      },
      crosshair: {
        vertLine: { color: 'rgba(56, 189, 248, 0.35)', labelBackgroundColor: '#1b2638' },
        horzLine: { color: 'rgba(56, 189, 248, 0.35)', labelBackgroundColor: '#1b2638' },
      },
      rightPriceScale: {
        borderColor: '#1b2434',
      },
      timeScale: {
        borderColor: '#1b2434',
        timeVisible: true,
        secondsVisible: false,
      },
      width: containerRef.current.clientWidth,
      height: 168,
    });

    const series = chart.addAreaSeries({
      lineColor: '#38bdf8',
      topColor: 'rgba(56, 189, 248, 0.28)',
      bottomColor: 'rgba(56, 189, 248, 0.01)',
      lineWidth: 2,
    });

    const deduped = new Map<number, number>();
    for (const pt of data) {
      deduped.set(pt.time, pt.equity);
    }
    const formatted = Array.from(deduped.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([time, value]) => ({ time: time as Time, value }));

    if (formatted.length > 0) {
      series.setData(formatted);
      chart.timeScale().fitContent();
    }

    chartRef.current = chart;

    const ro = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [data]);

  return <div ref={containerRef} style={{ width: '100%', height: 168 }} />;
}

function pricePrecision(price: number): number {
  const abs = Math.abs(price);
  if (!Number.isFinite(abs) || abs === 0) return 2;
  if (abs >= 100) return 2;
  if (abs >= 1) return 4;
  if (abs >= 0.01) return 6;
  if (abs >= 0.0001) return 8;
  return 10;
}

export function CandleChart({
  candles,
  positionSide,
  positionStrategyLabel,
  entryPrice,
  stopLossPrice,
  stopKind,
  trailActivatePrice,
  takeProfitPrice,
  supportZoneLow,
  supportZoneHigh,
  breakevenLocked,
  smcZoneLow,
  smcZoneHigh,
  smcSweepLow,
  smcBias,
}: {
  candles: Candle[];
  positionSide?: PositionSide;
  positionStrategyLabel?: string;
  entryPrice?: number;
  stopLossPrice?: number;
  stopKind?: 'initial' | 'breakeven' | 'trail';
  trailActivatePrice?: number | null;
  takeProfitPrice?: number;
  supportZoneLow?: number | null;
  supportZoneHigh?: number | null;
  breakevenLocked?: boolean;
  smcZoneLow?: number | null;
  smcZoneHigh?: number | null;
  smcSweepLow?: number | null;
  smcBias?: 'bullish' | 'bearish' | 'neutral';
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const chart = createChart(containerRef.current, {
      layout: {
        background: { type: ColorType.Solid, color: '#0c1017' },
        textColor: '#7f8ea3',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 10,
      },
      grid: {
        vertLines: { color: '#131b28' },
        horzLines: { color: '#131b28' },
      },
      crosshair: {
        vertLine: { color: 'rgba(148, 163, 184, 0.3)', labelBackgroundColor: '#1b2638' },
        horzLine: { color: 'rgba(148, 163, 184, 0.3)', labelBackgroundColor: '#1b2638' },
      },
      rightPriceScale: {
        borderColor: '#1b2434',
      },
      timeScale: {
        borderColor: '#1b2434',
        timeVisible: true,
        secondsVisible: false,
      },
      width: containerRef.current.clientWidth,
      height: 270,
    });

    const deduped = new Map<number, Candle>();
    for (const c of candles) {
      deduped.set(c.time, c);
    }
    const sorted = Array.from(deduped.values())
      .sort((a, b) => a.time - b.time)
      .map((c) => ({
        time: c.time as Time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }));

    const latestClose = sorted[sorted.length - 1]?.close ?? entryPrice ?? stopLossPrice ?? 0;
    const precision = pricePrecision(latestClose);
    const minMove = Number((10 ** -precision).toFixed(precision));

    const series = chart.addCandlestickSeries({
      upColor: '#10b981',
      downColor: '#ef4444',
      borderVisible: false,
      wickUpColor: '#10b981',
      wickDownColor: '#ef4444',
      priceFormat: {
        type: 'price',
        precision,
        minMove,
      },
    });

    if (sorted.length > 0) {
      series.setData(sorted);
      if (supportZoneHigh && supportZoneLow) {
        series.createPriceLine({
          price: supportZoneHigh,
          color: 'rgba(245, 158, 11, 0.55)',
          lineWidth: 1,
          lineStyle: 3,
          axisLabelVisible: false,
          title: '支撐上緣',
        });
        series.createPriceLine({
          price: supportZoneLow,
          color: 'rgba(245, 158, 11, 0.55)',
          lineWidth: 1,
          lineStyle: 3,
          axisLabelVisible: true,
          title: '支撐區',
        });
      }
      if (smcZoneLow && smcZoneHigh) {
        series.createPriceLine({
          price: smcZoneHigh,
          color: 'rgba(167, 139, 250, 0.7)',
          lineWidth: 1,
          lineStyle: 3,
          axisLabelVisible: false,
          title: 'FVG/OB',
        });
        series.createPriceLine({
          price: smcZoneLow,
          color: 'rgba(167, 139, 250, 0.7)',
          lineWidth: 1,
          lineStyle: 3,
          axisLabelVisible: true,
          title: 'SMC 區',
        });
      }
      if (smcSweepLow) {
        series.createPriceLine({
          price: smcSweepLow,
          color: smcBias === 'bearish' ? 'rgba(244, 63, 94, 0.8)' : 'rgba(244, 114, 182, 0.75)',
          lineWidth: 1,
          lineStyle: 1,
          axisLabelVisible: true,
          title: smcBias === 'bearish' ? 'Sweep High' : smcBias === 'bullish' ? 'Sweep Low' : 'Sweep',
        });
      }
      if (entryPrice) {
        const baseTitle = positionSide ? `${positionSide} ENTRY` : 'ENTRY';
        series.createPriceLine({
          price: entryPrice,
          color: positionSide === 'SHORT' ? '#fb7185' : '#38bdf8',
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: positionStrategyLabel ? `${baseTitle} · ${positionStrategyLabel}` : baseTitle,
        });
      }
      if (stopLossPrice) {
        series.createPriceLine({
          price: stopLossPrice,
          color: stopKind === 'trail' ? '#10b981' : breakevenLocked ? '#a78bfa' : '#ef4444',
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: stopKind === 'trail' ? 'TRAIL' : breakevenLocked ? 'BE LOCK' : 'SL',
        });
      }
      if (trailActivatePrice && stopKind !== 'trail') {
        series.createPriceLine({
          price: trailActivatePrice,
          color: '#10b981',
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: 'TRAIL 啟動',
        });
      }
      if (
        takeProfitPrice &&
        (!trailActivatePrice ||
          (entryPrice && Math.abs(takeProfitPrice - entryPrice) / entryPrice <= 0.35))
      ) {
        series.createPriceLine({
          price: takeProfitPrice,
          color: '#10b981',
          lineWidth: 1,
          lineStyle: 3,
          axisLabelVisible: true,
          title: 'TP',
        });
      }
      chart.timeScale().fitContent();
    }

    const ro = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [candles, positionSide, positionStrategyLabel, entryPrice, stopLossPrice, stopKind, trailActivatePrice, takeProfitPrice, supportZoneLow, supportZoneHigh, breakevenLocked, smcZoneLow, smcZoneHigh, smcSweepLow, smcBias]);

  return <div ref={containerRef} className="candle-chart-host" />;
}

export function Sparkline({ points, positive }: { points: number[]; positive: boolean }) {
  const gradId = useId();
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const w = 68;
  const h = 22;
  const coords = points.map((p, i) => {
    const x = (i / (points.length - 1)) * w;
    const y = h - ((p - min) / span) * (h - 5) - 2.5;
    return { x, y };
  });
  const linePoints = coords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
  const areaPoints = `0,${h} ${linePoints} ${w},${h}`;
  const strokeColor = positive ? '#10b981' : '#ef4444';

  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ display: 'block' }}>
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={strokeColor} stopOpacity="0.28" />
          <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon fill={`url(#${gradId})`} points={areaPoints} />
      <polyline fill="none" stroke={strokeColor} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" points={linePoints} />
    </svg>
  );
}
