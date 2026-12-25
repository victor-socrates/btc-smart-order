import type { Candle } from '../market/types';

/**
 * 策略 A · 区间波段：有状态的震荡区间识别。
 *
 * 区间形成条件：
 * - 当前无有效区间，且 ADX(14) < 25；
 * - 取最近 144 根（36h）K 线的最高价 / 最低价作为区间上沿 / 下沿；
 * - 区间高度在 1×ATR(14) ~ 16×ATR(14) 之间（太窄没波段空间、太宽不像震荡）。
 *
 * 区间延续与失效：
 * - 区间建立后上下沿固定不变；持续根数 = 当前索引 − 区间起点；
 * - 收盘价突破上沿或下沿超过 0.2×ATR(14) 视为区间失效，清零后等待新区间形成。
 */
export const RANGE_ZONE_PARAMS = {
  /** 取最近多少根 K 线的高低点构成区间边界（144 根 15m = 36h） */
  lookback: 144,
  /** 区间至少持续多少根后才允许按边界交易（16 根 = 4h） */
  minDuration: 16,
  /** 允许形成 / 交易区间的 ADX(14) 上限 */
  adxMax: 25,
  /** 区间高度下限（ATR 倍数） */
  minWidthAtr: 1,
  /** 区间高度上限（ATR 倍数） */
  maxWidthAtr: 16,
  /** 收盘突破边界多少 ATR 视为区间失效 */
  breakBufferAtr: 0.2,
  /** 触碰边界带的宽度（占区间高度比例） */
  touchBand: 0.15,
  /** 入场区域：距边界多少区间高度以内 */
  entryBand: 0.2,
  /** 收回边界内侧的最小距离（占区间高度比例） */
  closeBack: 0.04,
  /** 止损放到边界外多少 ATR（越过区间边界一定距离即离场） */
  stopBufferAtr: 1.2,
  /** 止盈目标：从入场侧边界向对侧量多少区间高度（0.5 = 中轴，1 = 对侧边界） */
  targetFraction: 0.52,
  /** ATR 口径的持有上限（96 根 15m = 24h） */
  maxBars: 96,
} as const;

export interface RangeZoneBar {
  upper: number;
  lower: number;
  /** 区间起点 K 线索引 */
  startIndex: number;
  /** 已持续根数（含当根） */
  duration: number;
  /** 区间存续期间触碰过上沿 / 下沿的次数 */
  touchUp: number;
  touchLo: number;
}

/**
 * 逐根计算有状态的震荡区间；结果只依赖当根及之前的数据。
 * 区间不存在或当前无有效 ATR / ADX 时该根为 null。
 */
export function buildRangeZones(
  candles: Candle[],
  atr: number[],
  adx: number[],
): (RangeZoneBar | null)[] {
  const length = candles.length;
  const out = new Array<RangeZoneBar | null>(length).fill(null);
  let zone: {
    upper: number;
    lower: number;
    startIndex: number;
    touchUp: number;
    touchLo: number;
  } | null = null;

  for (let i = 1; i < length; i += 1) {
    const bar = candles[i];
    const atrValue = atr[i];
    const adxValue = adx[i];
    if (!Number.isFinite(atrValue) || atrValue <= 0 || !Number.isFinite(adxValue)) {
      continue;
    }

    // 1) 收盘突破边界 + 缓冲 → 区间失效
    if (zone) {
      const buffer = RANGE_ZONE_PARAMS.breakBufferAtr * atrValue;
      if (bar.close > zone.upper + buffer || bar.close < zone.lower - buffer) {
        zone = null;
      }
    }

    // 2) 无有效区间且 ADX 足够低 → 用最近 lookback 根高低点建立新区间
    if (!zone && i >= RANGE_ZONE_PARAMS.lookback && adxValue < RANGE_ZONE_PARAMS.adxMax) {
      let upper = Number.NEGATIVE_INFINITY;
      let lower = Number.POSITIVE_INFINITY;
      for (let k = i - RANGE_ZONE_PARAMS.lookback + 1; k <= i; k += 1) {
        if (candles[k].high > upper) upper = candles[k].high;
        if (candles[k].low < lower) lower = candles[k].low;
      }
      const height = upper - lower;
      if (
        height >= RANGE_ZONE_PARAMS.minWidthAtr * atrValue &&
        height <= RANGE_ZONE_PARAMS.maxWidthAtr * atrValue
      ) {
        zone = { upper, lower, startIndex: i, touchUp: 0, touchLo: 0 };
      }
    }

    if (!zone) continue;

    // 3) 累计边界触碰次数
    const height = zone.upper - zone.lower;
    if (height > 0) {
      if (bar.high >= zone.upper - RANGE_ZONE_PARAMS.touchBand * height) zone.touchUp += 1;
      if (bar.low <= zone.lower + RANGE_ZONE_PARAMS.touchBand * height) zone.touchLo += 1;
    }

    out[i] = {
      upper: zone.upper,
      lower: zone.lower,
      startIndex: zone.startIndex,
      duration: i - zone.startIndex,
      touchUp: zone.touchUp,
      touchLo: zone.touchLo,
    };
  }

  return out;
}
