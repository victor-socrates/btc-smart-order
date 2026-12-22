/** 三处策略页共用的回测结果类型：与后端 apps/api/src/backtest 一一对应 */

export type ExitMode = 'atr' | 'reverse';
export type TradeSide = 'long' | 'short';
export type TradeReason = 'tp' | 'sl' | 'timeout' | 'reverse';
export type MarketRegime = 'range' | 'trend';

export interface RegimeEvidence {
  label: MarketRegime;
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
  /** 开仓名义金额（USDT），固定本金模式下每笔固定 10,000 */
  notional: number;
  /** 开仓 BTC 数量 */
  qty: number;
  exitTs: number;
  exitPrice: number;
  fee: number;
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
  /** 开仓名义金额（USDT），固定本金模式下每笔固定 10,000 */
  notional: number;
  /** 开仓 BTC 数量 */
  qty: number;
  lastPrice: number;
  bars: number;
  pnl: number;
  pnlPct: number;
  entryNotes: string[];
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

export interface SimResult {
  mode: ExitMode;
  label: string;
  note: string;
  stats: SimStats;
  balance: number;
  equityValue: number;
  reversals: number;
  floating: SimFloatingPosition | null;
  /** 当前状态（按最后一根已收盘 K 线） */
  status: SimStatus | null;
  trades: SimTrade[];
  equity: SimEquityPoint[];
}

export type ModeMeta = Record<ExitMode, { label: string; note: string }>;
