import type { ExitMode, ModeMeta, SimResult, SimTrade } from './backtest';

export type StrategyId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
export type Side = 'long' | 'short';

export interface Hit {
  key: string;
  label: string;
  family: '趋势' | '动量' | '波动' | '量能';
}

export interface Signal {
  id: string;
  strategy: StrategyId;
  side: Side;
  barTs: number;
  price: number;
  score: number;
  total: number;
  hits: Hit[];
  atr: number;
  stopLoss: number;
  takeProfit: number;
  createdAt: number;
  historical: boolean;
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
  profitFactor: number;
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
  /** 适用市况：range 只在震荡市开仓，trend 只在趋势市开仓，both 不限 */
  regime: 'range' | 'trend' | 'both';
  /** ATR 口径：止损 / 止盈 / 超时的具体口径 */
  exits: string[];
  /** 反手口径：无止损无止盈，反向信号即反手 */
  exitsReverse: string[];
  risk: {
    riskPerTrade: number;
    stopAtr: number;
    takeAtr: number;
    maxBars: number;
  };
}

export interface SignalsOverview {
  source: string;
  timeframe: '15m';
  barTs: number | null;
  strategies: StrategyMeta[];
  signals: Signal[];
  paper: Record<StrategyId, PaperState>;
  replayBars: number;
  updatedAt: number;
}

export type BacktestTrade = SimTrade;

export interface TrendExitVariant {
  key: string;
  stopMode: 'atr' | 'none';
  takeProfitPct: number;
  label: string;
  note: string;
  result: SimResult;
}

export interface BacktestStrategyResult {
  id: StrategyId;
  /** 同一份逐根信号，按两种离场口径各回放一遍 */
  modes: Record<ExitMode, SimResult>;
  /** 仅趋势策略 B / C / E：止损（ATR / 无）× 固定止盈（1% / 2% / 3% / 5%）组合 */
  exitVariants?: TrendExitVariant[];
}

export interface BacktestResult {
  days: number;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  /** 本次回测使用的最后一根已收盘 K 线时间 */
  barTs: number;
  generatedAt: number;
  modes: ModeMeta;
  /** 成交明细「市场」列的判定口径 */
  regimeNote: string;
  /** 按市况挑策略的过拟合提示 */
  regimeOverfitNote: string;
  strategies: Record<StrategyId, BacktestStrategyResult>;
}
