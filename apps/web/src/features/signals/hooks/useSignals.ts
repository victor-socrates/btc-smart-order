import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { fetchSignalsOverview, resetPaper } from '@/api/signals';
import type { StrategyId } from '@/types/signals';

/** 拉取策略总览，并用 SSE 在产生新信号时刷新 */
export function useSignals() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['signals', 'overview'],
    queryFn: fetchSignalsOverview,
    refetchInterval: 20_000,
    staleTime: 5_000,
  });

  useEffect(() => {
    const stream = new EventSource('/api/signals/stream');
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: ['signals', 'overview'] });
    };
    stream.addEventListener('signal', refresh);
    stream.addEventListener('paper', refresh);
    return () => stream.close();
  }, [queryClient]);

  const reset = async (strategy: StrategyId) => {
    await resetPaper(strategy);
    await queryClient.invalidateQueries({ queryKey: ['signals', 'overview'] });
  };

  return { ...query, reset };
}
