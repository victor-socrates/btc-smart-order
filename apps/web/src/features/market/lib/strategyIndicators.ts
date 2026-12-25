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
  | 'RM',
  Partial<IndicatorConfig>
> = {
  // A：区间波段只用 ADX(14) 判断能否建立区间，其余指标可在底部指标栏自行开启
  A: {
    adx: { enabled: true, period: 14 },
  },
  // B：EMA(20,60) + MACD + KDJ + 量能 1.2×MA10 + ADX(14)
  B: {
    ema: { enabled: true, periods: [20, 60] },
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
  // T1：EMA 双均线趋势反手，主图只展示 EMA(20,60)
  T1: {
    ema: { enabled: true, periods: [20, 60] },
  },
  // T2：MA 双均线趋势反手，主图只展示 MA(20,60)
  T2: {
    ma: { enabled: true, periods: [20, 60] },
  },
  // T3：滞回带 / 长周期对照，主图展示 EMA 快慢线参考
  T3: {
    ema: { enabled: true, periods: [20, 60, 120, 200] },
  },
  // M1 / M2：经典与软马丁只用 K 线高低收，不叠加图表指标
  M1: {},
  M2: {},
  // M3：ATR 动态间距 + EMA20/60 多空双向，主图只展示 EMA(20,60) 两条线
  M3: {
    ema: { enabled: true, periods: [20, 60] },
  },
  // M3L：固定做多，ATR 只参与算法间距计算，不叠加图表指标
  M3L: {},
  // M4：趋势过滤 2x 马丁，主图开 EMA(20,60)
  M4: {
    ema: { enabled: true, periods: [20, 60] },
  },
  // M5：M4 的交叉反手变体，同样使用 EMA(20,60)
  M5: {
    ema: { enabled: true, periods: [20, 60] },
  },
  // M6：突破止损 C2 主组合，EMA(20,60) 判方向 + KDJ(9,3,3) 参与突破过滤
  M6: {
    ema: { enabled: true, periods: [20, 60] },
    kdj: { enabled: true, n: 9, k: 3, d: 3 },
  },
  // M7：突破止损 C6 强档，口径与 M6 一致
  M7: {
    ema: { enabled: true, periods: [20, 60] },
    kdj: { enabled: true, n: 9, k: 3, d: 3 },
  },
  // M8：趋势市止损反手，主图保留 EMA(20,60)，ADX/RSI 参与趋势判定
  M8: {
    ema: { enabled: true, periods: [20, 60] },
    adx: { enabled: true, period: 14 },
    rsi: { enabled: true, periods: [14] },
  },
  // M9：EMA 交叉反手 + 标准 6 趋势确认放宽版，展示 EMA(20,60) 与量能
  M9: {
    ema: { enabled: true, periods: [20, 60] },
    volume: { enabled: true, maPeriods: [20] },
  },
  // M10：BOLL 带宽分位闸门 + EMA(20,60) 方向过滤
  M10: {
    ema: { enabled: true, periods: [20, 60] },
    boll: { enabled: true, period: 20, mult: 2 },
  },
  // M11：M9 的 BOLL 倍率切换变体，EMA + 量能（标准 6 放宽确认）+ BOLL
  M11: {
    ema: { enabled: true, periods: [20, 60] },
    volume: { enabled: true, maPeriods: [20] },
    boll: { enabled: true, period: 20, mult: 2 },
  },
  // M13 / M14 / M15：M4 系列精选混合方案，展示 EMA20/60 + BOLL + 量能 + ATR
  M13: {
    ema: { enabled: true, periods: [20, 60] },
    boll: { enabled: true, period: 20, mult: 2 },
    volume: { enabled: true, maPeriods: [20] },
    atr: { enabled: true, period: 14 },
  },
  M14: {
    ema: { enabled: true, periods: [20, 60] },
    boll: { enabled: true, period: 20, mult: 2 },
    volume: { enabled: true, maPeriods: [20] },
    atr: { enabled: true, period: 14 },
  },
  M15: {
    ema: { enabled: true, periods: [20, 60] },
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
  // M12：M9 趋势确认放宽版 + BOLL 宽幅软马丁
  M12: {
    ema: { enabled: true, periods: [20, 60] },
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
    | 'RM',
): IndicatorConfig {
  return { ...ALL_OFF, ...PRESETS[strategy] };
}
