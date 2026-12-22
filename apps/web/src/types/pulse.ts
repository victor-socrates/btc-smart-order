export interface FearGreedSnapshot {
  value: number;
  /** 中文分类：极度恐惧 / 恐惧 / 中性 / 贪婪 / 极度贪婪 */
  label: string;
  /** 数据日期（该日指数） */
  date: string;
  source: string;
  fetchedAt: number;
  /** 本次刷新失败，沿用上一次成功的数据 */
  stale: boolean;
}

export interface LongShortSnapshot {
  ratio: number;
  longPct: number;
  shortPct: number;
  ts: number;
  period: '1H';
  source: string;
  fetchedAt: number;
  stale: boolean;
}

export interface FundingSnapshot {
  /** 资金费率，小数形式（0.0001 = 0.01%） */
  rate: number;
  /** 该期结算时间 */
  ts: number;
  source: string;
  fetchedAt: number;
  stale: boolean;
}

export interface MarketPulse {
  fearGreed: FearGreedSnapshot | null;
  longShort: LongShortSnapshot | null;
  funding: FundingSnapshot | null;
  degraded: string[];
}

export type PulseMetric = 'long-short' | 'funding' | 'fear-greed';

export interface PulseHistoryPoint {
  ts: number;
  value: number;
  /** 恐惧贪婪的中文分类 */
  label?: string;
}

export interface PulseHistorySegment {
  /** 数据源简称：Binance / OKX */
  source: string;
  /** 数据源完整说明 */
  label: string;
  /** 该段第一个数据点时间 */
  from: number;
  /** 该段最后一个数据点时间 */
  to: number;
  points: number;
}

export interface PulseHistory {
  metric: PulseMetric;
  source: string;
  interval: string;
  points: PulseHistoryPoint[];
  /** 多数据源拼接时的来源分段（按时间升序） */
  segments?: PulseHistorySegment[];
  stale: boolean;
}
