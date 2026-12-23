import type { Candle } from '../market/types';

/**
 * 指标计算：全部基于收盘 K 线本地计算，返回与输入等长的数组，
 * 数据不足的位置填 NaN，由策略侧判断是否可用。
 */

const nan = (length: number) => new Array<number>(length).fill(Number.NaN);

export function sma(values: number[], period: number): number[] {
  const out = nan(values.length);
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values: number[], period: number): number[] {
  const out = nan(values.length);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let prev = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i += 1) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Wilder 平滑：RSI 用 */
function wilder(values: number[], period: number): number[] {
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

export function rsi(closes: number[], period = 14): number[] {
  const gains = closes.map((close, i) =>
    i === 0 ? 0 : Math.max(close - closes[i - 1], 0),
  );
  const losses = closes.map((close, i) =>
    i === 0 ? 0 : Math.max(closes[i - 1] - close, 0),
  );
  const avgGain = wilder(gains, period);
  const avgLoss = wilder(losses, period);
  return closes.map((_, i) => {
    const gain = avgGain[i];
    const loss = avgLoss[i];
    if (!Number.isFinite(gain) || !Number.isFinite(loss)) return Number.NaN;
    if (loss === 0) return 100;
    return 100 - 100 / (1 + gain / loss);
  });
}

export function trueRange(candles: Candle[]): number[] {
  return candles.map((candle, i) => {
    if (i === 0) return candle.high - candle.low;
    const prevClose = candles[i - 1].close;
    return Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - prevClose),
      Math.abs(candle.low - prevClose),
    );
  });
}

export function atr(candles: Candle[], period = 14): number[] {
  return wilder(trueRange(candles), period);
}

/** ADX：只取趋势强度，不取方向 */
export function adx(candles: Candle[], period = 14): number[] {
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

  const tr = wilder(trueRange(candles), period);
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
  const out = nan(candles.length);
  let cursor = 0;
  for (let i = 0; i < dx.length; i += 1) {
    if (!Number.isFinite(dx[i])) continue;
    out[i] = smoothed[cursor];
    cursor += 1;
  }
  return out;
}

export interface DmiResult {
  adx: number[];
  /** +DI（多头方向动量） */
  pdi: number[];
  /** −DI（空头方向动量） */
  mdi: number[];
}

/**
 * DMI：与 adx() 同一套 Wilder 计算，额外返回 +DI / −DI 用于判断趋势方向。
 * 不改变现有 adx() 的输出，供 M8 趋势市信号复用。
 */
export function dmi(candles: Candle[], period = 14): DmiResult {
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

  const tr = wilder(trueRange(candles), period);
  const plus = wilder(plusDm, period);
  const minus = wilder(minusDm, period);
  const pdi = nan(candles.length);
  const mdi = nan(candles.length);
  for (let i = 0; i < candles.length; i += 1) {
    if (!tr[i] || !Number.isFinite(tr[i])) continue;
    if (!Number.isFinite(plus[i]) || !Number.isFinite(minus[i])) continue;
    pdi[i] = (plus[i] / tr[i]) * 100;
    mdi[i] = (minus[i] / tr[i]) * 100;
  }

  const dx = candles.map((_, i) => {
    if (!Number.isFinite(pdi[i]) || !Number.isFinite(mdi[i])) {
      return Number.NaN;
    }
    const sum = pdi[i] + mdi[i];
    if (!sum) return 0;
    return (Math.abs(pdi[i] - mdi[i]) / sum) * 100;
  });

  const valid = dx.filter((value) => Number.isFinite(value));
  const smoothed = wilder(valid, period);
  const adxOut = nan(candles.length);
  let cursor = 0;
  for (let i = 0; i < dx.length; i += 1) {
    if (!Number.isFinite(dx[i])) continue;
    adxOut[i] = smoothed[cursor];
    cursor += 1;
  }
  return { adx: adxOut, pdi, mdi };
}

export interface BollResult {
  mid: number[];
  upper: number[];
  lower: number[];
}

export function boll(closes: number[], period = 20, mult = 2): BollResult {
  const mid = sma(closes, period);
  const upper = nan(closes.length);
  const lower = nan(closes.length);
  for (let i = period - 1; i < closes.length; i += 1) {
    const window = closes.slice(i - period + 1, i + 1);
    const mean = mid[i];
    const variance =
      window.reduce((sum, value) => sum + (value - mean) ** 2, 0) / period;
    const deviation = Math.sqrt(variance);
    upper[i] = mean + mult * deviation;
    lower[i] = mean - mult * deviation;
  }
  return { mid, upper, lower };
}

export interface KdjResult {
  k: number[];
  d: number[];
  j: number[];
}

export function kdj(
  candles: Candle[],
  n = 9,
  kPeriod = 3,
  dPeriod = 3,
): KdjResult {
  const k = nan(candles.length);
  const d = nan(candles.length);
  const j = nan(candles.length);
  let prevK = 50;
  let prevD = 50;

  for (let i = 0; i < candles.length; i += 1) {
    if (i < n - 1) continue;
    const window = candles.slice(i - n + 1, i + 1);
    const highest = Math.max(...window.map((c) => c.high));
    const lowest = Math.min(...window.map((c) => c.low));
    const rsv = highest === lowest ? 50 : ((candles[i].close - lowest) / (highest - lowest)) * 100;
    prevK = ((kPeriod - 1) * prevK + rsv) / kPeriod;
    prevD = ((dPeriod - 1) * prevD + prevK) / dPeriod;
    k[i] = prevK;
    d[i] = prevD;
    j[i] = 3 * prevK - 2 * prevD;
  }

  return { k, d, j };
}

export interface MacdResult {
  dif: number[];
  dea: number[];
  /** 国内习惯：柱体 = (DIF - DEA) × 2 */
  hist: number[];
}

export function macd(
  closes: number[],
  fast = 12,
  slow = 26,
  signal = 9,
): MacdResult {
  const fastEma = ema(closes, fast);
  const slowEma = ema(closes, slow);
  const dif = closes.map((_, i) =>
    Number.isFinite(fastEma[i]) && Number.isFinite(slowEma[i])
      ? fastEma[i] - slowEma[i]
      : Number.NaN,
  );
  const valid = dif.filter((value) => Number.isFinite(value));
  const deaValid = ema(valid, signal);
  const dea = nan(closes.length);
  let cursor = 0;
  for (let i = 0; i < dif.length; i += 1) {
    if (!Number.isFinite(dif[i])) continue;
    dea[i] = deaValid[cursor];
    cursor += 1;
  }
  const hist = closes.map((_, i) => {
    if (!Number.isFinite(dif[i]) || !Number.isFinite(dea[i])) return Number.NaN;
    return (dif[i] - dea[i]) * 2;
  });
  return { dif, dea, hist };
}

export function cci(candles: Candle[], period = 20): number[] {
  const typical = candles.map((c) => (c.high + c.low + c.close) / 3);
  const mid = sma(typical, period);
  const out = nan(candles.length);
  for (let i = period - 1; i < candles.length; i += 1) {
    const window = typical.slice(i - period + 1, i + 1);
    const mean = mid[i];
    const deviation =
      window.reduce((sum, value) => sum + Math.abs(value - mean), 0) / period;
    out[i] = deviation === 0 ? 0 : (typical[i] - mean) / (0.015 * deviation);
  }
  return out;
}

export function obv(candles: Candle[]): number[] {
  const out = nan(candles.length);
  let total = 0;
  candles.forEach((candle, i) => {
    if (i > 0) {
      if (candle.close > candles[i - 1].close) total += candle.volume;
      else if (candle.close < candles[i - 1].close) total -= candle.volume;
    }
    out[i] = total;
  });
  return out;
}
