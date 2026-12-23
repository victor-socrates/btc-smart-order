import { useQuery } from '@tanstack/react-query';
import { fetchKdjResonance } from '@/api/custom';
import {
  useLatestClosedBar,
  useRefreshOnNewBar,
} from '@/features/backtest/useFreshness';

const KEY = ['custom', 'kdj-resonance'] as const;

/**
 * KDJ 共振回测：服务端按「杠杆 + 最新已收盘 15m K 线」缓存，
 * 前端在切换杠杆或最新收盘 K 线推进时立即失效并重新拉取。
 */
export function useKdjResonance(leverage: number) {
  const latest = useLatestClosedBar('15m');
  const queryKey = [...KEY, leverage] as const;
  const query = useQuery({
    queryKey,
    queryFn: () => fetchKdjResonance(leverage),
    staleTime: 30_000,
    retry: 0,
  });
  useRefreshOnNewBar(
    [...queryKey],
    latest.data?.bar?.timestamp ?? null,
    query.data?.barTs ?? null,
  );
  return query;
}
