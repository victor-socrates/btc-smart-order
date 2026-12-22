import type { ExitMode, ModeMeta, SimResult, SimTrade } from './backtest';

export type { ExitMode, ModeMeta, SimResult, SimTrade };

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
