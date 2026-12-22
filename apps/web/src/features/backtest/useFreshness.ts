import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { fetchClosedBar } from '@/api/market';
import type { Timeframe } from '@/types/market';

/**
 * 轮询最新一根已收盘 K 线。
 * 5 秒一次，后端只读 5 秒缓存并剔除盘中 K 线，成本很低；
 * 周期收盘后 barTs 会推进，策略页据此触发回测/信号重算。
 */
export function useLatestClosedBar(timeframe: Timeframe = '15m') {
  return useQuery({
    queryKey: ['market', 'closed-bar', timeframe],
    queryFn: () => fetchClosedBar(timeframe),
    staleTime: 4_000,
    refetchInterval: 5_000,
  });
}

/**
 * 最新已收盘 K 线推进（或当前结果对应的 barTs 落后于最新收盘 K 线）时，
 * 让指定回测查询立即失效并重新拉取，避免陈旧缓存挡住最新几根 K 线。
 */
export function useRefreshOnNewBar(
  queryKey: QueryKey,
  latestBarTs: number | null | undefined,
  resultBarTs: number | null | undefined,
) {
  const queryClient = useQueryClient();
  const lastRef = useRef<number | null>(null);
  const key = JSON.stringify(queryKey);

  useEffect(() => {
    if (latestBarTs == null) return;
    const previous = lastRef.current;
    lastRef.current = latestBarTs;
    const advanced = previous !== null && previous !== latestBarTs;
    const behind = resultBarTs != null && resultBarTs !== latestBarTs;
    if (advanced || behind) {
      void queryClient.invalidateQueries({ queryKey: JSON.parse(key) as QueryKey });
    }
  }, [key, latestBarTs, resultBarTs, queryClient]);
}
