import type { Candle } from '../market/types';
import { sma } from './indicators';

/**
 * 量价类指标：VPVR 成交量分布、筹码分布、大额成交 / 主力大单 / 承接深度代理。
 *
 * 说明：历史回测拿不到逐笔成交与盘口快照，因此
 * 「大额成交」「主力大单」「全量深度」用 K 线自身的量价结构做代理，
 * 保证回测与实时用的是同一套可复算的口径。
 */

const nan = (length: number) => new Array<number>(length).fill(Number.NaN);

export interface ProfileResult {
  /** 成交量最大价位（Point of Control） */
  poc: number[];
  /** 价值区上沿：从 POC 向两侧扩张到覆盖 70% 成交量的上边界 */
  vah: number[];
  /** 价值区下沿 */
  val: number[];
}

/**
 * VPVR：滚动 window 根 K 线按价格分桶，用典型价把成交量归桶，
 * 取量最大的桶为 POC，再向两侧扩张到累计 70% 得到 VAH / VAL。
 */
export function volumeProfile(
  candles: Candle[],
  window = 96,
  bins = 24,
): ProfileResult {
  const length = candles.length;
  const poc = nan(length);
  const vah = nan(length);
  const val = nan(length);
  if (length < window) return { poc, vah, val };

  const volume = new Float64Array(bins);

  for (let i = window - 1; i < length; i += 1) {
    let high = Number.NEGATIVE_INFINITY;
    let low = Number.POSITIVE_INFINITY;
    for (let k = i - window + 1; k <= i; k += 1) {
      high = Math.max(high, candles[k].high);
      low = Math.min(low, candles[k].low);
    }
    const span = high - low;
    if (!(span > 0)) continue;

    volume.fill(0);
    for (let k = i - window + 1; k <= i; k += 1) {
      const bar = candles[k];
      const typical = (bar.high + bar.low + bar.close) / 3;
      let bin = Math.floor(((typical - low) / span) * bins);
      if (bin < 0) bin = 0;
      if (bin >= bins) bin = bins - 1;
      volume[bin] += bar.volume;
    }

    let total = 0;
    let maxBin = 0;
    for (let b = 0; b < bins; b += 1) {
      total += volume[b];
      if (volume[b] > volume[maxBin]) maxBin = b;
    }
    if (!(total > 0)) continue;

    const target = total * 0.7;
    let covered = volume[maxBin];
    let lower = maxBin;
    let upper = maxBin;
    while (covered < target && (lower > 0 || upper < bins - 1)) {
      const left = lower > 0 ? volume[lower - 1] : -1;
      const right = upper < bins - 1 ? volume[upper + 1] : -1;
      if (right >= left) {
        upper += 1;
        covered += volume[upper];
      } else {
        lower -= 1;
        covered += volume[lower];
      }
    }

    const binSize = span / bins;
    poc[i] = low + (maxBin + 0.5) * binSize;
    val[i] = low + lower * binSize;
    vah[i] = low + (upper + 1) * binSize;
  }

  return { poc, vah, val };
}

export interface ChipResult {
  /** 平均持仓成本（成交量加权的典型价） */
  avgCost: number[];
  /** 获利盘比例：成本低于当前收盘价的筹码占比 0–1 */
  profitRatio: number[];
}

/** 筹码分布：滚动 window 根 K 线的成本分布，给出平均成本与获利盘比例 */
export function chipDistribution(
  candles: Candle[],
  window = 480,
  bins = 40,
): ChipResult {
  const length = candles.length;
  const avgCost = nan(length);
  const profitRatio = nan(length);
  if (length < window) return { avgCost, profitRatio };

  const volume = new Float64Array(bins);

  for (let i = window - 1; i < length; i += 1) {
    let high = Number.NEGATIVE_INFINITY;
    let low = Number.POSITIVE_INFINITY;
    let sumPriceVolume = 0;
    let sumVolume = 0;
    for (let k = i - window + 1; k <= i; k += 1) {
      const bar = candles[k];
      high = Math.max(high, bar.high);
      low = Math.min(low, bar.low);
      const typical = (bar.high + bar.low + bar.close) / 3;
      sumPriceVolume += typical * bar.volume;
      sumVolume += bar.volume;
    }
    if (!(sumVolume > 0) || !(high > low)) continue;
    avgCost[i] = sumPriceVolume / sumVolume;

    const span = high - low;
    volume.fill(0);
    for (let k = i - window + 1; k <= i; k += 1) {
      const bar = candles[k];
      const typical = (bar.high + bar.low + bar.close) / 3;
      let bin = Math.floor(((typical - low) / span) * bins);
      if (bin < 0) bin = 0;
      if (bin >= bins) bin = bins - 1;
      volume[bin] += bar.volume;
    }

    // 当前价以下的筹码（按桶边界插值）即为获利盘
    const cut = ((candles[i].close - low) / span) * bins;
    let below = 0;
    for (let b = 0; b < bins; b += 1) {
      if (b + 1 <= cut) below += volume[b];
      else if (b < cut) below += volume[b] * (cut - b);
    }
    profitRatio[i] = below / sumVolume;
  }

  return { avgCost, profitRatio };
}

export interface FlowResult {
  /** 本根主动买卖净额代理：收盘在当根区间的位置（−1~1）乘成交量 */
  delta: number[];
  /** 滚动 window 根内「放量 ≥2× 均量」的大单净额合计 */
  mainDelta: number[];
  /** 滚动 window 根的买盘承接占比 0–1（收盘越靠区间上沿，承接越强） */
  buyRatio: number[];
}

/**
 * 订单流代理：
 * - 单根 delta = 收盘位置 × 成交量，用来近似主动买卖力量；
 * - 主力大单只统计放量 2× 以上的那几根；
 * - 全量深度用近 window 根的承接占比代理，表示买盘吃掉卖压的强度。
 */
export function orderFlow(candles: Candle[], window = 12): FlowResult {
  const length = candles.length;
  const delta = nan(length);
  const mainDelta = nan(length);
  const buyRatio = nan(length);

  const volumes = candles.map((candle) => candle.volume);
  const volMa20 = sma(volumes, 20);

  for (let i = 0; i < length; i += 1) {
    const bar = candles[i];
    const span = bar.high - bar.low;
    if (!(span > 0)) continue;
    delta[i] = (((bar.close - bar.low) / span) * 2 - 1) * bar.volume;
  }

  for (let i = window - 1; i < length; i += 1) {
    let main = 0;
    let absorption = 0;
    let total = 0;
    for (let k = i - window + 1; k <= i; k += 1) {
      const bar = candles[k];
      const span = bar.high - bar.low;
      total += bar.volume;
      if (span > 0) {
        absorption += bar.volume * ((bar.close - bar.low) / span);
      }
      if (Number.isFinite(delta[k]) && Number.isFinite(volMa20[k]) && bar.volume >= volMa20[k] * 2) {
        main += delta[k];
      }
    }
    if (!(total > 0)) continue;
    mainDelta[i] = main;
    buyRatio[i] = absorption / total;
  }

  return { delta, mainDelta, buyRatio };
}
