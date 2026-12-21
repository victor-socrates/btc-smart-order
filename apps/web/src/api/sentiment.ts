import { api } from '@/api/appRequest';
import type { LevelsResponse, SentimentBacktestResult } from '@/types/sentiment';
import type { Timeframe } from '@/types/market';

export async function fetchLevels(
  timeframe: Timeframe,
  limit: number,
): Promise<LevelsResponse> {
  const { data } = await api.get<LevelsResponse>('/sentiment/levels', {
    params: { timeframe, limit },
    timeout: 30_000,
  });
  return data;
}

/** 首次回测要翻页取 1.7 万根 15m K 线，给足超时时间 */
export async function fetchSentimentBacktest(
  days: number,
): Promise<SentimentBacktestResult> {
  const { data } = await api.get<SentimentBacktestResult>(
    '/sentiment/backtest',
    { params: { days }, timeout: 300_000 },
  );
  return data;
}
