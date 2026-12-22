import { api } from '@/api/appRequest';
import type { KdjResonanceResult } from '@/types/custom';

/** 首次要翻页取两年 15m + 1h 历史，给足超时时间 */
export async function fetchKdjResonance(): Promise<KdjResonanceResult> {
  const { data } = await api.get<KdjResonanceResult>('/custom/kdj-resonance', {
    timeout: 300_000,
  });
  return data;
}
