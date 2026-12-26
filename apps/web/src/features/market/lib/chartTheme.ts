import { EMA_PERIOD_PRESETS } from './indicators';
import {
  CandleType,
  LineType,
  PolygonType,
  TooltipShowRule,
  TooltipShowType,
  YAxisPosition,
  YAxisType,
  type DeepPartial,
  type Styles,
} from 'klinecharts';

/** 坐标轴 / 价格刻度 / 十字光标标签只展示数字与时间，统一使用等宽数字字体 */
const FONT =
  '"JetBrains Mono Variable", "Geist Variable", ui-monospace, monospace';

export type Theme = 'light' | 'dark';
export type ColorMode = 'green-up' | 'red-up';

export interface Palette {
  chartBg: string;
  grid: string;
  axisText: string;
  border: string;
  crosshair: string;
  tagBg: string;
  tagText: string;
  up: string;
  down: string;
  upVol: string;
  downVol: string;
  /** 副图参考线（KDJ 80/50/20、RSI 70/30）的虚线颜色 */
  guide: string;
  /** RSI 中性区分档色带 */
  guideBand: string;
  ema: string[];
  /** 跨周期 EMA 线颜色（在主图以虚线叠加） */
  htfEma: string;
  ma: string[];
  boll: string[];
  dc: string[];
  kc: string[];
  ene: string[];
  sar: string[];
  ichimoku: string[];
  /** 一目云层填充色：[先行带 A ≥ B, 先行带 A < B] */
  ichimokuCloud: [string, string];
  alligator: string[];
  /** VPVR 图例颜色：[POC, VAH / VAL] */
  vpvr: string[];
  /** VPVR 直方图与水平线颜色 */
  vpvrBars: { inArea: string; outArea: string; poc: string; level: string };
  rsi: string[];
  macd: string[];
  kdj: string[];
  cci: string[];
  adx: string[];
  atr: string[];
  vol: string[];
  td: string[];
  obv: string[];
}

/** 主图 EMA 周期线颜色（按已选周期排序后的第 N 条线取对应颜色；IndicatorBar 菜单色条复用） */
export const EMA_LINE_COLORS = [
  '#30d2b3',
  '#ffb400',
  '#28afe3',
  '#b2df8a',
  '#ed4a54',
  '#e848b9',
  '#b07cf5',
  '#ff9f43',
  '#7dd3fc',
  '#f472b6',
  '#a3e635',
  '#facc15',
];

/**
 * EMA 周期 → 固定线条颜色：每个常用周期（EMA5 / EMA10 / … / EMA1280）始终使用同一颜色，
 * 不随同时勾选的其他周期改变；自定义周期按其在已选列表中的序号回退取色。
 */
export function emaLineColorFor(period: number, fallbackIndex = 0): string {
  const presetIndex = EMA_PERIOD_PRESETS.indexOf(period);
  const colorIndex = presetIndex >= 0 ? presetIndex : fallbackIndex;
  return EMA_LINE_COLORS[colorIndex % EMA_LINE_COLORS.length];
}

const INDICATOR_COLORS = {
  ema: EMA_LINE_COLORS,
  rsi: ['#30d2b3', '#ffb400', '#e848b9'],
  kdj: ['#30d2b3', '#ffb400', '#e848b9'],
  macd: ['#30d2b3', '#ffb400'],
  cci: ['#30d2b3'],
  adx: ['#b07cf5'],
};

/** 主题 + 涨跌配色 → 画布调色板 */
export function createPalette(theme: Theme, colorMode: ColorMode): Palette {
  const light = theme === 'light';
  // 新版 AICoin：绿涨 #26A380 / 红跌 #CF3E3E
  const up = colorMode === 'green-up' ? '#26a380' : '#cf3e3e';
  const down = colorMode === 'green-up' ? '#cf3e3e' : '#26a380';
  const volUp = colorMode === 'green-up' ? '#31a853' : '#cc1313';
  const volDown = colorMode === 'green-up' ? '#cc1313' : '#31a853';

  return {
    chartBg: light ? '#ffffff' : '#111111',
    grid: light ? '#f2f3f5' : '#1a1b1f',
    axisText: light ? '#8c96a3' : '#747a8a',
    border: light ? '#e7e7e7' : '#1a1b1f',
    crosshair: '#747a8a',
    tagBg: '#59677b',
    tagText: '#c4c7cc',
    up,
    down,
    upVol: volUp,
    downVol: volDown,
    // 参考线取 AiCoin 的灰白虚线（深色盘面上约 #565656），色带是 30–70 的暗紫
    guide: light ? 'rgba(18, 24, 34, 0.22)' : 'rgba(255, 255, 255, 0.30)',
    guideBand: light ? 'rgba(139, 0, 139, 0.10)' : 'rgba(139, 0, 139, 0.27)',
    ema: INDICATOR_COLORS.ema,
    htfEma: light ? '#111111' : '#ffffff',
    ma: light
      ? ['#555b66', '#c9a227', '#28afe3', '#2abb93']
      : ['#dddddd', '#ded645', '#b2df8a', '#28afe3'],
    boll: ['#8c96a3', '#ded645', '#8c96a3'],
    dc: ['#b07cf5', '#b07cf5'],
    kc: ['#ff9f43', '#8c96a3', '#ff9f43'],
    ene: ['#28afe3', '#8c96a3', '#28afe3'],
    // SAR 点在价格下方为多头、上方为空头，跟随涨跌配色
    sar: [up, down],
    // 一目：转换线 / 基准线 / 先行带 A / 先行带 B；云层用低透明度填充
    ichimoku: ['#ffb400', '#28afe3', '#26a380', '#cf3e3e'],
    ichimokuCloud: light
      ? ['rgba(38, 163, 128, 0.16)', 'rgba(207, 62, 62, 0.13)']
      : ['rgba(50, 240, 140, 0.14)', 'rgba(232, 70, 58, 0.14)'],
    // 鳄鱼线：颚（蓝）/ 齿（红）/ 唇（绿）
    alligator: ['#28afe3', '#ed4a54', '#2abb93'],
    vpvr: ['#ffb400', '#28afe3'],
    vpvrBars: {
      inArea: light ? 'rgba(245, 158, 11, 0.62)' : 'rgba(245, 158, 11, 0.58)',
      outArea: light ? 'rgba(148, 163, 184, 0.42)' : 'rgba(148, 163, 184, 0.32)',
      poc: 'rgba(217, 119, 6, 0.95)',
      level: '#28afe3',
    },
    rsi: INDICATOR_COLORS.rsi,
    macd: INDICATOR_COLORS.macd,
    kdj: INDICATOR_COLORS.kdj,
    cci: INDICATOR_COLORS.cci,
    adx: INDICATOR_COLORS.adx,
    atr: ['#30d2b3'],
    vol: light ? ['#2abb93', '#ffb400'] : ['#dddddd', '#ded645'],
    // TD：买入结构 / 卖出结构 / 买入计数 / 卖出计数
    td: [up, down, '#ffb400', '#b07cf5'],
    obv: ['#28afe3'],
  };
}

/** AICoin 盘面样式：实心蜡烛、1px 网格、虚线十字光标、无浮动 tooltip */
export function createChartStyles(
  theme: Theme,
  colorMode: ColorMode,
): DeepPartial<Styles> {
  const palette = createPalette(theme, colorMode);

  const axisText = {
    color: palette.axisText,
    size: 12,
    family: FONT,
    weight: 'normal',
    marginStart: 6,
    marginEnd: 6,
  };

  const crosshairTag = {
    show: true,
    style: PolygonType.Fill,
    color: '#ffffff',
    size: 12,
    family: FONT,
    weight: 'normal',
    borderStyle: LineType.Solid,
    borderSize: 0,
    borderColor: 'transparent',
    borderRadius: 2,
    backgroundColor: palette.tagBg,
    paddingLeft: 4,
    paddingRight: 4,
    paddingTop: 2,
    paddingBottom: 2,
  };

  return {
    grid: {
      show: true,
      horizontal: {
        show: true,
        color: palette.grid,
        size: 1,
        style: LineType.Solid,
        dashedValue: [1, 1],
      },
      vertical: {
        show: true,
        color: palette.grid,
        size: 1,
        style: LineType.Solid,
        dashedValue: [1, 1],
      },
    },
    candle: {
      type: CandleType.CandleSolid,
      bar: {
        upColor: palette.up,
        downColor: palette.down,
        noChangeColor: palette.axisText,
        upBorderColor: palette.up,
        downBorderColor: palette.down,
        noChangeBorderColor: palette.axisText,
        upWickColor: palette.up,
        downWickColor: palette.down,
        noChangeWickColor: palette.axisText,
      },
      priceMark: {
        show: true,
        high: {
          show: true,
          color: palette.axisText,
          textOffset: 6,
          textSize: 11,
          textFamily: FONT,
          textWeight: 'normal',
        },
        low: {
          show: true,
          color: palette.axisText,
          textOffset: 6,
          textSize: 11,
          textFamily: FONT,
          textWeight: 'normal',
        },
        last: {
          show: true,
          upColor: palette.up,
          downColor: palette.down,
          noChangeColor: palette.axisText,
          line: { show: true, style: LineType.Dashed, dashedValue: [4, 6], size: 1 },
          // 当前价标签改由外层 DOM 绘制（带收盘倒计时），这里只保留虚线
          text: { show: false },
        },
      },
      tooltip: {
        showRule: TooltipShowRule.None,
        showType: TooltipShowType.Standard,
        icons: [],
      },
    },
    indicator: {
      ohlc: {
        upColor: palette.up,
        downColor: palette.down,
        noChangeColor: palette.axisText,
      },
      bars: [
        {
          upColor: palette.upVol,
          downColor: palette.downVol,
          noChangeColor: palette.axisText,
        },
      ],
      lines: [
        {
          color: palette.ema[0],
          size: 1.5,
          style: LineType.Solid,
          smooth: false,
          dashedValue: [2, 2],
        },
      ],
      lastValueMark: { show: false },
      tooltip: {
        showRule: TooltipShowRule.None,
        showType: TooltipShowType.Standard,
        icons: [],
      },
    },
    xAxis: {
      show: true,
      size: 22,
      axisLine: { show: false, color: palette.border, size: 1 },
      tickLine: { show: false, color: palette.border, size: 1, length: 3 },
      tickText: axisText,
    },
    yAxis: {
      show: true,
      size: 60,
      position: YAxisPosition.Right,
      type: YAxisType.Normal,
      inside: false,
      reverse: false,
      axisLine: { show: true, color: palette.border, size: 1 },
      tickLine: { show: false, color: palette.border, size: 1, length: 3 },
      tickText: axisText,
    },
    separator: {
      size: 1,
      color: palette.border,
      fill: true,
      activeBackgroundColor: palette.grid,
    },
    crosshair: {
      show: true,
      horizontal: {
        show: true,
        line: {
          show: true,
          style: LineType.Dashed,
          dashedValue: [4, 6],
          size: 1,
          color: palette.crosshair,
        },
        text: crosshairTag,
      },
      vertical: {
        show: true,
        line: {
          show: true,
          style: LineType.Dashed,
          dashedValue: [4, 6],
          size: 1,
          color: palette.crosshair,
        },
        text: crosshairTag,
      },
    },
  };
}
