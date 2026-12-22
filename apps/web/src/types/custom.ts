import type {
  ExitMode,
  FundingSummary,
  ModeMeta,
  RegimeEvidence,
  SimEquityPoint,
  SimResult,
  SimStats,
  SimStatus,
  SimTrade,
  TradeReason,
} from './backtest';

export type { ExitMode, FundingSummary, ModeMeta, SimResult, SimTrade };

export type KdjSide = 'long' | 'short';
export type KdjAlignment = 'strict' | 'loose' | 'wide';

export type KdjTrade = SimTrade;

export interface KdjVariant {
  id: string;
  alignment: KdjAlignment;
  alignmentLabel: string;
  mode: ExitMode;
  label: string;
  note: string;
  /** 该「共振口径 × 离场口径」的全周期单段成绩 */
  result: SimResult;
  /** 笔数是否达到 30 笔的统计门槛 */
  enough: boolean;
}

export interface KdjResonanceResult {
  days: number;
  timeframe: '15m';
  confirmTimeframe: '1h';
  source: string;
  bars: number;
  h1Bars: number;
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
  /** A/B/C 同一段历史里挑口径的过拟合提示 */
  alignmentOverfitNote: string;
  /** KDJ 属于反转指标，只在震荡市开仓 */
  regime: 'range';
  params: {
    kdj: { n: number; k: number; d: number };
    principal: number;
    notionalPerTrade: number;
    leverage: number;
    feeRate: number;
    minTrades: number;
    atrStop: number;
    atrTake: number;
    atrMaxBars: number;
  };
  rules: string[];
  /** ATR 口径的平仓说明 */
  exits: string[];
  /** 反手口径的平仓说明 */
  exitsReverse: string[];
  variants: KdjVariant[];
  /** 全周期净盈亏为正的变体 id */
  profitable: string[];
  /** 各口径的直白结论 */
  verdict: Record<ExitMode, string>;
}

export type MartingaleSchemeId = 'M1' | 'M2' | 'M3' | 'M4' | 'M4R' | 'M5';
export type MartingaleReason = 'tp' | 'liquidation' | 'stop' | 'reverse';
export type MartingaleSide = 'long' | 'short';
export type MartingaleMarginMode = 'isolated' | 'cross';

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
  /** 各层开仓名义合计 */
  notional: number;
  qty: number;
  exitTs: number;
  exitPrice: number;
  fee: number;
  fundingCost: number;
  fundingPeriods: number;
  fundingMissingPeriods: number;
  pnl: number;
  balanceAfter: number;
  pnlPct: number;
  reason: TradeReason;
  marginMode: MartingaleMarginMode;
  barsHeld: number;
  entryNotes: string[];
  regime: 'range' | 'trend' | null;
  market: RegimeEvidence | null;
  marginUsed: number;
  peakMarginRatioPct: number;
  peakExposurePct: number;
  peakNotional: number;
  layers: number;
  addCount: number;
  leverage: number;
  initialLiquidationPrice: number;
  liquidationPrice: number;
  minLiquidationBufferPct: number;
  maxFloatingLoss: number;
  maxFloatingLossPct: number;
  liquidated: boolean;
  skippedAdds: number;
  layerDetails: MartingaleLayer[];
}

export interface MartingaleFloating {
  side: MartingaleSide;
  entryTs: number;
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
  peakMarginUsed: number;
  avgMarginUsed: number;
  peakMarginRatioPct: number;
  peakNotional: number;
  peakAccountExposurePct: number;
  peakExposurePct: number;
  liquidations: number;
  liquidationRatePct: number;
  stopLosses: number;
  reversals: number;
  minLiquidationBufferPct: number;
  maxFloatingLoss: number;
  maxFloatingLossPct: number;
  maxFloatingLossCyclePct: number;
  maxMtMDrawdownPct: number;
  worstCycleLoss: number;
  worstCycleLossPct: number;
  avgLayers: number;
  maxLayersReached: number;
  avgHoldingBars: number;
  skippedAdds: number;
  liquidationLoss: number;
}

export interface MartingaleResult {
  mode: ExitMode;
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
}

export interface MartingaleScheme {
  id: MartingaleSchemeId;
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
    spacingType: 'fixed' | 'atr' | 'grid';
    spacingPct: number | null;
    atrMultiple: number | null;
    takeProfitPct: number;
    stopLossPct: number | null;
    trendFilter: boolean;
    reversalOnTrend: boolean;
    pyramiding: boolean;
    feeRate: number;
    maintenanceMarginRate: number;
  };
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
  modes: ModeMeta;
  regimeNote: string;
  research: {
    title: string;
    summary: string;
    variants: string[];
  };
  riskModel: {
    title: string;
    assumptions: string[];
    liquidationFormula: { long: string; short: string };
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
    emaFast: number;
    emaSlow: number;
    warmupBars: number;
    fundingInterval: string;
  };
  funding: {
    points: number;
    from: number | null;
    to: number | null;
    note: string;
  };
  schemes: MartingaleScheme[];
}

export interface FearGreedCandidate {
  id: string;
  low: number;
  high: number;
  thresholdLabel: string;
  label: string;
  note: string;
  /** 同一份逐根信号按 ATR / 反手两种离场口径各回放一遍 */
  modes: Record<ExitMode, SimResult>;
}

export interface FearGreedCoverage {
  source: string;
  points: number;
  from: number | null;
  to: number | null;
  interval: string;
  note: string;
}

export interface FearGreedStrategyResult {
  days: number;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  barTs: number;
  generatedAt: number;
  modes: ModeMeta;
  /** 成交明细「市场」列的判定口径 */
  regimeNote: string;
  regimeOverfitNote: string;
  /** 候选阈值横向挑选的过拟合提示 */
  overfitNote: string;
  fearGreed: FearGreedCoverage;
  params: {
    principal: number;
    notionalPerTrade: number;
    leverage: number;
    feeRate: number;
    minTrades: number;
    atrStop: number;
    atrTake: number;
    atrMaxBars: number;
  };
  rules: string[];
  exits: string[];
  exitsReverse: string[];
  candidates: FearGreedCandidate[];
  /** 每个离场口径下自动选出的候选 id */
  best: Record<ExitMode, string | null>;
  /** 自动选出的候选是否达到 30 笔统计门槛 */
  selectionEnough: Record<ExitMode, boolean>;
  /** 选择说明，包含样本量与门槛说明 */
  selectionNote: Record<ExitMode, string>;
}
