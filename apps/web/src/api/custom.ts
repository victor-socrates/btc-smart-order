import { api } from '@/api/appRequest';
import type {
  FearGreedStrategyResult,
  KdjMarginMode,
  KdjResonanceResult,
  KdjRiskSchemeId,
  MartingaleAtrMultiple,
  MartingaleMarginMode,
  MartingaleResponse,
  MartingaleTrendRule,
} from '@/types/custom';

/** 首次要翻页取两年 15m + 1h 历史，给足超时时间 */
export async function fetchKdjResonance(
  leverage: number,
  marginMode: KdjMarginMode = 'isolated',
  riskScheme: KdjRiskSchemeId = 'baseline',
): Promise<KdjResonanceResult> {
  const { data } = await api.get<KdjResonanceResult>('/custom/kdj-resonance', {
    params: { leverage, margin: marginMode, risk: riskScheme },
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

/** 首次要翻页取 2025-01-01 起全部 15m 历史，再跑 10 套马丁方案，给足超时时间 */
export type MartingaleTakeProfitTier = 0.8 | 1 | 2 | 3;

export async function fetchMartingale(
  marginMode: MartingaleMarginMode = 'isolated',
  layers: 5 | 8 | 10 = 5,
  takeProfitTier: MartingaleTakeProfitTier = 0.8,
  m8Rule: MartingaleTrendRule = 'early',
  atrMultiple: MartingaleAtrMultiple = 2,
): Promise<MartingaleResponse> {
  const { data } = await api.get<MartingaleResponse>('/custom/martingale', {
    params: {
      margin: marginMode,
      layers,
      tp: takeProfitTier,
      rule: m8Rule,
      atr: atrMultiple,
    },
    timeout: 420_000,
  });
  return data;
}
