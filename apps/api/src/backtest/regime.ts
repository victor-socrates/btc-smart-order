import type { Candle } from '../market/types';
import { boll } from '../signals/indicators';

/**
 * 市场状态判定（所有策略页统一，仅使用 BOLL 一项）：
 * - 布林带宽 BOLL(20,2) = (上轨 − 下轨) / 中轨，取最近 96 根（不含当根）中的分位；
 * - 分位 ≥ 60% 记为趋势市，< 60% 记为震荡市；至少 48 个历史样本，样本不足不判定；
 * - 全部分位只用当前根及之前已收盘的数据计算，不使用未来数据。
 */

export type MarketRegime = 'range' | 'trend';

/** 策略适用的市况：range 只在震荡市开仓，trend 只在趋势市开仓，both 不限 */
export type RegimeApplicability = 'range' | 'trend' | 'both';

/** 所有策略页共用的市场状态口径说明，前端直接展示这段文字 */
export const MARKET_REGIME_RULE =
  '市场状态口径（成交明细「市场」列与所有策略的市况闸门统一）：布林带宽 =（BOLL(20,2) 上轨 − 下轨）÷ 中轨，取过去 96 根（不含当根）中的分位；≥ 60% 记为趋势市，< 60% 记为震荡市；至少需要 48 个历史样本，样本不足视为未判定；全部只用开仓那根及之前已收盘的数据计算；ADX 与均线偏离不再参与市况判定与展示';

/** 按市况挑策略的诚实提示：这是样本内选择，不保证未来持续 */
export const MARKET_REGIME_OVERFIT_NOTE =
  '按市况给每个策略加开仓闸门，是在同一段历史样本里挑出来的选择（样本内），存在过拟合风险：闸门后的胜率与盈亏净值只代表这段回测，不代表未来仍然有效，更不能据此认为提升可持续';

const BAND_WINDOW = 96;
const BAND_TREND_PCT = 60;
const MIN_SAMPLES = 48;

export interface RegimeEvidence {
  label: MarketRegime;
  /** 判定口径：所有策略统一为 band-only（仅布林带宽分位） */
  gate?: 'three-vote' | 'band-only';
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
  /** 展示用文字，例如「趋势市：带宽 1.23% 处于近 96 根 72% 分位 ≥60%」 */
  text: string;
}

export function buildRegimes(
  candles: Candle[],
  _adx: number[],
  _atr: number[],
): (RegimeEvidence | null)[] {
  const closes = candles.map((candle) => candle.close);
  const bands = boll(closes, 20, 2);
  const length = candles.length;

  const bandWidth = new Array<number>(length).fill(Number.NaN);
  for (let i = 0; i < length; i += 1) {
    const mid = (bands.upper[i] + bands.lower[i]) / 2;
    if (Number.isFinite(mid) && mid > 0) {
      bandWidth[i] = (bands.upper[i] - bands.lower[i]) / mid;
    }
  }

  const out: (RegimeEvidence | null)[] = new Array(length).fill(null);
  for (let i = 0; i < length; i += 1) {
    const bandPct = percentileOfPast(bandWidth, i, BAND_WINDOW);
    if (bandPct === null) continue;

    const bandTrend = bandPct >= BAND_TREND_PCT;
    const label: MarketRegime = bandTrend ? 'trend' : 'range';

    out[i] = {
      label,
      gate: 'band-only',
      adx: null,
      adxTrend: false,
      bandWidth: Number((bandWidth[i] * 100).toFixed(2)),
      bandPct: Number(bandPct.toFixed(0)),
      bandTrend,
      devAtr: null,
      devPct: null,
      devTrend: false,
      votes: bandTrend ? 1 : 0,
      text:
        `${label === 'trend' ? '趋势市' : '震荡市'}：` +
        `带宽 ${(bandWidth[i] * 100).toFixed(2)}% 处于近 ${BAND_WINDOW} 根 ${bandPct.toFixed(0)}% 分位${bandTrend ? ' ≥' : ' <'}${BAND_TREND_PCT}%`,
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
