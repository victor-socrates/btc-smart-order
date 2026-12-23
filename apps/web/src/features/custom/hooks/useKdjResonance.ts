import { useQuery } from '@tanstack/react-query';
import { fetchKdjResonance } from '@/api/custom';
import type { KdjMarginMode, KdjRiskSchemeId } from '@/types/custom';
import {
  useLatestClosedBar,
  useRefreshOnNewBar,
} from '@/features/backtest/useFreshness';

const KEY = ['custom', 'kdj-resonance'] as const;

/**
 * KDJ 共振回测：服务端按「杠杆 + 保证金模式 + 风控方案 + 最新已收盘 15m K 线」缓存，
 * 前端在切换杠杆 / 逐仓全仓 / 风控方案或最新收盘 K 线推进时立即失效并重新拉取。
 */
export function useKdjResonance(
  leverage: number,
  marginMode: KdjMarginMode = 'isolated',
  riskScheme: KdjRiskSchemeId = 'baseline',
) {
  const latest = useLatestClosedBar('15m');
  const queryKey = [...KEY, leverage, marginMode, riskScheme] as const;
  const query = useQuery({
    queryKey,
    queryFn: () => fetchKdjResonance(leverage, marginMode, riskScheme),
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
