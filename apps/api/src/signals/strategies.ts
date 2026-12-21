import type { Candle } from '../market/types';
import { channels, parabolicSar } from './channels';
import { adx, atr, boll, cci, ema, kdj, macd, rsi, sma } from './indicators';
import { alligator, ichimoku } from './shape';
import { tdSequential } from './td';
import type { Hit, StrategyMeta, StrategyOutput } from './types';
import { chipDistribution, orderFlow, volumeProfile } from './volume';

export const STRATEGY_META: StrategyMeta[] = [
  {
    id: 'A',
    label: '策略 A · 反转共振',
    timeframe: '15m',
    description:
      '震荡市里做超买超卖回归：多个指标家族同向共振才进场，ADX<25 才允许交易，避免逆势抄底。',
    rules: [
      'ADX(14) < 25 视为震荡，否则不交易',
      'BOLL / RSI / KDJ / MACD / CCI / 量能 六个指标投票',
      '命中 ≥3 个指标、且覆盖 ≥2 个家族才出信号',
      '只用已收盘的 15m K 线计算，盘中不触发',
    ],
    exits: [
      '止损：最低价触及 开仓价 − 1.2×ATR(14) 时按止损价平仓',
      '止盈：最高价触及 开仓价 + 1.8×ATR(14) 时按止盈价平仓',
      '超时：持有满 12 根 15m（3 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因指标转弱提前离场，也没有反向信号平仓',
    ],
    risk: { riskPerTrade: 0.5, stopAtr: 1.2, takeAtr: 1.8, maxBars: 12 },
  },
  {
    id: 'B',
    label: '策略 B · 趋势回调',
    timeframe: '15m',
    description:
      '顺着趋势等回调：EMA20/60 定方向，回踩均线不破 + MACD 零轴上二次金叉 + 量能放大时进场。',
    rules: [
      'EMA20 > EMA60 且 ADX(14) ≥ 20 才做多（反之为做空）',
      '回踩 EMA20 不破 / MACD 零轴上金叉 / KDJ 低位金叉 / 放量 四项投票',
      '命中 ≥3 项才出信号',
      '只用已收盘的 15m K 线计算',
    ],
    exits: [
      '止损：最低价触及 开仓价 − 1.5×ATR(14) 时按止损价平仓',
      '止盈：最高价触及 开仓价 + 3×ATR(14) 时按止盈价平仓',
      '超时：持有满 16 根 15m（4 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因 EMA 死叉或指标转弱提前离场',
    ],
    risk: { riskPerTrade: 0.5, stopAtr: 1.5, takeAtr: 3, maxBars: 16 },
  },
  {
    id: 'C',
    label: '策略 C · TD 序列',
    timeframe: '15m',
    description:
      '用 DeMark TD Sequential 数衰竭：买入结构 9 配合超卖确认，或 Countdown 13 完成时做多，抓趋势末端的反弹。',
    rules: [
      'TD 买入结构：连续 9 根收盘价低于各自前第 4 根收盘价',
      'TD Countdown：结构完成后按更严条件（收盘 ≤ 前 2 根最低价）数满 13 根',
      '触发条件：Countdown 13 完成，或 结构 9 + RSI<40 / 跌破布林下轨',
      '只用已收盘的 15m K 线计算',
    ],
    exits: [
      '止损：最低价触及 开仓价 − 1.5×ATR(14) 时按止损价平仓',
      '止盈：最高价触及 开仓价 + 3×ATR(14) 时按止盈价平仓',
      '超时：持有满 20 根 15m（5 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因为出现卖出结构 / 新的 TD 计数而提前离场',
    ],
    risk: { riskPerTrade: 0.5, stopAtr: 1.5, takeAtr: 3, maxBars: 20 },
  },
  {
    id: 'D',
    label: '策略 D · 趋势分类 MA/EMA/BBI',
    timeframe: '15m',
    description:
      '用 MA(5,20)、EMA(12,26)、BBI(3,6,12,24) 三个趋势系统给行情分类，三者同向且出现上穿时顺势做多。',
    rules: [
      'BBI = (MA3 + MA6 + MA12 + MA24) / 4',
      '多头条件：收盘价 > BBI，且 MA5 > MA20，且 EMA12 > EMA26',
      '本根出现上穿：收盘突破 BBI / MA5 上穿 MA20 / EMA12 上穿 EMA26 任一',
      'ADX(14) ≥ 18 视为有趋势，才允许进场',
    ],
    exits: [
      '止损：最低价触及 开仓价 − 2×ATR(14) 时按止损价平仓',
      '止盈：最高价触及 开仓价 + 4×ATR(14) 时按止盈价平仓',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因均线重新跌破或趋势分类翻转提前离场',
    ],
    risk: { riskPerTrade: 0.5, stopAtr: 2, takeAtr: 4, maxBars: 24 },
  },
  {
    id: 'E',
    label: '策略 E · 形态（Ichimoku / Alligator / TD）',
    timeframe: '15m',
    description:
      '把三个形态/结构系统放在一起投票：一目均衡表判断多空结构，鳄鱼线判断趋势是否张口，TD 序列判断是否衰竭，命中两个以上才做多。',
    rules: [
      '一目：收盘价站上云层（先行带 A/B）且转换线 > 基准线',
      '鳄鱼线：唇 > 齿 > 颚 且张口宽度 > 0.1×ATR',
      'TD：买入结构 9 或 Countdown 13 完成',
      '三项命中 ≥2 才进场，只做多',
    ],
    exits: [
      '止损：最低价触及 开仓价 − 2×ATR(14) 时按止损价平仓',
      '止盈：最高价触及 开仓价 + 4×ATR(14) 时按止盈价平仓',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因跌回云层或鳄鱼线闭口提前离场',
    ],
    risk: { riskPerTrade: 0.5, stopAtr: 2, takeAtr: 4, maxBars: 24 },
  },
  {
    id: 'F',
    label: '策略 F · 通道（BOLL / DC / KC / ENE / SAR）',
    timeframe: '15m',
    description:
      '五个通道系统一起盯突破：BOLL、唐奇安、肯特纳、轨道线四个上轨加上 SAR 翻多，两个以上同时成立且本根有新突破时做多。',
    rules: [
      'BOLL(20,2)：收盘突破上轨',
      'DC 唐奇安(20)：收盘突破 20 根最高价',
      'KC 肯特纳：收盘突破 EMA20 + 2×ATR',
      'ENE 轨道：收盘突破 MA20 × 1.02',
      'SAR：本根由空翻多',
      '五项命中 ≥2 且至少一项本根新突破，只做多',
    ],
    exits: [
      '止损：最低价触及 开仓价 − 2×ATR(14) 时按止损价平仓',
      '止盈：最高价触及 开仓价 + 4×ATR(14) 时按止盈价平仓',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因跌回通道内或 SAR 翻空提前离场',
    ],
    risk: { riskPerTrade: 0.5, stopAtr: 2, takeAtr: 4, maxBars: 24 },
  },
  {
    id: 'G',
    label: '策略 G · 量价（VPVR / 筹码 / 大单 / 深度）',
    timeframe: '15m',
    description:
      '从成交量结构里找主力痕迹：VPVR 价值区、筹码获利盘、大额成交、主力大单净流入、买盘承接深度五个维度投票，三项以上成立且本根有新变化时做多。',
    rules: [
      'VPVR(96 根分 24 桶)：收盘站上价值区上沿 VAH',
      '筹码(480 根成本分布)：获利盘比例 > 50%',
      '大额成交：单根成交量 ≥ 3× 20 根均量且收在区间上半区',
      '主力大单：12 根内放量 ≥2× 的大单净额由负转正',
      '全量深度代理：12 根买盘承接占比 > 60% 且走强',
      '五项命中 ≥3 且至少一项本根新发生，只做多',
    ],
    exits: [
      '止损：最低价触及 开仓价 − 2×ATR(14) 时按止损价平仓',
      '止盈：最高价触及 开仓价 + 4×ATR(14) 时按止盈价平仓',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因跌回价值区或大单净额转负提前离场',
    ],
    risk: { riskPerTrade: 0.5, stopAtr: 2, takeAtr: 4, maxBars: 24 },
  },
];

export interface IndicatorSeries {
  atr: number[];
  upper: number[];
  lower: number[];
  rsi: number[];
  k: number[];
  d: number[];
  dif: number[];
  hist: number[];
  cci: number[];
  adx: number[];
  volMa5: number[];
  volMa10: number[];
  volMa20: number[];
  ema20: number[];
  ema60: number[];
  ma5: number[];
  ma20: number[];
  ema12: number[];
  ema26: number[];
  /** BBI 多空指数：(MA3 + MA6 + MA12 + MA24) / 4 */
  bbi: number[];
  tenkan: number[];
  kijun: number[];
  senkouA: number[];
  senkouB: number[];
  jaw: number[];
  teeth: number[];
  lips: number[];
  dcUpper: number[];
  kcUpper: number[];
  eneUpper: number[];
  sar: number[];
  sarTrend: number[];
  buySetup: number[];
  sellSetup: number[];
  buyCountdown: number[];
  sellCountdown: number[];
  /** VPVR 成交量分布 */
  poc: number[];
  vah: number[];
  val: number[];
  /** 筹码分布 */
  avgCost: number[];
  profitRatio: number[];
  /** 大单 / 承接深度代理 */
  mainDelta: number[];
  buyRatio: number[];
}

/**
 * 一次性把指标算完，回测时按索引逐根评估，避免每根都重算整条序列。
 */
export function buildSeries(candles: Candle[]): IndicatorSeries {
  const closes = candles.map((candle) => candle.close);
  const volumes = candles.map((candle) => candle.volume);
  const bands = boll(closes, 20, 2);
  const macdResult = macd(closes);
  const kdjResult = kdj(candles, 9, 3, 3);
  const td = tdSequential(candles);
  const ma3 = sma(closes, 3);
  const ma6 = sma(closes, 6);
  const ma12 = sma(closes, 12);
  const ma24 = sma(closes, 24);
  const bbi = closes.map(
    (_, index) => (ma3[index] + ma6[index] + ma12[index] + ma24[index]) / 4,
  );
  const cloud = ichimoku(candles);
  const gator = alligator(candles);
  const channel = channels(candles);
  const sar = parabolicSar(candles);
  const profile = volumeProfile(candles);
  const chip = chipDistribution(candles);
  const flow = orderFlow(candles);

  return {
    atr: atr(candles, 14),
    upper: bands.upper,
    lower: bands.lower,
    rsi: rsi(closes, 14),
    k: kdjResult.k,
    d: kdjResult.d,
    dif: macdResult.dif,
    hist: macdResult.hist,
    cci: cci(candles, 20),
    adx: adx(candles, 14),
    volMa5: sma(volumes, 5),
    volMa10: sma(volumes, 10),
    volMa20: sma(volumes, 20),
    ema20: ema(closes, 20),
    ema60: ema(closes, 60),
    ma5: sma(closes, 5),
    ma20: sma(closes, 20),
    ema12: ema(closes, 12),
    ema26: ema(closes, 26),
    bbi,
    tenkan: cloud.tenkan,
    kijun: cloud.kijun,
    senkouA: cloud.senkouA,
    senkouB: cloud.senkouB,
    jaw: gator.jaw,
    teeth: gator.teeth,
    lips: gator.lips,
    dcUpper: channel.dcUpper,
    kcUpper: channel.kcUpper,
    eneUpper: channel.eneUpper,
    sar: sar.sar,
    sarTrend: sar.trend,
    buySetup: td.buySetup,
    sellSetup: td.sellSetup,
    buyCountdown: td.buyCountdown,
    sellCountdown: td.sellCountdown,
    poc: profile.poc,
    vah: profile.vah,
    val: profile.val,
    avgCost: chip.avgCost,
    profitRatio: chip.profitRatio,
    mainDelta: flow.mainDelta,
    buyRatio: flow.buyRatio,
  };
}

const finite = (...values: number[]) =>
  values.every((value) => Number.isFinite(value));

/** 策略 A：反转共振（震荡市） */
function evaluateA(
  candles: Candle[],
  series: IndicatorSeries,
  i: number,
): StrategyOutput | null {
  if (i < 30) return null;
  const bar = candles[i];

  const atrValue = series.atr[i];
  if (
    !finite(
      atrValue,
      series.upper[i],
      series.lower[i],
      series.rsi[i],
      series.k[i],
      series.d[i],
      series.k[i - 1],
      series.d[i - 1],
      series.hist[i],
      series.hist[i - 1],
      series.cci[i],
      series.adx[i],
      series.volMa5[i],
    )
  ) {
    return null;
  }

  if (series.adx[i] >= 25) return null;

  const volumeBurst = bar.volume > series.volMa5[i] * 1.5;

  const longHits: Hit[] = [];
  if (bar.close <= series.lower[i] * 1.001) {
    longHits.push({ key: 'boll', label: '触及布林下轨', family: '波动' });
  }
  if (series.rsi[i] < 32) {
    longHits.push({
      key: 'rsi',
      label: `RSI 超卖 ${series.rsi[i].toFixed(1)}`,
      family: '动量',
    });
  }
  if (series.k[i] < 25 && series.k[i] > series.d[i] && series.k[i - 1] <= series.d[i - 1]) {
    longHits.push({ key: 'kdj', label: 'KDJ 低位金叉', family: '动量' });
  }
  if (series.hist[i] > series.hist[i - 1] && series.hist[i - 1] < 0) {
    longHits.push({ key: 'macd', label: 'MACD 柱转强', family: '趋势' });
  }
  if (series.cci[i] < -100) {
    longHits.push({
      key: 'cci',
      label: `CCI 超卖 ${series.cci[i].toFixed(0)}`,
      family: '动量',
    });
  }
  if (volumeBurst) {
    longHits.push({ key: 'volume', label: '成交量放大 1.5×', family: '量能' });
  }

  const shortHits: Hit[] = [];
  if (bar.close >= series.upper[i] * 0.999) {
    shortHits.push({ key: 'boll', label: '触及布林上轨', family: '波动' });
  }
  if (series.rsi[i] > 68) {
    shortHits.push({
      key: 'rsi',
      label: `RSI 超买 ${series.rsi[i].toFixed(1)}`,
      family: '动量',
    });
  }
  if (series.k[i] > 75 && series.k[i] < series.d[i] && series.k[i - 1] >= series.d[i - 1]) {
    shortHits.push({ key: 'kdj', label: 'KDJ 高位死叉', family: '动量' });
  }
  if (series.hist[i] < series.hist[i - 1] && series.hist[i - 1] > 0) {
    shortHits.push({ key: 'macd', label: 'MACD 柱转弱', family: '趋势' });
  }
  if (series.cci[i] > 100) {
    shortHits.push({
      key: 'cci',
      label: `CCI 超买 ${series.cci[i].toFixed(0)}`,
      family: '动量',
    });
  }
  if (volumeBurst) {
    shortHits.push({ key: 'volume', label: '成交量放大 1.5×', family: '量能' });
  }

  const pick = (hits: Hit[], side: 'long' | 'short'): StrategyOutput | null => {
    const families = new Set(hits.map((hit) => hit.family));
    if (hits.length < 3 || families.size < 2) return null;
    return {
      side,
      score: hits.length,
      total: 6,
      hits,
      atr: atrValue,
      stopLoss:
        side === 'long' ? bar.close - atrValue * 1.2 : bar.close + atrValue * 1.2,
      takeProfit:
        side === 'long' ? bar.close + atrValue * 1.8 : bar.close - atrValue * 1.8,
    };
  };

  if (longHits.length >= 3) {
    const result = pick(longHits, 'long');
    if (result) return result;
  }
  if (shortHits.length >= 3) return pick(shortHits, 'short');
  return null;
}

/** 策略 B：趋势回调顺势 */
function evaluateB(
  candles: Candle[],
  series: IndicatorSeries,
  i: number,
): StrategyOutput | null {
  if (i < 60) return null;
  const bar = candles[i];

  const atrValue = series.atr[i];
  if (
    !finite(
      atrValue,
      series.ema20[i],
      series.ema60[i],
      series.dif[i],
      series.hist[i],
      series.hist[i - 1],
      series.k[i],
      series.d[i],
      series.k[i - 1],
      series.d[i - 1],
      series.adx[i],
      series.volMa10[i],
    )
  ) {
    return null;
  }

  const uptrend = series.ema20[i] > series.ema60[i];
  const downtrend = series.ema20[i] < series.ema60[i];
  if (!uptrend && !downtrend) return null;
  if (series.adx[i] < 20) return null;

  const volumeBurst = bar.volume > series.volMa10[i] * 1.2;

  if (uptrend) {
    const hits: Hit[] = [
      { key: 'trend', label: 'EMA20 > EMA60 多头排列', family: '趋势' },
    ];
    if (bar.low <= series.ema20[i] + atrValue * 0.2 && bar.close > series.ema20[i]) {
      hits.push({ key: 'pullback', label: '回踩 EMA20 不破', family: '趋势' });
    }
    if (series.dif[i] > 0 && series.hist[i] > 0 && series.hist[i - 1] <= 0) {
      hits.push({ key: 'macd', label: 'MACD 零轴上金叉', family: '趋势' });
    }
    if (series.k[i] < 55 && series.k[i] > series.d[i] && series.k[i - 1] <= series.d[i - 1]) {
      hits.push({ key: 'kdj', label: 'KDJ 低位金叉', family: '动量' });
    }
    if (volumeBurst) {
      hits.push({ key: 'volume', label: '量能放大 1.2×', family: '量能' });
    }
    if (hits.length >= 3) {
      return {
        side: 'long',
        score: hits.length,
        total: 5,
        hits,
        atr: atrValue,
        stopLoss: bar.close - atrValue * 1.5,
        takeProfit: bar.close + atrValue * 3,
      };
    }
  }

  if (downtrend) {
    const hits: Hit[] = [
      { key: 'trend', label: 'EMA20 < EMA60 空头排列', family: '趋势' },
    ];
    if (bar.high >= series.ema20[i] - atrValue * 0.2 && bar.close < series.ema20[i]) {
      hits.push({ key: 'pullback', label: '反抽 EMA20 受阻', family: '趋势' });
    }
    if (series.dif[i] < 0 && series.hist[i] < 0 && series.hist[i - 1] >= 0) {
      hits.push({ key: 'macd', label: 'MACD 零轴下死叉', family: '趋势' });
    }
    if (series.k[i] > 45 && series.k[i] < series.d[i] && series.k[i - 1] >= series.d[i - 1]) {
      hits.push({ key: 'kdj', label: 'KDJ 高位死叉', family: '动量' });
    }
    if (volumeBurst) {
      hits.push({ key: 'volume', label: '量能放大 1.2×', family: '量能' });
    }
    if (hits.length >= 3) {
      return {
        side: 'short',
        score: hits.length,
        total: 5,
        hits,
        atr: atrValue,
        stopLoss: bar.close + atrValue * 1.5,
        takeProfit: bar.close - atrValue * 3,
      };
    }
  }

  return null;
}

/** 策略 C：TD 序列（只做多） */
function evaluateC(
  candles: Candle[],
  series: IndicatorSeries,
  i: number,
): StrategyOutput | null {
  if (i < 60) return null;
  const bar = candles[i];

  const atrValue = series.atr[i];
  if (!finite(atrValue, series.rsi[i], series.lower[i])) return null;

  // Countdown 数满 13 视为强衰竭；结构 9 需要超卖/下轨确认
  const countdownHit = series.buyCountdown[i] >= 13;
  const setupJustCompleted =
    series.buySetup[i] === 9 && series.buySetup[i - 1] === 8;
  const oversold = series.rsi[i] < 40 || bar.close <= series.lower[i];

  if (!countdownHit && !(setupJustCompleted && oversold)) return null;

  const hits: Hit[] = [];
  if (setupJustCompleted) {
    hits.push({ key: 'setup9', label: 'TD 买入结构 9', family: '动量' });
  }
  if (countdownHit) {
    hits.push({ key: 'countdown13', label: 'TD Countdown 13', family: '动量' });
  }
  if (series.rsi[i] < 40) {
    hits.push({
      key: 'rsi',
      label: `RSI ${series.rsi[i].toFixed(1)}`,
      family: '动量',
    });
  }
  if (bar.close <= series.lower[i]) {
    hits.push({ key: 'boll', label: '跌破布林下轨', family: '波动' });
  }

  return {
    side: 'long',
    score: hits.length,
    total: 4,
    hits,
    atr: atrValue,
    stopLoss: bar.close - atrValue * 1.5,
    takeProfit: bar.close + atrValue * 3,
  };
}

/** 策略 D：趋势分类 MA / EMA / BBI（只做多） */
function evaluateD(
  candles: Candle[],
  series: IndicatorSeries,
  i: number,
): StrategyOutput | null {
  if (i < 30) return null;
  const bar = candles[i];

  const atrValue = series.atr[i];
  if (
    !finite(
      atrValue,
      series.ma5[i],
      series.ma20[i],
      series.ma5[i - 1],
      series.ma20[i - 1],
      series.ema12[i],
      series.ema26[i],
      series.ema12[i - 1],
      series.ema26[i - 1],
      series.bbi[i],
      series.bbi[i - 1],
      series.adx[i],
    )
  ) {
    return null;
  }

  // 三个趋势系统必须同向，才认为行情被归类为多头
  const trendUp =
    bar.close > series.bbi[i] &&
    series.ma5[i] > series.ma20[i] &&
    series.ema12[i] > series.ema26[i];
  if (!trendUp || series.adx[i] < 18) return null;

  const hits: Hit[] = [
    { key: 'classify', label: 'MA/EMA/BBI 同向多头', family: '趋势' },
    { key: 'adx', label: `ADX ${series.adx[i].toFixed(1)}`, family: '趋势' },
  ];

  // 本根出现上穿才进场，避免在趋势中段反复追高
  const crossBbi =
    bar.close > series.bbi[i] && candles[i - 1].close <= series.bbi[i - 1];
  const crossMa = series.ma5[i] > series.ma20[i] && series.ma5[i - 1] <= series.ma20[i - 1];
  const crossEma =
    series.ema12[i] > series.ema26[i] && series.ema12[i - 1] <= series.ema26[i - 1];

  if (crossBbi) hits.push({ key: 'bbi', label: '收盘突破 BBI', family: '趋势' });
  if (crossMa) hits.push({ key: 'ma', label: 'MA5 上穿 MA20', family: '趋势' });
  if (crossEma) hits.push({ key: 'ema', label: 'EMA12 上穿 EMA26', family: '趋势' });
  if (!crossBbi && !crossMa && !crossEma) return null;

  return {
    side: 'long',
    score: hits.length,
    total: 5,
    hits,
    atr: atrValue,
    stopLoss: bar.close - atrValue * 2,
    takeProfit: bar.close + atrValue * 4,
  };
}

/** 策略 E：形态组合（一目 + 鳄鱼 + TD，只做多） */
function evaluateE(
  candles: Candle[],
  series: IndicatorSeries,
  i: number,
): StrategyOutput | null {
  if (i < 60) return null;
  const bar = candles[i];

  const atrValue = series.atr[i];
  if (
    !finite(
      atrValue,
      series.tenkan[i],
      series.kijun[i],
      series.senkouA[i],
      series.senkouB[i],
      series.jaw[i],
      series.teeth[i],
      series.lips[i],
    )
  ) {
    return null;
  }

  const hits: Hit[] = [];
  let fresh = false;

  // 一目：价格在云层之上，且转换线在基准线之上
  const cloudTop = Math.max(series.senkouA[i], series.senkouB[i]);
  const prevCloudTop = Math.max(series.senkouA[i - 1], series.senkouB[i - 1]);
  const ichimokuState = bar.close > cloudTop && series.tenkan[i] > series.kijun[i];
  if (ichimokuState) {
    hits.push({
      key: 'ichimoku',
      label: '一目：站上云层 + 转换线>基准线',
      family: '趋势',
    });
  }
  if (
    (bar.close > cloudTop && candles[i - 1].close <= prevCloudTop) ||
    (series.tenkan[i] > series.kijun[i] && series.tenkan[i - 1] <= series.kijun[i - 1])
  ) {
    fresh = true;
  }

  // 鳄鱼线：唇 > 齿 > 颚 且张口宽度足够
  const spread = series.lips[i] - series.jaw[i];
  const alligatorState =
    series.lips[i] > series.teeth[i] &&
    series.teeth[i] > series.jaw[i] &&
    spread > atrValue * 0.1;
  if (alligatorState) {
    hits.push({ key: 'alligator', label: '鳄鱼线多头张口', family: '趋势' });
  }
  if (series.lips[i] > series.teeth[i] && series.lips[i - 1] <= series.teeth[i - 1]) {
    fresh = true;
  }

  // TD：买入结构刚数满 9，或 Countdown 13 完成
  const tdSetupCompleted =
    series.buySetup[i] === 9 && series.buySetup[i - 1] === 8;
  const tdHit = tdSetupCompleted || series.buyCountdown[i] >= 13;
  if (tdHit) {
    hits.push({ key: 'td', label: 'TD 结构 9 / Countdown 13', family: '动量' });
    fresh = true;
  }

  // 两个以上形态成立，且至少有一项是「本根新发生」的突破，避免趋势中段反复追单
  if (hits.length < 2 || !fresh) return null;

  return {
    side: 'long',
    score: hits.length,
    total: 3,
    hits,
    atr: atrValue,
    stopLoss: bar.close - atrValue * 2,
    takeProfit: bar.close + atrValue * 4,
  };
}

/** 策略 F：通道突破（BOLL / DC / KC / ENE / SAR，只做多） */
function evaluateF(
  candles: Candle[],
  series: IndicatorSeries,
  i: number,
): StrategyOutput | null {
  if (i < 60) return null;
  const bar = candles[i];
  const prev = candles[i - 1];

  const atrValue = series.atr[i];
  if (
    !finite(
      atrValue,
      series.upper[i],
      series.dcUpper[i],
      series.kcUpper[i],
      series.eneUpper[i],
      series.sarTrend[i],
      series.sarTrend[i - 1],
    )
  ) {
    return null;
  }

  const hits: Hit[] = [];
  let fresh = false;

  const channelHits: { key: string; label: string; level: number }[] = [
    { key: 'boll', label: '突破 BOLL 上轨', level: series.upper[i] },
    { key: 'dc', label: '突破唐奇安 20 上轨', level: series.dcUpper[i] },
    { key: 'kc', label: '突破肯特纳上轨', level: series.kcUpper[i] },
    { key: 'ene', label: '突破轨道线 ENE 上轨', level: series.eneUpper[i] },
  ];

  const prevLevels = [
    Number.NaN,
    series.dcUpper[i - 1],
    series.kcUpper[i - 1],
    series.eneUpper[i - 1],
  ];
  // BOLL 上轨需要上一根的上一根值，单独取一次
  const prevBoll = series.upper[i - 1];

  channelHits.forEach((item, index) => {
    const level = item.level;
    if (!(bar.close > level)) return;
    hits.push({ key: item.key, label: item.label, family: '波动' });

    const prevLevel = item.key === 'boll' ? prevBoll : prevLevels[index];
    if (Number.isFinite(prevLevel) && prev.close <= prevLevel) fresh = true;
  });

  // SAR 本根由空翻多
  if (series.sarTrend[i] === 1 && series.sarTrend[i - 1] === -1) {
    hits.push({ key: 'sar', label: 'SAR 翻多', family: '趋势' });
    fresh = true;
  }

  if (hits.length < 2 || !fresh) return null;

  return {
    side: 'long',
    score: hits.length,
    total: 5,
    hits,
    atr: atrValue,
    stopLoss: bar.close - atrValue * 2,
    takeProfit: bar.close + atrValue * 4,
  };
}

/** 策略 G：量价（VPVR / 筹码 / 大额成交 / 主力大单 / 承接深度，只做多） */
function evaluateG(
  candles: Candle[],
  series: IndicatorSeries,
  i: number,
): StrategyOutput | null {
  if (i < 120) return null;
  const bar = candles[i];
  const prev = candles[i - 1];

  const atrValue = series.atr[i];
  if (
    !finite(
      atrValue,
      series.vah[i],
      series.val[i],
      series.profitRatio[i],
      series.profitRatio[i - 1],
      series.mainDelta[i],
      series.mainDelta[i - 1],
      series.buyRatio[i],
      series.buyRatio[i - 1],
      series.volMa20[i],
    )
  ) {
    return null;
  }

  const hits: Hit[] = [];
  let fresh = false;

  // VPVR：收盘站上价值区上沿，本根刚上穿
  if (bar.close > series.vah[i]) {
    hits.push({ key: 'vpvr', label: '站上 VPVR 价值区上沿', family: '量能' });
    if (Number.isFinite(series.vah[i - 1]) && prev.close <= series.vah[i - 1]) {
      fresh = true;
    }
  }

  // 筹码：获利盘过半，本根刚越过 50%
  if (series.profitRatio[i] > 0.5) {
    hits.push({
      key: 'chip',
      label: `获利盘 ${(series.profitRatio[i] * 100).toFixed(0)}%`,
      family: '量能',
    });
    if (series.profitRatio[i - 1] <= 0.5) fresh = true;
  }

  // 大额成交：单根量 ≥3× 20 根均量，且收在当根区间上半区
  if (bar.volume >= series.volMa20[i] * 3 && bar.close > (bar.high + bar.low) / 2) {
    hits.push({ key: 'bigTrade', label: '放量 3× 且收在上半区', family: '量能' });
    fresh = true;
  }

  // 主力大单：12 根内大单净额由负转正
  if (series.mainDelta[i] > 0 && series.mainDelta[i - 1] <= 0) {
    hits.push({ key: 'mainMoney', label: '主力大单净流入转正', family: '量能' });
    fresh = true;
  }

  // 全量深度代理：买盘承接占比 > 60% 且继续走强
  if (series.buyRatio[i] > 0.6 && series.buyRatio[i] > series.buyRatio[i - 1]) {
    hits.push({ key: 'depth', label: '买盘承接占比走强', family: '量能' });
  }

  if (hits.length < 3 || !fresh) return null;

  return {
    side: 'long',
    score: hits.length,
    total: 5,
    hits,
    atr: atrValue,
    stopLoss: bar.close - atrValue * 2,
    takeProfit: bar.close + atrValue * 4,
  };
}

/** 按索引评估单根 K 线（回测复用同一套规则） */
export function evaluateAt(
  strategy: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G',
  candles: Candle[],
  series: IndicatorSeries,
  index: number,
): StrategyOutput | null {
  if (strategy === 'A') return evaluateA(candles, series, index);
  if (strategy === 'B') return evaluateB(candles, series, index);
  if (strategy === 'C') return evaluateC(candles, series, index);
  if (strategy === 'D') return evaluateD(candles, series, index);
  if (strategy === 'E') return evaluateE(candles, series, index);
  if (strategy === 'F') return evaluateF(candles, series, index);
  return evaluateG(candles, series, index);
}

/** 实时评估：对最后一根已收盘 K 线求解 */
export function evaluateStrategy(
  strategy: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G',
  candles: Candle[],
): StrategyOutput | null {
  if (!candles.length) return null;
  return evaluateAt(strategy, candles, buildSeries(candles), candles.length - 1);
}
