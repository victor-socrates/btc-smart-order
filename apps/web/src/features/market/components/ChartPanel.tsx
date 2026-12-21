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
import { fixed, fixedSigned } from '@/features/market/lib/format';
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
  /** 开仓依据（含当时数值），hover 卡片里逐条展示 */
  notes?: string[];
  /** 平仓原因 */
  reason?: 'tp' | 'sl' | 'timeout';
  /** 该笔收益率（%） */
  pnlPct?: number;
}

/** 智能撑压线：画在主图上的水平虚线，强度决定线与文字的透明度 */
export interface ChartPriceLine {
  price: number;
  kind: 'support' | 'resistance';
  label: string;
  strength: number;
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
  /** 主图撑压线，只有情绪页会传 */
  priceLines?: ChartPriceLine[];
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

/** 覆盖层上可 hover 的标记热区 */
interface MarkerHit {
  x: number;
  y: number;
  radius: number;
  marker: ChartMarker;
  kind: 'entry' | 'exit';
}

interface MarkerHover {
  marker: ChartMarker;
  kind: 'entry' | 'exit';
  /** 相对图表容器的鼠标位置 */
  x: number;
  y: number;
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
 * 主图绘图区固定 400px（不含图例与时间轴）。
 * 副图各自固定高度、1px 分隔线、22px 时间轴，容器总高度由这些相加得出；
 * 页面放不下时整体滚动，不压缩主图。
 */
const MAIN_PANE_HEIGHT = 400;
const X_AXIS_HEIGHT = 22;
const PANE_SEPARATOR_HEIGHT = 1;

const SUB_PANE_HEIGHTS: Record<(typeof SUB_PANES)[number], number> = {
  pane_rsi: 120,
  pane_macd: 146,
  pane_kdj: 120,
  pane_vol: 146,
  pane_mavol: 110,
  pane_td: 110,
};

/** 首屏默认展示的 K 线根数：数据仍保留 1000 根，左侧可拖出更早的部分 */
const DEFAULT_VISIBLE_BARS = 300;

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

const REASON_TEXT = { tp: '止盈', sl: '止损', timeout: '超时' } as const;

const pad = (value: number) => String(value).padStart(2, '0');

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
  if (!Number.isFinite(date.getTime())) return '--';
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
): {
  figures: { key: string; title: string }[];
  /** klinecharts 的指标结果只保证行存在，具体字段可能还没算出来（如均线前几根） */
  row: Record<string, number | undefined>;
} | null {
  const found = chart.getIndicatorByPaneId(paneId, name);
  if (!found) return null;
  const indicator = (
    found instanceof Map
      ? (found.get(name) ?? [...found.values()][0])
      : (found as Indicator)
  ) as Indicator | null;
  if (!indicator) return null;
  const row = indicator.result?.[index] as
    | Record<string, number | undefined>
    | undefined;
  if (!row) return null;
  return { figures: indicator.figures as { key: string; title: string }[], row };
}

/**
 * MACD 柱：值由 klinecharts 内置 MACD 计算（(DIF-DEA)×2，国内习惯）。
 * 默认 bar 宽度只有单根槽位的 25% 且相邻柱留大缝，这里改为占槽位约 70% 的实心柱：
 * 默认 1000 根（槽位约 1.2px）时柱宽 1px，缩放后按比例变宽，始终贴近相邻柱。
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
      // 主图叠加必须 isStack=true：klinecharts 在 false 时会清空该 pane 的已有指标，
      // MA / EMA / BOLL 同时开启时只会剩下最后创建的那个
      true,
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
      true,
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
      true,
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
      { id: 'pane_rsi', height: SUB_PANE_HEIGHTS.pane_rsi, minHeight: 56 },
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
      { id: 'pane_macd', height: SUB_PANE_HEIGHTS.pane_macd, minHeight: 60 },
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
      { id: 'pane_kdj', height: SUB_PANE_HEIGHTS.pane_kdj, minHeight: 56 },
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
      { id: 'pane_vol', height: SUB_PANE_HEIGHTS.pane_vol, minHeight: 44 },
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
      { id: 'pane_mavol', height: SUB_PANE_HEIGHTS.pane_mavol, minHeight: 44 },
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
      { id: 'pane_td', height: SUB_PANE_HEIGHTS.pane_td, minHeight: 52 },
    );
  }
}

/** 图例图标：与画布上的成交标记一一对应（实心三角=开仓，空心方块+箭头=平仓） */
function MarkerLegendIcon({
  kind,
  side,
}: {
  kind: 'open' | 'close';
  side: 'long' | 'short';
}) {
  const color = side === 'long' ? '#2fbd8f' : '#e2504f';
  if (kind === 'open') {
    return (
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
        {side === 'long' ? (
          <polygon
            points="7,1 13,12 1,12"
            fill={color}
            stroke="#ffffff"
            strokeWidth="1"
          />
        ) : (
          <polygon
            points="1,2 13,2 7,13"
            fill={color}
            stroke="#ffffff"
            strokeWidth="1"
          />
        )}
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
      <rect
        x="1.5"
        y="1.5"
        width="11"
        height="11"
        fill="#0b0e14"
        stroke={color}
        strokeWidth="2"
      />
      {side === 'long' ? (
        <>
          <path d="M7 3.4 L7 7.4" stroke={color} strokeWidth="1.6" />
          <path d="M7 10.6 L4.4 7.4 L9.6 7.4 Z" fill={color} />
        </>
      ) : (
        <>
          <path d="M7 10.6 L7 6.6" stroke={color} strokeWidth="1.6" />
          <path d="M7 3.4 L4.4 6.6 L9.6 6.6 Z" fill={color} />
        </>
      )}
    </svg>
  );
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
  priceLines,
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

  const priceLinesRef = useRef<ChartPriceLine[]>(priceLines ?? []);
  priceLinesRef.current = priceLines ?? [];

  const [paneTops, setPaneTops] = useState<Record<string, number>>({});
  const [axisTag, setAxisTag] = useState<AxisTagState | null>(null);
  const [macdZero, setMacdZero] = useState<number | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [countdown, setCountdown] = useState('--:--');
  const [markerHover, setMarkerHover] = useState<MarkerHover | null>(null);
  /** 覆盖层热区：随每次重绘重建 */
  const hitsRef = useRef<MarkerHit[]>([]);
  const drawFrameRef = useRef(0);
  /** 最近一次鼠标位置（相对图表容器），重绘后用它重新判定 hover */
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const hideTimerRef = useRef(0);
  const shellRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  /** 图表容器总高度 = 400 主图 + 各副图 + 分隔线 + 时间轴 */
  const [shellHeight, setShellHeight] = useState<number | null>(null);

  const palette = useMemo(() => createPalette(theme, colorMode), [theme, colorMode]);
  const configKey = JSON.stringify(config);
  const paletteKey = `${theme}-${colorMode}`;

  const configRef = useRef(config);
  const paletteRef = useRef(palette);
  configRef.current = config;
  paletteRef.current = palette;

  /**
   * 主图固定 400px，副图用各自固定高度；容器高度随副图数量变化。
   * klinecharts 的分配公式是「容器 - 时间轴 - 分隔线 - 副图高度」，所以把总高度精确补齐。
   */
  const applyPaneHeights = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const ids = SUB_PANES.filter((paneId) => chart.getDom(paneId));
    let total =
      MAIN_PANE_HEIGHT +
      X_AXIS_HEIGHT +
      ids.length * PANE_SEPARATOR_HEIGHT;

    ids.forEach((paneId) => {
      const height = SUB_PANE_HEIGHTS[paneId];
      chart.setPaneOptions({ id: paneId, height, minHeight: 48 });
      total += height;
    });

    setShellHeight(total);
  }, []);

  const fitBars = useCallback((count: number) => {
    const chart = chartRef.current;
    if (!chart || !count) return;
    const width = chart.getSize()?.width ?? containerRef.current?.clientWidth ?? 0;
    if (!width) return;
    // 数据保留完整 1000 根（指标需要预热窗口），首屏只展示最近 300 根；
    // 通过槽位宽度控制可视根数，向左拖拽即可看到更早的数据。
    const visible = Math.min(count, DEFAULT_VISIBLE_BARS);
    chart.setBarSpace(Math.max(1.2, (width - 60) / visible));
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

  /**
   * 把回测成交画到覆盖层：开仓三角 + 平仓方框 + 持有区间虚线。
   * 坐标每次都按 klinecharts 当前可视区间实时换算，因此拖动、缩放、切周期后都贴在同一根 K 线上。
   */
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
    const lines = priceLinesRef.current;
    // 每次重绘重建 hover 热区，跟随图表位置一起更新
    hitsRef.current = [];
    if (!list.length && !lines.length) return;

    // 主图绘图区：标记不能越过右侧价格轴，也不能跑出主图
    const axisWidth = chart.getSize('candle_pane', DomPosition.YAxis)?.width ?? 60;
    const plotRight = Math.max(0, width - axisWidth - 1);
    const candleDom = chart.getDom('candle_pane');
    const paneTop = candleDom?.offsetTop ?? 0;
    const paneBottom = paneTop + (candleDom?.clientHeight ?? MAIN_PANE_HEIGHT);

    const project = (timestamp: number, value: number) =>
      chart.convertToPixel(
        { timestamp, value },
        { paneId: 'candle_pane', absolute: true },
      ) as { x?: number; y?: number } | null;

    const labelColor = paletteRef.current.axisText;
    const color = markerColorRef.current;
    /** 价格落在主图可视价格区间内才画 */
    const inPane = (y: number) => y >= paneTop + 6 && y <= paneBottom - 6;

    // 可视时间区间：成交时间超出可视范围就整笔跳过，
    // 否则 klinecharts 会把坐标裁到边界，在最左/最右堆出一竖排图标
    const data = candlesRef.current;
    const range = chart.getVisibleRange();
    const fromIndex = Math.max(0, Math.min(range.realFrom, data.length - 1));
    const toIndex = Math.max(0, Math.min(range.realTo, data.length - 1));
    const fromTs = data[fromIndex]?.timestamp ?? Number.NEGATIVE_INFINITY;
    const toTs = data[toIndex]?.timestamp ?? Number.POSITIVE_INFINITY;
    const timeVisible = (ts: number) => ts >= fromTs && ts <= toTs;

    ctx.font = '11px -apple-system, "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    let lastEntryX = Number.NEGATIVE_INFINITY;

    /** 开仓：实心三角，开多向上（绿）/ 开空向下（红） */
    const drawOpen = (x: number, y: number, long: boolean) => {
      const fill = long ? '#2fbd8f' : '#e2504f';
      const dir = long ? -1 : 1;
      const half = 7;
      const tipY = y + dir * 13;
      const baseY = tipY - dir * 11;
      ctx.beginPath();
      ctx.moveTo(x, tipY);
      ctx.lineTo(x - half, baseY);
      ctx.lineTo(x + half, baseY);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.globalAlpha = 0.95;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(255,255,255,0.92)';
      ctx.stroke();
      return { tipY, baseY };
    };

    /** 平仓：空心方块 + 方向箭头，平多向下（绿）/ 平空向上（红） */
    const drawClose = (x: number, y: number, long: boolean) => {
      const stroke = long ? '#2fbd8f' : '#e2504f';
      const size = 13;
      ctx.beginPath();
      ctx.rect(x - size / 2, y - size / 2, size, size);
      ctx.fillStyle = 'rgba(9,12,18,0.9)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = stroke;
      ctx.stroke();

      // 平多 = 卖出平多（向下），平空 = 买入平空（向上）
      const dir = long ? 1 : -1;
      const arm = 3.2;
      ctx.beginPath();
      ctx.moveTo(x, y - dir * arm);
      ctx.lineTo(x, y + dir * arm);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = stroke;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(x, y + dir * (arm + 2.4));
      ctx.lineTo(x - 2.8, y + dir * arm);
      ctx.lineTo(x + 2.8, y + dir * arm);
      ctx.closePath();
      ctx.fillStyle = stroke;
      ctx.fill();
    };

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, paneTop, plotRight, Math.max(0, paneBottom - paneTop));
    ctx.clip();

    list.forEach((marker) => {
      const entryInTime = timeVisible(marker.entryTs);
      const exitInTime = timeVisible(marker.exitTs);
      if (!entryInTime && !exitInTime) return;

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

      const entryY = entry.y;
      const exitY = exit.y;
      const showEntry =
        entryInTime && entry.x >= 0 && entry.x <= plotRight && inPane(entryY);
      const showExit =
        exitInTime && exit.x >= 0 && exit.x <= plotRight && inPane(exitY);
      if (!showEntry && !showExit) return;

      const long = marker.side === 'long';

      // 持有区间：同色虚线（超出主图的部分由 clip 裁掉）
      if (entryInTime && exitInTime && inPane(entryY) && inPane(exitY)) {
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.5;
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(entry.x, entryY);
        ctx.lineTo(exit.x, exitY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }

      if (showEntry) {
        const { baseY } = drawOpen(entry.x, entryY, long);
        if (Math.abs(entry.x - lastEntryX) >= 46) {
          ctx.fillStyle = labelColor;
          ctx.fillText(long ? '开多' : '开空', entry.x, baseY + (long ? 11 : -11));
          lastEntryX = entry.x;
        }
        hitsRef.current.push({
          x: entry.x,
          y: entryY + (long ? -7 : 7),
          radius: 16,
          marker,
          kind: 'entry',
        });
      }

      if (showExit) {
        drawClose(exit.x, exitY, long);
        hitsRef.current.push({
          x: exit.x,
          y: exitY,
          radius: 13,
          marker,
          kind: 'exit',
        });
      }
    });

    ctx.restore();

    // 智能撑压线：横向虚线 + 右端强度标注，支撑/压力跟随涨跌配色
    if (lines.length) {
      const paletteNow = paletteRef.current;

      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';

      lines.forEach((line) => {
        const coord = chart.convertToPixel(
          { value: line.price },
          { paneId: 'candle_pane', absolute: true },
        ) as { y?: number } | null;
        if (typeof coord?.y !== 'number') return;
        if (coord.y < paneTop + 2 || coord.y > paneBottom - 2) return;

        const lineColor =
          line.kind === 'support' ? paletteNow.up : paletteNow.down;
        const alpha = 0.32 + (Math.max(0, Math.min(100, line.strength)) / 100) * 0.5;

        ctx.strokeStyle = lineColor;
        ctx.globalAlpha = alpha;
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1 + line.strength / 140;
        ctx.beginPath();
        ctx.moveTo(0, coord.y);
        ctx.lineTo(plotRight, coord.y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;

        const text = `${line.kind === 'support' ? '支撑' : '压力'} ${line.label} · ${line.strength}`;
        ctx.fillStyle = lineColor;
        ctx.fillText(
          text,
          Math.max(4, plotRight - ctx.measureText(text).width - 4),
          coord.y - 3,
        );
      });
    }
  }, []);

  /** 悬停卡片延迟隐藏：给用户留出把鼠标移到卡片上的时间 */
  const cancelHide = useCallback(() => {
    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = 0;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    cancelHide();
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = 0;
      setMarkerHover(null);
    }, 200);
  }, [cancelHide]);

  /**
   * 命中判定：命中标记就显示卡片；指针在卡片上则保持；
   * 都没有时延迟 200ms 再隐藏，避免重绘/十字光标移动导致闪断。
   */
  const updateHover = useCallback(
    (px: number, py: number) => {
      let found: MarkerHit | null = null;
      let best = Number.POSITIVE_INFINITY;
      for (const hit of hitsRef.current) {
        const distance = Math.hypot(px - hit.x, py - hit.y);
        if (distance <= hit.radius && distance < best) {
          best = distance;
          found = hit;
        }
      }

      if (found) {
        cancelHide();
        setMarkerHover({
          marker: found.marker,
          kind: found.kind,
          x: px,
          y: py,
        });
        return;
      }

      // 指针落在卡片自身上：保持显示
      const card = cardRef.current;
      const shell = shellRef.current;
      if (card && shell) {
        const cardRect = card.getBoundingClientRect();
        const shellRect = shell.getBoundingClientRect();
        const inside =
          px >= cardRect.left - shellRect.left &&
          px <= cardRect.right - shellRect.left &&
          py >= cardRect.top - shellRect.top &&
          py <= cardRect.bottom - shellRect.top;
        if (inside) {
          cancelHide();
          return;
        }
      }

      scheduleHide();
    },
    [cancelHide, scheduleHide],
  );

  /** 重绘后热区位置变了：按最后的鼠标位置重新判定，保证卡片对应正确的那笔成交 */
  const refreshHover = useCallback(() => {
    const pointer = pointerRef.current;
    if (!pointer) return;
    updateHover(pointer.x, pointer.y);
  }, [updateHover]);

  /** 拖动/缩放会连续触发，用 rAF 合并成每帧一次重绘 */
  const scheduleDraw = useCallback(() => {
    if (drawFrameRef.current) return;
    drawFrameRef.current = requestAnimationFrame(() => {
      drawFrameRef.current = 0;
      drawMarkers();
      refreshHover();
    });
  }, [drawMarkers, refreshHover]);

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

    const reposition = () => {
      syncOverlay();
      // 可视区间变化后按新坐标重绘标记；hover 由 refreshHover 重新对位，不直接清空
      scheduleDraw();
    };
    chart.subscribeAction(ActionType.OnZoom, reposition);
    chart.subscribeAction(ActionType.OnScroll, reposition);
    chart.subscribeAction(ActionType.OnVisibleRangeChange, reposition);
    chart.subscribeAction(ActionType.OnPaneDrag, reposition);

    /** hover 命中测试：热区由 drawMarkers 每次重绘时写入，监听挂在外壳上以便移入卡片时不断开 */
    const shell = shellRef.current ?? element;
    const onPointerMove = (event: MouseEvent) => {
      const rect = shell.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      pointerRef.current = { x: px, y: py };
      updateHover(px, py);
    };
    const onPointerLeave = () => {
      pointerRef.current = null;
      scheduleHide();
    };
    shell.addEventListener('mousemove', onPointerMove);
    shell.addEventListener('mouseleave', onPointerLeave);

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
      shell.removeEventListener('mousemove', onPointerMove);
      shell.removeEventListener('mouseleave', onPointerLeave);
      if (drawFrameRef.current) cancelAnimationFrame(drawFrameRef.current);
      drawFrameRef.current = 0;
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = 0;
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
    const handle = requestAnimationFrame(() => {
      drawMarkers();
      refreshHover();
    });
    return () => cancelAnimationFrame(handle);
  }, [drawMarkers, refreshHover, revision, dataVersion, markers, markerColor, priceLines]);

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

    const blocks: LegendBlock[] = [
      {
        paneId: 'candle_pane',
        top: paneTops.candle_pane ?? 0,
        ohlc: {
          time: legendTime(candle.timestamp),
          open: fixed(candle.open, 1),
          high: fixed(candle.high, 1),
          low: fixed(candle.low, 1),
          close: fixed(candle.close, 1),
          change: `${fixedSigned(changePct, 2)}%(${fixedSigned(changeAbs, 1)})`,
          amplitude: `${fixed(amplitude, 2)}%`,
          fromLast: `${fixedSigned(fromLastPct, 2)}%(${fixedSigned(fromLastAbs, 1)})`,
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
        value: fixed(data.row[figure.key], digits),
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
            value: fixed(data.row[figure.key], 1),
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
                color = (value ?? 0) >= 0 ? palette.up : palette.down;
              }
              if (name === 'VOL' && figure.key === 'volume') color = palette.axisText;
              return {
                label: figure.title.replace(/:\s*$/, ''),
                value: fixed(value, digits),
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

  // hover 卡片：避开十字光标（向右下偏移），靠近边缘时翻转到另一侧
  const tipWidth = 272;
  const tipLeft = markerHover
    ? (() => {
        const shellWidth = containerRef.current?.clientWidth ?? 0;
        const shellHeight = containerRef.current?.clientHeight ?? 0;
        const right = markerHover.x + 18;
        const left =
          right + tipWidth > shellWidth
            ? Math.max(6, markerHover.x - tipWidth - 18)
            : right;
        const top = Math.max(6, Math.min(markerHover.y + 16, shellHeight - 176));
        return { left, top };
      })()
    : { left: 0, top: 0 };

  return (
    <div
      className="chart-shell"
      ref={shellRef}
      style={shellHeight ? { height: shellHeight } : undefined}
    >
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
            {fixed(last.close, 1)}
          </span>
        </div>
      ) : null}

      {axisTag && last && axisTag.volumeTop > 0 ? (
        <div className="axis-tag" style={{ top: axisTag.volumeTop }}>
          <span className="axis-tag-volume" style={{ width: axisTag.axisWidth }}>
            {fixed(last.volume, 2)}
          </span>
        </div>
      ) : null}

      <div
        className="chart-watermark"
        style={{ top: Math.max(24, (mainPaneBottom ?? 400) - 62) }}
      >
        BTC
      </div>

      {markers && markers.length ? (
        <div
          className="marker-legend"
          style={{ top: (paneTops.candle_pane ?? 0) + MAIN_PANE_HEIGHT - 28 }}
        >
          <span className="marker-legend-title">成交标记</span>
          <span className="marker-legend-item">
            <MarkerLegendIcon kind="open" side="long" />
            开多（买入开多）
          </span>
          <span className="marker-legend-item">
            <MarkerLegendIcon kind="close" side="long" />
            平多（卖出平多）
          </span>
          <span className="marker-legend-item">
            <MarkerLegendIcon kind="open" side="short" />
            开空（卖出开空）
          </span>
          <span className="marker-legend-item">
            <MarkerLegendIcon kind="close" side="short" />
            平空（买入平空）
          </span>
        </div>
      ) : null}

      {markerHover ? (
        <div
          className="marker-tip"
          ref={cardRef}
          style={{ left: tipLeft.left, top: tipLeft.top, width: tipWidth }}
        >
          <div className="marker-tip-head">
            <span
              className={`marker-tip-side ${
                markerHover.marker.side
              } ${markerHover.kind}`}
            >
              {markerHover.kind === 'entry'
                ? markerHover.marker.side === 'long'
                  ? '开多'
                  : '开空'
                : markerHover.marker.side === 'long'
                  ? '平多'
                  : '平空'}
            </span>
            <span className="marker-tip-title">
              {markerHover.kind === 'entry' ? '开仓依据' : '平仓结算'}
            </span>
            <span
              className={`marker-tip-pnl ${markerHover.marker.pnl >= 0 ? 'up' : 'down'}`}
            >
              {fixedSigned(markerHover.marker.pnl, 2)}
              {typeof markerHover.marker.pnlPct === 'number'
                ? `（${fixedSigned(markerHover.marker.pnlPct, 2)}%）`
                : ''}
            </span>
          </div>

          <div className="marker-tip-row">
            <span>{markerHover.marker.side === 'long' ? '开多' : '开空'}</span>
            <b>{legendTime(markerHover.marker.entryTs)}</b>
            <em>{fixed(markerHover.marker.entryPrice, 1)}</em>
          </div>
          <div className="marker-tip-row">
            <span>{markerHover.marker.side === 'long' ? '平多' : '平空'}</span>
            <b>{legendTime(markerHover.marker.exitTs)}</b>
            <em>{fixed(markerHover.marker.exitPrice, 1)}</em>
          </div>
          {markerHover.marker.reason ? (
            <div className="marker-tip-row">
              <span>平仓原因</span>
              <b>{REASON_TEXT[markerHover.marker.reason]}</b>
              <em>
                {markerHover.marker.pnl >= 0 ? '盈利' : '亏损'}{' '}
                {fixedSigned(markerHover.marker.pnl, 2)}
              </em>
            </div>
          ) : null}

          {markerHover.marker.notes?.length ? (
            <ul className="marker-tip-notes">
              {markerHover.marker.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : (
            <p className="marker-tip-empty">该笔成交没有记录开仓依据</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
