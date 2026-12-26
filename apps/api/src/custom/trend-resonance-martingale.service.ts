import { Injectable, Logger } from '@nestjs/common';
import { MarketService } from '../market/market.service';
import { STRATEGY_START_TS, windowDays } from '../backtest/window';
import { OkxMetricsService } from '../sentiment/okx-metrics.service';
import {
  MARTINGALE_START_BALANCE,
  type MartingaleCandle,
  type MartingaleMarginMode,
  type MartingaleResult,
} from './martingale-engine';
import {
  baseNotionalOf,
  buildTrendResonanceContext,
  layerWeightsOf,
  runTrendResonanceMartingale,
  type TrendResonanceConfig,
  type TrendResonanceContext,
  type TrendResonanceDirectionFilter,
  type TrendResonanceEntryTimeframe,
} from './trend-resonance-martingale-engine';

const CACHE_TTL = 30 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const BAR_MS = 15 * 60_000;
const HOUR_MS = 60 * 60_000;
/** 4H 指标预热：EMA200 约需 200 根 4H（约 33 天），多取 180 天 */
const PRELOAD_4H_DAYS = 180;
/** 1H ATR(14) 预热：多取 7 天 */
const PRELOAD_1H_DAYS = 7;
const WARMUP_BARS = 60;
const FEE_RATE = 0.0005;
const MAINTENANCE_MARGIN_RATE = 0.005;
const DEFAULT_LEVERAGE = 10;
export const TREND_RESONANCE_LEVERAGE_OPTIONS = [3, 5, 8, 10] as const;
export const TREND_RESONANCE_MARGIN_BUDGET_OPTIONS = [10_000, 20_000] as const;
export const TREND_RESONANCE_LAYER_OPTIONS = [5, 8, 10] as const;
export const TREND_RESONANCE_TAKE_PROFIT_OPTIONS = [1, 1.2, 1.5, 2, 3] as const;
/** 硬止损档位（%）：0 = 不设，由全仓强平兜底；回测显示 5% / 8% 过于容易被扫，10%–15% 更可用 */
export const TREND_RESONANCE_STOP_LOSS_OPTIONS = [0, 5, 8, 10, 12, 15] as const;

export type TrendResonanceSchemeId = 'TM1' | 'TM2' | 'TM3' | 'TM4' | 'TM5' | 'TM6';

interface SchemeSpec {
  id: TrendResonanceSchemeId;
  label: string;
  shortLabel: string;
  category: string;
  summary: string;
  rules: string[];
  base: Pick<
    TrendResonanceConfig,
    | 'multiplier'
    | 'fibSequence'
    | 'atr1hMultiple'
    | 'directionFilter'
    | 'adxRangeMax'
    | 'entryTimeframe'
    | 'rsiBuyMax'
    | 'rsiSellMin'
    | 'midBandExit'
  >;
}

const DIRECTION_LABELS: Record<TrendResonanceDirectionFilter, string> = {
  ema200: '4H 收盘 vs EMA200 单向过滤',
  ema200_range_both: '4H 收盘 vs EMA200 + ADX < 25 双向',
  ema50_cross: '4H EMA50 / EMA200 方向',
  ema50_200: '4H EMA50 / EMA200 + 收盘同向',
  ema50_200_adx: '4H EMA50 / EMA200 + ADX(14) 趋势 / 震荡',
};

const SCHEME_SPECS: SchemeSpec[] = [
  {
    id: 'TM1',
    label: 'TM1 · 图示基础版 1.5x',
    shortLabel: '图示基础版 1.5x',
    category: '图示原味',
    summary:
      '完全按图示主线落地：4H 收盘价相对 EMA200 定大方向（上方只做多、下方只做空），15m 当根收盘实体跌破布林下轨且 RSI(14) < 30、下一根 15m 收阳确认时开首单（做空镜像）；沿不利方向按上一根已收盘 1H ATR(14) × 2 加仓，温和 1.5x 倍率、默认最多 5 层；持仓均价盈利达到所选止盈档位（默认 1.2%）整轮全平，自选硬止损默认不设、由全仓强平兜底。',
    rules: [
      '4H 方向过滤：每根已收盘 4H K 线看收盘价与 EMA200，收盘 > EMA200 只允许做多、收盘 < EMA200 只允许做空，屏蔽逆势单。',
      '15m 首单确认：当根收盘跌破布林下轨且 RSI(14) < 30，下一根 15m 收阳（收盘 > 开盘）时按确认根收盘价做多；做空镜像为上破上轨且 RSI(14) > 70、下一根收阴确认。',
      '加仓间距：上一根已收盘 1H ATR(14) × 2（USDT 价格距离），沿不利方向相对当前持仓均价触发；每层名义 ×1.5（首单起 1 / 1.5 / 2.25 / 3.375 / 5.0625）。',
      '止盈：相对持仓均价 + 所选止盈档位（默认 1.2%，可选 1 / 1.2 / 1.5 / 2 / 3%）整轮全平；不设中轨回归离场。',
      '风控：可选硬止损（默认不设，可选 5 / 8 / 10 / 12 / 15%），全仓模式下由 100,000 USDT 权益共同担保，按维持保证金率 0.5% 逐根重算强平价；8h 资金费逐期计费。',
    ],
    base: {
      multiplier: 1.5,
      fibSequence: false,
      atr1hMultiple: 2,
      directionFilter: 'ema200',
      adxRangeMax: 25,
      entryTimeframe: '15m',
      rsiBuyMax: 30,
      rsiSellMin: 70,
      midBandExit: false,
    },
  },
  {
    id: 'TM2',
    label: 'TM2 · 斐波那契 1-1-2-3-5',
    shortLabel: '斐波那契 1-1-2-3-5',
    category: '图示原味',
    summary:
      '图示加仓序列的斐波那契版本：方向过滤、15m 布林 + RSI 极值确认、1H ATR(14) × 2 动态间距与 TM1 一致，把 1.5x 等比加仓换成 1-1-2-3-5（8 / 10 层自动延长为 8 / 13 / 21 / 34 / 55）斐波那契名义权重；资金需求比 2x 经典马丁低 80% 以上，默认 5 层、固定止盈（默认 1.2%）、自选硬止损默认不设。',
    rules: [
      '4H 方向过滤：收盘 > EMA200 只做多、收盘 < EMA200 只做空。',
      '15m 首单确认：实体跌破下轨 + RSI(14) < 30，下一根收阳做多；上破上轨 + RSI(14) > 70，下一根收阴做空。',
      '加仓间距：上一根已收盘 1H ATR(14) × 2；每层名义按斐波那契序列 1 / 1 / 2 / 3 / 5 / 8 / 13 / 21 / 34 / 55 分配，5 层合计权重 12，首单名义相对等比倍率更小、摊均价更平缓。',
      '止盈：相对持仓均价 + 所选止盈档位（默认 1.2%）整轮全平；不设中轨回归离场。',
      '风控：可选硬止损（默认不设），全仓 / 逐仓与 8h 资金费口径同 TM1。',
    ],
    base: {
      multiplier: 1.4,
      fibSequence: true,
      atr1hMultiple: 2,
      directionFilter: 'ema200',
      adxRangeMax: 25,
      entryTimeframe: '15m',
      rsiBuyMax: 30,
      rsiSellMin: 70,
      midBandExit: false,
    },
  },
  {
    id: 'TM3',
    label: 'TM3 · 中轨回归 1.4x',
    shortLabel: '中轨回归 1.4x',
    category: '稳健中轨',
    summary:
      '在图示基础上启用「价格回归布林带中轨即平仓」：4H EMA200 单向过滤 + 15m 布林 / RSI 极值确认首单、1H ATR(14) × 2 间距、1.4x 温和加仓、默认 5 层；离场为「均价达到所选止盈档位」或「价格回归上一根 15m 布林带中轨且位于盈利方向」先到先平，显著降低长期浮亏与回撤（回测含浮亏最大回撤约 12%–23%），胜率约 85%。',
    rules: [
      '4H 方向过滤：收盘 > EMA200 只做多、收盘 < EMA200 只做空。',
      '15m 首单确认：实体跌破下轨 + RSI(14) < 30，下一根收阳做多；上破上轨 + RSI(14) > 70，下一根收阴做空。',
      '加仓间距：上一根已收盘 1H ATR(14) × 2；每层名义 ×1.4，默认最多 5 层（可切 8 / 10 层）。',
      '离场：相对持仓均价 + 所选止盈档位（默认 1.2%）整轮全平；若价格先回归上一根已收盘 15m 布林带中轨且中轨位于盈利方向（多头中轨 > 均价 / 空头中轨 < 均价），按中轨价先平仓锁定利润。',
      '风控：可选硬止损（默认不设）；中轨回归已经会缩短持仓时间，过紧的硬止损反而容易把即将回归的仓位扫掉。',
    ],
    base: {
      multiplier: 1.4,
      fibSequence: false,
      atr1hMultiple: 2,
      directionFilter: 'ema200',
      adxRangeMax: 25,
      entryTimeframe: '15m',
      rsiBuyMax: 30,
      rsiSellMin: 70,
      midBandExit: true,
    },
  },
  {
    id: 'TM4',
    label: 'TM4 · 中轨回归 1.3x',
    shortLabel: '中轨回归 1.3x',
    category: '稳健中轨',
    summary:
      '与 TM3 相同的「4H EMA200 单向 + 15m 布林 / RSI 极值确认 + 1H ATR(14) × 2 + 中轨回归离场」，把加仓倍率降到 1.3x、首单名义更大、加仓更保守：资金需求更低、摊低均价能力更弱但单轮恢复更快；默认 5 层、固定止盈（默认 1.2%）+ 中轨回归先到先平，自选硬止损默认不设。',
    rules: [
      '4H 方向过滤：收盘 > EMA200 只做多、收盘 < EMA200 只做空。',
      '15m 首单确认：实体跌破下轨 + RSI(14) < 30，下一根收阳做多；上破上轨 + RSI(14) > 70，下一根收阴做空。',
      '加仓间距：上一根已收盘 1H ATR(14) × 2；每层名义 ×1.3，默认最多 5 层。',
      '离场：均价达到所选止盈档位，或价格回归上一根已收盘 15m 布林中轨且位于盈利方向，先到先平。',
      '风控：可选硬止损（默认不设），全仓 / 逐仓与 8h 资金费口径同 TM1。',
    ],
    base: {
      multiplier: 1.3,
      fibSequence: false,
      atr1hMultiple: 2,
      directionFilter: 'ema200',
      adxRangeMax: 25,
      entryTimeframe: '15m',
      rsiBuyMax: 30,
      rsiSellMin: 70,
      midBandExit: true,
    },
  },
  {
    id: 'TM5',
    label: 'TM5 · EMA50/200 + ADX 共振',
    shortLabel: 'EMA50/200 + ADX 共振',
    category: '多周期共振',
    summary:
      '完整落地图示「4H EMA50 & EMA200 + ADX(14)」：ADX(14) ≥ 25 且 EMA50 > EMA200、收盘 > EMA200 时只允许做多（做空镜像）；ADX(14) < 25 视为无明显强趋势的宽幅震荡市，允许上下轨两侧双向抄底 / 追顶；15m 布林实体破轨 + RSI 极值 + 下一根 K 线反向确认开首单，1H ATR(14) × 2 间距、1.4x、默认 5 层，固定止盈 + 中轨回归离场。',
    rules: [
      '4H 共振过滤：ADX(14) ≥ 25 时用 EMA50 / EMA200 与收盘位置确认强趋势方向，只顺势开首单；ADX(14) < 25 判为宽幅震荡，多空两侧信号都允许。',
      '15m 首单确认：实体跌破下轨 + RSI(14) < 30，下一根收阳做多；上破上轨 + RSI(14) > 70，下一根收阴做空。',
      '加仓间距：上一根已收盘 1H ATR(14) × 2；每层名义 ×1.4，默认最多 5 层。',
      '离场：均价达到所选止盈档位，或价格回归上一根已收盘 15m 布林中轨且位于盈利方向，先到先平（震荡双向会带来更多逆势被套轮次，中轨回归用于缩短持仓）。',
      '风控：可选硬止损（默认不设）；全仓 / 逐仓与 8h 资金费口径同 TM1。',
    ],
    base: {
      multiplier: 1.4,
      fibSequence: false,
      atr1hMultiple: 2,
      directionFilter: 'ema50_200_adx',
      adxRangeMax: 25,
      entryTimeframe: '15m',
      rsiBuyMax: 30,
      rsiSellMin: 70,
      midBandExit: true,
    },
  },
  {
    id: 'TM6',
    label: 'TM6 · 1H 确认中轨回归',
    shortLabel: '1H 确认中轨回归',
    category: '1H 确认',
    summary:
      '把入场确认从 15m 提升到 1H：4H 用 EMA50 / EMA200 + ADX(14) 判方向（ADX < 25 宽幅震荡双向），1H 收盘实体跌破布林下轨且 RSI(14) < 30、下一根 1H 收阳确认时开首单（做空镜像）；加仓间距仍用 1H ATR(14) × 2、1.3x 温和倍率、默认 5 层；离场为固定止盈（默认 1.2%）或回归 15m 布林中轨先到先平。信号更少更稳，适合不想频繁交易的口径。',
    rules: [
      '4H 方向过滤：ADX(14) ≥ 25 时按 EMA50 / EMA200 只顺势；ADX(14) < 25 宽幅震荡双向允许。',
      '1H 首单确认：1H 收盘跌破布林下轨且 RSI(14) < 30，下一根 1H 收阳时按确认根收盘价做多；上破上轨且 RSI(14) > 70、下一根 1H 收阴做空。',
      '加仓间距：上一根已收盘 1H ATR(14) × 2；每层名义 ×1.3，默认最多 5 层。',
      '离场：均价达到所选止盈档位，或回归上一根 15m 布林中轨且位于盈利方向先到先平。',
      '风控：可选硬止损（默认不设），全仓 / 逐仓与 8h 资金费口径同 TM1。',
    ],
    base: {
      multiplier: 1.3,
      fibSequence: false,
      atr1hMultiple: 2,
      directionFilter: 'ema50_200_adx',
      adxRangeMax: 25,
      entryTimeframe: '1h',
      rsiBuyMax: 30,
      rsiSellMin: 70,
      midBandExit: true,
    },
  },
];

export interface TrendResonanceSignalView {
  ts: number;
  side: 'long' | 'short';
  label: string;
  note: string;
}

export interface TrendResonanceSchemeView {
  id: TrendResonanceSchemeId;
  label: string;
  shortLabel: string;
  category: string;
  summary: string;
  rules: string[];
  params: {
    directionFilter: TrendResonanceDirectionFilter;
    directionLabel: string;
    adxRangeMax: number;
    entryTimeframe: TrendResonanceEntryTimeframe;
    atr1hMultiple: number;
    multiplier: number;
    fibSequence: boolean;
    maxLayers: number;
    layerWeights: number[];
    layerNotionals: number[];
    totalNotional: number;
    midBandExit: boolean;
    takeProfitPct: number;
    stopLossPct: number | null;
    leverage: number;
    marginMode: MartingaleMarginMode;
    marginBudget: number;
    rsiBuyMax: number;
    rsiSellMin: number;
  };
  signals: TrendResonanceSignalView[];
  result: MartingaleResult;
  yearly: { year: number; pnl: number; trades: number }[];
  exitSummary: {
    tp: number;
    midBand: number;
    stop: number;
    liquidation: number;
  };
  fees: number;
  orders: number;
  flatRatioPct: number;
}

export interface TrendResonanceResponse {
  days: number;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  barTs: number;
  generatedAt: number;
  label: string;
  summary: string;
  params: {
    principal: number;
    leverage: number;
    marginMode: MartingaleMarginMode;
    marginBudget: number;
    maxLayers: number;
    takeProfitPct: number;
    stopLossPct: number | null;
    feeRate: number;
    maintenanceMarginRate: number;
    atrPeriod: number;
    adxRangeMax: number;
    rsiBuyMax: number;
    rsiSellMin: number;
  };
  leverageOptions: readonly number[];
  marginBudgetOptions: readonly number[];
  layerOptions: readonly number[];
  takeProfitOptions: readonly number[];
  stopLossOptions: readonly number[];
  funding: {
    points: number;
    from: number | null;
    to: number | null;
    note: string;
  };
  schemes: TrendResonanceSchemeView[];
  riskNotes: string[];
  overfitNote: string;
}

const RISK_NOTES = [
  '逐根 15m 回放：4H 方向只用已收盘 4H K 线并在 4H 收盘后对后续 15m 生效；1H ATR(14) 只取本根 15m 开盘前已收盘的 1H K 线，避免盘中用到未来数据；首单在确认根收盘价成交。',
  '同一根 15m 内先沿不利方向处理硬止损、加仓与强平，再检查固定止盈与中轨回归，不理想化地用最高最低点事后择优。',
  '全仓强平价按账户钱包余额 + 未实现盈亏 − 已计资金费与维持保证金率 0.5% 简化推导；未模拟滑点、Maker / Taker 差异、盘口深度、阶梯维持保证金、强平手续费与 ADL，手续费统一按 taker 0.05% 双边收取。',
  '不设硬止损的轮次可以长期持有等待均价回归止盈：回测中胜率接近 100% 的配置往往伴随 50%–70% 本金量级的期间浮亏；MTM 最大回撤指按 15m 收盘估值（含浮亏）的最大回撤，评估时必须同时看它而不是只看已实现胜率。',
];

const OVERFIT_NOTE =
  '策略与六套子策略按图示规则固定落地，参数来自 2025-01-01 至 2026-12 全样本回测扫描（方向过滤、1.5×/2×ATR、1.3x–1.5x 与斐波那契、固定止盈 1%–1.5%、中轨回归、硬止损 5%–15%、1 万 / 2 万 U 保证金上限），未做留出样本盲测。该区间 BTC 从约 9.6 万跌到约 5 万，顺 4H 趋势的逆势抄底 / 追顶马丁表现高度依赖这段单边下跌与高波动行情；相邻参数（例如止盈 1.2% vs 1.5%、ATR 1.5× vs 2×）结果可能从大幅盈利变为长期深套，存在明显过拟合与尾部风险，实盘前请务必切换止盈 / 止损 / 保证金 / 层数自行对照，不构成投资建议。';

const SUMMARY =
  '把图示「多周期趋势共振 + 震荡反转马丁」做成一套新的大策略方向（十、多周期趋势共振马丁）：4H 用 EMA50 / EMA200 + ADX(14) 定方向（强趋势只顺势，ADX < 25 宽幅震荡双向），15m 或 1H 用布林带实体破轨 + RSI(14) 极值 + 下一根 K 线反向确认抄底 / 追顶开首单；加仓间距由上一根已收盘 1H ATR(14) × 2 动态决定，倍率用 1.3x–1.5x 温和倍率或斐波那契 1-1-2-3-5 取代 2x 经典马丁；离场为自选止盈档位全平，可选「价格回归布林带中轨即平仓」，并支持自选硬止损。账户固定本金 100,000 USDT、全仓 10x（默认，可选 3x–10x），每轮最大保证金 10,000 / 20,000 USDT 可调，最大 5 / 8 / 10 层。';

function buildSchemeContextKey(
  base: SchemeSpec['base'],
): string {
  return [
    base.directionFilter,
    base.adxRangeMax,
    base.rsiBuyMax,
    base.rsiSellMin,
  ].join('|');
}

function buildSignals(
  candles: MartingaleCandle[],
  context: TrendResonanceContext,
  config: TrendResonanceConfig,
): TrendResonanceSignalView[] {
  const flags = config.entryTimeframe === '1h' ? context.entry1h : context.entry15;
  const list: TrendResonanceSignalView[] = [];
  for (let i = WARMUP_BARS; i < candles.length; i += 1) {
    const dir = context.fourHour[i];
    if (!dir) continue;
    if (flags.long[i] && dir.allowLong && !flags.short[i]) {
      list.push({
        ts: candles[i].timestamp,
        side: 'long',
        label: config.entryTimeframe === '1h' ? '1H 抄底确认' : '15m 抄底确认',
        note:
          config.entryTimeframe === '1h'
            ? '1H 布林带实体跌破下轨 + RSI(14) < 30，下一根 1H 收阳确认；4H 方向过滤允许做多'
            : '15m 收盘跌破布林下轨 + RSI(14) < 30，下一根 15m 收阳确认；4H 方向过滤允许做多',
      });
    } else if (flags.short[i] && dir.allowShort && !flags.long[i]) {
      list.push({
        ts: candles[i].timestamp,
        side: 'short',
        label: config.entryTimeframe === '1h' ? '1H 追顶确认' : '15m 追顶确认',
        note:
          config.entryTimeframe === '1h'
            ? '1H 布林带实体突破上轨 + RSI(14) > 70，下一根 1H 收阴确认；4H 方向过滤允许做空'
            : '15m 收盘突破布林上轨 + RSI(14) > 70，下一根 15m 收阴确认；4H 方向过滤允许做空',
      });
    }
  }
  return list;
}

function buildYearly(
  trades: MartingaleResult['trades'],
): { year: number; pnl: number; trades: number }[] {
  const yearStart = (year: number) =>
    Date.parse(`${year}-01-01T00:00:00+08:00`);
  return [2025, 2026].map((year) => {
    const from = yearStart(year);
    const to = yearStart(year + 1);
    const list = trades.filter((trade) => trade.exitTs >= from && trade.exitTs < to);
    return {
      year,
      pnl: Number(list.reduce((sum, trade) => sum + trade.pnl, 0).toFixed(2)),
      trades: list.length,
    };
  });
}

@Injectable()
export class TrendResonanceMartingaleService {
  private readonly logger = new Logger(TrendResonanceMartingaleService.name);
  private readonly cache = new Map<
    string,
    { at: number; barTs: number; result: TrendResonanceResponse }
  >();
  private readonly pending = new Map<string, Promise<TrendResonanceResponse>>();

  constructor(
    private readonly marketService: MarketService,
    private readonly metricsService: OkxMetricsService,
  ) {}

  async run(params: {
    marginMode: MartingaleMarginMode;
    leverage: number;
    layers: number;
    takeProfitPct: number;
    stopLossPct?: number;
    marginBudget: number;
  }): Promise<TrendResonanceResponse> {
    const leverage = TREND_RESONANCE_LEVERAGE_OPTIONS.includes(
      params.leverage as (typeof TREND_RESONANCE_LEVERAGE_OPTIONS)[number],
    )
      ? params.leverage
      : DEFAULT_LEVERAGE;
    const layers = TREND_RESONANCE_LAYER_OPTIONS.includes(
      params.layers as (typeof TREND_RESONANCE_LAYER_OPTIONS)[number],
    )
      ? params.layers
      : 5;
    const marginBudget = TREND_RESONANCE_MARGIN_BUDGET_OPTIONS.includes(
      params.marginBudget as (typeof TREND_RESONANCE_MARGIN_BUDGET_OPTIONS)[number],
    )
      ? params.marginBudget
      : TREND_RESONANCE_MARGIN_BUDGET_OPTIONS[0];
    const takeProfitPct = params.takeProfitPct;
    const stopLossPct = params.stopLossPct;
    const marginMode: MartingaleMarginMode =
      params.marginMode === 'isolated' ? 'isolated' : 'cross';
    const key = [
      marginMode,
      leverage,
      layers,
      takeProfitPct,
      stopLossPct ?? 'none',
      marginBudget,
    ].join('|');
    const cached = this.cache.get(key);
    let latestBarTs = 0;
    try {
      const { candle } = await this.marketService.getLatestClosedCandle('15m');
      latestBarTs = candle?.timestamp ?? 0;
    } catch (error) {
      if (cached) {
        this.logger.warn(
          `最新 15m K 线获取失败，先返回缓存结果：${(error as Error).message}`,
        );
        return cached.result;
      }
      throw error;
    }
    if (cached && cached.barTs === latestBarTs && Date.now() - cached.at < CACHE_TTL) {
      return cached.result;
    }
    const existing = this.pending.get(key);
    if (existing) {
      return existing.catch(() => {
        const fallback = this.cache.get(key);
        if (fallback) return fallback.result;
        throw new Error('多周期趋势共振马丁回测失败');
      });
    }
    const task = this.compute({
      marginMode,
      leverage,
      layers,
      takeProfitPct,
      stopLossPct,
      marginBudget,
      latestBarTs,
    })
      .then((result) => {
        this.cache.set(key, { at: Date.now(), barTs: latestBarTs, result });
        return result;
      })
      .catch((error) => {
        const fallback = this.cache.get(key);
        if (fallback) {
          this.logger.warn(
            `多周期趋势共振马丁回测刷新失败，先返回缓存结果：${(error as Error).message}`,
          );
          return fallback.result;
        }
        throw error;
      })
      .finally(() => {
        this.pending.delete(key);
      });
    this.pending.set(key, task);
    return task;
  }

  private async compute(input: {
    marginMode: MartingaleMarginMode;
    leverage: number;
    layers: number;
    takeProfitPct: number;
    stopLossPct?: number;
    marginBudget: number;
    latestBarTs: number;
  }): Promise<TrendResonanceResponse> {
    const started = Date.now();
    const {
      marginMode,
      leverage,
      layers,
      takeProfitPct,
      stopLossPct,
      marginBudget,
      latestBarTs,
    } = input;
    const start = STRATEGY_START_TS;
    const [fifteen, oneHour, fourHour, fundingHistory] = await Promise.all([
      this.marketService.getHistorySince('15m', start),
      this.marketService.getHistorySince('1h', start - PRELOAD_1H_DAYS * DAY_MS),
      this.marketService.getHistorySince('4h', start - PRELOAD_4H_DAYS * DAY_MS),
      this.metricsService.getFundingHistory().catch((error) => {
        this.logger.warn(
          `资金费率历史抓取失败，策略十资金费将按缺口标注：${(error as Error).message}`,
        );
        return null;
      }),
    ]);
    const candles = fifteen.candles as MartingaleCandle[];
    const candles1h = oneHour.candles as MartingaleCandle[];
    const candles4h = fourHour.candles as MartingaleCandle[];
    if (candles.length < 400) {
      throw new Error(`15m 历史 K 线不足，只拿到 ${candles.length} 根`);
    }
    if (candles4h.length < 260) {
      throw new Error(`4H 预热 K 线不足，只拿到 ${candles4h.length} 根`);
    }
    const funding = fundingHistory?.points ?? [];

    const contextCache = new Map<string, TrendResonanceContext>();
    const contextFor = (base: SchemeSpec['base']): TrendResonanceContext => {
      const key = buildSchemeContextKey(base);
      const hit = contextCache.get(key);
      if (hit) return hit;
      const built = buildTrendResonanceContext({
        candles,
        candles1h,
        candles4h,
        config: base as unknown as TrendResonanceConfig,
      });
      contextCache.set(key, built);
      return built;
    };

    const tpPct = Number((takeProfitPct * 100).toFixed(2));
    const tpLabel = `${tpPct}%`;
    const stopLabel =
      stopLossPct === undefined
        ? '不设硬止损'
        : `硬止损 ${Number((stopLossPct * 100).toFixed(2))}%`;
    const marginLabel = marginMode === 'cross' ? '全仓' : '逐仓';

    const schemes: TrendResonanceSchemeView[] = SCHEME_SPECS.map((spec) => {
      const config: TrendResonanceConfig = {
        ...spec.base,
        id: spec.id,
        leverage,
        marginBudget,
        maxLayers: layers,
        takeProfitPct,
        stopLossPct,
        marginMode,
        feeRate: FEE_RATE,
        maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
        warmupBars: WARMUP_BARS,
      };
      const context = contextFor(spec.base);
      const result = runTrendResonanceMartingale({
        idPrefix: `tr-${spec.id}`,
        candles,
        funding,
        context,
        config,
        label: spec.label,
      });
      const weights = layerWeightsOf(config);
      const base = baseNotionalOf(config);
      const notionals = weights.map((weight) =>
        Number((base * weight).toFixed(2)),
      );
      const totalNotional = marginBudget * leverage;
      const tpTrades = result.trades.filter((trade) => trade.reason === 'tp');
      const midBand = tpTrades.filter((trade) =>
        trade.entryNotes.some((note) => note.includes('中轨回归')),
      ).length;
      const fees =
        result.trades.reduce((sum, trade) => sum + trade.fee, 0) +
        (result.floating?.layerDetails.reduce(
          (sum, layer) => sum + layer.fee,
          0,
        ) ?? 0);
      const orders =
        result.trades.reduce((sum, trade) => sum + trade.layers, 0) +
        (result.floating?.layers ?? 0);
      const tradedBars = result.trades.reduce(
        (sum, trade) => sum + trade.barsHeld,
        0,
      );
      const flatRatioPct = Number(
        Math.max(0, 1 - tradedBars / Math.max(1, candles.length)) * 100,
      ).toFixed(1);
      const summary = `${spec.summary} 当前参数：本金 ${MARTINGALE_START_BALANCE.toLocaleString('en-US')} USDT · ${marginLabel} ${leverage}x · 每轮最大保证金 ${marginBudget.toLocaleString('en-US')} USDT（满层名义 ${totalNotional.toLocaleString('en-US')} USDT）· 最多 ${layers} 层 · 止盈 ${tpLabel} · ${stopLabel}。`;
      return {
        id: spec.id,
        label: spec.label,
        shortLabel: spec.shortLabel,
        category: spec.category,
        summary,
        rules: spec.rules.map((rule) =>
          rule
            .replace('所选止盈档位（默认 1.2%）', `当前止盈档位 ${tpLabel}`)
            .replace('默认最多 5 层', `当前最多 ${layers} 层`)
            .replace('默认 5 层', `当前最多 ${layers} 层`)
            .replace('可选硬止损（默认不设', `可选硬止损（当前${stopLabel}`),
        ),
        params: {
          directionFilter: spec.base.directionFilter,
          directionLabel: DIRECTION_LABELS[spec.base.directionFilter],
          adxRangeMax: spec.base.adxRangeMax,
          entryTimeframe: spec.base.entryTimeframe,
          atr1hMultiple: spec.base.atr1hMultiple,
          multiplier: spec.base.multiplier,
          fibSequence: Boolean(spec.base.fibSequence),
          maxLayers: layers,
          layerWeights: weights,
          layerNotionals: notionals,
          totalNotional,
          midBandExit: spec.base.midBandExit,
          takeProfitPct,
          stopLossPct: stopLossPct ?? null,
          leverage,
          marginMode,
          marginBudget,
          rsiBuyMax: spec.base.rsiBuyMax,
          rsiSellMin: spec.base.rsiSellMin,
        },
        signals: buildSignals(candles, context, config),
        result,
        yearly: buildYearly(result.trades),
        exitSummary: {
          tp: tpTrades.length,
          midBand,
          stop: result.trades.filter((trade) => trade.reason === 'stop').length,
          liquidation: result.trades.filter((trade) => trade.reason === 'liquidation')
            .length,
        },
        fees: Number(fees.toFixed(2)),
        orders,
        flatRatioPct: Number(flatRatioPct),
      };
    });

    const windowFrom = candles[0]?.timestamp ?? start;
    const windowTo = candles[candles.length - 1]?.timestamp ?? windowFrom;
    const response: TrendResonanceResponse = {
      days: windowDays(start, windowTo),
      timeframe: '15m',
      source: fifteen.source.label,
      bars: candles.length,
      from: windowFrom,
      to: windowTo,
      barTs: latestBarTs || windowTo,
      generatedAt: Date.now(),
      label: '十、多周期趋势共振马丁',
      summary: SUMMARY,
      params: {
        principal: MARTINGALE_START_BALANCE,
        leverage,
        marginMode,
        marginBudget,
        maxLayers: layers,
        takeProfitPct,
        stopLossPct: stopLossPct ?? null,
        feeRate: FEE_RATE,
        maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
        atrPeriod: 14,
        adxRangeMax: 25,
        rsiBuyMax: 30,
        rsiSellMin: 70,
      },
      leverageOptions: TREND_RESONANCE_LEVERAGE_OPTIONS,
      marginBudgetOptions: TREND_RESONANCE_MARGIN_BUDGET_OPTIONS,
      layerOptions: TREND_RESONANCE_LAYER_OPTIONS,
      takeProfitOptions: TREND_RESONANCE_TAKE_PROFIT_OPTIONS,
      stopLossOptions: TREND_RESONANCE_STOP_LOSS_OPTIONS,
      funding: {
        points: fundingHistory?.points.length ?? 0,
        from: fundingHistory?.points[0]?.ts ?? null,
        to: fundingHistory?.points[fundingHistory.points.length - 1]?.ts ?? null,
        note: schemes[0]?.result.funding.note ?? '',
      },
      schemes,
      riskNotes: RISK_NOTES,
      overfitNote: OVERFIT_NOTE,
    };
    this.logger.log(
      `多周期趋势共振马丁回测（${candles.length} 根 15m · ${schemes.length} 套子策略）完成，耗时 ${
        Date.now() - started
      } ms：${schemes
        .map(
          (scheme) =>
            `${scheme.id} 净盈亏 ${scheme.result.stats.netPnl}（含浮亏 ${(
              scheme.result.stats.netPnl + (scheme.result.floating?.pnl ?? 0)
            ).toFixed(2)}）`,
        )
        .join(' · ')}`,
    );
    return response;
  }
}
