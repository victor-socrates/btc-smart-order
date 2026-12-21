import { api } from '@/api/appRequest';
import type {
  BacktestResult,
  PaperState,
  SignalsOverview,
  StrategyId,
} from '@/types/signals';

export async function fetchSignalsOverview(): Promise<SignalsOverview> {
  const { data } = await api.get<SignalsOverview>('/signals/overview');
  return data;
}

export async function resetPaper(strategy: StrategyId): Promise<PaperState> {
  const { data } = await api.post<PaperState>(`/signals/paper/${strategy}/reset`);
  return data;
}

/** 首次回测要翻页几百次，给足超时时间 */
export async function fetchBacktest(days: number): Promise<BacktestResult> {
  const { data } = await api.get<BacktestResult>('/signals/backtest', {
    params: { days },
    timeout: 300_000,
  });
  return data;
}
