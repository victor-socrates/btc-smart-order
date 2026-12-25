import { useQuery } from '@tanstack/react-query';
import {
  fetchMartingale,
  type MartingaleStopLossTier,
  type MartingaleTakeProfitTier,
} from '@/api/custom';
import {
  useLatestClosedBar,
  useRefreshOnNewBar,
} from '@/features/backtest/useFreshness';
import type {
  MartingaleAtrMultiple,
  MartingaleMarginBudget,
  MartingaleMarginMode,
  MartingaleTrendRule,
} from '@/types/custom';

const KEY = ['custom', 'martingale'] as const;

/**
 * 合约马丁格尔回测：服务端按最新已收盘 15m K 线缓存，
 * 前端在最新收盘 K 线推进时立即失效并重新拉取。
 */
export function useMartingale(
  marginMode: MartingaleMarginMode = 'isolated',
  layers: 5 | 8 | 10 = 5,
  takeProfitTier: MartingaleTakeProfitTier = 0.8,
  m8Rule: MartingaleTrendRule = 'early',
  atrMultiple: MartingaleAtrMultiple = 2,
  stopLossTier: MartingaleStopLossTier = 0,
  marginBudget: MartingaleMarginBudget = 10_000,
) {
  const latest = useLatestClosedBar('15m');
  const queryKey = [
    ...KEY,
    marginMode,
    layers,
    takeProfitTier,
    m8Rule,
    atrMultiple,
    stopLossTier,
    marginBudget,
  ] as const;
  const query = useQuery({
    queryKey,
    queryFn: () =>
      fetchMartingale(
        marginMode,
        layers,
        takeProfitTier,
        m8Rule,
        atrMultiple,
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
