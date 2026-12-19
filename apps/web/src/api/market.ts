import { api } from '@/api/appRequest';
import type {
  CandlesResponse,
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

export async function fetchTicker(): Promise<TickerResponse> {
  const { data } = await api.get<TickerResponse>('/market/ticker');
  return data;
}
