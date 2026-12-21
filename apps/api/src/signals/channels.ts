import type { Candle } from '../market/types';
import { atr, ema, sma } from './indicators';

/**
 * 通道类指标：DC 唐奇安通道、KC 肯特纳通道、ENE 轨道线、SAR 抛物线。
 * BOLL 已在 indicators.ts 里实现，这里只补齐其余四个。
 */

const nan = (length: number) => new Array<number>(length).fill(Number.NaN);

export interface ChannelResult {
  dcUpper: number[];
  dcLower: number[];
  kcUpper: number[];
  kcLower: number[];
  eneUpper: number[];
  eneLower: number[];
}

/** DC 唐奇安 20、KC 肯特纳 EMA20 ± 2×ATR、ENE 轨道 MA20 × (1 ± 2%) */
export function channels(candles: Candle[]): ChannelResult {
  const length = candles.length;
  const closes = candles.map((candle) => candle.close);

  const dcUpper = nan(length);
  const dcLower = nan(length);
  for (let i = 19; i < length; i += 1) {
    let high = Number.NEGATIVE_INFINITY;
    let low = Number.POSITIVE_INFINITY;
    for (let k = i - 19; k <= i; k += 1) {
      high = Math.max(high, candles[k].high);
      low = Math.min(low, candles[k].low);
    }
    dcUpper[i] = high;
    dcLower[i] = low;
  }

  const ema20 = ema(closes, 20);
  const atr14 = atr(candles, 14);
  const kcUpper = nan(length);
  const kcLower = nan(length);
  for (let i = 0; i < length; i += 1) {
    if (Number.isFinite(ema20[i]) && Number.isFinite(atr14[i])) {
      kcUpper[i] = ema20[i] + atr14[i] * 2;
      kcLower[i] = ema20[i] - atr14[i] * 2;
    }
  }

  const ma20 = sma(closes, 20);
  const eneUpper = nan(length);
  const eneLower = nan(length);
  for (let i = 0; i < length; i += 1) {
    if (Number.isFinite(ma20[i])) {
      eneUpper[i] = ma20[i] * 1.02;
      eneLower[i] = ma20[i] * 0.98;
    }
  }

  return { dcUpper, dcLower, kcUpper, kcLower, eneUpper, eneLower };
}

export interface SarResult {
  sar: number[];
  /** 1 = 多头，-1 = 空头 */
  trend: number[];
}

/** 抛物线 SAR：step 0.02，上限 0.2 */
export function parabolicSar(
  candles: Candle[],
  step = 0.02,
  max = 0.2,
): SarResult {
  const length = candles.length;
  const sar = nan(length);
  const trend = new Array<number>(length).fill(0);
  if (length < 3) return { sar, trend };

  let isLong = candles[1].close >= candles[0].close;
  let af = step;
  let extreme = isLong ? candles[0].high : candles[0].low;
  let value = isLong ? candles[0].low : candles[0].high;

  sar[0] = value;
  trend[0] = isLong ? 1 : -1;

  for (let i = 1; i < length; i += 1) {
    let next = value + af * (extreme - value);

    if (isLong) {
      next = Math.min(next, candles[i - 1].low);
      if (i >= 2) next = Math.min(next, candles[i - 2].low);
      if (candles[i].low < next) {
        // 翻空
        isLong = false;
        next = extreme;
        extreme = candles[i].low;
        af = step;
      } else if (candles[i].high > extreme) {
        extreme = candles[i].high;
        af = Math.min(max, af + step);
      }
    } else {
      next = Math.max(next, candles[i - 1].high);
      if (i >= 2) next = Math.max(next, candles[i - 2].high);
      if (candles[i].high > next) {
        // 翻多
        isLong = true;
        next = extreme;
        extreme = candles[i].high;
        af = step;
      } else if (candles[i].low < extreme) {
        extreme = candles[i].low;
        af = Math.min(max, af + step);
      }
    }

    value = next;
    sar[i] = next;
    trend[i] = isLong ? 1 : -1;
  }

  return { sar, trend };
}
