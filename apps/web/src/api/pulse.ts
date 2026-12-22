import { api } from '@/api/appRequest';
import type { MarketPulse } from '@/types/pulse';

/** 顶栏情绪指标：恐惧贪婪指数 + OKX 多空账户比，后端各自带缓存 */
export async function fetchPulse(): Promise<MarketPulse> {
  const { data } = await api.get<MarketPulse>('/pulse', { timeout: 15_000 });
  return data;
}
