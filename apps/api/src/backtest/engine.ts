import type { Candle } from '../market/types';
import type { MarketRegime, RegimeEvidence } from './regime';

/**
 * 策略页（A–F、情绪 S1–S4/综合、KDJ 双周期拐点共振、恐惧指数极值确认）共用的回测引擎。
 * 同一份逐根信号分别按两种离场口径回放，保证统计口径完全一致：
 * - atr：ATR 止损 + ATR 止盈 + 持有上限超时
 * - reverse：无止损无止盈无超时，反向信号即平旧仓并立刻反手开仓
 */

export type ExitMode = 'atr' | 'reverse';
/** 保证金模式：逐仓（单笔保证金独立，亏损以该笔保证金为限）或全仓（账户权益共同担保） */
export type MarginMode = 'isolated' | 'cross';
/** 反手模式下的固定止损：按开仓价百分比，或按开仓那根的 ATR(14) × 倍数 */
export type ReverseStopLoss =
  | { type: 'pct'; value: number }
  | { type: 'atr'; multiple: number };
export type Side = 'long' | 'short';
export type TradeReason =
  | 'tp'
  | 'sl'
  | 'timeout'
  | 'reverse'
  | 'liquidation'
  | 'stop'
  | 'trail'
  | 'circuit';

/** 固定本金 10 万 USDT（不按盈亏复利，仓位不随账户盈亏放大缩小） */
export const START_BALANCE = 100_000;
/** 每笔开仓名义固定 1 万 USDT */
export const NOTIONAL_PER_TRADE = 10_000;
/** 默认 1 倍杠杆（不额外乘杠杆倍数）；KDJ 双周期拐点共振可单独传入 1x / 3x / 5x / 8x / 10x */
export const LEVERAGE = 1;
/** 逐仓维持保证金率：用于推导强平价（与马丁格尔同一口径） */
export const MAINTENANCE_MARGIN_RATE = 0.005;
/** 手续费按开仓名义的 taker 0.05% 单边收取，开仓 + 平仓各一次 */
export const FEE_RATE = 0.0005;
export const FEE_PER_SIDE = NOTIONAL_PER_TRADE * FEE_RATE;
export const ROUND_TRIP_FEE = FEE_PER_SIDE * 2;

/**
 * 逐仓强平价：亏到初始保证金扣掉维持保证金时触发（忽略强平手续费、滑点与阶梯维持保证金）。
 * 开仓名义 = 保证金 × 杠杆，因此强平价与保证金绝对值无关，只取决于杠杆与维持保证金率。
 */
export function isolatedLiquidationPrice(
  side: Side,
  entryPrice: number,
  leverage: number,
  maintenanceMarginRate: number = MAINTENANCE_MARGIN_RATE,
): number {
  if (!(entryPrice > 0) || !(leverage > 0)) return 0;
  if (side === 'long') {
    return (
      (entryPrice * (1 - 1 / leverage)) / (1 - maintenanceMarginRate)
    );
  }
  return (
    (entryPrice * (1 + 1 / leverage)) / (1 + maintenanceMarginRate)
  );
}

/**
 * 全仓强平价：账户权益（已实现净值 + 未实现盈亏 − 已计资金费）跌到持仓维持保证金时触发。
 * 对多头：balance + qty×(P − avg) − fundingCost = qty×P×MMR → P = (qty×avg − balance + fundingCost) / [qty×(1 − MMR)]
 * 对空头：balance + qty×(avg − P) − fundingCost = qty×P×MMR → P = (balance + qty×avg − fundingCost) / [qty×(1 + MMR)]
 * 多头解出 ≤0 时价格跌到 0 也触发不了强平，返回 0；未计平仓手续费、滑点与阶梯维持保证金。
 */
export function crossLiquidationPrice(
  side: Side,
  avgPrice: number,
  qty: number,
  walletBalance: number,
  fundingCost: number,
  maintenanceMarginRate: number = MAINTENANCE_MARGIN_RATE,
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
/** 永续合约资金费结算周期：每 8 小时一次（UTC 00:00 / 08:00 / 16:00） */
export const FUNDING_INTERVAL_MS = 8 * 60 * 60_000;
const BAR_MS = 15 * 60_000;

/** 资金费率结算点：ts 为结算时间（毫秒），rate 为当期实际资金费率（OKX + Binance 补齐） */
export interface FundingRatePoint {
  ts: number;
  rate: number;
}

/** 仓位与费用口径说明：三处策略页的规则区直接复用同一段文字 */
export const LEVERAGE_RULE =
  '本金与杠杆：固定本金 100,000 USDT，每笔开仓名义固定 10,000 USDT，1 倍杠杆（不加杠杆倍数）；不按盈亏复利，仓位不随账户盈亏放大或缩小';
export const FEE_RULE =
  '手续费：开仓、平仓各按 10,000 USDT 名义 × 0.05% = 5 USDT 收取，单笔往返合计 10 USDT；反手时平旧仓与开新仓分别计费';
export const ATR_POSITION_RULE =
  '每笔开仓名义固定 10,000 USDT，BTC 数量 = 10,000 USDT ÷ 开仓价；与止损距离、当时盈亏净值无关';
export const REVERSE_POSITION_RULE =
  '反手口径仓位与 ATR 口径相同：每笔开仓名义固定 10,000 USDT，BTC 数量 = 10,000 USDT ÷ 开仓价';
export const PNL_RULE =
  '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费 10 USDT；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另计浮动';
export const FUNDING_RULE =
  '资金费（仅反手模式）：按 8 小时结算点逐期扣减，每期 = 10,000 USDT 名义 × 当期资金费率；多头付正费率（费率为正扣费、为负收费），空头收正费率（费率为正收费、为负扣费），计入单笔盈亏。费率历史从 2025-01-01 起：近期来自 OKX BTC-USDT-SWAP，更早区间由 Binance U 本位 BTCUSDT 永续补齐（两段均 8 小时结算）；仍覆盖不到的结算点不编造费率、按 0 计（未扣费），并在结果与成交明细里逐笔标注缺口';
export const REVERSE_PNL_RULE =
  '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费 10 USDT − 资金费；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另计浮动';

/** 逐根信号：离场点位由策略自己给，没给就用 stopAtr / takeAtr 现算 */
export interface SimSignal {
  side: Side;
  stopLoss?: number;
  takeProfit?: number;
  /** ATR 口径下不设止损（只靠止盈与超时离场） */
  noStop?: boolean;
  /** 开仓依据，写进成交明细与 K 线 hover 卡片 */
  notes: string[];
}

export interface SimTrade {
  id: string;
  side: Side;
  entryTs: number;
  entryPrice: number;
  /** 开仓时的已实现净值（余额），用来核算开仓名义 */
  equityAtEntry: number;
  /** 开仓名义金额（USDT）= BTC 数量 × 开仓价 = 每笔保证金 × 杠杆 */
  notional: number;
  /** 每笔占用的保证金（USDT）= 开仓名义 ÷ 杠杆 */
  marginUsed: number;
  /** 本笔使用的杠杆倍数 */
  leverage: number;
  /** 开仓时按逐仓维持保证金率推导的强平价；1x 口径未启用强平，为 null */
  liquidationPrice: number | null;
  /** 开仓 BTC 数量 */
  qty: number;
  exitTs: number;
  exitPrice: number;
  fee: number;
  /** 持有期间累计资金费（正 = 净支付，负 = 净收取）；仅反手模式计费，ATR 口径恒为 0 */
  fundingCost: number;
  /** 已按 OKX 8 小时结算点计费的期数 */
  fundingPeriods: number;
  /** 持有期间落在资金费率历史覆盖之外、缺数据未计费的结算点数 */
  fundingMissingPeriods: number;
  pnl: number;
  /** 这笔成交平仓后的净资金（含开仓 + 平仓两笔手续费） */
  balanceAfter: number;
  pnlPct: number;
  reason: TradeReason;
  barsHeld: number;
  entryNotes: string[];
  /** 开仓那根 K 线的市场状态（仅 BOLL 带宽分位判定趋势市 / 震荡市） */
  regime: MarketRegime | null;
  /** 判定依据，鼠标悬停时展示 */
  market: RegimeEvidence | null;
}

/** 数据末尾仍未平的仓位：只按最后收盘价估值，不算进已平仓统计 */
export interface SimFloatingPosition {
  side: Side;
  entryTs: number;
  entryPrice: number;
  /** 开仓时的已实现净值（余额） */
  equityAtEntry: number;
  /** 开仓名义金额（USDT）= BTC 数量 × 开仓价 = 每笔保证金 × 杠杆 */
  notional: number;
  /** 每笔占用的保证金（USDT） */
  marginUsed: number;
  /** 本次回测使用的杠杆倍数 */
  leverage: number;
  /** 当前持仓的逐仓强平价；1x 口径未启用强平，为 null */
  liquidationPrice: number | null;
  /** 开仓 BTC 数量 */
  qty: number;
  lastPrice: number;
  bars: number;
  /** 截至最后一根已收盘 K 线累计资金费（正 = 净支付，负 = 净收取） */
  fundingCost: number;
  fundingPeriods: number;
  fundingMissingPeriods: number;
  pnl: number;
  pnlPct: number;
  entryNotes: string[];
  /** 开仓那根 K 线的市场状态（震荡市 / 趋势市） */
  regime: MarketRegime | null;
  market: RegimeEvidence | null;
}

/** 最后一根已收盘 K 线上发生的动作：开仓 / 平仓（反手 = 平旧仓 + 反向开仓两条） */
export interface SimStatusAction {
  type: 'open' | 'close';
  /** 开仓方向，或平掉的仓位方向 */
  side: Side;
  ts: number;
  price: number;
  /** 平仓原因，开仓为空 */
  reason?: TradeReason;
  notes: string[];
}

/** 当前仍持有的仓位（按最后一根已收盘 K 线收盘价估值） */
export interface SimStatusHolding {
  side: Side;
  entryTs: number;
  entryPrice: number;
  qty: number;
  bars: number;
  stopLoss: number;
  takeProfit: number;
  marginUsed?: number;
  leverage?: number;
  liquidationPrice?: number | null;
  notional?: number;
  fundingCost?: number;
  fundingPeriods?: number;
  fundingMissingPeriods?: number;
  pnl: number;
  pnlPct: number;
  notes: string[];
}

/** 最近一次实际开仓的信号（时刻 + 价格） */
export interface SimStatusSignal {
  ts: number;
  price: number;
  side: Side;
  notes: string[];
}

/** 最近一次平仓动作 */
export interface SimStatusClose {
  ts: number;
  price: number;
  side: Side;
  reason: TradeReason;
}

/**
 * 策略当前状态：全部来自逐根回放的最后一根已收盘 K 线，
 * 与 K 线上的成交标记、成交明细最后一行使用同一份数据，保证三处口径一致。
 */
export interface SimStatus {
  /** 最后一根已收盘 K 线的时间与收盘价 */
  barTs: number;
  barClose: number;
  /** 处理完最后一根已收盘 K 线后的仓位方向 */
  position: Side | 'flat';
  holding: SimStatusHolding | null;
  /** 最后一根已收盘 K 线触发的动作（可能同时有平仓 + 开仓 = 反手） */
  lastBarActions: SimStatusAction[];
  /** 最后一根已收盘 K 线是否出现原始开仓信号（已有持仓时可能被忽略） */
  lastBarSignal: { side: Side; notes: string[] } | null;
  /** 最近一次实际开仓的信号（时刻 + 价格） */
  lastSignal: SimStatusSignal | null;
  /** 最近一次平仓动作（时刻 + 价格 + 原因） */
  lastClose: SimStatusClose | null;
}

export interface SimEquityPoint {
  ts: number;
  balance: number;
}

export interface SimStats {
  count: number;
  wins: number;
  losses: number;
  winRate: number;
  /** 总盈利 / 总亏损 */
  profitFactor: number;
  /** 每笔平均盈亏（USDT） */
  expectancy: number;
  maxDrawdown: number;
  maxConsecutiveLosses: number;
  netPnl: number;
}

/** 资金费汇总与数据覆盖说明（仅反手模式计费） */
export interface FundingSummary {
  /** 是否逐期扣资金费：仅反手模式为 true */
  applied: boolean;
  /** 已平仓成交累计资金费净支出（正 = 支付，负 = 收取），已计入净盈亏 */
  totalCost: number;
  /** 累计支付的资金费（仅支出部分） */
  totalPaid: number;
  /** 累计收取的资金费（仅收入部分） */
  totalReceived: number;
  /** 已平仓成交已计费结算点数 */
  chargedPeriods: number;
  /** 已平仓成交持有期间缺数据、按 0 未计的结算点数 */
  missingPeriods: number;
  /** 资金费率历史覆盖区间（OKX 近期 + Binance 补齐 2025-01-01 起） */
  coverageFrom: number | null;
  coverageTo: number | null;
  /** 资金费率历史结算点数量 */
  points: number;
  /** 口径与覆盖缺口说明 */
  note: string;
}

export interface SimResult {
  mode: ExitMode;
  label: string;
  note: string;
  stats: SimStats;
  /** 资金费汇总与覆盖缺口说明 */
  funding: FundingSummary;
  /** 已平仓净值（不含浮动持仓） */
  balance: number;
  /** 已平仓净值 + 浮动盈亏 */
  equityValue: number;
  /** 反手次数：平旧仓 + 反向开仓记一次，ATR 口径恒为 0 */
  reversals: number;
  /** 本次回测使用的杠杆与仓位口径 */
  leverage: number;
  marginUsedPerTrade: number;
  notionalPerTrade: number;
  maintenanceMarginRate: number;
  feePerSide: number;
  roundTripFee: number;
  floating: SimFloatingPosition | null;
  /** 当前状态（按最后一根已收盘 K 线） */
  status: SimStatus | null;
  trades: SimTrade[];
  equity: SimEquityPoint[];
}

interface OpenPosition {
  side: Side;
  entryTs: number;
  entryIndex: number;
  entryPrice: number;
  /** 开仓时的已实现净值（余额），开仓时记录 */
  equityAtEntry: number;
  qty: number;
  stopLoss: number;
  takeProfit: number;
  liquidationPrice: number;
  barsHeld: number;
  notes: string[];
}

export const MODE_META: Record<ExitMode, { label: string; note: string }> = {
  atr: {
    label: 'ATR 止损止盈',
    note: 'ATR 止损 + ATR 止盈 + 持有上限超时，同一根同时触发按最坏情况先结算止损',
  },
  reverse: {
    label: '反手模式',
    note: '默认无止损无止盈无超时，反向信号即平旧仓并同时反向开仓（策略自带区间止损 / 对侧目标时同时执行），手续费按「平 + 开」两笔计；按 OKX 8 小时结算点逐期扣资金费（多头付正费率、空头收正费率）',
  },
};

/**
 * 按给定口径回放一整段 K 线。
 * signalAt 只在每根 K 线收盘后被调用，拿到的都是当时及之前的数据。
 */
export function runSimulation(input: {
  idPrefix: string;
  candles: Candle[];
  startIndex: number;
  mode: ExitMode;
  /** 与 candles 等长的市场状态，用于标注每笔开仓时的行情 */
  regimes: (RegimeEvidence | null)[];
  /** 与 candles 等长的 ATR(14)，信号没给离场点位时按倍数现算 */
  atr: number[];
  /** ATR 口径的持有上限（根） */
  maxBars?: number;
  /** 信号没给离场价时，按这两个 ATR 倍数现算 */
  stopAtr?: number;
  takeAtr?: number;
  /** 杠杆倍数：默认 1x（不启用强平）；传入 >1 时每笔保证金固定 1 万、名义 = 1 万 × 杠杆并检查逐仓强平 */
  leverage?: number;
  /** 逐仓维持保证金率，默认 0.5% */
  maintenanceMarginRate?: number;
  /** 保证金模式：isolated 逐仓（默认，按开仓价推导固定强平价）或 cross 全仓（账户权益共同担保，逐根按净值和已计资金费重算强平价） */
  marginMode?: MarginMode;
  /** 反手模式固定止损（仅 mode='reverse' 生效）：按开仓价百分比或开仓那根的 ATR(14) 倍数；未设置则沿用无止损反手 */
  stopLoss?: ReverseStopLoss;
  /** 反手模式是否采用信号自带的止损 / 止盈价（目前仅策略 A 的区间边界目标开启；未提供时仍走原无止损无目标口径） */
  useSignalExit?: boolean;
  /** 补齐后的资金费率历史结算点（仅反手模式用于逐期扣费；缺失的时间段按 0 未计并标注） */
  funding?: FundingRatePoint[];
  signalAt: (index: number) => SimSignal | null;
}): SimResult {
  const {
    idPrefix,
    candles,
    startIndex,
    mode,
    regimes,
    atr,
    maxBars = 24,
    stopAtr = 1.5,
    takeAtr = 3,
    leverage = LEVERAGE,
    maintenanceMarginRate = MAINTENANCE_MARGIN_RATE,
    marginMode = 'isolated',
    stopLoss,
    useSignalExit = false,
    funding = [],
    signalAt,
  } = input;

  const effectiveLeverage =
    Number.isFinite(leverage) && leverage > 0 ? leverage : LEVERAGE;
  /** 每笔保证金固定 10,000 USDT，开仓名义 = 保证金 × 杠杆 */
  const marginPerTrade = NOTIONAL_PER_TRADE;
  const notional = marginPerTrade * effectiveLeverage;
  const feePerSide = notional * FEE_RATE;
  const roundTripFee = feePerSide * 2;
  const liquidationEnabled = effectiveLeverage > 1;
  const isCross = marginMode === 'cross';
  /** 反手模式的固定止损价；返回 0 表示该笔不启用止损（参数无效或 ATR 不可用） */
  const reverseStopPrice = (
    side: Side,
    entryPrice: number,
    entryIndex: number,
  ): number => {
    if (mode !== 'reverse' || !stopLoss) return 0;
    if (stopLoss.type === 'pct') {
      if (!(stopLoss.value > 0) || !(stopLoss.value < 1)) return 0;
      return side === 'long'
        ? entryPrice * (1 - stopLoss.value)
        : entryPrice * (1 + stopLoss.value);
    }
    const atrValue = atr[entryIndex];
    if (
      !(stopLoss.multiple > 0) ||
      !Number.isFinite(atrValue) ||
      !(atrValue > 0)
    ) {
      return 0;
    }
    return side === 'long'
      ? entryPrice - stopLoss.multiple * atrValue
      : entryPrice + stopLoss.multiple * atrValue;
  };

  const start = Math.max(0, Math.min(startIndex, candles.length - 1));
  const trades: SimTrade[] = [];
  const equity: SimEquityPoint[] = [
    { ts: candles[start]?.timestamp ?? 0, balance: START_BALANCE },
  ];

  let balance = START_BALANCE;
  let position: OpenPosition | null = null;
  let reversals = 0;

  // 资金费只在反手模式逐期扣减：结算点按 UTC 每 8 小时对齐（00:00 / 08:00 / 16:00）
  const fundingApplied = mode === 'reverse';
  const fundingByBucket = new Map<number, number>();
  let coverageFrom: number | null = null;
  let coverageTo: number | null = null;
  if (fundingApplied) {
    funding.forEach((point) => {
      if (!Number.isFinite(point.ts) || !Number.isFinite(point.rate)) return;
      fundingByBucket.set(Math.floor(point.ts / FUNDING_INTERVAL_MS), point.rate);
      if (coverageFrom === null || point.ts < coverageFrom) coverageFrom = point.ts;
      if (coverageTo === null || point.ts > coverageTo) coverageTo = point.ts;
    });
  }
  let totalFundingCost = 0;
  let totalFundingPaid = 0;
  let totalFundingReceived = 0;
  let totalChargedPeriods = 0;
  let totalMissingPeriods = 0;

  /**
   * 统计 (fromTs, toTs] 区间内的资金费结算点：
   * - 有费率数据：计入成本（多头 × 正费率 = 支付，空头 × 正费率 = 收取）
   * - 缺数据：计数但不扣费（不编造费率）
   */
  const accrueFunding = (side: Side, fromTs: number, toTs: number) => {
    if (!fundingApplied || !(toTs > fromTs)) {
      return { cost: 0, paid: 0, received: 0, periods: 0, missing: 0 };
    }
    const firstBucket = Math.floor(fromTs / FUNDING_INTERVAL_MS) + 1;
    const lastBucket = Math.floor(toTs / FUNDING_INTERVAL_MS);
    const direction = side === 'long' ? 1 : -1;
    let cost = 0;
    let paid = 0;
    let received = 0;
    let periods = 0;
    let missing = 0;
    for (let bucket = firstBucket; bucket <= lastBucket; bucket += 1) {
      const rate = fundingByBucket.get(bucket);
      if (rate === undefined) {
        missing += 1;
        continue;
      }
      const amount = direction * notional * rate;
      cost += amount;
      if (amount >= 0) paid += amount;
      else received += -amount;
      periods += 1;
    }
    return { cost, paid, received, periods, missing };
  };
  const lastIndex = candles.length - 1;
  const lastBar = candles.length ? candles[lastIndex] : null;
  const lastBarActions: SimStatusAction[] = [];
  let lastBarSignal: { side: Side; notes: string[] } | null = null;
  let lastSignal: SimStatusSignal | null = null;
  let lastClose: SimStatusClose | null = null;

  /** 记录实际开仓的动作：最后一根上触发时写进 lastBarActions */
  const recordOpen = (index: number, bar: Candle, signal: SimSignal) => {
    if (index === lastIndex) {
      lastBarActions.push({
        type: 'open',
        side: signal.side,
        ts: bar.timestamp,
        price: bar.close,
        notes: signal.notes,
      });
    }
    lastSignal = {
      ts: bar.timestamp,
      price: bar.close,
      side: signal.side,
      notes: signal.notes,
    };
  };

  for (let i = start; i < candles.length; i += 1) {
    const bar = candles[i];
    let stoppedThisBar = false;

    if (position && mode === 'atr') {
      position.barsHeld += 1;
      const hitStop =
        position.stopLoss > 0 &&
        (position.side === 'long'
          ? bar.low <= position.stopLoss
          : bar.high >= position.stopLoss);
      const hitTake =
        position.side === 'long'
          ? bar.high >= position.takeProfit
          : bar.low <= position.takeProfit;

      if (hitStop) {
        balance = closePosition(trades, equity, position, position.stopLoss, bar.timestamp, balance, 'sl', i);
        position = null;
      } else if (hitTake) {
        balance = closePosition(trades, equity, position, position.takeProfit, bar.timestamp, balance, 'tp', i);
        position = null;
      } else if (position.barsHeld >= maxBars) {
        balance = closePosition(trades, equity, position, bar.close, bar.timestamp, balance, 'timeout', i);
        position = null;
      }
    }

    // 反手模式的固定止损：先于强平检查；跳空越过止损按开盘价成交，当根不再处理反手信号
    if (position && mode === 'reverse' && position.stopLoss > 0) {
      const stop = position.stopLoss;
      const hitStop =
        position.side === 'long' ? bar.low <= stop : bar.high >= stop;
      if (hitStop) {
        const gapped =
          position.side === 'long' ? bar.open <= stop : bar.open >= stop;
        balance = closePosition(
          trades,
          equity,
          position,
          gapped ? bar.open : stop,
          bar.timestamp,
          balance,
          'sl',
          i,
        );
        position = null;
        stoppedThisBar = true;
      }
    }

    // 反手模式的策略级止盈（仅 useSignalExit 且信号自带 takeProfit 时生效）：
    // 到达策略止盈目标先按目标价平仓，当根若再有反向确认信号可在收盘反手
    if (position && mode === 'reverse' && useSignalExit && position.takeProfit > 0) {
      const hitTake =
        position.side === 'long'
          ? bar.high >= position.takeProfit
          : bar.low <= position.takeProfit;
      if (hitTake) {
        balance = closePosition(
          trades,
          equity,
          position,
          position.takeProfit,
          bar.timestamp,
          balance,
          'tp',
          i,
        );
        position = null;
      }
    }

    // 强平：高杠杆下价格触及强平价先于任何主动离场；1x 口径不启用
    if (position && liquidationEnabled) {
      if (isCross) {
        // 全仓：按当前已实现净值、未实现盈亏与截至本根的已计资金费逐根重算强平价
        const accrued = accrueFunding(position.side, position.entryTs, bar.timestamp);
        const crossLiquidation = crossLiquidationPrice(
          position.side,
          position.entryPrice,
          position.qty,
          balance,
          accrued.cost,
          maintenanceMarginRate,
        );
        position.liquidationPrice = crossLiquidation;
        const hitCrossLiquidation =
          crossLiquidation > 0 &&
          (position.side === 'long'
            ? bar.low <= crossLiquidation
            : bar.high >= crossLiquidation);
        if (hitCrossLiquidation) {
          // 开盘价已跳空越过强平价时按开盘价成交，否则按强平价成交
          const gapped =
            position.side === 'long'
              ? bar.open <= crossLiquidation
              : bar.open >= crossLiquidation;
          balance = closePosition(
            trades,
            equity,
            position,
            gapped ? bar.open : crossLiquidation,
            bar.timestamp,
            balance,
            'liquidation',
            i,
          );
          position = null;
        }
      } else {
        const hitLiquidation =
          position.side === 'long'
            ? bar.low <= position.liquidationPrice
            : bar.high >= position.liquidationPrice;
        if (hitLiquidation) {
          balance = closePosition(
            trades,
            equity,
            position,
            position.liquidationPrice,
            bar.timestamp,
            balance,
            'liquidation',
            i,
          );
          position = null;
        }
      }
    }

    if (stoppedThisBar) continue;
    const signal = signalAt(i);
    if (i === lastIndex && signal) {
      lastBarSignal = { side: signal.side, notes: signal.notes };
    }
    if (!signal) continue;

    if (mode === 'reverse') {
      // 同向信号只算一次已消化，不加减仓
      if (position && position.side === signal.side) continue;
      if (position) {
        balance = closePosition(trades, equity, position, bar.close, bar.timestamp, balance, 'reverse', i);
        reversals += 1;
        position = null;
      }
      const qty = notional / bar.close;
      if (!(qty > 0) || !Number.isFinite(qty)) continue;
      const roundedQty = Number(qty.toFixed(8));
      position = {
        side: signal.side,
        entryTs: bar.timestamp,
        entryIndex: i,
        entryPrice: bar.close,
        equityAtEntry: balance,
        qty: roundedQty,
        stopLoss:
          (useSignalExit ? signal.stopLoss : undefined) ??
          reverseStopPrice(signal.side, bar.close, i),
        takeProfit: useSignalExit ? (signal.takeProfit ?? 0) : 0,
        liquidationPrice: liquidationEnabled
          ? isCross
            ? crossLiquidationPrice(
                signal.side,
                bar.close,
                roundedQty,
                balance,
                0,
                maintenanceMarginRate,
              )
            : isolatedLiquidationPrice(
                signal.side,
                bar.close,
                effectiveLeverage,
                maintenanceMarginRate,
              )
          : 0,
        barsHeld: 0,
        notes: signal.notes,
      };
      recordOpen(i, bar, signal);
      continue;
    }

    if (position) continue;

    const entry = bar.close;
    const atrValue = atr[i];
    const noStop = Boolean(signal.noStop);
    const stopLoss = noStop
      ? 0
      : (signal.stopLoss ??
        (signal.side === 'long' ? entry - stopAtr * atrValue : entry + stopAtr * atrValue));
    const takeProfit =
      signal.takeProfit ??
      (signal.side === 'long' ? entry + takeAtr * atrValue : entry - takeAtr * atrValue);
    if (!Number.isFinite(takeProfit)) continue;
    if (noStop) {
      if (signal.side === 'long' ? !(takeProfit > entry) : !(takeProfit < entry)) {
        continue;
      }
    } else {
      if (!Number.isFinite(stopLoss)) continue;
      if (signal.side === 'long' ? !(stopLoss < entry && takeProfit > entry) : !(stopLoss > entry && takeProfit < entry)) {
        continue;
      }
    }

    // 固定本金模式：每笔保证金固定 10,000 USDT，名义 = 保证金 × 杠杆
    const qty = notional / entry;
    if (!(qty > 0) || !Number.isFinite(qty)) continue;
    const roundedQty = Number(qty.toFixed(8));

    position = {
      side: signal.side,
      entryTs: bar.timestamp,
      entryIndex: i,
      entryPrice: entry,
      equityAtEntry: balance,
      qty: roundedQty,
      stopLoss,
      takeProfit,
      liquidationPrice: liquidationEnabled
        ? isCross
          ? crossLiquidationPrice(
              signal.side,
              entry,
              roundedQty,
              balance,
              0,
              maintenanceMarginRate,
            )
          : isolatedLiquidationPrice(
              signal.side,
              entry,
              effectiveLeverage,
              maintenanceMarginRate,
            )
        : 0,
      barsHeld: 0,
      notes: signal.notes,
    };
    recordOpen(i, bar, signal);
  }

  let floating: SimFloatingPosition | null = null;
  let holding: SimStatusHolding | null = null;
  if (position && lastBar) {
    const direction = position.side === 'long' ? 1 : -1;
    // 浮动盈亏按最后收盘价估值，并预估扣除开 + 平两笔手续费与已发生的资金费
    const gross =
      (direction * (lastBar.close - position.entryPrice)) / position.entryPrice * notional;
    const bars = Math.max(0, lastIndex - position.entryIndex);
    const floatingFunding = accrueFunding(position.side, position.entryTs, lastBar.timestamp);
    const pnl = Number((gross - roundTripFee - floatingFunding.cost).toFixed(2));
    const pnlPct = Number(((pnl / notional) * 100).toFixed(2));
    const finalLiquidationPrice = liquidationEnabled
      ? isCross
        ? crossLiquidationPrice(
            position.side,
            position.entryPrice,
            position.qty,
            balance,
            floatingFunding.cost,
            maintenanceMarginRate,
          )
        : position.liquidationPrice
      : null;
    floating = {
      side: position.side,
      entryTs: position.entryTs,
      entryPrice: position.entryPrice,
      equityAtEntry: position.equityAtEntry,
      notional,
      marginUsed: marginPerTrade,
      leverage: effectiveLeverage,
      liquidationPrice: finalLiquidationPrice,
      qty: position.qty,
      lastPrice: lastBar.close,
      bars,
      fundingCost: Number(floatingFunding.cost.toFixed(4)),
      fundingPeriods: floatingFunding.periods,
      fundingMissingPeriods: floatingFunding.missing,
      pnl,
      pnlPct,
      entryNotes: position.notes,
      regime: regimes[position.entryIndex]?.label ?? null,
      market: regimes[position.entryIndex] ?? null,
    };
    holding = {
      side: position.side,
      entryTs: position.entryTs,
      entryPrice: position.entryPrice,
      qty: position.qty,
      bars,
      stopLoss: position.stopLoss,
      takeProfit: position.takeProfit,
      marginUsed: marginPerTrade,
      leverage: effectiveLeverage,
      liquidationPrice: finalLiquidationPrice,
      pnl,
      pnlPct,
      notes: position.notes,
    };
    // 盈亏净值序列只累计已实现盈亏；末尾未平仓位单独记在 floating 里
  }

  const stats = computeStats(trades);
  const total = stats.netPnl;
  const status: SimStatus | null = lastBar
    ? {
        barTs: lastBar.timestamp,
        barClose: lastBar.close,
        position: position?.side ?? 'flat',
        holding,
        lastBarActions,
        lastBarSignal,
        lastSignal,
        lastClose,
      }
    : null;

  const coveragePoints = fundingByBucket.size;
  let fundingNote: string;
  if (!fundingApplied) {
    fundingNote = '仅反手模式按 8 小时结算点逐期扣资金费；ATR 止损止盈口径不计资金费。';
  } else if (!coveragePoints) {
    fundingNote =
      `未获取到资金费率历史（OKX + Binance 补齐）：反手模式资金费无法逐期计算，全部按 0 计（未扣费，不代表真实免资金费）；` +
      `已平仓持仓期间共 ${totalMissingPeriods} 个结算点缺数据未计。`;
  } else {
    const windowFrom = candles[start]?.timestamp ?? null;
    const windowTo = lastBar?.timestamp ?? null;
    const coverageDays =
      Math.round(((coverageTo! - coverageFrom!) / (24 * 60 * 60_000)) * 10) / 10;
    fundingNote =
      `资金费：反手模式按 8 小时结算点逐期扣减（多头付正费率、空头收正费率），` +
      `每期 = ${
        Number.isInteger(notional)
          ? notional.toLocaleString('en-US')
          : notional.toFixed(2)
      } USDT 名义 × 当期费率，已计入单笔盈亏。资金费率历史（OKX 近约 3 个月 + Binance 补齐 2025-01-01 起）覆盖 ` +
      `${formatFundingTime(coverageFrom!)} → ${formatFundingTime(coverageTo!)}（${coveragePoints} 个结算点，约 ${coverageDays} 天）；` +
      `本次回测区间 ${windowFrom !== null ? formatFundingTime(windowFrom) : '--'} → ${
        windowTo !== null ? formatFundingTime(windowTo) : '--'
      } 中覆盖不到的结算点没有编造费率、按 0 计（未扣费），已平仓持仓期间共缺 ${totalMissingPeriods} 期未计${
        totalMissingPeriods ? '，成交明细逐笔标注' : ''
      }。`;
  }

  return {
    mode,
    label: MODE_META[mode].label,
    note: MODE_META[mode].note,
    stats,
    funding: {
      applied: fundingApplied,
      totalCost: Number(totalFundingCost.toFixed(4)),
      totalPaid: Number(totalFundingPaid.toFixed(4)),
      totalReceived: Number(totalFundingReceived.toFixed(4)),
      chargedPeriods: totalChargedPeriods,
      missingPeriods: totalMissingPeriods,
      coverageFrom,
      coverageTo,
      points: coveragePoints,
      note: fundingNote,
    },
    balance: Number((START_BALANCE + total).toFixed(2)),
    equityValue: Number((START_BALANCE + total + (floating?.pnl ?? 0)).toFixed(2)),
    reversals,
    leverage: effectiveLeverage,
    marginUsedPerTrade: marginPerTrade,
    notionalPerTrade: notional,
    maintenanceMarginRate,
    feePerSide: Number(feePerSide.toFixed(4)),
    roundTripFee: Number(roundTripFee.toFixed(4)),
    floating,
    status,
    trades,
    equity,
  };

  function closePosition(
    list: SimTrade[],
    points: SimEquityPoint[],
    open: OpenPosition,
    exitPrice: number,
    exitTs: number,
    current: number,
    reason: TradeReason,
    barIndex: number,
  ): number {
    const direction = open.side === 'long' ? 1 : -1;
    // 单笔盈亏 = 方向 × (平仓价 − 开仓价) / 开仓价 × 开仓名义 − 双边手续费 − 持仓期间资金费
    const gross =
      (direction * (exitPrice - open.entryPrice)) / open.entryPrice * notional;
    const fee = roundTripFee;
    const accrued = accrueFunding(open.side, open.entryTs, exitTs);
    totalFundingCost += accrued.cost;
    totalFundingPaid += accrued.paid;
    totalFundingReceived += accrued.received;
    totalChargedPeriods += accrued.periods;
    totalMissingPeriods += accrued.missing;
    const pnl = gross - fee - accrued.cost;
    const next = Number((current + pnl).toFixed(4));
    const market = regimes[open.entryIndex] ?? null;

    list.push({
      id: `${idPrefix}-${open.entryTs}`,
      side: open.side,
      entryTs: open.entryTs,
      entryPrice: open.entryPrice,
      equityAtEntry: open.equityAtEntry,
      notional,
      marginUsed: marginPerTrade,
      leverage: effectiveLeverage,
      liquidationPrice: liquidationEnabled
        ? open.liquidationPrice
        : null,
      qty: open.qty,
      exitTs,
      exitPrice,
      fee: Number(fee.toFixed(4)),
      fundingCost: Number(accrued.cost.toFixed(4)),
      fundingPeriods: accrued.periods,
      fundingMissingPeriods: accrued.missing,
      pnl: Number(pnl.toFixed(4)),
      balanceAfter: next,
      pnlPct: Number(((pnl / notional) * 100).toFixed(3)),
      reason,
      barsHeld: Math.max(0, Math.round((exitTs - open.entryTs) / BAR_MS)),
      entryNotes: open.notes,
      regime: market?.label ?? null,
      market,
    });
    points.push({ ts: exitTs, balance: next });
    lastClose = { ts: exitTs, price: exitPrice, side: open.side, reason };
    if (barIndex === lastIndex) {
      lastBarActions.push({
        type: 'close',
        side: open.side,
        ts: exitTs,
        price: exitPrice,
        reason,
        notes: open.notes,
      });
    }
    return next;
  }
}

/** 资金费覆盖说明里的时间标签（本地时区，精确到分钟） */
function formatFundingTime(ts: number): string {
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '--';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function computeStats(trades: SimTrade[]): SimStats {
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
    trades.filter((trade) => trade.pnl <= 0).reduce((sum, trade) => sum + trade.pnl, 0),
  );
  const netPnl = trades.reduce((sum, trade) => sum + trade.pnl, 0);

  let peak = START_BALANCE;
  let running = START_BALANCE;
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
