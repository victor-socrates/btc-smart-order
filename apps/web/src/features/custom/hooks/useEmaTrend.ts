import { useQuery } from '@tanstack/react-query';
import { fetchEmaTrend } from '@/api/custom';
import type { EmaTrendMarginMode, TrendMethod } from '@/types/custom';
import {
  useLatestClosedBar,
  useRefreshOnNewBar,
} from '@/features/backtest/useFreshness';

const KEY = ['custom', 'ema-trend'] as const;

/**
 * 15m EMA50 × 4H EMA80 / 15m MA50 × 4H MA80 趋势反手回测：服务端按「杠杆 + 保证金模式 + 最新已收盘 15m K 线」缓存，
 * 前端在切换杠杆 / 逐仓全仓或最新收盘 K 线推进时立即失效并重新拉取。
 */
export function useEmaTrend(
  leverage: number,
  marginMode: EmaTrendMarginMode = 'isolated',
  method: TrendMethod = 'ema',
  options?: { enabled?: boolean },
) {
  const latest = useLatestClosedBar('15m');
  const queryKey = [...KEY, leverage, marginMode, method] as const;
  const query = useQuery({
    queryKey,
    queryFn: () => fetchEmaTrend(leverage, marginMode, method),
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
