import { api } from '@/api/appRequest';
import type {
  CandlesResponse,
  ClosedBarResponse,
  MarketSource,
  TickerResponse,
  Timeframe,
} from '@/types/market';

export async function fetchMarketSource(): Promise<MarketSource> {
  const { data } = await api.get<MarketSource>('/market/source');
  return data;
}

export async function fetchCandles(
  timeframe: Timeframe,
  limit: number,
): Promise<CandlesResponse> {
  const { data } = await api.get<CandlesResponse>('/market/candles', {
    params: { timeframe, limit },
  });
  return data;
}

/** 历史分页：取早于 before（毫秒）的更早 K 线，用于策略页向左追溯 */
export async function fetchCandlesBefore(
  timeframe: Timeframe,
  limit: number,
  before: number,
): Promise<CandlesResponse> {
  const { data } = await api.get<CandlesResponse>('/market/candles', {
    params: { timeframe, limit, before },
  });
  return data;
}

/** 定位窗口：取以 around（毫秒）为中心的一段连续 K 线，用于成交明细点击后在图表居中定位 */
export async function fetchCandlesAround(
  timeframe: Timeframe,
  limit: number,
  around: number,
): Promise<CandlesResponse> {
  const { data } = await api.get<CandlesResponse>('/market/candles', {
    params: { timeframe, limit, around },
  });
  return data;
}

export async function fetchTicker(): Promise<TickerResponse> {
  const { data } = await api.get<TickerResponse>('/market/ticker');
  return data;
}

/** 最新一根已收盘 K 线：策略页据此判断是否需要重算 */
export async function fetchClosedBar(
  timeframe: Timeframe,
): Promise<ClosedBarResponse> {
  const { data } = await api.get<ClosedBarResponse>('/market/closed-bar', {
    params: { timeframe },
  });
  return data;
}
