import { api } from '@/api/appRequest';
import type { MarketPulse, PulseHistory, PulseMetric } from '@/types/pulse';

/** 顶栏情绪指标：恐惧贪婪指数 + OKX 多空账户比 + OKX 资金费率，后端各自带缓存 */
export async function fetchPulse(): Promise<MarketPulse> {
  const { data } = await api.get<MarketPulse>('/pulse', { timeout: 15_000 });
  return data;
}

/** 顶栏指标的历史序列（点击弹窗走势图使用） */
export async function fetchPulseHistory(
  metric: PulseMetric,
): Promise<PulseHistory> {
  const { data } = await api.get<PulseHistory>(`/pulse/history/${metric}`, {
    timeout: 30_000,
  });
  return data;
}
