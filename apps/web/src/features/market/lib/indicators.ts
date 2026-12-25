export interface IndicatorConfig {
  ma: { enabled: boolean; periods: number[] };
  ema: { enabled: boolean; periods: number[] };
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
}

/**
 * 默认组合（首次访问，没有本地记录时）：
 * 主图 EMA(5,10,30,60,120)；副图 RSI(6,12,24) + MACD(12,26,9) + KDJ(9,3,3) + 成交量(MA5,MA10)。
 * MA / BOLL / DC / KC / ENE / SAR / 一目均衡表 / 鳄鱼线 / CCI / ADX / TD / MAVOL 默认关闭，可在底部指标栏或「指标设置」里打开。
 */
export const DEFAULT_INDICATORS: IndicatorConfig = {
  ma: { enabled: false, periods: [5, 10, 30] },
  ema: { enabled: true, periods: [5, 10, 30, 60, 120] },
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
  };
}

/** 把 "5,10,30" 这类输入解析成周期数组，非法值丢弃 */
export function parsePeriods(text: string, fallback: number[]): number[] {
  const parsed = text
    .split(/[,，\s]+/)
    .map((item) => Number(item))
    .filter((item) => Number.isFinite(item) && item >= 1 && item <= 500);
  return parsed.length ? parsed.slice(0, 6) : fallback;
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
