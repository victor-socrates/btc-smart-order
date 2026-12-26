import type { StrategyId } from '@/types/signals';
import type { IndicatorConfig } from './indicators';

/**
 * 策略页图表要展示的指标组合，来源是 apps/api/src/signals/strategies.ts
 * 里各 evaluateX 真正参与计算的指标与周期（buildSeries 里 RSI(14)、BOLL(20,2)、
 * KDJ(9,3,3)、MACD(12,26,9)、EMA/MA/均量周期）。
 * 只列图表画得出来的：BBI、VPVR / 筹码 /
 * 大单没有独立图表开关，仍以策略页「技术项」文字说明呈现；
 * BOLL / DC / KC / ENE / SAR / 一目均衡表 / 鳄鱼线 / ATR 均已接入主图或副图与指标栏。
 */
const PRESETS: Record<
  | StrategyId
  | 'K1'
  | 'K2'
  | 'T1'
  | 'T2'
  | 'T3'
  | 'M1'
  | 'M2'
  | 'M3'
  | 'M3L'
  | 'M4'
  | 'M5'
  | 'M6'
  | 'M7'
  | 'M8'
  | 'M9'
  | 'M10'
  | 'M11'
  | 'M12'
  | 'M13'
  | 'M14'
  | 'M15'
  | 'RM'
  | 'TM1'
  | 'TM2'
  | 'TM3'
  | 'TM4'
  | 'TM5'
  | 'TM6',
  Partial<IndicatorConfig>
> = {
  // A：区间波段只用 ADX(14) 判断能否建立区间，其余指标可在底部指标栏自行开启
  A: {
    adx: { enabled: true, period: 14 },
  },
  // B：15m EMA50 × 4H EMA80（图上 EMA50/1280 近似）+ MACD + KDJ + 量能 1.2×MA10 + ADX(14)
  B: {
    ema: { enabled: true, periods: [50, 1280] },
    macd: { enabled: true, fast: 12, slow: 26, signal: 9 },
    kdj: { enabled: true, n: 9, k: 3, d: 3 },
    adx: { enabled: true, period: 14 },
    volume: { enabled: true, maPeriods: [10] },
  },
  // C：MA(5,20) + EMA(12,26) + ADX(14)
  C: {
    ma: { enabled: true, periods: [5, 20] },
    ema: { enabled: true, periods: [12, 26] },
    adx: { enabled: true, period: 14 },
  },
  // D：形态组合三项全部有独立图表 —— 一目均衡表 + 鳄鱼线 + TD
  D: {
    ichimoku: { enabled: true },
    alligator: { enabled: true },
    td: { enabled: true },
  },
  // E：通道系统五个指标全部在图表上打开
  E: {
    boll: { enabled: true, period: 20, mult: 2 },
    dc: { enabled: true, period: 20 },
    kc: { enabled: true, period: 20, atrPeriod: 14, mult: 2 },
    ene: { enabled: true, period: 20, pct: 2 },
    sar: { enabled: true, step: 0.02, max: 0.2 },
  },
  // F：量价主图展示 VPVR 分价成交量分布，副图展示成交量（3×MA20 的大额成交口径）
  F: {
    vpvr: { enabled: true },
    volume: { enabled: true, maPeriods: [20] },
  },
  // K1：KDJ 双周期拐点共振，只开 KDJ(9,3,3)
  K1: {
    kdj: { enabled: true, n: 9, k: 3, d: 3 },
  },
  // K2：恐惧指数极值确认，纯阈值开单，不叠加任何图表指标
  K2: {},
  // T1：15m EMA50 × 4H EMA80 趋势反手（图上 EMA50/1280 近似）
  T1: {
    ema: { enabled: true, periods: [50, 1280] },
  },
  // T2：15m MA50 × 4H MA80 趋势反手（图上 MA50/1280 近似）
  T2: {
    ma: { enabled: true, periods: [50, 1280] },
  },
  // T3：滞回带 / 周期对照，15m EMA50 × 4H EMA80/100 与 15m EMA25 × 4H EMA100（图上 EMA1280/1600 近似）
  T3: {
    ema: { enabled: true, periods: [50, 1280, 1600, 25] },
  },
  // M1 / M2：经典与软马丁只用 K 线高低收，不叠加图表指标
  M1: {},
  M2: {},
  // M3：ATR 动态间距 + 15m EMA50 × 4H EMA80 多空双向（图上 EMA50/1280 近似）
  M3: {
    ema: { enabled: true, periods: [50, 1280] },
  },
  // M3L：固定做多，ATR 只参与算法间距计算，不叠加图表指标
  M3L: {},
  // M4：趋势过滤 2x 马丁，主图展示 15m EMA50 × 4H EMA80（15m EMA1280 近似）
  M4: {
    ema: { enabled: true, periods: [50, 1280] },
  },
  // M5：M4 的交叉反手变体，15m EMA50 × 4H EMA80
  M5: {
    ema: { enabled: true, periods: [50, 1280] },
  },
  // M6：突破止损 C2 主组合，15m EMA50 × 4H EMA80 判方向 + KDJ(9,3,3) 参与突破过滤
  M6: {
    ema: { enabled: true, periods: [50, 1280] },
    kdj: { enabled: true, n: 9, k: 3, d: 3 },
  },
  // M7：突破止损 C6 强档，口径与 M6 一致
  M7: {
    ema: { enabled: true, periods: [50, 1280] },
    kdj: { enabled: true, n: 9, k: 3, d: 3 },
  },
  // M8：趋势市止损反手，主图保留 15m EMA50 × 4H EMA80，ADX/RSI 参与趋势判定
  M8: {
    ema: { enabled: true, periods: [50, 1280] },
    adx: { enabled: true, period: 14 },
    rsi: { enabled: true, periods: [14] },
  },
  // M9：15m EMA50 × 4H EMA80 交叉反手 + 标准 6 趋势确认放宽版，展示 EMA(50,1280) 与量能
  M9: {
    ema: { enabled: true, periods: [50, 1280] },
    volume: { enabled: true, maPeriods: [20] },
  },
  // M10：BOLL 带宽分位闸门 + 15m EMA50 × 4H EMA80 方向过滤
  M10: {
    ema: { enabled: true, periods: [50, 1280] },
    boll: { enabled: true, period: 20, mult: 2 },
  },
  // M11：M9 的 BOLL 倍率切换变体，15m EMA50 × 4H EMA80 + 量能 + BOLL
  M11: {
    ema: { enabled: true, periods: [50, 1280] },
    volume: { enabled: true, maPeriods: [20] },
    boll: { enabled: true, period: 20, mult: 2 },
  },
  // M13 / M14 / M15：M4 系列精选混合方案，展示 15m EMA50 × 4H EMA80（图上 EMA1280）+ BOLL + 量能 + ATR
  M13: {
    ema: { enabled: true, periods: [50, 1280] },
    boll: { enabled: true, period: 20, mult: 2 },
    volume: { enabled: true, maPeriods: [20] },
    atr: { enabled: true, period: 14 },
  },
  M14: {
    ema: { enabled: true, periods: [50, 1280] },
    boll: { enabled: true, period: 20, mult: 2 },
    volume: { enabled: true, maPeriods: [20] },
    atr: { enabled: true, period: 14 },
  },
  M15: {
    ema: { enabled: true, periods: [50, 1280] },
    boll: { enabled: true, period: 20, mult: 2 },
    volume: { enabled: true, maPeriods: [20] },
    atr: { enabled: true, period: 14 },
  },
  // RM：状态机马丁格尔，展示 EMA(50,200) / BOLL / ADX / ATR / 量能
  RM: {
    ema: { enabled: true, periods: [50, 200] },
    boll: { enabled: true, period: 20, mult: 2 },
    adx: { enabled: true, period: 14 },
    atr: { enabled: true, period: 14 },
    volume: { enabled: true, maPeriods: [20] },
  },
  // TM1–TM4：4H EMA200 方向 + 15m BOLL / RSI 破轨 + 1H ATR 间距
  TM1: {
    ema: { enabled: true, periods: [50, 200] },
    boll: { enabled: true, period: 20, mult: 2 },
    rsi: { enabled: true, periods: [14] },
    atr: { enabled: true, period: 14 },
  },
  TM2: {
    ema: { enabled: true, periods: [50, 200] },
    boll: { enabled: true, period: 20, mult: 2 },
    rsi: { enabled: true, periods: [14] },
    atr: { enabled: true, period: 14 },
  },
  TM3: {
    ema: { enabled: true, periods: [50, 200] },
    boll: { enabled: true, period: 20, mult: 2 },
    rsi: { enabled: true, periods: [14] },
    atr: { enabled: true, period: 14 },
  },
  TM4: {
    ema: { enabled: true, periods: [50, 200] },
    boll: { enabled: true, period: 20, mult: 2 },
    rsi: { enabled: true, periods: [14] },
    atr: { enabled: true, period: 14 },
  },
  // TM5 / TM6：完整 4H EMA50/200 + ADX 共振
  TM5: {
    ema: { enabled: true, periods: [50, 200] },
    adx: { enabled: true, period: 14 },
    boll: { enabled: true, period: 20, mult: 2 },
    rsi: { enabled: true, periods: [14] },
    atr: { enabled: true, period: 14 },
  },
  TM6: {
    ema: { enabled: true, periods: [50, 200] },
    adx: { enabled: true, period: 14 },
    boll: { enabled: true, period: 20, mult: 2 },
    rsi: { enabled: true, periods: [14] },
    atr: { enabled: true, period: 14 },
  },
  // M12：M9 趋势确认放宽版 + BOLL 宽幅软马丁
  M12: {
    ema: { enabled: true, periods: [50, 1280] },
    volume: { enabled: true, maPeriods: [20] },
    boll: { enabled: true, period: 20, mult: 2 },
  },
};

/** 全部关闭的基底，保证策略页只出现该策略用到的指标 */
const ALL_OFF: IndicatorConfig = {
  ma: { enabled: false, periods: [5, 10, 30] },
  ema: { enabled: false, periods: [5, 10, 30, 60, 120] },
  boll: { enabled: false, period: 20, mult: 2 },
  dc: { enabled: false, period: 20 },
  kc: { enabled: false, period: 20, atrPeriod: 14, mult: 2 },
  ene: { enabled: false, period: 20, pct: 2 },
  sar: { enabled: false, step: 0.02, max: 0.2 },
  ichimoku: { enabled: false },
  alligator: { enabled: false },
  vpvr: { enabled: false },
  volume: { enabled: false, maPeriods: [5, 10] },
  macd: { enabled: false, fast: 12, slow: 26, signal: 9 },
  kdj: { enabled: false, n: 9, k: 3, d: 3 },
  rsi: { enabled: false, periods: [6, 12, 24] },
  cci: { enabled: false, period: 20 },
  adx: { enabled: false, period: 14 },
  atr: { enabled: false, period: 14 },
  td: { enabled: false },
  mavol: { enabled: false, periods: [5, 10] },
};

/**
 * 策略页的图表指标配置：纯展示层，不写入 preferences / localStorage，
 * 切回盘面时直接丢弃，首页仍用用户自己的选择。
 */
export function strategyIndicators(
  strategy:
    | StrategyId
    | 'K1'
    | 'K2'
    | 'T1'
    | 'T2'
    | 'T3'
    | 'M1'
    | 'M2'
    | 'M3'
    | 'M3L'
    | 'M4'
    | 'M5'
    | 'M6'
    | 'M7'
    | 'M8'
    | 'M9'
    | 'M10'
    | 'M11'
    | 'M12'
    | 'M13'
    | 'M14'
    | 'M15'
    | 'RM'
    | 'TM1'
    | 'TM2'
    | 'TM3'
    | 'TM4'
    | 'TM5'
    | 'TM6',
): IndicatorConfig {
  return { ...ALL_OFF, ...PRESETS[strategy] };
}
