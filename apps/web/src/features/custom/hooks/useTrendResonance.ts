import { useQuery } from '@tanstack/react-query';
import { fetchTrendResonance } from '@/api/custom';
import {
  useLatestClosedBar,
  useRefreshOnNewBar,
} from '@/features/backtest/useFreshness';
import type {
  MartingaleMarginMode,
  TrendResonanceLayerOption,
  TrendResonanceLeverage,
  TrendResonanceMarginBudget,
  TrendResonanceStopLossTier,
  TrendResonanceTakeProfitTier,
} from '@/types/custom';

const KEY = ['custom', 'trend-resonance-martingale'] as const;

/** 十、多周期趋势共振马丁回测：服务端按最新已收盘 15m K 线缓存，前端随新 K 线收盘刷新 */
export function useTrendResonance(
  marginMode: MartingaleMarginMode = 'cross',
  leverage: TrendResonanceLeverage = 10,
  layers: TrendResonanceLayerOption = 5,
  takeProfitTier: TrendResonanceTakeProfitTier = 1.2,
  stopLossTier: TrendResonanceStopLossTier = 0,
  marginBudget: TrendResonanceMarginBudget = 10_000,
) {
  const latest = useLatestClosedBar('15m');
  const queryKey = [
    ...KEY,
    marginMode,
    leverage,
    layers,
    takeProfitTier,
    stopLossTier,
    marginBudget,
  ] as const;
  const query = useQuery({
    queryKey,
    queryFn: () =>
      fetchTrendResonance(
        marginMode,
        leverage,
        layers,
        takeProfitTier,
        stopLossTier,
        marginBudget,
      ),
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
