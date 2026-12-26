import { Injectable, Logger } from '@nestjs/common';
import { MarketService } from '../market/market.service';
import { adx, atr, dmi, ema, kdj, rsi } from '../signals/indicators';
import { buildRegimes, MARKET_REGIME_RULE } from '../backtest/regime';
import { STRATEGY_START_TS, windowDays } from '../backtest/window';
import { OkxMetricsService } from '../sentiment/okx-metrics.service';
import {
  buildBreakoutFlags,
  type MartingaleBreakoutMode,
} from './martingale-breakout';
import {
  buildHtfEmaSeries,
  buildTrendFlags,
  M4_TREND_FAST_LABEL,
  M4_TREND_FAST_PERIOD,
  M4_TREND_SLOW_LABEL,
  M4_TREND_SLOW_PERIOD,
  type MartingaleTrendMode,
} from './martingale-trend';
import {
  MARTINGALE_START_BALANCE,
  runMartingale,
  type MartingaleConfig,
  type MartingaleMarginMode,
  type MartingaleResult,
} from './martingale-engine';

const CACHE_TTL = 30 * 60_000;
const MIN_BARS = 400;
const FEE_RATE = 0.0005;
const MAINTENANCE_MARGIN_RATE = 0.005;
const LEVERAGE = 10;
const MARGIN_BUDGET = 10_000;
export const MARTINGALE_MARGIN_BUDGET_OPTIONS = [10_000, 20_000] as const;
const ATR_PERIOD = 14;
/** 前 60 根 15m 只做指标预热，不开仓 */
const WARMUP_BARS = 60;

interface SchemeSpec {
  id: string;
  label: string;
  shortLabel: string;
  category: string;
  summary: string;
  config: MartingaleConfig;
  /** 突破止损信号档位：C2 主组合 / C6 强档（配置了 breakoutReversal 时必填） */
  breakoutMode?: MartingaleBreakoutMode;
  rules: string[];
  riskNotes: string[];
}

function layerWeightSum(multiplier: number, maxLayers: number): number {
  let sum = 0;
  for (let i = 0; i < maxLayers; i += 1) sum += multiplier ** i;
  return sum;
}

function baseNotionalOf(config: MartingaleConfig): number {
  return (
    (config.marginBudget * config.leverage) /
    layerWeightSum(config.multiplier, config.maxLayers)
  );
}

function layerRuleText(
  config: MartingaleConfig,
  layers: number,
  marginMode: MartingaleMarginMode,
): string {
  const fmt2 = (value: number) =>
    value.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  const describe = (multiplierValue: number, label: string) => {
    const effective = { ...config, maxLayers: layers, multiplier: multiplierValue };
    const base = baseNotionalOf(effective);
    const notionals = Array.from(
      { length: layers },
      (_, index) => base * multiplierValue ** index,
    );
    const total = notionals.reduce((sum, value) => sum + value, 0);
    return `${label}（每层 ×${multiplierValue}，首单 ${fmt2(
      notionals[0],
    )}）：每层名义 ${notionals.map(fmt2).join(' / ')} USDT，合计 ${fmt2(
      total,
    )} USDT`;
  };
  const marginSuffix =
    marginMode === 'cross'
      ? '（全仓模式下由账户权益共同担保）'
      : `（${config.leverage}x 逐仓对应保证金合计 ${fmt2(
          (config.marginBudget * config.leverage) / config.leverage,
        )} USDT）`;
  if (config.regimeMultiplier) {
    return `每轮名义（共 ${layers} 层，每轮开首单时按 BOLL 带宽分位选择本轮倍率，方向仍按 15m EMA50 × 4H EMA80，一轮内固定）：${describe(
      config.regimeMultiplier.trend,
      '趋势市 → 软马丁',
    )}；${describe(
      config.regimeMultiplier.range,
      '震荡市 → 二叉马丁',
    )}${marginSuffix}`;
  }
  return `每轮名义（共 ${layers} 层，每层 ×${config.multiplier}）：${describe(
    config.multiplier,
    '',
  ).replace(/^（每层 ×[^）]+，首单 [^）]+）：/, '每层名义 ')}${marginSuffix}`;
}

/** 经典马丁固定间距 1%（K 线订单阶梯按当前所选层数与各方案实际间距动态生成） */
const FIXED_SPACING_PCT = 0.01;

/**
 * M4 EMA 无止损马丁的基础配置。M5 / M6 / M7 / M8 / M9 都是 M4 的子策略变体，
 * 必须直接展开这份配置、只追加反手开关，保证基础策略与 M4 完全一致。
 */
/** M8 四档趋势市判定口径说明：阈值来自 docs/BTC趋势市判断标准实证评估-2025-2026.md */
const M8_TREND_RULE_META: Record<
  MartingaleTrendMode,
  { label: string; condition: string; tradeoff: string }
> = {
  early: {
    label: '早识别均衡版（标准 8b）',
    condition:
      '量比（当根量 ÷ 前 20 根均量，不含当根）≥ 2× + 实体占比 ≥ 40% + 向上收阳且收盘突破前一根最高价 / 向下收阴且收盘跌破前一根最低价 + 前 2 根无反向放量≥2× + ADX(14) ≥ 25 且 DI 同向',
    tradeoff:
      '中位约 7 根 15m 确认、剩余波段空间约 72%，更早止损但假信号与插针上下文相对更多',
  },
  accurate: {
    label: '最高正确率版（标准 6）',
    condition:
      '24h VWAP（96 根 15m 滚动）偏离 ≥ 1.5%（空头 ≤ −1.5%）+ OBV 创 20 根新高 / 新低 + ATR%(14) 高于近 20 根 ATR% 均值 + 排除 V 反插针上下文（no_ctx）',
    tradeoff:
      '宽口径趋势正确率约 66.5%，但中位约 11 根才确认、剩余空间约 30%，属于偏晚的高置信确认',
  },
  two_stage: {
    label: '两段式确认（标准 8b + 标准 6/7d）',
    condition:
      '同一根同时满足标准 8b，且满足以下任一条：标准 6（VWAP 偏离 + OBV 20 新高/低 + ATR% 扩张 + 排除 V 反）或标准 7d（OBV 创 20 根新高/低 + RSI(14) ≥ 60 / ≤ 40 + ADX(14) ≥ 20）',
    tradeoff:
      '最保守档，信号更少、确认更晚，用于对比“先早识别、再要求高正确率确认”的折中',
  },
  steady: {
    label: '稳健 7d 版（OBV+RSI60+ADX20）',
    condition:
      'OBV 创 20 根新高 / 新低 + RSI(14) ≥ 60 / ≤ 40 + ADX(14) ≥ 20，三条件同向确认（标准 7d 口径）',
    tradeoff:
      '信号比早识别版多、单次触发更稳；在 2025-01 起样本的马丁路径下回撤与爆仓显著低于早识别 / 两段式档，但信号仍是样本内规则',
  },
};

const M4_BASE_CONFIG: MartingaleConfig = {
  id: 'M4',
  leverage: LEVERAGE,
  marginBudget: MARGIN_BUDGET,
  maxLayers: 5,
  multiplier: 2,
  spacing: { type: 'fixed', pct: FIXED_SPACING_PCT },
  takeProfitPct: 0.008,
  trendFilter: true,
  trendFastLabel: M4_TREND_FAST_LABEL,
  trendSlowLabel: M4_TREND_SLOW_LABEL,
  rolloverOnTakeProfit: true,
  recheckTrendOnRollover: true,
  maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
  feeRate: FEE_RATE,
};

const SCHEME_SPECS: SchemeSpec[] = [
  {
    id: 'M1',
    label: 'M1 · 经典等距马丁 2x',
    shortLabel: '经典等距马丁 2x',
    category: '经典马丁 · 逆势摊平',
    summary:
      '最经典的合约马丁：固定做多，价格每跌破持仓均价 1% 就按 2 倍名义加仓，最多 5 层，持仓均价随加仓下移，价格反弹到均价 + 0.8% 一次性止盈。没有趋势过滤，但加入相对持仓均价反向 5% 的硬止损（跳空按开盘价），截断单边下跌时的爆仓尾部风险。',
    config: {
      id: 'M1',
      leverage: LEVERAGE,
      marginBudget: MARGIN_BUDGET,
      maxLayers: 5,
      multiplier: 2,
      spacing: { type: 'fixed', pct: FIXED_SPACING_PCT },
      takeProfitPct: 0.008,
      stopLossPct: 0.05,
      maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
      feeRate: FEE_RATE,
    },
    rules: [
      '方向：固定做多，不做趋势过滤；空仓时在下一根已收盘 15m 的收盘价开首单',
      '加仓：价格相对当前持仓均价每下跌 1%，按上一层的 2 倍名义加仓一层，最多 5 层（首单 + 4 次加仓）',
      '每轮名义 = 每层名义 3,225.81 / 6,451.61 / 12,903.23 / 25,806.45 / 51,612.90 USDT，合计 100,000 USDT，10x 逐仓对应保证金合计 10,000 USDT',
      '止盈：价格上涨到持仓均价 + 0.8% 时整轮平仓；不平部分层，也不移动止盈价',
      '硬止损：价格相对持仓均价反向下跌 5% 时整轮平仓（跳空按开盘价），避免单边下跌直接打到逐仓强平；止损或爆仓后下一根 15m 收盘重新开首单',
    ],
    riskNotes: [
      '典型「高胜率、低盈亏比」：绝大多数轮次小赚，加入 5% 硬止损后单轮亏损有上限，但止损轮与手续费磨损会增加',
      '没有趋势过滤，2025-01 之后这段从 9.5 万跌到 4.5 万的行情里仍会在下跌段逆势接飞刀，只是靠硬止损把尾部亏损截断',
    ],
  },
  {
    id: 'M2',
    label: 'M2 · 软马丁等距 1.5x',
    shortLabel: '软马丁等距 1.5x',
    category: '软马丁 · 逆势摊平',
    summary:
      '把加仓倍数从 2x 降到 1.5x 的「软马丁」：同样在均价下跌 1% 时加仓、最多 5 层、均价 + 0.8% 固定止盈，并加入相对持仓均价反向 5% 的硬止损。1.5x 下首单名义更大、满层时均价被摊低得更少；硬止损用来截断单边下跌的尾部风险。',
    config: {
      id: 'M2',
      leverage: LEVERAGE,
      marginBudget: MARGIN_BUDGET,
      maxLayers: 5,
      multiplier: 1.5,
      spacing: { type: 'fixed', pct: FIXED_SPACING_PCT },
      takeProfitPct: 0.008,
      stopLossPct: 0.05,
      maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
      feeRate: FEE_RATE,
    },
    rules: [
      '方向：固定做多，无趋势过滤；空仓时按下一根已收盘 15m 收盘价开首单',
      '加仓：价格相对持仓均价每下跌 1%，按上一层的 1.5 倍名义加仓，最多 5 层',
      '每轮名义 = 每层名义 7,581.75 / 11,372.63 / 17,058.94 / 25,588.42 / 38,382.62 USDT，合计 100,000 USDT（10x 逐仓保证金合计 10,000 USDT）',
      '止盈：持仓均价 + 0.8% 整轮平仓；硬止损：相对持仓均价反向 5% 整轮平仓（跳空按开盘价）',
      '止损或爆仓后下一根 15m 收盘重新开首单',
    ],
    riskNotes: [
      '1.5x 加仓曲线更平滑，但首单名义是 2x 方案的 2.35 倍，开局敞口更大；满层均价只摊低约 2.7%（2x 约 3.1%）',
      '保证金占用上限与 2x 相同（10,000 USDT），但资金费率与手续费按更大/更小的持仓路径分布，需结合成交明细看；5% 硬止损会提高止损频率',
    ],
  },
  {
    id: 'M3',
    label: 'M3 · ATR 动态间距马丁 2x（多空双向）',
    shortLabel: 'ATR 动态间距马丁 2x（多空双向）',
    category: 'ATR 间距 · 顺势过滤',
    summary:
      '间距按上一根已收盘 15m 的 ATR(14) 动态调整：价格相对均价不利变动 2×ATR 才按 2 倍名义加仓，最多 5 层、均价 + 0.8% 固定止盈；同时加入 15m EMA50 × 4H EMA80 趋势过滤（15m EMA50 ≥ 4H EMA80 做多，否则做空）与相对持仓均价反向 5% 硬止损。波动放大时间距变宽、加仓更慢；趋势过滤避免在单边下跌里固定做多接飞刀。',
    config: {
      id: 'M3',
      leverage: LEVERAGE,
      marginBudget: MARGIN_BUDGET,
      maxLayers: 5,
      multiplier: 2,
      spacing: { type: 'atr', multiple: 2 },
      takeProfitPct: 0.008,
      stopLossPct: 0.05,
      trendFilter: true,
      trendFastLabel: M4_TREND_FAST_LABEL,
      trendSlowLabel: M4_TREND_SLOW_LABEL,
      maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
      feeRate: FEE_RATE,
    },
    rules: [
      '方向过滤：开首单时看当根已收盘时的 15m EMA50 与 4H EMA80（4H EMA80 取最近一根已收盘 4H K 线），15m EMA50 ≥ 4H EMA80 做多，15m EMA50 < 4H EMA80 做空；空仓时按下一根 15m 收盘开首单',
      '加仓间距：相对持仓均价不利变动 2 × ATR(14)，ATR 只取上一根已收盘 15m 的值，避免未来数据',
      '加仓倍数 2x、最多 5 层；每层名义与 M1 相同（3,225.81 起，满层合计 100,000 USDT，10x 逐仓保证金 10,000 USDT）',
      '止盈：多头均价 + 0.8% / 空头均价 − 0.8% 整轮平仓；硬止损：相对持仓均价反向 5% 整轮平仓（跳空按开盘价）',
      '止损或爆仓后下一根 15m 收盘重新判定方向与开首单；ATR 缺失时该根不加仓，但仍检查强平 / 止损与止盈',
    ],
    riskNotes: [
      '趋势过滤仍基于 15m EMA50 × 4H EMA80，转折处可能滞后；2×ATR 间距在高波动时加仓更慢，可能错过部分摊平机会',
      '5% 硬止损截断了单边爆仓尾部，但会增加止损轮与手续费磨损；ATR 间距与趋势过滤组合属于本段历史样本内的优化参数',
    ],
  },
  {
    id: 'M3L',
    label: 'M3L · ATR 动态间距马丁 2x（固定做多）',
    shortLabel: 'ATR 动态间距马丁 2x（固定做多）',
    category: 'ATR 间距 · 固定做多',
    summary:
      'M3 的固定做多子策略，也是 M1 经典马丁的变体：方向参考 M1 固定做多、不做趋势过滤；保留 M3 的 2×ATR(14) 动态间距、2x 加仓、最多 5 层、多头均价 + 0.8% 固定止盈与相对持仓均价反向 5% 硬止损。用来与多空双向的 M3 对比，观察只做多时在单边行情里的表现差异。',
    config: {
      id: 'M3L',
      leverage: LEVERAGE,
      marginBudget: MARGIN_BUDGET,
      maxLayers: 5,
      multiplier: 2,
      spacing: { type: 'atr', multiple: 2 },
      takeProfitPct: 0.008,
      stopLossPct: 0.05,
      trendFilter: false,
      maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
      feeRate: FEE_RATE,
    },
    rules: [
      '方向：参考 M1 经典马丁固定做多，不做趋势过滤（与 M3 的 15m EMA50 × 4H EMA80 多空双向不同）；空仓时按下一根已收盘 15m 收盘价开首单',
      '加仓间距：相对持仓均价不利下跌 2 × ATR(14)，ATR 只取上一根已收盘 15m 的值，避免未来数据',
      '加仓倍数 2x、最多 5 层；每层名义与 M1 相同（3,225.81 起，满层合计 100,000 USDT，10x 逐仓保证金 10,000 USDT）',
      '止盈：持仓均价 + 0.8% 整轮平仓；硬止损：相对持仓均价反向 5% 整轮平仓（跳空按开盘价）',
      '止损或爆仓后下一根 15m 收盘重新开首单；ATR 缺失时该根不加仓，但仍检查强平 / 止损与止盈',
    ],
    riskNotes: [
      '固定做多没有趋势过滤，单边下跌时仍会逆势加仓；靠 5% 硬止损截断尾部风险，但不能消除连续止损磨损',
      '2×ATR 间距在高波动时加仓更慢，可能错过部分摊平机会；低波动时仍需关注 5 层打满速度',
    ],
  },
  {
    id: 'M4',
    label: 'M4 · EMA 无止损马丁 2x',
    shortLabel: 'EMA 无止损马丁 2x',
    category: '趋势过滤 · 顺势方向',
    summary:
      '在经典 2x 等距马丁上加一层趋势过滤：15m EMA50 ≥ 4H EMA80 只做多，15m EMA50 < 4H EMA80 只做空，方向顺势而非固定做多；同样是下跌 / 上涨 1% 加仓 2x、最多 5 层、多头均价 + 0.8% / 空头均价 − 0.8% 定盈，并启用止盈滚动续单（止盈后不等下一根 15m，立即同价续开下一轮，且每次续单按当时 15m EMA50 × 4H EMA80 重新判定新一轮方向）。',
    config: { ...M4_BASE_CONFIG, id: 'M4' },
    rules: [
      '方向过滤：每轮开首单时看当根已收盘时的 15m EMA50 与 4H EMA80（4H EMA80 取最近一根已收盘 4H K 线），15m EMA50 ≥ 4H EMA80 做多，15m EMA50 < 4H EMA80 做空',
      '加仓：多头相对均价每下跌 1%、空头相对均价每上涨 1%，按 2 倍名义加仓，最多 5 层',
      '每层名义与 M1 相同（3,225.81 起，满层 100,000 USDT；10x 逐仓保证金上限 10,000 USDT）',
      '止盈：多头均价 + 0.8%、空头均价 − 0.8% 整轮平仓；不设硬止损，靠逐仓强平',
      '每轮开首单时判定方向，一轮中途不因 EMA 翻转改变方向；止盈时按下方「止盈滚动续单」规则在止盈价立即续开新一轮，并按当时 15m EMA50 × 4H EMA80 重新判定新一轮方向（同向保留底仓续开，反向整轮全平后同价按新方向开首单）；爆仓后下一根 15m 收盘重新判定',
    ],
    riskNotes: [
      '15m EMA50 × 4H EMA80 是滞后趋势过滤，急涨急跌转折处仍可能逆势开单并在单边行情里被打到强平',
      '做空段同样会遭遇逼空：空头马丁的强平价在均价上方，强平损失与多头对称',
    ],
  },
  {
    id: 'M5',
    label: 'M5 · 15m EMA50 × 4H EMA80 交叉反手马丁 2x',
    shortLabel: '15m EMA50 × 4H EMA80 交叉反手马丁',
    category: '趋势过滤 · 交叉反手',
    summary:
      'M4 的子策略变体：在 15m EMA50 × 4H EMA80 趋势过滤 2x 马丁基础上加入交叉反手。开仓、1% 固定间距、2x 加仓、最多 5 层与多头均价 + 0.8% / 空头均价 − 0.8% 固定止盈都与 M4 相同；区别是持仓期间一旦 15m EMA50 与 4H EMA80 出现金叉 / 死叉，当根 15m 收盘立刻平掉当前轮，并按新趋势方向在同一收盘价反向开新一轮马丁，不等止盈也不等下一根 K 线。用来对比「提前认错转向」能否减少逆势扛单与强平，同时付出更多换手和震荡磨损。',
    config: {
      ...M4_BASE_CONFIG,
      id: 'M5',
      reversalOnTrend: true,
      stopLossPct: 0.05,
      recheckTrendOnRollover: false,
    },
    rules: [
      '方向过滤：每轮开首单时看当根已收盘时的 15m EMA50 与 4H EMA80（4H EMA80 取最近一根已收盘 4H K 线），15m EMA50 ≥ 4H EMA80 做多，15m EMA50 < 4H EMA80 做空',
      '加仓：多头相对均价每下跌 1%、空头相对均价每上涨 1%，按 2 倍名义加仓，最多 5 层（与 M4 相同）',
      '每层名义与 M1 / M4 相同（3,225.81 起，满层 100,000 USDT；10x 逐仓保证金上限 10,000 USDT）',
      '止盈：多头均价 + 0.8%、空头均价 − 0.8% 止盈；硬止损：相对持仓均价反向 5% 整轮平仓（跳空按开盘价）',
      '趋势反转反手：持仓期间当 15m EMA50 与 4H EMA80 相对上一根出现关系翻转（金叉或死叉）时，在当根 15m 收盘立刻按收盘价平掉当前轮，并按新趋势方向在同一收盘价反向开新一轮首单，平仓与开仓分别收手续费',
      '反手后新一轮沿用相同 1% 间距、2x、最多 5 层与止盈规则；若交叉发生前当根已触发止盈 / 强平，则按原有离场结束，不再反手',
    ],
    riskNotes: [
      '反手发生在当根收盘价，趋势拐点处可能正好卖在阶段低点 / 买在阶段高点；震荡市里的反复金叉死叉会来回反手，双边手续费与假突破磨损明显',
      '反手是主动平仓而非止盈：亏损轮也会被立即截断并反手，单轮亏损与连续亏损段可能集中出现；若交叉前价格已快速走反向，仍可能先触及强平',
      '与 M4 对照：M4 一轮中途不因 EMA 翻转改变方向，只等止盈或强平；M5 用提前反手换取更快转向，但不保证收益更高或回撤更小',
    ],
  },
  {
    id: 'M6',
    label: 'M6 · M4 突破止损 C2',
    shortLabel: 'M4 突破止损 C2',
    category: 'M4 变体 · 突破止损',
    summary:
      'M4 的子策略变体，基础策略与 M4 的开仓 / 加仓 / 止盈 / 止盈滚动续单一致：15m EMA50 × 4H EMA80 决定开首单方向（15m EMA50 ≥ 4H EMA80 做多、否则做空），多头相对均价每跌 1% / 空头每涨 1% 按 2 倍名义加仓，最多 5 层，多头均价 + 0.8% / 空头均价 − 0.8% 固定止盈，并设相对持仓均价反向 8% 硬止损。唯一新增规则是双向放量突破止损：当根 15m 收盘确认 C2 主组合突破时，向上突破（收阳 + 突破前 20/50 根高点 + 量比 ≥4× + KDJ K<80 + ATR% 扩张）只对持空仓（方向相反）在当根收盘立即按收盘价平空止损；向下突破（收阴 + 跌破前 20/50 根低点 + 量比 ≥4× + KDJ K>20 + ATR% 扩张）只对持多仓（方向相反）在当根收盘立即按收盘价平多止损；持同向仓（多遇向上 / 空遇向下）不做任何操作、继续按 M4 执行。平仓后不再强制同价反手，下一根 15m 收盘严格按 M4 的 15m EMA50 × 4H EMA80 趋势过滤重新判断是否开仓及方向（EMA 仍偏空时可能再次开空、仍偏多时可能再次开多）。用来对比「双向突破止损、后续仍按趋势过滤入场」能否减少单边上涨逼空与单边下跌套牢的损失。',
    config: {
      ...M4_BASE_CONFIG,
      id: 'M6',
      breakoutReversal: true,
      stopLossPct: 0.08,
      recheckTrendOnRollover: false,
    },
    breakoutMode: 'C2',
    rules: [
      '基础策略 = M4：空仓时按当根已收盘时的 15m EMA50 / 4H EMA80 决定首单方向（15m EMA50 ≥ 4H EMA80 做多、15m EMA50 < 4H EMA80 做空）',
      '基础策略 = M4：多头相对持仓均价每下跌 1%、空头相对均价每上涨 1%，按 2 倍名义加仓，最多 5 层',
      '每层名义与 M4 相同（首单 3,225.81 起，满层 100,000 USDT，10x 逐仓保证金合计 10,000 USDT）',
      '基础策略 = M4：多头均价 + 0.8%、空头均价 − 0.8% 止盈；硬止损：相对持仓均价反向 8% 整轮平仓（跳空按开盘价）',
      '向上突破信号（当根已收盘 15m 全部满足）：收阳 + 收盘突破前 20 根最高价且站上前 50 根高点 + 量比（当根量 ÷ 前 20 根均量）≥ 4× + KDJ(9,3,3) K < 80 + ATR% 高于近 20 根 ATR% 均值，视为向上放量突破',
      '向下突破信号（当根已收盘 15m 全部满足）：收阴 + 收盘跌破前 20 根最低价且跌破前 50 根低点 + 量比 ≥ 4× + KDJ(9,3,3) K > 20 + ATR% 高于近 20 根 ATR% 均值，视为向下放量突破',
      '突破止损方向判断：向上突破（做多方向）时，持多仓 = 同方向，不平仓、不操作；持空仓 = 方向相反，在突破确认的当根 15m 收盘立即按收盘价平掉当前空头轮止损（只收平仓手续费）。向下突破（做空方向）时，持空仓 = 同方向，不平仓、不操作；持多仓 = 方向相反，在当根 15m 收盘立即按收盘价平掉当前多头轮止损（只收平仓手续费）',
      '后续开仓严格按 M4：突破止损平仓后不在同一收盘价强制开仓，等到下一根 15m 收盘仍按 M4 的 15m EMA50 × 4H EMA80 趋势过滤重新判断方向与开仓（15m EMA50 ≥ 4H EMA80 才开多，15m EMA50 < 4H EMA80 才开空），入场时机、1% 间距、2x、最多 5 层与固定止盈全部沿用 M4 规则',
      '空仓时出现突破不额外开仓；若突破当根已先触发止盈 / 强平，则按原有离场结束，不再触发突破止损',
    ],
    riskNotes: [
      '向上、向下两边都只截断方向相反持仓：持空遇向下突破、持多遇向上突破都属于同向，不动作、继续按 M4 执行',
      '突破止损是提前离场而非反手获利：亏损轮会被立即截断，但平仓后不强制反手，下一轮仍由 15m EMA50 × 4H EMA80 决定方向；震荡市假突破会带来来回止损的换手磨损',
      '与 M4 对照：M4 一轮中途不因任何信号改变方向；M6 基础规则与 M4 完全一致，只在方向相反的放量向上 / 向下突破时提前止损，止损后的下一轮开仓仍严格按 M4 的 15m EMA50 × 4H EMA80 趋势过滤执行',
    ],
  },
  {
    id: 'M7',
    label: 'M7 · M4 突破止损 C6',
    shortLabel: 'M4 突破止损 C6',
    category: 'M4 变体 · 突破止损',
    summary:
      'M4 的子策略变体，基础策略与 M4 的开仓 / 加仓 / 止盈 / 止盈滚动续单一致，并设相对持仓均价反向 5% 硬止损；结构与 M6 一致，只把突破信号换成 C6 强档口径（量比 ≥6×，去掉 ATR% 条件；历史向上口径命中率 56.8%、样本 n=111，+8 根胜率 63.1%，但 2026 年衰减到 51.7%）。同样识别双向放量突破：向上突破（收阳 + 突破前 20/50 根高点 + 量比 ≥6× + KDJ K<80）只对持空仓在当根 15m 收盘平空止损；向下突破（收阴 + 跌破前 20/50 根低点 + 量比 ≥6× + KDJ K>20）只对持多仓在当根 15m 收盘平多止损；持同向仓不做任何操作、继续按 M4 执行。平仓后不强制同价开仓，下一根 15m 收盘仍严格按 M4 的 15m EMA50 × 4H EMA80 趋势过滤重新判断开仓方向与时机。信号比 C2 更挑剔、触发更少但保护更稀疏。',
    config: {
      ...M4_BASE_CONFIG,
      id: 'M7',
      breakoutReversal: true,
      stopLossPct: 0.05,
      recheckTrendOnRollover: false,
    },
    breakoutMode: 'C6',
    rules: [
      '基础策略 = M4：空仓时按当根已收盘时的 15m EMA50 / 4H EMA80 决定首单方向（15m EMA50 ≥ 4H EMA80 做多、15m EMA50 < 4H EMA80 做空）',
      '基础策略 = M4：多头相对持仓均价每下跌 1%、空头相对均价每上涨 1%，按 2 倍名义加仓，最多 5 层',
      '每层名义与 M4 相同（首单 3,225.81 起，满层 100,000 USDT，10x 逐仓保证金合计 10,000 USDT）',
      '基础策略 = M4：多头均价 + 0.8%、空头均价 − 0.8% 止盈；硬止损：相对持仓均价反向 5% 整轮平仓（跳空按开盘价）',
      '向上突破信号（当根已收盘 15m 全部满足）：收阳 + 收盘突破前 20 根最高价且站上前 50 根高点 + 量比（当根量 ÷ 前 20 根均量）≥ 6× + KDJ(9,3,3) K < 80，视为向上放量突破（C6 强档，无 ATR% 条件）',
      '向下突破信号（当根已收盘 15m 全部满足）：收阴 + 收盘跌破前 20 根最低价且跌破前 50 根低点 + 量比 ≥ 6× + KDJ(9,3,3) K > 20，视为向下放量突破（C6 强档，无 ATR% 条件）',
      '突破止损方向判断：向上突破（做多方向）时，持多仓 = 同方向，不平仓、不操作；持空仓 = 方向相反，在突破确认的当根 15m 收盘立即按收盘价平掉当前空头轮止损（只收平仓手续费）。向下突破（做空方向）时，持空仓 = 同方向，不平仓、不操作；持多仓 = 方向相反，在当根 15m 收盘立即按收盘价平掉当前多头轮止损（只收平仓手续费）',
      '后续开仓严格按 M4：突破止损平仓后不在同一收盘价强制开仓，等到下一根 15m 收盘仍按 M4 的 15m EMA50 × 4H EMA80 趋势过滤重新判断方向与开仓（15m EMA50 ≥ 4H EMA80 才开多，15m EMA50 < 4H EMA80 才开空），入场时机、1% 间距、2x、最多 5 层与固定止盈全部沿用 M4 规则',
      '空仓时出现突破不额外开仓；若突破当根已先触发止盈 / 强平，则按原有离场结束，不再触发突破止损',
    ],
    riskNotes: [
      '量比 ≥6× 的信号约只有 C2 的一半（历史向上口径全样本 790 次突破中仅 23% 当根满足），突破止损次数更少，对逆势持仓的保护更稀疏',
      '强档组合的跨年稳定性弱于 C2：2025 年向上口径命中 62.7%、2026 年回落到 51.7%，不能假设历史强档在未来同样强',
      '与 M6 相同：基础策略与 M4 一致，只在方向相反的放量向上 / 向下突破时提前止损，止损后的下一轮开仓严格按 15m EMA50 × 4H EMA80 重判方向',
    ],
  },
];

/** M8 按所选趋势市口径生成方案说明；基础规则与 M4 完全一致，只叠加趋势市反向止损（平仓后下一根 15m 按 EMA 重判，不在同价强制反手） */
function buildM8Spec(trendRule: MartingaleTrendMode): SchemeSpec {
  const meta = M8_TREND_RULE_META[trendRule];
  return {
    id: 'M8',
    label: 'M8 · M4 趋势市反向止损',
    shortLabel: 'M4 趋势市反向止损',
    category: 'M4 变体 · 趋势市反向止损',
    summary: `M4 的子策略变体，基础规则与 M4 的开仓 / 加仓 / 止盈 / 止盈滚动续单一致：15m EMA50 × 4H EMA80 趋势过滤开首单、多头相对均价每跌 1% / 空头每涨 1% 按 2 倍名义加仓、最多 5 层、多头均价 + 0.8% / 空头均价 − 0.8% 固定止盈、相对持仓均价反向 5% 默认硬止损（页面可选 3% / 5% / 8%）。新增持仓管理规则：持仓期间每根已收盘 15m 用「${meta.label}」判断趋势市方向——同方向不操作；方向相反时在当根收盘价立即平掉当前轮，不在同一收盘价强制开仓，下一根 15m 收盘按 15m EMA50 × 4H EMA80 趋势过滤重新判断方向与开仓时机。空仓不追趋势信号，仍由下一根 15m 的 M4 15m EMA50 × 4H EMA80 决定首单方向。当前趋势口径：${meta.condition}。${meta.tradeoff}。`,
    config: {
      ...M4_BASE_CONFIG,
      id: 'M8',
      stopLossPct: 0.05,
      trendRegimeReversal: true,
      trendRegimeStopOnly: true,
      recheckTrendOnRollover: false,
    },
    rules: [
      '基础策略 = M4：空仓时按当根已收盘时的 15m EMA50 / 4H EMA80 决定首单方向（15m EMA50 ≥ 4H EMA80 做多、15m EMA50 < 4H EMA80 做空）',
      '基础策略 = M4：多头相对持仓均价每下跌 1%、空头相对均价每上涨 1%，按 2 倍名义加仓，最多 5 层',
      '每层名义与 M4 相同（首单 3,225.81 起，满层 100,000 USDT，10x 逐仓保证金合计 10,000 USDT）',
      '基础策略 = M4：多头均价 + 0.8%、空头均价 − 0.8% 整轮止盈；硬止损：相对持仓均价反向 5% 整轮平仓（跳空按开盘价，页面可选 3% / 5% / 8%）',
      `趋势市判定（当前选择：${meta.label}）：${meta.condition}`,
      '持仓管理：趋势市信号与当前持仓同方向时不操作、继续按 M4 加仓 / 止盈 / 强平；信号与持仓方向相反时，在信号确认的当根 15m 收盘立即按收盘价平掉当前轮（记为趋势市反向止损，亏损轮也会被截断，只收平仓手续费），本轮结束后不在同一收盘价强制开仓',
      '趋势市反向止损后：下一根 15m 收盘按 15m EMA50 × 4H EMA80 趋势过滤重新判断方向与开仓时机（15m EMA50 ≥ 4H EMA80 才开多、15m EMA50 < 4H EMA80 才开空），入场时机、1% 间距、2x、最多 5 层与固定止盈全部沿用 M4 规则；空仓时出现趋势信号不额外开仓；若当根已先触发止盈 / 强平，则按原有离场结束、不再触发反向止损',
    ],
    riskNotes: [
      '趋势市阈值来自 2025-01-01 至 2026-12-23 的 15m 样本内复盘（docs/BTC趋势市判断标准实证评估-2025-2026.md）：报告里的趋势正确率是状态/事件口径统计，不等价于马丁持仓路径下的净收益，四档都仍是样本内选择，存在过拟合与路径依赖风险',
      `当前趋势口径的取舍：${meta.tradeoff}；反向止损发生在信号确认的当根收盘价而非趋势启动价，且确认前盘中价格已可能先触发加仓或强平`,
      '震荡市假信号会带来来回止损：亏损轮被主动截断，下一根 15m 收盘按 15m EMA50 × 4H EMA80 重新判断方向后可能再次开回原方向，随后仍可能被再次反向信号打穿；与 M4 对照，M8 是主动止损，不保证净收益或最大回撤一定更优',
    ],
  };
}

/** M9：M5 15m EMA50 × 4H EMA80 交叉反手 + 标准 6 趋势确认（VWAP 放宽到 1.0% 且止盈续单免重复确认） */
function buildM9Spec(): SchemeSpec {
  return {
    id: 'M9',
    label: 'M9 · 15m EMA50 × 4H EMA80 交叉反手趋势加速 2x',
    shortLabel: '15m EMA50 × 4H EMA80 交叉反手趋势加速',
    category: '趋势过滤 · 交叉反手 + 趋势加速',
    summary:
      'M5 的趋势加速增强版：保留 15m EMA50 × 4H EMA80 交叉反手、M4 止盈续单方向重判、1% 固定间距、2x 加仓、最多 5 层、固定止盈与相对持仓均价反向 5% 硬止损（页面可切换 3% / 5% / 8%）；新增开仓标准 6 趋势确认并做两处放宽以提高净盈亏——① 标准 6 确认的 24h VWAP 偏离阈值从 1.5% 放宽到 1.0%（仍要求 OBV 创 20 根新高/低 + ATR% 扩张 + 排除 V 反插针）；② 止盈滚动续单不再重复趋势确认，仅普通空仓开首单与反手后重新开仓需要确认。用适度放宽换取更高的交易轮次与净盈亏，同时仍保持无爆仓与较高评分。',
    config: {
      ...M4_BASE_CONFIG,
      id: 'M9',
      reversalOnTrend: true,
      entryConfirmTrend: true,
      skipConfirmOnRollover: true,
      stopLossPct: 0.05,
      recheckTrendOnRollover: true,
    },
    rules: [
      '方向过滤：每轮开首单时看当根已收盘时的 15m EMA50 与 4H EMA80（4H EMA80 取最近一根已收盘 4H K 线），15m EMA50 ≥ 4H EMA80 做多，15m EMA50 < 4H EMA80 做空',
      '趋势确认（开仓闸门）：普通空仓开首单与反手后重新开仓要求标准 6 趋势信号与方向一致——做多需 24h VWAP（96 根 15m 滚动）偏离 ≥1.0% + OBV 创 20 根新高 + ATR% 高于近 20 根 ATR% 均值 + 非 V 反插针；做空镜像（VWAP ≤ −1.0% + OBV 创 20 根新低 + ATR% 扩张 + 非 V 反）。未确认时保持空仓、下一根 15m 再判',
      '止盈续单免确认：触发止盈滚动续单时按当时 15m EMA50 × 4H EMA80 重新判定新一轮方向后直接续开，不再重复标准 6 趋势确认；反手后重新开仓仍需确认',
      '加仓：多头相对均价每下跌 1%、空头相对均价每上涨 1%，按 2 倍名义加仓，最多 5 层',
      '每层名义与 M1 / M4 相同（3,225.81 起，满层 100,000 USDT；10x 逐仓保证金上限 10,000 USDT）',
      '止盈：多头均价 + 0.8%、空头均价 − 0.8% 止盈；硬止损：相对持仓均价反向 5% 整轮平仓（跳空按开盘价）',
      '趋势反转反手：持仓期间当 15m EMA50 与 4H EMA80 相对上一根出现关系翻转（金叉或死叉）时，在当根 15m 收盘立刻按收盘价平掉当前轮，并按新趋势方向在同一收盘价尝试反向开新一轮首单；若新方向未通过趋势确认，则先平仓保持空仓等待；平仓与开仓分别收手续费',
      '若交叉发生前当根已触发止盈 / 强平，则按原有离场结束，不再反手；止盈当根不再二次反手',
    ],
    riskNotes: [
      'VWAP 阈值放宽到 1.0% 且止盈续单免重复确认，交易轮次与净盈亏大幅提高，但回撤、手续费与连续亏损也会高于严格确认版本',
      '阈值与确认规则仍来自同一样本内统计（2025-01 至 2026-12），放宽阈值属于为净盈亏做的样本内调参，存在过拟合与行情切换衰减风险',
      '硬止损反向 5% 截断单边尾部，但单一轮次仍可能亏损约 5% 本金；不保证未来净盈亏持续高于 M5',
    ],
  };
}

/** M10：M5 15m EMA50 × 4H EMA80 交叉反手马丁 2x + 按 BOLL 带宽分位在趋势市切换 1.5x 软马丁 / 震荡市沿用 2x 二叉马丁 */
function buildM10Spec(marginBudget: number = MARGIN_BUDGET): SchemeSpec {
  const trendBase = baseNotionalOf({
    ...M4_BASE_CONFIG,
    marginBudget,
    multiplier: 1.5,
  });
  const rangeBase = baseNotionalOf({ ...M4_BASE_CONFIG, marginBudget, multiplier: 2 });
  return {
    id: 'M10',
    label: 'M10 · M5 趋势市软马丁切换',
    shortLabel: 'M5 趋势市软马丁切换',
    category: '趋势过滤 · 交叉反手 + BOLL 趋势市倍率切换',
    summary:
      'M5 的子策略变体：主策略与 M5 完全一致（15m EMA50 × 4H EMA80 定方向、多空双向、持仓期间金叉 / 死叉当根 15m 收盘平旧轮并同价反手开新一轮、1% 固定间距、最多 5 层、固定止盈按页面档位（当前 +0.8%）、硬止损按页面档位（当前反向 5%，可选 3% / 5% / 8%）、止盈滚动续单延续方向）；唯一区别是每轮开首单（含止盈续单与反手后重新开仓）时按 BOLL(20,2) 带宽近 96 根分位选择本轮加仓倍率——≥60% 趋势市改用 1.5x 软马丁（首单名义 7,582.94 USDT），<60% 震荡市沿用 M5 原来的 2x 二叉马丁（首单名义 3,225.81 USDT）；本轮内倍率固定。止盈档位与硬止损均按页面选择动态生效，BOLL 只用于选择倍率，不参与方向判断、不过滤开仓。目的：趋势市把首单名义从 2x 的 3,225.81 提高到 1.5x 的 7,582.94 USDT，放大首单止盈收益；代价是趋势市首层敞口更大、满层摊低均价更少。',
    config: {
      ...M4_BASE_CONFIG,
      marginBudget,
      id: 'M10',
      reversalOnTrend: true,
      stopLossPct: 0.05,
      recheckTrendOnRollover: false,
      regimeMultiplier: { trend: 1.5, range: 2 },
    },
    rules: [
      '主策略与 M5 完全一致：每轮开首单时看当根已收盘时的 15m EMA50 与 4H EMA80（4H EMA80 取最近一根已收盘 4H K 线），15m EMA50 ≥ 4H EMA80 做多，15m EMA50 < 4H EMA80 做空；1% 固定间距、最多 5 层、固定止盈按页面档位（当前 +0.8%）、硬止损按页面档位（当前反向 5%，可选 3% / 5% / 8%）',
      '趋势反转反手（M5 同款）：持仓期间当 15m EMA50 与 4H EMA80 相对上一根出现关系翻转（金叉或死叉）时，在当根 15m 收盘立刻按收盘价平掉当前轮，并按新趋势方向在同一收盘价反向开新一轮首单，平仓与开仓分别收手续费；若交叉发生前当根已触发止盈 / 强平，则按原有离场结束，不再反手',
      'BOLL 市况判定（只用于选择本轮加仓倍率，不参与方向判断、不过滤开仓）：BOLL(20,2) 带宽 =（上轨 − 下轨）÷ 中轨，取过去 96 根（不含当根）中的分位；≥60% 判为趋势市，<60% 判为震荡市；至少需要 48 个历史样本，样本不足按震荡市处理',
      '倍率选择（每轮开首单时判定，一轮内固定）：趋势市 → 软马丁 1.5x；震荡市 → 沿用 M5 原来的二叉马丁 2x；止盈滚动续单与反手后重新开仓时同样按当时 BOLL 带宽分位重新选择',
      '每轮名义（按本轮市况切换倍数）',
      '加仓：多头相对均价每下跌 1%、空头相对均价每上涨 1%，按本轮固定的倍数（1.5x 或 2x）加仓，最多 5 层',
      '止盈：多头均价 + 0.8%、空头均价 − 0.8% 整轮平仓；硬止损：相对持仓均价反向 5% 整轮平仓（跳空按开盘价）',
      '止盈滚动续单（M5 同款）：触发止盈后立即按止盈价续开下一轮，方向延续上一轮；每次续单按当时 BOLL 带宽分位重新选择新一轮倍率（1.5x 或 2x）；多层只平掉超出下一轮首单名义的部分、保留底仓，单层全平后同价重开首单',
      '每轮开首单后中途不因 BOLL 市况变化改变本轮倍数；出现 15m EMA50 × 4H EMA80 金叉 / 死叉时按 M5 规则反手并在新方向重新判定倍率，爆仓后下一根 15m 收盘重新判定方向与倍数',
    ],
    riskNotes: [
      `趋势市用 1.5x 软马丁时首单名义 ${trendBase.toFixed(2)} USDT，是震荡市 2x 首单 ${rangeBase.toFixed(2)} USDT 的约 ${(trendBase / rangeBase).toFixed(2)} 倍；按页面所选止盈档位，首单止盈收益也同步放大，但首层敞口与单边下跌速度同步放大`,
      '1.5x 满层均价摊低幅度小于 2x，趋势市若直接转为单边下跌，摊平能力更弱；硬止损按页面档位（当前反向 5%，可选 3% / 5% / 8%），跳空时实际亏损可能超过所选比例',
      'BOLL 带宽分位只判断波动扩张并据此选择本轮倍率，不判断方向；趋势市定义下仍可能开在假突破或转折处；金叉 / 死叉反手在震荡市可能来回磨损；本策略同样属于 2025-01 起样本内拼接，存在过拟合与行情切换衰减风险',
    ],
  };
}

/** M11：M9 15m EMA50 × 4H EMA80 交叉反手趋势加速 2x + 按 BOLL 带宽分位在趋势市切换 1.5x 软马丁 / 震荡市沿用 2x 二叉马丁 */
function buildM11Spec(marginBudget: number = MARGIN_BUDGET): SchemeSpec {
  const base = buildM9Spec();
  return {
    id: 'M11',
    label: 'M11 · M9 趋势市软马丁切换',
    shortLabel: 'M9 趋势市软马丁切换',
    category: '趋势过滤 · 趋势加速反手 + BOLL 倍率切换',
    summary:
      'M9 的子策略变体：主策略与 M9 完全一致（15m EMA50 × 4H EMA80 定方向、持仓期间金叉 / 死叉当根 15m 收盘平旧轮并同价尝试反手；普通空仓开首单与反手后重新开仓要求标准 6 趋势确认且 24h VWAP 偏离阈值放宽到 1.0%，止盈滚动续单按 15m EMA50 × 4H EMA80 重判方向后直接续开、不再重复确认；1% 固定间距、最多 5 层、固定止盈按页面档位（当前 +0.8%）、硬止损按页面档位（当前反向 5%，可选 3% / 5% / 8%））；唯一区别是每轮开首单（含止盈续单与反手后重新开仓）时按 BOLL(20,2) 带宽近 96 根分位选择本轮加仓倍率——≥60% 趋势市改用 1.5x 软马丁（首单名义 7,582.94 USDT），<60% 震荡市沿用 M9 原来的 2x 二叉马丁（首单名义 3,225.81 USDT）；本轮内倍率固定。止盈档位与硬止损均按页面选择动态生效，BOLL 只用于选择倍率，不参与方向判断、不过滤开仓。目的：趋势市把首单名义从 2x 的 3,225.81 提高到 1.5x 的 7,582.94 USDT，放大首单止盈收益；代价是趋势市首层敞口更大、满层摊低均价更少。',
    config: {
      ...base.config,
      marginBudget,
      id: 'M11',
      regimeMultiplier: { trend: 1.5, range: 2 },
    },
    rules: [
      '主策略与 M9 完全一致：每轮开首单时看当根已收盘时的 15m EMA50 与 4H EMA80（4H EMA80 取最近一根已收盘 4H K 线），15m EMA50 ≥ 4H EMA80 做多，15m EMA50 < 4H EMA80 做空；1% 固定间距、最多 5 层、固定止盈按页面档位（当前 +0.8%）、硬止损按页面档位（当前反向 5%，可选 3% / 5% / 8%）',
      '趋势确认（开仓闸门，M9 放宽版）：普通空仓开首单与反手后重新开仓要求标准 6 趋势信号与方向一致——做多需 24h VWAP 偏离 ≥1.0% + OBV 创 20 根新高 + ATR% 高于近 20 根 ATR% 均值 + 非 V 反插针；做空镜像（VWAP ≤ −1.0% + OBV 创 20 根新低 + ATR% 扩张 + 非 V 反）。未确认时保持空仓、下一根 15m 再判',
      '止盈续单免确认（M9 同款）：触发止盈滚动续单时按当时 15m EMA50 × 4H EMA80 重新判定新一轮方向后直接续开，不再重复标准 6 趋势确认；反手后重新开仓仍需确认',
      'BOLL 市况判定（只用于选择本轮加仓倍率，不参与方向判断、不过滤开仓）：BOLL(20,2) 带宽 =（上轨 − 下轨）÷ 中轨，取过去 96 根（不含当根）中的分位；≥60% 判为趋势市，<60% 判为震荡市；至少需要 48 个历史样本，样本不足按震荡市处理',
      '倍率选择（每轮开首单时判定，一轮内固定）：趋势市 → 软马丁 1.5x；震荡市 → 沿用 M9 原来的二叉马丁 2x；止盈滚动续单与反手后重新开仓时同样按当时 BOLL 带宽分位重新选择（反手后开仓仍需趋势确认，未通过则不开仓）',
      '每轮名义（按本轮市况切换倍数）',
      '加仓：多头相对均价每下跌 1%、空头相对均价每上涨 1%，按本轮固定的倍数（1.5x 或 2x）加仓，最多 5 层',
      '止盈：多头均价 + 0.8%、空头均价 − 0.8% 整轮平仓；硬止损：相对持仓均价反向 5% 整轮平仓（跳空按开盘价）',
      '趋势反转反手（M9 同款）：持仓期间当 15m EMA50 与 4H EMA80 相对上一根出现关系翻转（金叉或死叉）时，在当根 15m 收盘立刻按收盘价平掉当前轮，并按新趋势方向在同一收盘价尝试反向开新一轮首单；若新方向未通过趋势确认，则先平仓保持空仓等待；平仓与开仓分别收手续费，反手后确认通过时新一轮按当时 BOLL 带宽分位选择 1.5x / 2x',
      '若交叉发生前当根已触发止盈 / 强平，则按原有离场结束，不再反手；止盈当根不再二次反手；每轮开首单后中途不因 BOLL 市况变化改变本轮倍数',
    ],
    riskNotes: [
      '趋势市用 1.5x 软马丁时首单名义是震荡市 2x 首单的约 2.35 倍；按页面所选止盈档位，首单止盈收益也同步放大，但首层敞口与单边下跌速度同步放大',
      '相比 M9：VWAP 偏离阈值仍为放宽后的 1.0% 且止盈续单免确认，轮次与净盈亏较高，但回撤、手续费与连续亏损也会更高；BOLL 只选择本轮倍率，不改变确认阈值',
      '1.5x 满层均价摊低幅度小于 2x，趋势市若直接转为单边下跌，摊平能力更弱；硬止损按页面档位（当前反向 5%，可选 3% / 5% / 8%），跳空时实际亏损可能超过所选比例',
      '阈值、确认规则与 BOLL 闸门均来自 2025-01 起同一段样本内拼接，放宽阈值与倍率切换属于样本内调参，存在过拟合与行情切换衰减风险',
    ],
  };
}

/** M12：M9 趋势确认放宽版（VWAP 0.7%）+ BOLL 带宽分位 ≥50% 的宽幅行情切换 1.9x 软马丁 / 其他沿用 2x */
function buildM12Spec(marginBudget: number = MARGIN_BUDGET): SchemeSpec {
  const base = buildM9Spec();
  const trendBase = baseNotionalOf({ ...base.config, marginBudget, multiplier: 1.9 });
  const rangeBase = baseNotionalOf({ ...base.config, marginBudget, multiplier: 2 });
  return {
    id: 'M12',
    label: 'M12 · M9 趋势确认软马丁',
    shortLabel: 'M9 趋势确认软马丁',
    category: '趋势过滤 · 趋势确认 + BOLL 宽幅软马丁',
    summary:
      '在 M9 基础上做两处调整：① 把标准 6 趋势确认的 24h VWAP 偏离阈值从 1.0% 放宽到 0.7%（OBV 创 20 根新高 / 新低 + ATR% 扩张 + 排除 V 反插针仍保留），减少确认等待；② 每轮开首单（含止盈续单与反手后重新开仓）按 BOLL(20,2) 带宽近 96 根分位选择本轮倍率——≥50% 宽幅行情改用 1.9x 软马丁（首单名义 3,787.72 USDT），<50% 沿用 M9 的 2x 二叉马丁（首单名义 3,225.81 USDT）；本轮内倍率固定。其余与 M9 一致：15m EMA50 × 4H EMA80 定方向与金叉 / 死叉反手、止盈滚动续单按 15m EMA50 × 4H EMA80 重判方向后免重复确认、1% 固定间距、最多 5 层、固定止盈与硬止损按页面档位动态配置（推荐页面：全仓、5 层、止盈 1%、硬止损 5%）。BOLL 只用于选择倍率，不参与方向判断、不过滤开仓。',
    config: {
      ...base.config,
      marginBudget,
      id: 'M12',
      regimeMultiplier: { trend: 1.9, range: 2 },
      regimeThresholdPct: 50,
    },
    rules: [
      '方向与仓位：每轮开首单时看当根已收盘时的 15m EMA50 与 4H EMA80（4H EMA80 取最近一根已收盘 4H K 线），15m EMA50 ≥ 4H EMA80 做多，15m EMA50 < 4H EMA80 做空；1% 固定间距、最多 5 层、固定止盈按页面档位（当前 +0.8%）、硬止损按页面档位（当前反向 5%，可选 3% / 5% / 8%）',
      '趋势确认（开仓闸门，M9 放宽版）：普通空仓开首单与反手后重新开仓要求标准 6 趋势信号与方向一致——做多需 24h VWAP（96 根 15m 滚动）偏离 ≥0.7% + OBV 创 20 根新高 + ATR% 高于近 20 根 ATR% 均值 + 非 V 反插针；做空镜像（VWAP ≤ −0.7% + OBV 创 20 根新低 + ATR% 扩张 + 非 V 反）。未确认时保持空仓、下一根 15m 再判',
      '止盈续单免确认（M9 同款）：触发止盈滚动续单时按当时 15m EMA50 × 4H EMA80 重新判定新一轮方向后直接续开，不再重复标准 6 趋势确认；反手后重新开仓仍需确认',
      'BOLL 倍率判定（只用于选择本轮加仓倍率，不参与方向判断、不过滤开仓）：BOLL(20,2) 带宽 =（上轨 − 下轨）÷ 中轨，取过去 96 根（不含当根）中的分位；≥50% 判为宽幅行情 → 本轮用 1.9x 软马丁；<50% 判为常态行情 → 本轮沿用 2x 二叉马丁；至少需要 48 个历史样本，样本不足按常态 2x 处理',
      '倍率选择（每轮开首单时判定，一轮内固定）：止盈滚动续单与反手后重新开仓时同样按当时 BOLL 带宽分位重新选择；宽幅行情 1.9x 首单名义为 3,787.72 USDT，较 2x 的 3,225.81 提高约 17.4%，但摊低均价能力略弱',
      '每轮名义（按本轮宽幅 / 常态切换倍数）',
      '加仓：多头相对均价每下跌 1%、空头相对均价每上涨 1%，按本轮固定的倍数（1.9x 或 2x）加仓，最多 5 层',
      '止盈：多头均价 + 0.8%、空头均价 − 0.8% 整轮平仓；硬止损：相对持仓均价反向 5% 整轮平仓（跳空按开盘价）',
      '趋势反转反手：持仓期间当 15m EMA50 与 4H EMA80 相对上一根出现关系翻转（金叉或死叉）时，在当根 15m 收盘立刻按收盘价平掉当前轮，并按新趋势方向在同一收盘价尝试反向开新一轮首单；若新方向未通过趋势确认，则先平仓保持空仓等待；平仓与开仓分别收手续费',
      '若交叉发生前当根已触发止盈 / 强平，则按原有离场结束，不再反手；止盈当根不再二次反手；每轮开首单后中途不因 BOLL 分位变化改变本轮倍数',
    ],
    riskNotes: [
      `相比 M9：BOLL 分位 ≥50% 的宽幅行情首单名义从 ${rangeBase.toFixed(2)} 提高到 ${trendBase.toFixed(2)} USDT（+17.4%），宽幅段首单止盈收益同步放大；但趋势确认未通过时仍会保持空仓等待，存在空窗期（实测空仓根数随趋势口径变化，以页面当前回测为准），这是当前参数组合的取舍`,
      '趋势确认 VWAP 阈值从 1.0% 放宽到 0.7% 后轮次与净盈亏有所提高，但震荡市假信号磨损与连续亏损也可能增加；BOLL 只选择倍率，不能提高趋势确认通过率',
      '原均线口径下的历史评分与净盈亏不再适用；改为 15m EMA50 × 4H EMA80 趋势后，请以页面当前参数回测结果为准（20,000 U 全仓、5 层、止盈 1%、硬止损 5% 样本内约净盈亏 +235,101 USDT、胜率约 93.0%）；阈值与倍率均来自 2025-01 起同一样本内参数扫描，存在过拟合与行情切换衰减风险',
    ],
  };
}

/** 三个 M4 系列精选混合方案：在 M9 骨架上叠加标准 6 趋势市反向反手、收紧版标准 6 确认、反手冷却 / 带宽过滤与 BOLL 分位倍率 */
type HybridSchemeId = 'M13' | 'M14' | 'M15';

const HYBRID_SCHEME_IDS: HybridSchemeId[] = ['M13', 'M14', 'M15'];

function isHybridSchemeId(id: string): id is HybridSchemeId {
  return (HYBRID_SCHEME_IDS as string[]).includes(id);
}

const HYBRID_SPEC_META: Record<
  HybridSchemeId,
  {
    label: string;
    shortLabel: string;
    category: string;
    confirmVwap: number;
    trendRegimeVwap: number;
    spacingPct: number;
    stopLossPct: number;
    takeProfitPct: number;
    holdBars: number;
    minBandPct: number;
    regimeThreshold: number;
    trendMultiplier: number;
    rangeMultiplier: number;
    regimeTakeProfitScale: number;
    maxLayers: number;
    recheckTrendOnRollover: boolean;
    winNote: string;
  }
> = {
  M13: {
    label: 'M13 · 评分极值防守马丁',
    shortLabel: '评分极值防守马丁',
    category: 'M4 变体 · 评分极值 + 超低回撤',
    confirmVwap: 4.5,
    trendRegimeVwap: 1.0,
    spacingPct: 0.007,
    stopLossPct: 0.05,
    takeProfitPct: 0.006,
    holdBars: 32,
    minBandPct: 40,
    regimeThreshold: 40,
    trendMultiplier: 1.8,
    rangeMultiplier: 1.9,
    regimeTakeProfitScale: 1.2,
    maxLayers: 8,
    recheckTrendOnRollover: true,
    winNote: '20,000 U 全仓口径回测（15m EMA50 × 4H EMA80 趋势）：综合评分约 99、净盈亏约 +161,128 USDT、胜率约 97.3%、盈亏比约 83.05、最大回撤约 0.6% / 含浮亏 3.9%',
  },
  M14: {
    label: 'M14 · 均衡旗舰趋势马丁',
    shortLabel: '均衡旗舰趋势马丁',
    category: 'M4 变体 · 均衡旗舰（评分与收益双高）',
    confirmVwap: 4.5,
    trendRegimeVwap: 1.5,
    spacingPct: 0.006,
    stopLossPct: 0.05,
    takeProfitPct: 0.006,
    holdBars: 32,
    minBandPct: 40,
    regimeThreshold: 80,
    trendMultiplier: 1.7,
    rangeMultiplier: 1.9,
    regimeTakeProfitScale: 1.2,
    maxLayers: 8,
    recheckTrendOnRollover: true,
    winNote: '20,000 U 全仓口径回测（15m EMA50 × 4H EMA80 趋势）：综合评分约 98、净盈亏约 +204,279 USDT、胜率约 98.0%、盈亏比约 65.74、最大回撤约 0.7% / 含浮亏 5.3%',
  },
  M15: {
    label: 'M15 · 高收益趋势马丁',
    shortLabel: '高收益趋势马丁',
    category: 'M4 变体 · 高收益 + 低回撤',
    confirmVwap: 3.5,
    trendRegimeVwap: 1.5,
    spacingPct: 0.006,
    stopLossPct: 0.05,
    takeProfitPct: 0.006,
    holdBars: 32,
    minBandPct: 40,
    regimeThreshold: 80,
    trendMultiplier: 1.7,
    rangeMultiplier: 1.9,
    regimeTakeProfitScale: 1,
    maxLayers: 8,
    recheckTrendOnRollover: true,
    winNote: '20,000 U 全仓口径回测（15m EMA50 × 4H EMA80 趋势）：综合评分约 95、净盈亏约 +271,574 USDT、胜率约 98.0%、盈亏比约 15.84、最大回撤约 1.8% / 含浮亏 5.4%',
  },
};

function buildHybridSpec(id: HybridSchemeId, marginBudget: number = MARGIN_BUDGET): SchemeSpec {
  const meta = HYBRID_SPEC_META[id];
  const trendBase = baseNotionalOf({
    ...M4_BASE_CONFIG,
    marginBudget,
    maxLayers: meta.maxLayers,
    multiplier: meta.trendMultiplier,
  });
  const rangeBase = baseNotionalOf({
    ...M4_BASE_CONFIG,
    marginBudget,
    maxLayers: meta.maxLayers,
    multiplier: meta.rangeMultiplier,
  });
  const pct = (v: number) => `${Number((v * 100).toFixed(2))}%`;
  const regimeVwapText = `${meta.trendRegimeVwap.toFixed(1)}%`;
  const tpScale =
    meta.regimeTakeProfitScale !== 1 ? meta.regimeTakeProfitScale : null;
  const trendTpText = tpScale
    ? `；趋势市轮（BOLL 分位 ≥${meta.regimeThreshold}%）止盈放大 ×${tpScale}（${pct(meta.takeProfitPct)} → ${pct(meta.takeProfitPct * tpScale)}）`
    : '';
  const recheckText = meta.recheckTrendOnRollover
    ? '止盈滚动续单：触发止盈后立即按止盈价续开下一轮；每次续单按当时 15m EMA50 × 4H EMA80 重新判定新一轮方向——同向保留等值首单底仓（多层只平超出下一轮首单名义的部分）无缝续开，反向整轮全平后同价按新方向开首单；续单免重复趋势确认'
    : '止盈滚动续单：触发止盈后立即按止盈价续开下一轮，方向延续上一轮；多层保留等值首单底仓，单层全平后同价重开首单；续单免重复趋势确认';
  return {
    id,
    label: meta.label,
    shortLabel: meta.shortLabel,
    category: meta.category,
    summary: `${meta.label} 是 M4 系列的精选混合变体（最终仍属 M1 经典马丁的变体）：以 M9 的 15m EMA50 × 4H EMA80 方向 + 金叉/死叉反手 + 止盈滚动续单为骨架，叠加标准 6（VWAP ${regimeVwapText}）趋势市反向反手（方向相反时当根收盘平旧轮并同价反手开新一轮），并把开首单趋势确认收紧到标准 6 的 24h VWAP 偏离 ≥${meta.confirmVwap}%（OBV 创 20 根新高/低、ATR% 高于近 20 根均值、排除 V 反插针仍保留）；15m EMA50 × 4H EMA80 交叉反手要求持仓至少 ${meta.holdBars} 根 15m 且 15m BOLL 带宽分位 ≥${meta.minBandPct}%（降低震荡市来回反手）；每轮开首单按 15m BOLL(20,2) 带宽近 96 根分位 ≥${meta.regimeThreshold}% 时使用 ${meta.trendMultiplier}x 软马丁、否则 ${meta.rangeMultiplier}x 二叉马丁（一轮内固定）；固定 ${pct(meta.spacingPct)} 间距、最多 ${meta.maxLayers} 层、固定止盈 ${pct(meta.takeProfitPct)}${trendTpText}、相对持仓均价反向 ${pct(meta.stopLossPct)} 硬止损。推荐页面口径：全仓 10x、每轮保证金预算 20,000 U；${meta.winNote}。`,
    config: {
      ...M4_BASE_CONFIG,
      id,
      marginBudget,
      maxLayers: meta.maxLayers,
      multiplier: meta.rangeMultiplier,
      spacing: { type: 'fixed', pct: meta.spacingPct },
      takeProfitPct: meta.takeProfitPct,
      stopLossPct: meta.stopLossPct,
      reversalOnTrend: true,
      trendRegimeReversal: true,
      entryConfirmTrend: true,
      skipConfirmOnRollover: true,
      recheckTrendOnRollover: meta.recheckTrendOnRollover,
      reversalMinHoldingBars: meta.holdBars,
      reversalMinBandPct: meta.minBandPct,
      regimeMultiplier: {
        trend: meta.trendMultiplier,
        range: meta.rangeMultiplier,
      },
      regimeThresholdPct: meta.regimeThreshold,
      ...(tpScale ? { regimeTakeProfitScale: tpScale } : {}),
      rolloverOnTakeProfit: true,
    },
    rules: [
      `方向（M4 基础）：每轮开首单时 15m EMA50 ≥ 4H EMA80 做多、15m EMA50 < 4H EMA80 做空，多空双向；一轮中途不因 EMA 翻转直接改变方向，反手按下方规则执行`,
      `开仓趋势确认（标准 6 收紧版）：普通空仓开首单与反手后重新开仓要求当根标准 6 趋势信号与 15m EMA50 × 4H EMA80 方向一致——做多需 24h VWAP（96 根 15m 滚动）偏离 ≥${meta.confirmVwap}% + OBV 创 20 根新高 + ATR% 高于近 20 根 ATR% 均值 + 非 V 反插针；做空镜像（VWAP ≤ -${meta.confirmVwap}% + OBV 创 20 根新低 + ATR% 扩张 + 非 V 反）；未确认保持空仓、下一根 15m 再判`,
      `止盈续单免确认：触发止盈滚动续单时按当时 15m EMA50 × 4H EMA80 重判方向（${meta.recheckTrendOnRollover ? '同向保留底仓滚动，反向整轮全平后同价按新方向开首单' : '方向延续上一轮'}），不再重复标准 6 趋势确认`,
      `趋势市反向反手（标准 6 VWAP ${regimeVwapText}，即时同价反手）：持仓期间每根 15m 收盘若出现标准 6 趋势信号且方向与当前持仓相反，立即按收盘价平掉当前轮并同价尝试开新一轮（新方向未通过收紧版标准 6 确认则先保持空仓）；同向不操作、空仓不追信号；与 15m EMA50 × 4H EMA80 交叉反手分别判定，平仓原因按实际触发来源分别记为「趋势市反手」或「趋势反转反手」`,
      `15m EMA50 × 4H EMA80 交叉反手（加冷却与带宽过滤）：15m EMA50 × 4H EMA80 金叉 / 死叉当根 15m 收盘，且持仓至少 ${meta.holdBars} 根 15m 与 15m BOLL(20,2) 带宽分位 ≥${meta.minBandPct}% 同时满足时，立即按收盘价平旧轮并尝试按新方向同价开新一轮；若新方向未通过收紧版标准 6 确认则先空仓等待`,
      `每轮名义`,
      `加仓间距：多头相对持仓均价每下跌 ${pct(meta.spacingPct)}、空头相对均价每上涨 ${pct(meta.spacingPct)} 按本轮固定倍率（趋势市 ${meta.trendMultiplier}x / 震荡市 ${meta.rangeMultiplier}x）加仓，最多 ${meta.maxLayers} 层（趋势市首单约 ${trendBase.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})} USDT、震荡市首单约 ${rangeBase.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})} USDT，按页面所选每轮保证金预算缩放）`,
      `固定止盈 ${pct(meta.takeProfitPct)}${trendTpText}；硬止损：相对持仓均价反向 ${pct(meta.stopLossPct)} 整轮平仓（跳空按开盘价）`,
      recheckText,
      `止盈 / 硬止损 / 趋势市反手 / 15m EMA50 × 4H EMA80 交叉反手后，下一根 15m 按规则重新判断开仓；同一根先沿不利方向处理加仓与强平，再检查止盈 / 止损，止盈当根不再二次反手`,
    ],
    riskNotes: [
      meta.winNote,
      '本方案参数是在 2025-01-01 至 2026-12 的全部 15m 历史上按综合评分、净盈亏、胜率、回撤与成本横向搜索得到的样本内结果，存在过拟合与未来衰减风险；2025 与 2026 两个自然年均为正收益，但仍需按样本外 / 模拟盘复核',
      `每轮保证金预算按页面选择：20,000 U 时满层名义约 ${(marginBudget * LEVERAGE).toLocaleString('en-US')} USDT（以 20,000 为推荐口径）；10,000 U 时名义、盈亏、回撤与成本按比例缩小；VWAP 阈值、带宽过滤与持仓冷却共同降低换手，若放松过滤会显著提高交易次数与成本`,
      '硬止损与强平按收盘 / 跳空简化处理，未模拟滑点、阶梯维持保证金与 ADL；高胜率不代表零尾部风险，单边急跌仍可能触发硬止损或强平',
    ],
  };
}

/** 方案在 K 线图上展示的信号事件（趋势市 / 趋势反转 / 突破信号 K 线） */
export interface MartingaleSignalView {
  ts: number;
  side: 'long' | 'short';
  label: string;
  note: string;
}

export interface MartingaleBreakoutStatsView {
  mode: MartingaleBreakoutMode;
  /** 回测区间内突破信号 K 线数（向上 + 向下） */
  signals: number;
  /** 其中放量向上突破 K 线数 */
  upSignals: number;
  /** 其中放量向下突破 K 线数 */
  downSignals: number;
  /** 突破止损次数（空遇向上 / 多遇向下突破平仓止损的轮数） */
  reversals: number;
  /** 突破止损轮中盈利轮数 */
  reversalWins: number;
  /** 突破止损轮合计盈亏（USDT，含手续费与资金费） */
  reversalPnl: number;
  /** 突破止损轮平均盈亏（USDT） */
  reversalAvgPnl: number;
}

export interface MartingaleSchemeView {
  id: string;
  label: string;
  shortLabel: string;
  category: string;
  summary: string;
  rules: string[];
  riskNotes: string[];
  params: {
    marginMode: MartingaleMarginMode;
    leverage: number;
    marginBudget: number;
    baseNotional: number;
    maxLayers: number;
    multiplier: number;
    /** 仅 M10：每轮开首单时按 BOLL 带宽分位闸门切换加仓倍数（趋势市 / 震荡市） */
    regimeMultiplier: { trend: number; range: number } | null;
    /** BOLL 带宽分位阈值（百分位，M12 / M13 / M14 / M15 使用） */
    regimeThresholdPct: number | null;
    spacingType: 'fixed' | 'atr' | 'grid';
    spacingPct: number | null;
    atrMultiple: number | null;
    takeProfitPct: number;
    stopLossPct: number | null;
    trendFilter: boolean;
    reversalOnTrend: boolean;
    breakoutReversal: boolean;
    trendRegimeReversal: boolean;
    trendRegimeStopOnly: boolean;
    trendRule: MartingaleTrendMode | null;
    rolloverOnTakeProfit: boolean;
    breakoutMode: MartingaleBreakoutMode | null;
    entryConfirmTrend: boolean;
    feeRate: number;
    maintenanceMarginRate: number;
  };
  breakout: MartingaleBreakoutStatsView | null;
  signals: MartingaleSignalView[];
  result: MartingaleResult;
}

export interface MartingaleResponse {
  days: number;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  barTs: number;
  generatedAt: number;
  modes: {
    atr: { label: string; note: string };
    reverse: { label: string; note: string };
  };
  regimeNote: string;
  research: {
    title: string;
    summary: string;
    variants: string[];
  };
  riskModel: {
    title: string;
    assumptions: string[];
    liquidationFormula: {
      long: string;
      short: string;
    };
    disclaimer: string;
  };
  overfitNote: string;
  params: {
    principal: number;
    marginMode: MartingaleMarginMode;
    layers: number;
    takeProfitPct: number;
    leverage: number;
    marginBudget: number;
    feeRate: number;
    maintenanceMarginRate: number;
    atrPeriod: number;
    atrMultiple: number;
    /** 全站统一趋势口径：15m EMA50 × 4H EMA80 */
    emaFast: number;
    emaSlow: number;
    m4EmaFast: number;
    m4EmaSlow: number;
    m4EmaFastTimeframe: '15m';
    m4EmaSlowTimeframe: '4h';
    warmupBars: number;
    fundingInterval: string;
    m8Rule: MartingaleTrendMode;
  };
  funding: {
    points: number;
    from: number | null;
    to: number | null;
    note: string;
  };
  schemes: MartingaleSchemeView[];
}

const RESEARCH_SUMMARY =
  '经典合约马丁格尔的核心是「逆势加仓、摊低均价、等反弹一次性止盈」，市面上常见的增强主要围绕四个维度：加仓倍数（经典 2x 与更温和的 1.3–1.5x 软马丁）、加仓间距（固定百分比或按 ATR 波动率动态调整）、离场方式（固定止盈比例、移动止盈、硬止损或完全靠强平）、以及方向过滤（顺势 EMA/趋势过滤、震荡指标过滤）。这里挑选 4 套有代表性的方案：M1 经典 2x、M2 软马丁 1.5x、M3 ATR 动态间距（多空双向）、M4 趋势过滤，并追加七个子策略变体：M3L（M3 的固定做多版本：参考 M1 固定做多方向，保留 2×ATR 间距与 5% 硬止损）、M5（15m EMA50 × 4H EMA80 交叉立即平仓反手）、M9（M5 的趋势加速版：叠加标准 6 趋势确认并把 VWAP 阈值放宽到 1.0%，且止盈续单免重复确认）、M10（M5 的 BOLL 趋势市倍率切换变体：方向 / 交叉反手 / 间距 / 层数 / 止盈 / 硬止损 / 续单与 M5 完全一致，硬止损默认 5% 可按页面选 3% / 5% / 8%，BOLL 不参与方向判断，仅在每轮开首单（含止盈续单与反手后重新开仓）时按带宽近 96 根分位 ≥60% 选择 1.5x 软马丁、否则沿用 M5 的 2x 二叉马丁，一轮内倍率固定）、M11（M9 的 BOLL 趋势市倍率切换变体：保留 M9 放宽到 1.0% 的趋势确认与止盈续单免确认，仅在每轮开首单时按 BOLL 带宽分位 ≥60% 选择 1.5x 软马丁、否则沿用 M9 的 2x 二叉马丁，一轮内倍率固定）、M12（M9 趋势确认放宽版：VWAP 偏离阈值放宽到 0.7%，并按 BOLL 带宽近 96 根分位 ≥50% 的宽幅行情把本轮加仓倍数切换为 1.9x 软马丁、否则沿用 2x 二叉马丁，一轮内固定）、M6（C2 主组合双向放量突破共振：向上/向下突破唐奇安 20/50 + 量比 ≥4× + KDJ 过滤 + ATR% 扩张，方向相反时收盘止损，下一轮按 M4 重判方向）、M7（C6 强档：量比 ≥6× + KDJ 过滤 + 突破唐奇安 20/50，无 ATR% 条件）、M8（M4 趋势市反向止损：持仓期间按所选四档趋势市信号判断方向，同向不动、方向相反时当根收盘平旧轮，不在同一收盘价强制开仓，下一根 15m 收盘按 15m EMA50 × 4H EMA80 重新判断方向与开仓时机，空仓不追信号），共 16 套统一在本金 100,000 USDT、10x 逐仓、每轮保证金预算 10,000 USDT、双边 taker 0.05%、逐期计资金费的同一口径下，用 2025-01-01 起的全部 15m 数据回测对比。另设三个 M4 系列精选混合方案 M13 / M14 / M15：在 M9 骨架上叠加收紧版标准 6 确认（VWAP 3.5%–4.5%）、标准 6（VWAP 1.0%–1.5%）趋势市反向反手、15m EMA50 × 4H EMA80 交叉反手持仓冷却与 BOLL 带宽分位过滤以及 1.7x–1.9x BOLL 分位倍率切换；8 层、0.6%–0.7% 间距、0.6% 止盈、5% 硬止损，20,000 U 口径下综合评分约 95–99、净盈亏约 +16 万 ~ +27 万 USDT。图表上 hover 到开仓点展示的订单阶梯按当前页面所选层数与该方案实际间距动态生成：已成交层使用回测实际成交价，未触发的后续层按各方案加仓规则（固定间距 / ATR 间距 / 首单网格）推算为规划点位，与算法回测口径一致。';

const OVERFIT_NOTE =
  '参数是按常见马丁机器人配置取的整数值（1% / 2% 间距、2x / 1.5x 倍数、默认 5 层且页面可统一选 5 / 8 / 10 层、0.8% 止盈）；M1 / M2 / M3 / M6 / M7 新增的 5% / 8% 硬止损、M3 的 2×ATR + 15m EMA50 × 4H EMA80 趋势过滤与 M8 稳健 7d 口径，是在同一段 2025-01 至 2026-12 历史上对比后选定的样本内优化参数，并非独立样本外结论；M6 / M7 的突破阈值（量比 4× / 6×、KDJ 80 / 20、ATR% 均线）来自 2025-01 起放量向上突破复盘的样本内回测（docs/BTC放量向上突破复盘与指标可靠性回测-2026-12-23.md，其统计口径是突破后 8 根 15m 的最大涨幅，与本页马丁的持仓路径并不等价），向下突破按同一套条件镜像（收阴、跌破前 20/50 根低点、KDJ K>20），未单独做向下突破的历史样本复盘；即便如此，在同一段 2025-01-01 之后的历史上横向比较仍属于样本内对比，存在路径依赖与过拟合风险：2025-01 至 2026-12 的 BTC 走势（约 9.5 万 → 最高 12.6 万 → 最低 4.07 万 → 4.5 万）包含长时间下跌段，趋势过滤与止损 / 反手的表现高度依赖这段行情，不能外推到其他市况；M8 的四档趋势市阈值（标准 8b / 标准 6 / 两段式 / 稳健 7d）同样来自 docs/BTC趋势市判断标准实证评估-2025-2026.md 的同一段 2025-01 至 2026-12 样本，报告里的正确率是 K 线状态/事件级统计，不等价于马丁持仓路径下的净收益，M8 属样本内对比，不能外推到其他市况；M9 / M11 把 M8 标准 6 用作开仓 / 续单趋势确认，并与 M5 的 15m EMA50 × 4H EMA80 交叉反手组合，同样属于同一段样本内的规则拼接，存在过拟合与未来信号稀疏的风险；M9 / M11 把标准 6 的 VWAP 偏离阈值放宽到 1.0% 且止盈续单免重复确认，M11 另叠加 BOLL 趋势市倍率切换，属于为进一步提高净盈亏做的样本内阈值放宽，过拟合与行情切换衰减风险更高；M13 / M14 / M15 是在 M4 系列全部参数（方向口径、开仓确认、趋势市反手、EMA 交叉反手、续单规则、倍率闸门、层数、间距、止盈、止损等）上做全局扫描后选出的样本内落点，仍属同一段 2025-01 至 2026-12 样本，对层数、间距、止盈与续单免确认等参数存在明显参数悬崖，存在过拟合与行情切换衰减风险。';

export interface MartingaleScanCandidate {
  design: {
    leverage: number;
    layers: number;
    tp: number;
    stop: number | null;
  };
  stats: MartingaleResponse['schemes'][number]['result']['stats'];
  risk: MartingaleResponse['schemes'][number]['result']['risk'];
  fundingCost: number;
  fees: number;
  orders: number;
  rounds: number;
  reversePnl: number;
  reverseWins: number;
  yearly: { year: number; pnl: number }[];
  maxFlatBars: number;
  flatBars: number;
}

export interface MartingaleScanResponse {
  scheme: string;
  label: string;
  marginMode: MartingaleMarginMode;
  principal: number;
  marginBudget: number;
  feeRate: number;
  bars: number;
  from: number;
  to: number;
  leverageOptions: number[];
  layerOptions: number[];
  takeProfitOptions: number[];
  stopLossOptions: (number | null)[];
  breakout: { mode: 'C2' | 'C6'; signals: number } | null;
  reversalLabel: string | null;
  candidates: MartingaleScanCandidate[];
}

@Injectable()
export class MartingaleService {
  private readonly logger = new Logger(MartingaleService.name);
  private readonly cache = new Map<
    string,
    { at: number; barTs: number; result: MartingaleResponse }
  >();
  private readonly pending = new Map<string, Promise<MartingaleResponse>>();
  private readonly scanCache = new Map<string, MartingaleScanResponse>();

  constructor(
    private readonly marketService: MarketService,
    private readonly metricsService: OkxMetricsService,
  ) {}

  async run(
    marginMode: MartingaleMarginMode = 'isolated',
    layers = 5,
    takeProfitPct = 0.008,
    trendRule: MartingaleTrendMode = 'early',
    atrMultiple = 2,
    stopLossOverridePct?: number,
    marginBudget = MARGIN_BUDGET,
  ): Promise<MartingaleResponse> {
    const start = STRATEGY_START_TS;
    const stopKey = stopLossOverridePct ?? 'default';
    const cacheKey = `${start}:${marginMode}:${layers}:${takeProfitPct}:${trendRule}:${atrMultiple}:${stopKey}:${marginBudget}`;
    const cached = this.cache.get(cacheKey);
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
    if (
      cached &&
      cached.barTs === latestBarTs &&
      Date.now() - cached.at < CACHE_TTL
    ) {
      return cached.result;
    }

    const pendingKey = `${start}:${latestBarTs}:${marginMode}:${layers}:${takeProfitPct}:${trendRule}:${atrMultiple}:${stopKey}:${marginBudget}`;
    const inflight = this.pending.get(pendingKey);
    if (inflight) {
      return inflight.catch(() => {
        const stale = this.cache.get(cacheKey);
        if (stale) return stale.result;
        throw new Error('合约马丁格尔回测失败');
      });
    }

    const task = this.compute(
      start,
      latestBarTs,
      marginMode,
      layers,
      takeProfitPct,
      trendRule,
      atrMultiple,
      stopLossOverridePct,
      marginBudget,
    )
      .catch((error) => {
        // 交易所限流 / 临时抓取失败时优先返回上一根 K 线的缓存结果，避免整页报错
        const stale = this.cache.get(cacheKey);
        if (stale) {
          this.logger.warn(
            `合约马丁格尔回测刷新失败，先返回缓存结果：${(error as Error).message}`,
          );
          return stale.result;
        }
        throw error;
      })
      .finally(() => {
        this.pending.delete(pendingKey);
      });
    this.pending.set(pendingKey, task);
    return task;
  }

  /** 单个马丁格尔方案的参数扫描：杠杆 / 层数 / 止盈 / 硬止损网格（固定当前保证金模式） */
  async scan(
    schemeId: string,
    marginMode: MartingaleMarginMode,
    trendRule: MartingaleTrendMode = 'early',
    atrMultiple = 2,
    marginBudget = MARGIN_BUDGET,
  ): Promise<MartingaleScanResponse> {
    const cacheKey = `${schemeId}:${marginMode}:${trendRule}:${atrMultiple}:${marginBudget}`;
    const cached = this.scanCache.get(cacheKey);
    if (cached) return cached;
    const start = STRATEGY_START_TS;
    const [fifteen, fundingHistory] = await Promise.all([
      this.marketService.getHistorySince('15m', start),
      this.metricsService.getFundingHistory().catch(() => null),
    ]);
    const candles = fifteen.candles;
    const closes = candles.map((candle) => candle.close);
    const atrSeries = atr(candles, ATR_PERIOD);
    /** 全站统一趋势口径：15m EMA50 快线 + 4H EMA80 慢线（由完整 4H 柱计算，盘中不变） */
    const m4EmaFast = ema(closes, M4_TREND_FAST_PERIOD);
    const m4EmaSlow = buildHtfEmaSeries(candles, 240, M4_TREND_SLOW_PERIOD);
    const adxSeries = adx(candles, ATR_PERIOD);
    const dmiSeries = dmi(candles, ATR_PERIOD);
    const rsiSeries = rsi(closes, 14);
    const regimes = buildRegimes(candles, adxSeries, atrSeries);
    const kdjK = kdj(candles).k;
    const breakoutsC2 = buildBreakoutFlags(candles, kdjK, atrSeries, 'C2');
    const breakoutsC6 = buildBreakoutFlags(candles, kdjK, atrSeries, 'C6');
    const trendFlags = buildTrendFlags(candles, {
      mode: trendRule,
      atr: atrSeries,
      adx: dmiSeries.adx,
      pdi: dmiSeries.pdi,
      mdi: dmiSeries.mdi,
      rsi: rsiSeries,
    });
    const confirmStandard = buildTrendFlags(candles, {
      mode: 'accurate',
      atr: atrSeries,
      adx: dmiSeries.adx,
      pdi: dmiSeries.pdi,
      mdi: dmiSeries.mdi,
      rsi: rsiSeries,
    });
    const hybridConfirm35 = buildTrendFlags(candles, {
      mode: 'accurate',
      atr: atrSeries,
      adx: dmiSeries.adx,
      pdi: dmiSeries.pdi,
      mdi: dmiSeries.mdi,
      rsi: rsiSeries,
      accurateVwapThreshold: 3.5,
    });
    const hybridConfirm45 = buildTrendFlags(candles, {
      mode: 'accurate',
      atr: atrSeries,
      adx: dmiSeries.adx,
      pdi: dmiSeries.pdi,
      mdi: dmiSeries.mdi,
      rsi: rsiSeries,
      accurateVwapThreshold: 4.5,
    });
    const confirmVwap1 = buildTrendFlags(candles, {
      mode: 'accurate',
      atr: atrSeries,
      adx: dmiSeries.adx,
      pdi: dmiSeries.pdi,
      mdi: dmiSeries.mdi,
      rsi: rsiSeries,
      accurateVwapThreshold: 1.0,
    });
    const confirmVwap07 = buildTrendFlags(candles, {
      mode: 'accurate',
      atr: atrSeries,
      adx: dmiSeries.adx,
      pdi: dmiSeries.pdi,
      mdi: dmiSeries.mdi,
      rsi: rsiSeries,
      accurateVwapThreshold: 0.7,
    });
    const funding = fundingHistory?.points ?? [];
    const specs: SchemeSpec[] = [
      ...SCHEME_SPECS,
      buildM8Spec(trendRule),
      buildM9Spec(),
      buildM10Spec(marginBudget),
      buildM11Spec(marginBudget),
      buildM12Spec(marginBudget),
      buildHybridSpec('M13', marginBudget),
      buildHybridSpec('M14', marginBudget),
      buildHybridSpec('M15', marginBudget),
    ];
    const spec = specs.find((item) => item.id === schemeId);
    if (!spec) throw new Error(`未知马丁格尔方案：${schemeId}`);
    const supportsStopLossTier = ['M5', 'M6', 'M7', 'M8', 'M9', 'M10', 'M11', 'M12'].includes(spec.id);
    const isHybridScheme = isHybridSchemeId(spec.id);
    const leverageOptions = [3, 4, 5, 6, 8, 10];
    const layerOptions = isHybridScheme ? [spec.config.maxLayers] : [5, 8, 10];
    const takeProfitOptions = isHybridScheme
      ? [Number((spec.config.takeProfitPct * 100).toFixed(2))]
      : [0.8, 1, 2, 3];
    const stopLossOptions: (number | null)[] = supportsStopLossTier
      ? [3, 5, 8]
      : [
          spec.config.stopLossPct === undefined
            ? null
            : Number((spec.config.stopLossPct * 100).toFixed(2)),
        ];
    const spacing =
      spec.config.spacing.type === 'atr'
        ? { ...spec.config.spacing, multiple: atrMultiple }
        : spec.config.spacing;
    const breakoutFlags = spec.breakoutMode ? (spec.breakoutMode === 'C2' ? breakoutsC2 : breakoutsC6) : null;
    const hybridMeta = isHybridScheme
      ? HYBRID_SPEC_META[spec.id as HybridSchemeId]
      : null;
    const confirmTrends =
      spec.id === 'M12'
        ? confirmVwap07
        : spec.id === 'M9' || spec.id === 'M11'
          ? confirmVwap1
          : hybridMeta
            ? hybridMeta.confirmVwap === 4.5
              ? hybridConfirm45
              : hybridConfirm35
            : confirmStandard;
    const hybridTrends =
      hybridMeta?.trendRegimeVwap === 1.0 ? confirmVwap1 : confirmStandard;
    const yearStart = (year: number) => Date.parse(`${year}-01-01T00:00:00+08:00`);
    const candidates: MartingaleScanCandidate[] = [];
    for (const leverage of leverageOptions) {
      for (const layers of layerOptions) {
        for (const tp of takeProfitOptions) {
          for (const stopOpt of stopLossOptions) {
            const stopLossPct = supportsStopLossTier
              ? stopOpt === null ? undefined : stopOpt / 100
              : spec.config.stopLossPct;
            const config: MartingaleConfig = {
              ...spec.config,
              spacing,
              stopLossPct,
              marginMode,
              leverage,
              maxLayers: isHybridScheme ? spec.config.maxLayers : layers,
              takeProfitPct: isHybridScheme ? spec.config.takeProfitPct : tp / 100,
              marginBudget,
            };
            const res = runMartingale({
              idPrefix: `scan-${spec.id}-${leverage}-${layers}-${tp}-${stopOpt}`,
              candles,
              funding,
              atr: atrSeries,
              ema20: m4EmaFast,
              ema60: m4EmaSlow,
              regimes,
              breakouts: breakoutFlags ?? undefined,
              trends: isHybridScheme ? hybridTrends : trendFlags,
              confirmTrends,
              config,
              warmupBars: WARMUP_BARS,
              label: 'scan',
            });
            const fees =
              res.trades.reduce((sum, trade) => sum + trade.fee, 0) +
              (res.floating?.layerDetails.reduce((sum, layer) => sum + layer.fee, 0) ?? 0);
            const yearly = [2025, 2026].map((year) => {
              const ys = yearStart(year);
              const ye = yearStart(year + 1);
              const pnl = res.trades
                .filter((trade) => trade.exitTs >= ys && trade.exitTs < ye)
                .reduce((sum, trade) => sum + trade.pnl, 0);
              return { year, pnl };
            });
            let maxFlatBars = 0;
            let flatBars = 0;
            for (let i = 1; i < res.trades.length; i += 1) {
              const gap = Math.max(0, Math.round((res.trades[i].entryTs - res.trades[i - 1].exitTs) / 900_000) - 1);
              flatBars += gap;
              if (gap > maxFlatBars) maxFlatBars = gap;
            }
            const orders =
              res.trades.reduce((sum, trade) => sum + trade.layers, 0) +
              (res.floating ? res.floating.layers : 0);
            const rounds = res.trades.length + (res.floating ? 1 : 0);
            const reverseTrades = res.trades.filter((trade) => trade.reason === 'reverse');
            candidates.push({
              design: {
                leverage,
                layers,
                tp,
                stop: stopLossPct === undefined ? null : Number((stopLossPct * 100).toFixed(2)),
              },
              stats: res.stats,
              risk: res.risk,
              fundingCost: res.funding.totalCost,
              fees,
              orders,
              rounds,
              reversePnl: reverseTrades.reduce((sum, trade) => sum + trade.pnl, 0),
              reverseWins: reverseTrades.filter((trade) => trade.pnl > 0).length,
              yearly,
              maxFlatBars,
              flatBars,
            });
          }
        }
      }
    }
    const breakout =
      spec.breakoutMode && breakoutFlags
        ? {
            mode: spec.breakoutMode,
            signals:
              breakoutFlags.up.filter(Boolean).length +
              breakoutFlags.down.filter(Boolean).length,
          }
        : null;
    const reversalLabel = spec.config.trendRegimeReversal
      ? spec.config.trendRegimeStopOnly
        ? '趋势市反向止损'
        : '趋势市反手'
      : spec.breakoutMode
        ? `突破止损 ${spec.breakoutMode}`
        : spec.config.reversalOnTrend
          ? '趋势反转反手'
          : spec.config.breakoutReversal
            ? '突破止损'
            : null;
    const response: MartingaleScanResponse = {
      scheme: spec.id,
      label: spec.label,
      marginMode,
      principal: MARTINGALE_START_BALANCE,
      marginBudget,
      feeRate: FEE_RATE,
      bars: candles.length,
      from: candles[0].timestamp,
      to: candles[candles.length - 1].timestamp,
      leverageOptions,
      layerOptions,
      takeProfitOptions,
      stopLossOptions: stopLossOptions.map((stop) => (stop === null ? null : stop)),
      breakout,
      reversalLabel,
      candidates,
    };
    this.scanCache.set(cacheKey, response);
    return response;
  }

  private async compute(
    start: number,
    latestBarTs: number,
    marginMode: MartingaleMarginMode,
    layers: number,
    takeProfitPct: number,
    trendRule: MartingaleTrendMode,
    atrMultiple: number,
    stopLossOverridePct: number | undefined,
    marginBudget: number,
  ): Promise<MartingaleResponse> {
    const started = Date.now();
    const [fifteen, fundingHistory] = await Promise.all([
      this.marketService.getHistorySince('15m', start),
      this.metricsService.getFundingHistory().catch((error) => {
        this.logger.warn(
          `资金费率历史抓取失败，马丁格尔资金费将按缺口标注：${(error as Error).message}`,
        );
        return null;
      }),
    ]);

    const candles = fifteen.candles;
    if (candles.length < MIN_BARS) {
      throw new Error(`15m 历史 K 线不足，只拿到 ${candles.length} 根`);
    }
    if (!candles.length) throw new Error('15m 历史 K 线为空');

    const closes = candles.map((candle) => candle.close);
    const atrSeries = atr(candles, ATR_PERIOD);
    /** 全站统一趋势口径：15m EMA50 快线 + 4H EMA80 慢线（由完整 4H 柱计算，盘中不变） */
    const m4EmaFast = ema(closes, M4_TREND_FAST_PERIOD);
    const m4EmaSlow = buildHtfEmaSeries(candles, 240, M4_TREND_SLOW_PERIOD);
    const adxSeries = adx(candles, ATR_PERIOD);
    const dmiSeries = dmi(candles, ATR_PERIOD);
    const rsiSeries = rsi(closes, 14);
    const regimes = buildRegimes(candles, adxSeries, atrSeries);
    const kdjK = kdj(candles).k;
    const breakoutsC2 = buildBreakoutFlags(candles, kdjK, atrSeries, 'C2');
    const breakoutsC6 = buildBreakoutFlags(candles, kdjK, atrSeries, 'C6');
    const trendFlags = buildTrendFlags(candles, {
      mode: trendRule,
      atr: atrSeries,
      adx: dmiSeries.adx,
      pdi: dmiSeries.pdi,
      mdi: dmiSeries.mdi,
      rsi: rsiSeries,
    });
    /** M9 / M11 固定使用「最高正确率标准 6」作为开仓 / 续单趋势确认，不受 M8 趋势口径下拉影响 */
    const confirmTrendFlags = buildTrendFlags(candles, {
      mode: 'accurate',
      atr: atrSeries,
      adx: dmiSeries.adx,
      pdi: dmiSeries.pdi,
      mdi: dmiSeries.mdi,
      rsi: rsiSeries,
    });
    /** M9 候选：放宽 VWAP 偏离阈值后的标准 6 确认 */
    const m10ConfirmTrendFlags = buildTrendFlags(candles, {
      mode: 'accurate',
      atr: atrSeries,
      adx: dmiSeries.adx,
      pdi: dmiSeries.pdi,
      mdi: dmiSeries.mdi,
      rsi: rsiSeries,
      accurateVwapThreshold: 1.0,
    });
    /** M12：VWAP 偏离阈值进一步放宽到 0.7% 的标准 6 确认 */
    const m12ConfirmTrendFlags = buildTrendFlags(candles, {
      mode: 'accurate',
      atr: atrSeries,
      adx: dmiSeries.adx,
      pdi: dmiSeries.pdi,
      mdi: dmiSeries.mdi,
      rsi: rsiSeries,
      accurateVwapThreshold: 0.7,
    });
    /** 混合方案收紧版标准 6 确认：M15 用 VWAP 3.5%，M13 / M14 用 4.5% */
    const hybridConfirm35 = buildTrendFlags(candles, {
      mode: 'accurate',
      atr: atrSeries,
      adx: dmiSeries.adx,
      pdi: dmiSeries.pdi,
      mdi: dmiSeries.mdi,
      rsi: rsiSeries,
      accurateVwapThreshold: 3.5,
    });
    const hybridConfirm45 = buildTrendFlags(candles, {
      mode: 'accurate',
      atr: atrSeries,
      adx: dmiSeries.adx,
      pdi: dmiSeries.pdi,
      mdi: dmiSeries.mdi,
      rsi: rsiSeries,
      accurateVwapThreshold: 4.5,
    });

    const funding = fundingHistory?.points ?? [];
    const isCross = marginMode === 'cross';
    const marginLabel = isCross ? '全仓' : '逐仓';
    const tpPct = Number((takeProfitPct * 100).toFixed(2));
    const tpLabel = `${tpPct}%`;
    const fmtBudget = (value: number, digits = 2) =>
      value.toLocaleString('en-US', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });
    /** 文案里的默认 10,000 USDT 预算、满层名义与首单名义，按当前所选保证金预算同步缩放 */
    const adaptBudgetText = (text: string): string => {
      if (marginBudget === MARGIN_BUDGET) return text;
      const fullNotional = marginBudget * LEVERAGE;
      const base2x = fullNotional / 31;
      const base15x = fullNotional / 13.1875;
      const base19x = fullNotional / 26.4011;
      return text
        .replaceAll('3,225.81', fmtBudget(base2x))
        .replaceAll('7,582.94', fmtBudget(base15x))
        .replaceAll('3,787.72', fmtBudget(base19x))
        .replaceAll(
          '满层名义合计不超过 100,000 USDT',
          `满层名义合计不超过 ${fmtBudget(fullNotional, 0)} USDT`,
        )
        .replaceAll('满层合计 100,000 USDT', `满层合计 ${fmtBudget(fullNotional, 0)} USDT`)
        .replaceAll('满层 100,000 USDT', `满层 ${fmtBudget(fullNotional, 0)} USDT`)
        .replaceAll('10,000 USDT', `${fmtBudget(marginBudget, 0)} USDT`);
    };
    const adaptMarginText = (text: string): string => {
      let adapted = isCross ? text.replace(/逐仓/g, '全仓') : text;
      adapted = adapted.replace(/最多 \d+ 层/g, `最多 ${layers} 层`);
      adapted = adapted.replace(
        /首单 \+ \d+ 次加仓/g,
        `首单 + ${layers - 1} 次加仓`,
      );
      return adaptBudgetText(adapted);
    };
    /** ATR 间距倍数可切换：把文案里的默认 2×ATR 同步成当前所选倍数 */
    const adaptAtrText = (text: string): string =>
      text.replace(/(?<!\d)2\s*×\s*ATR/g, `${atrMultiple}×ATR`);
    const adaptText = (text: string, defaultTakeProfitPct: number): string => {
      const defaultLabel = `${Number((defaultTakeProfitPct * 100).toFixed(2))}%`;
      return adaptAtrText(
        adaptMarginText(text).replaceAll(defaultLabel, tpLabel),
      );
    };

    const schemeSpecs: SchemeSpec[] = [
      ...SCHEME_SPECS,
      buildM8Spec(trendRule),
      buildM9Spec(),
      buildM10Spec(marginBudget),
      buildM11Spec(marginBudget),
      buildM12Spec(marginBudget),
      buildHybridSpec('M13', marginBudget),
      buildHybridSpec('M14', marginBudget),
      buildHybridSpec('M15', marginBudget),
    ];
    const schemeViews: MartingaleSchemeView[] = schemeSpecs.map((spec) => {
      const baseSpacing = spec.config.spacing;
      const spacing =
        baseSpacing.type === 'atr'
          ? { ...baseSpacing, multiple: atrMultiple }
          : baseSpacing;
      /** 硬止损档位可切换的方案：M5 / M6 / M7 / M8 / M9 / M10 / M11 / M12；未选择覆盖时沿用各方案默认档位（M6 默认 8%，其余默认 5%） */
      const supportsStopLossTier =
        spec.id === 'M5' ||
        spec.id === 'M6' ||
        spec.id === 'M7' ||
        spec.id === 'M8' ||
        spec.id === 'M9' ||
        spec.id === 'M10' ||
        spec.id === 'M11' ||
        spec.id === 'M12';
      const defaultStopPct = spec.config.stopLossPct;
      const isHybridScheme = isHybridSchemeId(spec.id);
      const hybridMeta = isHybridScheme
        ? HYBRID_SPEC_META[spec.id as HybridSchemeId]
        : null;
      const effectiveStopPct =
        supportsStopLossTier && stopLossOverridePct !== undefined
          ? stopLossOverridePct
          : defaultStopPct;
      const adaptStopLossText = (text: string): string => {
        if (
          !supportsStopLossTier ||
          stopLossOverridePct === undefined ||
          defaultStopPct === undefined
        ) {
          return text;
        }
        const defaultLabel = `${Number((defaultStopPct * 100).toFixed(2))}%`;
        const overrideLabel = `${Number((stopLossOverridePct * 100).toFixed(2))}%`;
        return text.replaceAll(`反向 ${defaultLabel}`, `反向 ${overrideLabel}`);
      };
      const config: MartingaleConfig = {
        ...spec.config,
        marginBudget,
        stopLossPct: effectiveStopPct,
        spacing,
        marginMode,
        maxLayers: isHybridScheme ? spec.config.maxLayers : layers,
        takeProfitPct: isHybridScheme ? spec.config.takeProfitPct : takeProfitPct,
      };
      /** 新混合方案固定自身层数 / 止盈 / 间距，文案不随页面全局层数 / 止盈档位改写 */
      const adaptHybridText = (text: string): string => {
        let adapted = isCross ? text.replace(/逐仓/g, '全仓') : text;
        adapted = adapted.replace(/^10,000 USDT$/, `${fmtBudget(marginBudget, 0)} USDT`);
        return adaptBudgetText(adapted);
      };
      const breakoutFlags = spec.breakoutMode
        ? spec.breakoutMode === 'C2'
          ? breakoutsC2
          : breakoutsC6
        : null;
      const result = runMartingale({
        idPrefix: `mg-${spec.id}`,
        candles,
        funding,
        atr: atrSeries,
        ema20: m4EmaFast,
        ema60: m4EmaSlow,
        regimes,
        breakouts: breakoutFlags ?? undefined,
        trends: hybridMeta
          ? hybridMeta.trendRegimeVwap === 1.0
            ? m10ConfirmTrendFlags
            : confirmTrendFlags
          : trendFlags,
        confirmTrends: spec.id === 'M12'
          ? m12ConfirmTrendFlags
          : spec.id === 'M9' || spec.id === 'M11'
            ? m10ConfirmTrendFlags
            : hybridMeta
              ? hybridMeta.confirmVwap === 4.5
                ? hybridConfirm45
                : hybridConfirm35
              : confirmTrendFlags,
        config,
        warmupBars: WARMUP_BARS,
        label: spec.label,
      });
      const reversalTrades = result.trades.filter(
        (trade) => trade.reason === 'reverse',
      );
      const breakout: MartingaleBreakoutStatsView | null = spec.breakoutMode
        ? {
            mode: spec.breakoutMode,
            signals: breakoutFlags
              ? breakoutFlags.up.filter(Boolean).length +
                breakoutFlags.down.filter(Boolean).length
              : 0,
            upSignals: breakoutFlags
              ? breakoutFlags.up.filter(Boolean).length
              : 0,
            downSignals: breakoutFlags
              ? breakoutFlags.down.filter(Boolean).length
              : 0,
            reversals: reversalTrades.length,
            reversalWins: reversalTrades.filter((trade) => trade.pnl > 0)
              .length,
            reversalPnl: Number(
              reversalTrades
                .reduce((sum, trade) => sum + trade.pnl, 0)
                .toFixed(2),
            ),
            reversalAvgPnl: reversalTrades.length
              ? Number(
                  (
                    reversalTrades.reduce((sum, trade) => sum + trade.pnl, 0) /
                    reversalTrades.length
                  ).toFixed(2),
                )
              : 0,
          }
        : null;
      const signals: MartingaleSignalView[] = [];
      if (spec.id === 'M8') {
        const meta = M8_TREND_RULE_META[trendRule];
        for (let i = 0; i < candles.length; i += 1) {
          if (trendFlags.up[i] && !trendFlags.down[i]) {
            signals.push({
              ts: candles[i].timestamp,
              side: 'long',
              label: '趋势市向上',
              note: `趋势市口径：${meta.label}；持空仓时当根收盘价反向止损平空（不在同价强制开多，下一根 15m 收盘按 15m EMA50 × 4H EMA80 重判方向与开仓时机），持多仓不操作`,
            });
          } else if (trendFlags.down[i] && !trendFlags.up[i]) {
            signals.push({
              ts: candles[i].timestamp,
              side: 'short',
              label: '趋势市向下',
              note: `趋势市口径：${meta.label}；持多仓时当根收盘价反向止损平多（不在同价强制开空，下一根 15m 收盘按 15m EMA50 × 4H EMA80 重判方向与开仓时机），持空仓不操作`,
            });
          }
        }
      } else if (spec.config.reversalOnTrend) {
        for (let i = 1; i < candles.length; i += 1) {
          const fast = m4EmaFast[i];
          const slow = m4EmaSlow[i];
          const prevFast = m4EmaFast[i - 1];
          const prevSlow = m4EmaSlow[i - 1];
          if (
            !Number.isFinite(fast) ||
            !Number.isFinite(slow) ||
            !Number.isFinite(prevFast) ||
            !Number.isFinite(prevSlow)
          ) {
            continue;
          }
          if (prevFast < prevSlow && fast >= slow) {
            signals.push({
              ts: candles[i].timestamp,
              side: 'long',
              label: `${M4_TREND_FAST_LABEL} × ${M4_TREND_SLOW_LABEL} 金叉`,
              note: `趋势反转信号：${M4_TREND_FAST_LABEL} 上穿 ${M4_TREND_SLOW_LABEL}，持空仓时当根收盘价平空并反手开多，持多仓不操作`,
            });
          } else if (prevFast >= prevSlow && fast < slow) {
            signals.push({
              ts: candles[i].timestamp,
              side: 'short',
              label: `${M4_TREND_FAST_LABEL} × ${M4_TREND_SLOW_LABEL} 死叉`,
              note: `趋势反转信号：${M4_TREND_FAST_LABEL} 下穿 ${M4_TREND_SLOW_LABEL}，持多仓时当根收盘价平多并反手开空，持空仓不操作`,
            });
          }
        }
      } else if (spec.breakoutMode && breakoutFlags) {
        const modeLabel = spec.breakoutMode === 'C6' ? 'C6 强档' : 'C2 主组合';
        for (let i = 0; i < candles.length; i += 1) {
          if (breakoutFlags.up[i] && !breakoutFlags.down[i]) {
            signals.push({
              ts: candles[i].timestamp,
              side: 'long',
              label: '放量向上突破',
              note: `${modeLabel} 突破信号：持空仓时当根收盘价止损；持多仓不操作，下一根按 M4 的 15m EMA50 × 4H EMA80 重判方向`,
            });
          } else if (breakoutFlags.down[i] && !breakoutFlags.up[i]) {
            signals.push({
              ts: candles[i].timestamp,
              side: 'short',
              label: '放量向下突破',
              note: `${modeLabel} 突破信号：持多仓时当根收盘价止损；持空仓不操作，下一根按 M4 的 15m EMA50 × 4H EMA80 重判方向`,
            });
          }
        }
      }

      const effectiveTextLayers = isHybridScheme ? config.maxLayers : layers;
      const layerRule = isHybridScheme
        ? adaptHybridText(layerRuleText(config, effectiveTextLayers, marginMode))
        : adaptMarginText(layerRuleText(config, layers, marginMode));
      const rolloverBaseText = spec.config.regimeMultiplier
        ? `按下一轮 BOLL 带宽分位闸门确定（趋势市 ${spec.config.regimeMultiplier.trend}x 首单 ${baseNotionalOf(
            { ...config, multiplier: spec.config.regimeMultiplier.trend },
          ).toFixed(2)} USDT / 震荡市 ${spec.config.regimeMultiplier.range}x 首单 ${baseNotionalOf(
            { ...config, multiplier: spec.config.regimeMultiplier.range },
          ).toFixed(2)} USDT）`
        : `${baseNotionalOf(config).toFixed(2)} USDT`;
      const rules = [
        ...spec.rules.map((rule) =>
          /^(每轮名义|每层名义)/.test(rule)
            ? layerRule
            : isHybridScheme
              ? adaptHybridText(rule)
              : adaptStopLossText(adaptText(rule, spec.config.takeProfitPct)),
        ),
        ...(spec.config.rolloverOnTakeProfit && !isHybridScheme
          ? [
              spec.config.recheckTrendOnRollover
                ? `止盈滚动续单（不等下一根 15m，每次续单按当时 15m EMA50 × 4H EMA80 重新判定新一轮方向）：触发止盈时先看 15m EMA50 与 4H EMA80——若新方向与上一轮相同，沿用滚动续单：多层持仓只平掉超出下一轮首单名义 ${rolloverBaseText} 的部分锁定利润，保留等值首单的底仓作为新一轮首单（底仓不另收开仓费）；仅 1 层持仓则全平并在同一止盈价重开首单（平仓与开仓各收一次手续费）。若新方向与上一轮相反，则整轮全平（收平仓费）并立即在同一止盈价按新方向开新一轮首单（收开仓费）。新一轮后续加仓 / 止盈仍按 M4 规则执行，空仓时仍按下一根 15m 收盘的 15m EMA50 × 4H EMA80 开首单`
                : `止盈滚动续单（不等下一根 15m）：触发止盈时立即按止盈价续开下一轮（方向延续上一轮）——若本轮多层持仓，只平掉超出下一轮首单名义 ${rolloverBaseText} 的部分锁定利润，保留等值首单的底仓作为新一轮首单（底仓不另收开仓费）；若本轮仅 1 层持仓，则全部平掉并在同一止盈价立即重开新一轮首单（平仓与开仓各收一次手续费）。新一轮后续加仓 / 止盈仍按对应 M4 规则执行，空仓时仍按下一根 15m 收盘的 15m EMA50 × 4H EMA80 开首单`,
            ]
          : []),
      ];
      return {
        id: spec.id,
        label: spec.label,
        shortLabel: spec.shortLabel,
        category: spec.category,
        summary: isHybridScheme
          ? adaptHybridText(spec.summary)
          : adaptStopLossText(
              adaptText(spec.summary, spec.config.takeProfitPct),
            ),
        rules,
        riskNotes: spec.riskNotes.map((note) =>
          isHybridScheme
            ? adaptHybridText(note)
            : adaptStopLossText(adaptText(note, spec.config.takeProfitPct)),
        ),
        params: {
          marginMode,
          leverage: spec.config.leverage,
          marginBudget: config.marginBudget,
          baseNotional: Number(baseNotionalOf(config).toFixed(2)),
          maxLayers: config.maxLayers,
          multiplier: spec.config.multiplier,
          regimeMultiplier: spec.config.regimeMultiplier ?? null,
          regimeThresholdPct: spec.config.regimeThresholdPct ?? null,
          spacingType: spacing.type,
          spacingPct:
            spacing.type === 'fixed' || spacing.type === 'grid'
              ? spacing.pct
              : null,
          atrMultiple: spacing.type === 'atr' ? spacing.multiple : null,
          takeProfitPct: config.takeProfitPct,
          stopLossPct: effectiveStopPct ?? null,
          trendFilter: Boolean(spec.config.trendFilter),
          reversalOnTrend: Boolean(spec.config.reversalOnTrend),
          breakoutReversal: Boolean(spec.config.breakoutReversal),
          trendRegimeReversal: Boolean(spec.config.trendRegimeReversal),
          trendRegimeStopOnly: Boolean(spec.config.trendRegimeStopOnly),
          trendRule: spec.id === 'M8' ? trendRule : null,
          rolloverOnTakeProfit: Boolean(spec.config.rolloverOnTakeProfit),
          recheckTrendOnRollover: Boolean(spec.config.recheckTrendOnRollover),
          breakoutMode: spec.breakoutMode ?? null,
          entryConfirmTrend: Boolean(spec.config.entryConfirmTrend),
          feeRate: spec.config.feeRate,
          maintenanceMarginRate: spec.config.maintenanceMarginRate,
        },
        breakout,
        signals,
        result,
      };
    });

    const windowFrom = candles[0].timestamp;
    const windowTo = candles[candles.length - 1].timestamp;
    const days = windowDays(start, windowTo);
    const firstFunding = funding[0];
    const lastFunding = funding[funding.length - 1];
    const fundingNote = schemeViews[0]?.result.funding.note ?? '';

    const response: MartingaleResponse = {
      days,
      timeframe: '15m',
      source: fifteen.source.label,
      bars: candles.length,
      from: windowFrom,
      to: windowTo,
      barTs: windowTo,
      generatedAt: Date.now(),
      modes: {
        atr: {
          label: '合约马丁格尔',
          note: `${marginLabel}保证金 + 逐层加仓 + 固定止盈 / 强平兜底`,
        },
        reverse: {
          label: '合约马丁格尔',
          note: `${marginLabel}保证金 + 逐层加仓 + 固定止盈 / 强平兜底`,
        },
      },
      regimeNote: MARKET_REGIME_RULE,
      research: {
        title: '经典合约马丁与流行变体调研',
        summary: adaptAtrText(adaptMarginText(RESEARCH_SUMMARY)),
        variants: [
          `**M1 · 经典等距马丁 2x（基础策略）**：固定做多，相对持仓均价每下跌 1% 按 2 倍名义加仓，最多 5 层，**多头持仓均价 +${tpLabel} 止盈**，不设趋势过滤；**本次新增相对持仓均价反向 5% 硬止损**，高胜率但单边下跌仍有尾部风险，是所有马丁格尔策略的基础模板`,
          '**变体总览（重点）**：**M1 经典马丁是唯一基础策略；其余所有马丁格尔——无论主策略 M2 / M3 / M4，还是 M3 下的固定做多子策略 M3L、M4 下的子策略 M5 / M6 / M7 / M8 / M9、M5 下的子策略 M10、M9 下的子策略 M11——全部是基于 M1 经典马丁的变体**。M4 是 M1 的核心变体，M5 / M6 / M7 / M8 / M9 再基于 M4 调整离场、开仓确认等规则，M10 基于 M5、M11 基于 M9 再按 BOLL 趋势市切换加仓倍数（最终仍属 M1 变体）；变体只改加仓倍数 / 间距、方向过滤、止盈滚动续单或反手 / 突破止损 / 趋势市反手等单项规则',
          `**M2 · 软马丁等距 1.5x（M1 的变体）**：在 M1 基础上把加仓倍数从 2x 降为 1.5x，仍为固定 1% 间距、最多 5 层与**多头持仓均价 +${tpLabel} 止盈**；**本次新增相对持仓均价反向 5% 硬止损**，降低加仓斜率但首单名义更大`,
          `**M3 · ATR 动态间距马丁 2x（多空双向，M1 的变体）**：在 M1 基础上把固定间距改为**2×ATR(14) 动态间距**，并叠加 **15m EMA50 × 4H EMA80 趋势过滤（15m EMA50 ≥ 4H EMA80 做多，15m EMA50 < 4H EMA80 做空）** 与 **反向 5% 硬止损**；仍为 2x 加仓、最多 5 层、**多头均价 +${tpLabel} / 空头均价 −${tpLabel} 止盈**`,
          `**M3L · ATR 动态间距马丁 2x（固定做多，M3 的子策略、M1 的变体）**：**参考 M1 固定做多方向、不做趋势过滤**（与多空双向的 M3 不同）；保留 **2×ATR(14) 动态间距**、2x 加仓、最多 5 层、**多头持仓均价 +${tpLabel} 止盈** 与 **反向 5% 硬止损**`,
          `**M4 · EMA 无止损马丁 2x（M1 的核心变体）**：在 M1 基础上增加 **15m EMA50 × 4H EMA80 趋势过滤——15m EMA50 ≥ 4H EMA80 做多，15m EMA50 < 4H EMA80 做空**（多空双向），1% 固定间距、2x 加仓、最多 5 层、**多头持仓均价 +${tpLabel} / 空头持仓均价 −${tpLabel} 止盈**、不设硬止损；**新增止盈滚动续单**——触发止盈后不等下一根 15m，按止盈价立即续开下一轮，多层只平掉超出下一轮首单名义的部分、保留等值底仓作为新一轮首单，单层全平后同价重开首单；**每次续单按当时 15m EMA50 × 4H EMA80 重新判定新一轮方向，方向相反时整轮全平后同价按新方向开首单**`,
          '**趋势反转反手马丁（M5，基于 M4 的变体，属 M1 变体）**：开仓 / 加仓 / 止盈 / 止盈滚动续单继承 M4；新增**趋势反转反手——15m EMA50 × 4H EMA80 金叉 / 死叉时当根 15m 收盘立即平旧轮并反向开新一轮**；**本次新增相对持仓均价反向 5% 默认硬止损（M5 / M6 / M7 / M9 / M10 / M11 页面可切换 3% / 5% / 8%）**',
          '**趋势加速反手马丁（M9，基于 M5 的趋势加速变体，属 M1 变体）**：保留 M5 的 15m EMA50 × 4H EMA80 交叉反手、续单方向重判与 5% 默认硬止损；**新增标准 6 趋势确认并做两处放宽——24h VWAP 偏离阈值 1.0%（仍要求 OBV 20 新高/低 + ATR% 扩张 + 排除 V 反插针），且止盈滚动续单不再重复趋势确认（仅普通空仓开首单与反手后重新开仓需要确认）**；轮次与净盈亏显著提高，回撤与手续费也高于严格确认版本',
          '**突破止损马丁（M6 / M7，基于 M4 的变体，属 M1 变体）**：开仓 / 加仓 / 止盈 / 止盈滚动续单继承 M4，只叠加**双向放量突破共振——向上突破时持空反向才收盘止损（持多不操作），向下突破时持多反向才收盘止损（持空不操作），平仓后下一轮按 M4 的 15m EMA50 × 4H EMA80 重判**（M6 为 C2 主组合、M7 为 C6 强档）；**本次新增默认硬止损：M6 反向 8%、M7 反向 5%（M5 / M6 / M7 页面可切换 3% / 5% / 8%）**',
          '**趋势市反向止损马丁（M8，基于 M4 的变体，属 M1 变体）**：开仓 / 加仓 / 止盈 / 止盈滚动续单继承 M4，**不设硬止损、由趋势市反向止损出场**；持仓期间每根 15m 用**四档可选趋势市信号**判断方向——早识别标准 8b / 最高正确率标准 6 / 两段式标准 8b+6/7d / **本次新增稳健 7d（OBV 创 20 根新高/低 + RSI≥60/≤40 + ADX≥20）**；**趋势市反向止损——同向不动，方向相反时当根收盘价平旧轮，不在同一收盘价强制开仓，下一根 15m 收盘按 15m EMA50 × 4H EMA80 趋势过滤重新判断方向与开仓时机**，空仓不追信号',
          '**M13 · 评分极值防守马丁（M4 → M9 精选混合）**：标准 6 确认 VWAP 4.5%、15m EMA50 × 4H EMA80 交叉反手需持仓满 32 根 15m 且带宽分位 ≥40%、叠加标准 6（VWAP 1.0%）趋势市反向反手（即时同价反手）、每轮 BOLL 分位 ≥40% 用 1.8x/1.9x 且趋势市轮止盈 ×1.2、8 层、0.7% 间距、止盈 0.6%（趋势市轮 0.72%）、硬止损 5%；20,000 U 全仓样本内评分约 99、净盈亏约 +161,128 USDT、胜率约 97.3%、盈亏比约 83.05、已实现回撤约 0.6%',
          '**M14 · 均衡旗舰趋势马丁**：标准 6 确认 VWAP 4.5%、交叉反手需持仓满 32 根 15m 且带宽分位 ≥40%、叠加标准 6（VWAP 1.5%）趋势市反向反手、每轮 BOLL 分位 ≥80% 用 1.7x/1.9x 且高带宽轮止盈 ×1.2、8 层、0.6% 间距、止盈 0.6%、硬止损 5%；20,000 U 全仓样本内评分约 98、净盈亏约 +204,279 USDT、胜率约 98.0%、盈亏比约 65.74、已实现回撤约 0.7%',
          '**M15 · 高收益趋势马丁**：标准 6 确认 VWAP 3.5%、交叉反手需持仓满 32 根 15m 且带宽分位 ≥40%、叠加标准 6（VWAP 1.5%）趋势市反向反手、每轮 BOLL 分位 ≥80% 用 1.7x/1.9x、8 层、0.6% 间距、止盈 0.6%、硬止损 5%；20,000 U 全仓样本内评分约 95、净盈亏约 +271,574 USDT、胜率约 98.0%、盈亏比约 15.84、已实现回撤约 1.8%',
          `有限层数（当前所选最多 ${layers} 层；M13 / M14 / M15 固定 8 层）+ 保证金预算：市面上机器人常用的风控参数，避免无限加仓拖垮账户`,
          `展示口径：图表 hover 到开仓点的订单阶梯按当前所选层数（${layers} 层）与该方案实际间距动态生成——已成交层取回测实际成交价，未触发层按当前持仓均价（ATR 间距按 ${atrMultiple}×ATR(14)、网格按首单价）推算为规划点位`,
        ].map((text) => adaptAtrText(adaptBudgetText(text))),
      },
      riskModel: {
        title: '风险建模口径（务必先看）',
        assumptions: [
          `算法加仓口径：**M1 · 经典等距马丁 2x 是所有马丁格尔的基础策略，其余 M2 / M3 / M3L / M4 / M5 / M6 / M7 / M8 / M9 / M10 / M11 全部是基于 M1 经典马丁的变体**——M1 为固定做多、相对当前持仓均价固定 1% 间距、2x 倍数、**本次新增反向 5% 硬止损**；M2 在 M1 基础上改为 1.5x 倍数并**新增反向 5% 硬止损**；M3 在 M1 基础上**改为 2×ATR(14) 动态间距 + 15m EMA50 × 4H EMA80 趋势过滤（多空双向）+ 反向 5% 硬止损**；M3L 为 M3 的固定做多子策略（参考 M1 固定做多、不做趋势过滤，保留 2×ATR(14) 动态间距 + 反向 5% 硬止损）；M4 / M5 / M6 / M7 / M8 / M9 / M10 / M11 在 M1 基础上增加 15m EMA50 × 4H EMA80 趋势过滤、改为多空双向，仍为固定 1% 间距 / 2x 倍数；M9 / M11 另要求开首单 / 续单时趋势确认信号与方向同向。当前所选最大层数为 ${layers} 层、固定止盈档位为 ${tpLabel}（所有方案统一按该层数与止盈档位回测；多头为均价 +${tpLabel}、空头为均价 −${tpLabel}）；当前 ATR 动态间距倍数为 ${atrMultiple}×ATR(14)（仅 M3 / M3L 生效，页面可切换 2 / 3 / 4 / 6 / 8 / 10×）；每层名义按几何级数分配，满层名义合计不超过 100,000 USDT`,
          `**变体结构（重点）**：**M1 经典马丁是唯一基础策略；其余所有大策略与子策略都是基于 M1 的变体**。其中 **M4 是 M1 的核心变体**（在 M1 上增加 **15m EMA50 × 4H EMA80 趋势过滤——15m EMA50 ≥ 4H EMA80 做多，15m EMA50 < 4H EMA80 做空**、多空双向与止盈滚动续单，1% 固定间距、2x、最多 5 层、**多头持仓均价 +${tpLabel} / 空头持仓均价 −${tpLabel} 止盈**、不设硬止损）；**M3L 是基于 M3 的固定做多子策略（最终仍属 M1 变体）**；**M5 / M6 / M7 / M8 / M9 再基于 M4 叠加离场或开仓确认规则，M10 / M11 / M12 再按 BOLL 趋势市切换加仓倍数，是 M4 的子策略变体（最终仍属 M1 变体）**，开仓 / 加仓 / 止盈与止盈滚动续单均继承 M4；**变体新增差异：M5 反向 5% 硬止损、M6 反向 8% 硬止损、M7 反向 5% 硬止损、M8 相对持仓均价反向 5% 默认硬止损（页面可选 3% / 5% / 8%）并叠加趋势市反向止损、M9 在 M5 基础上增加开仓趋势确认并放宽 VWAP 阈值与续单免确认、M10 / M11 / M12 按 BOLL 带宽分位切换本轮倍率**`,
          '趋势确认反手（M9 / M11 适用）：开仓 / 加仓 / 止盈 / 止盈滚动续单与 15m EMA50 × 4H EMA80 交叉反手继承 M5 / M9 规则，叠加 5% 默认硬止损；**开仓趋势闸门：每次开首单（含续单与反手后重新开仓）要求 15m EMA50 × 4H EMA80 方向与固定采用「最高正确率标准 6」的趋势信号同向（24h VWAP 偏离 ≥1.5% 或 M9 / M11 放宽到 ≥1.0% + OBV 创 20 根新高/低 + ATR% 高于近 20 根 ATR% 均值 + 排除 V 反插针），未确认保持空仓等待下一根**；M11 止盈续单免重复确认；M11 另按 BOLL 带宽分位选择本轮倍率；确认口径固定为 accurate，不受 M8 趋势口径下拉影响；反手平旧仓与尝试开新仓分别收手续费，若新方向未确认则先空仓',
          '趋势加速反手（M9，基于 M5）：开仓 / 加仓 / 止盈 / 续单 / 15m EMA50 × 4H EMA80 交叉反手 / 5% 默认硬止损继承 M5；**新增标准 6 趋势确认并做两处放宽以提升净盈亏：① 24h VWAP 偏离阈值 1.0%，其余 OBV 20 新高/低 + ATR% 扩张 + 排除 V 反插针不变；② 止盈滚动续单按 15m EMA50 × 4H EMA80 重判方向后直接续开、不再重复趋势确认，仅普通空仓开首单与反手后重新开仓需要确认**；确认口径固定为 accurate（阈值 1.0%），不受 M8 趋势口径下拉影响',
          '趋势反转反手（M5，基于 M4）：开仓 / 加仓 / 止盈 / 止盈滚动续单继承 M4；**趋势反转反手：持仓期间 15m EMA50 与 4H EMA80 相对上一根出现金叉 / 死叉时，在当根 15m 收盘确认后立即以收盘价平掉当前轮，并按新方向在同一收盘价开新一轮**；平仓与开仓分别收手续费，反手后的新轮按亏损轮之后的较低 / 较高权益继续分配相同名义（固定名义、不按权益缩放）。**本次新增：相对持仓均价反向 5% 默认硬止损（M5 / M6 / M7 页面可切换 3% / 5% / 8%）**（与 15m EMA50 × 4H EMA80 交叉反手同根时按不利方向优先）；若交叉发生前当根已触发止盈 / 强平，则按原有离场结束，不反手；交叉确认依赖 15m 收盘，无法避免盘中已发生的急跌 / 急涨与跳空强平',
          '突破止损（M6 / M7，基于 M4）：开仓 / 加仓 / 止盈 / 止盈滚动续单继承 M4；**突破止损：只叠加双向放量突破共振——向上突破时持空反向才收盘止损（持多不操作），向下突破时持多反向才收盘止损（持空不操作）**；具体条件为当根已收盘 15m 满足放量突破共振时触发——向上突破为收阳 + 收盘突破前 20 根最高价且站上前 50 根高点 + 量比（当根量 ÷ 前 20 根均量）达标 + KDJ(9,3,3) K<80（M6 为 C2 口径 ≥4× 且 ATR% 高于近 20 根 ATR% 均值；M7 为 C6 强档口径 ≥6×），此时仅持空仓（与向上突破方向相反）在当根收盘立即按收盘价平仓止损，持多仓同向不操作；向下突破为收阴 + 收盘跌破前 20 根最低价且跌破前 50 根低点 + 量比达标 + KDJ K>20（M6 同样要求 ATR% 高于近 20 根 ATR% 均值），此时仅持多仓（与向下突破方向相反）在当根收盘立即按收盘价平仓止损，持空仓同向不操作；**本次新增：M6 相对持仓均价反向 8% 硬止损、M7 反向 5% 硬止损**。平仓后不强制同价开仓，下一根 15m 收盘仍严格按 M4 的 15m EMA50 × 4H EMA80 趋势过滤重新判断是否开仓及方向（EMA 未转向时可能继续原方向开仓）；空仓时出现突破不额外开仓。当根已先触发止盈 / 强平时不触发；阈值来自 2025-01-01 以来 790 次向上放量突破复盘（命中率：C2 54.5% / n=165，C6 56.8% / n=111），向下突破按同一套条件镜像、未单独做历史样本复盘',
          `趋势市反向止损（M8，基于 M4）：开仓 / 加仓 / 止盈 / 止盈滚动续单继承 M4，**相对持仓均价反向 5% 默认硬止损（页面可选 3% / 5% / 8%）并叠加趋势市反向止损**；持仓期间每根已收盘 15m 用**四档可选趋势市口径**判断方向——早识别标准 8b（量比≥2× + 实体≥40% + 突破前一根高/低 + 前 2 根无反向放量≥2× + ADX(14)≥25 且 DI 同向）、最高正确率标准 6（24h VWAP 偏离≥1.5% + OBV 创 20 根新高/低 + ATR%>20 均线 + 排除 V 反插针上下文）、两段式（标准 8b 且满足标准 6 或标准 7d：OBV 创 20 根新高/低 + RSI≥60/≤40 + ADX≥20）、**本次新增稳健 7d（OBV 创 20 根新高/低 + RSI≥60/≤40 + ADX≥20，三条件同向确认）**。**趋势市反向止损：信号与持仓同向不操作，方向相反时在当根收盘价平掉当前轮（记反向止损，只收平仓手续费），不在同一收盘价强制开仓；下一根 15m 收盘按 15m EMA50 × 4H EMA80 趋势过滤重新判断方向与开仓时机**；空仓不追信号；当根已先触发止盈 / 强平则不再反向止损；信号最早从第 100 根 15m 开始生效（VWAP96 / OBV20 / ATR20 预热）。阈值来自 docs/BTC趋势市判断标准实证评估-2025-2026.md 的样本内统计，不是未来保证`,
          isCross
            ? `保证金：全仓模式，账户固定本金 ${MARTINGALE_START_BALANCE.toLocaleString(
                'en-US',
              )} USDT 全部作为持仓的共同担保（不再按单轮 ${marginBudget.toLocaleString(
                'en-US',
              )} USDT 隔离亏损）；每轮下单规模仍按保证金预算 ${marginBudget.toLocaleString(
                'en-US',
              )} USDT × ${LEVERAGE}x 杠杆（满层名义上限 ${(
                marginBudget * LEVERAGE
              ).toLocaleString('en-US')} USDT）与各方案倍数分配，一轮结束才开下一轮。表中「保证金占用」仍按各层名义 ÷ 杠杆（初始保证金）统计，不代表全仓实际可亏上限`
            : `保证金：逐仓模式，每轮独立占用保证金，账户固定本金 ${MARTINGALE_START_BALANCE.toLocaleString(
                'en-US',
              )} USDT；每轮最大保证金预算 ${marginBudget.toLocaleString(
                'en-US',
              )} USDT（${LEVERAGE}x 杠杆 = 满层名义上限 ${(
                marginBudget * LEVERAGE
              ).toLocaleString('en-US')} USDT），一轮结束才开下一轮`,
          isCross
            ? `强平价：维持保证金率按 ${(MAINTENANCE_MARGIN_RATE * 100).toFixed(
                1,
              )}% 简化计算，全仓按账户整体权益推导——钱包余额 + 未实现盈亏 − 已计资金费 = 持仓名义 × MMR 时触发：多单 = (数量 × 均价 − 钱包余额 + 已计资金费) ÷ [数量 × (1 − MMR)]，空单 = (钱包余额 + 数量 × 均价 − 已计资金费) ÷ [数量 × (1 + MMR)]；每次加仓、资金费结算与账户余额变化后实时重算。公式未扣平仓手续费与强平手续费，真实强平价可能略早触发`
            : `强平价：维持保证金率按 ${(MAINTENANCE_MARGIN_RATE * 100).toFixed(
                1,
              )}% 简化计算，逐仓多单强平价 = 均价 × (1 − 1/杠杆) ÷ (1 − MMR)，空单 = 均价 × (1 + 1/杠杆) ÷ (1 + MMR)；每次加仓后按新均价重算。公式未扣除手续费与已计资金费对保证金余额的消耗，真实强平价通常会略早于该价格触发`,
          isCross
            ? '爆仓损失：价格触及全仓强平价按强平价平掉整轮（若 K 线开盘已跳空越过强平价，按开盘价成交）；全仓下亏损由整个账户权益承担，可能远超单轮保证金预算，手续费与资金费照计'
            : '爆仓损失：价格触及强平价按强平价平掉整轮（若 K 线开盘已跳空越过强平价，按开盘价成交），本轮已投入保证金基本归零；手续费与资金费照计，因此爆仓轮亏损可能略高于保证金预算',
          'K 线内顺序：每根 15m 先沿不利方向按价格先后依次处理「加仓 → 强平」，再检查有利方向的止盈 / 止损；同一根同时出现多种触发时按不利方向优先，避免用未来高低点美化结果',
          `**止盈滚动续单（M4 基础策略及 M5 / M6 / M7 / M8 / M9 / M10 / M11 / M12 全部继承）**：**触发止盈后立即按止盈价续开下一轮（不再等下一根 15m）**；**M4 / M9 / M11 在每次续单时按当时 15m EMA50 × 4H EMA80 重新判定新一轮方向**——同向则沿用滚动续单（多层只平掉超出下一轮首单名义 ${baseNotionalOf(
            { ...M4_BASE_CONFIG, marginBudget, maxLayers: layers },
          ).toFixed(2)} USDT 的部分锁定利润，保留等值首单的底仓作为新一轮首单，底仓不另收开仓费；仅 1 层持仓则全平并在同一止盈价重开首单，平仓与开仓各收手续费），反向则整轮全平（收平仓费）并在同一止盈价按新方向开新一轮首单（收开仓费），避免全仓模式下缺少强平换向而长期只持有单一方向；M5 / M6 / M7 / M8 的续单方向仍延续上一轮（M9 续单免重复趋势确认）；止盈当根不再触发 M5 / M6 / M7 / M8 / M9 / M10 / M11 的反手 / 止损，新周期从下一根 15m 起恢复常规检查`,
          '成交与滑点：按触发价成交（加仓 / 止盈跳空按开盘价），未模拟滑点、盘口深度、插针、交易所维持保证金阶梯、强平手续费、ADL 自动减仓与保险基金；真实强平可能更早、成交价更差',
          '指标与未来数据：ATR(14) 取上一根已收盘 15m；M4 的 15m EMA50 × 4H EMA80 趋势过滤只在每轮开首单那根收盘判定——含止盈滚动续单时点（M3 同样使用 15m EMA50 × 4H EMA80 开首单方向过滤；M3L 参考 M1 固定做多，不使用 15m EMA50 × 4H EMA80 方向过滤），M5 / M9 / M10 / M11 的 15m EMA50 × 4H EMA80 交叉反手与 M6 / M7 的突破止损在持仓期间按每根已收盘 15m 收盘判定（M9 / M11 的开首单 / 反手后开仓还受标准 6 确认约束，M11 止盈续单免确认）；M6 / M7 突破信号的量比、KDJ(9,3,3)、唐奇安 20/50（向上用前 20/50 根高点、向下用前 20/50 根低点）与 ATR% 全部用当根及之前已收盘 15m 数据在收盘时点判定，且只在方向相反时触发止损（向上突破只平空仓、向下突破只平多仓），持同向仓不操作；止损平仓后下一根按 M4 的 15m EMA50 × 4H EMA80 重新判断开仓方向，不强制同价开仓；M8 的趋势市信号（量比、实体、前高/低、OBV、24h VWAP、ATR%、ADX/DI、RSI）同样全部用当根及之前已收盘 15m 数据在收盘时点判定，信号最早从第 100 根生效，且只在方向相反时收盘平旧轮反向止损，不在同一收盘价强制开仓，下一根 15m 按 M4 的 15m EMA50 × 4H EMA80 重新判断开仓方向与时机；前 60 根 15m 仅预热不开仓；全站均线需 4H EMA80 预热约 80 根 4H K 线（约 13.3 天，慢线无有效值或数据不足时不开仓）',
          `图表订单阶梯：hover 开仓点绘制的初始订单 + 加仓单按当前页面所选最大层数（${layers} 层）与各方案实际加仓规则动态生成，已成交层取回测实际成交价，未触发层为按当前持仓均价 / 首单价 / ${atrMultiple}×15m ATR(14) 推算的规划点位，与回测算法口径一致`,
          `手续费：taker ${(FEE_RATE * 100).toFixed(
            2,
          )}%，每层开仓 / 加仓按该层名义收取，平仓按总数量 × 平仓价收取，计入每轮盈亏`,
          '资金费：所有方案均按 8 小时结算点（UTC 00:00 / 08:00 / 16:00）对当前持仓逐期计费，多头付正费率、空头收正费率；费率来自 OKX 近期 + Binance 2025-01-01 起补齐，缺口按 0 未计并标注',
        ].map((text) => adaptAtrText(adaptBudgetText(text))),
        liquidationFormula: isCross
          ? {
              long: '强平价 = (数量 × 均价 − 钱包余额 + 已计资金费) ÷ [数量 × (1 − 维持保证金率)]',
              short: '强平价 = (钱包余额 + 数量 × 均价 − 已计资金费) ÷ [数量 × (1 + 维持保证金率)]',
            }
          : {
              long: '强平价 = 持仓均价 × (1 − 1 / 杠杆) ÷ (1 − 维持保证金率)',
              short: '强平价 = 持仓均价 × (1 + 1 / 杠杆) ÷ (1 + 维持保证金率)',
            },
        disclaimer: `以上为简化${marginLabel}模型，用于横向比较方案的保证金占用、强平价、最大浮亏、反手换手与爆仓风险；不等同于任何交易所的真实强平引擎，也不构成投资建议。`,
      },
      overfitNote: adaptAtrText(
        OVERFIT_NOTE.replace('0.8% / 3% 止盈', `${tpLabel} 止盈`),
      ),
      params: {
        principal: MARTINGALE_START_BALANCE,
        marginMode,
        layers,
        takeProfitPct,
        leverage: LEVERAGE,
        marginBudget,
        feeRate: FEE_RATE,
        maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
        atrPeriod: ATR_PERIOD,
        atrMultiple,
        emaFast: M4_TREND_FAST_PERIOD,
        emaSlow: M4_TREND_SLOW_PERIOD,
        m4EmaFast: M4_TREND_FAST_PERIOD,
        m4EmaSlow: M4_TREND_SLOW_PERIOD,
        m4EmaFastTimeframe: '15m',
        m4EmaSlowTimeframe: '4h',
        warmupBars: WARMUP_BARS,
        fundingInterval: '8h',
        m8Rule: trendRule,
      },
      funding: {
        points: funding.length,
        from: firstFunding?.ts ?? null,
        to: lastFunding?.ts ?? null,
        note: fundingNote,
      },
      schemes: schemeViews,
    };

    this.cache.set(
      `${start}:${marginMode}:${layers}:${takeProfitPct}:${trendRule}:${atrMultiple}:${stopLossOverridePct ?? 'default'}:${marginBudget}`,
      {
        at: Date.now(),
        barTs: latestBarTs,
        result: response,
      },
    );
    this.logger.log(
      `合约马丁格尔回测（${marginLabel} · 每轮保证金 ${marginBudget} USDT · ${layers} 层 · 止盈 ${tpLabel} · ATR ${atrMultiple}× · 2025-01-01 起全部 · 15m ${candles.length} 根）完成，耗时 ${
        Date.now() - started
      } ms：` +
        schemeViews
          .map((scheme) => {
            const { stats, risk } = scheme.result;
            return `${scheme.id} ${stats.count} 轮 胜率 ${stats.winRate}% 净盈亏 ${stats.netPnl} 爆仓 ${risk.liquidations} 次`;
          })
          .join(' · '),
    );
    return response;
  }
}
