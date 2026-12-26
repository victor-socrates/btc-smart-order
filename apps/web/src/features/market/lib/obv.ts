/**
 * OBV（能量潮）：算法与 apps/api/src/signals/indicators.ts 的 obv 及
 * apps/api/src/custom/martingale-trend.ts 内联实现保持一致。
 *
 * 收盘高于前一根加当根成交量、低于前一根减当根成交量、持平不变；
 * 首根为 0，逐根累加、无平滑。前端单独一份是为了在浏览器里按 K 线即时计算。
 */
interface Bar {
  close: number;
  volume?: number;
}

export function obvSeries(candles: Bar[]): number[] {
  let total = 0;
  return candles.map((candle, index) => {
    if (index > 0) {
      const prevClose = candles[index - 1].close;
      const volume = candle.volume ?? 0;
      if (candle.close > prevClose) total += volume;
      else if (candle.close < prevClose) total -= volume;
    }
    return total;
  });
}
