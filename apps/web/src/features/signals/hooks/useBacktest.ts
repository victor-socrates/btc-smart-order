import { useQuery } from '@tanstack/react-query';
import { fetchBacktest } from '@/api/signals';

/** 回测结果服务端缓存 30 分钟，前端同样按 30 分钟复用 */
export function useBacktest(days: number) {
  return useQuery({
    queryKey: ['signals', 'backtest', days],
    queryFn: () => fetchBacktest(days),
    staleTime: 30 * 60_000,
    retry: 0,
  });
}
