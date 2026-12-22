import type { Candle } from '../market/types';
import type { RegimeApplicability } from '../backtest/regime';

export type StrategyId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
export type Side = 'long' | 'short';
export type IndicatorFamily = '趋势' | '动量' | '波动' | '量能';

export interface Hit {
  key: string;
  label: string;
  family: IndicatorFamily;
}

export interface Signal {
  id: string;
  strategy: StrategyId;
  side: Side;
  /** 触发信号的那根已收盘 K 线时间 */
  barTs: number;
  /** 触发时的收盘价 */
  price: number;
  score: number;
  /** 参与投票的指标总数 */
  total: number;
  hits: Hit[];
  atr: number;
  stopLoss: number;
  takeProfit: number;
  createdAt: number;
  /** 启动时回放历史的数据，不是实时产生 */
  historical: boolean;
}

export interface StrategyOutput {
  side: Side;
  score: number;
  total: number;
  hits: Hit[];
  atr: number;
  stopLoss: number;
  takeProfit: number;
}

export interface Position {
  id: string;
  strategy: StrategyId;
  side: Side;
  signalId: string;
  entryTs: number;
  entryPrice: number;
  qty: number;
  stopLoss: number;
  takeProfit: number;
  barsHeld: number;
}

export type CloseReason = 'tp' | 'sl' | 'timeout';

export interface Trade {
  id: string;
  strategy: StrategyId;
  side: Side;
  entryTs: number;
  entryPrice: number;
  exitTs: number;
  exitPrice: number;
  qty: number;
  fee: number;
  pnl: number;
  pnlPct: number;
  reason: CloseReason;
  barsHeld: number;
}

export interface PaperStats {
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

export interface PaperState {
  strategy: StrategyId;
  startBalance: number;
  balance: number;
  equity: number;
  position: Position | null;
  trades: Trade[];
  stats: PaperStats;
  updatedAt: number;
}

export interface StrategyMeta {
  id: StrategyId;
  label: string;
  timeframe: '15m';
  description: string;
  rules: string[];
  /** 适用市况：range / trend / both，不匹配的市况直接不开仓 */
  regime: RegimeApplicability;
  /** ATR 口径：止损 / 止盈 / 超时的具体说明 */
  exits: string[];
  /** 反手口径：无止损止盈，反向信号即平旧仓并反向开仓 */
  exitsReverse: string[];
  /** 风控参数，展示用 */
  risk: { riskPerTrade: number; stopAtr: number; takeAtr: number; maxBars: number };
}

export interface SignalsOverview {
  source: string;
  timeframe: '15m';
  barTs: number | null;
  strategies: StrategyMeta[];
  signals: Signal[];
  paper: Record<StrategyId, PaperState>;
  /** 首次回放的历史 K 线数量 */
  replayBars: number;
  updatedAt: number;
}

export type SignalStreamEvent =
  | { type: 'signal'; data: Signal }
  | { type: 'paper'; data: PaperState };

export interface CandleWithClose extends Candle {
  closed: boolean;
}
