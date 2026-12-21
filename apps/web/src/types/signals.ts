export type StrategyId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';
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
  /** 平仓依据：止损 / 止盈 / 超时的具体口径 */
  exits: string[];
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

export interface BacktestTrade {
  id: string;
  side: Side;
  entryTs: number;
  entryPrice: number;
  exitTs: number;
  exitPrice: number;
  pnl: number;
  reason: CloseReason;
  barsHeld: number;
}

export interface BacktestStrategyResult {
  stats: PaperStats;
  balance: number;
  trades: BacktestTrade[];
}

export interface BacktestResult {
  days: number;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  generatedAt: number;
  strategies: Record<StrategyId, BacktestStrategyResult>;
}
