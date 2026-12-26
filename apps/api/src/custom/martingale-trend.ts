import type { MartingaleCandle } from './martingale-engine';
import { ema, sma } from '../signals/indicators';

/**
 * 全站均线趋势统一口径（M3 / M4 系列 / T1 / T2 / T3 / 策略 B）：
 * - 快线：15m EMA50（T2 / MA 口径为 15m MA50），每根 15m 收盘更新；
 * - 慢线：4H EMA80（T2 为 4H MA80），由 16 根 15m 合成完整 4H 柱，只用已收盘 4H 柱计算，盘中保持不变；
 * - 方向：快线 ≥ 慢线做多，快线 < 慢线做空；交叉当根 15m 收盘反手。
 */
export const M4_TREND_FAST_PERIOD = 50;
export const M4_TREND_SLOW_PERIOD = 80;
export const M4_TREND_FAST_LABEL = '15m EMA50';
export const M4_TREND_SLOW_LABEL = '4H EMA80';

const MARTINGALE_BAR_MS = 15 * 60_000;

/**
 * 把 15m K 线合成完整高周期柱并计算 EMA 或 MA，再逐根映射回 15m：
 * - 高周期每根柱必须包含完整 barsPer 根 15m（例如 4H = 16 根），不完整桶丢弃；
 * - completionTs = 该高周期最后一根 15m 的收盘时刻（timestamp + 15m）；
 * - 在第 i 根 15m 收盘时，只使用 completionTs ≤ 该根收盘时刻的最后一根高周期均线，无未来函数。
 */
export function buildHtfSeries(
  candles: MartingaleCandle[],
  htfMinutes: number,
  period: number,
  kind: 'ema' | 'ma' = 'ema',
): number[] {
  const span = htfMinutes * 60_000;
  const barsPer = Math.round(span / MARTINGALE_BAR_MS);
  const length = candles.length;
  const out = new Array<number>(length).fill(Number.NaN);
  if (!candles.length || !(barsPer > 0) || !(period > 0)) return out;
  const groups = new Map<number, number[]>();
  for (let i = 0; i < length; i += 1) {
    const key = Math.floor(candles[i].timestamp / span) * span;
    const list = groups.get(key);
    if (list) list.push(i);
    else groups.set(key, [i]);
  }
  const htfBars: { completionTs: number; close: number }[] = [];
  for (const [, indices] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    if (indices.length !== barsPer) continue;
    const last = indices[indices.length - 1];
    htfBars.push({
      completionTs: candles[last].timestamp + MARTINGALE_BAR_MS,
      close: candles[last].close,
    });
  }
  if (!htfBars.length) return out;
  const htfCloses = htfBars.map((bar) => bar.close);
  const htfAverage = kind === 'ma' ? sma(htfCloses, period) : ema(htfCloses, period);
  let pointer = -1;
  for (let i = 0; i < length; i += 1) {
    const knownAt = candles[i].timestamp + MARTINGALE_BAR_MS;
    while (
      pointer + 1 < htfBars.length &&
      htfBars[pointer + 1].completionTs <= knownAt
    ) {
      pointer += 1;
    }
    if (pointer >= 0) out[i] = htfAverage[pointer];
  }
  return out;
}

export function buildHtfEmaSeries(
  candles: MartingaleCandle[],
  htfMinutes: number,
  period: number,
): number[] {
  return buildHtfSeries(candles, htfMinutes, period, 'ema');
}

export function buildHtfSmaSeries(
  candles: MartingaleCandle[],
  htfMinutes: number,
  period: number,
): number[] {
  return buildHtfSeries(candles, htfMinutes, period, 'ma');
}

/**
 * M8 趋势市信号（三档可选），全部只用当根及之前已收盘 15m 数据：
 * - early：标准 8b 早识别均衡版（量比≥2 + 实体≥40% + 突破前一根高/低 +
 *   前 2 根无反向放量≥2 + ADX≥25 且 DI 同向）
 * - accurate：标准 6 最高正确率版（24h VWAP 偏离≥1.5% + OBV 创 20 根新高/低 +
 *   ATR%>20 根均线 + 排除 V 反插针上下文）
 * - two_stage：标准 8b 且（标准 6 或标准 7d：OBV 20 新高/低 + RSI≥60/≤40 + ADX≥20）
 * - steady：标准 7d 稳健版（OBV 创 20 根新高/低 + RSI≥60/≤40 + ADX≥20）
 *
 * 公式与 docs/trend-regime-review-2026-12-23.md 口径一致。
 */
export type MartingaleTrendMode =
  | 'early'
  | 'accurate'
  | 'two_stage'
  | 'steady';

export interface MartingaleTrendFlags {
  up: boolean[];
  down: boolean[];
}

export interface MartingaleTrendInputs {
  mode: MartingaleTrendMode;
  /** ATR(14)，绝对价格 */
  atr: number[];
  /** ADX(14) */
  adx: number[];
  /** +DI(14) */
  pdi: number[];
  /** −DI(14) */
  mdi: number[];
  /** RSI(14) */
  rsi: number[];
  /** accurate 口径的价格相对 24h VWAP 偏离阈值（%），默认 1.5 */
  accurateVwapThreshold?: number;
}

/** 前 100 根仅预热：96 根 VWAP、OBV 20、ATR% 20 均线都需要完整窗口 */
const START_INDEX = 100;
const VOLUME_LOOKBACK = 20;
const VWAP_LOOKBACK = 96;
const OBV_LOOKBACK = 20;
const ATR_MA_LOOKBACK = 20;

const isFinitePositive = (value: number) =>
  Number.isFinite(value) && value > 0;

export function buildTrendFlags(
  candles: MartingaleCandle[],
  inputs: MartingaleTrendInputs,
): MartingaleTrendFlags {
  const {
    mode,
    atr,
    adx,
    pdi,
    mdi,
    rsi,
    accurateVwapThreshold = 1.5,
  } = inputs;
  const length = candles.length;
  const up = new Array<boolean>(length).fill(false);
  const down = new Array<boolean>(length).fill(false);
  if (length <= START_INDEX) return { up, down };

  const closes = candles.map((candle) => candle.close);
  const opens = candles.map((candle) => candle.open);
  const highs = candles.map((candle) => candle.high);
  const lows = candles.map((candle) => candle.low);
  const volumes = candles.map((candle) => candle.volume);

  // 量比：当根成交量 ÷ 前 20 根均量（不含当根）
  const volumeRatio = new Array<number>(length).fill(Number.NaN);
  for (let i = VOLUME_LOOKBACK; i < length; i += 1) {
    let sum = 0;
    for (let j = i - VOLUME_LOOKBACK; j < i; j += 1) {
      sum += volumes[j];
    }
    const mean = sum / VOLUME_LOOKBACK;
    if (mean > 0) volumeRatio[i] = volumes[i] / mean;
  }

  // OBV 及前 20 根新高 / 新低
  const obv = new Array<number>(length).fill(0);
  for (let i = 1; i < length; i += 1) {
    if (closes[i] > closes[i - 1]) obv[i] = obv[i - 1] + volumes[i];
    else if (closes[i] < closes[i - 1]) obv[i] = obv[i - 1] - volumes[i];
    else obv[i] = obv[i - 1];
  }
  const obvNewHigh = new Array<boolean>(length).fill(false);
  const obvNewLow = new Array<boolean>(length).fill(false);
  for (let i = OBV_LOOKBACK; i < length; i += 1) {
    let max = Number.NEGATIVE_INFINITY;
    let min = Number.POSITIVE_INFINITY;
    for (let j = i - OBV_LOOKBACK; j < i; j += 1) {
      if (obv[j] > max) max = obv[j];
      if (obv[j] < min) min = obv[j];
    }
    obvNewHigh[i] = obv[i] > max;
    obvNewLow[i] = obv[i] < min;
  }

  // 24h（96 根 15m）滚动 VWAP 偏离（%）
  const vwapDeviation = new Array<number>(length).fill(Number.NaN);
  let priceVolumeSum = 0;
  let volumeSum = 0;
  for (let i = 0; i < length; i += 1) {
    const typical = (highs[i] + lows[i] + closes[i]) / 3;
    priceVolumeSum += typical * volumes[i];
    volumeSum += volumes[i];
    if (i >= VWAP_LOOKBACK) {
      const old = i - VWAP_LOOKBACK;
      const oldTypical = (highs[old] + lows[old] + closes[old]) / 3;
      priceVolumeSum -= oldTypical * volumes[old];
      volumeSum -= volumes[old];
    }
    if (i >= VWAP_LOOKBACK - 1 && volumeSum > 0) {
      const vwap = priceVolumeSum / volumeSum;
      vwapDeviation[i] = (closes[i] / vwap - 1) * 100;
    }
  }

  // ATR% 与近 20 根（含当根）ATR% 均线
  const atrPct = new Array<number>(length).fill(Number.NaN);
  for (let i = 0; i < length; i += 1) {
    if (isFinitePositive(atr[i]) && closes[i] > 0) {
      atrPct[i] = (atr[i] / closes[i]) * 100;
    }
  }
  const atrPctMa = new Array<number>(length).fill(Number.NaN);
  for (let i = ATR_MA_LOOKBACK - 1; i < length; i += 1) {
    let sum = 0;
    let count = 0;
    for (let j = i - ATR_MA_LOOKBACK + 1; j <= i; j += 1) {
      if (Number.isFinite(atrPct[j])) {
        sum += atrPct[j];
        count += 1;
      }
    }
    if (count >= 15) atrPctMa[i] = sum / count;
  }

  // K 线方向与实体占比
  const bodyDirection = new Array<number>(length).fill(0);
  const bodyRatio = new Array<number>(length).fill(Number.NaN);
  for (let i = 0; i < length; i += 1) {
    const range = highs[i] - lows[i];
    if (range > 0) bodyRatio[i] = Math.abs(closes[i] - opens[i]) / range;
    if (closes[i] > opens[i]) bodyDirection[i] = 1;
    else if (closes[i] < opens[i]) bodyDirection[i] = -1;
  }

  // V 反插针上下文：当前反向放量反弹 / 回落，打回前 1–3 根反向放量 K 线开盘价
  const ctxUp = new Array<boolean>(length).fill(false);
  const ctxDown = new Array<boolean>(length).fill(false);
  for (let i = 3; i < length; i += 1) {
    const ratio = volumeRatio[i];
    if (!Number.isFinite(ratio) || ratio < 1.5) continue;
    if (bodyDirection[i] > 0) {
      for (let k = 1; k <= 3; k += 1) {
        const j = i - k;
        if (
          bodyDirection[j] < 0 &&
          Number.isFinite(volumeRatio[j]) &&
          volumeRatio[j] >= 2 &&
          closes[i] >= opens[j]
        ) {
          ctxUp[i] = true;
          break;
        }
      }
    } else if (bodyDirection[i] < 0) {
      for (let k = 1; k <= 3; k += 1) {
        const j = i - k;
        if (
          bodyDirection[j] > 0 &&
          Number.isFinite(volumeRatio[j]) &&
          volumeRatio[j] >= 2 &&
          closes[i] <= opens[j]
        ) {
          ctxDown[i] = true;
          break;
        }
      }
    }
  }

  for (let i = START_INDEX; i < length; i += 1) {
    const ratio = volumeRatio[i];
    const body = bodyRatio[i];
    const direction = bodyDirection[i];

    // 前 2 根内没有反方向的放量≥2× K 线（no_opp_vol2）
    let priorOppositeVolumeUp = false;
    let priorOppositeVolumeDown = false;
    for (let k = 1; k <= 2; k += 1) {
      const j = i - k;
      if (j < 0) continue;
      if (!Number.isFinite(volumeRatio[j]) || volumeRatio[j] < 2) continue;
      if (bodyDirection[j] < 0) priorOppositeVolumeUp = true;
      if (bodyDirection[j] > 0) priorOppositeVolumeDown = true;
    }

    const adxValue = adx[i];
    const pdiValue = pdi[i];
    const mdiValue = mdi[i];
    const adxEnoughEarly =
      Number.isFinite(adxValue) && adxValue >= 25;
    const adxEnoughAccurate =
      Number.isFinite(adxValue) && adxValue >= 20;

    const earlyUp =
      Number.isFinite(ratio) &&
      ratio >= 2 &&
      Number.isFinite(body) &&
      body >= 0.4 &&
      direction > 0 &&
      closes[i] > highs[i - 1] &&
      !priorOppositeVolumeUp &&
      adxEnoughEarly &&
      Number.isFinite(pdiValue) &&
      Number.isFinite(mdiValue) &&
      pdiValue > mdiValue;
    const earlyDown =
      Number.isFinite(ratio) &&
      ratio >= 2 &&
      Number.isFinite(body) &&
      body >= 0.4 &&
      direction < 0 &&
      closes[i] < lows[i - 1] &&
      !priorOppositeVolumeDown &&
      adxEnoughEarly &&
      Number.isFinite(pdiValue) &&
      Number.isFinite(mdiValue) &&
      mdiValue > pdiValue;

    const atrPctValue = atrPct[i];
    const atrMaValue = atrPctMa[i];
    const atrExpanding =
      Number.isFinite(atrPctValue) &&
      Number.isFinite(atrMaValue) &&
      atrPctValue > atrMaValue;
    const vwapDev = vwapDeviation[i];
    const accurateUp =
      Number.isFinite(vwapDev) &&
      vwapDev >= accurateVwapThreshold &&
      obvNewHigh[i] &&
      atrExpanding &&
      !ctxUp[i];
    const accurateDown =
      Number.isFinite(vwapDev) &&
      vwapDev <= -accurateVwapThreshold &&
      obvNewLow[i] &&
      atrExpanding &&
      !ctxDown[i];

    const rsiValue = rsi[i];
    const stage7dUp =
      adxEnoughAccurate &&
      obvNewHigh[i] &&
      Number.isFinite(rsiValue) &&
      rsiValue >= 60;
    const stage7dDown =
      adxEnoughAccurate &&
      obvNewLow[i] &&
      Number.isFinite(rsiValue) &&
      rsiValue <= 40;

    let signalUp = false;
    let signalDown = false;
    if (mode === 'early') {
      signalUp = earlyUp;
      signalDown = earlyDown;
    } else if (mode === 'accurate') {
      signalUp = accurateUp;
      signalDown = accurateDown;
    } else if (mode === 'steady') {
      signalUp = stage7dUp;
      signalDown = stage7dDown;
    } else {
      signalUp = earlyUp && (accurateUp || stage7dUp);
      signalDown = earlyDown && (accurateDown || stage7dDown);
    }

    if (signalUp && !signalDown) up[i] = true;
    else if (signalDown && !signalUp) down[i] = true;
  }

  return { up, down };
}
