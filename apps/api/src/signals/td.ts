import type { Candle } from '../market/types';

/**
 * DeMark TD Sequential：
 * - TD Setup：连续 9 根收盘价低于（买入结构）/ 高于（卖出结构）各自前第 4 根收盘价
 * - TD Countdown：Setup 完成后继续数 13 根，条件更严（买入：收盘 ≤ 前 2 根最低价）
 * 9 只提示衰竭，13 的可靠性更高。
 */
export interface TdSeries {
  buySetup: number[];
  sellSetup: number[];
  buyCountdown: number[];
  sellCountdown: number[];
}

const SETUP_TARGET = 9;
const COUNTDOWN_TARGET = 13;

export function tdSequential(candles: Candle[]): TdSeries {
  const length = candles.length;
  const buySetup = new Array<number>(length).fill(0);
  const sellSetup = new Array<number>(length).fill(0);
  const buyCountdown = new Array<number>(length).fill(0);
  const sellCountdown = new Array<number>(length).fill(0);

  let buySetupCount = 0;
  let sellSetupCount = 0;
  let buyCountdownCount = 0;
  let sellCountdownCount = 0;
  let buyCounting = false;
  let sellCounting = false;

  for (let i = 0; i < length; i += 1) {
    if (i < 4) {
      buySetup[i] = 0;
      sellSetup[i] = 0;
      continue;
    }

    const close = candles[i].close;
    const refClose = candles[i - 4].close;
    const buyCondition = close < refClose;
    const sellCondition = close > refClose;

    // Setup 计数：条件不成立就归零；数到 9 后本轮结束并开始 Countdown
    if (buyCondition) {
      buySetupCount = Math.min(buySetupCount + 1, SETUP_TARGET);
      sellSetupCount = 0;
    } else if (sellCondition) {
      sellSetupCount = Math.min(sellSetupCount + 1, SETUP_TARGET);
      buySetupCount = 0;
    } else {
      buySetupCount = 0;
      sellSetupCount = 0;
    }

    buySetup[i] = buySetupCount;
    sellSetup[i] = sellSetupCount;

    if (buySetupCount === SETUP_TARGET && buySetup[i - 1] !== SETUP_TARGET) {
      buyCounting = true;
      sellCounting = false;
      buyCountdownCount = 0;
    }
    if (sellSetupCount === SETUP_TARGET && sellSetup[i - 1] !== SETUP_TARGET) {
      sellCounting = true;
      buyCounting = false;
      sellCountdownCount = 0;
    }

    // 反向结构出现时取消正在进行的 Countdown
    if (sellSetupCount === SETUP_TARGET) buyCounting = false;
    if (buySetupCount === SETUP_TARGET) sellCounting = false;

    if (buyCounting && i >= 2) {
      if (close <= candles[i - 2].low) {
        buyCountdownCount += 1;
      }
      buyCountdown[i] = buyCountdownCount;
      if (buyCountdownCount >= COUNTDOWN_TARGET) {
        buyCounting = false;
        buyCountdownCount = 0;
      }
    }

    if (sellCounting && i >= 2) {
      if (close >= candles[i - 2].high) {
        sellCountdownCount += 1;
      }
      sellCountdown[i] = sellCountdownCount;
      if (sellCountdownCount >= COUNTDOWN_TARGET) {
        sellCounting = false;
        sellCountdownCount = 0;
      }
    }
  }

  return { buySetup, sellSetup, buyCountdown, sellCountdown };
}
