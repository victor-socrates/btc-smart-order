import { useQuery } from '@tanstack/react-query';
import { fetchLevels, fetchSentimentBacktest } from '@/api/sentiment';
import {
  useLatestClosedBar,
  useRefreshOnNewBar,
} from '@/features/backtest/useFreshness';
import type { Timeframe } from '@/types/market';

const BACKTEST_KEY = ['sentiment', 'backtest'];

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

/**
 * 情绪策略回测：服务端按最新已收盘 K 线缓存，
 * 前端在最新收盘 K 线推进时立即失效并重新拉取。
 */
export function useSentimentBacktest(days: number) {
  const latest = useLatestClosedBar('15m');
  const query = useQuery({
    queryKey: [...BACKTEST_KEY, days],
    queryFn: () => fetchSentimentBacktest(days),
    staleTime: 30_000,
    retry: 0,
  });
  useRefreshOnNewBar(
    BACKTEST_KEY,
    latest.data?.bar?.timestamp ?? null,
    query.data?.barTs ?? null,
  );
  return query;
}
