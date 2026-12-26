import type { Candle } from '../market/types';
import {
  ATR_POSITION_RULE,
  FEE_RULE,
  FUNDING_RULE,
  LEVERAGE_RULE,
  PNL_RULE,
  REVERSE_PNL_RULE,
  REVERSE_POSITION_RULE,
} from '../backtest/engine';
import { MARKET_REGIME_RULE, type RegimeApplicability } from '../backtest/regime';
import { channels, parabolicSar } from './channels';
import { buildHtfEmaSeries } from '../custom/martingale-trend';
import { adx, atr, boll, cci, ema, kdj, macd, rsi, sma } from './indicators';
import { buildRangeZones, RANGE_ZONE_PARAMS, type RangeZoneBar } from './rangeZone';
import { alligator, ichimoku } from './shape';
import { tdSequential } from './td';
import type { Hit, StrategyMeta, StrategyOutput } from './types';
import { chipDistribution, orderFlow, volumeProfile } from './volume';

/** 反手口径（A–F 共用）：无止损无止盈，反向信号即反手 */
const REVERSE_EXITS = [
  '没有止损、没有止盈、没有超时，任何情况下都不强制离场',
  '持多期间出现做空信号 → 当根收盘价平多并立刻开空，反之同理（反手）',
  '平仓与反向开仓在同一时点完成，手续费按「平 + 开」两笔各收一次',
  REVERSE_POSITION_RULE,
  LEVERAGE_RULE,
  FEE_RULE,
  FUNDING_RULE,
  REVERSE_PNL_RULE,
  '数据末尾未平仓位按最后收盘价计浮动，不计入已平仓笔数与胜负统计',
];

export const STRATEGY_META: StrategyMeta[] = [
  {
    id: 'A',
    regime: 'range',
    label: '策略 A · 区间波段（多空双向）',
    timeframe: '15m',
    description:
      '把行情切成有边界、有持续时间的震荡区间，只在区间上下沿做多做空：下沿受阻做多、上沿受阻做空，止盈取区间中轴略偏对侧的 52% 高度并可反手；收盘突破边界即区间失效。',
    rules: [
      `区间识别：ADX(14) < ${RANGE_ZONE_PARAMS.adxMax} 时，取最近 ${RANGE_ZONE_PARAMS.lookback} 根（36h）最高价 / 最低价作为区间上沿 / 下沿；区间高度需在 ${RANGE_ZONE_PARAMS.minWidthAtr}～${RANGE_ZONE_PARAMS.maxWidthAtr}×ATR(14) 之间`,
      `区间持续：上下沿固定，至少持续 ${RANGE_ZONE_PARAMS.minDuration} 根（4h）且上下沿都被触碰过，才允许按边界交易`,
      `做多：前一根在下沿 ${RANGE_ZONE_PARAMS.entryBand * 100}% 区间带内受阻并收回，当根收盘站上前一根高点、且收盘在下沿 + ${RANGE_ZONE_PARAMS.closeBack * 100}% 高度上方并仍低于中轴`,
      `做空：前一根在上沿 ${RANGE_ZONE_PARAMS.entryBand * 100}% 区间带内受阻并回落，当根收盘跌破前一根低点、且收盘在上沿 − ${RANGE_ZONE_PARAMS.closeBack * 100}% 高度下方并仍高于中轴`,
      `止盈：从入场侧边界向对侧量 ${Math.round(RANGE_ZONE_PARAMS.targetFraction * 100)}% 区间高度（略过中轴），不再强制拿到对侧边界`,
      '反向确认：持多遇到上沿做空确认 / 持空遇到下沿做多确认时，平旧仓并反手开新仓',
      `区间失效：收盘突破上沿或下沿超过 ${RANGE_ZONE_PARAMS.breakBufferAtr}×ATR(14) 时区间作废，之后等待新区间重新形成`,
      '只用已收盘的 15m K 线计算，盘中不触发',
    ],
    exits: [
      `止损：多头 区间下沿 − ${RANGE_ZONE_PARAMS.stopBufferAtr}×ATR(14)，空头 区间上沿 + ${RANGE_ZONE_PARAMS.stopBufferAtr}×ATR(14)，最低/最高价触及即按该价成交`,
      `止盈：多头 下沿 + ${Math.round(RANGE_ZONE_PARAMS.targetFraction * 100)}% 区间高度，空头 上沿 − ${Math.round(RANGE_ZONE_PARAMS.targetFraction * 100)}% 区间高度`,
      `超时：持有满 ${RANGE_ZONE_PARAMS.maxBars} 根 15m（${(RANGE_ZONE_PARAMS.maxBars * 15 / 60).toFixed(0)} 小时）按当根收盘价平仓`,
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '区间失效后旧区间不再开新仓，持仓由止损、止盈目标或超时离场',
    ],
    exitsReverse: [
      '反向确认反手：持多遇到上沿做空确认 → 当根收盘平多并反手开空；持空遇到下沿做多确认 → 平空并反手开多',
      `止损：多头 区间下沿 − ${RANGE_ZONE_PARAMS.stopBufferAtr}×ATR(14)，空头 区间上沿 + ${RANGE_ZONE_PARAMS.stopBufferAtr}×ATR(14)，最低/最高价触及即按该价平仓`,
      `止盈：到达区间 ${Math.round(RANGE_ZONE_PARAMS.targetFraction * 100)}% 高度目标价（多头 下沿 + ${Math.round(RANGE_ZONE_PARAMS.targetFraction * 100)}% 高度 / 空头 上沿 − ${Math.round(RANGE_ZONE_PARAMS.targetFraction * 100)}% 高度）即平仓；若当根同时出现反向确认，按当根收盘反手`,
      '不设超时；区间失效后旧区间不再开新仓，等新区间持续满 16 根再交易',
      REVERSE_POSITION_RULE,
      LEVERAGE_RULE,
      FEE_RULE,
      FUNDING_RULE,
      REVERSE_PNL_RULE,
      '数据末尾未平仓位按最后收盘价计浮动，不计入已平仓笔数与胜负统计',
    ],
    risk: { riskPerTrade: 0.5, stopAtr: 1.2, takeAtr: 0, maxBars: RANGE_ZONE_PARAMS.maxBars },
  },
  {
    id: 'B',
    regime: 'trend',
    label: '策略 B · 趋势回调（多空双向）',
    timeframe: '15m',
    description:
      '顺着趋势等回调：15m EMA50 × 4H EMA80 定方向，回踩 15m EMA50 不破 + MACD 零轴上二次金叉 + 量能放大时顺势进场；空头排列时做空镜像条件。',
    rules: [
      '做多前提：15m EMA50 > 4H EMA80 且 ADX(14) ≥ 20',
      '做空前提：15m EMA50 < 4H EMA80 且 ADX(14) ≥ 20',
      '做多投票：回踩 15m EMA50 不破 / MACD 零轴上金叉 / KDJ 低位金叉 / 量能放大 1.2×，≥3 项才开多',
      '做空投票：反抽 15m EMA50 受阻 / MACD 零轴下死叉 / KDJ 高位死叉 / 量能放大 1.2×，≥3 项才开空',
      '只用已收盘的 15m K 线计算',
    ],
    exits: [
      '止损：可选 ATR 止损（多头 开仓价 − 1.5×ATR(14)，空头 开仓价 + 1.5×ATR(14)）或 没有止损',
      '止盈：可选固定止盈 1% / 2% / 3% / 5%（多头 开仓价 × (1 + p%)，空头 开仓价 × (1 − p%)）',
      '超时：持有满 16 根 15m（4 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因 EMA 反向排列或指标转弱提前离场',
    ],
    exitsReverse: REVERSE_EXITS,
    risk: { riskPerTrade: 0.5, stopAtr: 1.5, takeAtr: 3, maxBars: 16 },
  },
  {
    id: 'C',
    regime: 'trend',
    label: '策略 C · 均线同向突破 MA/EMA/BBI（多空双向）',
    timeframe: '15m',
    description:
      '用 MA(5,20)、EMA(12,26)、BBI(3,6,12,24) 三个趋势系统给行情分类：同向多头且出现上穿做多，同向空头且出现下穿做空。',
    rules: [
      'BBI = (MA3 + MA6 + MA12 + MA24) / 4',
      '做多：收盘 > BBI，且 MA5 > MA20，且 EMA12 > EMA26，且本根出现上穿（收盘突破 BBI / MA5 上穿 MA20 / EMA12 上穿 EMA26 任一）',
      '做空：收盘 < BBI，且 MA5 < MA20，且 EMA12 < EMA26，且本根出现下穿（收盘跌破 BBI / MA5 下穿 MA20 / EMA12 下穿 EMA26 任一）',
      'ADX(14) ≥ 18 视为有趋势，才允许进场',
    ],
    exits: [
      '止损：可选 ATR 止损（多头 开仓价 − 2×ATR(14)，空头 开仓价 + 2×ATR(14)）或 没有止损',
      '止盈：可选固定止盈 1% / 2% / 3% / 5%（多头 开仓价 × (1 + p%)，空头 开仓价 × (1 − p%)）',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因均线重新反向穿越或趋势分类翻转提前离场',
    ],
    exitsReverse: REVERSE_EXITS,
    risk: { riskPerTrade: 0.5, stopAtr: 2, takeAtr: 4, maxBars: 24 },
  },
  {
    id: 'D',
    regime: 'trend',
    label: '策略 D · 形态（Ichimoku / Alligator / TD，多空双向）',
    timeframe: '15m',
    description:
      '把三个形态/结构系统放在一起投票：一目均衡表判断多空结构，鳄鱼线判断趋势是否张口，TD 序列判断是否衰竭，命中两个以上才进场。',
    rules: [
      '一目：做多要求收盘站上云层且转换线 > 基准线；做空要求收盘跌破云层且转换线 < 基准线',
      '鳄鱼线：做多要求唇 > 齿 > 颚且张口 > 0.1×ATR；做空要求唇 < 齿 < 颚且张口 > 0.1×ATR',
      'TD：做多看买入结构 9 或买入 Countdown 13；做空看卖出结构 9 或卖出 Countdown 13',
      '同方向三项命中 ≥2 且至少一项本根新发生，才按该方向进场',
    ],
    exits: [
      '止损：多头 开仓价 − 2×ATR(14)，空头 开仓价 + 2×ATR(14)',
      '止盈：多头 开仓价 + 4×ATR(14)，空头 开仓价 − 4×ATR(14)',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因跌回/涨回云层或鳄鱼线闭口提前离场',
    ],
    exitsReverse: REVERSE_EXITS,
    risk: { riskPerTrade: 0.5, stopAtr: 2, takeAtr: 4, maxBars: 24 },
  },
  {
    id: 'E',
    regime: 'trend',
    label: '策略 E · 通道（BOLL / DC / KC / ENE / SAR，多空双向）',
    timeframe: '15m',
    description:
      '五个通道系统一起盯突破：做多看上轨（BOLL、唐奇安、肯特纳、轨道线）与 SAR 翻多，做空看下轨与 SAR 翻空，两个以上成立且本根有新突破时顺势进场。',
    rules: [
      '做多：BOLL 上轨 / 唐奇安 20 上轨 / 肯特纳上轨 / ENE 上轨四个里 ≥2 个被收盘突破，或 SAR 本根由空翻多参与凑数，且至少一项本根新突破',
      '做空：BOLL 下轨 / 唐奇安 20 下轨 / 肯特纳下轨 / ENE 下轨四个里 ≥2 个被收盘跌破，或 SAR 本根由多翻空参与凑数，且至少一项本根新突破',
      'DC 唐奇安(20)、KC 肯特纳 = EMA20 ± 2×ATR、ENE = MA20 × (1 ± 2%)',
      '多空同时成立时只取命中更多的一侧，命中数相同视为冲突、不开仓',
    ],
    exits: [
      '止损：可选 ATR 止损（多头 开仓价 − 2×ATR(14)，空头 开仓价 + 2×ATR(14)）或 没有止损',
      '止盈：可选固定止盈 1% / 2% / 3% / 5%（多头 开仓价 × (1 + p%)，空头 开仓价 × (1 − p%)）',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因跌回/涨回通道内、SAR 反向翻转或出现反向信号提前离场（趋势型不做反手）',
    ],
    exitsReverse: REVERSE_EXITS,
    risk: { riskPerTrade: 0.5, stopAtr: 2, takeAtr: 4, maxBars: 24 },
  },
  {
    id: 'F',
    regime: 'both',
    label: '策略 F · 量价（VPVR / 筹码 / 大单 / 深度，多空双向）',
    timeframe: '15m',
    description:
      '从成交量结构里找主力痕迹：VPVR 价值区、筹码获利盘、大额成交、主力大单净流入、买盘承接深度五个维度投票，做多看做多侧、做空看做空侧。',
    rules: [
      '做多：VPVR 收盘站上价值区上沿 VAH / 获利盘 >50% / 放量 3× 且收在上半区 / 主力大单净额由负转正 / 买盘承接占比 >60% 且走强，≥3 项且至少一项本根新发生',
      '做空：VPVR 收盘跌破价值区下沿 VAL / 获利盘 <50% / 放量 3× 且收在下半区 / 主力大单净额由正转负 / 买盘承接占比 <40% 且走弱，≥3 项且至少一项本根新发生',
      'VPVR(96 根分 24 桶)、筹码(480 根成本分布)、大单与深度均为代理指标，只用已收盘数据',
      '多空同时成立时只取命中更多的一侧，命中数相同视为冲突、不开仓',
    ],
    exits: [
      '止损：多头 开仓价 − 2×ATR(14)，空头 开仓价 + 2×ATR(14)',
      '止盈：多头 开仓价 + 4×ATR(14)，空头 开仓价 − 4×ATR(14)',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因跌回价值区或大单净额反向提前离场',
    ],
    exitsReverse: REVERSE_EXITS,
    risk: { riskPerTrade: 0.5, stopAtr: 2, takeAtr: 4, maxBars: 24 },
  },
];

/** 各类策略的市况闸门说明，统一追加到规则里（所有策略统一只用 BOLL 带宽分位） */
export const REGIME_GATE_TEXT: Record<RegimeApplicability, string> = {
  range:
    '市况闸门：只在震荡市开仓（BOLL 带宽近 96 根分位 <60%），判定为趋势市时当根信号直接作废（偏反转 / 回归类指标）',
  trend:
    '市况闸门：只在趋势市开仓（BOLL 带宽近 96 根分位 ≥60%），判定为震荡市时当根信号直接作废（偏趋势跟随类指标）',
  both: '市况闸门：不限市况，震荡市与趋势市都可以开仓（量价类信号两边都适用）',
};

// 所有策略统一附带市况闸门与市场状态判定口径，避免每个策略页各写一套说明；
// 市况判定统一只用 BOLL 带宽分位；策略 A 自带区间识别，不额外套市况闸门
STRATEGY_META.forEach((meta) => {
  if (meta.id !== 'A') {
    meta.rules.push(REGIME_GATE_TEXT[meta.regime]);
    meta.rules.push(MARKET_REGIME_RULE);
  }
  // 仓位与手续费口径：固定本金 10 万、每笔名义 1 万、1x、历史成交按新口径重跑
  meta.exits.push(ATR_POSITION_RULE, LEVERAGE_RULE, FEE_RULE, PNL_RULE);
});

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
  emaFast: number[];
  emaSlow: number[];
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
  dcLower: number[];
  kcUpper: number[];
  kcLower: number[];
  eneUpper: number[];
  eneLower: number[];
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
  /** 策略 A 的震荡区间状态（上沿 / 下沿 / 起点 / 持续根数） */
  rangeZones: (RangeZoneBar | null)[];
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

  const series: IndicatorSeries = {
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
    /** 策略 B 统一趋势口径：15m EMA50 快线 + 4H EMA80 慢线（4H 由完整 4H 柱计算） */
    emaFast: ema(closes, 50),
    emaSlow: buildHtfEmaSeries(candles, 240, 80),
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
    dcLower: channel.dcLower,
    kcUpper: channel.kcUpper,
    kcLower: channel.kcLower,
    eneUpper: channel.eneUpper,
    eneLower: channel.eneLower,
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
    rangeZones: [],
  };
  series.rangeZones = buildRangeZones(candles, series.atr, series.adx);
  return series;
}

const finite = (...values: number[]) =>
  values.every((value) => Number.isFinite(value));

/**
 * 策略 A：区间波段（多空双向）
 * 1) 区间识别：有状态震荡区间（见 rangeZone.ts），至少持续 16 根、上下沿都被触碰过；
 * 2) 做多：前一根在下沿带受阻并收回，当根收盘站上前一根高点、且仍在中轴下方（不要求当根再次触边）；
 *    做空：前一根在上沿带受阻并回落，当根收盘跌破前一根低点、且仍在中轴上方；
 * 3) 止损：入场边界外 1.2×ATR；止盈：从入场侧边界向对侧量 52% 区间高度（略过中轴）；
 * 4) 出现反向信号时由引擎平旧仓反手；区间失效或止损触发时离场。
 */
function evaluateA(
  candles: Candle[],
  series: IndicatorSeries,
  i: number,
): StrategyOutput | null {
  if (i < 2) return null;
  const atrValue = series.atr[i];
  const zone = series.rangeZones[i];
  if (!zone || !finite(atrValue) || atrValue <= 0) return null;
  if (zone.duration < RANGE_ZONE_PARAMS.minDuration) return null;
  if (zone.touchUp < 1 || zone.touchLo < 1) return null;

  const height = zone.upper - zone.lower;
  if (!(height > 0)) return null;
  const bar = candles[i];
  const prev = candles[i - 1];
  const mid = (zone.upper + zone.lower) / 2;
  const band = RANGE_ZONE_PARAMS.entryBand * height;
  const closeBack = RANGE_ZONE_PARAMS.closeBack * height;

  // 前一根在边界带受阻并收回区间内部
  const prevTouchedLo = prev.low <= zone.lower + band && prev.close > zone.lower;
  const prevTouchedHi = prev.high >= zone.upper - band && prev.close < zone.upper;

  // 当根只需收盘确认越过前一根高低点并收回区间内部，不要求再次触边
  const closeBackLong = bar.close > zone.lower + closeBack && bar.close < mid;
  const closeBackShort = bar.close < zone.upper - closeBack && bar.close > mid;
  const long = prevTouchedLo && bar.close > prev.high && closeBackLong;
  const short = prevTouchedHi && bar.close < prev.low && closeBackShort;
  if (long === short) return null;

  const side = long ? 'long' : 'short';
  const stopBuf = RANGE_ZONE_PARAMS.stopBufferAtr * atrValue;
  const stopLoss = long ? zone.lower - stopBuf : zone.upper + stopBuf;
  const takeProfit = long
    ? zone.lower + RANGE_ZONE_PARAMS.targetFraction * height
    : zone.upper - RANGE_ZONE_PARAMS.targetFraction * height;
  const entry = bar.close;
  if (
    long
      ? !(stopLoss < entry && takeProfit > entry)
      : !(stopLoss > entry && takeProfit < entry)
  ) {
    return null;
  }

  const hits: Hit[] = [
    {
      key: 'zone',
      label: `区间持续 ${zone.duration} 根（上沿 ${zone.upper.toFixed(1)} / 下沿 ${zone.lower.toFixed(1)}）`,
      family: '波动',
    },
    {
      key: 'zoneEdge',
      label: long ? '前一根下沿受阻收回' : '前一根上沿受阻回落',
      family: '趋势',
    },
    {
      key: 'zoneConfirm',
      label: long
        ? `当根收盘站上 ${prev.high.toFixed(1)}，目标区间 ${Math.round(RANGE_ZONE_PARAMS.targetFraction * 100)}% 高度`
        : `当根收盘跌破 ${prev.low.toFixed(1)}，目标区间 ${Math.round(RANGE_ZONE_PARAMS.targetFraction * 100)}% 高度`,
      family: '动量',
    },
  ];

  return {
    side,
    score: hits.length,
    total: 3,
    hits,
    atr: atrValue,
    stopLoss,
    takeProfit,
  };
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
      series.emaFast[i],
      series.emaSlow[i],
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

  const uptrend = series.emaFast[i] > series.emaSlow[i];
  const downtrend = series.emaFast[i] < series.emaSlow[i];
  if (!uptrend && !downtrend) return null;
  if (series.adx[i] < 20) return null;

  const volumeBurst = bar.volume > series.volMa10[i] * 1.2;

  if (uptrend) {
    const hits: Hit[] = [
      { key: 'trend', label: '15m EMA50 > 4H EMA80 多头排列', family: '趋势' },
    ];
    if (bar.low <= series.emaFast[i] + atrValue * 0.2 && bar.close > series.emaFast[i]) {
      hits.push({ key: 'pullback', label: '回踩 15m EMA50 不破', family: '趋势' });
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
      { key: 'trend', label: '15m EMA50 < 4H EMA80 空头排列', family: '趋势' },
    ];
    if (bar.high >= series.emaFast[i] - atrValue * 0.2 && bar.close < series.emaFast[i]) {
      hits.push({ key: 'pullback', label: '反抽 15m EMA50 受阻', family: '趋势' });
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

/** 策略 C：趋势分类 MA / EMA / BBI（多空双向） */
function evaluateC(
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

  const trendUp =
    bar.close > series.bbi[i] &&
    series.ma5[i] > series.ma20[i] &&
    series.ema12[i] > series.ema26[i];
  const trendDown =
    bar.close < series.bbi[i] &&
    series.ma5[i] < series.ma20[i] &&
    series.ema12[i] < series.ema26[i];
  // 三个趋势系统必须同向，且 ADX 确认有趋势，才允许进场
  if ((!trendUp && !trendDown) || series.adx[i] < 18) return null;

  const hits: Hit[] = [
    {
      key: 'classify',
      label: trendUp ? 'MA/EMA/BBI 同向多头' : 'MA/EMA/BBI 同向空头',
      family: '趋势',
    },
    { key: 'adx', label: `ADX ${series.adx[i].toFixed(1)}`, family: '趋势' },
  ];

  // 本根出现同向穿越才进场，避免在趋势中段反复追单
  const crossBbi = trendUp
    ? bar.close > series.bbi[i] && candles[i - 1].close <= series.bbi[i - 1]
    : bar.close < series.bbi[i] && candles[i - 1].close >= series.bbi[i - 1];
  const crossMa = trendUp
    ? series.ma5[i] > series.ma20[i] && series.ma5[i - 1] <= series.ma20[i - 1]
    : series.ma5[i] < series.ma20[i] && series.ma5[i - 1] >= series.ma20[i - 1];
  const crossEma = trendUp
    ? series.ema12[i] > series.ema26[i] && series.ema12[i - 1] <= series.ema26[i - 1]
    : series.ema12[i] < series.ema26[i] && series.ema12[i - 1] >= series.ema26[i - 1];

  if (crossBbi) {
    hits.push({
      key: 'bbi',
      label: trendUp ? '收盘突破 BBI' : '收盘跌破 BBI',
      family: '趋势',
    });
  }
  if (crossMa) {
    hits.push({
      key: 'ma',
      label: trendUp ? 'MA5 上穿 MA20' : 'MA5 下穿 MA20',
      family: '趋势',
    });
  }
  if (crossEma) {
    hits.push({
      key: 'ema',
      label: trendUp ? 'EMA12 上穿 EMA26' : 'EMA12 下穿 EMA26',
      family: '趋势',
    });
  }
  if (!crossBbi && !crossMa && !crossEma) return null;

  return {
    side: trendUp ? 'long' : 'short',
    score: hits.length,
    total: 5,
    hits,
    atr: atrValue,
    stopLoss: trendUp ? bar.close - atrValue * 2 : bar.close + atrValue * 2,
    takeProfit: trendUp ? bar.close + atrValue * 4 : bar.close - atrValue * 4,
  };
}

/** 策略 D：形态组合（一目 + 鳄鱼 + TD，多空双向） */
function evaluateD(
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

  const cloudTop = Math.max(series.senkouA[i], series.senkouB[i]);
  const cloudBottom = Math.min(series.senkouA[i], series.senkouB[i]);
  const prevCloudTop = Math.max(series.senkouA[i - 1], series.senkouB[i - 1]);
  const prevCloudBottom = Math.min(series.senkouA[i - 1], series.senkouB[i - 1]);

  const sides: { side: 'long' | 'short'; hits: Hit[]; fresh: boolean }[] = [];

  // 一目：多头站上云层，空头跌破云层，转换线与基准线同向
  const longHits: Hit[] = [];
  let longFresh = false;
  if (bar.close > cloudTop && series.tenkan[i] > series.kijun[i]) {
    longHits.push({
      key: 'ichimoku',
      label: '一目：站上云层 + 转换线>基准线',
      family: '趋势',
    });
  }
  if (
    (bar.close > cloudTop && candles[i - 1].close <= prevCloudTop) ||
    (series.tenkan[i] > series.kijun[i] && series.tenkan[i - 1] <= series.kijun[i - 1])
  ) {
    longFresh = true;
  }
  const longSpread = series.lips[i] - series.jaw[i];
  if (series.lips[i] > series.teeth[i] && series.teeth[i] > series.jaw[i] && longSpread > atrValue * 0.1) {
    longHits.push({ key: 'alligator', label: '鳄鱼线多头张口', family: '趋势' });
  }
  if (series.lips[i] > series.teeth[i] && series.lips[i - 1] <= series.teeth[i - 1]) {
    longFresh = true;
  }
  const longTd =
    (series.buySetup[i] === 9 && series.buySetup[i - 1] === 8) ||
    series.buyCountdown[i] >= 13;
  if (longTd) {
    longHits.push({ key: 'td', label: 'TD 买入结构 9 / Countdown 13', family: '动量' });
    longFresh = true;
  }
  if (longHits.length >= 2 && longFresh) {
    sides.push({ side: 'long', hits: longHits, fresh: longFresh });
  }

  // 空头镜像条件
  const shortHits: Hit[] = [];
  let shortFresh = false;
  if (bar.close < cloudBottom && series.tenkan[i] < series.kijun[i]) {
    shortHits.push({
      key: 'ichimoku',
      label: '一目：跌破云层 + 转换线<基准线',
      family: '趋势',
    });
  }
  if (
    (bar.close < cloudBottom && candles[i - 1].close >= prevCloudBottom) ||
    (series.tenkan[i] < series.kijun[i] && series.tenkan[i - 1] >= series.kijun[i - 1])
  ) {
    shortFresh = true;
  }
  const shortSpread = series.jaw[i] - series.lips[i];
  if (series.lips[i] < series.teeth[i] && series.teeth[i] < series.jaw[i] && shortSpread > atrValue * 0.1) {
    shortHits.push({ key: 'alligator', label: '鳄鱼线空头张口', family: '趋势' });
  }
  if (series.lips[i] < series.teeth[i] && series.lips[i - 1] >= series.teeth[i - 1]) {
    shortFresh = true;
  }
  const shortTd =
    (series.sellSetup[i] === 9 && series.sellSetup[i - 1] === 8) ||
    series.sellCountdown[i] >= 13;
  if (shortTd) {
    shortHits.push({ key: 'td', label: 'TD 卖出结构 9 / Countdown 13', family: '动量' });
    shortFresh = true;
  }
  if (shortHits.length >= 2 && shortFresh) {
    sides.push({ side: 'short', hits: shortHits, fresh: shortFresh });
  }

  if (!sides.length) return null;
  // 多空同时成立时取命中更多的一侧，命中数相同视为冲突
  sides.sort((a, b) => b.hits.length - a.hits.length);
  if (sides.length === 2 && sides[0].hits.length === sides[1].hits.length) return null;
  const picked = sides[0];
  const long = picked.side === 'long';

  return {
    side: picked.side,
    score: picked.hits.length,
    total: 3,
    hits: picked.hits,
    atr: atrValue,
    stopLoss: long ? bar.close - atrValue * 2 : bar.close + atrValue * 2,
    takeProfit: long ? bar.close + atrValue * 4 : bar.close - atrValue * 4,
  };
}

/** 策略 E：通道突破（BOLL / DC / KC / ENE / SAR，多空双向） */
function evaluateE(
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
      series.lower[i],
      series.dcUpper[i],
      series.dcLower[i],
      series.kcUpper[i],
      series.kcLower[i],
      series.eneUpper[i],
      series.eneLower[i],
      series.sarTrend[i],
      series.sarTrend[i - 1],
    )
  ) {
    return null;
  }

  const sides: { side: 'long' | 'short'; hits: Hit[] }[] = [];

  // 做多：四个上轨里 ≥2 个被收盘突破，SAR 翻多可参与凑数
  const longHits: Hit[] = [];
  let longFresh = false;
  const upperLevels: { key: string; label: string; level: number; prevLevel: number }[] = [
    { key: 'boll', label: '突破 BOLL 上轨', level: series.upper[i], prevLevel: series.upper[i - 1] },
    { key: 'dc', label: '突破唐奇安 20 上轨', level: series.dcUpper[i], prevLevel: series.dcUpper[i - 1] },
    { key: 'kc', label: '突破肯特纳上轨', level: series.kcUpper[i], prevLevel: series.kcUpper[i - 1] },
    { key: 'ene', label: '突破轨道线 ENE 上轨', level: series.eneUpper[i], prevLevel: series.eneUpper[i - 1] },
  ];
  upperLevels.forEach((item) => {
    if (!(bar.close > item.level)) return;
    longHits.push({ key: item.key, label: item.label, family: '波动' });
    if (Number.isFinite(item.prevLevel) && prev.close <= item.prevLevel) longFresh = true;
  });
  if (series.sarTrend[i] === 1 && series.sarTrend[i - 1] === -1) {
    longHits.push({ key: 'sar', label: 'SAR 翻多', family: '趋势' });
    longFresh = true;
  }
  if (longHits.length >= 2 && longFresh) sides.push({ side: 'long', hits: longHits });

  // 做空：四个下轨里 ≥2 个被收盘跌破，SAR 翻空可参与凑数
  const shortHits: Hit[] = [];
  let shortFresh = false;
  const lowerLevels: { key: string; label: string; level: number; prevLevel: number }[] = [
    { key: 'boll', label: '跌破 BOLL 下轨', level: series.lower[i], prevLevel: series.lower[i - 1] },
    { key: 'dc', label: '跌破唐奇安 20 下轨', level: series.dcLower[i], prevLevel: series.dcLower[i - 1] },
    { key: 'kc', label: '跌破肯特纳下轨', level: series.kcLower[i], prevLevel: series.kcLower[i - 1] },
    { key: 'ene', label: '跌破轨道线 ENE 下轨', level: series.eneLower[i], prevLevel: series.eneLower[i - 1] },
  ];
  lowerLevels.forEach((item) => {
    if (!(bar.close < item.level)) return;
    shortHits.push({ key: item.key, label: item.label, family: '波动' });
    if (Number.isFinite(item.prevLevel) && prev.close >= item.prevLevel) shortFresh = true;
  });
  if (series.sarTrend[i] === -1 && series.sarTrend[i - 1] === 1) {
    shortHits.push({ key: 'sar', label: 'SAR 翻空', family: '趋势' });
    shortFresh = true;
  }
  if (shortHits.length >= 2 && shortFresh) sides.push({ side: 'short', hits: shortHits });

  if (!sides.length) return null;
  // 多空同时成立时取命中更多的一侧，命中数相同视为冲突
  sides.sort((a, b) => b.hits.length - a.hits.length);
  if (sides.length === 2 && sides[0].hits.length === sides[1].hits.length) return null;
  const picked = sides[0];
  const long = picked.side === 'long';

  return {
    side: picked.side,
    score: picked.hits.length,
    total: 5,
    hits: picked.hits,
    atr: atrValue,
    stopLoss: long ? bar.close - atrValue * 2 : bar.close + atrValue * 2,
    takeProfit: long ? bar.close + atrValue * 4 : bar.close - atrValue * 4,
  };
}

/** 策略 F：量价（VPVR / 筹码 / 大额成交 / 主力大单 / 承接深度，多空双向） */
function evaluateF(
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

  const sides: { side: 'long' | 'short'; hits: Hit[] }[] = [];
  const mid = (bar.high + bar.low) / 2;
  const volumeBurst = bar.volume >= series.volMa20[i] * 3;

  // 做多侧
  const longHits: Hit[] = [];
  let longFresh = false;
  if (bar.close > series.vah[i]) {
    longHits.push({ key: 'vpvr', label: '站上 VPVR 价值区上沿', family: '量能' });
    if (Number.isFinite(series.vah[i - 1]) && prev.close <= series.vah[i - 1]) longFresh = true;
  }
  if (series.profitRatio[i] > 0.5) {
    longHits.push({
      key: 'chip',
      label: `获利盘 ${(series.profitRatio[i] * 100).toFixed(0)}%`,
      family: '量能',
    });
    if (series.profitRatio[i - 1] <= 0.5) longFresh = true;
  }
  if (volumeBurst && bar.close > mid) {
    longHits.push({ key: 'bigTrade', label: '放量 3× 且收在上半区', family: '量能' });
    longFresh = true;
  }
  if (series.mainDelta[i] > 0 && series.mainDelta[i - 1] <= 0) {
    longHits.push({ key: 'mainMoney', label: '主力大单净流入转正', family: '量能' });
    longFresh = true;
  }
  if (series.buyRatio[i] > 0.6 && series.buyRatio[i] > series.buyRatio[i - 1]) {
    longHits.push({ key: 'depth', label: '买盘承接占比走强', family: '量能' });
  }
  if (longHits.length >= 3 && longFresh) sides.push({ side: 'long', hits: longHits });

  // 做空侧镜像
  const shortHits: Hit[] = [];
  let shortFresh = false;
  if (bar.close < series.val[i]) {
    shortHits.push({ key: 'vpvr', label: '跌破 VPVR 价值区下沿', family: '量能' });
    if (Number.isFinite(series.val[i - 1]) && prev.close >= series.val[i - 1]) shortFresh = true;
  }
  if (series.profitRatio[i] < 0.5) {
    shortHits.push({
      key: 'chip',
      label: `获利盘 ${(series.profitRatio[i] * 100).toFixed(0)}%（多数套牢）`,
      family: '量能',
    });
    if (series.profitRatio[i - 1] >= 0.5) shortFresh = true;
  }
  if (volumeBurst && bar.close < mid) {
    shortHits.push({ key: 'bigTrade', label: '放量 3× 且收在下半区', family: '量能' });
    shortFresh = true;
  }
  if (series.mainDelta[i] < 0 && series.mainDelta[i - 1] >= 0) {
    shortHits.push({ key: 'mainMoney', label: '主力大单净流出转负', family: '量能' });
    shortFresh = true;
  }
  if (series.buyRatio[i] < 0.4 && series.buyRatio[i] < series.buyRatio[i - 1]) {
    shortHits.push({ key: 'depth', label: '买盘承接占比走弱', family: '量能' });
  }
  if (shortHits.length >= 3 && shortFresh) sides.push({ side: 'short', hits: shortHits });

  if (!sides.length) return null;
  // 多空同时成立时取命中更多的一侧，命中数相同视为冲突
  sides.sort((a, b) => b.hits.length - a.hits.length);
  if (sides.length === 2 && sides[0].hits.length === sides[1].hits.length) return null;
  const picked = sides[0];
  const long = picked.side === 'long';

  return {
    side: picked.side,
    score: picked.hits.length,
    total: 5,
    hits: picked.hits,
    atr: atrValue,
    stopLoss: long ? bar.close - atrValue * 2 : bar.close + atrValue * 2,
    takeProfit: long ? bar.close + atrValue * 4 : bar.close - atrValue * 4,
  };
}

/** 按索引评估单根 K 线（回测复用同一套规则） */
export function evaluateAt(
  strategy: 'A' | 'B' | 'C' | 'D' | 'E' | 'F',
  candles: Candle[],
  series: IndicatorSeries,
  index: number,
): StrategyOutput | null {
  if (strategy === 'A') return evaluateA(candles, series, index);
  if (strategy === 'B') return evaluateB(candles, series, index);
  if (strategy === 'C') return evaluateC(candles, series, index);
  if (strategy === 'D') return evaluateD(candles, series, index);
  if (strategy === 'E') return evaluateE(candles, series, index);
  return evaluateF(candles, series, index);
}

/** 实时评估：对最后一根已收盘 K 线求解 */
export function evaluateStrategy(
  strategy: 'A' | 'B' | 'C' | 'D' | 'E' | 'F',
  candles: Candle[],
): StrategyOutput | null {
  if (!candles.length) return null;
  return evaluateAt(strategy, candles, buildSeries(candles), candles.length - 1);
}
