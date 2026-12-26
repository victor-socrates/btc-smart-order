import { api } from '@/api/appRequest';
import type {
  EmaTrendMarginMode,
  EmaTrendResult,
  TrendCompareResult,
  TrendMethod,
  FearGreedStrategyResult,
  KdjMarginMode,
  KdjResonanceResult,
  KdjRiskSchemeId,
  MartingaleAtrMultiple,
  MartingaleMarginBudget,
  MartingaleMarginMode,
  MartingaleResponse,
  MartingaleResult,
  MartingaleSchemeId,
  MartingaleTrendRule,
  RegimeMartingaleResponse,
  TrendResonanceLayerOption,
  TrendResonanceLeverage,
  TrendResonanceMarginBudget,
  TrendResonanceResponse,
  TrendResonanceStopLossTier,
  TrendResonanceTakeProfitTier,
  MonthlyMartingaleResponse,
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

/** 首次要翻页取 2025-01-01 起全部 15m 历史，给足超时时间 */
export async function fetchEmaTrend(
  leverage: number,
  marginMode: EmaTrendMarginMode = 'isolated',
  method: TrendMethod = 'ema',
): Promise<EmaTrendResult> {
  const { data } = await api.get<EmaTrendResult>('/custom/ema-trend', {
    params: { leverage, margin: marginMode, method },
    timeout: 300_000,
  });
  return data;
}

/** 首次要翻页取 2025-01-01 起全部 15m 历史并跑 6 组滞回带 / 长周期候选，给足超时时间 */
export async function fetchTrendCompare(
  leverage: number,
  marginMode: EmaTrendMarginMode = 'isolated',
): Promise<TrendCompareResult> {
  const { data } = await api.get<TrendCompareResult>('/custom/ema-trend/compare', {
    params: { leverage, margin: marginMode },
    timeout: 420_000,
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

/** 首次要翻页取 2025-01-01 起全部 15m 历史，再跑 11 套马丁方案，给足超时时间 */
export type MartingaleTakeProfitTier = 0.8 | 1 | 2 | 3;
/** 硬止损档位：0 = 方案默认，其余覆盖 M5 / M6 / M7 / M9 / M10 / M11 的硬止损比例（%） */
export type MartingaleStopLossTier = 0 | 3 | 5 | 8;

export async function fetchMartingale(
  marginMode: MartingaleMarginMode = 'isolated',
  layers: 5 | 8 | 10 = 5,
  takeProfitTier: MartingaleTakeProfitTier = 0.8,
  m8Rule: MartingaleTrendRule = 'early',
  atrMultiple: MartingaleAtrMultiple = 2,
  stopLossTier: MartingaleStopLossTier = 0,
  marginBudget: MartingaleMarginBudget = 10_000,
): Promise<MartingaleResponse> {
  const { data } = await api.get<MartingaleResponse>('/custom/martingale', {
    params: {
      margin: marginMode,
      layers,
      tp: takeProfitTier,
      rule: m8Rule,
      atr: atrMultiple,
      budget: marginBudget,
      ...(stopLossTier ? { stop: stopLossTier } : {}),
    },
    timeout: 420_000,
  });
  return data;
}


export interface MartingaleScanCandidate {
  design: {
    leverage: number;
    layers: number;
    tp: number;
    stop: number | null;
  };
  stats: MartingaleResult['stats'];
  risk: MartingaleResult['risk'];
  fundingCost: number;
  fees: number;
  orders: number;
  rounds: number;
  reversePnl: number;
  reverseWins: number;
  yearly: { year: number; pnl: number }[];
  maxFlatBars: number;
  flatBars: number;
}

export interface MartingaleScanResponse {
  scheme: string;
  label: string;
  marginMode: MartingaleMarginMode;
  principal: number;
  marginBudget: number;
  feeRate: number;
  bars: number;
  from: number;
  to: number;
  leverageOptions: number[];
  layerOptions: number[];
  takeProfitOptions: number[];
  stopLossOptions: (number | null)[];
  breakout: { mode: 'C2' | 'C6'; signals: number } | null;
  reversalLabel: string | null;
  candidates: MartingaleScanCandidate[];
}

/** 单个马丁格尔方案的杠杆 / 层数 / 止盈 / 硬止损参数扫描（首次按当前方案计算约需数秒） */
export async function fetchMartingaleScan(
  scheme: MartingaleSchemeId,
  marginMode: MartingaleMarginMode = 'cross',
  m8Rule: MartingaleTrendRule = 'early',
  atrMultiple: MartingaleAtrMultiple = 2,
  marginBudget: MartingaleMarginBudget = 10_000,
): Promise<MartingaleScanResponse> {
  const { data } = await api.get<MartingaleScanResponse>('/custom/martingale-scan', {
    params: { scheme, margin: marginMode, rule: m8Rule, atr: atrMultiple, budget: marginBudget },
    timeout: 420_000,
  });
  return data;
}


/** 九、状态机马丁格尔：首次要翻页取 15m + 4H + 1h 历史，给足超时时间 */
export async function fetchRegimeMartingale(): Promise<RegimeMartingaleResponse> {
  const { data } = await api.get<RegimeMartingaleResponse>(
    '/custom/regime-martingale',
    { timeout: 420_000 },
  );
  return data;
}

export const TREND_RESONANCE_LEVERAGE_OPTIONS: TrendResonanceLeverage[] = [
  3, 5, 8, 10,
];
export const TREND_RESONANCE_BUDGET_OPTIONS: TrendResonanceMarginBudget[] = [
  10_000, 20_000,
];
export const TREND_RESONANCE_LAYER_OPTIONS: TrendResonanceLayerOption[] = [
  5, 8, 10,
];
export const TREND_RESONANCE_TP_OPTIONS: TrendResonanceTakeProfitTier[] = [
  1, 1.2, 1.5, 2, 3,
];
export const TREND_RESONANCE_SL_OPTIONS: {
  value: TrendResonanceStopLossTier;
  label: string;
}[] = [
  { value: 0, label: '不设' },
  { value: 5, label: '5%' },
  { value: 8, label: '8%' },
  { value: 10, label: '10%' },
  { value: 12, label: '12%' },
  { value: 15, label: '15%' },
];

/** 十、多周期趋势共振马丁：取 15m + 1H + 4H 预热并回放 6 套子策略，给足超时时间 */
export async function fetchTrendResonance(
  marginMode: MartingaleMarginMode = 'cross',
  leverage: TrendResonanceLeverage = 10,
  layers: TrendResonanceLayerOption = 5,
  takeProfitTier: TrendResonanceTakeProfitTier = 1.2,
  stopLossTier: TrendResonanceStopLossTier = 0,
  marginBudget: TrendResonanceMarginBudget = 10_000,
): Promise<TrendResonanceResponse> {
  const { data } = await api.get<TrendResonanceResponse>(
    '/custom/trend-resonance-martingale',
    {
      params: {
        margin: marginMode,
        leverage,
        layers,
        tp: takeProfitTier,
        budget: marginBudget,
        ...(stopLossTier ? { stop: stopLossTier } : {}),
      },
      timeout: 420_000,
    },
  );
  return data;
}

/** 十一、月度马丁：固定 4 套方案（MM1–MM4），一次返回全部 24 个月逐月明细与月末市值权益 */
export async function fetchMonthlyMartingale(): Promise<MonthlyMartingaleResponse> {
  const { data } = await api.get<MonthlyMartingaleResponse>(
    '/custom/monthly-martingale',
    { timeout: 420_000 },
  );
  return data;
}
