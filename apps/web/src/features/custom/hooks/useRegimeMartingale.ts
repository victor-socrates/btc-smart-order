import { useQuery } from '@tanstack/react-query';
import { fetchRegimeMartingale } from '@/api/custom';
import {
  useLatestClosedBar,
  useRefreshOnNewBar,
} from '@/features/backtest/useFreshness';

const KEY = ['custom', 'regime-martingale'] as const;

/** 九、状态机马丁格尔回测：服务端按最新已收盘 15m K 线缓存，前端随新 K 线收盘刷新 */
export function useRegimeMartingale() {
  const latest = useLatestClosedBar('15m');
  const queryKey = [...KEY] as const;
  const query = useQuery({
    queryKey,
    queryFn: fetchRegimeMartingale,
    staleTime: 30_000,
    retry: 1,
    retryDelay: 3_000,
  });
  useRefreshOnNewBar(
    [...queryKey],
    latest.data?.bar?.timestamp ?? null,
    query.data?.barTs ?? null,
  );
  return query;
}
