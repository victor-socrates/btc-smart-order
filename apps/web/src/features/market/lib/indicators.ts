export interface IndicatorConfig {
  ma: { enabled: boolean; periods: number[] };
  ema: { enabled: boolean; periods: number[] };
  boll: { enabled: boolean; period: number; mult: number };
  volume: { enabled: boolean; maPeriods: number[] };
  macd: { enabled: boolean; fast: number; slow: number; signal: number };
  kdj: { enabled: boolean; n: number; k: number; d: number };
  rsi: { enabled: boolean; periods: number[] };
}

/**
 * 默认组合：主图 EMA(5,10,30,60,120)，副图 MACD(12,26,9) + 成交量(MA5,MA10)。
 * MA / BOLL / KDJ / RSI 默认关闭，可在「指标设置」里一键打开。
 */
export const DEFAULT_INDICATORS: IndicatorConfig = {
  ma: { enabled: false, periods: [5, 10, 30] },
  ema: { enabled: true, periods: [5, 10, 30, 60, 120] },
  boll: { enabled: false, period: 20, mult: 2 },
  volume: { enabled: true, maPeriods: [5, 10] },
  macd: { enabled: true, fast: 12, slow: 26, signal: 9 },
  kdj: { enabled: false, n: 9, k: 3, d: 3 },
  rsi: { enabled: false, periods: [6, 12, 24] },
};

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
