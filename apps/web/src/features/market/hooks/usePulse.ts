import { useQuery } from '@tanstack/react-query';
import { fetchPulse } from '@/api/pulse';

/** 一分钟刷新一次即可：后端恐惧贪婪缓存 10 分钟、多空比缓存 1 分钟 */
export function usePulse() {
  return useQuery({
    queryKey: ['market', 'pulse'],
    queryFn: fetchPulse,
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: 0,
  });
}
