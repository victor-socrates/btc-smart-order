import { useQuery } from '@tanstack/react-query';
import { fetchMonthlyMartingale } from '@/api/custom';
import {
  useLatestClosedBar,
  useRefreshOnNewBar,
} from '@/features/backtest/useFreshness';

const KEY = ['custom', 'monthly-martingale'] as const;

/** 十一、月度马丁回测：服务端按最新已收盘 15m K 线缓存，前端随新 K 线收盘刷新 */
export function useMonthlyMartingale() {
  const latest = useLatestClosedBar('15m');
  const query = useQuery({
    queryKey: KEY,
    queryFn: fetchMonthlyMartingale,
    staleTime: 30_000,
    retry: 1,
    retryDelay: 3_000,
  });
  useRefreshOnNewBar(
    [...KEY],
    latest.data?.bar?.timestamp ?? null,
    query.data?.barTs ?? null,
  );
  return query;
}
