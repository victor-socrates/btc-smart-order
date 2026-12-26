import type { Timeframe } from '@/types/market';

/** 跨周期 EMA：在更大的时间周期上计算 EMA，再叠加到当前图表（例如 15m 图上显示 4H EMA80） */
export interface EmaHigherTimeframe {
  enabled: boolean;
  /** 计算所用的大周期 */
  timeframe: Timeframe;
  /** 大周期上的 EMA 周期 */
  period: number;
}

export interface IndicatorConfig {
  ma: { enabled: boolean; periods: number[] };
  ema: { enabled: boolean; periods: number[]; htf?: EmaHigherTimeframe };
  boll: { enabled: boolean; period: number; mult: number };
  dc: { enabled: boolean; period: number };
  kc: { enabled: boolean; period: number; atrPeriod: number; mult: number };
  ene: { enabled: boolean; period: number; pct: number };
  sar: { enabled: boolean; step: number; max: number };
  ichimoku: { enabled: boolean };
  alligator: { enabled: boolean };
  vpvr: { enabled: boolean };
  volume: { enabled: boolean; maPeriods: number[] };
  macd: { enabled: boolean; fast: number; slow: number; signal: number };
  kdj: { enabled: boolean; n: number; k: number; d: number };
  rsi: { enabled: boolean; periods: number[] };
  cci: { enabled: boolean; period: number };
  adx: { enabled: boolean; period: number };
  atr: { enabled: boolean; period: number };
  td: { enabled: boolean };
  mavol: { enabled: boolean; periods: number[] };
  obv: { enabled: boolean };
}

/** EMA 常用周期候选：设置面板里全部罗列、点击多选，也可以在输入框里自定义其他周期 */
export const EMA_PERIOD_PRESETS = [
  5, 10, 12, 20, 26, 30, 50, 60, 80, 120, 200, 1280,
];

/** 跨周期 EMA 默认值：关闭，默认 4H EMA80 */
export const DEFAULT_EMA_HTF: EmaHigherTimeframe = {
  enabled: false,
  timeframe: '4h',
  period: 80,
};

/** 读取 EMA 的跨周期配置，兼容未存该字段的旧配置与策略预设 */
export function getEmaHtf(ema: IndicatorConfig['ema']): EmaHigherTimeframe {
  return ema.htf ?? DEFAULT_EMA_HTF;
}

/**
 * 默认组合（首次访问，没有本地记录时）：
 * 主图 EMA(5,10,30,60,120)；副图 RSI(6,12,24) + MACD(12,26,9) + KDJ(9,3,3) + 成交量(MA5,MA10)。
 * MA / BOLL / DC / KC / ENE / SAR / 一目均衡表 / 鳄鱼线 / CCI / ADX / TD / MAVOL / OBV 默认关闭，可在底部指标栏或「指标设置」里打开。
 */
export const DEFAULT_INDICATORS: IndicatorConfig = {
  ma: { enabled: false, periods: [5, 10, 30] },
  ema: { enabled: true, periods: [5, 10, 30, 60, 120], htf: { ...DEFAULT_EMA_HTF } },
  boll: { enabled: false, period: 20, mult: 2 },
  dc: { enabled: false, period: 20 },
  kc: { enabled: false, period: 20, atrPeriod: 14, mult: 2 },
  ene: { enabled: false, period: 20, pct: 2 },
  sar: { enabled: false, step: 0.02, max: 0.2 },
  ichimoku: { enabled: false },
  alligator: { enabled: false },
  vpvr: { enabled: false },
  volume: { enabled: true, maPeriods: [5, 10] },
  macd: { enabled: true, fast: 12, slow: 26, signal: 9 },
  kdj: { enabled: true, n: 9, k: 3, d: 3 },
  rsi: { enabled: true, periods: [6, 12, 24] },
  cci: { enabled: false, period: 20 },
  adx: { enabled: false, period: 14 },
  atr: { enabled: false, period: 14 },
  td: { enabled: false },
  mavol: { enabled: false, periods: [5, 10] },
  obv: { enabled: false },
};

/**
 * 本地缓存的指标配置合并：以默认值为底、只覆盖存过的字段，
 * 既尊重用户已有选择，也能在新增指标（如 TD）后自动补齐默认值。
 */
export function normalizeIndicators(input: unknown): IndicatorConfig {
  const source = (input && typeof input === 'object' ? input : {}) as Record<
    string,
    unknown
  >;

  const merge = <K extends keyof IndicatorConfig>(key: K): IndicatorConfig[K] => {
    const base = DEFAULT_INDICATORS[key];
    const saved = source[key];
    if (!saved || typeof saved !== 'object') return base;
    return { ...base, ...(saved as object) } as IndicatorConfig[K];
  };

  return {
    ma: merge('ma'),
    ema: merge('ema'),
    boll: merge('boll'),
    dc: merge('dc'),
    kc: merge('kc'),
    ene: merge('ene'),
    sar: merge('sar'),
    ichimoku: merge('ichimoku'),
    alligator: merge('alligator'),
    vpvr: merge('vpvr'),
    volume: merge('volume'),
    macd: merge('macd'),
    kdj: merge('kdj'),
    rsi: merge('rsi'),
    cci: merge('cci'),
    adx: merge('adx'),
    atr: merge('atr'),
    td: merge('td'),
    mavol: merge('mavol'),
    obv: merge('obv'),
  };
}

/** 把 "5,10,30" 这类输入解析成周期数组（去重、升序，最多 16 条），非法值丢弃 */
export function parsePeriods(text: string, fallback: number[]): number[] {
  const parsed = Array.from(
    new Set(
      text
        .split(/[,，\s]+/)
        .map((item) => Number(item))
        .filter(
          (item) => Number.isInteger(item) && item >= 1 && item <= 2000,
        ),
    ),
  ).sort((a, b) => a - b);
  return parsed.length ? parsed.slice(0, 16) : fallback;
}

/** 数字输入框，非法或越界时回退到原值 */
export function clampInt(
  value: string,
  min: number,
  max: number,
  fallback: number,
): number {
  const parsed = Math.round(Number(value));
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}
