import { useQuery } from '@tanstack/react-query';
import { fetchTrendCompare } from '@/api/custom';
import type { EmaTrendMarginMode } from '@/types/custom';
import {
  useLatestClosedBar,
  useRefreshOnNewBar,
} from '@/features/backtest/useFreshness';

const KEY = ['custom', 'ema-trend', 'compare'] as const;

/**
 * 均线滞回带 / 长周期 6 组固定候选对照：服务端按「杠杆 + 保证金模式 + 最新已收盘 15m K 线」缓存，
 * 前端在切换杠杆 / 逐仓全仓或最新收盘 K 线推进时立即失效并重新拉取。
 */
export function useTrendCompare(
  leverage: number,
  marginMode: EmaTrendMarginMode = 'isolated',
  options?: { enabled?: boolean },
) {
  const latest = useLatestClosedBar('15m');
  const queryKey = [...KEY, leverage, marginMode] as const;
  const query = useQuery({
    queryKey,
    queryFn: () => fetchTrendCompare(leverage, marginMode),
    staleTime: 30_000,
    retry: 0,
    enabled: options?.enabled ?? true,
  });
  useRefreshOnNewBar(
    [...queryKey],
    latest.data?.bar?.timestamp ?? null,
    query.data?.barTs ?? null,
  );
  return query;
}
