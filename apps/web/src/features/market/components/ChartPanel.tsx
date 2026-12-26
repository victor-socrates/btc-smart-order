import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { LoaderCircle } from 'lucide-react';
import {
  ActionType,
  DomPosition,
  LineType,
  PolygonType,
  dispose,
  init,
  registerIndicator,
  type Axis,
  type Bounding,
  type Chart,
  type Indicator,
  type IndicatorFigure,
} from 'klinecharts';
import type { Candle, Timeframe } from '@/types/market';
import { fetchCandles, fetchCandlesBefore } from '@/api/market';
import type { RegimeEvidence } from '@/types/backtest';
import {
  createChartStyles,
  createPalette,
  emaLineColorFor,
  type ColorMode,
  type Palette,
  type Theme,
} from '@/features/market/lib/chartTheme';
import { fixed, fixedSigned } from '@/features/market/lib/format';
import type { TradeFocusRequest } from '@/features/market/hooks/useTradeFocus';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import { buildHtfEmaLookup } from '@/features/market/lib/htfEma';
import { tdSequential } from '@/features/market/lib/td';
import { adxSeries } from '@/features/market/lib/adx';
import { cciSeries } from '@/features/market/lib/cci';
import { obvSeries } from '@/features/market/lib/obv';
import {
  atrSeries,
  donchianSeries,
  envelopeSeries,
  keltnerSeries,
  parabolicSarSeries,
} from '@/features/market/lib/channels';
import { alligatorSeries, ichimokuSeries } from '@/features/market/lib/shape';
import { volumeProfileSeries } from '@/features/market/lib/vpvr';
import { getTimeframeSpec, timeframeMs } from '@/features/market/lib/timeframes';

/** 开仓订单阶梯的一档：初始订单 / 加仓单 #k */
export interface ChartOrderLevel {
  label: string;
  price: number;
  /** 该档在本轮是否已触发成交（未触发档位画得更淡） */
  filled?: boolean;
}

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
  /** 开仓那根 K 线的市场状态（震荡市 / 趋势市，仅 BOLL 带宽分位） */
  market?: RegimeEvidence | null;
  /** 平仓原因 */
  reason?:
    | 'tp'
    | 'sl'
    | 'timeout'
    | 'reverse'
    | 'liquidation'
    | 'stop'
    | 'trail'
    | 'circuit';
  /** 自定义平仓原因文案（如「趋势反转反手」「突破止损」），未提供时按 reason 映射 */
  reasonLabel?: string;
  /** 该笔开仓最终以硬止损离场：在开仓点额外画「止」徽标与标签，便于回看哪些开仓被硬止损 */
  entryHardStop?: boolean;
  /** 该笔收益率（%） */
  pnlPct?: number;
  /** 当前未平仓位：只画开仓标记与持有虚线，不画平仓方块 */
  open?: boolean;
  /** 开仓订单阶梯（合约马丁）：hover 开仓标记时绘制水平虚线与价格标签 */
  orderLadder?: ChartOrderLevel[];
  /** 合约马丁：该轮实际持仓层数 / 当前选择的最大层数 / 加仓次数 */
  layers?: number;
  maxLayers?: number;
  addCount?: number;
}

/** 策略信号单根 K 线标记：趋势市 / 趋势反转 / 突破信号，只标在对应 K 线高低点外侧 */
export interface ChartSignalMarker {
  id: string;
  ts: number;
  side: 'long' | 'short';
  label: string;
  note: string;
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
  dataVersion: number | string;
  /** 回测成交标记，只有策略页会传 */
  markers?: ChartMarker[];
  /** 策略信号 K 线标记（趋势反转 / 趋势市 / 突破信号），只有策略页会传 */
  signalMarkers?: ChartSignalMarker[];
  /** 标记主色（按策略区分），默认与策略 A 同色 */
  markerColor?: string;
  /** 主图撑压线，只有情绪页会传 */
  priceLines?: ChartPriceLine[];
  /** 十字光标所在 K 线的开盘时间，用于和盈亏净值曲线做纵向联动 */
  onCrosshair?: (ts: number | null) => void;
  /** 逐笔盈亏净值（初始点 100,000 + 每次平仓一个点），画成 K 线下方的盈亏净值副图 */
  equity?: { ts: number; balance: number }[];
  /** 跟随容器高度铺满：主图与副图各占一半，不出现整页滚动（首页用） */
  fitHeight?: boolean;
  /** 滑到最左端时请求更早的历史 K 线（策略页分页） */
  onLoadOlder?: () => void;
  /** 是否正在加载更早的历史 K 线 */
  loadingOlder?: boolean;
  /** 是否还有更早的历史可加载 */
  hasOlder?: boolean;
  /** 点击成交明细后发起的定位请求：把对应时间滚动到图表水平正中央 */
  focusRequest?: TradeFocusRequest | null;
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
type MarkerHit =
  | {
      kind: 'entry' | 'exit';
      x: number;
      y: number;
      radius: number;
      marker: ChartMarker;
    }
  | {
      kind: 'signal';
      x: number;
      y: number;
      radius: number;
      signal: ChartSignalMarker;
    };

type MarkerHover =
  | {
      kind: 'entry' | 'exit';
      marker: ChartMarker;
      /** 相对图表容器的鼠标位置 */
      x: number;
      y: number;
    }
  | {
      kind: 'signal';
      signal: ChartSignalMarker;
      x: number;
      y: number;
    };

const SUB_PANES = [
  'pane_rsi',
  'pane_macd',
  'pane_kdj',
  'pane_cci',
  'pane_adx',
  'pane_atr',
  'pane_vol',
  'pane_mavol',
  'pane_obv',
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
  pane_cci: 120,
  pane_adx: 120,
  pane_atr: 120,
  pane_vol: 146,
  pane_mavol: 110,
  pane_obv: 110,
  pane_td: 110,
};

/** KDJ / RSI 的 0–100 值域只留少量上下留白，参考线才落在 AiCoin 的位置上 */
const SUB_PANE_GAPS: Partial<Record<(typeof SUB_PANES)[number], { top: number; bottom: number }>> = {
  pane_rsi: { top: 0.05, bottom: 0.05 },
  pane_kdj: { top: 0.05, bottom: 0.05 },
};

/** 首屏默认展示的 K 线根数：数据仍保留 1600 根，左侧可拖出更早的部分 */
const DEFAULT_VISIBLE_BARS = 300;

/** 盈亏净值副图：固定贴在所有副图最下方，与 K 线共用时间轴 */
const EQUITY_PANE_ID = 'pane_equity';
const EQUITY_PANE_HEIGHT = 110;
const EQUITY_COLOR = '#7c8cff';

/** 按指标配置列出会创建的副图，顺序与 applyIndicators 保持一致 */
function enabledSubPanes(config: IndicatorConfig): (typeof SUB_PANES)[number][] {
  return SUB_PANES.filter((paneId) => {
    switch (paneId) {
      case 'pane_rsi':
        return config.rsi.enabled;
      case 'pane_macd':
        return config.macd.enabled;
      case 'pane_kdj':
        return config.kdj.enabled;
      case 'pane_cci':
        return config.cci.enabled;
      case 'pane_adx':
        return config.adx.enabled;
      case 'pane_atr':
        return config.atr.enabled;
      case 'pane_vol':
        return config.volume.enabled;
      case 'pane_mavol':
        return config.mavol.enabled;
      case 'pane_obv':
        return config.obv.enabled;
      case 'pane_td':
        return config.td.enabled;
      default:
        return false;
    }
  });
}

/**
 * 容器总高度 = 主图 + 各副图 + 分隔线 + 时间轴。
 * 首次渲染就按配置算出高度，避免图表在 0 高度容器里初始化（klinecharts 在
 * 0 高度下会把副图压成 0 / minHeight，Canvas 缓冲区也会停在错误尺寸）。
 */
function computeShellHeight(config: IndicatorConfig, hasEquity: boolean): number {
  const panes = enabledSubPanes(config);
  let total = MAIN_PANE_HEIGHT + X_AXIS_HEIGHT + (panes.length + (hasEquity ? 1 : 0)) * PANE_SEPARATOR_HEIGHT;
  panes.forEach((paneId) => {
    total += SUB_PANE_HEIGHTS[paneId];
  });
  if (hasEquity) total += EQUITY_PANE_HEIGHT;
  return total;
}

/**
 * 盈亏净值序列按时间戳对齐到每根 K 线（阶梯式：只有成交那一根才跳变）。
 * 指标模板的 calc 是全局注册的，只能通过这个模块级缓存读取当前策略的序列。
 */
let equityLookup: Map<number, number> | null = null;

registerIndicator({
  name: 'EQUITY',
  shortName: '盈亏净值',
  precision: 2,
  figures: [{ key: 'equity', title: '盈亏净值: ', type: 'line' }],
  calc: (dataList: { timestamp: number }[]) =>
    dataList.map((item) => ({
      equity: equityLookup?.get(item.timestamp) ?? null,
    })),
} as Parameters<typeof registerIndicator>[0]);

/**
 * 跨周期 EMA：按当前周期 K 线时间戳读取另一张大周期上算好的 EMA 值
 * （对齐逻辑见 lib/htfEma.ts，非重绘：只用大周期已收盘 K 线的值）。
 */
let htfEmaLookup: Map<number, number> | null = null;

registerIndicator({
  name: 'HTF_EMA',
  shortName: '跨周期EMA',
  precision: 1,
  figures: [{ key: 'htfEma', title: '跨周期EMA: ', type: 'line' }],
  calc: (dataList: { timestamp: number }[]) =>
    dataList.map((item) => ({
      htfEma: htfEmaLookup?.get(item.timestamp) ?? null,
    })),
} as Parameters<typeof registerIndicator>[0]);

/** 逐笔盈亏净值按时间摊到每根 K 线：两次成交之间保持水平，成交那根跳变 */
function buildEquityLookup(
  points: { ts: number; balance: number }[] | undefined,
  candles: { timestamp: number }[],
): Map<number, number> | null {
  if (!points?.length || !candles.length) return null;
  const sorted = [...points].sort((a, b) => a.ts - b.ts);
  const firstTs = sorted[0].ts;
  const lookup = new Map<number, number>();
  let cursor = 0;
  let current: number | null = null;
  for (const candle of candles) {
    // 早于盈亏净值序列起点的 K 线（包括回测区间之前的历史分页）不伪造盈亏净值
    if (candle.timestamp < firstTs) continue;
    while (cursor < sorted.length && sorted[cursor].ts <= candle.timestamp) {
      current = sorted[cursor].balance;
      cursor += 1;
    }
    if (current !== null) lookup.set(candle.timestamp, current);
  }
  return lookup.size ? lookup : null;
}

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
/**
 * OBV：能量潮，算法与后端同源（lib/obv.ts）。
 * 收盘涨加当根成交量、跌减当根成交量、持平不变，首根为 0，逐根累加、无平滑。
 */
registerIndicator({
  name: 'OBV',
  shortName: 'OBV',
  precision: 0,
  figures: [{ key: 'obv', title: 'OBV: ', type: 'line' }],
  calc: (dataList) => {
    const series = obvSeries(dataList);
    return dataList.map((_, index) => ({ obv: series[index] }));
  },
});

/**
 * ADX：自定义指标模板，算法与后端回测同源（lib/adx.ts）。
 * 只输出 ADX 一条线，由实例 styles 跟随后端主题色。
 */
registerIndicator({
  name: 'ADX',
  shortName: 'ADX',
  calcParams: [14],
  figures: [{ key: 'adx', title: 'ADX: ', type: 'line' }],
  calc: (dataList, indicator) => {
    const period = Number(indicator.calcParams[0]) || 14;
    const series = adxSeries(dataList, period);
    return dataList.map((_, index) => ({ adx: series[index] }));
  },
});

/**
 * ATR：自定义指标模板，算法与后端回测同源（lib/channels.ts 的 atrSeries）。
 * 副图只画 ATR 一条线，用于观察波动幅度与给止损止盈换算距离。
 */
registerIndicator({
  name: 'ATR',
  shortName: 'ATR',
  calcParams: [14],
  figures: [{ key: 'atr', title: 'ATR: ', type: 'line' }],
  calc: (dataList, indicator) => {
    const period = Number(indicator.calcParams[0]) || 14;
    const series = atrSeries(dataList, period);
    return dataList.map((_, index) => ({ atr: series[index] }));
  },
});

/**
 * CCI：自定义指标模板，算法与后端回测同源（lib/cci.ts）。
 * 典型价相对 20 期均线的偏离，用平均绝对偏差归一化；输出无固定边界。
 */
registerIndicator({
  name: 'CCI',
  shortName: 'CCI',
  calcParams: [20],
  figures: [{ key: 'cci', title: 'CCI: ', type: 'line' }],
  calc: (dataList, indicator) => {
    const period = Number(indicator.calcParams[0]) || 20;
    const series = cciSeries(dataList, period);
    return dataList.map((_, index) => ({ cci: series[index] }));
  },
});

/**
 * DC 唐奇安：最近 N 根最高/最低价通道，算法与后端回测同源（lib/channels.ts）。
 * 上下轨对称同色，由实例 styles 跟随主题色。
 */
registerIndicator({
  name: 'DC',
  shortName: 'DC',
  calcParams: [20],
  figures: [
    { key: 'upper', title: '上轨: ', type: 'line' },
    { key: 'lower', title: '下轨: ', type: 'line' },
  ],
  calc: (dataList, indicator) => {
    const period = Number(indicator.calcParams[0]) || 20;
    const series = donchianSeries(dataList, period);
    return dataList.map((_, index) => ({
      upper: series.upper[index],
      lower: series.lower[index],
    }));
  },
});

/**
 * KC 肯特纳：EMA20 ± 2×ATR(14)，随真实波动自适应伸缩，算法与后端回测同源。
 */
registerIndicator({
  name: 'KC',
  shortName: 'KC',
  calcParams: [20, 14, 2],
  figures: [
    { key: 'upper', title: '上轨: ', type: 'line' },
    { key: 'mid', title: '中轨: ', type: 'line' },
    { key: 'lower', title: '下轨: ', type: 'line' },
  ],
  calc: (dataList, indicator) => {
    const period = Number(indicator.calcParams[0]) || 20;
    const atrPeriod = Number(indicator.calcParams[1]) || 14;
    const mult = Number(indicator.calcParams[2]) || 2;
    const series = keltnerSeries(dataList, period, atrPeriod, mult);
    return dataList.map((_, index) => ({
      upper: series.upper[index],
      mid: series.mid[index],
      lower: series.lower[index],
    }));
  },
});

/**
 * ENE 轨道线：MA20 按固定百分比外扩成上下轨，算法与后端回测同源。
 */
registerIndicator({
  name: 'ENE',
  shortName: 'ENE',
  calcParams: [20, 2],
  figures: [
    { key: 'upper', title: '上轨: ', type: 'line' },
    { key: 'mid', title: '中轨: ', type: 'line' },
    { key: 'lower', title: '下轨: ', type: 'line' },
  ],
  calc: (dataList, indicator) => {
    const period = Number(indicator.calcParams[0]) || 20;
    const pct = Number(indicator.calcParams[1]) || 2;
    const series = envelopeSeries(dataList, period, pct);
    return dataList.map((_, index) => ({
      upper: series.upper[index],
      mid: series.mid[index],
      lower: series.lower[index],
    }));
  },
});

/**
 * SAR 抛物线转向：输出按多空方向拆成两列圆点，
 * 多头点（sarLong）画在价格下方，空头点（sarShort）画在上方，颜色由实例 circles 样式决定。
 */
registerIndicator({
  name: 'SAR',
  shortName: 'SAR',
  calcParams: [0.02, 0.2],
  figures: [
    { key: 'sarLong', title: 'SAR(多): ', type: 'circle' },
    { key: 'sarShort', title: 'SAR(空): ', type: 'circle' },
  ],
  calc: (dataList, indicator) => {
    const step = Number(indicator.calcParams[0]) || 0.02;
    const max = Number(indicator.calcParams[1]) || 0.2;
    const series = parabolicSarSeries(dataList, step, max);
    return dataList.map((_, index) => ({
      sarLong: series.trend[index] === 1 ? series.sar[index] : null,
      sarShort: series.trend[index] === -1 ? series.sar[index] : null,
    }));
  },
});

/**
 * 一目均衡表：转换线(9) / 基准线(26) / 先行带 A / 先行带 B（52，前移 26 根），
 * 算法与后端回测同源（lib/shape.ts）；云层填充由实例的 draw 绘制。
 */
registerIndicator({
  name: 'ICHIMOKU',
  shortName: 'ICHIMOKU',
  calcParams: [9, 26, 52, 26],
  figures: [
    { key: 'tenkan', title: '转换线: ', type: 'line' },
    { key: 'kijun', title: '基准线: ', type: 'line' },
    { key: 'senkouA', title: '先行带A: ', type: 'line' },
    { key: 'senkouB', title: '先行带B: ', type: 'line' },
  ],
  calc: (dataList, indicator) => {
    const tenkanPeriod = Number(indicator.calcParams[0]) || 9;
    const kijunPeriod = Number(indicator.calcParams[1]) || 26;
    const spanPeriod = Number(indicator.calcParams[2]) || 52;
    const shift = Number(indicator.calcParams[3]) || 26;
    const series = ichimokuSeries(
      dataList,
      tenkanPeriod,
      kijunPeriod,
      spanPeriod,
      shift,
    );
    return dataList.map((_, index) => ({
      tenkan: series.tenkan[index],
      kijun: series.kijun[index],
      senkouA: series.senkouA[index],
      senkouB: series.senkouB[index],
    }));
  },
});

/**
 * 鳄鱼线：中位价 SMMA 的颚(13, 前移 8) / 齿(8, 前移 5) / 唇(5, 前移 3)，
 * 算法与后端回测同源（lib/shape.ts）。
 */
registerIndicator({
  name: 'ALLIGATOR',
  shortName: 'ALLIGATOR',
  calcParams: [13, 8, 5, 8, 5, 3],
  figures: [
    { key: 'jaw', title: '颚: ', type: 'line' },
    { key: 'teeth', title: '齿: ', type: 'line' },
    { key: 'lips', title: '唇: ', type: 'line' },
  ],
  calc: (dataList, indicator) => {
    const [jawPeriod, teethPeriod, lipsPeriod, jawShift, teethShift, lipsShift] =
      indicator.calcParams.map((value) => Number(value));
    const series = alligatorSeries(
      dataList,
      jawPeriod || 13,
      teethPeriod || 8,
      lipsPeriod || 5,
      jawShift || 8,
      teethShift || 5,
      lipsShift || 3,
    );
    return dataList.map((_, index) => ({
      jaw: series.jaw[index],
      teeth: series.teeth[index],
      lips: series.lips[index],
    }));
  },
});

interface VpvrRow {
  poc?: number | null;
  vah?: number | null;
  val?: number | null;
  profileLow?: number;
  profileHigh?: number;
  profileVolumes?: number[];
}

/**
 * VPVR 分价成交量分布：96 根窗口 / 24 桶 / 70% 价值区，算法与后端同源（lib/vpvr.ts）。
 * 输出 POC / VAH / VAL 三个价位供图例读取，直方图由实例 draw 自绘（draw 返回 true 跳过默认连线）。
 */
registerIndicator({
  name: 'VPVR',
  shortName: 'VPVR',
  calcParams: [96, 24, 0.7],
  figures: [
    { key: 'poc', title: 'POC: ', type: 'line' },
    { key: 'vah', title: 'VAH: ', type: 'line' },
    { key: 'val', title: 'VAL: ', type: 'line' },
  ],
  calc: (dataList, indicator) => {
    const window = Number(indicator.calcParams[0]) || 96;
    const bins = Number(indicator.calcParams[1]) || 24;
    const coverage = Number(indicator.calcParams[2]) || 0.7;
    const series = volumeProfileSeries(dataList, window, bins, coverage);
    const lastIndex = dataList.length - 1;
    return dataList.map((_, index) => ({
      poc: series.poc[index],
      vah: series.vah[index],
      val: series.val[index],
      ...(index === lastIndex && series.latest
        ? {
            profileLow: series.latest.low,
            profileHigh: series.latest.high,
            profileVolumes: series.latest.volumes,
          }
        : {}),
    }));
  },
});

/**
 * 纵轴守卫：klinecharts 的副图纵轴按可见数据自适应，RSI 只在 20–80 波动时
 * 70 / 30 参考线和中性色带会被挤出画布。这里在副图里叠一个不可见的 0–100
 * 常量指标，把 KDJ / RSI 的纵轴固定在 AiCoin 的 0–100 口径上。
 */
registerIndicator({
  name: 'RANGE_GUARD',
  shortName: 'RANGE_GUARD',
  figures: [
    { key: 'lower', type: 'line' },
    { key: 'upper', type: 'line' },
  ],
  calc: (dataList) => dataList.map(() => ({ lower: 0, upper: 100 })),
});

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const REASON_TEXT = {
  tp: '止盈',
  sl: '止损',
  timeout: '超时',
  reverse: '反手',
  liquidation: '爆仓强平',
  stop: '硬止损',
  trail: '移动止盈',
  circuit: '硬熔断',
} as const;

const pad = (value: number) => String(value).padStart(2, '0');

/** 指标线样式：1.5px 实线 */
const lineStyle = (color: string) => ({
  color,
  size: 1.5,
  style: LineType.Solid,
  smooth: false,
  dashedValue: [2, 2],
});

/** 跨周期 EMA 线样式：1.5px 虚线，和当前周期 EMA 的实线区分开 */
const htfEmaLineStyle = (color: string) => ({
  color,
  size: 1.5,
  style: LineType.Dashed,
  smooth: false,
  dashedValue: [4, 3],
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

/** 圆点样式：SAR 抛物线转向点 */
const circleStyle = (color: string) => ({
  style: PolygonType.Fill,
  color,
  upColor: color,
  downColor: color,
  noChangeColor: color,
  borderStyle: LineType.Solid,
  borderSize: 0,
  borderDashedValue: [],
});

/** AiCoin 的 KDJ 副图：高线 80、中线 50、低线 20，三条都画 */
const KDJ_GUIDES = [80, 50, 20];
/** AiCoin 的 RSI 副图：70 / 30 两条参考线，中间铺中性色带 */
const RSI_GUIDES = [70, 30];
const RSI_BAND: [number, number] = [30, 70];
/** ADX 副图：25 为常见的趋势/震荡分界参考线 */
const ADX_GUIDES = [25];
/** CCI 副图：+100 / 0 / −100 三条参考线（超买 / 均值 / 超卖） */
const CCI_GUIDES = [100, 0, -100];

/** 参考线：1px 长虚线（10 实 10 空），比网格亮一点、比指标线淡，画在指标线之下 */
function drawGuideLines(
  ctx: CanvasRenderingContext2D,
  bounding: Bounding,
  yAxis: Axis,
  values: number[],
  palette: Palette,
) {
  ctx.save();
  ctx.strokeStyle = palette.guide;
  ctx.lineWidth = 1;
  ctx.setLineDash([10, 10]);
  values.forEach((value) => {
    // 副图画布的原点在 pane 顶部，convertToPixel 给的也是 pane 内坐标，
    // 所以纵向范围就是 0–height（bounding.top 是图表绝对坐标，不能用）
    const y = yAxis.convertToPixel(value);
    if (!Number.isFinite(y) || y < 0 || y > bounding.height) return;
    // 0.5 偏移让 1px 线落在像素中心，避免发虚
    const py = Math.round(y) + 0.5;
    ctx.beginPath();
    ctx.moveTo(bounding.left, py);
    ctx.lineTo(bounding.left + bounding.width, py);
    ctx.stroke();
  });
  ctx.restore();
}

/** RSI 分档色带：中性区（30–70）整条铺一层暗紫，超出画布的部分自动裁掉 */
function drawGuideBand(
  ctx: CanvasRenderingContext2D,
  bounding: Bounding,
  yAxis: Axis,
  [from, to]: [number, number],
  color: string,
) {
  const top = yAxis.convertToPixel(to);
  const bottom = yAxis.convertToPixel(from);
  if (!Number.isFinite(top) || !Number.isFinite(bottom)) return;
  const start = Math.max(0, Math.min(top, bottom));
  const end = Math.min(bounding.height, Math.max(top, bottom));
  if (end <= start) return;
  ctx.save();
  ctx.fillStyle = color;
  ctx.fillRect(bounding.left, start, bounding.width, end - start);
  ctx.restore();
}

/**
 * 一目均衡表云层：先行带 A 与 B 之间的区域。
 * 在指标线之前用低透明度填充，A ≥ B 用多头色、A < B 用空头色。
 */
function drawIchimokuCloud(
  ctx: CanvasRenderingContext2D,
  indicator: Indicator,
  visibleRange: { from: number; to: number },
  bounding: Bounding,
  xAxis: Axis,
  yAxis: Axis,
  colors: [string, string],
) {
  const result = indicator.result as
    | { senkouA?: number | null; senkouB?: number | null }[]
    | undefined;
  if (!result?.length) return;
  const from = Math.max(1, Math.ceil(visibleRange.from));
  const to = Math.min(result.length - 1, Math.floor(visibleRange.to));
  const finite = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);

  ctx.save();
  ctx.beginPath();
  ctx.rect(bounding.left, 0, bounding.width, bounding.height);
  ctx.clip();

  let run: { index: number; a: number; b: number }[] = [];
  const flush = () => {
    if (run.length >= 2) {
      const bullish = run[0].a >= run[0].b;
      ctx.beginPath();
      run.forEach((point, position) => {
        const x = xAxis.convertToPixel(point.index);
        const y = yAxis.convertToPixel(point.a);
        if (position === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let position = run.length - 1; position >= 0; position -= 1) {
        const point = run[position];
        ctx.lineTo(
          xAxis.convertToPixel(point.index),
          yAxis.convertToPixel(point.b),
        );
      }
      ctx.closePath();
      ctx.fillStyle = bullish ? colors[0] : colors[1];
      ctx.fill();
    }
    run = [];
  };

  for (let index = from - 1; index <= to; index += 1) {
    const row = result[index];
    const a = row?.senkouA;
    const b = row?.senkouB;
    if (!finite(a) || !finite(b)) {
      flush();
      continue;
    }
    if (run.length && (run[0].a >= run[0].b) !== (a >= b)) flush();
    run.push({ index, a, b });
  }
  flush();
  ctx.restore();
}

/**
 * VPVR 分价成交量分布：主图右侧画横向成交量柱（价值区内高亮、POC 深色、区外淡色），
 * 并用水平虚线标出 POC / VAH / VAL。
 */
function drawVpvr(
  ctx: CanvasRenderingContext2D,
  indicator: Indicator,
  bounding: Bounding,
  yAxis: Axis,
  palette: Palette,
) {
  const result = indicator.result as VpvrRow[] | undefined;
  const latest = result?.[result.length - 1];
  const volumes = latest?.profileVolumes;
  if (
    !volumes?.length ||
    typeof latest?.profileLow !== 'number' ||
    typeof latest?.profileHigh !== 'number'
  ) {
    return;
  }
  const low = latest.profileLow;
  const high = latest.profileHigh;
  const span = high - low;
  if (!(span > 0)) return;
  const bins = volumes.length;
  const left = bounding.left;
  const width = bounding.width;
  const right = left + width;
  const colors = palette.vpvrBars;
  const poc = latest.poc;
  const vah = latest.vah;
  const val = latest.val;
  const finite = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);

  ctx.save();
  ctx.beginPath();
  ctx.rect(left, 0, width, bounding.height);
  ctx.clip();

  // 价值区淡色背景带
  if (finite(vah) && finite(val)) {
    const yTop = yAxis.convertToPixel(vah);
    const yBottom = yAxis.convertToPixel(val);
    if (Number.isFinite(yTop) && Number.isFinite(yBottom)) {
      ctx.save();
      ctx.globalAlpha = 0.2;
      ctx.fillStyle = colors.inArea;
      ctx.fillRect(
        left,
        Math.min(yTop, yBottom),
        width,
        Math.abs(yBottom - yTop),
      );
      ctx.restore();
    }
  }

  // 右侧横向成交量柱
  const profileWidth = Math.min(160, width * 0.16);
  let maxVol = 0;
  let maxBin = 0;
  for (let b = 0; b < bins; b += 1) {
    if (volumes[b] > maxVol) {
      maxVol = volumes[b];
      maxBin = b;
    }
  }
  if (maxVol > 0) {
    for (let b = 0; b < bins; b += 1) {
      const priceLow = low + (span * b) / bins;
      const priceHigh = low + (span * (b + 1)) / bins;
      const yHigh = yAxis.convertToPixel(priceHigh);
      const yLow = yAxis.convertToPixel(priceLow);
      if (!Number.isFinite(yHigh) || !Number.isFinite(yLow)) continue;
      const barHeight = Math.max(1, Math.abs(yLow - yHigh) - 1);
      const barWidth = (volumes[b] / maxVol) * profileWidth;
      const inArea =
        finite(vah) && finite(val) && priceHigh >= val && priceLow <= vah;
      ctx.fillStyle =
        b === maxBin ? colors.poc : inArea ? colors.inArea : colors.outArea;
      ctx.fillRect(right - barWidth - 4, Math.min(yHigh, yLow), barWidth, barHeight);
    }
  }

  // POC / VAH / VAL 水平虚线
  const drawLevel = (
    value: number | null | undefined,
    color: string,
    dash: number[],
    lineWidth: number,
  ) => {
    if (!finite(value)) return;
    const y = yAxis.convertToPixel(value);
    if (!Number.isFinite(y)) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.restore();
  };
  drawLevel(vah, colors.level, [6, 4], 1.2);
  drawLevel(val, colors.level, [6, 4], 1.2);
  drawLevel(poc, palette.vpvr[0], [3, 4], 1.5);

  ctx.restore();
}

/** 在已有指标的副图里叠一个不可见的 0–100 常量指标，用来锁定纵向值域 */
function createRangeGuard(chart: Chart, paneId: string) {
  chart.createIndicator(
    {
      name: 'RANGE_GUARD',
      precision: 2,
      styles: {
        lines: [
          { ...lineStyle('transparent'), size: 0 },
          { ...lineStyle('transparent'), size: 0 },
        ],
      },
    },
    true,
    { id: paneId },
  );
}

/**
 * 副图参考线的右侧刻度标签：与 AiCoin 一致，用刻度灰小字（80.00 / 70.00）。
 * 先把整条刻度底色铺一遍，压掉可能落在同一高度的自动刻度，再写参考线数值，
 * 避免两段文字叠在一起出现残字。
 */
function drawGuideAxisTags(
  ctx: CanvasRenderingContext2D,
  chart: Chart,
  width: number,
  palette: Palette,
) {
  const axisWidth = chart.getSize('candle_pane', DomPosition.YAxis)?.width ?? 60;
  const axisLeft = width - axisWidth;

  ctx.save();
  ctx.font =
    '12px "JetBrains Mono Variable", "Geist Variable", ui-monospace, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  [
    { paneId: 'pane_kdj', values: KDJ_GUIDES },
    { paneId: 'pane_rsi', values: RSI_GUIDES },
    { paneId: 'pane_cci', values: CCI_GUIDES },
    { paneId: 'pane_adx', values: ADX_GUIDES },
  ].forEach(({ paneId, values }) => {
    const dom = chart.getDom(paneId);
    if (!dom) return;
    const top = dom.offsetTop;
    const bottom = top + dom.clientHeight;
    values.forEach((value) => {
      const coord = chart.convertToPixel(
        { value },
        { paneId, absolute: true },
      ) as { y?: number } | null;
      if (typeof coord?.y !== 'number') return;
      if (coord.y < top + 7 || coord.y > bottom - 7) return;

      ctx.fillStyle = palette.chartBg;
      // 13px 底衬：正好盖住同高度的自动刻度字形，又不会啃到上下相邻的刻度
      ctx.fillRect(axisLeft + 1, coord.y - 6.5, axisWidth - 2, 13);
      ctx.fillStyle = palette.axisText;
      ctx.fillText(value.toFixed(2), width - 6, coord.y);
    });
  });

  ctx.restore();
}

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
 * 默认 1600 根时柱宽按槽位自适应，缩放后按比例变宽，始终贴近相邻柱。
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
  ['MA', 'EMA', 'HTF_EMA', 'BOLL', 'DC', 'KC', 'ENE', 'SAR', 'ICHIMOKU', 'ALLIGATOR', 'VPVR'].forEach(
    (name) => chart.removeIndicator('candle_pane', name),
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
          lines: config.ema.periods.map((period, i) =>
            lineStyle(emaLineColorFor(period, i)),
          ),
        },
      },
      true,
      { id: 'candle_pane' },
    );
  }
  if (config.ema.htf?.enabled) {
    chart.createIndicator(
      {
        name: 'HTF_EMA',
        precision: 1,
        styles: { lines: [htfEmaLineStyle(palette.htfEma)] },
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
  if (config.dc.enabled) {
    chart.createIndicator(
      {
        name: 'DC',
        calcParams: [config.dc.period],
        precision: 1,
        styles: { lines: palette.dc.map((color) => lineStyle(color)) },
      },
      true,
      { id: 'candle_pane' },
    );
  }
  if (config.kc.enabled) {
    chart.createIndicator(
      {
        name: 'KC',
        calcParams: [config.kc.period, config.kc.atrPeriod, config.kc.mult],
        precision: 1,
        styles: { lines: palette.kc.map((color) => lineStyle(color)) },
      },
      true,
      { id: 'candle_pane' },
    );
  }
  if (config.ene.enabled) {
    chart.createIndicator(
      {
        name: 'ENE',
        calcParams: [config.ene.period, config.ene.pct],
        precision: 1,
        styles: { lines: palette.ene.map((color) => lineStyle(color)) },
      },
      true,
      { id: 'candle_pane' },
    );
  }
  if (config.sar.enabled) {
    chart.createIndicator(
      {
        name: 'SAR',
        calcParams: [config.sar.step, config.sar.max],
        precision: 1,
        styles: { circles: palette.sar.map((color) => circleStyle(color)) },
      },
      true,
      { id: 'candle_pane' },
    );
  }
  if (config.ichimoku.enabled) {
    chart.createIndicator(
      {
        name: 'ICHIMOKU',
        calcParams: [9, 26, 52, 26],
        precision: 1,
        styles: { lines: palette.ichimoku.map((color) => lineStyle(color)) },
        draw: (params) => {
          drawIchimokuCloud(
            params.ctx,
            params.indicator,
            params.visibleRange,
            params.bounding,
            params.xAxis,
            params.yAxis,
            palette.ichimokuCloud,
          );
          return false;
        },
      },
      true,
      { id: 'candle_pane' },
    );
  }
  if (config.alligator.enabled) {
    chart.createIndicator(
      {
        name: 'ALLIGATOR',
        calcParams: [13, 8, 5, 8, 5, 3],
        precision: 1,
        styles: {
          lines: palette.alligator.map((color) => lineStyle(color)),
        },
      },
      true,
      { id: 'candle_pane' },
    );
  }
  if (config.vpvr.enabled) {
    const vpvrColors = [
      palette.vpvr[0],
      palette.vpvr[1],
      palette.vpvr[1],
    ];
    chart.createIndicator(
      {
        name: 'VPVR',
        calcParams: [96, 24, 0.7],
        precision: 1,
        styles: { lines: vpvrColors.map((color) => lineStyle(color)) },
        draw: ({ ctx, indicator, bounding, yAxis }) => {
          drawVpvr(ctx, indicator, bounding, yAxis, palette);
          // 返回 true：跳过 POC / VAH / VAL 的默认连线，只保留自绘分布与水平线
          return true;
        },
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
        // 分档色带与 70 / 30 参考线画在指标线之前，不会盖住 RSI 本身
        draw: ({ ctx, bounding, yAxis }) => {
          drawGuideBand(ctx, bounding, yAxis, RSI_BAND, palette.guideBand);
          drawGuideLines(ctx, bounding, yAxis, RSI_GUIDES, palette);
          return false;
        },
      },
      false,
      { id: 'pane_rsi', height: SUB_PANE_HEIGHTS.pane_rsi, minHeight: 56 },
    );
    createRangeGuard(chart, 'pane_rsi');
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
        // 80 / 50 / 20 三条横向参考线
        draw: ({ ctx, bounding, yAxis }) => {
          drawGuideLines(ctx, bounding, yAxis, KDJ_GUIDES, palette);
          return false;
        },
      },
      false,
      { id: 'pane_kdj', height: SUB_PANE_HEIGHTS.pane_kdj, minHeight: 56 },
    );
    createRangeGuard(chart, 'pane_kdj');
  }
  if (config.cci.enabled) {
    chart.createIndicator(
      {
        name: 'CCI',
        calcParams: [config.cci.period],
        precision: 2,
        styles: {
          lines: palette.cci.map((color) => lineStyle(color)),
        },
        // +100 / 0 / −100 三条横向参考线
        draw: ({ ctx, bounding, yAxis }) => {
          drawGuideLines(ctx, bounding, yAxis, CCI_GUIDES, palette);
          return false;
        },
      },
      false,
      { id: 'pane_cci', height: SUB_PANE_HEIGHTS.pane_cci, minHeight: 56 },
    );
  }
  if (config.adx.enabled) {
    chart.createIndicator(
      {
        name: 'ADX',
        calcParams: [config.adx.period],
        precision: 2,
        styles: {
          lines: palette.adx.map((color) => lineStyle(color)),
        },
        // 25 趋势分界参考线
        draw: ({ ctx, bounding, yAxis }) => {
          drawGuideLines(ctx, bounding, yAxis, ADX_GUIDES, palette);
          return false;
        },
      },
      false,
      { id: 'pane_adx', height: SUB_PANE_HEIGHTS.pane_adx, minHeight: 56 },
    );
  }
  if (config.atr.enabled) {
    chart.createIndicator(
      {
        name: 'ATR',
        calcParams: [config.atr.period],
        precision: 2,
        styles: {
          lines: palette.atr.map((color) => lineStyle(color)),
        },
      },
      false,
      { id: 'pane_atr', height: SUB_PANE_HEIGHTS.pane_atr, minHeight: 56 },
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
  if (config.obv.enabled) {
    chart.createIndicator(
      {
        name: 'OBV',
        precision: 0,
        styles: { lines: palette.obv.map((color) => lineStyle(color)) },
      },
      false,
      { id: 'pane_obv', height: SUB_PANE_HEIGHTS.pane_obv, minHeight: 44 },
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
  hardStop = false,
}: {
  kind: 'open' | 'close';
  side: 'long' | 'short';
  hardStop?: boolean;
}) {
  const baseColor = side === 'long' ? '#2fbd8f' : '#e2504f';
  const color = kind === 'close' && hardStop ? '#f0a020' : baseColor;
  const size = hardStop ? 16 : 14;
  const badge = hardStop ? (
    <>
      <circle cx="12" cy="12" r="4" fill="#f0a020" stroke="#0b0e14" strokeWidth="0.8" />
      <text
        x="12"
        y="12.4"
        textAnchor="middle"
        dominantBaseline="central"
        fontSize="5.5"
        fontWeight="700"
        fill="#0b0e14"
      >
        止
      </text>
    </>
  ) : null;
  if (kind === 'open') {
    return (
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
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
        {badge}
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
      <rect
        x="1.5"
        y="1.5"
        width="11"
        height="11"
        fill={hardStop ? 'rgba(240,160,32,0.18)' : '#0b0e14'}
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
      {badge}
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
  signalMarkers,
  markerColor = '#f0a020',
  priceLines,
  onCrosshair,
  equity,
  fitHeight = false,
  onLoadOlder,
  loadingOlder = false,
  hasOlder = false,
  focusRequest = null,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const markerCanvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<Chart | null>(null);
  const timeframeRef = useRef(timeframe);
  timeframeRef.current = timeframe;
  /** 当前定位到的成交时间（在覆盖层画一条竖向定位线） */
  const focusedTsRef = useRef<number | null>(null);
  const pendingFocusRef = useRef<TradeFocusRequest | null>(null);
  const handledFocusNonceRef = useRef<number | null>(null);
  const appliedVersionRef = useRef<number | string | null>(null);
  const appliedRangeRef = useRef<{
    firstTs: number;
    lastTs: number;
    count: number;
  } | null>(null);
  const barCountRef = useRef(0);
  const candlesRef = useRef(candles);
  candlesRef.current = candles;
  const dataVersionRef = useRef<number | string>(dataVersion);
  dataVersionRef.current = dataVersion;
  const onLoadOlderRef = useRef(onLoadOlder);
  onLoadOlderRef.current = onLoadOlder;
  const loadingOlderRef = useRef(loadingOlder);
  loadingOlderRef.current = loadingOlder;
  const hasOlderRef = useRef(hasOlder);
  hasOlderRef.current = hasOlder;

  const markersRef = useRef<ChartMarker[]>(markers ?? []);
  const signalMarkersRef = useRef<ChartSignalMarker[]>(signalMarkers ?? []);
  const markerColorRef = useRef(markerColor);
  markersRef.current = markers ?? [];
  signalMarkersRef.current = signalMarkers ?? [];
  markerColorRef.current = markerColor;

  const priceLinesRef = useRef<ChartPriceLine[]>(priceLines ?? []);
  priceLinesRef.current = priceLines ?? [];

  // 十字光标回调存进 ref：父组件换函数不触发图表重建
  const onCrosshairRef = useRef(onCrosshair);
  onCrosshairRef.current = onCrosshair;
  /** 上一次回传的时间戳：同一根 K 线上不重复通知，避免父组件每帧重渲染 */
  const lastCrosshairTsRef = useRef<number | null>(null);

  const [paneTops, setPaneTops] = useState<Record<string, number>>({});
  const [axisTag, setAxisTag] = useState<AxisTagState | null>(null);
  const [macdZero, setMacdZero] = useState<number | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [countdown, setCountdown] = useState('--:--');
  const [markerHover, setMarkerHover] = useState<MarkerHover | null>(null);
  /** hover 卡片实际高度：随内容变化重新测量，用于把卡片完整限制在图表容器内 */
  const [tipHeight, setTipHeight] = useState(0);
  /** 覆盖层热区：随每次重绘重建 */
  const hitsRef = useRef<MarkerHit[]>([]);
  const drawFrameRef = useRef(0);
  /** 最近一次鼠标位置（相对图表容器），重绘后用它重新判定 hover */
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const hideTimerRef = useRef(0);
  const shellRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  /** 当前 hover 标记的 key（kind:id），drawMarkers 画阶梯时读取 */
  const hoverKeyRef = useRef<string | null>(null);
  hoverKeyRef.current = markerHover
    ? markerHover.kind === 'signal'
      ? `signal:${markerHover.signal.id}`
      : `${markerHover.kind}:${markerHover.marker.id}`
    : null;
  /**
   * 图表容器总高度 = 400 主图 + 各副图 + 分隔线 + 时间轴。
   * 首帧就按配置与净值副图是否存在算出高度，保证 klinecharts 初始化时容器尺寸有效。
   */
  const [shellHeight, setShellHeight] = useState<number | null>(() =>
    fitHeight ? null : computeShellHeight(config, Boolean(equity?.length)),
  );

  const palette = useMemo(() => createPalette(theme, colorMode), [theme, colorMode]);
  const configKey = JSON.stringify(config);
  const paletteKey = `${theme}-${colorMode}`;

  const configRef = useRef(config);
  const paletteRef = useRef(palette);
  configRef.current = config;
  paletteRef.current = palette;

  const fitHeightRef = useRef(fitHeight);
  fitHeightRef.current = fitHeight;

  /**
   * 主图固定 400px，副图用各自固定高度；容器高度随副图数量变化。
   * klinecharts 的分配公式是「容器 - 时间轴 - 分隔线 - 副图高度」，所以把总高度精确补齐。
   */
  const applyPaneHeights = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const ids = [...SUB_PANES, EQUITY_PANE_ID].filter((paneId) =>
      chart.getDom(paneId),
    );

    // 首页：主图与副图各占容器一半，副图之间按默认高度比例分配
    if (fitHeightRef.current) {
      const available = containerRef.current?.clientHeight ?? 0;
      if (available > 0) {
        const usable =
          available - X_AXIS_HEIGHT - ids.length * PANE_SEPARATOR_HEIGHT;
        const mainHeight = Math.max(160, Math.round(usable * 0.5));
        const subTotal = Math.max(0, usable - mainHeight);
        const weights = ids.map((paneId) =>
          paneId === EQUITY_PANE_ID
            ? 0.8
            : SUB_PANE_HEIGHTS[paneId as (typeof SUB_PANES)[number]] / 100,
        );
        const weightSum = weights.reduce((sum, weight) => sum + weight, 0) || 1;
        chart.setPaneOptions({ id: 'candle_pane', height: mainHeight });
        ids.forEach((paneId, index) => {
          const height = Math.max(
            40,
            Math.round((subTotal * weights[index]) / weightSum),
          );
          chart.setPaneOptions({
            id: paneId,
            height,
            minHeight: 40,
            gap:
              paneId === EQUITY_PANE_ID
                ? undefined
                : SUB_PANE_GAPS[paneId as (typeof SUB_PANES)[number]],
          });
        });
        // 容器高度由 CSS 100% 决定，不再写死 shell 高度
        setShellHeight(0);
        return;
      }
    }

    let total =
      MAIN_PANE_HEIGHT +
      X_AXIS_HEIGHT +
      ids.length * PANE_SEPARATOR_HEIGHT;

    ids.forEach((paneId) => {
      const height =
        paneId === EQUITY_PANE_ID
          ? EQUITY_PANE_HEIGHT
          : SUB_PANE_HEIGHTS[paneId as (typeof SUB_PANES)[number]];
      total += height;
    });

    // 容器高度还没跟上目标高度时，先只更新壳高度；等 ResizeObserver 回调
    // 在正确高度下再写 pane 高度，避免 klinecharts 用旧高度量出错误的主图高度
    const containerHeight = containerRef.current?.clientHeight ?? 0;
    if (containerHeight > 0 && Math.abs(containerHeight - total) > 0) {
      setShellHeight(total);
      return;
    }

    ids.forEach((paneId) => {
      const height =
        paneId === EQUITY_PANE_ID
          ? EQUITY_PANE_HEIGHT
          : SUB_PANE_HEIGHTS[paneId as (typeof SUB_PANES)[number]];
      chart.setPaneOptions({
        id: paneId,
        height,
        minHeight: 48,
        gap: paneId === EQUITY_PANE_ID ? undefined : SUB_PANE_GAPS[paneId as (typeof SUB_PANES)[number]],
      });
    });

    setShellHeight(total);
  }, []);

  /**
   * 重建净值副图：放在所有副图之后创建，才能保证它是最下面那张。
   * 指标切换会把已有副图重排，所以每次指标重建后都要重新挂一次。
   */
  const mountEquityPane = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (chart.getDom(EQUITY_PANE_ID)) chart.removeIndicator(EQUITY_PANE_ID);
    equityLookup = buildEquityLookup(equityRef.current, candlesRef.current);
    // K 线还没到时也先把净值副图挂好，保证容器高度从首帧就包含它，不触发中途改高度
    if (!equityLookup && !equityRef.current?.length) return;
    chart.createIndicator('EQUITY', false, {
      id: EQUITY_PANE_ID,
      height: EQUITY_PANE_HEIGHT,
      minHeight: 56,
    });
  }, []);

  const equityRef = useRef(equity);
  equityRef.current = equity;
  /** 逐笔净值 → 每根 K 线一个值：两次成交之间保持水平，成交那根跳变 */
  const equityMap = useMemo(
    () => buildEquityLookup(equity, candles),
    [candles, equity],
  );

  const equityKey = equity?.length
    ? `${equity.length}:${equity[0].ts}:${equity[equity.length - 1].ts}`
    : '';

  // 跨周期 EMA：在选定的大周期上单独取一段 K 线，按「大周期已收盘」对齐到当前图表
  const emaHtf = config.ema.htf;
  const htfActive = Boolean(
    emaHtf?.enabled && timeframeMs(emaHtf.timeframe) > timeframeMs(timeframe),
  );
  const htfTimeframe = emaHtf?.timeframe ?? '4h';
  const htfPeriod = emaHtf?.period ?? 80;
  const firstLocalTs = candles[0]?.timestamp ?? null;
  const lastLocalTs = candles[candles.length - 1]?.timestamp ?? null;
  const [htfCandles, setHtfCandles] = useState<Candle[]>([]);

  useEffect(() => {
    if (!htfActive) {
      setHtfCandles([]);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const htfMs = timeframeMs(htfTimeframe);
        // 需要覆盖当前图表最早一根 K 线，并在其之前再留出 EMA 预热所需的根数
        const earliestLocal = candlesRef.current[0]?.timestamp ?? Date.now();
        const needFrom = earliestLocal - (htfPeriod + 2) * htfMs;
        const first = await fetchCandles(htfTimeframe, 1000);
        if (cancelled) return;
        let all = [...first.candles].sort((a, b) => a.timestamp - b.timestamp);
        let pages = 1;
        while (all.length && all[0].timestamp > needFrom && pages < 6) {
          const before = all[0].timestamp;
          const older = await fetchCandlesBefore(htfTimeframe, 1000, before);
          if (cancelled) return;
          const rows = older.candles
            .filter(
              (item) =>
                Number.isFinite(item.timestamp) && item.timestamp < before,
            )
            .sort((a, b) => a.timestamp - b.timestamp);
          if (!rows.length) break;
          all = [...rows, ...all];
          pages += 1;
        }
        if (!cancelled) setHtfCandles(all);
      } catch {
        // 大周期 K 线拉取失败时保留已有数据，等待下次刷新重试
      }
    };
    void load();
    // 跨周期 EMA 只在大周期 K 线收盘后变化，低频刷新即可
    const timer = window.setInterval(() => void load(), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [htfActive, htfTimeframe, htfPeriod, timeframe, dataVersion, firstLocalTs]);

  const htfEmaMap = useMemo(
    () =>
      htfActive
        ? buildHtfEmaLookup(
            htfCandles,
            timeframeMs(htfTimeframe),
            htfPeriod,
            candlesRef.current,
            timeframeMs(timeframe),
          )
        : null,
    // 只在首尾 K 线时间戳变化时重建：盘中 tick 只改最后一根收盘价，不影响对齐结果
    [htfActive, htfTimeframe, htfPeriod, htfCandles, firstLocalTs, lastLocalTs],
  );
  // 模块级缓存供 HTF_EMA 指标的 calc 读取（与净值副图同一做法）；渲染期同步，保证图表 effect 拿到最新值
  htfEmaLookup = htfEmaMap;

  const fitBars = useCallback((count: number) => {
    const chart = chartRef.current;
    if (!chart || !count) return;
    const width = chart.getSize()?.width ?? containerRef.current?.clientWidth ?? 0;
    if (!width) return;
    // 数据保留完整 1600 根（指标需要预热窗口，含 EMA1280），首屏只展示最近 300 根；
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
    ['candle_pane', ...SUB_PANES, EQUITY_PANE_ID].forEach((paneId) => {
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

    // 副图参考线的右侧刻度标签：与成交标记无关，单独先画
    drawGuideAxisTags(ctx, chart, width, paletteRef.current);

    const list = markersRef.current;
    const signals = signalMarkersRef.current;
    const lines = priceLinesRef.current;
    // 每次重绘重建 hover 热区，跟随图表位置一起更新
    hitsRef.current = [];
    if (!list.length && !signals.length && !lines.length) return;

    // 主图绘图区：标记不能越过右侧价格轴，也不能跑出主图
    const axisWidth = chart.getSize('candle_pane', DomPosition.YAxis)?.width ?? 60;
    const plotRight = Math.max(0, width - axisWidth - 1);
    const candleDom = chart.getDom('candle_pane');
    const paneTop = candleDom?.offsetTop ?? 0;
    const paneBottom = paneTop + (candleDom?.clientHeight ?? MAIN_PANE_HEIGHT);

    const project = (dataIndex: number, value: number) =>
      chart.convertToPixel(
        { dataIndex, value },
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
    /**
     * 把成交时间戳归位到当前周期的 K 线：取时间戳不晚于它的最后一根 K 线。
     * 标记时间戳来自 15 分钟回测，切到 1h 等更大周期后不是整根 K 线的开盘时刻，
     * 不能按「时间戳落在可视首尾之间」或让 klinecharts 就近取整，否则会被丢掉或错位。
     * 早于已加载数据起点的成交返回 -1（不画），晚于最后一根的归到最后一根。
     */
    const barIndexFor = (ts: number): number => {
      if (!data.length || ts < data[0].timestamp) return -1;
      const span = timeframeMs(timeframeRef.current);
      const lastIndex = data.length - 1;
      if (ts >= data[lastIndex].timestamp) {
        return ts - data[lastIndex].timestamp < span ? lastIndex : -1;
      }
      let lo = 0;
      let hi = lastIndex;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (data[mid].timestamp <= ts) lo = mid;
        else hi = mid - 1;
      }
      // 定位窗口与基准数据之间可能存在缺口：时间不落在该 K 线周期内则不画，避免错位堆叠
      return ts - data[lo].timestamp < span ? lo : -1;
    };
    const indexVisible = (index: number) =>
      index >= 0 && index >= fromIndex && index <= toIndex;

    ctx.font = '11px -apple-system, "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    let lastEntryX = Number.NEGATIVE_INFINITY;
    let lastExitLabelX = Number.NEGATIVE_INFINITY;

    /** 硬止损徽标：橙色圆底 + 「止」 */
    const drawStopBadge = (x: number, y: number) => {
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fillStyle = '#f0a020';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(9,12,18,0.85)';
      ctx.stroke();
      ctx.fillStyle = '#0b0e14';
      ctx.font = '700 8px -apple-system, "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('止', x, y + 0.5);
      ctx.restore();
    };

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

    /** 平仓：空心方块 + 方向箭头，平多向下（绿）/ 平空向上（红）；硬止损为橙色并带「止」徽标 */
    const drawClose = (
      x: number,
      y: number,
      long: boolean,
      hardStop = false,
    ) => {
      const stroke = hardStop ? '#f0a020' : long ? '#2fbd8f' : '#e2504f';
      const size = hardStop ? 14 : 13;
      ctx.beginPath();
      ctx.rect(x - size / 2, y - size / 2, size, size);
      ctx.fillStyle = hardStop ? 'rgba(240,160,32,0.18)' : 'rgba(9,12,18,0.9)';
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

    const hoveredLadders: { marker: ChartMarker; entryX: number; entryY: number }[] = [];

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, paneTop, plotRight, Math.max(0, paneBottom - paneTop));
    ctx.clip();

    // 成交明细点击定位后的竖向定位线
    const focusedTs = focusedTsRef.current;
    if (focusedTs !== null) {
      const focusIndex = barIndexFor(focusedTs);
      if (focusIndex >= 0 && indexVisible(focusIndex)) {
        const anchor = project(focusIndex, data[focusIndex].close);
        if (
          anchor &&
          typeof anchor.x === 'number' &&
          anchor.x >= 0 &&
          anchor.x <= plotRight
        ) {
          const x = Math.round(anchor.x) + 0.5;
          ctx.save();
          ctx.strokeStyle = color;
          ctx.globalAlpha = 0.65;
          ctx.lineWidth = 1;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(x, paneTop);
          ctx.lineTo(x, paneBottom);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
          ctx.fillStyle = color;
          ctx.font = '600 10px -apple-system, "PingFang SC", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          const label = '定位成交';
          const textWidth = ctx.measureText(label).width + 10;
          const labelX = Math.min(
            plotRight - textWidth / 2,
            Math.max(textWidth / 2, x),
          );
          ctx.beginPath();
          ctx.roundRect(labelX - textWidth / 2, paneTop + 4, textWidth, 16, 3);
          ctx.fill();
          ctx.fillStyle = '#0b0e14';
          ctx.fillText(label, labelX, paneTop + 6.5);
          ctx.restore();
        }
      }
    }

    // 策略信号 K 线：在 K 线高点上方 / 低点下方画小菱形，先画以让成交标记保持更突出
    signals.forEach((signal) => {
      const index = barIndexFor(signal.ts);
      if (index < 0 || !indexVisible(index)) return;
      const bar = data[index];
      if (!bar) return;
      const long = signal.side === 'long';
      const anchorPrice = long ? bar.low : bar.high;
      const anchor = project(index, anchorPrice);
      if (
        !anchor ||
        typeof anchor.x !== 'number' ||
        typeof anchor.y !== 'number'
      ) {
        return;
      }
      if (anchor.x < 0 || anchor.x > plotRight) return;
      if (!inPane(anchor.y)) return;
      const dir = long ? 1 : -1;
      const y = anchor.y + dir * 12;
      if (!inPane(y)) return;
      const signalColor = long ? '#2fbd8f' : '#e2504f';
      ctx.strokeStyle = signalColor;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(anchor.x, anchor.y + dir * 2);
      ctx.lineTo(anchor.x, y - dir * 4.5);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.moveTo(anchor.x, y - 4.5);
      ctx.lineTo(anchor.x + 4.5, y);
      ctx.lineTo(anchor.x, y + 4.5);
      ctx.lineTo(anchor.x - 4.5, y);
      ctx.closePath();
      ctx.fillStyle = 'rgba(9,12,18,0.92)';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = signalColor;
      ctx.stroke();
      hitsRef.current.push({
        x: anchor.x,
        y,
        radius: 10,
        signal,
        kind: 'signal',
      });
    });

    /**
     * 反手在同一根 K 线同价平旧仓 + 开反向新仓：
     * 保持水平位置不变，把平仓方框沿纵向移到开仓三角的另一侧（上 / 下偏移），
     * 与马丁格尔等其它反手标记保持一致，两个标识都清晰可见。
     */
    const markerKey = (ts: number, price: number) => `${ts}:${price.toFixed(6)}`;
    const entryKeys = new Set(
      list.map((marker) => markerKey(marker.entryTs, marker.entryPrice)),
    );

    list.forEach((marker) => {
      const entryIndex = barIndexFor(marker.entryTs);
      const exitIndex = barIndexFor(marker.exitTs);
      if (entryIndex < 0 || exitIndex < 0) return;
      const entryInTime = indexVisible(entryIndex);
      const exitInTime = indexVisible(exitIndex);
      if (!entryInTime && !exitInTime) return;

      const entry = project(entryIndex, marker.entryPrice);
      const exit = project(exitIndex, marker.exitPrice);
      if (!entry || !exit) return;
      if (
        typeof entry.x !== 'number' ||
        typeof entry.y !== 'number' ||
        typeof exit.x !== 'number' ||
        typeof exit.y !== 'number'
      )
        return;

      const long = marker.side === 'long';
      const pairedExit =
        !marker.open &&
        marker.reason === 'reverse' &&
        entryKeys.has(markerKey(marker.exitTs, marker.exitPrice));
      const entryX = entry.x;
      const exitX = exit.x;
      const entryY = entry.y;
      // 旧多平仓方框上移（新空三角朝下）、旧空平仓方框下移（新多三角朝上）
      const exitY = exit.y + (pairedExit ? (long ? -10 : 10) : 0);
      const showEntry =
        entryInTime && entryX >= 0 && entryX <= plotRight && inPane(entryY);
      const showExit =
        exitInTime && exitX >= 0 && exitX <= plotRight && inPane(exitY);
      if (!showEntry && !showExit) return;

      // 持有区间：同色虚线（超出主图的部分由 clip 裁掉）
      if (entryInTime && exitInTime && inPane(entryY) && inPane(exitY)) {
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.5;
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(entryX, entryY);
        ctx.lineTo(exitX, exitY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }

      if (showEntry) {
        const { baseY } = drawOpen(entryX, entryY, long);
        const entryHardStop = Boolean(marker.entryHardStop);
        if (entryHardStop) {
          drawStopBadge(entryX + 12, entryY + (long ? -10 : 10));
        }
        if (Math.abs(entryX - lastEntryX) >= 46) {
          ctx.fillStyle = entryHardStop ? '#f0a020' : labelColor;
          ctx.fillText(
            entryHardStop
              ? long
                ? '开多·止'
                : '开空·止'
              : long
                ? '开多'
                : '开空',
            entryX,
            baseY + (long ? 11 : -11),
          );
          lastEntryX = entryX;
        }
        if (
          marker.orderLadder?.length &&
          hoverKeyRef.current === `entry:${marker.id}`
        ) {
          hoveredLadders.push({ marker, entryX, entryY });
          // hover 中的开仓点加一圈白环，标明当前展开的是哪一笔
          ctx.beginPath();
          ctx.arc(entryX, entryY, 11, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(255,255,255,0.9)';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        hitsRef.current.push({
          x: entryX,
          y: entryY + (long ? -7 : 7),
          radius: 16,
          marker,
          kind: 'entry',
        });
      }

      if (showExit && !marker.open) {
        const exitHardStop = marker.reason === 'stop';
        drawClose(exitX, exitY, long, exitHardStop);
        if (exitHardStop) {
          drawStopBadge(exitX - 12, exitY + (long ? 10 : -10));
          if (Math.abs(exitX - lastExitLabelX) >= 70) {
            ctx.save();
            ctx.fillStyle = '#f0a020';
            ctx.font = '600 10px -apple-system, "PingFang SC", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(
              long ? '平多·硬止损' : '平空·硬止损',
              exitX,
              exitY + (long ? 22 : -22),
            );
            ctx.restore();
            lastExitLabelX = exitX;
          }
        }
        hitsRef.current.push({
          x: exitX,
          y: exitY,
          radius: 13,
          marker,
          kind: 'exit',
        });
      }
    });

    ctx.restore();

    // 开仓订单阶梯（合约马丁）：hover 到开仓标记时按所选层数画出初始订单 + 各层加仓单（实线档为已成交，淡色为规划层位）
    const hoveredLadder = hoveredLadders[0];
    if (hoveredLadder) {
      const ladder = hoveredLadder.marker.orderLadder ?? [];
      const ladderLong = hoveredLadder.marker.side === 'long';
      const ladderColor = ladderLong ? '#2fbd8f' : '#e2504f';
      const anchorX = Math.max(0, Math.min(plotRight - 2, hoveredLadder.entryX));
      const levelRows: { label: string; price: number; filled: boolean; y: number }[] = [];
      ladder.forEach((level) => {
        const coord = chart.convertToPixel(
          { value: level.price },
          { paneId: 'candle_pane', absolute: true },
        ) as { y?: number } | null;
        if (typeof coord?.y !== 'number' || !Number.isFinite(coord.y)) return;
        if (coord.y < paneTop + 4 || coord.y > paneBottom - 4) return;
        levelRows.push({
          label: level.label,
          price: level.price,
          filled: level.filled !== false,
          y: Math.round(coord.y) + 0.5,
        });
      });

      if (levelRows.length) {
        ctx.save();
        // 阶梯横线只画在主图绘图区，避免压到副图或价格轴
        ctx.beginPath();
        ctx.rect(0, paneTop, plotRight, Math.max(0, paneBottom - paneTop));
        ctx.clip();
        levelRows.forEach((row) => {
          ctx.strokeStyle = ladderColor;
          ctx.globalAlpha = row.filled ? 0.9 : 0.42;
          ctx.lineWidth = row.filled ? 1.2 : 1;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(anchorX, row.y);
          ctx.lineTo(plotRight, row.y);
          ctx.stroke();
        });
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;

        ctx.font = '11px -apple-system, "PingFang SC", sans-serif';
        ctx.textBaseline = 'middle';
        const sortedRows = [...levelRows].sort((a, b) => a.y - b.y);
        sortedRows.forEach((row, index) => {
          const alpha = row.filled ? 1 : 0.62;
          ctx.globalAlpha = alpha;

          // 档位名称：贴开仓点一侧，标签放在该档与上一档之间的空白处
          const labelWidth = ctx.measureText(row.label).width;
          const drawRight = anchorX + 8 + labelWidth > plotRight - 70;
          const labelX = drawRight ? anchorX - 8 : anchorX + 8;
          const labelY =
            index === 0
              ? Math.max(paneTop + 9, row.y - 9)
              : Math.round((sortedRows[index - 1].y + row.y) / 2);
          const bgLeft = drawRight ? labelX - labelWidth - 3 : labelX - 3;
          ctx.fillStyle = 'rgba(9, 12, 18, 0.78)';
          ctx.fillRect(bgLeft, labelY - 7, labelWidth + 6, 14);
          ctx.fillStyle = ladderColor;
          ctx.textAlign = drawRight ? 'right' : 'left';
          ctx.fillText(row.label, labelX, labelY);

          // 右端价格标签
          const priceText = fixed(row.price, 1);
          const priceWidth = ctx.measureText(priceText).width;
          const priceRight = plotRight - 4;
          ctx.fillStyle = 'rgba(9, 12, 18, 0.86)';
          ctx.fillRect(priceRight - priceWidth - 6, row.y - 7, priceWidth + 10, 14);
          ctx.strokeStyle = ladderColor;
          ctx.globalAlpha = alpha * 0.5;
          ctx.lineWidth = 1;
          ctx.strokeRect(
            priceRight - priceWidth - 6 + 0.5,
            row.y - 7 + 0.5,
            priceWidth + 10 - 1,
            14 - 1,
          );
          ctx.globalAlpha = alpha;
          ctx.fillStyle = ladderColor;
          ctx.textAlign = 'left';
          ctx.fillText(priceText, priceRight - priceWidth - 1, row.y);
        });
        ctx.globalAlpha = 1;
        ctx.restore();
      }
    }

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
        if (found.kind === 'signal') {
          setMarkerHover({
            kind: 'signal',
            signal: found.signal,
            x: px,
            y: py,
          });
        } else {
          setMarkerHover({
            marker: found.marker,
            kind: found.kind,
            x: px,
            y: py,
          });
        }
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

  // hover 标记切换（进入 / 离开开仓点）时重绘覆盖层，展开或收起订单阶梯
  const markerHoverKey = hoverKeyRef.current;
  useEffect(() => {
    scheduleDraw();
  }, [markerHoverKey, scheduleDraw]);

  /**
   * 点击成交明细后的定位：把目标时间对应的 K 线滚动到主图水平正中央。
   * 数据尚未覆盖目标时间时保持 pending，等定位窗口加载完成后再执行。
   */
  const applyFocus = useCallback(() => {
    const request = pendingFocusRef.current;
    const chart = chartRef.current;
    if (!request || !chart) return;
    const data = candlesRef.current;
    if (!data.length) return;
    const span = timeframeMs(timeframeRef.current);
    if (request.ts < data[0].timestamp) return;
    const lastIndex = data.length - 1;
    if (request.ts > data[lastIndex].timestamp + span) return;
    let lo = 0;
    let hi = lastIndex;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (data[mid].timestamp <= request.ts) lo = mid;
      else hi = mid - 1;
    }
    const index = request.ts - data[lo].timestamp < span ? lo : -1;
    if (index < 0) return;

    chart.scrollToDataIndex(index, 0);
    const coordinate = chart.convertToPixel(
      { dataIndex: index, value: data[index].close },
      { paneId: 'candle_pane' },
    ) as { x?: number } | null;
    const main = chart.getSize('candle_pane', DomPosition.Main);
    if (typeof coordinate?.x === 'number' && main && main.width > 0) {
      const delta = coordinate.x - main.width / 2;
      if (Math.abs(delta) > 0.5) chart.scrollByDistance(-delta, 0);
    }
    focusedTsRef.current = request.ts;
    pendingFocusRef.current = null;
    handledFocusNonceRef.current = request.nonce;
    syncOverlay();
    scheduleDraw();
  }, [syncOverlay, scheduleDraw]);
  const applyFocusRef = useRef(applyFocus);
  applyFocusRef.current = applyFocus;

  /**
   * 把数据应用到图表：整段替换（切周期 / 换策略 / 刷新）或左侧前插（历史分页）。
   * 前插用 applyMoreData：klinecharts 会按右侧偏移保持当前可视的 K 线不变，
   * 不会把用户正在看的历史位置弹回实时端。
   */
  const applyData = useCallback(
    (nextCandles: Candle[], version: number | string) => {
      const chart = chartRef.current;
      if (!chart || !nextCandles.length) return;
      const prev = appliedRangeRef.current;
      const first = nextCandles[0];
      const last = nextCandles[nextCandles.length - 1];
      const isPrepend = Boolean(
        prev &&
          nextCandles.length > prev.count &&
          first.timestamp < prev.firstTs &&
          last.timestamp === prev.lastTs &&
          nextCandles[nextCandles.length - prev.count]?.timestamp === prev.firstTs,
      );

      if (isPrepend && prev) {
        const addedCount = nextCandles.length - prev.count;
        chart.applyMoreData(nextCandles.slice(0, addedCount), true);
        appliedVersionRef.current = version;
        barCountRef.current = nextCandles.length;
        appliedRangeRef.current = {
          firstTs: first.timestamp,
          lastTs: last.timestamp,
          count: nextCandles.length,
        };
        mountEquityPane();
        applyPaneHeights();
        syncOverlay();
        scheduleDraw();
        applyFocusRef.current();
        return;
      }

      chart.applyNewData(nextCandles);
      appliedVersionRef.current = version;
      barCountRef.current = nextCandles.length;
      appliedRangeRef.current = {
        firstTs: first.timestamp,
        lastTs: last.timestamp,
        count: nextCandles.length,
      };
      // applyNewData 会重建副图，净值副图要跟着重新挂到最下面
      mountEquityPane();
      applyPaneHeights();
      fitBars(nextCandles.length);
      syncOverlay();
      scheduleDraw();
      applyFocusRef.current();
    },
    [
      mountEquityPane,
      applyPaneHeights,
      fitBars,
      syncOverlay,
      scheduleDraw,
    ],
  );
  const applyDataRef = useRef(applyData);
  applyDataRef.current = applyData;

  /** 接近左端且还有更早数据时，通知父组件加载下一页历史 */
  const maybeLoadOlder = useCallback(() => {
    if (!onLoadOlderRef.current || loadingOlderRef.current || !hasOlderRef.current) {
      return;
    }
    const chart = chartRef.current;
    if (!chart) return;
    const range = chart.getVisibleRange();
    if (range.from <= 1) onLoadOlderRef.current();
  }, []);

  // 净值副图：数据变化（换策略 / 换变体 / 回测回来）时重建并补齐高度。
  // 只认 equityKey，父组件每次渲染新建数组也不会反复重建指标。
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    mountEquityPane();
    applyPaneHeights();
    chart.resize();
    syncOverlay();
    setRevision((value) => value + 1);
  }, [equityKey, mountEquityPane, applyPaneHeights, syncOverlay]);

  // 初始化图表：容器尺寸为 0 时先不创建，等布局给出有效宽高后再初始化并补数据，
  // 避免 klinecharts 在 0 高度下把副图压扁、Canvas 缓冲区停在错误尺寸。
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    let disposed = false;
    let chart: Chart | null = null;

    const handleCrosshair = (param?: { kLineData?: unknown; dataIndex?: number }) => {
      const index =
        param?.kLineData && typeof param.dataIndex === 'number'
          ? param.dataIndex
          : null;
      setHoverIndex(index);
      const ts =
        index === null ? null : (candlesRef.current[index]?.timestamp ?? null);
      if (ts === lastCrosshairTsRef.current) return;
      lastCrosshairTsRef.current = ts;
      onCrosshairRef.current?.(ts);
    };

    const reposition = () => {
      syncOverlay();
      // 可视区间变化后按新坐标重绘标记；hover 由 refreshHover 重新对位，不直接清空
      scheduleDraw();
      maybeLoadOlder();
    };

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
      // 光标离开图表时清掉联动：否则净值曲线会一直停在最后一次的位置
      if (lastCrosshairTsRef.current !== null) {
        lastCrosshairTsRef.current = null;
        onCrosshairRef.current?.(null);
      }
    };

    const createChart = () => {
      if (disposed || chart) return;
      if (element.clientWidth <= 0 || element.clientHeight <= 0) return;

      const instance = init(element, {
        locale: 'zh-CN',
        timezone: 'Asia/Shanghai',
        thousandsSeparator: '',
        styles: createChartStyles(theme, colorMode),
      });
      if (!instance) return;

      chart = instance;
      chartRef.current = instance;
      instance.setPriceVolumePrecision(1, 2);
      applyIndicators(instance, configRef.current, paletteRef.current);
      // 首屏可能已经有回测结果，直接带上净值副图
      mountEquityPane();
      applyPaneHeights();

      instance.subscribeAction(ActionType.OnCrosshairChange, handleCrosshair);
      instance.subscribeAction(ActionType.OnZoom, reposition);
      instance.subscribeAction(ActionType.OnScroll, reposition);
      instance.subscribeAction(ActionType.OnVisibleRangeChange, reposition);
      instance.subscribeAction(ActionType.OnPaneDrag, reposition);

      shell.addEventListener('mousemove', onPointerMove);
      shell.addEventListener('mouseleave', onPointerLeave);

      // 初始化前数据可能已经到位（或父组件已经更新过 dataVersion），这里补一次
      const currentCandles = candlesRef.current;
      if (currentCandles.length) {
        applyDataRef.current(currentCandles, dataVersionRef.current);
      }
      syncOverlay();
    };

    const observer = new ResizeObserver(() => {
      if (!chart) {
        createChart();
        return;
      }
      // 先按当前配置补齐容器与 pane 高度，再让 klinecharts 重新测量宽高
      applyPaneHeights();
      chart.resize();
      if (barCountRef.current) fitBars(barCountRef.current);
      syncOverlay();
      setRevision((value) => value + 1);
    });
    observer.observe(element);
    createChart();
    syncOverlay();

    return () => {
      disposed = true;
      observer.disconnect();
      if (chart) {
        chart.unsubscribeAction(ActionType.OnCrosshairChange);
        chart.unsubscribeAction(ActionType.OnZoom);
        chart.unsubscribeAction(ActionType.OnScroll);
        chart.unsubscribeAction(ActionType.OnVisibleRangeChange);
        chart.unsubscribeAction(ActionType.OnPaneDrag);
      }
      shell.removeEventListener('mousemove', onPointerMove);
      shell.removeEventListener('mouseleave', onPointerLeave);
      if (drawFrameRef.current) cancelAnimationFrame(drawFrameRef.current);
      drawFrameRef.current = 0;
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = 0;
      dispose(element);
      chartRef.current = null;
      appliedVersionRef.current = null;
      appliedRangeRef.current = null;
      barCountRef.current = 0;
    };
  }, []);

  // 指标参数 / 开关变化：保留缩放位置，只重建指标
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    applyIndicators(chart, config, palette);
    mountEquityPane();
    applyPaneHeights();
    chart.resize();
    syncOverlay();
    setRevision((value) => value + 1);
  }, [configKey]);

  // 主题 / 涨跌配色切换
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setStyles(createChartStyles(theme, colorMode));
    applyIndicators(chart, configRef.current, palette);
    mountEquityPane();
    applyPaneHeights();
    chart.resize();
    setRevision((value) => value + 1);
  }, [paletteKey]);

  // 跨周期 EMA 对齐值变化（大周期 K 线到达 / 新 K 线 / 大周期收盘）：重建指标让线立刻刷新
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    applyIndicators(chart, configRef.current, paletteRef.current);
    applyPaneHeights();
    syncOverlay();
    setRevision((value) => value + 1);
  }, [htfEmaMap]);

  // 全量数据（切周期 / 刷新 / 左侧分页前插）
  useEffect(() => {
    if (!candles.length) return;
    if (appliedVersionRef.current === dataVersion) return;
    const chart = chartRef.current;
    if (!chart) return;
    applyData(candles, dataVersion);
  }, [dataVersion, candles, applyData]);

  // 成交明细点击定位：每个请求只执行一次，数据未覆盖目标时间时等待定位窗口到达
  useEffect(() => {
    if (!focusRequest) {
      handledFocusNonceRef.current = null;
      pendingFocusRef.current = null;
      if (focusedTsRef.current !== null) {
        focusedTsRef.current = null;
        scheduleDraw();
      }
      return;
    }
    if (handledFocusNonceRef.current === focusRequest.nonce) return;
    pendingFocusRef.current = focusRequest;
    applyFocus();
  }, [focusRequest, dataVersion, applyFocus, scheduleDraw]);

  // 增量更新最后一根未收盘 K 线
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !candles.length) return;
    if (appliedVersionRef.current !== dataVersion) return;
    chart.updateData(candles[candles.length - 1]);
    syncOverlay();
    // 纵轴区间可能随新价变化，副图参考线标签要跟着重画
    scheduleDraw();
  }, [candles, dataVersion, scheduleDraw]);

  // 成交标记：缩放、滚动、换周期、换策略后按图表坐标重绘
  useEffect(() => {
    const handle = requestAnimationFrame(() => {
      drawMarkers();
      refreshHover();
    });
    return () => cancelAnimationFrame(handle);
  }, [drawMarkers, refreshHover, revision, dataVersion, markers, signalMarkers, markerColor, priceLines]);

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
    if (config.ema.enabled) {
      pushOverlay(
        'EMA',
        config.ema.periods.map((period, i) => emaLineColorFor(period, i)),
        config.ema.periods,
        1,
      );
    }
    if (config.ema.htf?.enabled) {
      const data = readIndicator(chart, 'candle_pane', 'HTF_EMA', activeIndex);
      if (data) {
        const { timeframe: htfTimeframeId, period: htfPeriodValue } =
          config.ema.htf;
        const label = `${getTimeframeSpec(htfTimeframeId).label} EMA${htfPeriodValue}`;
        const figureKey = data.figures[0]?.key ?? 'htfEma';
        blocks[0].lines.push({
          title: `${label}（大周期已收盘）`,
          items: [
            {
              label,
              value: fixed(data.row[figureKey], 1),
              color: palette.htfEma,
            },
          ],
        });
      }
    }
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
    /** 主图叠加（DC / KC / ENE / 一目 / 鳄鱼线）共用：按图例顺序取颜色、数值保留 1 位小数 */
    const pushChannelOverlay = (
      name: string,
      enabled: boolean,
      title: string,
      colors: string[],
      labels: string[],
    ) => {
      if (!enabled) return;
      const data = readIndicator(chart, 'candle_pane', name, activeIndex);
      if (!data) return;
      blocks[0].lines.push({
        title,
        items: data.figures.map((figure, index) => ({
          label: labels[index] ?? figure.title.replace(/:\s*$/, ''),
          value: fixed(data.row[figure.key], 1),
          color: colors[index % colors.length],
        })),
      });
    };

    pushChannelOverlay(
      'DC',
      config.dc.enabled,
      `DC(${config.dc.period})`,
      palette.dc,
      ['DC上轨', 'DC下轨'],
    );
    pushChannelOverlay(
      'KC',
      config.kc.enabled,
      `KC(${config.kc.period},${config.kc.atrPeriod},${config.kc.mult})`,
      palette.kc,
      ['KC上轨', 'KC中轨', 'KC下轨'],
    );
    pushChannelOverlay(
      'ENE',
      config.ene.enabled,
      `ENE(${config.ene.period},${config.ene.pct}%)`,
      palette.ene,
      ['ENE上轨', 'ENE中轨', 'ENE下轨'],
    );
    if (config.sar.enabled) {
      const data = readIndicator(chart, 'candle_pane', 'SAR', activeIndex);
      if (data) {
        const items = data.figures
          .map((figure, index) => {
            const value = data.row[figure.key];
            if (typeof value !== 'number' || !Number.isFinite(value)) return null;
            return {
              label: figure.key === 'sarLong' ? 'SAR多' : 'SAR空',
              value: fixed(value, 1),
              color: palette.sar[index % palette.sar.length],
            };
          })
          .filter((item): item is LegendItem => item !== null);
        if (items.length) {
          blocks[0].lines.push({
            title: `SAR(${config.sar.step},${config.sar.max})`,
            items,
          });
        }
      }
    }
    pushChannelOverlay(
      'ICHIMOKU',
      config.ichimoku.enabled,
      '一目(9,26,52)',
      palette.ichimoku,
      ['转换线', '基准线', '先行带A', '先行带B'],
    );
    pushChannelOverlay(
      'ALLIGATOR',
      config.alligator.enabled,
      '鳄鱼线(13,8,5)',
      palette.alligator,
      ['颚', '齿', '唇'],
    );
    pushChannelOverlay(
      'VPVR',
      config.vpvr.enabled,
      'VPVR(96,24,70%)',
      [palette.vpvr[0], palette.vpvr[1], palette.vpvr[1]],
      ['POC', 'VAH', 'VAL'],
    );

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
    // 盈亏净值副图：十字光标所在的这根 K 线对应多少盈亏净值，直接显示在图例里
    if (equityMap) {
      pushSubPane(EQUITY_PANE_ID, 'EQUITY', [EQUITY_COLOR], '盈亏净值', 2);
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
    if (config.cci.enabled) {
      pushSubPane(
        'pane_cci',
        'CCI',
        palette.cci,
        `CCI(${config.cci.period})`,
        2,
      );
    }
    if (config.adx.enabled) {
      pushSubPane(
        'pane_adx',
        'ADX',
        palette.adx,
        `ADX(${config.adx.period})`,
        2,
      );
    }
    if (config.atr.enabled) {
      pushSubPane(
        'pane_atr',
        'ATR',
        palette.atr,
        `ATR(${config.atr.period})`,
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
    if (config.obv.enabled) {
      pushSubPane('pane_obv', 'OBV', palette.obv, 'OBV', 0);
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

  // 主图图例右侧给价格轴留出的宽度
  const markerAxisWidth = axisTag?.axisWidth ?? 60;

  // hover 卡片：避开十字光标（向右下偏移），靠近边缘时翻转到另一侧；
  // 带订单阶梯的开仓点优先放左侧，避免卡片盖住从开仓点向右延伸的阶梯线
  const tipWidth = 272;
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!markerHover || !card) {
      setTipHeight(0);
      return;
    }
    const measure = () => setTipHeight(card.offsetHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    return () => observer.disconnect();
  }, [markerHover]);
  const tipLeft = markerHover
    ? (() => {
        const shellWidth = containerRef.current?.clientWidth ?? 0;
        const shellHeight = containerRef.current?.clientHeight ?? 0;
        const margin = 6;
        const cardHeight = tipHeight || 176;
        const belowTop = markerHover.y + 16;
        const aboveTop = markerHover.y - cardHeight - 16;
        // 下方放不下时优先翻到标记上方，仍放不下就贴底/贴顶，保证卡片完整可见
        let top =
          belowTop + cardHeight <= shellHeight - margin
            ? belowTop
            : aboveTop >= margin
              ? aboveTop
              : shellHeight - cardHeight - margin;
        top = Math.max(margin, Math.min(top, shellHeight - cardHeight - margin));
        const hasLadder =
          markerHover.kind === 'entry' &&
          Boolean(markerHover.marker.orderLadder?.length);
        if (hasLadder) {
          const leftCandidate = markerHover.x - tipWidth - 18;
          return {
            left:
              leftCandidate >= 6
                ? leftCandidate
                : Math.max(6, Math.min(shellWidth - tipWidth - 6, markerHover.x + 18)),
            top,
          };
        }
        const right = markerHover.x + 18;
        const left =
          right + tipWidth > shellWidth
            ? Math.max(6, markerHover.x - tipWidth - 18)
            : right;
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

      {loadingOlder ? (
        <div className="chart-older-hint">
          <LoaderCircle className="ui-icon animate-spin" size={12} />
          正在加载更早 K 线…
        </div>
      ) : null}

      {legendBlocks.map((block) => {
        const isMain = block.paneId === 'candle_pane';
        return (
          <div
            className={isMain ? 'legend legend-main' : 'legend'}
            key={block.paneId}
            style={
              isMain
                ? { top: block.top + 4, right: markerAxisWidth + 8 }
                : { top: block.top + 4 }
            }
          >
            {block.ohlc ? (
              <>
                <div className="legend-line">
                  <span className="legend-symbol">BTC/USDT 永续</span>
                  <span className="legend-time">{block.ohlc.time}</span>
                </div>
                <div className="legend-second-row">
                  <div className="legend-quote">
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
                </div>
                {((markers && markers.length) ||
                  (signalMarkers && signalMarkers.length)) ? (
                  <div className="legend-marker-row">
                    {markers && markers.length ? (
                      <div className="marker-legend">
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
                        {markers.some((marker) => marker.entryHardStop) ? (
                          <span className="marker-legend-item">
                            <MarkerLegendIcon kind="open" side="long" hardStop />
                            开仓带「止」= 该轮后续触发硬止损
                          </span>
                        ) : null}
                        {markers.some((marker) => marker.reason === 'stop') ? (
                          <span className="marker-legend-item">
                            <MarkerLegendIcon kind="close" side="long" hardStop />
                            橙色方块带「止」= 硬止损平仓
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                    {signalMarkers && signalMarkers.length ? (
                      <div className="marker-legend">
                        <span className="marker-legend-item">
                          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
                            <polygon
                              points="7,2 12,7 7,12 2,7"
                              fill="#0b0e14"
                              stroke="#f0a020"
                              strokeWidth="1.6"
                            />
                          </svg>
                          趋势/反转信号 K 线（绿多红空，hover 看说明）
                        </span>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </>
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
        );
      })}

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

      {markerHover ? (
        <div
          className="marker-tip"
          ref={cardRef}
          style={{ left: tipLeft.left, top: tipLeft.top, width: tipWidth }}
        >
          {markerHover.kind === 'signal' ? (
            <>
              <div className="marker-tip-head">
                <span
                  className={`marker-tip-side ${markerHover.signal.side} signal`}
                >
                  {markerHover.signal.side === 'long' ? '趋势多' : '趋势空'}
                </span>
                <span className="marker-tip-title">
                  {markerHover.signal.label}
                </span>
              </div>
              <div className="marker-tip-row">
                <span>信号 K 线</span>
                <b>{legendTime(markerHover.signal.ts)}</b>
              </div>
              <p className="marker-tip-market-detail">
                {markerHover.signal.note}
              </p>
            </>
          ) : (
            <>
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
              {markerHover.kind === 'entry'
                ? markerHover.marker.open
                  ? '开仓依据 · 持仓中'
                  : markerHover.marker.entryHardStop
                    ? '开仓依据 · 后续硬止损'
                    : '开仓依据'
                : markerHover.marker.reason === 'stop'
                  ? '平仓结算 · 硬止损'
                  : '平仓结算'}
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
          {markerHover.marker.open ? (
            <div className="marker-tip-row">
              <span>持仓中</span>
              <b>{legendTime(markerHover.marker.exitTs)}</b>
              <em>{fixed(markerHover.marker.exitPrice, 1)}</em>
            </div>
          ) : (
            <div className="marker-tip-row">
              <span>{markerHover.marker.side === 'long' ? '平多' : '平空'}</span>
              <b>{legendTime(markerHover.marker.exitTs)}</b>
              <em>{fixed(markerHover.marker.exitPrice, 1)}</em>
            </div>
          )}
          {typeof markerHover.marker.layers === 'number' ? (
            <div className="marker-tip-row">
              <span>持仓层数</span>
              <b>
                {markerHover.marker.layers}
                {typeof markerHover.marker.maxLayers === 'number'
                  ? ` / ${markerHover.marker.maxLayers} 层`
                  : ' 层'}
              </b>
              {typeof markerHover.marker.addCount === 'number' ? (
                <em>加仓 {markerHover.marker.addCount} 次</em>
              ) : null}
            </div>
          ) : null}
          {markerHover.marker.market ? (
            <div className="marker-tip-row">
              <span>市场</span>
              <b
                className={`marker-tip-market ${
                  markerHover.marker.market.label === 'range' ? 'range' : 'trend'
                }`}
              >
                {markerHover.marker.market.label === 'range' ? '震荡市' : '趋势市'}
              </b>
              <em>
                {`${markerHover.marker.market.bandPct ?? '--'}% 分位`}
              </em>
            </div>
          ) : null}
          {markerHover.marker.market ? (
            <p className="marker-tip-market-detail">
              {markerHover.marker.market.text}
            </p>
          ) : null}
          {markerHover.marker.reason ? (
            <div className="marker-tip-row">
              <span>平仓原因</span>
              <b>
                {markerHover.marker.reasonLabel ??
                  REASON_TEXT[markerHover.marker.reason]}
              </b>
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
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
