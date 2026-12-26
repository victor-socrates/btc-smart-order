import type { Candle } from '@/types/market';

/**
 * 跨周期 EMA 对齐：在大周期 K 线的收盘价上计算 EMA，再映射到当前周期的每根 K 线。
 * - 非重绘口径：当前 K 线只取「在大周期上已经收盘」的那根 K 线的 EMA 值；
 * - 大周期 K 线收盘前，曲线保持上一根已收盘大周期 K 线的值不变，收盘后跳到新值。
 *
 * 返回 Map<当前周期 K 线时间戳, EMA 值>；数据不足时返回 null。
 */
export function buildHtfEmaLookup(
  htfCandles: Candle[],
  htfMs: number,
  period: number,
  localCandles: Candle[],
  localBarMs = 15 * 60_000,
): Map<number, number> | null {
  if (!htfCandles.length || !localCandles.length || period < 1) return null;
  const sorted = htfCandles
    .filter(
      (candle) =>
        Number.isFinite(candle.timestamp) && Number.isFinite(candle.close),
    )
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp);
  if (sorted.length < period) return null;

  // 与 klinecharts 内置 EMA 同口径：首值取前 period 根收盘均值，之后按 α = 2 / (N + 1) 递推
  const emaValues = new Array<number>(sorted.length);
  let closeSum = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    closeSum += sorted[i].close;
    if (i < period - 1) continue;
    emaValues[i] =
      i === period - 1
        ? closeSum / period
        : (2 * sorted[i].close + (period - 1) * emaValues[i - 1]) /
          (period + 1);
  }

  // 大周期 K 线的收盘时刻：下一根已出现时取下根开盘时间（连续交易市场即上一根收盘），
  // 最后一根按固定间隔推后，尚未到大周期收盘时间前不参与对齐。
  const closeAts = sorted.map(
    (candle, index) => sorted[index + 1]?.timestamp ?? candle.timestamp + htfMs,
  );

  const lookup = new Map<number, number>();
  let htfIndex = -1;
  for (const local of localCandles) {
    // 当前周期 K 线时间戳是开盘时间；该根 K 线的指标值按收盘时点计算，
    // 因此大周期只需在其收盘时刻 ≤ 当前 K 线收盘时刻时生效（与回测引擎同口径，避免晚一根 15m）。
    const localCloseAt = local.timestamp + localBarMs;
    while (
      htfIndex + 1 < sorted.length &&
      closeAts[htfIndex + 1] <= localCloseAt
    ) {
      htfIndex += 1;
    }
    if (htfIndex >= period - 1) {
      lookup.set(local.timestamp, emaValues[htfIndex]);
    }
  }
  return lookup.size ? lookup : null;
}
