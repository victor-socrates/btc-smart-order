import { useQuery } from '@tanstack/react-query';
import { fetchLevels, fetchSentimentBacktest } from '@/api/sentiment';
import type { Timeframe } from '@/types/market';

/** 撑压线跟随当前周期，与主图 K 线保持同一份数据 */
export function useLevels(timeframe: Timeframe, limit: number) {
  return useQuery({
    queryKey: ['sentiment', 'levels', timeframe, limit],
    queryFn: () => fetchLevels(timeframe, limit),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 0,
  });
}

/** 回测结果服务端缓存 30 分钟，前端同样复用 */
export function useSentimentBacktest(days: number) {
  return useQuery({
    queryKey: ['sentiment', 'backtest', days],
    queryFn: () => fetchSentimentBacktest(days),
    staleTime: 30 * 60_000,
    retry: 0,
  });
}
