import type { Candle } from '../market/types';
import { boll, sma } from '../signals/indicators';

/**
 * 市场状态判定：不只看 ADX，把三项各投一票再合并。
 * - ADX(14)：≥ 25 视为有趋势
 * - 布林带宽 (上轨 − 下轨) / 中轨：在最近 96 根（1 天）中的分位 ≥ 60% 视为波动扩张
 * - 价格偏离度 |收盘 − MA20| / ATR(14)：在最近 96 根中的分位 ≥ 60% 视为偏离放大
 * 三项里 ≥ 2 票落在趋势即为趋势市，否则为震荡市。
 * 全部分位只用当前根及之前的数据计算，不使用未来数据。
 */

export type MarketRegime = 'range' | 'trend';

/** 策略适用的市况：range 只在震荡市开仓，trend 只在趋势市开仓，both 不限 */
export type RegimeApplicability = 'range' | 'trend' | 'both';

/** 所有策略页共用的市场状态口径说明，前端直接展示这段文字 */
export const MARKET_REGIME_RULE =
  '市场状态口径（成交明细「市场」列）：ADX(14) ≥ 25、布林带宽在近 96 根的分位 ≥ 60%、价格偏离 MA20 的 ATR 倍数在近 96 根的分位 ≥ 60%，三项中 ≥ 2 项成立记为趋势市，否则记为震荡市；三项数值只用开仓那根及之前已收盘的数据计算';

/** 按市况挑策略的诚实提示：这是样本内选择，不保证未来持续 */
export const MARKET_REGIME_OVERFIT_NOTE =
  '按市况给每个策略加开仓闸门，是在同一段历史样本里挑出来的选择（样本内），存在过拟合风险：闸门后的胜率与盈亏净值只代表这段回测，不代表未来仍然有效，更不能据此认为提升可持续';

const ADX_TREND = 25;
const BAND_WINDOW = 96;
const BAND_TREND_PCT = 60;
const DEV_TREND_PCT = 60;
const MIN_SAMPLES = 48;

export interface RegimeEvidence {
  label: MarketRegime;
  /** ADX(14) 原始值与判定 */
  adx: number | null;
  adxTrend: boolean;
  /** 布林带宽与它在最近 96 根中的分位（0–100） */
  bandWidth: number | null;
  bandPct: number | null;
  bandTrend: boolean;
  /** 价格偏离 MA20 的 ATR 倍数与分位（0–100） */
  devAtr: number | null;
  devPct: number | null;
  devTrend: boolean;
  /** 趋势票数 0–3 */
  votes: number;
  /** 展示用文字，例如「趋势 2/3：ADX 31.2≥25 · 带宽分位 72% · 偏离分位 41%」 */
  text: string;
}

export function buildRegimes(
  candles: Candle[],
  adx: number[],
  atr: number[],
): (RegimeEvidence | null)[] {
  const closes = candles.map((candle) => candle.close);
  const bands = boll(closes, 20, 2);
  const ma20 = sma(closes, 20);
  const length = candles.length;

  const bandWidth = new Array<number>(length).fill(Number.NaN);
  const deviation = new Array<number>(length).fill(Number.NaN);
  for (let i = 0; i < length; i += 1) {
    const mid = (bands.upper[i] + bands.lower[i]) / 2;
    if (Number.isFinite(mid) && mid > 0) {
      bandWidth[i] = (bands.upper[i] - bands.lower[i]) / mid;
    }
    if (Number.isFinite(ma20[i]) && Number.isFinite(atr[i]) && atr[i] > 0) {
      deviation[i] = Math.abs(closes[i] - ma20[i]) / atr[i];
    }
  }

  const out: (RegimeEvidence | null)[] = new Array(length).fill(null);
  for (let i = 0; i < length; i += 1) {
    if (!Number.isFinite(adx[i])) continue;
    const bandPct = percentileOfPast(bandWidth, i, BAND_WINDOW);
    const devPct = percentileOfPast(deviation, i, BAND_WINDOW);
    if (bandPct === null || devPct === null) continue;

    const adxTrend = adx[i] >= ADX_TREND;
    const bandTrend = bandPct >= BAND_TREND_PCT;
    const devTrend = devPct >= DEV_TREND_PCT;
    const votes = (adxTrend ? 1 : 0) + (bandTrend ? 1 : 0) + (devTrend ? 1 : 0);
    const label: MarketRegime = votes >= 2 ? 'trend' : 'range';

    out[i] = {
      label,
      adx: Number(adx[i].toFixed(1)),
      adxTrend,
      bandWidth: Number((bandWidth[i] * 100).toFixed(2)),
      bandPct: Number(bandPct.toFixed(0)),
      bandTrend,
      devAtr: Number(deviation[i].toFixed(2)),
      devPct: Number(devPct.toFixed(0)),
      devTrend,
      votes,
      text:
        `${label === 'trend' ? '趋势市' : '震荡市'}（${votes}/3 票趋势）：` +
        `ADX ${adx[i].toFixed(1)} ${adxTrend ? '≥' : '<'} ${ADX_TREND} · ` +
        `带宽 ${(bandWidth[i] * 100).toFixed(2)}% 处于近 ${BAND_WINDOW} 根 ${bandPct.toFixed(0)}% 分位${bandTrend ? ' ≥' : ' <'}${BAND_TREND_PCT}% · ` +
        `偏离 ${deviation[i].toFixed(2)}×ATR 处于 ${devPct.toFixed(0)}% 分位${devTrend ? ' ≥' : ' <'}${DEV_TREND_PCT}%`,
    };
  }
  return out;
}

/** 当前值在过去 window 根（不含当根）里的分位，0–100；样本不足返回 null */
function percentileOfPast(
  series: number[],
  index: number,
  window: number,
): number | null {
  const value = series[index];
  if (!Number.isFinite(value)) return null;
  const from = Math.max(0, index - window);
  const samples: number[] = [];
  for (let i = from; i < index; i += 1) {
    if (Number.isFinite(series[i])) samples.push(series[i]);
  }
  if (samples.length < MIN_SAMPLES) return null;
  let below = 0;
  for (const item of samples) {
    if (item < value) below += 1;
  }
  return (below / samples.length) * 100;
}
