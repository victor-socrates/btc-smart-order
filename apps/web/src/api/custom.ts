import { api } from '@/api/appRequest';
import type { FearGreedStrategyResult, KdjResonanceResult } from '@/types/custom';

/** 首次要翻页取两年 15m + 1h 历史，给足超时时间 */
export async function fetchKdjResonance(): Promise<KdjResonanceResult> {
  const { data } = await api.get<KdjResonanceResult>('/custom/kdj-resonance', {
    timeout: 300_000,
  });
  return data;
}

/** 首次要翻页取两年 15m 历史与恐惧指数全量日线，给足超时时间 */
export async function fetchFearGreedStrategy(): Promise<FearGreedStrategyResult> {
  const { data } = await api.get<FearGreedStrategyResult>('/custom/fear-greed', {
    timeout: 300_000,
  });
  return data;
}
