/** 三处策略页共用的回测结果类型：与后端 apps/api/src/backtest 一一对应 */

export type ExitMode = 'atr' | 'reverse';
export type TradeSide = 'long' | 'short';
export type TradeReason =
  | 'tp'
  | 'sl'
  | 'timeout'
  | 'reverse'
  | 'liquidation'
  | 'stop'
  | 'trail'
  | 'circuit';
export type MarketRegime = 'range' | 'trend';

export interface RegimeEvidence {
  label: MarketRegime;
  gate?: 'three-vote' | 'band-only';
  adx: number | null;
  adxTrend: boolean;
  bandWidth: number | null;
  bandPct: number | null;
  bandTrend: boolean;
  devAtr: number | null;
  devPct: number | null;
  devTrend: boolean;
  votes: number;
  text: string;
}

export interface SimTrade {
  id: string;
  side: TradeSide;
  entryTs: number;
  entryPrice: number;
  /** 开仓时的盈亏净值（仅展示参考；固定本金模式下不参与仓位计算） */
  equityAtEntry: number;
  /** 开仓名义金额（USDT）= 每笔保证金 × 杠杆 */
  notional: number;
  /** 每笔占用的保证金（USDT） */
  marginUsed: number;
  /** 本笔使用的杠杆倍数 */
  leverage: number;
  /** 开仓时推导的逐仓强平价；1x 口径未启用强平为 null */
  liquidationPrice: number | null;
  /** 开仓 BTC 数量 */
  qty: number;
  exitTs: number;
  exitPrice: number;
  fee: number;
  /** 持有期间累计资金费（正 = 净支付，负 = 净收取）；仅反手模式计费 */
  fundingCost: number;
  /** 已按 OKX 8 小时结算点计费的期数 */
  fundingPeriods: number;
  /** 持有期间落在资金费率历史覆盖之外、缺数据未计费的结算点数 */
  fundingMissingPeriods: number;
  pnl: number;
  /** 这笔成交平仓后的盈亏净值（固定本金 100,000 + 累计已实现盈亏，已扣开 + 平两笔手续费） */
  balanceAfter: number;
  pnlPct: number;
  reason: TradeReason;
  barsHeld: number;
  entryNotes: string[];
  regime: MarketRegime | null;
  market: RegimeEvidence | null;
}

export interface SimFloatingPosition {
  side: TradeSide;
  entryTs: number;
  entryPrice: number;
  /** 开仓时的盈亏净值（仅展示参考） */
  equityAtEntry: number;
  /** 开仓名义金额（USDT）= 每笔保证金 × 杠杆 */
  notional: number;
  /** 每笔占用的保证金（USDT） */
  marginUsed: number;
  /** 本次回测使用的杠杆倍数 */
  leverage: number;
  /** 当前持仓的逐仓强平价；1x 口径未启用强平为 null */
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
  regime?: MarketRegime | null;
  market?: RegimeEvidence | null;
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
  profitFactor: number;
  expectancy: number;
  maxDrawdown: number;
  maxConsecutiveLosses: number;
  netPnl: number;
}

/** 最后一根已收盘 K 线上发生的动作：开仓 / 平仓（反手 = 平旧仓 + 反向开仓两条） */
export interface SimStatusAction {
  type: 'open' | 'close';
  /** 开仓方向，或平掉的仓位方向 */
  side: TradeSide;
  ts: number;
  price: number;
  reason?: TradeReason;
  notes: string[];
}

export interface SimStatusHolding {
  side: TradeSide;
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

export interface SimStatusSignal {
  ts: number;
  price: number;
  side: TradeSide;
  notes: string[];
}

export interface SimStatusClose {
  ts: number;
  price: number;
  side: TradeSide;
  reason: TradeReason;
}

/** 当前状态：来自最后一根已收盘 K 线，与图表标记、成交明细同源 */
export interface SimStatus {
  barTs: number;
  barClose: number;
  position: TradeSide | 'flat';
  holding: SimStatusHolding | null;
  lastBarActions: SimStatusAction[];
  lastBarSignal: { side: TradeSide; notes: string[] } | null;
  lastSignal: SimStatusSignal | null;
  lastClose: SimStatusClose | null;
}

/** 资金费汇总与数据覆盖说明（仅反手模式计费） */
export interface FundingSummary {
  applied: boolean;
  /** 已平仓成交累计资金费净支出（正 = 支付，负 = 收取），已计入净盈亏 */
  totalCost: number;
  totalPaid: number;
  totalReceived: number;
  chargedPeriods: number;
  missingPeriods: number;
  coverageFrom: number | null;
  coverageTo: number | null;
  points: number;
  note: string;
}

export interface SimResult {
  mode: ExitMode;
  label: string;
  note: string;
  stats: SimStats;
  /** 资金费汇总与覆盖缺口说明 */
  funding: FundingSummary;
  balance: number;
  equityValue: number;
  reversals: number;
  /** 本次回测使用的杠杆与仓位口径（马丁格尔有自己的强平模型，可不带） */
  leverage?: number;
  marginUsedPerTrade?: number;
  notionalPerTrade?: number;
  maintenanceMarginRate?: number;
  feePerSide?: number;
  roundTripFee?: number;
  floating: SimFloatingPosition | null;
  /** 当前状态（按最后一根已收盘 K 线） */
  status: SimStatus | null;
  trades: SimTrade[];
  equity: SimEquityPoint[];
}

export type ModeMeta = Record<ExitMode, { label: string; note: string }>;
