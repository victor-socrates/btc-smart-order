import { useQuery } from '@tanstack/react-query';
import { fetchFearGreedStrategy } from '@/api/custom';
import {
  useLatestClosedBar,
  useRefreshOnNewBar,
} from '@/features/backtest/useFreshness';

const KEY = ['custom', 'fear-greed'];

/**
 * 恐惧指数策略回测：服务端按最新已收盘 15m K 线缓存，
 * 前端在最新收盘 K 线推进时立即失效并重新拉取。
 */
export function useFearGreedStrategy() {
  const latest = useLatestClosedBar('15m');
  const query = useQuery({
    queryKey: KEY,
    queryFn: fetchFearGreedStrategy,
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
