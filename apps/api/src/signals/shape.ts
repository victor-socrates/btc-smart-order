import type { Candle } from '../market/types';

/**
 * 形态类指标：Ichimoku 一目均衡表 与 Alligator 鳄鱼线。
 * 全部基于已收盘 K 线计算，输出与输入等长，数据不足处填 NaN。
 */

const nan = (length: number) => new Array<number>(length).fill(Number.NaN);

function highest(candles: Candle[], index: number, period: number): number {
  let value = Number.NEGATIVE_INFINITY;
  for (let i = index - period + 1; i <= index; i += 1) {
    value = Math.max(value, candles[i].high);
  }
  return value;
}

function lowest(candles: Candle[], index: number, period: number): number {
  let value = Number.POSITIVE_INFINITY;
  for (let i = index - period + 1; i <= index; i += 1) {
    value = Math.min(value, candles[i].low);
  }
  return value;
}

export interface IchimokuResult {
  tenkan: number[];
  kijun: number[];
  /** 先行带 A，已按 26 根向前平移，可直接与当前收盘比较 */
  senkouA: number[];
  /** 先行带 B，同样已平移 */
  senkouB: number[];
}

/** 一目均衡表：9 / 26 / 52，先行带前移 26 根 */
export function ichimoku(candles: Candle[]): IchimokuResult {
  const length = candles.length;
  const tenkan = nan(length);
  const kijun = nan(length);
  const senkouA = nan(length);
  const senkouB = nan(length);
  const shift = 26;

  for (let i = 0; i < length; i += 1) {
    if (i >= 8) {
      tenkan[i] = (highest(candles, i, 9) + lowest(candles, i, 9)) / 2;
    }
    if (i >= 25) {
      kijun[i] = (highest(candles, i, 26) + lowest(candles, i, 26)) / 2;
    }
  }

  // 先行带在 i 处展示的是 i - 26 时算出的值
  for (let i = shift; i < length; i += 1) {
    const source = i - shift;
    if (Number.isFinite(tenkan[source]) && Number.isFinite(kijun[source])) {
      senkouA[i] = (tenkan[source] + kijun[source]) / 2;
    }
    if (source >= 51) {
      senkouB[i] = (highest(candles, source, 52) + lowest(candles, source, 52)) / 2;
    }
  }

  return { tenkan, kijun, senkouA, senkouB };
}

/** 平滑均线（SMMA），用于鳄鱼线 */
function smma(values: number[], period: number): number[] {
  const out = nan(values.length);
  if (values.length < period) return out;
  let prev = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i += 1) {
    prev = (prev * (period - 1) + values[i]) / period;
    out[i] = prev;
  }
  return out;
}

export interface AlligatorResult {
  /** 颚（13, 前移 8） */
  jaw: number[];
  /** 齿（8, 前移 5） */
  teeth: number[];
  /** 唇（5, 前移 3） */
  lips: number[];
}

/** 鳄鱼线：中位价 (H+L)/2 的 SMMA，并分别向前平移 */
export function alligator(candles: Candle[]): AlligatorResult {
  const length = candles.length;
  const median = candles.map((candle) => (candle.high + candle.low) / 2);

  const jawRaw = smma(median, 13);
  const teethRaw = smma(median, 8);
  const lipsRaw = smma(median, 5);

  const jaw = nan(length);
  const teeth = nan(length);
  const lips = nan(length);

  for (let i = 0; i < length; i += 1) {
    if (i >= 8) jaw[i] = jawRaw[i - 8];
    if (i >= 5) teeth[i] = teethRaw[i - 5];
    if (i >= 3) lips[i] = lipsRaw[i - 3];
  }

  return { jaw, teeth, lips };
}
