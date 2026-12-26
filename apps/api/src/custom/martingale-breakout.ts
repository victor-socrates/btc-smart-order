import type { MartingaleCandle } from './martingale-engine';

/**
 * 放量突破信号（复盘口径，见 docs/BTC放量向上突破复盘与指标可靠性回测-2026-12-23.md），上下对称：
 * - 向上突破：15m 收阳 + 收盘突破前 20 根最高价（唐奇安 20）且站上前 50 根高点（唐奇安 50）
 * - 向下突破：15m 收阴 + 收盘跌破前 20 根最低价（唐奇安 20 下轨）且跌破前 50 根低点（唐奇安 50 下轨）
 * - C2 主组合：量比 ≥4× + ATR% > 近 20 根 ATR% 均值 + KDJ 过滤（向上 K<80、向下 K>20）
 * - C6 强档：量比 ≥6× + 同样的 KDJ 过滤（历史向上口径 n=111，命中率 56.8%）
 * 全部条件只用当根及之前已收盘数据，在当根收盘判定；返回逐根向上 / 向下布尔数组供引擎做突破止损。
 */
export type MartingaleBreakoutMode = 'C2' | 'C6';

export interface MartingaleBreakoutFlags {
  up: boolean[];
  down: boolean[];
}

export function buildBreakoutFlags(
  candles: MartingaleCandle[],
  kdjK: number[],
  atrSeries: number[],
  mode: MartingaleBreakoutMode,
): MartingaleBreakoutFlags {
  const up = new Array<boolean>(candles.length).fill(false);
  const down = new Array<boolean>(candles.length).fill(false);
  const atrPct = atrSeries.map((value, i) =>
    Number.isFinite(value) && candles[i].close > 0
      ? value / candles[i].close
      : Number.NaN,
  );
  const minVolumeRatio = mode === 'C2' ? 4 : 6;

  for (let i = 50; i < candles.length; i += 1) {
    const bar = candles[i];
    const k = kdjK[i];
    if (!Number.isFinite(k)) continue;
    if (!Number.isFinite(atrSeries[i]) || !(atrSeries[i] > 0)) continue;

    const bullish = bar.close > bar.open;
    const bearish = bar.close < bar.open;
    if (!bullish && !bearish) continue;

    let prior20High = Number.NEGATIVE_INFINITY;
    let prior50High = Number.NEGATIVE_INFINITY;
    let prior20Low = Number.POSITIVE_INFINITY;
    let prior50Low = Number.POSITIVE_INFINITY;
    let volumeSum = 0;
    for (let j = i - 20; j < i; j += 1) {
      if (candles[j].high > prior20High) prior20High = candles[j].high;
      if (candles[j].low < prior20Low) prior20Low = candles[j].low;
      volumeSum += candles[j].volume;
    }
    for (let j = i - 50; j < i; j += 1) {
      if (candles[j].high > prior50High) prior50High = candles[j].high;
      if (candles[j].low < prior50Low) prior50Low = candles[j].low;
    }

    const volumeRatio = bar.volume / (volumeSum / 20);
    if (!Number.isFinite(volumeRatio) || volumeRatio < minVolumeRatio) continue;

    if (mode === 'C2') {
      // ATR% 高于近 20 根（含当根）均值：波动率扩张过滤；有效值不足 15 个时跳过
      let sum = 0;
      let count = 0;
      for (let j = i - 19; j <= i; j += 1) {
        const value = atrPct[j];
        if (Number.isFinite(value)) {
          sum += value;
          count += 1;
        }
      }
      if (count < 15) continue;
      if (!(atrPct[i] > sum / count)) continue;
    }

    if (bullish && k < 80 && bar.close > prior20High && bar.close > prior50High) {
      up[i] = true;
    } else if (
      bearish &&
      k > 20 &&
      bar.close < prior20Low &&
      bar.close < prior50Low
    ) {
      down[i] = true;
    }
  }
  return { up, down };
}
