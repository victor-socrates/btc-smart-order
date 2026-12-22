/** AICoin 的 14 个周期档位（与 api 侧保持一致） */
export type Timeframe =
  | '1m'
  | '5m'
  | '10m'
  | '15m'
  | '30m'
  | '1h'
  | '4h'
  | '8h'
  | '12h'
  | '1d'
  | '3d'
  | '1w'
  | '1M'
  | '1Y';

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

export interface MarketSource {
  id: string;
  label: string;
  instId: string;
  /** 探测失败并被降级的源名称 */
  degraded: string[];
}

export interface CandlesResponse {
  source: MarketSource;
  timeframe: Timeframe;
  candles: Candle[];
}

export interface TickerResponse {
  source: MarketSource;
  ticker: Ticker;
}

export interface ClosedBarResponse {
  source: MarketSource;
  timeframe: Timeframe;
  /** 最新一根已收盘 K 线，数据不足时为 null */
  bar: Candle | null;
}

export type ConnState = 'connecting' | 'live' | 'reconnecting' | 'error';
