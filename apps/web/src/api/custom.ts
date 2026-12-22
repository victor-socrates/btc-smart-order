import { api } from '@/api/appRequest';
import type { KdjResonanceResult } from '@/types/custom';

/** 首次要翻页取一年 15m + 1h 历史，给足超时时间 */
export async function fetchKdjResonance(
  days: number,
): Promise<KdjResonanceResult> {
  const { data } = await api.get<KdjResonanceResult>('/custom/kdj-resonance', {
    params: { days },
    timeout: 300_000,
  });
  return data;
}
