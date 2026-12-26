import type {
  SimEquityPoint,
  SimStatus,
  SimStatusAction,
  SimStats,
} from '../backtest/engine';
import {
  adx as adxSeries,
  atr as atrSeries,
  boll,
  ema as emaSeries,
  rsi as rsiSeries,
} from '../signals/indicators';
import {
  MARTINGALE_FUNDING_INTERVAL_MS,
  MARTINGALE_START_BALANCE,
  buildFundingNote,
  computeRisk,
  computeStats,
  crossLiquidationPriceOf,
  liquidationPriceOf,
  type MartingaleCandle,
  type MartingaleConfig,
  type MartingaleFloating,
  type MartingaleFundingPoint,
  type MartingaleLayer,
  type MartingaleMarginMode,
  type MartingaleReason,
  type MartingaleResult,
  type MartingaleSide,
  type MartingaleTrade,
} from './martingale-engine';

/**
 * 十、多周期趋势共振 + 震荡反转马丁（4H 定方向 · 15m / 1H 布林 + RSI 极值确认 · 1H ATR 动态间距 · 温和倍率）：
 * - 4H 用 EMA50 / EMA200 + ADX(14) 做方向过滤：强趋势只顺势，ADX < 25 宽幅震荡允许双向；
 * - 首单：15m / 1H 当根实体跌破布林下轨且 RSI(14) < 30，下一根收阳确认时按确认根收盘价做多（做空镜像）；
 * - 加仓：按上一根已收盘 1H ATR(14) × 倍数动态间距沿不利方向加仓，倍率 1.3x–1.5x 或斐波那契 1-1-2-3-5；
 * - 止盈：持仓均价盈利达到自选百分比全平；可选「价格回归布林带中轨止盈」；
 * - 风控：自选硬止损（相对持仓均价反向），全仓 / 逐仓与 8h 资金费、维持保证金率 0.5% 口径与合约马丁一致。
 * 逐根 15m 回放：先沿不利方向处理加仓与强平，再检查止盈 / 中轨回归；指标只用已收盘数据。
 */

export type TrendResonanceEntryTimeframe = '15m' | '1h';
export type TrendResonanceDirectionFilter =
  | 'ema200'
  | 'ema200_range_both'
  | 'ema50_cross'
  | 'ema50_200'
  | 'ema50_200_adx';

export interface TrendResonanceConfig {
  id: string;
  /** 固定杠杆（默认 10x） */
  leverage: number;
  /** 每轮最大保证金预算（USDT），按加仓权重反推首单名义 */
  marginBudget: number;
  /** 最大持仓层数（含首单） */
  maxLayers: number;
  /** 几何加仓倍数（斐波那契模式仅用于成交明细展示） */
  multiplier: number;
  /** 斐波那契加仓序列 1,1,2,3,5,8,13,21,34,55（忽略 multiplier 计算） */
  fibSequence?: boolean;
  /** 1H ATR(14) 间距倍数（1.5 / 2） */
  atr1hMultiple: number;
  /** 固定止盈比例（相对持仓均价的价差百分比） */
  takeProfitPct: number;
  /** 硬止损比例（相对均价反向价差），不设则全仓强平兜底 */
  stopLossPct?: number;
  marginMode: MartingaleMarginMode;
  feeRate: number;
  maintenanceMarginRate: number;
  /** 4H 方向过滤模式 */
  directionFilter: TrendResonanceDirectionFilter;
  /** ADX < 该值判定为宽幅震荡（默认 25） */
  adxRangeMax: number;
  /** 首单确认周期 */
  entryTimeframe: TrendResonanceEntryTimeframe;
  /** 做多 RSI 上限（默认 30） */
  rsiBuyMax: number;
  /** 做空 RSI 下限（默认 70） */
  rsiSellMin: number;
  /** 价格回归 15m 布林带中轨即止盈（要求中轨位于盈利方向） */
  midBandExit: boolean;
  /** 指标预热根数（15m） */
  warmupBars?: number;
}

export interface FourHourDirectionPoint {
  ts: number;
  closeTs: number;
  close: number;
  ema50: number;
  ema200: number;
  adx: number;
  allowLong: boolean;
  allowShort: boolean;
  label: 'bull' | 'bear' | 'range' | 'neutral';
}

export interface TrendResonanceContext {
  /** 对齐到每根 15m 的 4H 方向过滤（按 15m 收盘时最近已收盘 4H K 线） */
  fourHour: (FourHourDirectionPoint | null)[];
  /** 对齐到每根 15m 收盘时的 1H ATR(14) 价格值（绝对值，USDT） */
  atr1h: (number | null)[];
  /** 对齐到每根 15m 开盘前（上一根已收盘 1H）的 ATR(14)，用于本根 15m 内触发加仓，不看未来 */
  atr1hPrev: (number | null)[];
  /** 15m BOLL(20,2) 与 RSI(14) */
  bollMid: number[];
  bollUpper: number[];
  bollLower: number[];
  rsi15: number[];
  /** 15m 首单确认信号：确认根收盘 = true，在当根收盘价开首单 */
  entry15: { long: boolean[]; short: boolean[] };
  /** 1H 首单确认信号：映射到对应 15m 确认根 */
  entry1h: { long: boolean[]; short: boolean[] };
  /** 4H 指标就绪后第一根可用位置 */
  meta: {
    bars15m: number;
    bars1h: number;
    bars4h: number;
    first4hReadyTs: number | null;
  };
}

const BAR_MS = 15 * 60_000;
const HOUR_MS = 60 * 60_000;
const FOUR_HOUR_MS = 4 * HOUR_MS;
const FIB_WEIGHTS = [1, 1, 2, 3, 5, 8, 13, 21, 34, 55];

const pad2 = (value: number) => String(value).padStart(2, '0');

function timeLabel(ts: number): string {
  const date = new Date(ts);
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

function fmt(value: number, digits = 1): string {
  return value.toFixed(digits);
}

function unrealizedGross(
  side: MartingaleSide,
  qty: number,
  avgPrice: number,
  price: number,
): number {
  return side === 'long' ? qty * (price - avgPrice) : qty * (avgPrice - price);
}

export function layerWeightsOf(config: TrendResonanceConfig): number[] {
  const weights: number[] = [];
  for (let i = 0; i < config.maxLayers; i += 1) {
    weights.push(
      config.fibSequence
        ? FIB_WEIGHTS[Math.min(i, FIB_WEIGHTS.length - 1)]
        : config.multiplier ** i,
    );
  }
  return weights;
}

export function baseNotionalOf(config: TrendResonanceConfig): number {
  const weights = layerWeightsOf(config);
  const sum = weights.reduce((total, weight) => total + weight, 0);
  if (!(sum > 0)) return 0;
  return (config.marginBudget * config.leverage) / sum;
}

/** 4H 方向过滤：每根已收盘 4H K 线计算一次，只用于其后 15m / 1H 开首单方向闸门 */
export function build4HDirectionSeries(
  candles: MartingaleCandle[],
  config: Pick<
    TrendResonanceConfig,
    'directionFilter' | 'adxRangeMax'
  >,
): (FourHourDirectionPoint | null)[] {
  const closes = candles.map((candle) => candle.close);
  const ema50 = emaSeries(closes, 50);
  const ema200 = emaSeries(closes, 200);
  const adx = adxSeries(candles, 14);
  const points: (FourHourDirectionPoint | null)[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    const close = closes[i];
    const fast = ema50[i];
    const slow = ema200[i];
    const strength = adx[i];
    if (
      !Number.isFinite(close) ||
      !Number.isFinite(fast) ||
      !Number.isFinite(slow) ||
      !Number.isFinite(strength)
    ) {
      points.push(null);
      continue;
    }
    const bull = close > slow;
    const bear = close < slow;
    const strong = strength >= config.adxRangeMax;
    let allowLong = false;
    let allowShort = false;
    let label: FourHourDirectionPoint['label'] = 'neutral';
    if (config.directionFilter === 'ema200') {
      allowLong = bull;
      allowShort = bear;
      label = bull ? 'bull' : bear ? 'bear' : 'neutral';
    } else if (config.directionFilter === 'ema200_range_both') {
      if (!strong) {
        allowLong = true;
        allowShort = true;
        label = 'range';
      } else {
        allowLong = bull;
        allowShort = bear;
        label = bull ? 'bull' : bear ? 'bear' : 'neutral';
      }
    } else if (config.directionFilter === 'ema50_cross') {
      const up = fast > slow;
      const down = fast < slow;
      allowLong = up;
      allowShort = down;
      label = up ? 'bull' : down ? 'bear' : 'neutral';
    } else if (config.directionFilter === 'ema50_200') {
      const up = fast > slow && bull;
      const down = fast < slow && bear;
      allowLong = up;
      allowShort = down;
      label = up ? 'bull' : down ? 'bear' : 'neutral';
    } else {
      // ema50_200_adx：ADX ≥ 阈值才承认强趋势，只允许顺势；ADX < 阈值视为宽幅震荡双向
      if (!strong) {
        allowLong = true;
        allowShort = true;
        label = 'range';
      } else {
        const up = fast > slow && bull;
        const down = fast < slow && bear;
        allowLong = up;
        allowShort = down;
        label = up ? 'bull' : down ? 'bear' : 'neutral';
      }
    }
    points.push({
      ts: candles[i].timestamp,
      closeTs: candles[i].timestamp + FOUR_HOUR_MS,
      close,
      ema50: fast,
      ema200: slow,
      adx: strength,
      allowLong,
      allowShort,
      label,
    });
  }
  return points;
}

function buildEntryFlags(
  candles: MartingaleCandle[],
  upper: number[],
  lower: number[],
  rsiValues: number[],
  rsiBuyMax: number,
  rsiSellMin: number,
): { long: boolean[]; short: boolean[] } {
  const long = new Array<boolean>(candles.length).fill(false);
  const short = new Array<boolean>(candles.length).fill(false);
  for (let i = 0; i + 1 < candles.length; i += 1) {
    const bandLow = lower[i];
    const bandHigh = upper[i];
    const rsi = rsiValues[i];
    if (
      !Number.isFinite(bandLow) ||
      !Number.isFinite(bandHigh) ||
      !Number.isFinite(rsi)
    ) {
      continue;
    }
    const confirm = candles[i + 1];
    const signal = candles[i];
    const brokeDown =
      signal.close < bandLow && rsi < rsiBuyMax && confirm.close > confirm.open;
    const brokeUp =
      signal.close > bandHigh && rsi > rsiSellMin && confirm.close < confirm.open;
    if (brokeDown) long[i + 1] = true;
    if (brokeUp) short[i + 1] = true;
  }
  return { long, short };
}

/** 构建对齐到 15m 的全周期信号上下文（4H 方向 / 1H ATR / 15m 与 1H 布林 + RSI 确认信号） */
export function buildTrendResonanceContext(input: {
  candles: MartingaleCandle[];
  candles1h: MartingaleCandle[];
  candles4h: MartingaleCandle[];
  config: TrendResonanceConfig;
}): TrendResonanceContext {
  const { candles, candles1h, candles4h, config } = input;
  const length = candles.length;
  const closes = candles.map((candle) => candle.close);
  const bands = boll(closes, 20, 2);
  const rsi15 = rsiSeries(closes, 14);
  const entry15 = buildEntryFlags(
    candles,
    bands.upper,
    bands.lower,
    rsi15,
    config.rsiBuyMax,
    config.rsiSellMin,
  );

  // 1H 首单信号：1H 布林实体破轨 + RSI 极值，下一根 1H 反向 K 线确认
  const closes1h = candles1h.map((candle) => candle.close);
  const bands1h = boll(closes1h, 20, 2);
  const rsi1h = rsiSeries(closes1h, 14);
  const rawEntry1h = buildEntryFlags(
    candles1h,
    bands1h.upper,
    bands1h.lower,
    rsi1h,
    config.rsiBuyMax,
    config.rsiSellMin,
  );
  const entry1h = {
    long: new Array<boolean>(length).fill(false),
    short: new Array<boolean>(length).fill(false),
  };
  const closeTsToIndex = new Map<number, number>();
  for (let i = 0; i < length; i += 1) {
    closeTsToIndex.set(candles[i].timestamp + BAR_MS, i);
  }
  for (let j = 0; j < candles1h.length; j += 1) {
    if (!rawEntry1h.long[j] && !rawEntry1h.short[j]) continue;
    const confirmCloseTs = candles1h[j].timestamp + HOUR_MS;
    const index = closeTsToIndex.get(confirmCloseTs);
    if (index === undefined) continue;
    if (rawEntry1h.long[j]) entry1h.long[index] = true;
    if (rawEntry1h.short[j]) entry1h.short[index] = true;
  }

  // 4H 方向（先剔除预热期空值，避免指针卡在第一根 null 上）
  const raw4h = build4HDirectionSeries(candles4h, config).filter(
    (point): point is FourHourDirectionPoint => point !== null,
  );
  const fourHour: (FourHourDirectionPoint | null)[] = new Array(length).fill(null);
  let pointer4h = -1;
  let first4hReadyTs: number | null = null;
  for (let i = 0; i < length; i += 1) {
    const closeTs = candles[i].timestamp + BAR_MS;
    while (pointer4h + 1 < raw4h.length && raw4h[pointer4h + 1].closeTs <= closeTs) {
      pointer4h += 1;
    }
    const current = pointer4h >= 0 ? raw4h[pointer4h] : null;
    fourHour[i] = current;
    if (first4hReadyTs === null && current) first4hReadyTs = closeTs;
  }

  // 1H ATR(14) 对齐：atr1h 用于当前收盘时点，atr1hPrev 只取 bar 开盘前已收盘的 1H
  const atr1hRaw = atrSeries(candles1h, 14);
  const atrPoints: { closeTs: number; value: number }[] = [];
  for (let j = 0; j < candles1h.length; j += 1) {
    if (Number.isFinite(atr1hRaw[j]) && atr1hRaw[j] > 0) {
      atrPoints.push({ closeTs: candles1h[j].timestamp + HOUR_MS, value: atr1hRaw[j] });
    }
  }
  const atr1h: (number | null)[] = new Array(length).fill(null);
  const atr1hPrev: (number | null)[] = new Array(length).fill(null);
  let atrPtr = -1;
  let atrPrevPtr = -1;
  let currentAtr: number | null = null;
  let prevAtr: number | null = null;
  for (let i = 0; i < length; i += 1) {
    const closeTs = candles[i].timestamp + BAR_MS;
    while (atrPtr + 1 < atrPoints.length && atrPoints[atrPtr + 1].closeTs <= closeTs) {
      atrPtr += 1;
      currentAtr = atrPoints[atrPtr].value;
    }
    while (
      atrPrevPtr + 1 < atrPoints.length &&
      atrPoints[atrPrevPtr + 1].closeTs <= candles[i].timestamp
    ) {
      atrPrevPtr += 1;
      prevAtr = atrPoints[atrPrevPtr].value;
    }
    atr1h[i] = currentAtr;
    atr1hPrev[i] = prevAtr;
  }

  return {
    fourHour,
    atr1h,
    atr1hPrev,
    bollMid: bands.mid,
    bollUpper: bands.upper,
    bollLower: bands.lower,
    rsi15,
    entry15,
    entry1h,
    meta: {
      bars15m: length,
      bars1h: candles1h.length,
      bars4h: candles4h.length,
      first4hReadyTs,
    },
  };
}

interface OpenCycle {
  side: MartingaleSide;
  entryTs: number;
  entryIndex: number;
  multiplier: number;
  baseNotional: number;
  layerWeights: number[];
  takeProfitPct: number;
  firstEntryPrice: number;
  equityAtEntry: number;
  qty: number;
  costBasis: number;
  marginUsed: number;
  entryFee: number;
  layers: number;
  addCount: number;
  layerDetails: MartingaleLayer[];
  layerLog: string[];
  baseNotes: string[];
  fundingCost: number;
  fundingPeriods: number;
  fundingMissingPeriods: number;
  fundingPaid: number;
  fundingReceived: number;
  lastFundingTs: number;
  peakMarginUsed: number;
  peakMarginRatioPct: number;
  peakExposurePct: number;
  peakNotional: number;
  peakLayers: number;
  maxFloatingLoss: number;
  maxFloatingLossPct: number;
  minLiquidationBufferPct: number;
  initialLiquidationPrice: number;
  liquidationPrice: number;
  skippedAdds: number;
}

export function runTrendResonanceMartingale(input: {
  idPrefix: string;
  candles: MartingaleCandle[];
  funding: MartingaleFundingPoint[];
  context: TrendResonanceContext;
  config: TrendResonanceConfig;
  label: string;
}): MartingaleResult {
  const { idPrefix, candles, funding, context, config, label } = input;
  const {
    leverage,
    marginBudget,
    maxLayers,
    multiplier,
    atr1hMultiple,
    takeProfitPct,
    stopLossPct,
    maintenanceMarginRate,
    feeRate,
    marginMode = 'isolated',
    entryTimeframe,
    midBandExit,
    warmupBars = 60,
  } = config;
  const isCross = marginMode === 'cross';
  const marginModeLabel = isCross ? '全仓' : '逐仓';
  const weights = layerWeightsOf(config);
  const baseNotional = baseNotionalOf(config);

  const fundingByBucket = new Map<number, number>();
  let coverageFrom: number | null = null;
  let coverageTo: number | null = null;
  funding.forEach((point) => {
    if (!Number.isFinite(point.ts) || !Number.isFinite(point.rate)) return;
    const bucket = Math.floor(point.ts / MARTINGALE_FUNDING_INTERVAL_MS);
    fundingByBucket.set(bucket, point.rate);
    if (coverageFrom === null || point.ts < coverageFrom) coverageFrom = point.ts;
    if (coverageTo === null || point.ts > coverageTo) coverageTo = point.ts;
  });

  let balance = MARTINGALE_START_BALANCE;
  let cycle: OpenCycle | null = null;
  let peakEquity = MARTINGALE_START_BALANCE;
  let maxMtMDrawdownPct = 0;
  const trades: MartingaleTrade[] = [];
  const equity: SimEquityPoint[] = [
    { ts: candles[0]?.timestamp ?? 0, balance: MARTINGALE_START_BALANCE },
  ];
  const totalFunding = { cost: 0, paid: 0, received: 0, periods: 0, missing: 0 };
  let totalRealized = 0;

  const lastIndex = candles.length - 1;
  const lastBar = candles.length ? candles[lastIndex] : null;
  const lastBarActions: SimStatusAction[] = [];
  let lastBarSignal: { side: MartingaleSide; notes: string[] } | null = null;
  let lastSignal: { ts: number; price: number; side: MartingaleSide; notes: string[] } | null =
    null;
  let lastClose: {
    ts: number;
    price: number;
    side: MartingaleSide;
    reason: MartingaleReason;
  } | null = null;
  let closedThisBar = false;
  const entryFlags = entryTimeframe === '1h' ? context.entry1h : context.entry15;

  const markPriceOf = (index: number): number =>
    candles[Math.max(0, index - 1)]?.close ?? candles[index]?.open ?? 0;

  const liqOf = (
    open: Pick<OpenCycle, 'side' | 'qty' | 'costBasis' | 'fundingCost'>,
  ): number => {
    if (!(open.qty > 0)) return 0;
    const avg = open.costBasis / open.qty;
    if (isCross) {
      return crossLiquidationPriceOf(
        open.side,
        avg,
        open.qty,
        balance,
        open.fundingCost,
        maintenanceMarginRate,
      );
    }
    return liquidationPriceOf(open.side, avg, leverage, maintenanceMarginRate);
  };

  const updateRisk = (open: OpenCycle, price: number, barClose?: number) => {
    if (!(price > 0) || !(open.qty > 0)) return;
    const avg = open.costBasis / open.qty;
    const gross = unrealizedGross(open.side, open.qty, avg, price);
    const exitFee = open.qty * price * feeRate;
    const mtmEquity = balance + gross - exitFee - open.fundingCost;
    const drawdown = open.equityAtEntry - mtmEquity;
    if (drawdown > open.maxFloatingLoss) {
      open.maxFloatingLoss = drawdown;
      open.maxFloatingLossPct =
        (drawdown / Math.max(1, open.equityAtEntry)) * 100;
    }
    const liq = liqOf(open);
    open.liquidationPrice = liq;
    const buffer =
      open.side === 'long'
        ? ((price - liq) / price) * 100
        : ((liq - price) / price) * 100;
    if (Number.isFinite(buffer)) {
      open.minLiquidationBufferPct = Math.min(
        open.minLiquidationBufferPct,
        Math.max(0, buffer),
      );
    }
    const equityForMargin = balance + gross;
    if (equityForMargin > 0) {
      open.peakMarginRatioPct = Math.max(
        open.peakMarginRatioPct,
        (open.marginUsed / equityForMargin) * 100,
      );
      open.peakExposurePct = Math.max(
        open.peakExposurePct,
        ((open.qty * price) / equityForMargin) * 100,
      );
    }
    if (barClose !== undefined && Number.isFinite(barClose) && barClose > 0) {
      const closeGross = unrealizedGross(open.side, open.qty, avg, barClose);
      const markEquity =
        balance + closeGross - open.qty * barClose * feeRate - open.fundingCost;
      if (markEquity > peakEquity) peakEquity = markEquity;
      if (peakEquity > 0) {
        maxMtMDrawdownPct = Math.max(
          maxMtMDrawdownPct,
          ((peakEquity - markEquity) / peakEquity) * 100,
        );
      }
    }
  };

  const accrueFunding = (open: OpenCycle, toTs: number, markPrice: number) => {
    if (!(toTs > open.lastFundingTs) || !(markPrice > 0)) {
      open.lastFundingTs = Math.max(open.lastFundingTs, toTs);
      return;
    }
    const firstBucket =
      Math.floor(open.lastFundingTs / MARTINGALE_FUNDING_INTERVAL_MS) + 1;
    const lastBucket = Math.floor(toTs / MARTINGALE_FUNDING_INTERVAL_MS);
    const direction = open.side === 'long' ? 1 : -1;
    for (let bucket = firstBucket; bucket <= lastBucket; bucket += 1) {
      const rate = fundingByBucket.get(bucket);
      if (rate === undefined) {
        open.fundingMissingPeriods += 1;
        continue;
      }
      const amount = direction * open.qty * markPrice * rate;
      open.fundingCost += amount;
      if (amount >= 0) {
        open.fundingPaid += amount;
      } else {
        open.fundingReceived += -amount;
      }
      open.fundingPeriods += 1;
    }
    open.lastFundingTs = Math.max(open.lastFundingTs, toTs);
  };

  const addLayer = (open: OpenCycle, price: number, ts: number): boolean => {
    if (open.layers >= maxLayers) return false;
    const layerNotional = open.baseNotional * open.layerWeights[open.layers];
    const layerMargin = layerNotional / leverage;
    const avg = open.costBasis / open.qty;
    const gross = unrealizedGross(open.side, open.qty, avg, price);
    const available = balance + gross - open.marginUsed - open.fundingCost;
    if (layerMargin > available + 1e-9) {
      open.skippedAdds += 1;
      return false;
    }
    const qty = layerNotional / price;
    const fee = layerNotional * feeRate;
    balance -= fee;
    open.qty += qty;
    open.costBasis += layerNotional;
    open.marginUsed += layerMargin;
    open.entryFee += fee;
    open.layers += 1;
    open.addCount += 1;
    open.peakLayers = Math.max(open.peakLayers, open.layers);
    open.peakMarginUsed = Math.max(open.peakMarginUsed, open.marginUsed);
    open.peakNotional = Math.max(open.peakNotional, open.costBasis);
    open.layerDetails.push({
      ts,
      price,
      qty,
      notional: layerNotional,
      margin: layerMargin,
      fee,
    });
    const ratio = config.fibSequence
      ? `${(layerNotional / (open.baseNotional * open.layerWeights[0])).toFixed(2)}×首单`
      : `×${multiplier}`;
    open.layerLog.push(
      `加仓单 #${open.layers - 1} ${timeLabel(ts)} @ ${fmt(price)}（距上均价 ${atr1hMultiple}×ATR_1h，本层 ${ratio}），本层名义 ${fmt(
        layerNotional,
        2,
      )} USDT`,
    );
    updateRisk(open, price, price);
    return true;
  };

  const openCycle = (
    index: number,
    bar: MartingaleCandle,
    side: MartingaleSide,
    signalNote: string,
  ) => {
    const price = bar.close;
    if (!(price > 0)) return;
    const firstNotional = baseNotional;
    const qty = firstNotional / price;
    const margin = firstNotional / leverage;
    const fee = firstNotional * feeRate;
    const equityAtEntry = balance;
    balance -= fee;
    const dir = context.fourHour[index];
    const dirText = dir
      ? `${dir.label === 'range' ? '宽幅震荡（ADX ' + fmt(dir.adx, 1) + ' < ' + config.adxRangeMax + '，双向允许）' : dir.label === 'bull' ? '多头趋势（4H 收盘 > EMA200）' : dir.label === 'bear' ? '空头趋势（4H 收盘 < EMA200）' : '方向中性'}`
      : '4H 方向过滤不可用';
    const weightsText = config.fibSequence
      ? `斐波那契 ${weights.join('-')}`
      : `每层 ×${multiplier}`;
    const baseNotes: string[] = [
      `初始订单：${timeLabel(bar.timestamp)} 15m 收盘 ${fmt(price)} ${
        side === 'long' ? '做多' : '做空'
      }（${signalNote}）`,
      `4H 方向过滤：${dirText}；${
        dir
          ? `4H 收盘 ${fmt(dir.close, 1)} / EMA50 ${fmt(dir.ema50, 1)} / EMA200 ${fmt(dir.ema200, 1)} / ADX(14) ${fmt(dir.adx, 1)}`
          : ''
      }`,
      `仓位：杠杆 ${leverage}x，${
        isCross
          ? `全仓模式（账户钱包余额 ${fmt(balance, 2)} USDT 全部作为共同担保）`
          : `逐仓保证金预算 ${fmt(marginBudget, 0)} USDT`
      }，初始订单名义 ${fmt(firstNotional, 2)} USDT，${weightsText}，共 ${maxLayers} 层（初始订单 + ${
        maxLayers - 1
      } 张加仓单）`,
      `加仓间距：上一根已收盘 1H ATR(14) × ${atr1hMultiple}（沿不利方向，锚定当前持仓均价）；止盈：均价 ${
        side === 'long' ? '+' : '−'
      }${(takeProfitPct * 100).toFixed(2)}%${midBandExit ? '，或回归 15m 布林带中轨' : ''}；${
        stopLossPct !== undefined
          ? `硬止损：均价 ${side === 'long' ? '−' : '+'}${(stopLossPct * 100).toFixed(2)}%`
          : `不设硬止损，靠${marginModeLabel}强平兜底`
      }`,
    ];
    const open: OpenCycle = {
      side,
      entryTs: bar.timestamp,
      entryIndex: index,
      multiplier,
      baseNotional: firstNotional,
      layerWeights: weights,
      takeProfitPct,
      firstEntryPrice: price,
      equityAtEntry,
      qty,
      costBasis: firstNotional,
      marginUsed: margin,
      entryFee: fee,
      layers: 1,
      addCount: 0,
      layerDetails: [
        { ts: bar.timestamp, price, qty, notional: firstNotional, margin, fee },
      ],
      layerLog: [],
      baseNotes,
      fundingCost: 0,
      fundingPeriods: 0,
      fundingMissingPeriods: 0,
      fundingPaid: 0,
      fundingReceived: 0,
      lastFundingTs: bar.timestamp,
      peakMarginUsed: margin,
      peakMarginRatioPct: 0,
      peakExposurePct: 0,
      peakNotional: firstNotional,
      peakLayers: 1,
      maxFloatingLoss: 0,
      maxFloatingLossPct: 0,
      minLiquidationBufferPct: Number.POSITIVE_INFINITY,
      initialLiquidationPrice: 0,
      liquidationPrice: 0,
      skippedAdds: 0,
    };
    open.initialLiquidationPrice = liqOf(open);
    open.liquidationPrice = open.initialLiquidationPrice;
    updateRisk(open, price, price);
    cycle = open;
    lastSignal = {
      ts: bar.timestamp,
      price,
      side,
      notes: baseNotes,
    };
    if (index === lastIndex) {
      lastBarActions.push({
        type: 'open',
        side,
        ts: bar.timestamp,
        price,
        notes: baseNotes,
      });
      lastBarSignal = { side, notes: baseNotes };
    }
  };

  const closeCycle = (
    open: OpenCycle,
    price: number,
    ts: number,
    reason: MartingaleReason,
    index: number,
    extraNotes?: string[],
  ) => {
    updateRisk(open, price, price);
    const avg = open.costBasis / open.qty;
    const gross = unrealizedGross(open.side, open.qty, avg, price);
    const closeFee = open.qty * price * feeRate;
    const totalFee = open.entryFee + closeFee;
    const pnl = gross - totalFee - open.fundingCost;
    balance = Number(
      (balance + gross - closeFee - open.fundingCost).toFixed(4),
    );
    totalRealized += pnl;
    totalFunding.cost += open.fundingCost;
    totalFunding.paid += open.fundingPaid;
    totalFunding.received += open.fundingReceived;
    totalFunding.periods += open.fundingPeriods;
    totalFunding.missing += open.fundingMissingPeriods;
    const reasonLabel =
      reason === 'tp'
        ? '止盈'
        : reason === 'stop'
          ? '硬止损'
          : reason === 'liquidation'
            ? '爆仓强平'
            : reason === 'reverse'
              ? '反手'
              : '离场';
    const notes = [
      ...open.baseNotes,
      ...open.layerLog,
      ...(extraNotes ?? []),
      `结束（${reasonLabel}）：${timeLabel(ts)} @ ${fmt(price)}，持仓均价 ${fmt(
        avg,
      )}，共 ${open.layers} 层，持仓 ${Math.max(
        0,
        Math.round((ts - open.entryTs) / BAR_MS),
      )} 根 15m`,
      `强平价（最终均价，${marginModeLabel} ${leverage}x / MMR ${(
        maintenanceMarginRate * 100
      ).toFixed(1)}%）：${fmt(open.liquidationPrice)}；期间最小强平缓冲 ${open.minLiquidationBufferPct.toFixed(
        2,
      )}%`,
      `本轮峰值保证金 ${fmt(open.peakMarginUsed, 2)} USDT（占本轮起始权益 ${fmt(
        open.peakMarginRatioPct,
        2,
      )}%），最大浮亏 ${fmt(open.maxFloatingLoss, 2)} USDT（${fmt(
        open.maxFloatingLossPct,
        2,
      )}%）`,
    ];
    trades.push({
      id: `${idPrefix}-${open.entryTs}`,
      side: open.side,
      entryTs: open.entryTs,
      entryPrice: avg,
      firstEntryPrice: open.firstEntryPrice,
      equityAtEntry: open.equityAtEntry,
      notional: open.costBasis,
      qty: open.qty,
      exitTs: ts,
      exitPrice: price,
      fee: totalFee,
      fundingCost: open.fundingCost,
      fundingPeriods: open.fundingPeriods,
      fundingMissingPeriods: open.fundingMissingPeriods,
      pnl: Number(pnl.toFixed(4)),
      balanceAfter: Number(balance.toFixed(2)),
      pnlPct: Number(((pnl / Math.max(1, open.costBasis)) * 100).toFixed(3)),
      reason,
      marginMode,
      barsHeld: Math.max(0, Math.round((ts - open.entryTs) / BAR_MS)),
      entryNotes: notes,
      regime: null,
      market: null,
      multiplier: open.multiplier,
      regimeTrend: null,
      marginUsed: open.peakMarginUsed,
      peakMarginRatioPct: open.peakMarginRatioPct,
      peakExposurePct: open.peakExposurePct,
      peakNotional: open.peakNotional,
      layers: open.layers,
      addCount: open.addCount,
      leverage,
      initialLiquidationPrice: open.initialLiquidationPrice,
      liquidationPrice: open.liquidationPrice,
      minLiquidationBufferPct: Number(
        Math.max(0, open.minLiquidationBufferPct).toFixed(2),
      ),
      maxFloatingLoss: Number(open.maxFloatingLoss.toFixed(2)),
      maxFloatingLossPct: Number(open.maxFloatingLossPct.toFixed(2)),
      liquidated: reason === 'liquidation',
      skippedAdds: open.skippedAdds,
      layerDetails: open.layerDetails,
    });
    equity.push({ ts, balance: Number(balance.toFixed(2)) });
    lastClose = { ts, price, side: open.side, reason };
    if (index === lastIndex) {
      lastBarActions.push({
        type: 'close',
        side: open.side,
        ts,
        price,
        reason,
        notes,
      });
    }
    cycle = null;
    closedThisBar = true;
  };

  const processBar = (index: number, bar: MartingaleCandle) => {
    const open = cycle;
    if (!open) return;
    const long = open.side === 'long';
    const intervalStart =
      Math.floor(open.lastFundingTs / MARTINGALE_FUNDING_INTERVAL_MS) + 1;
    const intervalEnd = Math.floor(bar.timestamp / MARTINGALE_FUNDING_INTERVAL_MS);
    if (intervalEnd >= intervalStart) {
      accrueFunding(open, bar.timestamp, markPriceOf(index));
    } else {
      open.lastFundingTs = Math.max(open.lastFundingTs, bar.timestamp);
    }

    const avg0 = open.costBasis / open.qty;
    const liq0 = liqOf(open);

    // 1) 不利方向：先检查跳空强平 / 硬止损
    if (long ? bar.open <= liq0 : bar.open >= liq0) {
      closeCycle(open, bar.open, bar.timestamp, 'liquidation', index);
      return;
    }
    if (stopLossPct !== undefined) {
      const stopPrice = long ? avg0 * (1 - stopLossPct) : avg0 * (1 + stopLossPct);
      const stopOpen = long ? bar.open <= stopPrice : bar.open >= stopPrice;
      const stopHit = long ? bar.low <= stopPrice : bar.high >= stopPrice;
      if (stopHit) {
        closeCycle(
          open,
          stopOpen ? bar.open : stopPrice,
          bar.timestamp,
          'stop',
          index,
          [`触发硬止损：均价 ${fmt(avg0)} ${long ? '−' : '+'}${(stopLossPct * 100).toFixed(2)}% = ${fmt(stopPrice)}`],
        );
        return;
      }
    }

    // 2) 沿不利方向依次加仓 / 强平（间距用上一根已收盘 1H ATR）
    const atrValue = context.atr1hPrev[index];
    const atrReady = atrValue !== null && Number.isFinite(atrValue) && atrValue > 0;
    const distance = atrReady ? atrValue * atr1hMultiple : Number.NaN;
    while (cycle) {
      const liq = liqOf(open);
      const avgNow = open.costBasis / open.qty;
      const addPrice = long ? avgNow - distance : avgNow + distance;
      const canAdd =
        open.layers < maxLayers &&
        Number.isFinite(addPrice) &&
        addPrice > 0;
      const addFirst = canAdd && (long ? addPrice > liq : addPrice < liq);
      const addHit = canAdd && (long ? bar.low <= addPrice : bar.high >= addPrice);
      if (addFirst && addHit) {
        const fill = long ? Math.min(bar.open, addPrice) : Math.max(bar.open, addPrice);
        if (!addLayer(open, fill, bar.timestamp)) {
          if (long ? bar.low <= liq : bar.high >= liq) {
            closeCycle(open, liq, bar.timestamp, 'liquidation', index);
            return;
          }
          break;
        }
        continue;
      }
      if (long ? bar.low <= liq : bar.high >= liq) {
        closeCycle(open, liq, bar.timestamp, 'liquidation', index);
        return;
      }
      break;
    }
    if (!cycle) return;

    const avgAfter = open.costBasis / open.qty;
    open.liquidationPrice = liqOf(open);
    const adverse = long ? bar.low : bar.high;
    updateRisk(open, adverse, adverse);

    // 3) 有利方向：固定止盈优先，其次可选「回归 15m 布林带中轨」止盈
    const tpPrice = long
      ? avgAfter * (1 + open.takeProfitPct)
      : avgAfter * (1 - open.takeProfitPct);
    const tpHit = long ? bar.high >= tpPrice : bar.low <= tpPrice;
    if (tpHit) {
      const fill = long ? Math.max(bar.open, tpPrice) : Math.min(bar.open, tpPrice);
      closeCycle(open, fill, bar.timestamp, 'tp', index);
      return;
    }
    if (midBandExit && index > 0) {
      const mid = context.bollMid[index - 1];
      if (Number.isFinite(mid) && mid > 0) {
        const profitable = long ? mid > avgAfter : mid < avgAfter;
        const midHit = long ? bar.high >= mid : bar.low <= mid;
        if (profitable && midHit) {
          const fill = long ? Math.max(bar.open, mid) : Math.min(bar.open, mid);
          if (long ? fill > avgAfter : fill < avgAfter) {
            closeCycle(open, fill, bar.timestamp, 'tp', index, [
              `触发中轨回归止盈：${timeLabel(bar.timestamp)} 价格回归上一根 15m 布林带中轨 ${fmt(
                mid,
              )}（持仓均价 ${fmt(avgAfter)}），整轮全平`,
            ]);
          }
        }
      }
    }
  };

  for (let i = 0; i < candles.length; i += 1) {
    const bar = candles[i];
    closedThisBar = false;

    if (cycle as OpenCycle | null) {
      processBar(i, bar);
    }

    // 逐根按收盘价估值，记录含浮亏最大回撤
    const current = cycle as OpenCycle | null;
    if (current) {
      const open = current;
      const avg = open.costBasis / open.qty;
      const mtm =
        balance +
        unrealizedGross(open.side, open.qty, avg, bar.close) -
        open.qty * bar.close * feeRate -
        open.fundingCost;
      if (mtm > peakEquity) peakEquity = mtm;
      if (peakEquity > 0) {
        maxMtMDrawdownPct = Math.max(
          maxMtMDrawdownPct,
          ((peakEquity - mtm) / peakEquity) * 100,
        );
      }
    } else {
      if (balance > peakEquity) peakEquity = balance;
      if (balance > 0) {
        maxMtMDrawdownPct = Math.max(
          maxMtMDrawdownPct,
          ((peakEquity - balance) / peakEquity) * 100,
        );
      }
    }

    // 空仓时在确认根收盘价开首单；刚在本根平仓的等到下一根
    if (
      !(cycle as OpenCycle | null) &&
      !closedThisBar &&
      i >= warmupBars &&
      context.fourHour[i]
    ) {
      const longSignal = entryFlags.long[i];
      const shortSignal = entryFlags.short[i];
      if (longSignal || shortSignal) {
        const dir = context.fourHour[i]!;
        const bandLow = context.bollLower[i - 1];
        const bandHigh = context.bollUpper[i - 1];
        const rsiSignal = context.rsi15[i - 1];
        const timeframeLabel = entryTimeframe === '1h' ? '1H' : '15m';
        if (longSignal && dir.allowLong && !shortSignal) {
          const note =
            entryTimeframe === '1h'
              ? '1H 布林带实体跌破下轨 + RSI(14) < 阈值，下一根 1H 收阳确认企稳'
              : `15m 收盘跌破布林下轨 ${fmt(bandLow, 1)} 且 RSI(14) ${
                  Number.isFinite(rsiSignal) ? fmt(rsiSignal, 1) : '--'
                } < ${config.rsiBuyMax}，下一根 15m 收阳确认企稳`;
          openCycle(i, bar, 'long', `${timeframeLabel} 抄底确认：${note}`);
        } else if (shortSignal && dir.allowShort && !longSignal) {
          const note =
            entryTimeframe === '1h'
              ? '1H 布林带实体突破上轨 + RSI(14) > 阈值，下一根 1H 收阴确认见顶'
              : `15m 收盘突破布林上轨 ${fmt(bandHigh, 1)} 且 RSI(14) ${
                  Number.isFinite(rsiSignal) ? fmt(rsiSignal, 1) : '--'
                } > ${config.rsiSellMin}，下一根 15m 收阴确认见顶`;
          openCycle(i, bar, 'short', `${timeframeLabel} 追顶确认：${note}`);
        }
      }
    }
  }

  // 末尾浮动持仓
  let floating: MartingaleFloating | null = null;
  let holding: SimStatus['holding'] = null;
  const openAtEnd = cycle as OpenCycle | null;
  if (openAtEnd && lastBar) {
    const open = openAtEnd;
    const avg = open.costBasis / open.qty;
    updateRisk(open, lastBar.close, lastBar.close);
    const gross = unrealizedGross(open.side, open.qty, avg, lastBar.close);
    const closeFee = open.qty * lastBar.close * feeRate;
    const pnl = gross - closeFee - open.fundingCost;
    const liq = liqOf(open);
    open.liquidationPrice = liq;
    const bufferPct =
      open.side === 'long'
        ? ((lastBar.close - liq) / lastBar.close) * 100
        : ((liq - lastBar.close) / lastBar.close) * 100;
    const tpPrice =
      open.side === 'long'
        ? avg * (1 + open.takeProfitPct)
        : avg * (1 - open.takeProfitPct);
    const stopPrice =
      stopLossPct !== undefined
        ? open.side === 'long'
          ? avg * (1 - stopLossPct)
          : avg * (1 + stopLossPct)
        : null;
    const notes = [
      ...open.baseNotes,
      ...open.layerLog,
      `当前持仓：${open.layers} 层，均价 ${fmt(avg)}，浮亏峰值 ${fmt(
        open.maxFloatingLoss,
        2,
      )} USDT`,
      `强平价（${marginModeLabel} ${leverage}x）：${fmt(liq)}，当前距强平 ${bufferPct.toFixed(
        2,
      )}%，峰值保证金 ${fmt(open.peakMarginUsed, 2)} USDT`,
    ];
    floating = {
      side: open.side,
      entryTs: open.entryTs,
      multiplier: open.multiplier,
      regimeTrend: null,
      entryPrice: avg,
      firstEntryPrice: open.firstEntryPrice,
      equityAtEntry: open.equityAtEntry,
      notional: open.costBasis,
      qty: open.qty,
      lastPrice: lastBar.close,
      bars: Math.max(0, lastIndex - open.entryIndex),
      fundingCost: Number(open.fundingCost.toFixed(4)),
      fundingPeriods: open.fundingPeriods,
      fundingMissingPeriods: open.fundingMissingPeriods,
      pnl: Number(pnl.toFixed(2)),
      pnlPct: Number(((pnl / Math.max(1, open.costBasis)) * 100).toFixed(2)),
      entryNotes: notes,
      marginUsed: Number(open.peakMarginUsed.toFixed(2)),
      peakMarginRatioPct: Number(open.peakMarginRatioPct.toFixed(2)),
      peakExposurePct: Number(open.peakExposurePct.toFixed(2)),
      layers: open.layers,
      addCount: open.addCount,
      leverage,
      marginMode,
      liquidationPrice: Number(liq.toFixed(2)),
      liquidationBufferPct: Number(bufferPct.toFixed(2)),
      takeProfitPrice: Number(tpPrice.toFixed(2)),
      stopLossPrice: stopPrice !== null ? Number(stopPrice.toFixed(2)) : null,
      maxFloatingLoss: Number(open.maxFloatingLoss.toFixed(2)),
      maxFloatingLossPct: Number(open.maxFloatingLossPct.toFixed(2)),
      layerDetails: open.layerDetails,
    };
    holding = {
      side: floating.side,
      entryTs: floating.entryTs,
      entryPrice: floating.entryPrice,
      qty: floating.qty,
      bars: floating.bars,
      stopLoss: floating.liquidationPrice,
      takeProfit: floating.takeProfitPrice,
      marginUsed: floating.marginUsed,
      leverage: floating.leverage,
      liquidationPrice: floating.liquidationPrice,
      notional: floating.notional,
      fundingCost: floating.fundingCost,
      fundingPeriods: floating.fundingPeriods,
      fundingMissingPeriods: floating.fundingMissingPeriods,
      pnl: floating.pnl,
      pnlPct: floating.pnlPct,
      notes: floating.entryNotes,
    };
  }

  const stats = computeStats(trades);
  const balanceRounded = Number(
    (MARTINGALE_START_BALANCE + totalRealized).toFixed(2),
  );
  const riskConfig: MartingaleConfig = {
    id: config.id,
    leverage,
    marginBudget,
    maxLayers,
    multiplier,
    spacing: { type: 'atr', multiple: atr1hMultiple },
    takeProfitPct,
    stopLossPct,
    marginMode,
    feeRate,
    maintenanceMarginRate,
  };
  const risk = computeRisk(trades, riskConfig, maxMtMDrawdownPct);
  const fundingNote = buildFundingNote({
    coverageFrom,
    coverageTo,
    points: fundingByBucket.size,
    missingPeriods: totalFunding.missing,
    windowFrom: candles[0]?.timestamp ?? null,
    windowTo: lastBar?.timestamp ?? null,
  });

  const status: SimStatus | null = lastBar
    ? {
        barTs: lastBar.timestamp,
        barClose: lastBar.close,
        position: floating?.side ?? 'flat',
        holding,
        lastBarActions,
        lastBarSignal,
        lastSignal,
        lastClose,
      }
    : null;

  const statsOut: SimStats = stats;
  return {
    mode: 'reverse',
    marginMode,
    label,
    note: `${marginModeLabel}保证金 + 4H 方向过滤 + 1H ATR 动态间距 + 温和倍率 + 固定止盈 / 自选硬止损；风险指标见明细`,
    stats: statsOut,
    risk,
    funding: {
      applied: true,
      totalCost: Number(totalFunding.cost.toFixed(4)),
      totalPaid: Number(totalFunding.paid.toFixed(4)),
      totalReceived: Number(totalFunding.received.toFixed(4)),
      chargedPeriods: totalFunding.periods,
      missingPeriods: totalFunding.missing,
      coverageFrom,
      coverageTo,
      points: fundingByBucket.size,
      note: fundingNote,
    },
    balance: balanceRounded,
    equityValue: Number((balanceRounded + (floating?.pnl ?? 0)).toFixed(2)),
    reversals: 0,
    floating,
    status,
    trades,
    equity,
  };
}
