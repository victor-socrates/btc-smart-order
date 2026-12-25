/**
 * CCI（顺势指标）：算法与 apps/api/src/signals/indicators.ts 的 cci 保持一致，
 * 前端单独一份是为了在浏览器里按 K 线即时计算。
 *
 * 典型价 TP = (最高 + 最低 + 收盘) ÷ 3；
 * CCI = (TP − TP 的 period 期均线) ÷ (0.015 × 同期平均绝对偏差)。
 */
interface Bar {
  high: number;
  low: number;
  close: number;
}

export function cciSeries(candles: Bar[], period = 20): (number | null)[] {
  const out = new Array<number | null>(candles.length).fill(null);
  if (period < 1 || candles.length < period) return out;

  const typical = candles.map((candle) => (candle.high + candle.low + candle.close) / 3);
  for (let i = period - 1; i < candles.length; i += 1) {
    let sum = 0;
    for (let k = i - period + 1; k <= i; k += 1) sum += typical[k];
    const mean = sum / period;
    let deviation = 0;
    for (let k = i - period + 1; k <= i; k += 1) {
      deviation += Math.abs(typical[k] - mean);
    }
    deviation /= period;
    out[i] =
      deviation === 0 ? 0 : (typical[i] - mean) / (0.015 * deviation);
  }
  return out;
}
