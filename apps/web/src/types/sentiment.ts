import type { ExitMode, ModeMeta, SimResult, SimTrade, RegimeEvidence } from './backtest';
import type { PaperStats } from './signals';

export type { PaperStats, RegimeEvidence };

export type LevelKind = 'support' | 'resistance';
export type LevelSource = 'volume' | 'swing' | 'value-area';

export interface PriceLevel {
  price: number;
  kind: LevelKind;
  strength: number;
  volumeShare: number;
  touches: number;
  lastTouchTs: number | null;
  sources: LevelSource[];
  distancePct: number;
}

export interface LevelAnalysis {
  referencePrice: number;
  referenceTs: number;
  windowFrom: number;
  windowTo: number;
  bars: number;
  lookback: number;
  pointOfControl: number;
  valueAreaHigh: number;
  valueAreaLow: number;
  levels: PriceLevel[];
}

export interface LevelsResponse {
  source: string;
  timeframe: string;
  bars: number;
  analysis: LevelAnalysis | null;
}

export type SentimentStrategyId = 'S1' | 'S2' | 'S3' | 'S4';

/** 情绪页签：S1–S4 加一个把四者投票合成的「综合」 */
export type SentimentStrategyTab = SentimentStrategyId | 'COMBO';

export type SentimentTrade = SimTrade;

export interface SentimentEquityPoint {
  ts: number;
  balance: number;
}

export type SentimentVariantKey = 'raw' | 'filtered' | 'single';

export interface SentimentVariant {
  key: SentimentVariantKey;
  label: string;
  /** 该口径的额外说明（例如 ADX 阈值） */
  note: string;
  /** 同一份信号按 ATR / 反手两种离场口径各回放一遍 */
  modes: Record<ExitMode, SimResult>;
}

export interface SentimentCoverage {
  from: number | null;
  to: number | null;
  points: number;
  interval: string;
  note: string;
}

export interface SentimentStrategyResult {
  id: SentimentStrategyId;
  label: string;
  description: string;
  rules: string[];
  /** 适用市况：range 只在震荡市开仓，trend 只在趋势市开仓 */
  regime: 'range' | 'trend' | 'both';
  /** ATR 口径的平仓说明 */
  exits: string[];
  /** 反手口径的平仓说明 */
  exitsReverse: string[];
  coverage: SentimentCoverage | null;
  /** S1/S2 为「加过滤前 / 加过滤后」两个口径，S3/S4 只有一个 */
  variants: SentimentVariant[];
}

export interface SentimentSourceCoverage {
  key: 'funding' | 'openInterest' | 'longShort';
  label: string;
  from: number | null;
  to: number | null;
  points: number;
  interval: string;
  note: string;
}

export interface ComboCandidate {
  id: string;
  label: string;
  rule: string;
  signals: string[];
  /** 全周期单段：同一份投票按两种离场口径各回放一遍 */
  modes: Record<ExitMode, SimResult>;
}

export interface ComboResult {
  params: {
    stopAtr: number;
    takeAtr: number;
    maxBars: number;
    minTrades: number;
    s3VoteBars: number;
    s4VoteBars: number;
  };
  /** 全周期单段区间 */
  window: { from: number; to: number; bars: number };
  voteShare: Record<'s1' | 's2' | 's3' | 's4', number>;
  candidates: ComboCandidate[];
  /** 每种口径下净盈亏最高且合格的候选 */
  best: Record<ExitMode, string | null>;
  /** 每种口径下是否有候选赚钱 */
  usable: Record<ExitMode, boolean>;
  /** 每种口径的结论文案 */
  note: Record<ExitMode, string>;
}

export interface SentimentBacktestResult {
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
  levels: LevelAnalysis | null;
  strategies: Record<SentimentStrategyId, SentimentStrategyResult>;
  combo: ComboResult;
  sources: SentimentSourceCoverage[];
  degraded: string[];
}
