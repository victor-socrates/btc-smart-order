/**
 * ADX（平均趋向指数）：算法与 apps/api/src/signals/indicators.ts 的 adx 保持一致，
 * 前端单独一份是为了在浏览器里按 K 线即时计算。
 *
 * +DM / −DM 与真实波幅 TR 各做 period 期 Wilder 平滑，得到 +DI / −DI；
 * DX = |+DI − −DI| ÷ (+DI + −DI) × 100，ADX 是 DX 的 period 期 Wilder 平滑。
 */
interface Bar {
  high: number;
  low: number;
  close: number;
}

const nan = (length: number) => new Array<number>(length).fill(Number.NaN);

function wilder(values: number[], period: number): number[] {
  const out = nan(values.length);
  if (values.length < period) return out;
  let prev =
    values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i += 1) {
    prev = (prev * (period - 1) + values[i]) / period;
    out[i] = prev;
  }
  return out;
}

export function adxSeries(candles: Bar[], period = 14): (number | null)[] {
  const plusDm: number[] = [];
  const minusDm: number[] = [];
  candles.forEach((candle, i) => {
    if (i === 0) {
      plusDm.push(0);
      minusDm.push(0);
      return;
    }
    const up = candle.high - candles[i - 1].high;
    const down = candles[i - 1].low - candle.low;
    plusDm.push(up > down && up > 0 ? up : 0);
    minusDm.push(down > up && down > 0 ? down : 0);
  });

  const trueRange = candles.map((candle, i) => {
    if (i === 0) return candle.high - candle.low;
    const prevClose = candles[i - 1].close;
    return Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - prevClose),
      Math.abs(candle.low - prevClose),
    );
  });

  const tr = wilder(trueRange, period);
  const plus = wilder(plusDm, period);
  const minus = wilder(minusDm, period);

  const dx = candles.map((_, i) => {
    if (!tr[i] || !Number.isFinite(tr[i])) return Number.NaN;
    const plusDi = (plus[i] / tr[i]) * 100;
    const minusDi = (minus[i] / tr[i]) * 100;
    const sum = plusDi + minusDi;
    if (!sum) return 0;
    return (Math.abs(plusDi - minusDi) / sum) * 100;
  });

  // DX 前 period 根是 NaN，先剔除有效段再平滑，否则 NaN 会污染整条序列
  const valid = dx.filter((value) => Number.isFinite(value));
  const smoothed = wilder(valid, period);
  const out = new Array<number | null>(candles.length).fill(null);
  let cursor = 0;
  for (let i = 0; i < dx.length; i += 1) {
    if (!Number.isFinite(dx[i])) continue;
    const value = smoothed[cursor];
    out[i] = Number.isFinite(value) ? value : null;
    cursor += 1;
  }
  return out;
}
