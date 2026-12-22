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

export interface MarketPulse {
  fearGreed: FearGreedSnapshot | null;
  longShort: LongShortSnapshot | null;
  degraded: string[];
}
