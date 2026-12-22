import { useQuery } from '@tanstack/react-query';
import { fetchPulse, fetchPulseHistory } from '@/api/pulse';
import type { PulseMetric } from '@/types/pulse';

/** 一分钟刷新一次即可：后端恐惧贪婪缓存 10 分钟、多空比与资金费率缓存 1 分钟 */
export function usePulse() {
  return useQuery({
    queryKey: ['market', 'pulse'],
    queryFn: fetchPulse,
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: 0,
  });
}

/** 弹窗打开后再拉对应指标的历史序列 */
export function usePulseHistory(metric: PulseMetric | null) {
  return useQuery({
    queryKey: ['market', 'pulse', 'history', metric],
    queryFn: () => fetchPulseHistory(metric as PulseMetric),
    enabled: metric !== null,
    staleTime: 60_000,
    retry: 0,
  });
}
