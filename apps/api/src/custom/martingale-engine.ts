import type { RegimeEvidence } from '../backtest/regime';
import type { MartingaleBreakoutFlags } from './martingale-breakout';
import type { MartingaleTrendFlags } from './martingale-trend';
import type {
  FundingSummary,
  SimEquityPoint,
  SimStats,
  SimStatus,
  SimStatusAction,
} from '../backtest/engine';

/**
 * 合约马丁格尔专用回测引擎（与 A–F / 情绪 / KDJ / 恐惧指数共用的单向 1x 引擎分开）：
 * - 逐仓保证金、固定杠杆与每轮保证金预算，按加仓倍数/间距逐层加仓
 * - 强平价按逐仓维持保证金率推导，触发强平后本轮保证金基本归零
 * - 逐根 15m 用最高/最低价回放：先沿不利方向依次处理加仓与强平，再检查止盈
 * - 手续费按每层成交名义的 taker 费率收取，资金费按 8 小时结算点对当前持仓逐期计费
 * - 同时记录保证金占用、强平价、距强平缓冲、最大浮亏与含浮亏回撤
 */

export type MartingaleSchemeId =
  | 'M1'
  | 'M2'
  | 'M3'
  | 'M3L'
  | 'M4'
  | 'M5'
  | 'M6'
  | 'M7'
  | 'M8'
  | 'M9'
  | 'M10'
  | 'M11'
  | 'M12'
  | 'M13'
  | 'M14'
  | 'M15';
export type MartingaleReason =
  | 'tp'
  | 'liquidation'
  | 'stop'
  | 'reverse'
  | 'trail'
  | 'timeout'
  | 'circuit';
export type MartingaleSide = 'long' | 'short';
/** 反手类离场（reason = reverse）的实际触发来源：趋势市反手 / EMA 交叉反手 / 突破止损 */
export type MartingaleReverseKind = 'trendRegime' | 'emaCross' | 'breakout';
/** 保证金模式：逐仓（单轮保证金独立，亏损以本轮保证金为限）或全仓（全账户权益共同担保） */
export type MartingaleMarginMode = 'isolated' | 'cross';

export interface MartingaleCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface MartingaleFundingPoint {
  ts: number;
  rate: number;
}

export type MartingaleSpacing =
  | { type: 'fixed'; pct: number }
  | { type: 'atr'; multiple: number }
  /** 按图示：加仓点锚定首单价，第 k 张加仓单 = 首单价 × (1 ∓ pct × k)，线性等距 */
  | { type: 'grid'; pct: number };

export interface MartingaleConfig {
  id: string;
  /** 固定杠杆 */
  leverage: number;
  /** 每轮最大保证金预算（USDT），按加仓倍数反推首单名义 */
  marginBudget: number;
  /** 最大持仓层数（含首单） */
  maxLayers: number;
  /** 每层加仓名义倍数 */
  multiplier: number;
  /** 每轮开首单时按 BOLL 带宽分位闸门切换加仓倍数：趋势市 trend / 震荡市 range；一轮内固定（M10 / M11） */
  regimeMultiplier?: { trend: number; range: number };
  /** BOLL 带宽分位判定趋势市的阈值（百分位，默认 60） */
  regimeThresholdPct?: number;
  /** 趋势市软马丁是否还要求趋势确认信号与持仓方向同向（不满足则本轮沿用 range 倍率，不空仓等待） */
  regimeRequireConfirm?: boolean;
  /** 趋势市轮次的止盈倍数（相对页面所选止盈档位，不设则 1 倍） */
  regimeTakeProfitScale?: number;
  /** 加仓间距：固定百分比或 ATR 倍数 */
  spacing: MartingaleSpacing;
  /** 固定止盈比例：相对持仓均价的价差百分比 */
  takeProfitPct: number;
  /** 硬止损比例（相对均价的价差百分比），不设则为空 */
  stopLossPct?: number;
  /** 盈利方向加仓开关（当前方案均不使用） */
  pyramiding?: boolean;
  /** 趋势过滤：快线 ≥ 慢线做多、否则做空；不设则固定做多（全站统一 15m EMA50 × 4H EMA80） */
  trendFilter?: boolean;
  /** 趋势快线名称（用于成交备注与日志展示，默认 15m EMA50） */
  trendFastLabel?: string;
  /** 趋势慢线名称（用于成交备注与日志展示，默认 4H EMA80） */
  trendSlowLabel?: string;
  /** 趋势反转反手：持仓期间快慢线出现金叉 / 死叉时，当根收盘立即平仓并反向开新一轮 */
  reversalOnTrend?: boolean;
  /** 仅当 BOLL 带宽分位 ≥ 该阈值时才允许 EMA 交叉反手（不设则每次交叉都反手） */
  reversalMinBandPct?: number;
  /** EMA 交叉反手还需趋势确认信号与新方向同向；不满足时不反手、继续持有原轮（不空仓等待） */
  reversalRequireConfirm?: boolean;
  /** 本轮持仓至少满 N 根 15m 后才允许 EMA 交叉反手（避免刚开仓就被反向交叉打脸） */
  reversalMinHoldingBars?: number;
  /** 开首单需趋势市信号与 EMA 方向同向确认（M9 / M11） */
  entryConfirmTrend?: boolean;
  /** 止盈滚动续单不重复做趋势确认（仅普通开首单 / 反手后开仓确认，M9） */
  skipConfirmOnRollover?: boolean;
  /** 突破止损：放量向上 / 向下突破信号当根收盘确认时，持反向仓（空遇向上 / 多遇向下）立即收盘平仓止损；平仓后下一根按 M4 的 15m EMA50 × 4H EMA80 重新判断开仓方向；持同向仓不受影响 */
  breakoutReversal?: boolean;
  /** 趋势市反向/止损反手：趋势市信号与持仓方向相反时，当根收盘价平旧轮；同向不动、空仓不追 */
  trendRegimeReversal?: boolean;
  /** 仅平仓不强开（M8）：趋势市信号与持仓相反时当根收盘只平旧轮，不在同一收盘价强制开仓，下一根 15m 收盘按 EMA 趋势过滤重新判断方向与开仓时机；M13–M15 不设此开关，仍立即同价反手 */
  trendRegimeStopOnly?: boolean;
  /** 止盈滚动续单（M4 及其变体）：触发止盈后不等下一根 15m，多层只平掉超出首单名义的部分、留底仓无缝开新一轮；单层全平并同价重开 */
  rolloverOnTakeProfit?: boolean;
  /** 止盈滚动续单时按当时 15m EMA50 × 4H EMA80 重新判定新一轮方向（M4 基础策略）；同向沿用滚动续单，反向则整轮全平后同价按新方向开首单 */
  recheckTrendOnRollover?: boolean;
  /** 维持保证金率（强平价推导用） */
  maintenanceMarginRate: number;
  /** taker 手续费率（单边） */
  feeRate: number;
  /** 保证金模式，默认逐仓 */
  marginMode?: MartingaleMarginMode;
}

export interface MartingaleLayer {
  ts: number;
  price: number;
  qty: number;
  notional: number;
  margin: number;
  fee: number;
}

export interface MartingaleTrade {
  id: string;
  side: MartingaleSide;
  entryTs: number;
  /** 最终持仓均价 */
  entryPrice: number;
  firstEntryPrice: number;
  equityAtEntry: number;
  /** 各层开仓名义合计（= 各层 BTC 数量 × 成交价之和） */
  notional: number;
  /** 总 BTC 数量 */
  qty: number;
  exitTs: number;
  exitPrice: number;
  /** 开仓 + 加仓 + 平仓手续费合计 */
  fee: number;
  fundingCost: number;
  fundingPeriods: number;
  fundingMissingPeriods: number;
  pnl: number;
  balanceAfter: number;
  pnlPct: number;
  reason: MartingaleReason;
  /** reason = reverse 时记录实际触发来源，供页面按笔展示「趋势市反手 / 趋势反转反手 / 突破止损」 */
  reverseKind?: MartingaleReverseKind;
  marginMode: MartingaleMarginMode;
  barsHeld: number;
  entryNotes: string[];
  regime: 'range' | 'trend' | null;
  market: RegimeEvidence | null;
  /** 本轮实际生效的加仓倍数（2 = 经典二叉马丁，<2 = 软马丁） */
  multiplier: number;
  /** 本轮开首单时 BOLL 带宽分位闸门判定（非切换方案为 null） */
  regimeTrend: boolean | null;
  /** 本轮峰值保证金占用（USDT） */
  marginUsed: number;
  /** 本轮峰值保证金 / 账户权益 */
  peakMarginRatioPct: number;
  /** 本轮峰值持仓名义 / 账户权益 */
  peakExposurePct: number;
  /** 本轮最大持仓名义（USDT） */
  peakNotional: number;
  layers: number;
  addCount: number;
  leverage: number;
  /** 首单时的强平价 */
  initialLiquidationPrice: number;
  /** 平仓前按最终均价计算的强平价 */
  liquidationPrice: number;
  /** 持仓期间价格距强平价的最小缓冲（%，爆仓时记 0） */
  minLiquidationBufferPct: number;
  /** 本轮最大浮亏（相对本轮起始权益，含已付手续费与资金费），正数 */
  maxFloatingLoss: number;
  maxFloatingLossPct: number;
  liquidated: boolean;
  /** 因可用保证金不足而放弃的加仓次数 */
  skippedAdds: number;
  layerDetails: MartingaleLayer[];
}

export interface MartingaleFloating {
  side: MartingaleSide;
  entryTs: number;
  multiplier: number;
  regimeTrend: boolean | null;
  /** 当前持仓均价 */
  entryPrice: number;
  firstEntryPrice: number;
  equityAtEntry: number;
  notional: number;
  qty: number;
  lastPrice: number;
  bars: number;
  fundingCost: number;
  fundingPeriods: number;
  fundingMissingPeriods: number;
  pnl: number;
  pnlPct: number;
  entryNotes: string[];
  marginUsed: number;
  peakMarginRatioPct: number;
  peakExposurePct: number;
  layers: number;
  addCount: number;
  leverage: number;
  marginMode: MartingaleMarginMode;
  liquidationPrice: number;
  liquidationBufferPct: number;
  takeProfitPrice: number;
  stopLossPrice: number | null;
  maxFloatingLoss: number;
  maxFloatingLossPct: number;
  layerDetails: MartingaleLayer[];
}

export interface MartingaleRiskSummary {
  marginMode: MartingaleMarginMode;
  marginBudget: number;
  leverage: number;
  maxLayers: number;
  maintenanceMarginRate: number;
  /** 单轮峰值保证金占用（USDT）最大值 */
  peakMarginUsed: number;
  /** 平均每轮峰值保证金占用（USDT） */
  avgMarginUsed: number;
  /** 峰值保证金 / 账户权益（%） */
  peakMarginRatioPct: number;
  /** 最大持仓名义（USDT） */
  peakNotional: number;
  /** 最大账户敞口 = 持仓名义 / 账户权益（%） */
  peakAccountExposurePct: number;
  peakExposurePct: number;
  /** 爆仓次数 */
  liquidations: number;
  /** 爆仓次数 / 总轮次（%） */
  liquidationRatePct: number;
  /** 硬止损次数 */
  stopLosses: number;
  /** 趋势反转反手次数 */
  reversals: number;
  /** 全周期持仓期间价格距强平价的最小缓冲（%，有爆仓则为 0） */
  minLiquidationBufferPct: number;
  /** 最大浮亏（单轮峰值，相对本轮起始权益，USDT），正数 */
  maxFloatingLoss: number;
  /** 最大浮亏 / 初始本金（%） */
  maxFloatingLossPct: number;
  /** 单轮最大浮亏 / 本轮起始权益（%） */
  maxFloatingLossCyclePct: number;
  /** 含浮亏最大回撤（按 15m 收盘估值，%） */
  maxMtMDrawdownPct: number;
  /** 单轮最大亏损（USDT，负数） */
  worstCycleLoss: number;
  worstCycleLossPct: number;
  avgLayers: number;
  maxLayersReached: number;
  avgHoldingBars: number;
  /** 因保证金不足放弃的加仓次数合计 */
  skippedAdds: number;
  /** 爆仓亏损合计（USDT，负数） */
  liquidationLoss: number;
}

export interface MartingaleMonthlySnapshot {
  /** 自然月（UTC+8）YYYY-MM */
  month: string;
  year: number;
  monthNumber: number;
  /** 该月最后一根 15m K 线时间戳 */
  ts: number;
  /** 月初权益（上月最后收盘市值权益，首月为 100,000） */
  startingEquity: number;
  /** 月末收盘市值权益（余额 + 未实现盈亏 − 预估平仓费 − 已计资金费） */
  endingEquity: number;
  /** 月末已实现余额（不含浮仓） */
  realizedBalance: number;
  /** 月末浮动盈亏（含预估平仓费与资金费） */
  floatingPnl: number;
  highEquity: number;
  lowEquity: number;
  /** 月内按 15m 收盘市值权益计算的峰值到谷值最大回撤（%） */
  maxDrawdownPct: number;
  openPosition: {
    side: MartingaleSide;
    layers: number;
    avgPrice: number;
    qty: number;
    notional: number;
    unrealizedPnl: number;
    fundingCost: number;
  } | null;
}

export interface MartingaleResult {
  mode: 'atr' | 'reverse';
  marginMode: MartingaleMarginMode;
  label: string;
  note: string;
  stats: SimStats;
  risk: MartingaleRiskSummary;
  funding: FundingSummary;
  balance: number;
  equityValue: number;
  reversals: number;
  floating: MartingaleFloating | null;
  status: SimStatus | null;
  trades: MartingaleTrade[];
  equity: SimEquityPoint[];
  /** 每月月末收盘的市值权益快照（含浮仓，UTC+8 自然月；仅月度马丁等主引擎返回） */
  monthlyMtm?: MartingaleMonthlySnapshot[];
}

interface OpenCycle {
  side: MartingaleSide;
  entryTs: number;
  entryIndex: number;
  /** 本轮实际生效的加仓倍数（M10 / M11 按 BOLL 市况在开首单时固定） */
  multiplier: number;
  /** 本轮首单名义与各层权重（由本轮 multiplier 决定，一轮内不变） */
  baseNotional: number;
  layerWeights: number[];
  /** 本轮开首单时的 BOLL 带宽分位闸门判定（非 M10 / M11 为 null） */
  regimeTrend: boolean | null;
  /** 本轮生效的固定止盈比例（趋势市可按 regimeTakeProfitScale 放大） */
  takeProfitPct: number;
  firstEntryPrice: number;
  equityAtEntry: number;
  qty: number;
  /** Σ qty × 成交价 */
  costBasis: number;
  marginUsed: number;
  entryFee: number;
  layers: number;
  addCount: number;
  layerDetails: MartingaleLayer[];
  layerLog: string[];
  baseNotes: string[];
  fundingCost: number;
  fundingPeriods: number;
  fundingMissingPeriods: number;
  fundingPaid: number;
  fundingReceived: number;
  lastFundingTs: number;
  peakMarginUsed: number;
  peakMarginRatioPct: number;
  peakExposurePct: number;
  peakNotional: number;
  peakLayers: number;
  maxFloatingLoss: number;
  maxFloatingLossPct: number;
  minLiquidationBufferPct: number;
  initialLiquidationPrice: number;
  liquidationPrice: number;
  skippedAdds: number;
}

export const MARTINGALE_START_BALANCE = 100_000;
export const MARTINGALE_FUNDING_INTERVAL_MS = 8 * 60 * 60_000;
const BAR_MS = 15 * 60_000;

const pad2 = (value: number) => String(value).padStart(2, '0');

function timeLabel(ts: number): string {
  const date = new Date(ts);
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

function fmt(value: number, digits = 1): string {
  return value.toFixed(digits);
}

/** 逐仓强平价：亏到本轮维持保证金时触发（忽略强平手续费与阶梯维持保证金） */
export function liquidationPriceOf(
  side: MartingaleSide,
  avgPrice: number,
  leverage: number,
  maintenanceMarginRate: number,
): number {
  if (side === 'long') {
    return (avgPrice * (1 - 1 / leverage)) / (1 - maintenanceMarginRate);
  }
  return (avgPrice * (1 + 1 / leverage)) / (1 + maintenanceMarginRate);
}

/**
 * 全仓强平价：满仓账户权益（钱包余额 + 未实现盈亏 − 已计资金费）跌到维持保证金时触发。
 * 对多头：balance + qty×(P − avg) − fundingCost = qty×P×MMR → P = (qty×avg − balance + fundingCost) / [qty×(1 − MMR)]
 * 对空头：balance + qty×(avg − P) − fundingCost = qty×P×MMR → P = (balance + qty×avg − fundingCost) / [qty×(1 + MMR)]
 * 多头解出 ≤0 时价格跌到 0 也触发不了强平，返回 0；未计平仓手续费、滑点与阶梯维持保证金。
 */
export function crossLiquidationPriceOf(
  side: MartingaleSide,
  avgPrice: number,
  qty: number,
  walletBalance: number,
  fundingCost: number,
  maintenanceMarginRate: number,
): number {
  if (!(qty > 0) || !(avgPrice > 0)) return 0;
  if (side === 'long') {
    const price =
      (qty * avgPrice - walletBalance + fundingCost) /
      (qty * (1 - maintenanceMarginRate));
    return Math.max(0, price);
  }
  return (
    (walletBalance + qty * avgPrice - fundingCost) /
    (qty * (1 + maintenanceMarginRate))
  );
}

function unrealizedGross(
  side: MartingaleSide,
  qty: number,
  avgPrice: number,
  price: number,
): number {
  return side === 'long' ? qty * (price - avgPrice) : qty * (avgPrice - price);
}

/**
 * 按给定方案回放一整段 15m K 线。
 * 全部指标只用上一根及之前已收盘的数据（ATR 取 i-1，趋势过滤取当根收盘的 EMA）；
 * 突破止损信号（breakouts）由调用方按当根收盘判定后传入。
 */
export function runMartingale(input: {
  idPrefix: string;
  candles: MartingaleCandle[];
  funding: MartingaleFundingPoint[];
  atr: number[];
  ema20: number[];
  ema60: number[];
  /** 放量向上 / 向下突破信号（逐根，由 buildBreakoutFlags 按当根收盘判定） */
  breakouts?: MartingaleBreakoutFlags;
  /** 趋势市向上 / 向下信号（逐根，由 buildTrendFlags 按当根收盘判定，M8 使用） */
  trends?: MartingaleTrendFlags;
  /** 开仓 / 反手趋势确认信号（M9 / M11 使用；不传时退回 trends） */
  confirmTrends?: MartingaleTrendFlags;
  regimes: (RegimeEvidence | null)[];
  config: MartingaleConfig;
  warmupBars?: number;
  label: string;
}): MartingaleResult {
  const {
    idPrefix,
    candles,
    funding,
    atr,
    ema20,
    ema60,
    breakouts,
    trends,
    confirmTrends,
    regimes,
    config,
    warmupBars = 60,
    label,
  } = input;
  const {
    leverage,
    marginBudget,
    maxLayers,
    multiplier,
    regimeMultiplier,
    spacing,
    takeProfitPct,
    stopLossPct,
    pyramiding = false,
    trendFilter = false,
    trendFastLabel = '15m EMA50',
    trendSlowLabel = '4H EMA80',
    reversalOnTrend = false,
    reversalMinBandPct,
    reversalRequireConfirm = false,
    reversalMinHoldingBars = 0,
    entryConfirmTrend = false,
    skipConfirmOnRollover = false,
    breakoutReversal = false,
    trendRegimeReversal = false,
    trendRegimeStopOnly = false,
    rolloverOnTakeProfit = false,
    recheckTrendOnRollover = false,
    maintenanceMarginRate,
    feeRate,
    marginMode = 'isolated',
  } = config;
  const isCross = marginMode === 'cross';
  const marginModeLabel = isCross ? '全仓' : '逐仓';
  const confirmTrendSource = confirmTrends ?? trends;

  const sizingFor = (value: number): { weights: number[]; base: number } => {
    const weights: number[] = [];
    let sum = 0;
    for (let i = 0; i < maxLayers; i += 1) {
      const weight = value ** i;
      weights.push(weight);
      sum += weight;
    }
    return { weights, base: (marginBudget * leverage) / sum };
  };
  const defaultSizing = sizingFor(multiplier);
  /** 本轮开首单时确定的加仓倍数：M10 / M11 按当根 BOLL 带宽分位闸门在趋势市 / 震荡市之间切换 */
  const roundSizingAt = (index: number, side: MartingaleSide) => {
    if (regimeMultiplier) {
      const bandPct = regimes[index]?.bandPct;
      const bandTrend =
        bandPct !== null && bandPct !== undefined
          ? bandPct >= (config.regimeThresholdPct ?? 60)
          : Boolean(regimes[index]?.bandTrend);
      let confirmAligned = true;
      if (config.regimeRequireConfirm) {
        const up = confirmTrendSource?.up[index];
        const down = confirmTrendSource?.down[index];
        confirmAligned =
          (side === 'long' && Boolean(up) && !down) ||
          (side === 'short' && Boolean(down) && !up);
      }
      const regimeTrend = bandTrend && confirmAligned;
      const active =
        regimeTrend ? regimeMultiplier.trend : regimeMultiplier.range;
      const sizing = sizingFor(active);
      return {
        multiplier: active,
        weights: sizing.weights,
        base: sizing.base,
        regimeTrend,
      };
    }
    return {
      multiplier,
      weights: defaultSizing.weights,
      base: defaultSizing.base,
      regimeTrend: null as boolean | null,
    };
  };

  const fundingByBucket = new Map<number, number>();
  let coverageFrom: number | null = null;
  let coverageTo: number | null = null;
  funding.forEach((point) => {
    if (!Number.isFinite(point.ts) || !Number.isFinite(point.rate)) return;
    const bucket = Math.floor(point.ts / MARTINGALE_FUNDING_INTERVAL_MS);
    fundingByBucket.set(bucket, point.rate);
    if (coverageFrom === null || point.ts < coverageFrom) coverageFrom = point.ts;
    if (coverageTo === null || point.ts > coverageTo) coverageTo = point.ts;
  });

  let balance = MARTINGALE_START_BALANCE;
  let cycle: OpenCycle | null = null;
  let peakEquity = MARTINGALE_START_BALANCE;
  let maxMtMDrawdownPct = 0;
  const trades: MartingaleTrade[] = [];
  const equity: SimEquityPoint[] = [
    { ts: candles[0]?.timestamp ?? 0, balance: MARTINGALE_START_BALANCE },
  ];

  /** 自然月边界（UTC+8），用于记录每月月末市值权益快照 */
  const monthOffsetMs = 8 * 60 * 60_000;
  const monthBounds: {
    key: string;
    year: number;
    monthNumber: number;
    start: number;
    end: number;
  }[] = [];
  if (candles.length) {
    const firstDate = new Date(candles[0].timestamp + monthOffsetMs);
    let yearCursor = firstDate.getUTCFullYear();
    let monthCursor = firstDate.getUTCMonth();
    const lastTs = candles[candles.length - 1].timestamp;
    for (;;) {
      const start = Date.UTC(yearCursor, monthCursor, 1) - monthOffsetMs;
      const nextStart = Date.UTC(yearCursor, monthCursor + 1, 1) - monthOffsetMs;
      monthBounds.push({
        key: `${yearCursor}-${pad2(monthCursor + 1)}`,
        year: yearCursor,
        monthNumber: monthCursor + 1,
        start,
        end: nextStart,
      });
      if (nextStart > lastTs) break;
      monthCursor += 1;
      if (monthCursor >= 12) {
        monthCursor = 0;
        yearCursor += 1;
      }
    }
  }
  const monthlyMtm: MartingaleMonthlySnapshot[] = [];
  let monthIdx = 0;
  let monthStartEquity = MARTINGALE_START_BALANCE;
  let monthHighEquity = MARTINGALE_START_BALANCE;
  let monthLowEquity = MARTINGALE_START_BALANCE;
  let monthPeakEquity = MARTINGALE_START_BALANCE;
  let monthMaxDrawdownPct = 0;

  const totalFunding = { cost: 0, paid: 0, received: 0, periods: 0, missing: 0 };
  let totalRealized = 0;
  let reversals = 0;

  const lastIndex = candles.length - 1;
  const lastBar = candles.length ? candles[lastIndex] : null;
  const lastBarActions: SimStatusAction[] = [];
  let lastBarSignal: { side: MartingaleSide; notes: string[] } | null = null;
  let lastSignal: { ts: number; price: number; side: MartingaleSide; notes: string[] } | null =
    null;
  let lastClose: {
    ts: number;
    price: number;
    side: MartingaleSide;
    reason: MartingaleReason;
  } | null = null;
  let closedThisBar = false;
  let rolledThisBar = false;

  const markPriceOf = (index: number): number =>
    candles[Math.max(0, index - 1)]?.close ?? candles[index]?.open ?? 0;

  const spacingDistance = (avgPrice: number, index: number): number => {
    if (spacing.type === 'fixed') return avgPrice * spacing.pct;
    if (spacing.type === 'grid') return avgPrice * spacing.pct;
    const atrValue = atr[Math.max(0, index - 1)];
    if (!Number.isFinite(atrValue) || atrValue <= 0) return Number.NaN;
    return atrValue * spacing.multiple;
  };

  /**
   * 下一张加仓单的价格：
   * - grid（按图示）：锚定首单价线性等距，第 k 张加仓单 = 首单价 × (1 ∓ 0.5% × k)，k 从 1 开始
   *   经典马丁沿不利方向（多单下方 / 空单上方）
   * - fixed / atr：沿当前持仓均价偏移
   */
  const nextAddPrice = (open: OpenCycle, index: number): number => {
    if (spacing.type === 'grid') {
      const k = open.layers;
      const long = open.side === 'long';
      const factor = pyramiding
        ? long
          ? 1 + spacing.pct * k
          : 1 - spacing.pct * k
        : long
          ? 1 - spacing.pct * k
          : 1 + spacing.pct * k;
      return open.firstEntryPrice * factor;
    }
    const avg = open.costBasis / open.qty;
    const dist = spacingDistance(avg, index);
    if (!Number.isFinite(dist) || !(dist > 0)) return Number.NaN;
    if (pyramiding) {
      return open.side === 'long' ? avg + dist : avg - dist;
    }
    return open.side === 'long' ? avg - dist : avg + dist;
  };

  const addOrderLabel = (open: OpenCycle): string => {
    const long = open.side === 'long';
    if (spacing.type === 'grid') {
      const addIndex = open.layers - 1;
      const downward = pyramiding ? !long : long;
      return `${downward ? '低于' : '高于'}首单价 ${(
        spacing.pct *
        addIndex *
        100
      ).toFixed(2)}%（固定 ${(spacing.pct * 100).toFixed(2)}%×${addIndex} 网格）`;
    }
    if (spacing.type === 'fixed') {
      return `距上均价 ${(spacing.pct * 100).toFixed(2)}%`;
    }
    return `距上均价 ${spacing.multiple}×ATR`;
  };

  const liqOf = (open: Pick<OpenCycle, 'side' | 'qty' | 'costBasis' | 'fundingCost'>): number => {
    if (!(open.qty > 0)) return 0;
    const avg = open.costBasis / open.qty;
    if (isCross) {
      return crossLiquidationPriceOf(
        open.side,
        avg,
        open.qty,
        balance,
        open.fundingCost,
        maintenanceMarginRate,
      );
    }
    return liquidationPriceOf(open.side, avg, leverage, maintenanceMarginRate);
  };

  const updateRisk = (open: OpenCycle, price: number, barClose?: number) => {
    if (!(price > 0) || !(open.qty > 0)) return;
    const avg = open.costBasis / open.qty;
    const gross = unrealizedGross(open.side, open.qty, avg, price);
    const exitFee = open.qty * price * feeRate;
    const mtmEquity =
      balance + gross - exitFee - open.fundingCost;
    const drawdown = open.equityAtEntry - mtmEquity;
    if (drawdown > open.maxFloatingLoss) {
      open.maxFloatingLoss = drawdown;
      open.maxFloatingLossPct = (drawdown / Math.max(1, open.equityAtEntry)) * 100;
    }
    const liq = liqOf(open);
    open.liquidationPrice = liq;
    const buffer =
      open.side === 'long'
        ? ((price - liq) / price) * 100
        : ((liq - price) / price) * 100;
    if (Number.isFinite(buffer)) {
      open.minLiquidationBufferPct = Math.min(
        open.minLiquidationBufferPct,
        Math.max(0, buffer),
      );
    }
    const equityForMargin = balance + gross;
    if (equityForMargin > 0) {
      open.peakMarginRatioPct = Math.max(
        open.peakMarginRatioPct,
        (open.marginUsed / equityForMargin) * 100,
      );
      open.peakExposurePct = Math.max(
        open.peakExposurePct,
        ((open.qty * price) / equityForMargin) * 100,
      );
    }
    if (barClose !== undefined && Number.isFinite(barClose) && barClose > 0) {
      const closeGross = unrealizedGross(open.side, open.qty, avg, barClose);
      const markEquity =
        balance + closeGross - open.qty * barClose * feeRate - open.fundingCost;
      if (markEquity > peakEquity) peakEquity = markEquity;
      if (peakEquity > 0) {
        maxMtMDrawdownPct = Math.max(
          maxMtMDrawdownPct,
          ((peakEquity - markEquity) / peakEquity) * 100,
        );
      }
    }
  };

  const accrueFunding = (
    open: OpenCycle,
    toTs: number,
    markPrice: number,
  ) => {
    if (!(toTs > open.lastFundingTs) || !(markPrice > 0)) {
      open.lastFundingTs = Math.max(open.lastFundingTs, toTs);
      return;
    }
    const firstBucket =
      Math.floor(open.lastFundingTs / MARTINGALE_FUNDING_INTERVAL_MS) + 1;
    const lastBucket = Math.floor(toTs / MARTINGALE_FUNDING_INTERVAL_MS);
    const direction = open.side === 'long' ? 1 : -1;
    for (let bucket = firstBucket; bucket <= lastBucket; bucket += 1) {
      const rate = fundingByBucket.get(bucket);
      if (rate === undefined) {
        open.fundingMissingPeriods += 1;
        continue;
      }
      const amount = direction * open.qty * markPrice * rate;
      open.fundingCost += amount;
      if (amount >= 0) {
        open.fundingPaid += amount;
      } else {
        open.fundingReceived += -amount;
      }
      open.fundingPeriods += 1;
    }
    open.lastFundingTs = Math.max(open.lastFundingTs, toTs);
  };

  const addLayer = (
    open: OpenCycle,
    price: number,
    ts: number,
  ): boolean => {
    if (open.layers >= maxLayers) return false;
    const layerNotional = open.baseNotional * open.layerWeights[open.layers];
    const layerMargin = layerNotional / leverage;
    const avg = open.costBasis / open.qty;
    const gross = unrealizedGross(open.side, open.qty, avg, price);
    const available =
      balance + gross - open.marginUsed - open.fundingCost;
    if (layerMargin > available + 1e-9) {
      open.skippedAdds += 1;
      return false;
    }
    const qty = layerNotional / price;
    const fee = layerNotional * feeRate;
    balance -= fee;
    open.qty += qty;
    open.costBasis += layerNotional;
    open.marginUsed += layerMargin;
    open.entryFee += fee;
    open.layers += 1;
    open.addCount += 1;
    open.peakLayers = Math.max(open.peakLayers, open.layers);
    open.peakMarginUsed = Math.max(open.peakMarginUsed, open.marginUsed);
    open.peakNotional = Math.max(open.peakNotional, open.costBasis);
    open.layerDetails.push({
      ts,
      price,
      qty,
      notional: layerNotional,
      margin: layerMargin,
      fee,
    });
    open.layerLog.push(
      `加仓单 #${open.layers - 1} ${timeLabel(ts)} @ ${fmt(price)}（${addOrderLabel(
        open,
      )}），本层名义 ${fmt(layerNotional, 2)} USDT`,
    );
    updateRisk(open, price, price);
    return true;
  };

  const openCycle = (
    index: number,
    bar: MartingaleCandle,
    triggerNote?: string,
    forcedSide?: MartingaleSide,
    options?: {
      /** 覆盖开仓价（止盈滚动续单在止盈价立即开新一轮时使用） */
      price?: number;
      /** 覆盖首层手续费（多层的底仓由上一轮保留、不另收开仓费时传 0） */
      entryFee?: number;
      /** 覆盖开仓时间（与当根 K 线同时间戳） */
      ts?: number;
      /** 覆盖方向说明（如止盈滚动续单延续上一轮方向） */
      sideNote?: string;
    },
  ) => {
    let side: MartingaleSide = forcedSide ?? 'long';
    if (!forcedSide && trendFilter) {
      const fast = ema20[index];
      const slow = ema60[index];
      if (!Number.isFinite(fast) || !Number.isFinite(slow)) return;
      side = fast >= slow ? 'long' : 'short';
    }
    if (
      entryConfirmTrend &&
      confirmTrendSource &&
      !(skipConfirmOnRollover && options?.price !== undefined)
    ) {
      const up = confirmTrendSource.up[index];
      const down = confirmTrendSource.down[index];
      const aligned =
        (side === 'long' && up && !down) ||
        (side === 'short' && down && !up);
      if (!aligned) return;
    }
    const price = options?.price ?? bar.close;
    if (!(price > 0)) return;
    const entryTs = options?.ts ?? bar.timestamp;
    const sizing = roundSizingAt(index, side);
    const activeTakeProfitPct =
      sizing.regimeTrend && config.regimeTakeProfitScale
        ? takeProfitPct * config.regimeTakeProfitScale
        : takeProfitPct;
    const firstNotional = sizing.base;
    const qty = firstNotional / price;
    const margin = firstNotional / leverage;
    const fee = options?.entryFee ?? firstNotional * feeRate;
    const equityAtEntry = balance;
    if (fee > 0) balance -= fee;

    const gridDirectionText =
      spacing.type === 'grid'
        ? `加仓点位（按图示固定 ${maxLayers} 层网格）：初始订单 + 加仓单 #1–#${
            maxLayers - 1
          }，第 k 张加仓单 = 首单价 × (1 ${
            (pyramiding ? side === 'long' : side === 'short') ? '+' : '−'
          } ${(spacing.pct * 100).toFixed(2)}% × k)，k = 1…${
            maxLayers - 1
          }，线性等距、不随持仓均价移动`
        : `加仓触发：${
            spacing.type === 'fixed'
              ? `${
                  pyramiding ? '顺盈利方向' : '不利方向'
                }每偏离均价 ${(spacing.pct * 100).toFixed(2)}%`
              : `${
                  pyramiding ? '顺盈利方向' : '不利方向'
                }每偏离均价 ${spacing.multiple}×ATR(14)`
          }`;
    const emaRelation = (() => {
      const fast = ema20[index];
      const slow = ema60[index];
      if (!Number.isFinite(fast) || !Number.isFinite(slow)) return null;
      return `${trendFastLabel} ${fmt(fast, 2)} ${
        fast >= slow ? '≥' : '<'
      } ${trendSlowLabel} ${fmt(slow, 2)}`;
    })();
    const baseNotes: string[] = [
      `初始订单：${timeLabel(entryTs)} ${
        options?.price !== undefined ? '止盈滚动价' : '15m 收盘'
      } ${fmt(price)} ${side === 'long' ? '做多' : '做空'}${
        options?.sideNote
          ? `（${options.sideNote}）`
          : forcedSide
            ? `（趋势市信号强制方向${
                emaRelation ? `；当前 EMA ${emaRelation}` : ''
              }）`
            : trendFilter
              ? emaRelation
                ? `（趋势过滤 ${emaRelation}）`
                : '（趋势过滤 EMA 数据不足）'
              : '（无趋势过滤，固定做多）'
      }`,
      ...(triggerNote ? [triggerNote] : []),
      ...(sizing.regimeTrend !== null
        ? [
            `本轮倍率（BOLL 带宽分位，只选倍率、不改变 EMA 方向）：${
              sizing.regimeTrend
                ? `趋势市 → 软马丁 ${sizing.multiplier}x`
                : `震荡市 → 二叉马丁 ${sizing.multiplier}x`
            }；本轮内加仓倍数固定为 ${sizing.multiplier}x`,
          ]
        : []),
      `仓位：杠杆 ${leverage}x，${
        isCross
          ? `全仓模式（账户钱包余额 ${fmt(balance, 2)} USDT 全部作为共同担保）`
          : `逐仓保证金预算 ${fmt(marginBudget, 0)} USDT`
      }，初始订单名义 ${fmt(
        firstNotional,
        2,
      )} USDT，每层 ×${sizing.multiplier}，共 ${maxLayers} 层（初始订单 + ${
        maxLayers - 1
      } 张加仓单）`,
      `${gridDirectionText}；止盈：均价 ${pyramidingSign(side)}${(
        activeTakeProfitPct * 100
      ).toFixed(2)}%${
        stopLossPct
          ? `；硬止损：均价 ${
              side === 'long' ? '−' : '+'
            }${(stopLossPct * 100).toFixed(2)}%`
          : `；不设硬止损，靠${marginModeLabel}强平兜底`
      }`,
    ];

    const open: OpenCycle = {
      side,
      entryTs,
      entryIndex: index,
      multiplier: sizing.multiplier,
      baseNotional: sizing.base,
      layerWeights: sizing.weights,
      regimeTrend: sizing.regimeTrend,
      takeProfitPct: activeTakeProfitPct,
      firstEntryPrice: price,
      equityAtEntry,
      qty,
      costBasis: firstNotional,
      marginUsed: margin,
      entryFee: fee,
      layers: 1,
      addCount: 0,
      layerDetails: [
        {
          ts: entryTs,
          price,
          qty,
          notional: firstNotional,
          margin,
          fee,
        },
      ],
      layerLog: [],
      baseNotes,
      fundingCost: 0,
      fundingPeriods: 0,
      fundingMissingPeriods: 0,
      fundingPaid: 0,
      fundingReceived: 0,
      lastFundingTs: entryTs,
      peakMarginUsed: margin,
      peakMarginRatioPct: 0,
      peakExposurePct: 0,
      peakNotional: firstNotional,
      peakLayers: 1,
      maxFloatingLoss: 0,
      maxFloatingLossPct: 0,
      minLiquidationBufferPct: Number.POSITIVE_INFINITY,
      initialLiquidationPrice: isCross
        ? crossLiquidationPriceOf(
            side,
            price,
            qty,
            balance,
            0,
            maintenanceMarginRate,
          )
        : liquidationPriceOf(side, price, leverage, maintenanceMarginRate),
      liquidationPrice: isCross
        ? crossLiquidationPriceOf(
            side,
            price,
            qty,
            balance,
            0,
            maintenanceMarginRate,
          )
        : liquidationPriceOf(side, price, leverage, maintenanceMarginRate),
      skippedAdds: 0,
    };
    if (isCross) {
      open.initialLiquidationPrice = liqOf(open);
      open.liquidationPrice = open.initialLiquidationPrice;
    }
    updateRisk(open, price, price);
    cycle = open;

    const notes = [...baseNotes];
    if (index === lastIndex) {
      lastBarActions.push({
        type: 'open',
        side,
        ts: entryTs,
        price,
        notes,
      });
      lastBarSignal = { side, notes };
    }
    lastSignal = { ts: entryTs, price, side, notes };
  };

  const closeCycle = (
    open: OpenCycle,
    price: number,
    ts: number,
    reason: MartingaleReason,
    index: number,
    triggerNote?: string,
    options?: {
      /** 只对这部分数量收取平仓手续费（滚动止盈只卖出超出首单名义的部分时使用） */
      closeFeeQty?: number;
      extraNotes?: string[];
      /** 反手类离场的实际触发来源（reason = reverse 时使用） */
      reverseKind?: MartingaleReverseKind;
    },
  ) => {
    updateRisk(open, price, price);
    const avg = open.costBasis / open.qty;
    const gross = unrealizedGross(open.side, open.qty, avg, price);
    const closeFee = (options?.closeFeeQty ?? open.qty) * price * feeRate;
    const totalFee = open.entryFee + closeFee;
    const pnl = gross - totalFee - open.fundingCost;
    balance = Number((balance + gross - closeFee - open.fundingCost).toFixed(4));
    totalRealized += pnl;
    totalFunding.cost += open.fundingCost;
    totalFunding.paid += open.fundingPaid;
    totalFunding.received += open.fundingReceived;
    totalFunding.periods += open.fundingPeriods;
    totalFunding.missing += open.fundingMissingPeriods;

    const reverseKind = options?.reverseKind;
    const reasonLabel =
      reason === 'tp'
        ? '止盈'
        : reason === 'liquidation'
          ? '爆仓强平'
          : reason === 'reverse'
            ? reverseKind === 'trendRegime'
              ? trendRegimeStopOnly
                ? '趋势市反向止损'
                : '趋势市反手'
              : reverseKind === 'breakout'
                ? '突破止损'
                : reverseKind === 'emaCross'
                  ? '趋势反转反手'
                  : trendRegimeReversal
                    ? trendRegimeStopOnly
                      ? '趋势市反向止损'
                      : '趋势市反手'
                    : breakoutReversal
                      ? '突破止损'
                      : reversalOnTrend
                        ? '趋势反转反手'
                        : triggerNote
                          ? '突破止损'
                          : '趋势反转反手'
            : '硬止损';
    const reversalNote =
      reason === 'reverse'
        ? (triggerNote ??
          `触发反手：${trendFastLabel} ${
            open.side === 'long' ? '下穿' : '上穿'
          } ${trendSlowLabel}（${
            open.side === 'long' ? '死叉' : '金叉'
          }），${timeLabel(ts)} 15m 收盘立即平掉本轮并反向开新一轮`)
        : null;
    const notes = [
      ...open.baseNotes,
      ...open.layerLog,
      ...(reversalNote ? [reversalNote] : []),
      ...(options?.extraNotes ?? []),
      `结束（${reasonLabel}）：${timeLabel(ts)} @ ${fmt(
        price,
      )}，持仓均价 ${fmt(avg)}，共 ${open.layers} 层，持仓 ${Math.max(
        0,
        Math.round((ts - open.entryTs) / BAR_MS),
      )} 根 15m`,
      `强平价（最终均价，${marginModeLabel} ${leverage}x / MMR ${(maintenanceMarginRate * 100).toFixed(
        1,
      )}%）：${fmt(open.liquidationPrice)}；期间最小强平缓冲 ${open.minLiquidationBufferPct.toFixed(
        2,
      )}%`,
      `本轮峰值保证金 ${fmt(open.peakMarginUsed, 2)} USDT（占本轮起始权益 ${fmt(
        open.peakMarginRatioPct,
        2,
      )}%），最大浮亏 ${fmt(open.maxFloatingLoss, 2)} USDT（${fmt(
        open.maxFloatingLossPct,
        2,
      )}%）`,
    ];
    const market = regimes[open.entryIndex] ?? null;
    trades.push({
      id: `${idPrefix}-${open.entryTs}`,
      side: open.side,
      entryTs: open.entryTs,
      entryPrice: avg,
      firstEntryPrice: open.firstEntryPrice,
      equityAtEntry: open.equityAtEntry,
      notional: open.costBasis,
      qty: open.qty,
      exitTs: ts,
      exitPrice: price,
      fee: totalFee,
      fundingCost: open.fundingCost,
      fundingPeriods: open.fundingPeriods,
      fundingMissingPeriods: open.fundingMissingPeriods,
      pnl: Number(pnl.toFixed(4)),
      balanceAfter: Number(balance.toFixed(2)),
      pnlPct: Number(((pnl / Math.max(1, open.costBasis)) * 100).toFixed(3)),
      reason,
      ...(reason === 'reverse' && reverseKind ? { reverseKind } : {}),
      marginMode,
      barsHeld: Math.max(0, Math.round((ts - open.entryTs) / BAR_MS)),
      entryNotes: notes,
      regime: market?.label ?? null,
      market,
      multiplier: open.multiplier,
      regimeTrend: open.regimeTrend,
      marginUsed: open.peakMarginUsed,
      peakMarginRatioPct: open.peakMarginRatioPct,
      peakExposurePct: open.peakExposurePct,
      peakNotional: open.peakNotional,
      layers: open.layers,
      addCount: open.addCount,
      leverage,
      initialLiquidationPrice: open.initialLiquidationPrice,
      liquidationPrice: open.liquidationPrice,
      minLiquidationBufferPct: Number(
        Math.max(0, open.minLiquidationBufferPct).toFixed(2),
      ),
      maxFloatingLoss: Number(open.maxFloatingLoss.toFixed(2)),
      maxFloatingLossPct: Number(open.maxFloatingLossPct.toFixed(2)),
      liquidated: reason === 'liquidation',
      skippedAdds: open.skippedAdds,
      layerDetails: open.layerDetails,
    });
    equity.push({ ts, balance: Number(balance.toFixed(2)) });
    lastClose = { ts, price, side: open.side, reason };
    if (index === lastIndex) {
      lastBarActions.push({
        type: 'close',
        side: open.side,
        ts,
        price,
        reason,
        notes,
      });
    }
    cycle = null;
    closedThisBar = true;
  };

  /**
   * 止盈滚动续单（M4 及其变体）：
   * - 多层持仓：只平掉超出下一轮首单名义 baseNotional 的部分（按当前止盈价折算），
   *   保留等值首单的底仓并立即以同一止盈价无缝开新一轮，底仓不另收开仓费；
   * - 单层持仓：全平并在同一止盈价立即重开新一轮首单，平仓与开仓各收一次手续费。
   * M4 基础策略（recheckTrendOnRollover）在每次续单时按当时 15m EMA50 × 4H EMA80 重新判定新一轮方向：
   * 同向沿用上述滚动续单；反向则整轮全平（收平仓费）并在同一止盈价按新方向开首单（收开仓费）。
   * 其余变体新一轮方向延续上一轮，后续加仓 / 止盈仍按对应规则执行。
   */
  const rolloverAfterTakeProfit = (
    open: OpenCycle,
    bar: MartingaleCandle,
    price: number,
    index: number,
  ) => {
    const ts = bar.timestamp;
    const avg = open.costBasis / open.qty;
    const fast = ema20[index];
    const slow = ema60[index];
    const emaValid = Number.isFinite(fast) && Number.isFinite(slow);
    const recheck = recheckTrendOnRollover && emaValid;
    const nextSide: MartingaleSide = recheck
      ? fast >= slow
        ? 'long'
        : 'short'
      : open.side;
    const nextSizing = roundSizingAt(index, nextSide);
    const sideText = (value: MartingaleSide) =>
      value === 'long' ? '做多' : '做空';
    const emaText = recheck
      ? `${trendFastLabel} ${fmt(fast, 2)} ${
          fast >= slow ? '≥' : '<'
        } ${trendSlowLabel} ${fmt(slow, 2)}`
      : '';

    if (nextSide !== open.side) {
      const switchNote = `滚动止盈换向：${timeLabel(ts)} 触发止盈价 ${fmt(
        price,
      )}（本轮均价 ${fmt(avg)}，共 ${
        open.layers
      } 层），当前 ${emaText} 已由${sideText(open.side)}转为${sideText(
        nextSide,
      )}；整轮全平后立即以同一止盈价按新方向开新一轮首单，不等下一根 15m`;
      closeCycle(open, price, ts, 'tp', index, undefined, {
        extraNotes: [switchNote],
      });
      rolledThisBar = true;
      openCycle(index, bar, switchNote, nextSide, {
        price,
        ts,
        sideNote: `止盈滚动续单并按当前 ${trendFastLabel} × ${trendSlowLabel} 重新判定方向为${sideText(nextSide)}`,
      });
      return;
    }

    const side = nextSide;
    const keepQty = nextSizing.base / price;
    if (open.layers > 1 && open.qty > keepQty + 1e-8) {
      const closedQty = open.qty - keepQty;
      const rolloverNote = `滚动止盈：${timeLabel(ts)} 触发止盈价 ${fmt(
        price,
      )}（本轮均价 ${fmt(avg)}，共 ${
        open.layers
      } 层）；平掉超出下一轮首单名义 ${fmt(
        nextSizing.base,
        2,
      )} USDT 的 ${fmt(
        closedQty,
        8,
      )} BTC 锁定利润，保留 ${fmt(keepQty, 8)} BTC（按止盈价折合 ${fmt(
        nextSizing.base,
        2,
      )} USDT）作为新一轮首单底仓，立即同价无缝续单，不等下一根 15m${
        recheck ? `；当前 ${emaText}，方向维持${sideText(side)}` : ''
      }${
        nextSizing.regimeTrend !== null
          ? `；下一轮 ${
              nextSizing.regimeTrend
                ? `趋势市 → 软马丁 ${nextSizing.multiplier}x`
                : `震荡市 → 二叉马丁 ${nextSizing.multiplier}x`
            }`
          : ''
      }（倍率只按 BOLL 带宽分位选择，方向仍按 ${trendFastLabel} × ${trendSlowLabel}）`;
      closeCycle(open, price, ts, 'tp', index, undefined, {
        closeFeeQty: closedQty,
        extraNotes: [rolloverNote],
      });
      rolledThisBar = true;
      openCycle(index, bar, rolloverNote, side, {
        price,
        entryFee: 0,
        ts,
        sideNote: recheck
          ? `止盈滚动续单，按当前 ${trendFastLabel} × ${trendSlowLabel} 重新判定方向仍为${sideText(side)}；底仓由上一轮止盈保留，不另收开仓费`
          : '止盈滚动续单，延续上一轮方向；底仓由上一轮止盈保留，不另收开仓费',
      });
      return;
    }
    closeCycle(open, price, ts, 'tp', index);
    rolledThisBar = true;
    openCycle(
      index,
      bar,
      `止盈无缝续单：${timeLabel(
        ts,
      )} 触发止盈价 ${fmt(price)}，立即以同一价格和${sideText(
        side,
      )}重开新一轮首单，不等下一根 15m（平仓与开仓各收一次手续费）${
        recheck ? `；按当前 ${emaText} 重新判定方向为${sideText(side)}` : ''
      }`,
      side,
      {
        price,
        ts,
        sideNote: recheck
          ? `止盈无缝续单，按当前 ${trendFastLabel} × ${trendSlowLabel} 重新判定方向为${sideText(side)}`
          : '止盈无缝续单，延续上一轮方向',
      },
    );
  };

  const processBar = (index: number, bar: MartingaleCandle) => {
    const open = cycle;
    if (!open) return;
    const long = open.side === 'long';
    const intervalStart = Math.floor(open.lastFundingTs / MARTINGALE_FUNDING_INTERVAL_MS) + 1;
    const intervalEnd = Math.floor(bar.timestamp / MARTINGALE_FUNDING_INTERVAL_MS);
    if (intervalEnd >= intervalStart) {
      accrueFunding(open, bar.timestamp, markPriceOf(index));
    } else {
      open.lastFundingTs = Math.max(open.lastFundingTs, bar.timestamp);
    }

    const avg0 = open.costBasis / open.qty;
    const liq0 = liqOf(open);

    // 1) 不利方向：先检查跳空强平 / 硬止损
    if (long ? bar.open <= liq0 : bar.open >= liq0) {
      closeCycle(open, bar.open, bar.timestamp, 'liquidation', index);
      return;
    }
    if (stopLossPct !== undefined) {
      // 反向马丁与带硬止损方案：止损价在不利方向上更靠近开仓均价，先于强平触发
      const stopPrice = long
        ? avg0 * (1 - stopLossPct)
        : avg0 * (1 + stopLossPct);
      const stopOpen = long ? bar.open <= stopPrice : bar.open >= stopPrice;
      const stopHit = long ? bar.low <= stopPrice : bar.high >= stopPrice;
      if (stopHit) {
        closeCycle(
          open,
          stopOpen ? bar.open : stopPrice,
          bar.timestamp,
          'stop',
          index,
        );
        return;
      }
    }

    if (!pyramiding) {
      // 经典马丁：沿不利方向依次加仓 / 强平（满层后仍要检查强平）
      while (cycle) {
        const liq = liqOf(open);
        const candidatePrice =
          open.layers < maxLayers ? nextAddPrice(open, index) : Number.NaN;
        const canAdd =
          Number.isFinite(candidatePrice) && candidatePrice > 0;
        const addPrice = canAdd ? candidatePrice : Number.NaN;
        const addFirst =
          canAdd && (long ? addPrice > liq : addPrice < liq);
        const addHit =
          canAdd && (long ? bar.low <= addPrice : bar.high >= addPrice);

        if (addFirst && addHit) {
          const fill = long
            ? Math.min(bar.open, addPrice)
            : Math.max(bar.open, addPrice);
          if (!addLayer(open, fill, bar.timestamp)) {
            // 保证金不足无法继续加仓：不再尝试，交给强平检查
            if (long ? bar.low <= liq : bar.high >= liq) {
              closeCycle(open, liq, bar.timestamp, 'liquidation', index);
              return;
            }
            break;
          }
          continue;
        }
        if (long ? bar.low <= liq : bar.high >= liq) {
          closeCycle(open, liq, bar.timestamp, 'liquidation', index);
          return;
        }
        break;
      }
      if (!cycle) return;

      // 不利方向极值处的浮亏与强平缓冲
      const avgAfter = open.costBasis / open.qty;
      open.liquidationPrice = liqOf(open);
      const adverse = long ? bar.low : bar.high;
      updateRisk(open, adverse, adverse);

      // 2) 有利方向：检查固定止盈
      const tpPrice = long
        ? avgAfter * (1 + open.takeProfitPct)
        : avgAfter * (1 - open.takeProfitPct);
      const tpHit = long ? bar.high >= tpPrice : bar.low <= tpPrice;
      if (tpHit) {
        const fill = long ? Math.max(bar.open, tpPrice) : Math.min(bar.open, tpPrice);
        if (rolloverOnTakeProfit) {
          rolloverAfterTakeProfit(open, bar, fill, index);
        } else {
          closeCycle(open, fill, bar.timestamp, 'tp', index);
        }
      }
      return;
    }

    // 反向马丁（盈利加仓）：不利方向先检查硬止损后，沿有利方向逐层加仓，再检查止盈
    if (long ? bar.low <= liq0 : bar.high >= liq0) {
      closeCycle(open, liq0, bar.timestamp, 'liquidation', index);
      return;
    }
    while (cycle && open.layers < maxLayers) {
      const addPrice = nextAddPrice(open, index);
      if (!Number.isFinite(addPrice) || !(addPrice > 0)) break;
      const hit = long ? bar.high >= addPrice : bar.low <= addPrice;
      if (!hit) break;
      const fill = long
        ? Math.max(bar.open, addPrice)
        : Math.min(bar.open, addPrice);
      if (!addLayer(open, fill, bar.timestamp)) break;
    }
    if (!cycle) return;
    const avgAfter = open.costBasis / open.qty;
    open.liquidationPrice = liqOf(open);
    const adverse = long ? bar.low : bar.high;
    updateRisk(open, adverse, adverse);
    const tpPrice = long
      ? avgAfter * (1 + open.takeProfitPct)
      : avgAfter * (1 - open.takeProfitPct);
    const tpHit = long ? bar.high >= tpPrice : bar.low <= tpPrice;
    if (tpHit) {
      const fill = long ? Math.max(bar.open, tpPrice) : Math.min(bar.open, tpPrice);
      closeCycle(open, fill, bar.timestamp, 'tp', index);
    }
  };

  for (let i = 0; i < candles.length; i += 1) {
    const bar = candles[i];
    closedThisBar = false;
    rolledThisBar = false;

    if (cycle as OpenCycle | null) {
      processBar(i, bar);
    }

    // 趋势市反向止损（M8）/ 趋势市止损反手（M13–M15）：趋势市信号与持仓方向相反时，当根收盘价平旧轮；
    // M8 选择「仅反向止损」（trendRegimeStopOnly=true）：不在同一收盘价强制开仓，下一根 15m 收盘按 EMA 趋势过滤重新判断方向与开仓时机；
    // M13–M15 保留「当根收盘立即同价反手开新一轮」。同向不操作，空仓不追信号；当根已先触发止盈 / 强平的不再处理；
    // 止盈滚动续单当根也不二次处理。
    const beforeTrend = cycle as OpenCycle | null;
    if (!rolledThisBar && beforeTrend && trendRegimeReversal && trends) {
      const nextSide: MartingaleSide | null =
        trends.up[i] && !trends.down[i]
          ? 'long'
          : trends.down[i] && !trends.up[i]
            ? 'short'
            : null;
      if (nextSide && nextSide !== beforeTrend.side) {
        const dirText = nextSide === 'long' ? '向上' : '向下';
        const sideText = beforeTrend.side === 'long' ? '多头' : '空头';
        if (trendRegimeStopOnly) {
          const note = `触发趋势市反向止损：当根 15m 收盘确认${dirText}趋势信号，${timeLabel(
            bar.timestamp,
          )} 收盘立即平掉当前${sideText}轮（只收平仓手续费）；本轮结束后不在同一收盘价强制开仓，下一根 15m 收盘按 ${trendFastLabel} × ${trendSlowLabel} 趋势过滤重新判断开仓方向与时机`;
          closeCycle(beforeTrend, bar.close, bar.timestamp, 'reverse', i, note, {
            reverseKind: 'trendRegime',
          });
          reversals += 1;
        } else {
          const note = `触发趋势市反手：当根 15m 收盘确认${dirText}趋势信号，${timeLabel(
            bar.timestamp,
          )} 收盘立即平掉当前${sideText}轮，并以同一收盘价按${dirText}方向反手开新一轮`;
          closeCycle(beforeTrend, bar.close, bar.timestamp, 'reverse', i, note, {
            reverseKind: 'trendRegime',
          });
          reversals += 1;
          openCycle(
            i,
            bar,
            `触发趋势市反手：平掉${sideText}轮后按${dirText}方向同价开新一轮`,
            nextSide,
          );
        }
      }
    }

    // 趋势反转反手：15m EMA50 × 4H EMA80 在当根收盘出现金叉 / 死叉时，立即以收盘价平掉当前轮并反向开新一轮
    const beforeReverse = cycle as OpenCycle | null;
    if (!rolledThisBar && beforeReverse && reversalOnTrend && i > 0) {
      const fast = ema20[i];
      const slow = ema60[i];
      const prevFast = ema20[i - 1];
      const prevSlow = ema60[i - 1];
      if (
        Number.isFinite(fast) &&
        Number.isFinite(slow) &&
        Number.isFinite(prevFast) &&
        Number.isFinite(prevSlow)
      ) {
        const goldenCross = prevFast < prevSlow && fast >= slow;
        const deathCross = prevFast >= prevSlow && fast < slow;
        const nextSide: MartingaleSide | null = goldenCross
          ? 'long'
          : deathCross
            ? 'short'
            : null;
        const reversalBandPct = regimes[i]?.bandPct;
        const reversalBandOk =
          reversalMinBandPct === undefined ||
          (reversalBandPct !== null &&
            reversalBandPct !== undefined &&
            reversalBandPct >= reversalMinBandPct);
        let reversalConfirmOk = true;
        if (reversalRequireConfirm && nextSide) {
          const up = confirmTrendSource?.up[i];
          const down = confirmTrendSource?.down[i];
          reversalConfirmOk =
            (nextSide === 'long' && Boolean(up) && !down) ||
            (nextSide === 'short' && Boolean(down) && !up);
        }
        const reversalHeldEnough =
          i - beforeReverse.entryIndex >= reversalMinHoldingBars;
        if (
          reversalBandOk &&
          reversalConfirmOk &&
          reversalHeldEnough &&
          nextSide &&
          nextSide !== beforeReverse.side
        ) {
          const crossLabel = goldenCross
            ? `${trendFastLabel} 上穿 ${trendSlowLabel}（金叉）`
            : `${trendFastLabel} 下穿 ${trendSlowLabel}（死叉）`;
          closeCycle(
            beforeReverse,
            bar.close,
            bar.timestamp,
            'reverse',
            i,
            undefined,
            { reverseKind: 'emaCross' },
          );
          reversals += 1;
          openCycle(
            i,
            bar,
            `触发反手：${crossLabel}，${timeLabel(bar.timestamp)} 15m 收盘立即平掉上一轮并反向开新一轮`,
          );
        }
      }
    }

    // 突破止损：放量向上 / 向下突破信号在当根收盘确认时，持反向仓（空遇向上 / 多遇向下）按收盘价平仓止损；
    // 持同向仓（多遇向上 / 空遇向下）按原马丁策略继续执行，不做额外操作。
    // 平仓后不强制同价开仓，下一根 15m 收盘仍严格按 M4 的 15m EMA50 × 4H EMA80 趋势过滤重新判断开仓方向与时机。
    const beforeBreakout = cycle as OpenCycle | null;
    if (!rolledThisBar && beforeBreakout && breakoutReversal && breakouts) {
      const signalDir = breakouts.up[i]
        ? 'up'
        : breakouts.down[i]
          ? 'down'
          : null;
      const hitStop =
        signalDir === 'up'
          ? beforeBreakout.side === 'short'
          : signalDir === 'down'
            ? beforeBreakout.side === 'long'
            : false;
      if (signalDir && hitStop) {
        const dirText = signalDir === 'up' ? '向上' : '向下';
        const sideText = beforeBreakout.side === 'long' ? '多头' : '空头';
        const note = `触发突破止损：放量${dirText}突破信号当根 15m 收盘确认，${timeLabel(
          bar.timestamp,
        )} 收盘立即平掉当前${sideText}轮；本轮结束后不强制反手开仓，下一根 15m 收盘严格按 M4 的 ${trendFastLabel} × ${trendSlowLabel} 趋势过滤重新判断开仓方向`;
        closeCycle(beforeBreakout, bar.close, bar.timestamp, 'reverse', i, note, {
          reverseKind: 'breakout',
        });
        reversals += 1;
      }
    }

    const current = cycle as OpenCycle | null;
    if (current) {
      const open = current;
      const avg = open.costBasis / open.qty;
      const mtm =
        balance +
        unrealizedGross(open.side, open.qty, avg, bar.close) -
        open.qty * bar.close * feeRate -
        open.fundingCost;
      if (mtm > peakEquity) peakEquity = mtm;
      if (peakEquity > 0) {
        maxMtMDrawdownPct = Math.max(
          maxMtMDrawdownPct,
          ((peakEquity - mtm) / peakEquity) * 100,
        );
      }
    } else {
      if (balance > peakEquity) peakEquity = balance;
      if (balance > 0) {
        maxMtMDrawdownPct = Math.max(
          maxMtMDrawdownPct,
          ((peakEquity - balance) / peakEquity) * 100,
        );
      }
    }

    // 空仓时在当根收盘开首单；刚在本根平仓的等到下一根
    if (!(cycle as OpenCycle | null) && !closedThisBar && i >= warmupBars) {
      openCycle(i, bar);
    }

    // 每月最后一根 15m 收盘记录市值权益快照（含浮仓，用于月度统计与详情展示）
    if (monthBounds.length) {
      while (
        monthIdx < monthBounds.length - 1 &&
        bar.timestamp >= monthBounds[monthIdx].end
      ) {
        monthIdx += 1;
      }
      const curMonthBound = monthBounds[monthIdx];
      const snapshotCycle = cycle as OpenCycle | null;
      let monthMtm = balance;
      let openPosition: MartingaleMonthlySnapshot['openPosition'] = null;
      if (snapshotCycle) {
        const avg = snapshotCycle.costBasis / snapshotCycle.qty;
        const gross = unrealizedGross(
          snapshotCycle.side,
          snapshotCycle.qty,
          avg,
          bar.close,
        );
        const closeFee = snapshotCycle.qty * bar.close * feeRate;
        monthMtm = balance + gross - closeFee - snapshotCycle.fundingCost;
        openPosition = {
          side: snapshotCycle.side,
          layers: snapshotCycle.layers,
          avgPrice: Number(avg.toFixed(4)),
          qty: Number(snapshotCycle.qty.toFixed(8)),
          notional: Number(snapshotCycle.costBasis.toFixed(2)),
          unrealizedPnl: Number(
            (gross - closeFee - snapshotCycle.fundingCost).toFixed(2),
          ),
          fundingCost: Number(snapshotCycle.fundingCost.toFixed(4)),
        };
      }
      if (monthMtm > monthHighEquity) monthHighEquity = monthMtm;
      if (monthMtm < monthLowEquity) monthLowEquity = monthMtm;
      if (monthMtm > monthPeakEquity) monthPeakEquity = monthMtm;
      if (monthPeakEquity > 0) {
        monthMaxDrawdownPct = Math.max(
          monthMaxDrawdownPct,
          ((monthPeakEquity - monthMtm) / monthPeakEquity) * 100,
        );
      }
      const nextBar = candles[i + 1];
      const isMonthEnd =
        !nextBar || nextBar.timestamp >= curMonthBound.end || i === lastIndex;
      if (isMonthEnd) {
        monthlyMtm.push({
          month: curMonthBound.key,
          year: curMonthBound.year,
          monthNumber: curMonthBound.monthNumber,
          ts: bar.timestamp,
          startingEquity: Number(monthStartEquity.toFixed(2)),
          endingEquity: Number(monthMtm.toFixed(2)),
          realizedBalance: Number(balance.toFixed(2)),
          floatingPnl: Number((monthMtm - balance).toFixed(2)),
          highEquity: Number(monthHighEquity.toFixed(2)),
          lowEquity: Number(monthLowEquity.toFixed(2)),
          maxDrawdownPct: Number(monthMaxDrawdownPct.toFixed(2)),
          openPosition,
        });
        monthIdx += 1;
        monthStartEquity = monthMtm;
        monthHighEquity = monthMtm;
        monthLowEquity = monthMtm;
        monthPeakEquity = monthMtm;
        monthMaxDrawdownPct = 0;
      }
    }
  }

  // 末尾浮动持仓
  let floating: MartingaleFloating | null = null;
  let holding: SimStatus['holding'] = null;
  const openAtEnd = cycle as OpenCycle | null;
  if (openAtEnd && lastBar) {
    const open = openAtEnd;
    const avg = open.costBasis / open.qty;
    updateRisk(open, lastBar.close, lastBar.close);
    const gross = unrealizedGross(open.side, open.qty, avg, lastBar.close);
    const closeFee = open.qty * lastBar.close * feeRate;
    const pnl = gross - closeFee - open.fundingCost;
    const liq = liqOf(open);
    open.liquidationPrice = liq;
    const bufferPct =
      open.side === 'long'
        ? ((lastBar.close - liq) / lastBar.close) * 100
        : ((liq - lastBar.close) / lastBar.close) * 100;
    const tpPrice =
      open.side === 'long'
        ? avg * (1 + open.takeProfitPct)
        : avg * (1 - open.takeProfitPct);
    const stopPrice =
      stopLossPct !== undefined
        ? open.side === 'long'
          ? avg * (1 - stopLossPct)
          : avg * (1 + stopLossPct)
        : null;
    const notes = [
      ...open.baseNotes,
      ...open.layerLog,
      `当前持仓：${open.layers} 层，均价 ${fmt(avg)}，浮亏峰值 ${fmt(
        open.maxFloatingLoss,
        2,
      )} USDT`,
      `强平价（${marginModeLabel} ${leverage}x）：${fmt(liq)}，当前距强平 ${bufferPct.toFixed(2)}%，峰值保证金 ${fmt(
        open.peakMarginUsed,
        2,
      )} USDT`,
    ];
    floating = {
      side: open.side,
      entryTs: open.entryTs,
      multiplier: open.multiplier,
      regimeTrend: open.regimeTrend,
      entryPrice: avg,
      firstEntryPrice: open.firstEntryPrice,
      equityAtEntry: open.equityAtEntry,
      notional: open.costBasis,
      qty: open.qty,
      lastPrice: lastBar.close,
      bars: Math.max(0, lastIndex - open.entryIndex),
      fundingCost: Number(open.fundingCost.toFixed(4)),
      fundingPeriods: open.fundingPeriods,
      fundingMissingPeriods: open.fundingMissingPeriods,
      pnl: Number(pnl.toFixed(2)),
      pnlPct: Number(((pnl / Math.max(1, open.costBasis)) * 100).toFixed(2)),
      entryNotes: notes,
      marginUsed: Number(open.peakMarginUsed.toFixed(2)),
      peakMarginRatioPct: Number(open.peakMarginRatioPct.toFixed(2)),
      peakExposurePct: Number(open.peakExposurePct.toFixed(2)),
      layers: open.layers,
      addCount: open.addCount,
      leverage,
      marginMode,
      liquidationPrice: Number(liq.toFixed(2)),
      liquidationBufferPct: Number(bufferPct.toFixed(2)),
      takeProfitPrice: Number(tpPrice.toFixed(2)),
      stopLossPrice: stopPrice !== null ? Number(stopPrice.toFixed(2)) : null,
      maxFloatingLoss: Number(open.maxFloatingLoss.toFixed(2)),
      maxFloatingLossPct: Number(open.maxFloatingLossPct.toFixed(2)),
      layerDetails: open.layerDetails,
    };
    // 状态面板与成交明细浮动行共用同一份引擎持仓输出，避免两处各自推导
    holding = {
      side: floating.side,
      entryTs: floating.entryTs,
      entryPrice: floating.entryPrice,
      qty: floating.qty,
      bars: floating.bars,
      stopLoss: floating.liquidationPrice,
      takeProfit: floating.takeProfitPrice,
      marginUsed: floating.marginUsed,
      leverage: floating.leverage,
      liquidationPrice: floating.liquidationPrice,
      notional: floating.notional,
      fundingCost: floating.fundingCost,
      fundingPeriods: floating.fundingPeriods,
      fundingMissingPeriods: floating.fundingMissingPeriods,
      pnl: floating.pnl,
      pnlPct: floating.pnlPct,
      notes: floating.entryNotes,
    };
  }

  const stats = computeStats(trades);
  const balanceRounded = Number((MARTINGALE_START_BALANCE + totalRealized).toFixed(2));
  const risk = computeRisk(trades, config, maxMtMDrawdownPct);
  const fundingNote = buildFundingNote({
    coverageFrom,
    coverageTo,
    points: fundingByBucket.size,
    missingPeriods: totalFunding.missing,
    windowFrom: candles[0]?.timestamp ?? null,
    windowTo: lastBar?.timestamp ?? null,
  });

  const status: SimStatus | null = lastBar
    ? {
        barTs: lastBar.timestamp,
        barClose: lastBar.close,
        position: floating?.side ?? 'flat',
        holding,
        lastBarActions,
        lastBarSignal,
        lastSignal,
        lastClose,
      }
    : null;

  return {
    mode: 'reverse',
    marginMode,
    label,
    note: `${marginModeLabel}保证金 + 逐层加仓 + 固定止盈 / 强平兜底；保证金占用、强平价、最大浮亏与爆仓风险见风险指标`,
    stats,
    risk,
    funding: {
      applied: true,
      totalCost: Number(totalFunding.cost.toFixed(4)),
      totalPaid: Number(totalFunding.paid.toFixed(4)),
      totalReceived: Number(totalFunding.received.toFixed(4)),
      chargedPeriods: totalFunding.periods,
      missingPeriods: totalFunding.missing,
      coverageFrom,
      coverageTo,
      points: fundingByBucket.size,
      note: fundingNote,
    },
    balance: balanceRounded,
    equityValue: Number((balanceRounded + (floating?.pnl ?? 0)).toFixed(2)),
    reversals,
    floating,
    status,
    trades,
    equity,
    monthlyMtm,
  };
}

function pyramidingSign(side: MartingaleSide): string {
  // 经典马丁：多头止盈在均价上方、空头止盈在均价下方
  return side === 'long' ? '+' : '−';
}

export function computeStats(trades: MartingaleTrade[]): SimStats {
  if (!trades.length) {
    return {
      count: 0,
      wins: 0,
      losses: 0,
      winRate: 0,
      profitFactor: 0,
      expectancy: 0,
      maxDrawdown: 0,
      maxConsecutiveLosses: 0,
      netPnl: 0,
    };
  }
  const wins = trades.filter((trade) => trade.pnl > 0).length;
  const losses = trades.length - wins;
  const grossProfit = trades
    .filter((trade) => trade.pnl > 0)
    .reduce((sum, trade) => sum + trade.pnl, 0);
  const grossLoss = Math.abs(
    trades
      .filter((trade) => trade.pnl <= 0)
      .reduce((sum, trade) => sum + trade.pnl, 0),
  );
  const netPnl = trades.reduce((sum, trade) => sum + trade.pnl, 0);

  let peak = MARTINGALE_START_BALANCE;
  let running = MARTINGALE_START_BALANCE;
  let maxDrawdown = 0;
  let streak = 0;
  let maxStreak = 0;
  trades.forEach((trade) => {
    running += trade.pnl;
    peak = Math.max(peak, running);
    if (peak > 0) maxDrawdown = Math.max(maxDrawdown, ((peak - running) / peak) * 100);
    if (trade.pnl <= 0) {
      streak += 1;
      maxStreak = Math.max(maxStreak, streak);
    } else {
      streak = 0;
    }
  });
  return {
    count: trades.length,
    wins,
    losses,
    winRate: Number(((wins / trades.length) * 100).toFixed(1)),
    profitFactor: grossLoss
      ? Number((grossProfit / grossLoss).toFixed(2))
      : grossProfit > 0
        ? 99
        : 0,
    expectancy: Number((netPnl / trades.length).toFixed(2)),
    maxDrawdown: Number(maxDrawdown.toFixed(2)),
    maxConsecutiveLosses: maxStreak,
    netPnl: Number(netPnl.toFixed(2)),
  };
}

export function computeRisk(
  trades: MartingaleTrade[],
  config: MartingaleConfig,
  maxMtMDrawdownPct: number,
): MartingaleRiskSummary {
  if (!trades.length) {
    return {
      marginMode: config.marginMode ?? 'isolated',
      marginBudget: config.marginBudget,
      leverage: config.leverage,
      maxLayers: config.maxLayers,
      maintenanceMarginRate: config.maintenanceMarginRate,
      peakMarginUsed: 0,
      avgMarginUsed: 0,
      peakMarginRatioPct: 0,
      peakNotional: 0,
      peakAccountExposurePct: 0,
      peakExposurePct: 0,
      liquidations: 0,
      liquidationRatePct: 0,
      stopLosses: 0,
      reversals: 0,
      minLiquidationBufferPct: 0,
      maxFloatingLoss: 0,
      maxFloatingLossPct: 0,
      maxFloatingLossCyclePct: 0,
      maxMtMDrawdownPct: Number(maxMtMDrawdownPct.toFixed(2)),
      worstCycleLoss: 0,
      worstCycleLossPct: 0,
      avgLayers: 0,
      maxLayersReached: 0,
      avgHoldingBars: 0,
      skippedAdds: 0,
      liquidationLoss: 0,
    };
  }
  const liquidations = trades.filter((t) => t.reason === 'liquidation');
  const peakMarginUsed = Math.max(...trades.map((t) => t.marginUsed));
  const peakMarginRatioPct = Math.max(...trades.map((t) => t.peakMarginRatioPct));
  const peakNotional = Math.max(...trades.map((t) => t.peakNotional));
  const maxFloatingLoss = Math.max(...trades.map((t) => t.maxFloatingLoss));
  const maxFloatingLossCyclePct = Math.max(
    ...trades.map((t) => t.maxFloatingLossPct),
  );
  const worstCycleLoss = Math.min(...trades.map((t) => t.pnl));
  const minBuffer = Math.min(...trades.map((t) => t.minLiquidationBufferPct));
  const liqLoss = liquidations.reduce((sum, t) => sum + t.pnl, 0);
  const avgLayers =
    trades.reduce((sum, t) => sum + t.layers, 0) / trades.length;
  const avgHoldingBars =
    trades.reduce((sum, t) => sum + t.barsHeld, 0) / trades.length;
  return {
    marginMode: config.marginMode ?? 'isolated',
    marginBudget: config.marginBudget,
    leverage: config.leverage,
    maxLayers: config.maxLayers,
    maintenanceMarginRate: config.maintenanceMarginRate,
    peakMarginUsed: Number(peakMarginUsed.toFixed(2)),
    avgMarginUsed: Number(
      (trades.reduce((sum, t) => sum + t.marginUsed, 0) / trades.length).toFixed(2),
    ),
    peakMarginRatioPct: Number(peakMarginRatioPct.toFixed(2)),
    peakNotional: Number(peakNotional.toFixed(2)),
    peakAccountExposurePct: Number(
      Math.max(...trades.map((t) => t.peakExposurePct)).toFixed(2),
    ),
    peakExposurePct: Number(
      Math.max(...trades.map((t) => t.peakExposurePct)).toFixed(2),
    ),
    liquidations: liquidations.length,
    liquidationRatePct: Number(((liquidations.length / trades.length) * 100).toFixed(2)),
    stopLosses: trades.filter((t) => t.reason === 'stop').length,
    reversals: trades.filter((t) => t.reason === 'reverse').length,
    minLiquidationBufferPct: Number(Math.max(0, minBuffer).toFixed(2)),
    maxFloatingLoss: Number(maxFloatingLoss.toFixed(2)),
    maxFloatingLossPct: Number(
      ((maxFloatingLoss / MARTINGALE_START_BALANCE) * 100).toFixed(2),
    ),
    maxFloatingLossCyclePct: Number(maxFloatingLossCyclePct.toFixed(2)),
    maxMtMDrawdownPct: Number(maxMtMDrawdownPct.toFixed(2)),
    worstCycleLoss: Number(worstCycleLoss.toFixed(2)),
    worstCycleLossPct: Number(
      ((worstCycleLoss / MARTINGALE_START_BALANCE) * 100).toFixed(2),
    ),
    avgLayers: Number(avgLayers.toFixed(2)),
    maxLayersReached: Math.max(...trades.map((t) => t.layers)),
    avgHoldingBars: Number(avgHoldingBars.toFixed(1)),
    skippedAdds: trades.reduce((sum, t) => sum + t.skippedAdds, 0),
    liquidationLoss: Number(liqLoss.toFixed(2)),
  };
}

export function buildFundingNote(input: {
  coverageFrom: number | null;
  coverageTo: number | null;
  points: number;
  missingPeriods: number;
  windowFrom: number | null;
  windowTo: number | null;
}): string {
  const { coverageFrom, coverageTo, points, missingPeriods, windowFrom, windowTo } = input;
  if (!points) {
    return (
      '未获取到资金费率历史（OKX + Binance 补齐）：所有方案资金费均按 0 计（未扣费，不代表真实免资金费）；' +
      `${missingPeriods ? `已平仓持仓期间共 ${missingPeriods} 个结算点缺数据未计。` : ''}`
    );
  }
  const fmtTime = (ts: number | null) => {
    if (ts === null) return '--';
    const date = new Date(ts);
    if (!Number.isFinite(date.getTime())) return '--';
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(
      date.getDate(),
    )} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  };
  const coverageDays =
    coverageFrom !== null && coverageTo !== null
      ? Math.round(((coverageTo - coverageFrom) / (24 * 60 * 60_000)) * 10) / 10
      : 0;
  return (
    `资金费：所有方案均按 8 小时结算点（UTC 00:00 / 08:00 / 16:00）对当前持仓逐期计费，` +
    `每期 = 当前持仓 BTC 数量 × 结算时价格 × 当期资金费率；多头付正费率、空头收正费率，已计入每轮盈亏。` +
    `资金费率历史（OKX 近期 + Binance U 本位 BTCUSDT 永续补齐 2025-01-01 起）覆盖 ` +
    `${fmtTime(coverageFrom)} → ${fmtTime(coverageTo)}（${points} 个结算点，约 ${coverageDays} 天）；` +
    `本次回测区间 ${fmtTime(windowFrom)} → ${fmtTime(windowTo)} 中覆盖不到的结算点没有编造费率、按 0 未计（未扣费）` +
    `，已平仓持仓期间共缺 ${missingPeriods} 期未计${missingPeriods ? '，成交明细逐笔标注' : ''}。`
  );
}
