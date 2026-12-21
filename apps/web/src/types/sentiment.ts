import type { PaperStats } from './signals';

export type { PaperStats };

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

export interface SentimentTrade {
  id: string;
  side: 'long' | 'short';
  entryTs: number;
  entryPrice: number;
  exitTs: number;
  exitPrice: number;
  pnl: number;
  pnlPct: number;
  reason: 'tp' | 'sl' | 'timeout';
  barsHeld: number;
  /** 开仓依据（含当时的具体数值） */
  entryNotes: string[];
}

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
  stats: PaperStats;
  balance: number;
  trades: SentimentTrade[];
  equity: SentimentEquityPoint[];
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
  exits: string[];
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

export interface SentimentBacktestResult {
  days: number;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  generatedAt: number;
  levels: LevelAnalysis | null;
  strategies: Record<SentimentStrategyId, SentimentStrategyResult>;
  sources: SentimentSourceCoverage[];
  degraded: string[];
}
