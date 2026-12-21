/** AICoin 的 22 个周期档位，与前端周期栏一一对应 */
export const TIMEFRAMES = [
  '1s',
  '30s',
  '1m',
  '5m',
  '10m',
  '15m',
  '30m',
  '45m',
  '1h',
  '2h',
  '3h',
  '4h',
  '8h',
  '12h',
  '1d',
  '2d',
  '3d',
  '1w',
  '15d',
  '1M',
  '1Q',
  '1Y',
] as const;

export type Timeframe = (typeof TIMEFRAMES)[number];

/** 与 klinecharts 的 KLineData 结构对齐，timestamp 为毫秒 */
export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Ticker {
  last: number;
  changePercent: number;
  high24h: number;
  low24h: number;
  /** 24h 成交量（基础币，BTC） */
  volume24h: number;
  /** 24h 成交额（计价币，USDT） */
  quoteVolume24h: number;
  ts: number;
}

export interface SourceInfo {
  id: string;
  label: string;
  instId: string;
  /** 探测失败并被降级的源名称 */
  degraded: string[];
}

export type ConnState = 'connecting' | 'live' | 'reconnecting' | 'error';

export type MarketStreamEvent =
  | { type: 'state'; data: ConnState }
  | { type: 'ticker'; data: Ticker }
  | { type: 'trade'; data: { price: number; size: number; ts: number } };

export interface StreamTarget {
  wsUrl: string;
  instId: string;
}

/**
 * 行情适配层：业务代码只依赖这个接口。
 * 将来接入 AiCoin，只需新增一个实现并把注册表顺序改成它，控制器与前端无需改动。
 */
export interface MarketProvider {
  id: string;
  label: string;
  instId: string;
  stream: StreamTarget;
  fetchCandles: (
    timeframe: Timeframe,
    limit: number,
    /** 时间锚点（毫秒）：只返回早于该时间的 K 线，用于历史回溯分页 */
    endTime?: number,
  ) => Promise<Candle[]>;
  fetchTicker: () => Promise<Ticker>;
  /** 合约面值（1 张 = ctVal 个基础币），用于把逐笔成交张数换算成 BTC */
  getContractValue: () => Promise<number>;
}
