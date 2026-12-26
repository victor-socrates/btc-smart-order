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
export type KdjLeverage = 1 | 3 | 5 | 8 | 10;
/** 保证金模式：逐仓（单笔保证金独立）或全仓（账户本金 100,000 USDT 共同担保） */
export type KdjMarginMode = 'isolated' | 'cross';
export type KdjRiskSchemeId =
  | 'baseline'
  | 'atr20'
  | 'atr25'
  | 'pct5'
  | 'trend'
  | 'trend_atr25';
export type KdjReverseStopLoss =
  | { type: 'pct'; value: number }
  | { type: 'atr'; multiple: number };
export type KdjTrendFilter = 'none' | 'ema200-1h';

export type KdjTrade = SimTrade;

export interface KdjVariant {
  id: string;
  alignment: KdjAlignment;
  alignmentLabel: string;
  label: string;
  note: string;
  /** 该共振口径的全周期单段成绩（仅反手模式） */
  result: SimResult;
  /** 笔数是否达到 30 笔的统计门槛 */
  enough: boolean;
  /** 本口径被强平的笔数 */
  liquidationCount: number;
  /** 强平占已平仓笔数的比例（%） */
  liquidationRatePct: number;
  /** 最差单笔盈亏（负数） */
  maxSingleLoss: number;
  /** 净盈亏 − 前 5 大盈利之和 */
  netExTop5: number;
  /** 前 5 大盈利之和 ÷ 全部盈利之和（%） */
  top5ProfitSharePct: number;
  /** 前 5 大盈利之和 ÷ 净盈亏（%，净盈亏 ≤ 0 时为 0） */
  top5NetSharePct: number;
}

export interface KdjRiskSchemeAlignmentSummary {
  alignment: KdjAlignment;
  alignmentLabel: string;
  count: number;
  winRate: number;
  profitFactor: number;
  netPnl: number;
  maxDrawdown: number;
  maxSingleLoss: number;
  liquidationCount: number;
  netExTop5: number;
  top5ProfitSharePct: number;
  top5NetSharePct: number;
  enough: boolean;
}

export interface KdjRiskSchemeSummary {
  id: KdjRiskSchemeId;
  label: string;
  note: string;
  stopLoss: KdjReverseStopLoss | null;
  trendFilter: KdjTrendFilter;
  byAlignment: KdjRiskSchemeAlignmentSummary[];
}

export interface KdjRiskSummary {
  marginMode: KdjMarginMode;
  leverage: number;
  marginPerTrade: number;
  notionalPerTrade: number;
  maintenanceMarginRate: number;
  feePerSide: number;
  roundTripFee: number;
  /** 逐仓强平价因子；全仓为初始净值 100,000 USDT、零资金费的参考因子 */
  longLiquidationFactor: number;
  shortLiquidationFactor: number;
  longLiquidationMovePct: number;
  shortLiquidationMovePct: number;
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
  /** 本次回测使用的保证金模式 */
  marginMode: KdjMarginMode;
  /** 本次回测使用的风控方案 */
  riskScheme: KdjRiskSchemeId;
  /** 全部风控方案的统计摘要（用于横向对比，不含成交明细） */
  riskSchemes: KdjRiskSchemeSummary[];
  /** 本次回测使用的杠杆 */
  leverage: number;
  leverageOptions: number[];
  defaultLeverage: number;
  /** 成交明细「市场」列的判定口径 */
  regimeNote: string;
  /** 按市况挑策略的过拟合提示 */
  regimeOverfitNote: string;
  /** A/B/C 同一段历史里挑口径的过拟合提示 */
  alignmentOverfitNote: string;
  /** KDJ 不限市况：震荡市与趋势市都照常开仓 */
  regime: 'both';
  /** 当前杠杆下每笔保证金占用与强平价口径 */
  risk: KdjRiskSummary;
  params: {
    kdj: { n: number; k: number; d: number };
    principal: number;
    marginMode: KdjMarginMode;
    riskScheme: KdjRiskSchemeId;
    marginPerTrade: number;
    notionalPerTrade: number;
    leverage: number;
    maintenanceMarginRate: number;
    feeRate: number;
    minTrades: number;
  };
  rules: string[];
  /** 反手口径的平仓说明（唯一离场口径） */
  exitsReverse: string[];
  variants: KdjVariant[];
  /** 全周期净盈亏为正的变体 id */
  profitable: string[];
  /** 直白结论：三档口径在当前杠杆下是否赚钱 */
  verdict: string;
}

export type EmaTrendLeverage = 1 | 3 | 5 | 8 | 10;
export type EmaTrendMarginMode = 'isolated' | 'cross';
/** 均线口径：ema = 15m EMA50 × 4H EMA80，ma = 15m MA50 × 4H MA80 */
export type TrendMethod = 'ema' | 'ma';

export interface EmaTrendResult {
  days: number;
  method: TrendMethod;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  /** 本次回测使用的最后一根已收盘 K 线时间 */
  barTs: number;
  generatedAt: number;
  /** 本次回测使用的保证金模式 */
  marginMode: EmaTrendMarginMode;
  /** 本次回测使用的杠杆 */
  leverage: number;
  leverageOptions: number[];
  defaultLeverage: number;
  /** 成交明细「市场」列的判定口径 */
  regimeNote: string;
  /** EMA 趋势策略不限市况 */
  regime: 'both';
  /** 当前杠杆下每笔保证金占用与强平价口径 */
  risk: KdjRiskSummary;
  /** 扣费前毛利（已平仓成交，未扣手续费与资金费） */
  grossPnl: number;
  /** 已平仓成交双边手续费合计 */
  totalFee: number;
  params: {
    ma: { kind: TrendMethod; fast: number; slow: number; bandPct: number };
    principal: number;
    marginMode: EmaTrendMarginMode;
    marginPerTrade: number;
    notionalPerTrade: number;
    leverage: number;
    maintenanceMarginRate: number;
    feeRate: number;
    minTrades: number;
  };
  rules: string[];
  /** 反手口径的平仓说明（唯一离场口径） */
  exitsReverse: string[];
  /** 全周期单段回测结果（仅反手模式） */
  result: SimResult;
  /** 笔数是否达到 30 笔的统计门槛 */
  enough: boolean;
  /** 本口径被强平的笔数 */
  liquidationCount: number;
  /** 强平占已平仓笔数的比例（%） */
  liquidationRatePct: number;
  /** 最差单笔盈亏（负数） */
  maxSingleLoss: number;
  /** 净盈亏 − 前 5 大盈利之和 */
  netExTop5: number;
  /** 前 5 大盈利之和 ÷ 全部盈利之和（%） */
  top5ProfitSharePct: number;
  /** 前 5 大盈利之和 ÷ 净盈亏（%，净盈亏 ≤ 0 时为 0） */
  top5NetSharePct: number;
  /** 直白结论：当前杠杆下是否赚钱 */
  verdict: string;
}

export interface TrendCompareVariant {
  id: string;
  label: string;
  note: string;
  config: { fast: number; slow: number; bandPct: number };
  result: EmaTrendResult;
}

export interface TrendCompareResult {
  days: number;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  barTs: number;
  generatedAt: number;
  marginMode: EmaTrendMarginMode;
  leverage: number;
  leverageOptions: number[];
  defaultLeverage: number;
  regimeNote: string;
  regime: 'both';
  risk: KdjRiskSummary;
  overfitNote: string;
  params: {
    principal: number;
    marginMode: EmaTrendMarginMode;
    marginPerTrade: number;
    notionalPerTrade: number;
    leverage: number;
    maintenanceMarginRate: number;
    feeRate: number;
    minTrades: number;
  };
  variants: TrendCompareVariant[];
}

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
export type MartingaleTrendRule =
  | 'early'
  | 'accurate'
  | 'two_stage'
  | 'steady';
export type MartingaleAtrMultiple = 2 | 3 | 4 | 6 | 8 | 10;
/** 每轮保证金预算：1 万 U（默认）/ 2 万 U */
export type MartingaleMarginBudget = 10_000 | 20_000;
export const MARTINGALE_MARGIN_BUDGET_OPTIONS: MartingaleMarginBudget[] = [
  10_000, 20_000,
];
export type MartingaleReason =
  | 'tp'
  | 'liquidation'
  | 'stop'
  | 'reverse'
  | 'trail'
  | 'timeout'
  | 'circuit';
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
  /** reason = reverse 时的实际触发来源：trendRegime 趋势市反向止损（M8）或趋势市反手（M13–M15）/ emaCross 趋势反转反手 / breakout 突破止损 */
  reverseKind?: 'trendRegime' | 'emaCross' | 'breakout';
  marginMode: MartingaleMarginMode;
  barsHeld: number;
  entryNotes: string[];
  regime: 'range' | 'trend' | null;
  market: RegimeEvidence | null;
  multiplier: number;
  regimeTrend: boolean | null;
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
  multiplier: number;
  regimeTrend: boolean | null;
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
    regimeMultiplier: { trend: number; range: number } | null;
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
    /** 趋势市信号反向时只平仓、不在同一收盘价强制开仓（M8）；为 false 时同价反手（M13–M15） */
    trendRegimeStopOnly: boolean;
    trendRule: MartingaleTrendRule | null;
    rolloverOnTakeProfit: boolean;
    recheckTrendOnRollover: boolean;
    breakoutMode: 'C2' | 'C6' | null;
    entryConfirmTrend: boolean;
    feeRate: number;
    maintenanceMarginRate: number;
  };
  /** K 线图展示的信号事件：趋势市 / 趋势反转 / 突破信号 K 线 */
  signals: {
    ts: number;
    side: 'long' | 'short';
    label: string;
    note: string;
  }[];
  breakout: {
    mode: 'C2' | 'C6';
    /** 回测区间内突破信号 K 线数（向上 + 向下） */
    signals: number;
    /** 其中放量向上突破 K 线数 */
    upSignals: number;
    /** 其中放量向下突破 K 线数 */
    downSignals: number;
    /** 突破止损次数（空遇向上 / 多遇向下突破收盘止损的轮数） */
    reversals: number;
    /** 反手平仓轮中盈利轮数 */
    reversalWins: number;
    /** 反手平仓轮合计盈亏（USDT） */
    reversalPnl: number;
    /** 反手平仓轮平均盈亏（USDT） */
    reversalAvgPnl: number;
  } | null;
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
    atrMultiple: number;
    emaFast: number;
    emaSlow: number;
    m4EmaFast: number;
    m4EmaSlow: number;
    m4EmaFastTimeframe: '15m';
    m4EmaSlowTimeframe: '4h';
    warmupBars: number;
    fundingInterval: string;
    m8Rule: MartingaleTrendRule;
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

export type Regime4H = 'UP' | 'DOWN' | 'RANGE' | 'HOLD';

export interface RegimeMartingaleStateSnapshot {
  ts: number;
  regime: Regime4H;
  raw: Regime4H;
  cap: number;
  frRate: number | null;
  frZ: number | null;
  bbwPct: number | null;
  er: number | null;
  adx: number | null;
  ddPct: number;
  boosted: boolean;
  headwind: boolean;
  haltedUntil: number;
}

export interface RegimeMartingaleResponse {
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
  rules: string[];
  riskNotes: string[];
  overfitNote: string;
  params: {
    principal: number;
    leverage: number;
    marginMode: 'cross';
    l0Margin: number;
    l0Notional: number;
    stepMult: number;
    maxLayers: number;
    capBaseMargin: number;
    capBoostMargin: number;
    feeRate: number;
    maintenanceMarginRate: number;
    shallowTakeProfitPct: number;
    trailingLockPct: number;
    trailingDrawdownPct: number;
    deepTakeProfitPct: number;
    timeStopHours: number;
    timeStopHours2: number;
    minFirstSpacingPct: number;
    atr1hMult: number;
    spacingGrow: number;
    addCooldownHours: number;
    sfpVolumeMult: number;
    sweepLookback: number;
    hardStopPct: number;
    ddLockPct: number;
    monthlyStopPct: number;
    monthlyStopHours: number;
    regimeConfirmBars: number;
    fundingInterval: string;
  };
  funding: {
    points: number;
    from: number | null;
    to: number | null;
    note: string;
  };
  regimeBars: Record<Regime4H, number>;
  regimeTrades: Record<
    Regime4H,
    { trades: number; wins: number; pnl: number }
  >;
  regimeTimeline: { ts: number; regime: Regime4H; cap: number }[];
  lastState: RegimeMartingaleStateSnapshot | null;
  signals: {
    ts: number;
    side: 'long' | 'short';
    label: string;
    note: string;
  }[];
  counters: {
    hardStops: number;
    monthlyHalts: number;
    trailingExits: number;
    timeStops: number;
    maxCombinedMarginUsed: number;
  };
  result: MartingaleResult;
}

export type TrendResonanceSchemeId = 'TM1' | 'TM2' | 'TM3' | 'TM4' | 'TM5' | 'TM6';
export type TrendResonanceLeverage = 3 | 5 | 8 | 10;
export type TrendResonanceMarginBudget = 10_000 | 20_000;
export type TrendResonanceLayerOption = 5 | 8 | 10;
export type TrendResonanceTakeProfitTier = 1 | 1.2 | 1.5 | 2 | 3;
/** 硬止损档位（%）：0 = 不设，由全仓强平兜底 */
export type TrendResonanceStopLossTier = 0 | 5 | 8 | 10 | 12 | 15;

export interface TrendResonanceScheme {
  id: TrendResonanceSchemeId;
  label: string;
  shortLabel: string;
  category: string;
  summary: string;
  rules: string[];
  params: {
    directionFilter: string;
    directionLabel: string;
    adxRangeMax: number;
    entryTimeframe: '15m' | '1h';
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
  signals: {
    ts: number;
    side: 'long' | 'short';
    label: string;
    note: string;
  }[];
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
  schemes: TrendResonanceScheme[];
  riskNotes: string[];
  overfitNote: string;
}

/* ============================ 十一、月度马丁 ============================ */

export type MonthlyMartingaleSchemeId = 'MM1' | 'MM2' | 'MM3' | 'MM4';

export interface MonthlyMartingaleMonth {
  month: string;
  year: number;
  monthNumber: number;
  from: number;
  to: number;
  startingEquity: number;
  endingEquity: number;
  realizedBalance: number;
  floatingPnl: number;
  highEquity: number;
  lowEquity: number;
  maxEquityDrawdownPct: number;
  realizedPnl: number;
  mtmPnl: number;
  mtmReturnPct: number;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number;
  expectancy: number;
  grossProfit: number;
  grossLoss: number;
  fees: number;
  fundingCost: number;
  bestTrade: number | null;
  worstTrade: number | null;
  avgLayers: number;
  maxLayers: number;
  avgHoldingBars: number;
  maxHoldingBars: number;
  takeProfits: number;
  stopLosses: number;
  reversals: number;
  liquidations: number;
  maxFloatingLoss: number;
  maxFloatingLossPct: number;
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

export interface MonthlyMartingaleScheme {
  id: MonthlyMartingaleSchemeId;
  label: string;
  shortLabel: string;
  category: string;
  summary: string;
  rules: string[];
  riskNotes: string[];
  params: {
    directionLabel: string;
    fastPeriod: number;
    slowPeriod: number;
    confirmVwapPct: number;
    trendMultiplier: number;
    rangeMultiplier: number;
    regimeThresholdPct: number;
    regimeTakeProfitScale: number;
    maxLayers: number;
    spacingPct: number;
    takeProfitPct: number;
    stopLossPct: number | null;
    leverage: number;
    marginMode: MartingaleMarginMode;
    marginBudget: number;
    layerNotionals: number[];
    trendLayerNotionals: number[];
    totalNotional: number;
  };
  result: MartingaleResult;
  monthly: MonthlyMartingaleMonth[];
  monthlySummary: {
    totalMonths: number;
    positiveMonths: number;
    zeroMonths: number;
    negativeMonths: number;
    monthlyWinRatePct: number;
    minMonth: { month: string; pnl: number } | null;
    maxMonth: { month: string; pnl: number } | null;
    averageMonthlyPnl: number;
    mtmPositiveMonths: number;
    mtmZeroMonths: number;
    mtmNegativeMonths: number;
    minMtmMonth: { month: string; pnl: number } | null;
    maxMtmMonth: { month: string; pnl: number } | null;
    maxMonthDrawdownPct: number;
    maxMonthDrawdownMonth: string | null;
    maxMonthEndFloating: number;
    maxMonthEndFloatingMonth: string | null;
    maxFloatingLoss: number;
    maxFloatingLossPct: number;
    maxFloatingLossMonth: string | null;
    bestTrade: number | null;
    worstTrade: number | null;
    totalFees: number;
    totalFundingCost: number;
    totalTrades: number;
  };
  fees: number;
  yearly: { year: number; pnl: number; trades: number }[];
}

export interface MonthlyMartingaleResponse {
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
    feeRate: number;
    maintenanceMarginRate: number;
    warmupBars: number;
    fundingInterval: string;
  };
  funding: {
    points: number;
    from: number | null;
    to: number | null;
    note: string;
  };
  schemes: MonthlyMartingaleScheme[];
  riskNotes: string[];
  overfitNote: string;
}
