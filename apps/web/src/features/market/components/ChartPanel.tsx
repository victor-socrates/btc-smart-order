import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActionType,
  DomPosition,
  LineType,
  PolygonType,
  dispose,
  init,
  registerIndicator,
  type Chart,
  type Indicator,
  type IndicatorFigure,
} from 'klinecharts';
import type { Candle, Timeframe } from '@/types/market';
import {
  createChartStyles,
  createPalette,
  type ColorMode,
  type Palette,
  type Theme,
} from '@/features/market/lib/chartTheme';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import { tdSequential } from '@/features/market/lib/td';
import { timeframeMs } from '@/features/market/lib/timeframes';

/** 回测成交标记：三角箭头 = 开仓，方块 = 平仓，虚线连接同一笔交易的持有区间 */
export interface ChartMarker {
  id: string;
  side: 'long' | 'short';
  entryTs: number;
  entryPrice: number;
  exitTs: number;
  exitPrice: number;
  pnl: number;
}

interface Props {
  candles: Candle[];
  config: IndicatorConfig;
  theme: Theme;
  colorMode: ColorMode;
  timeframe: Timeframe;
  dataVersion: number;
  /** 回测成交标记，只有策略页会传 */
  markers?: ChartMarker[];
  /** 标记主色（按策略区分），默认与策略 A 同色 */
  markerColor?: string;
}

interface LegendItem {
  label: string;
  value: string;
  color: string;
}

interface LegendLine {
  title: string;
  items: LegendItem[];
}

interface OhlcLegend {
  time: string;
  open: string;
  high: string;
  low: string;
  close: string;
  change: string;
  amplitude: string;
  fromLast: string;
  color: string;
}

interface LegendBlock {
  paneId: string;
  top: number;
  ohlc?: OhlcLegend;
  lines: LegendLine[];
}

interface AxisTagState {
  priceTop: number;
  volumeTop: number;
  axisWidth: number;
}

const SUB_PANES = [
  'pane_rsi',
  'pane_macd',
  'pane_kdj',
  'pane_vol',
  'pane_mavol',
  'pane_td',
] as const;

/**
 * TD 是自定义指标：klinecharts 要求先按名字注册模板，createIndicator 才找得到。
 * 模板只负责「算什么、画哪几条线」，颜色由每个实例的 styles 覆盖（跟随主题）。
 */
const TD_FIGURES = [
  { key: 'buySetup', title: '买入结构: ', type: 'line' },
  { key: 'sellSetup', title: '卖出结构: ', type: 'line' },
  { key: 'buyCountdown', title: '买入计数: ', type: 'line' },
  { key: 'sellCountdown', title: '卖出计数: ', type: 'line' },
];

registerIndicator({
  name: 'TD',
  shortName: 'TD',
  figures: TD_FIGURES,
  calc: (dataList) => {
    const series = tdSequential(dataList);
    return dataList.map((_, index) => ({
      buySetup: series.buySetup[index],
      // 卖出方向压到零轴下方，和买入结构对称
      sellSetup: series.sellSetup[index] ? -series.sellSetup[index] : 0,
      buyCountdown: series.buyCountdown[index],
      sellCountdown: series.sellCountdown[index]
        ? -series.sellCountdown[index]
        : 0,
    }));
  },
});

/**
 * MAVOL：成交量均线，只画均线不画柱，用来和带柱子的 VOLUME 区分。
 * 均线周期来自 calcParams，figures 随之重建。
 */
registerIndicator({
  name: 'MAVOL',
  shortName: 'MAVOL',
  calcParams: [5, 10],
  figures: [
    { key: 'ma1', title: 'MA5: ', type: 'line' },
    { key: 'ma2', title: 'MA10: ', type: 'line' },
  ],
  regenerateFigures: (calcParams) =>
    calcParams.map((period, index) => ({
      key: `ma${index + 1}`,
      title: `MA${period}: `,
      type: 'line',
    })),
  calc: (dataList, indicator) => {
    const periods = indicator.calcParams as number[];
    const sums = periods.map(() => 0);
    return dataList.map((bar, index) => {
      const row: Record<string, number> = {};
      periods.forEach((period, position) => {
        sums[position] += bar.volume ?? 0;
        if (index >= period) {
          sums[position] -= dataList[index - period].volume ?? 0;
        }
        if (index >= period - 1) {
          row[`ma${position + 1}`] = sums[position] / period;
        }
      });
      return row;
    });
  },
});
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const pad = (value: number) => String(value).padStart(2, '0');
const fixed1 = (value: number) => value.toFixed(1);
const fixed2 = (value: number) => value.toFixed(2);

/** 指标线样式：1.5px 实线 */
const lineStyle = (color: string) => ({
  color,
  size: 1.5,
  style: LineType.Solid,
  smooth: false,
  dashedValue: [2, 2],
});

/** 指标柱样式 */
const barStyle = (upColor: string, downColor: string, noChangeColor: string) => ({
  upColor,
  downColor,
  noChangeColor,
  style: PolygonType.StrokeFill,
  borderStyle: LineType.Solid,
  borderSize: 0,
  borderDashedValue: [],
});

function legendTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${WEEKDAYS[date.getDay()]} ${date.getFullYear()}-${pad(
    date.getMonth() + 1,
  )}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 读取 klinecharts 内部指标结果，保证图例数值与画线完全一致 */
function readIndicator(
  chart: Chart,
  paneId: string,
  name: string,
  index: number,
): { figures: { key: string; title: string }[]; row: Record<string, number> } | null {
  const found = chart.getIndicatorByPaneId(paneId, name);
  if (!found) return null;
  const indicator = (
    found instanceof Map
      ? (found.get(name) ?? [...found.values()][0])
      : (found as Indicator)
  ) as Indicator | null;
  if (!indicator) return null;
  const row = indicator.result?.[index] as Record<string, number> | undefined;
  if (!row) return null;
  return { figures: indicator.figures as { key: string; title: string }[], row };
}

/**
 * MACD 柱：值由 klinecharts 内置 MACD 计算（(DIF-DEA)×2，国内习惯）。
 * 默认 bar 宽度只有单根槽位的 25% 且相邻柱留大缝，这里改为占槽位约 70% 的实心柱：
 * 默认 500 根（槽位约 2.7px）时柱宽 2px，缩放后按比例变宽，始终贴近相邻柱。
 * 高度至少 1px，数值接近 0 也照常绘制，不会出现断档。
 */
function macdBarFigure(palette: Palette): IndicatorFigure<Record<string, number>> {
  return {
    key: 'macd',
    title: 'MACD: ',
    type: 'bar',
    baseValue: 0,
    attrs: ({ coordinate, barSpace, yAxis }) => {
      const valueY = coordinate.current.macd;
      const baseY = yAxis.convertToPixel(0);
      if (typeof valueY !== 'number' || typeof baseY !== 'number') return {};

      const width = Math.max(1, Math.round(barSpace.bar * 0.7));
      return {
        x: coordinate.current.x - width / 2,
        y: Math.min(valueY, baseY),
        width,
        height: Math.max(1, Math.abs(baseY - valueY)),
      };
    },
    styles: (data) => {
      const value = data.current.indicatorData?.macd ?? 0;
      const color = value >= 0 ? palette.up : palette.down;
      return {
        style: PolygonType.Fill,
        color,
        borderColor: color,
        borderSize: 0,
      };
    },
  };
}

function applyIndicators(chart: Chart, config: IndicatorConfig, palette: Palette) {
  ['MA', 'EMA', 'BOLL'].forEach((name) =>
    chart.removeIndicator('candle_pane', name),
  );

  if (config.ma.enabled) {
    chart.createIndicator(
      {
        name: 'MA',
        calcParams: config.ma.periods,
        precision: 1,
        styles: {
          lines: config.ma.periods.map((_, i) =>
            lineStyle(palette.ma[i % palette.ma.length]),
          ),
        },
      },
      false,
      { id: 'candle_pane' },
    );
  }
  if (config.ema.enabled) {
    chart.createIndicator(
      {
        name: 'EMA',
        calcParams: config.ema.periods,
        precision: 1,
        styles: {
          lines: config.ema.periods.map((_, i) =>
            lineStyle(palette.ema[i % palette.ema.length]),
          ),
        },
      },
      false,
      { id: 'candle_pane' },
    );
  }
  if (config.boll.enabled) {
    chart.createIndicator(
      {
        name: 'BOLL',
        calcParams: [config.boll.period, config.boll.mult],
        precision: 1,
        styles: { lines: palette.boll.map((color) => lineStyle(color)) },
      },
      false,
      { id: 'candle_pane' },
    );
  }

  SUB_PANES.forEach((paneId) => chart.removeIndicator(paneId));

  if (config.rsi.enabled) {
    chart.createIndicator(
      {
        name: 'RSI',
        calcParams: config.rsi.periods,
        precision: 2,
        styles: {
          lines: config.rsi.periods.map((_, i) =>
            lineStyle(palette.rsi[i % palette.rsi.length]),
          ),
        },
      },
      false,
      { id: 'pane_rsi', height: 120, minHeight: 56 },
    );
  }
  if (config.macd.enabled) {
    chart.createIndicator(
      {
        name: 'MACD',
        calcParams: [config.macd.fast, config.macd.slow, config.macd.signal],
        precision: 2,
        figures: [
          { key: 'dif', title: 'DIF: ', type: 'line' },
          { key: 'dea', title: 'DEA: ', type: 'line' },
          macdBarFigure(palette),
        ],
        styles: {
          lines: palette.macd.map((color) => lineStyle(color)),
        },
      },
      false,
      { id: 'pane_macd', height: 146, minHeight: 60 },
    );
  }
  if (config.kdj.enabled) {
    chart.createIndicator(
      {
        name: 'KDJ',
        calcParams: [config.kdj.n, config.kdj.k, config.kdj.d],
        precision: 2,
        styles: {
          lines: palette.kdj.map((color) => lineStyle(color)),
        },
      },
      false,
      { id: 'pane_kdj', height: 120, minHeight: 56 },
    );
  }
  if (config.volume.enabled) {
    chart.createIndicator(
      {
        name: 'VOL',
        calcParams: config.volume.maPeriods,
        precision: 2,
        styles: {
          lines: palette.vol.map((color) => lineStyle(color)),
          bars: [barStyle(palette.upVol, palette.downVol, palette.axisText)],
        },
      },
      false,
      { id: 'pane_vol', height: 146, minHeight: 44 },
    );
  }
  if (config.mavol.enabled) {
    chart.createIndicator(
      {
        name: 'MAVOL',
        calcParams: config.mavol.periods,
        precision: 2,
        styles: { lines: palette.vol.map((color) => lineStyle(color)) },
      },
      false,
      { id: 'pane_mavol', height: 110, minHeight: 44 },
    );
  }
  if (config.td.enabled) {
    // 结构与计数都画成线：实线=结构 9，虚线=计数 13
    chart.createIndicator(
      {
        name: 'TD',
        precision: 0,
        styles: {
          lines: palette.td.map((color, index) => ({
            ...lineStyle(color),
            size: 1,
            style: index > 1 ? LineType.Dashed : LineType.Solid,
          })),
        },
      },
      false,
      { id: 'pane_td', height: 110, minHeight: 52 },
    );
  }
}

export function ChartPanel({
  candles,
  config,
  theme,
  colorMode,
  timeframe,
  dataVersion,
  markers,
  markerColor = '#f0a020',
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const markerCanvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<Chart | null>(null);
  const appliedVersionRef = useRef(-1);
  const barCountRef = useRef(0);
  const candlesRef = useRef(candles);
  candlesRef.current = candles;

  const markersRef = useRef<ChartMarker[]>(markers ?? []);
  const markerColorRef = useRef(markerColor);
  markersRef.current = markers ?? [];
  markerColorRef.current = markerColor;

  const [paneTops, setPaneTops] = useState<Record<string, number>>({});
  const [axisTag, setAxisTag] = useState<AxisTagState | null>(null);
  const [macdZero, setMacdZero] = useState<number | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [countdown, setCountdown] = useState('--:--');

  const palette = useMemo(() => createPalette(theme, colorMode), [theme, colorMode]);
  const configKey = JSON.stringify(config);
  const paletteKey = `${theme}-${colorMode}`;

  const configRef = useRef(config);
  const paletteRef = useRef(palette);
  configRef.current = config;
  paletteRef.current = palette;

  /** 按 3.35:1 动态分配主图与副图高度，副图多时保证主图仍占 45% 以上 */
  const applyPaneHeights = useCallback(() => {
    const chart = chartRef.current;
    const shell = containerRef.current;
    if (!chart || !shell) return;
    const ids = SUB_PANES.filter((paneId) => chart.getDom(paneId));
    if (!ids.length) return;
    const usable = shell.clientHeight - 22 - ids.length;
    const perPane = Math.max(56, Math.round(usable / (3.35 + ids.length)));
    // 主图至少留 45%，副图数量多时按上限压缩，避免主图被压扁
    const limit = Math.max(56, Math.floor((usable * 0.55) / ids.length));
    const height = Math.min(perPane, limit);
    ids.forEach((paneId) =>
      chart.setPaneOptions({ id: paneId, height, minHeight: 48 }),
    );
  }, []);

  const fitBars = useCallback((count: number) => {
    const chart = chartRef.current;
    if (!chart || !count) return;
    const width = chart.getSize()?.width ?? containerRef.current?.clientWidth ?? 0;
    if (!width) return;
    chart.setBarSpace(Math.max(1.2, (width - 60) / count));
    chart.scrollToRealTime(0);
  }, []);

  /** 同步副图位置与右侧轴标签的像素坐标 */
  const syncOverlay = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const tops: Record<string, number> = {};
    ['candle_pane', ...SUB_PANES].forEach((paneId) => {
      const element = chart.getDom(paneId);
      tops[paneId] = element ? element.offsetTop : 0;
    });
    setPaneTops(tops);

    // MACD 零轴：副图坐标系里 value=0 的像素位置，随缩放/切周期重算
    if (chart.getDom('pane_macd')) {
      const zeroCoord = chart.convertToPixel(
        { value: 0 },
        { paneId: 'pane_macd', absolute: true },
      ) as { y?: number };
      setMacdZero(typeof zeroCoord?.y === 'number' ? zeroCoord.y : null);
    } else {
      setMacdZero(null);
    }

    const list = candlesRef.current;
    const last = list[list.length - 1];
    if (!last) {
      setAxisTag(null);
      return;
    }
    const axisWidth = chart.getSize('candle_pane', DomPosition.YAxis)?.width ?? 60;
    const priceCoord = chart.convertToPixel(
      { value: last.close },
      { paneId: 'candle_pane', absolute: true },
    ) as { y?: number };
    const volumeCoord = chart.convertToPixel(
      { value: last.volume },
      { paneId: 'pane_vol', absolute: true },
    ) as { y?: number };
    if (typeof priceCoord?.y !== 'number') {
      setAxisTag(null);
      return;
    }
    setAxisTag({
      priceTop: priceCoord.y,
      volumeTop: typeof volumeCoord?.y === 'number' ? volumeCoord.y : -100,
      axisWidth,
    });
  }, []);

  /** 把回测成交画到覆盖层：开仓三角 + 平仓方块 + 持有区间虚线，坐标全部取自图表 */
  const drawMarkers = useCallback(() => {
    const chart = chartRef.current;
    const canvas = markerCanvasRef.current;
    const shell = containerRef.current;
    if (!chart || !canvas || !shell) return;

    const width = shell.clientWidth;
    const height = shell.clientHeight;
    if (!width || !height) return;

    const ratio = window.devicePixelRatio || 1;
    if (
      canvas.width !== Math.round(width * ratio) ||
      canvas.height !== Math.round(height * ratio)
    ) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const list = markersRef.current;
    if (!list.length) return;

    const project = (timestamp: number, value: number) =>
      chart.convertToPixel(
        { timestamp, value },
        { paneId: 'candle_pane', absolute: true },
      ) as { x?: number; y?: number } | null;

    const labelColor = paletteRef.current.axisText;
    const color = markerColorRef.current;

    ctx.font = '10px -apple-system, "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    let lastEntryX = Number.NEGATIVE_INFINITY;
    let lastExitX = Number.NEGATIVE_INFINITY;

    list.forEach((marker) => {
      const entry = project(marker.entryTs, marker.entryPrice);
      const exit = project(marker.exitTs, marker.exitPrice);
      if (!entry || !exit) return;
      if (
        typeof entry.x !== 'number' ||
        typeof entry.y !== 'number' ||
        typeof exit.x !== 'number' ||
        typeof exit.y !== 'number'
      )
        return;
      // 完全滚出可视区的交易直接跳过
      if (
        (entry.x < -40 && exit.x < -40) ||
        (entry.x > width + 40 && exit.x > width + 40)
      )
        return;

      // 持有区间：同色虚线
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(entry.x, entry.y);
      ctx.lineTo(exit.x, exit.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;

      // 开仓：开多向下、开空向上的三角箭头
      const direction = marker.side === 'long' ? 1 : -1;
      const tip = entry.y + direction * 7;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(entry.x, tip);
      ctx.lineTo(entry.x - 3.5, tip + direction * 6);
      ctx.lineTo(entry.x + 3.5, tip + direction * 6);
      ctx.closePath();
      ctx.fill();
      if (Math.abs(entry.x - lastEntryX) >= 30) {
        ctx.fillStyle = labelColor;
        ctx.fillText(marker.side === 'long' ? '开多' : '开空', entry.x, tip + direction * 15);
        lastEntryX = entry.x;
      }

      // 平仓：方块，绿=盈利 / 红=亏损
      ctx.fillStyle = marker.pnl >= 0 ? '#26a380' : '#cf3e3e';
      ctx.fillRect(exit.x - 2.5, exit.y - 2.5, 5, 5);
      if (Math.abs(exit.x - lastExitX) >= 30) {
        ctx.fillStyle = labelColor;
        ctx.fillText('平', exit.x, exit.y - 10);
        lastExitX = exit.x;
      }
    });
  }, []);

  // 初始化图表
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    const chart = init(element, {
      locale: 'zh-CN',
      timezone: 'Asia/Shanghai',
      thousandsSeparator: '',
      styles: createChartStyles(theme, colorMode),
    });
    if (!chart) return;

    chartRef.current = chart;
    chart.setPriceVolumePrecision(1, 2);
    applyIndicators(chart, configRef.current, paletteRef.current);
    applyPaneHeights();

    const onCrosshair = (param?: { kLineData?: unknown; dataIndex?: number }) => {
      setHoverIndex(
        param?.kLineData && typeof param.dataIndex === 'number'
          ? param.dataIndex
          : null,
      );
    };
    chart.subscribeAction(ActionType.OnCrosshairChange, onCrosshair);

    const reposition = () => syncOverlay();
    chart.subscribeAction(ActionType.OnZoom, reposition);
    chart.subscribeAction(ActionType.OnScroll, reposition);
    chart.subscribeAction(ActionType.OnVisibleRangeChange, reposition);
    chart.subscribeAction(ActionType.OnPaneDrag, reposition);

    const observer = new ResizeObserver(() => {
      chart.resize();
      if (barCountRef.current) fitBars(barCountRef.current);
      applyPaneHeights();
      syncOverlay();
      setRevision((value) => value + 1);
    });
    observer.observe(element);

    syncOverlay();

    return () => {
      observer.disconnect();
      chart.unsubscribeAction(ActionType.OnCrosshairChange);
      dispose(element);
      chartRef.current = null;
      appliedVersionRef.current = -1;
      barCountRef.current = 0;
    };
  }, []);

  // 指标参数 / 开关变化：保留缩放位置，只重建指标
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    applyIndicators(chart, config, palette);
    applyPaneHeights();
    syncOverlay();
    setRevision((value) => value + 1);
  }, [configKey]);

  // 主题 / 涨跌配色切换
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setStyles(createChartStyles(theme, colorMode));
    applyIndicators(chart, configRef.current, palette);
    applyPaneHeights();
    setRevision((value) => value + 1);
  }, [paletteKey]);

  // 全量数据（切周期 / 刷新）
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !candles.length) return;
    if (appliedVersionRef.current === dataVersion) return;
    chart.applyNewData(candles);
    appliedVersionRef.current = dataVersion;
    barCountRef.current = candles.length;
    fitBars(candles.length);
    syncOverlay();
    setRevision((value) => value + 1);
  }, [dataVersion]);

  // 增量更新最后一根未收盘 K 线
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !candles.length) return;
    if (appliedVersionRef.current !== dataVersion) return;
    chart.updateData(candles[candles.length - 1]);
    syncOverlay();
  }, [candles, dataVersion]);

  // 成交标记：缩放、滚动、换周期、换策略后按图表坐标重绘
  useEffect(() => {
    const handle = requestAnimationFrame(() => drawMarkers());
    return () => cancelAnimationFrame(handle);
  }, [drawMarkers, revision, dataVersion, markers, markerColor]);

  // 收盘倒计时
  useEffect(() => {
    const tick = () => {
      const list = candlesRef.current;
      const last = list[list.length - 1];
      if (!last) return;
      const remain = Math.max(
        0,
        Math.floor(
          (last.timestamp + timeframeMs(timeframe) - Date.now()) / 1000,
        ),
      );
      const hours = Math.floor(remain / 3600);
      const minutes = Math.floor((remain % 3600) / 60);
      const seconds = remain % 60;
      setCountdown(
        hours > 0
          ? `${hours}:${pad(minutes)}:${pad(seconds)}`
          : `${pad(minutes)}:${pad(seconds)}`,
      );
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [timeframe]);

  const activeIndex = hoverIndex ?? candles.length - 1;

  const legendBlocks = useMemo<LegendBlock[]>(() => {
    const chart = chartRef.current;
    const candle = candles[activeIndex];
    if (!chart || !candle) return [];

    const prev = candles[activeIndex - 1];
    const reference = prev?.close ?? candle.open;
    const changePct = reference ? ((candle.close - reference) / reference) * 100 : 0;
    const changeAbs = candle.close - reference;
    const amplitude = reference ? ((candle.high - candle.low) / reference) * 100 : 0;
    const lastPrice = candles[candles.length - 1]?.close ?? candle.close;
    const fromLastPct = lastPrice ? ((candle.close - lastPrice) / lastPrice) * 100 : 0;
    const fromLastAbs = candle.close - lastPrice;
    const color = candle.close >= candle.open ? palette.up : palette.down;
    const signed = (value: number, digits = 2) =>
      `${value >= 0 ? '+' : ''}${value.toFixed(digits)}`;

    const blocks: LegendBlock[] = [
      {
        paneId: 'candle_pane',
        top: paneTops.candle_pane ?? 0,
        ohlc: {
          time: legendTime(candle.timestamp),
          open: fixed1(candle.open),
          high: fixed1(candle.high),
          low: fixed1(candle.low),
          close: fixed1(candle.close),
          change: `${signed(changePct)}%(${signed(changeAbs, 1)})`,
          amplitude: `${amplitude.toFixed(2)}%`,
          fromLast: `${signed(fromLastPct)}%(${signed(fromLastAbs, 1)})`,
          color,
        },
        lines: [],
      },
    ];

    const pushOverlay = (
      name: string,
      colors: string[],
      params: number[],
      digits: number,
    ) => {
      const data = readIndicator(chart, 'candle_pane', name, activeIndex);
      if (!data) return;
      const items: LegendItem[] = data.figures.map((figure, index) => ({
        label: `${name}(${params[index] ?? index + 1})`,
        value: digits === 1 ? fixed1(data.row[figure.key]) : fixed2(data.row[figure.key]),
        color: colors[index % colors.length],
      }));
      blocks[0].lines.push({ title: `${name}(${params.join(',')})`, items });
    };

    if (config.ma.enabled) pushOverlay('MA', palette.ma, config.ma.periods, 1);
    if (config.ema.enabled) pushOverlay('EMA', palette.ema, config.ema.periods, 1);
    if (config.boll.enabled) {
      const data = readIndicator(chart, 'candle_pane', 'BOLL', activeIndex);
      if (data) {
        const labels = ['BOLL上', 'BOLL中', 'BOLL下'];
        blocks[0].lines.push({
          title: `BOLL(${config.boll.period},${config.boll.mult})`,
          items: data.figures.map((figure, index) => ({
            label: labels[index] ?? figure.title.replace(/:\s*$/, ''),
            value: fixed1(data.row[figure.key]),
            color: palette.boll[index % palette.boll.length],
          })),
        });
      }
    }

    const pushSubPane = (
      paneId: string,
      name: string,
      colors: string[],
      title: string,
      digits: number,
    ) => {
      const data = readIndicator(chart, paneId, name, activeIndex);
      if (!data) return;
      blocks.push({
        paneId,
        top: paneTops[paneId] ?? 0,
        lines: [
          {
            title,
            items: data.figures.map((figure, index) => {
              const value = data.row[figure.key];
              let color = colors[index % colors.length];
              if (name === 'MACD' && figure.key === 'macd') {
                color = value >= 0 ? palette.up : palette.down;
              }
              if (name === 'VOL' && figure.key === 'volume') color = palette.axisText;
              return {
                label: figure.title.replace(/:\s*$/, ''),
                value:
                  digits === 0
                    ? String(Math.round(value))
                    : digits === 4
                      ? value.toFixed(4)
                      : digits === 1
                        ? fixed1(value)
                        : fixed2(value),
                color,
              };
            }),
          },
        ],
      });
    };

    if (config.rsi.enabled) {
      pushSubPane('pane_rsi', 'RSI', palette.rsi, `RSI(${config.rsi.periods.join(',')})`, 2);
    }
    if (config.macd.enabled) {
      pushSubPane(
        'pane_macd',
        'MACD',
        palette.macd,
        `MACD(${config.macd.fast},${config.macd.slow},${config.macd.signal})`,
        2,
      );
    }
    if (config.kdj.enabled) {
      pushSubPane(
        'pane_kdj',
        'KDJ',
        palette.kdj,
        `KDJ(${config.kdj.n},${config.kdj.k},${config.kdj.d})`,
        2,
      );
    }
    if (config.volume.enabled) {
      pushSubPane(
        'pane_vol',
        'VOL',
        palette.vol,
        `Volume(${config.volume.maPeriods.join(',')})`,
        2,
      );
    }
    if (config.td.enabled) {
      pushSubPane('pane_td', 'TD', palette.td, 'TD(9,13)', 0);
    }
    if (config.mavol.enabled) {
      pushSubPane(
        'pane_mavol',
        'MAVOL',
        palette.vol,
        `MAVOL(${config.mavol.periods.join(',')})`,
        2,
      );
    }

    // 副图按 pane 的实际纵向位置排序，保证图例贴在各副图左上角
    blocks.sort((a, b) => a.top - b.top);
    return blocks;
  }, [candles, activeIndex, configKey, paletteKey, paneTops, revision]);

  const last = candles[candles.length - 1];
  const priceColor = last
    ? last.close >= last.open
      ? palette.up
      : palette.down
    : palette.axisText;

  // 水印贴主图左下角
  const mainPaneBottom = Object.entries(paneTops)
    .filter(([paneId]) => paneId !== 'candle_pane')
    .reduce<number | null>((min, [, top]) => (min === null || top < min ? top : min), null);

  return (
    <div className="chart-shell">
      <div className="chart" ref={containerRef} />
      <canvas className="marker-layer" ref={markerCanvasRef} />

      {legendBlocks.map((block) => (
        <div className="legend" key={block.paneId} style={{ top: block.top + 4 }}>
          {block.ohlc ? (
            <div className="legend-line">
              <span className="legend-symbol">BTC/USDT 永续</span>
              <span className="legend-time">{block.ohlc.time}</span>
              <span className="legend-pair">
                开<b style={{ color: block.ohlc.color }}>{block.ohlc.open}</b>
                高<b style={{ color: block.ohlc.color }}>{block.ohlc.high}</b>
                低<b style={{ color: block.ohlc.color }}>{block.ohlc.low}</b>
                收<b style={{ color: block.ohlc.color }}>{block.ohlc.close}</b>
              </span>
              <span className="legend-pair">
                涨幅<b style={{ color: block.ohlc.color }}>{block.ohlc.change}</b>
                振幅<b>{block.ohlc.amplitude}</b>
                距实时价<b style={{ color: block.ohlc.color }}>{block.ohlc.fromLast}</b>
              </span>
            </div>
          ) : null}

          {block.lines.map((line) => (
            <div className="legend-line" key={line.title}>
              <span className="legend-title">{line.title}</span>
              {line.items.map((item) => (
                <span className="legend-pair" key={item.label}>
                  {item.label}
                  <b style={{ color: item.color }}>{item.value}</b>
                </span>
              ))}
            </div>
          ))}
        </div>
      ))}

      {macdZero !== null ? (
        <div className="macd-zero" style={{ top: macdZero }} />
      ) : null}

      {axisTag && last ? (
        <div className="axis-tag" style={{ top: axisTag.priceTop }}>
          <span
            className="axis-tag-countdown"
            style={{ color: priceColor, background: `${priceColor}1f` }}
          >
            {countdown}
          </span>
          <span
            className="axis-tag-price"
            style={{ width: axisTag.axisWidth, background: priceColor }}
          >
            {fixed1(last.close)}
          </span>
        </div>
      ) : null}

      {axisTag && last && axisTag.volumeTop > 0 ? (
        <div className="axis-tag" style={{ top: axisTag.volumeTop }}>
          <span className="axis-tag-volume" style={{ width: axisTag.axisWidth }}>
            {fixed2(last.volume)}
          </span>
        </div>
      ) : null}

      <div
        className="chart-watermark"
        style={{ top: Math.max(24, (mainPaneBottom ?? 400) - 62) }}
      >
        BTC
      </div>
    </div>
  );
}
