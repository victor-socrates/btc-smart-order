import { useQuery } from '@tanstack/react-query';
import { fetchBacktest } from '@/api/signals';
import {
  useLatestClosedBar,
  useRefreshOnNewBar,
} from '@/features/backtest/useFreshness';

const KEY = ['signals', 'backtest'];

/**
 * 回测结果服务端按「最新已收盘 K 线」缓存，前端同样只在 barTs 推进时失效重算，
 * 不再按固定 30 分钟复用旧结果。
 */
export function useBacktest(days: number) {
  const latest = useLatestClosedBar('15m');
  const query = useQuery({
    queryKey: [...KEY, days],
    queryFn: () => fetchBacktest(days),
    staleTime: 30_000,
    retry: 0,
  });
  useRefreshOnNewBar(
    KEY,
    latest.data?.bar?.timestamp ?? null,
    query.data?.barTs ?? null,
  );
  return query;
}
