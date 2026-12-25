import type { SimStatus, SimStatusAction } from '../backtest/engine';
import type { RegimeEvidence } from '../backtest/regime';
import { adx as adxSeries, boll, ema as emaSeries } from '../signals/indicators';
import {
  MARTINGALE_FUNDING_INTERVAL_MS,
  MARTINGALE_START_BALANCE,
  buildFundingNote,
  computeRisk,
  computeStats,
  crossLiquidationPriceOf,
  type MartingaleCandle,
  type MartingaleConfig,
  type MartingaleFloating,
  type MartingaleFundingPoint,
  type MartingaleLayer,
  type MartingaleReason,
  type MartingaleResult,
  type MartingaleSide,
  type MartingaleTrade,
} from './martingale-engine';

/**
 * 九、状态机马丁格尔（4H 定方向 · 8h 资金费率门控 · 15m 触发 · 全仓 10x）：
 * - 4H 状态机（UP / DOWN / RANGE / HOLD）每根 4H 收盘计算、连续 2 根确认才切换；
 * - 总保证金上限常态 10,000 USDT，趋势 + 资金费率顺风时升档到 20,000 USDT；
 * - L0 保证金 2,000 USDT（名义 20,000），几何加仓 1.25x、最多 5 层（L0–L4）；
 * - 首层间距 max(2%, 1.5×ATR_1h%)，后续每层 ×1.30 递宽，两次补仓间隔至少 4H；
 * - 浅层（L0–L1）净利 +0.9% 激活移动止盈（保本锁 +0.5%、回撤 0.3%）；
 *   深层（L2+）均价净利 +0.6% 固定限价逃生；36h / 48h 时间止损；
 * - 账户硬熔断：浮亏 -15% 强平全部；相对权益高点回撤 -10% 锁回 10,000；单月 -18% 停机 72h。
 */

export type Regime4H = 'UP' | 'DOWN' | 'RANGE' | 'HOLD';

export interface FourHourRegimePoint {
  ts: number;
  closeTs: number;
  close: number;
  raw: Regime4H;
  regime: Regime4H;
  ema50: number | null;
  ema50Prev: number | null;
  ema200: number | null;
  adx: number | null;
  er: number | null;
  bbw: number | null;
  bbwPct: number | null;
}

export interface RegimeMartingaleConfig {
  id: string;
  leverage: number;
  baseL0Margin: number;
  stepMult: number;
  maxLayers: number;
  capBaseMargin: number;
  capBoostMargin: number;
  hardStopPct: number;
  ddLockPct: number;
  monthlyStopPct: number;
  monthlyStopHours: number;
  feeRate: number;
  maintenanceMarginRate: number;
  /** 浅层移动止盈：净利达到 0.9% 激活，保本锁 +0.5%，回撤 0.3% 平仓 */
  shallowTakeProfitPct: number;
  trailingLockPct: number;
  trailingDrawdownPct: number;
  /** 深层（L2+）固定限价逃生：均价净利 +0.6% 全平 */
  deepTakeProfitPct: number;
  timeStopHours1: number;
  timeStopHours2: number;
  /** 首层间距与递宽 */
  minFirstSpacingPct: number;
  atr1hMult: number;
  spacingGrow: number;
  addCooldownHours: number;
  /** SFP 扫低 / 扫高放量门槛：当根量 ≥ 1.8 × 前 20 根均量 */
  sfpVolumeMult: number;
  sweepLookback: number;
  /** 升级 / 逆风资金费率 Z-Score 阈值 */
  boostFrZ: number;
  headwindFrZ: number;
  /** 4H 状态机阈值（可选，默认与规则一致；供参数寻优覆盖） */
  erPeriod?: number;
  emaFast?: number;
  emaSlow?: number;
  adxPeriod?: number;
  adxTrendMin?: number;
  erTrendMin?: number;
  erRangeMax?: number;
  bbPeriod?: number;
  bbMult?: number;
  bbwLookbackBars?: number;
  bbwCompressMin?: number;
  regimeConfirmBars?: number;
  /** 15m 入场方式：both = 布林触轨 + SFP 都启用；band = 仅触轨；sfp = 仅 SFP */
  entryMode?: 'both' | 'band' | 'sfp';
  /** 趋势状态（UP / DOWN）的布林触轨位置：mid = 中轨；band = 中下轨 / 中上轨（下轨 / 上轨） */
  trendBandTouch?: 'mid' | 'band';
  /** 36h / 48h 时间止损阈值 */
  timeStopBreakevenPct?: number;
  timeStopDeepPct?: number;
}

export const REGIME_MARTINGALE_DEFAULT_CONFIG: RegimeMartingaleConfig = {
  id: 'RM1',
  leverage: 10,
  baseL0Margin: 2_000,
  stepMult: 1.25,
  maxLayers: 5,
  capBaseMargin: 10_000,
  capBoostMargin: 20_000,
  hardStopPct: -0.15,
  ddLockPct: -0.1,
  monthlyStopPct: -0.18,
  monthlyStopHours: 72,
  feeRate: 0.0005,
  maintenanceMarginRate: 0.005,
  shallowTakeProfitPct: 0.009,
  trailingLockPct: 0.005,
  trailingDrawdownPct: 0.003,
  deepTakeProfitPct: 0.006,
  timeStopHours1: 36,
  timeStopHours2: 48,
  minFirstSpacingPct: 0.02,
  atr1hMult: 1.5,
  spacingGrow: 1.3,
  addCooldownHours: 4,
  sfpVolumeMult: 1.8,
  sweepLookback: 32,
  boostFrZ: 1.0,
  headwindFrZ: 1.5,
};

/** 4H 状态机参数 */
const ER_PERIOD = 14;
const EMA_FAST = 50;
const EMA_SLOW = 200;
const ADX_PERIOD = 14;
const BB_PERIOD = 20;
const BB_MULT = 2;
/** 90 天 ≈ 540 根 4H K 线 */
const BBW_LOOKBACK_BARS = 540;
const BBW_MIN_SAMPLES = 90;
const BBW_COMPRESSED_MIN = 0.15;
const ER_RANGE_MAX = 0.25;
const ER_TREND_MIN = 0.35;
const ADX_TREND_MIN = 25;
/** 连续 2 根 4H 同向才切换状态 */
const REGIME_CONFIRM_BARS = 2;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function timeLabel(ts: number): string {
  const date = new Date(ts);
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

function fmt(value: number, digits = 1): string {
  return value.toFixed(digits);
}

/**
 * 4H 状态机：每根已收盘 4H K 线计算一次原始状态，连续 2 根一致才切换确认状态。
 * 指标全部只用当根及之前的 4H 收盘数据。
 */
export function build4HRegimeSeries(
  candles: MartingaleCandle[],
  config: RegimeMartingaleConfig = REGIME_MARTINGALE_DEFAULT_CONFIG,
): FourHourRegimePoint[] {
  const erPeriod = config.erPeriod ?? ER_PERIOD;
  const emaFastPeriod = config.emaFast ?? EMA_FAST;
  const emaSlowPeriod = config.emaSlow ?? EMA_SLOW;
  const adxPeriod = config.adxPeriod ?? ADX_PERIOD;
  const bbPeriod = config.bbPeriod ?? BB_PERIOD;
  const bbMult = config.bbMult ?? BB_MULT;
  const bbwLookbackBars = config.bbwLookbackBars ?? BBW_LOOKBACK_BARS;
  const bbwMinSamples = Math.min(BBW_MIN_SAMPLES, Math.max(30, Math.floor(bbwLookbackBars / 5)));
  const bbwCompressedMin = config.bbwCompressMin ?? BBW_COMPRESSED_MIN;
  const erRangeMax = config.erRangeMax ?? ER_RANGE_MAX;
  const erTrendMin = config.erTrendMin ?? ER_TREND_MIN;
  const adxTrendMin = config.adxTrendMin ?? ADX_TREND_MIN;
  const confirmBars = Math.max(1, config.regimeConfirmBars ?? REGIME_CONFIRM_BARS);
  const closes = candles.map((candle) => candle.close);
  const ema50 = emaSeries(closes, emaFastPeriod);
  const ema200 = emaSeries(closes, emaSlowPeriod);
  const adx = adxSeries(candles, adxPeriod);
  const bands = boll(closes, bbPeriod, bbMult);

  const length = candles.length;
  const bbw = new Array<number>(length).fill(Number.NaN);
  const er = new Array<number>(length).fill(Number.NaN);
  for (let i = 0; i < length; i += 1) {
    const mid = bands.mid[i];
    if (Number.isFinite(mid) && mid > 0) {
      bbw[i] = (bands.upper[i] - bands.lower[i]) / mid;
    }
    if (i >= erPeriod) {
      const change = Math.abs(closes[i] - closes[i - erPeriod]);
      let path = 0;
      for (let j = i - erPeriod + 1; j <= i; j += 1) {
        path += Math.abs(closes[j] - closes[j - 1]);
      }
      if (path > 0) er[i] = change / path;
    }
  }

  const bbwPct = new Array<number>(length).fill(Number.NaN);
  for (let i = 0; i < length; i += 1) {
    if (!Number.isFinite(bbw[i])) continue;
    const from = Math.max(0, i - bbwLookbackBars + 1);
    let count = 0;
    let below = 0;
    for (let j = from; j <= i; j += 1) {
      if (!Number.isFinite(bbw[j])) continue;
      count += 1;
      if (bbw[j] <= bbw[i]) below += 1;
    }
    if (count >= bbwMinSamples) bbwPct[i] = below / count;
  }

  const points: FourHourRegimePoint[] = [];
  let regime: Regime4H = 'HOLD';
  let pendingRaw: Regime4H | null = null;
  let pendingCount = 0;

  for (let i = 0; i < length; i += 1) {
    const c = closes[i];
    const e50 = ema50[i];
    const e50Prev = i > 0 ? ema50[i - 1] : Number.NaN;
    const e200 = ema200[i];
    const a = adx[i];
    const e = er[i];
    const bp = bbwPct[i];

    let raw: Regime4H;
    if (
      !Number.isFinite(c) ||
      !Number.isFinite(e50) ||
      !Number.isFinite(e50Prev) ||
      !Number.isFinite(e200) ||
      !Number.isFinite(a) ||
      !Number.isFinite(e) ||
      !Number.isFinite(bp)
    ) {
      raw = 'HOLD';
    } else if (bp < bbwCompressedMin) {
      raw = 'HOLD';
    } else if (e < erRangeMax) {
      raw = 'RANGE';
    } else if (
      a >= adxTrendMin &&
      e >= erTrendMin &&
      c > e200 &&
      e50 > e50Prev
    ) {
      raw = 'UP';
    } else if (
      a >= adxTrendMin &&
      e >= erTrendMin &&
      c < e200 &&
      e50 < e50Prev
    ) {
      raw = 'DOWN';
    } else {
      raw = 'HOLD';
    }

    if (raw === regime) {
      pendingRaw = null;
      pendingCount = 0;
    } else {
      if (pendingRaw === raw) pendingCount += 1;
      else {
        pendingRaw = raw;
        pendingCount = 1;
      }
      if (pendingCount >= confirmBars) {
        regime = raw;
        pendingRaw = null;
        pendingCount = 0;
      }
    }

    points.push({
      ts: candles[i].timestamp,
      closeTs: candles[i].timestamp + 4 * 60 * 60_000,
      close: c,
      raw,
      regime,
      ema50: Number.isFinite(e50) ? e50 : null,
      ema50Prev: Number.isFinite(e50Prev) ? e50Prev : null,
      ema200: Number.isFinite(e200) ? e200 : null,
      adx: Number.isFinite(a) ? a : null,
      er: Number.isFinite(e) ? e : null,
      bbw: Number.isFinite(bbw[i]) ? bbw[i] : null,
      bbwPct: Number.isFinite(bp) ? bp : null,
    });
  }
  return points;
}

/**
 * 动态保证金上限：常态 10,000 / 升档 20,000。
 * 与总纲口径一致：RANGE / HOLD、权益高点回撤 ≤ -10%、逆风资金费率 Z-Score 都锁回 10,000。
 */
export function resolveCapMargin(input: {
  regime: Regime4H;
  frRate: number | null;
  frZ: number | null;
  bbwPct: number | null;
  ddPct: number;
  prevCap: number;
  config?: RegimeMartingaleConfig;
}): number {
  const config = input.config ?? REGIME_MARTINGALE_DEFAULT_CONFIG;
  const { regime, frRate, frZ, bbwPct, ddPct, prevCap } = input;
  if (ddPct <= config.ddLockPct || regime === 'HOLD' || regime === 'RANGE') {
    return config.capBaseMargin;
  }
  if (frZ === null) return config.capBaseMargin;
  const widthOk = (bbwPct ?? 0) >= (config.bbwCompressMin ?? BBW_COMPRESSED_MIN);
  if (regime === 'DOWN') {
    if (frZ <= -config.headwindFrZ) return config.capBaseMargin;
    if (frRate !== null && frRate > 0 && frZ >= config.boostFrZ && widthOk) {
      return config.capBoostMargin;
    }
    if (prevCap >= config.capBoostMargin && frZ >= 0.3) {
      return config.capBoostMargin;
    }
  } else if (regime === 'UP') {
    if (frZ >= config.headwindFrZ) return config.capBaseMargin;
    if (frRate !== null && frRate < 0 && frZ <= -config.boostFrZ && widthOk) {
      return config.capBoostMargin;
    }
    if (prevCap >= config.capBoostMargin && frZ <= -0.3) {
      return config.capBoostMargin;
    }
  }
  return config.capBaseMargin;
}

export function isHeadwind(side: MartingaleSide, frZ: number | null, config: RegimeMartingaleConfig): boolean {
  if (frZ === null) return false;
  return side === 'long' ? frZ >= config.headwindFrZ : frZ <= -config.headwindFrZ;
}

/** 15m 入场判断使用的布林带与扫低 / 扫高信号 */
export interface EntrySignalContext {
  bbMid: number[];
  bbUpper: number[];
  bbLower: number[];
  /** 是否出现 SFP 扫低收回（long） */
  sfpLow: boolean[];
  /** 是否出现 SFP 扫高收回（short） */
  sfpHigh: boolean[];
}

function volumeMa(values: number[], index: number, period: number): number {
  if (index < period) return Number.NaN;
  let sum = 0;
  for (let j = index - period; j < index; j += 1) sum += values[j];
  return sum / period;
}

export function buildEntrySignalContext(
  candles: MartingaleCandle[],
  config: RegimeMartingaleConfig = REGIME_MARTINGALE_DEFAULT_CONFIG,
): EntrySignalContext {
  const closes = candles.map((candle) => candle.close);
  const bands = boll(
    closes,
    config.bbPeriod ?? BB_PERIOD,
    config.bbMult ?? BB_MULT,
  );
  const length = candles.length;
  const sfpLow = new Array<boolean>(length).fill(false);
  const sfpHigh = new Array<boolean>(length).fill(false);
  const lookback = config.sweepLookback;
  for (let i = lookback; i < length; i += 1) {
    let prevLow = Number.POSITIVE_INFINITY;
    let prevHigh = Number.NEGATIVE_INFINITY;
    for (let j = i - lookback; j < i; j += 1) {
      if (candles[j].low < prevLow) prevLow = candles[j].low;
      if (candles[j].high > prevHigh) prevHigh = candles[j].high;
    }
    const ma20 = volumeMa(candles.map((c) => c.volume), i, 20);
    const volOk =
      Number.isFinite(ma20) &&
      ma20 > 0 &&
      candles[i].volume >= config.sfpVolumeMult * ma20;
    if (candles[i].low < prevLow && candles[i].close > prevLow && volOk) {
      sfpLow[i] = true;
    }
    if (candles[i].high > prevHigh && candles[i].close < prevHigh && volOk) {
      sfpHigh[i] = true;
    }
  }
  return {
    bbMid: bands.mid,
    bbUpper: bands.upper,
    bbLower: bands.lower,
    sfpLow,
    sfpHigh,
  };
}

interface OpenCycle {
  side: MartingaleSide;
  entryTs: number;
  entryIndex: number;
  entryRegime: Regime4H;
  entryCap: number;
  boost: boolean;
  firstEntryPrice: number;
  lastFillPrice: number;
  lastFillTs: number;
  baseSpacing: number;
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
  trailActive: boolean;
  trailPeakNetPct: number;
}

export interface RegimeMartingaleSignal {
  ts: number;
  side: MartingaleSide;
  label: string;
  note: string;
}

export interface RegimeMartingaleStateSnapshot {
  ts: number;
  regime: Regime4H;
  raw: Regime4H;
  cap: number;
  frRate: number | null;
  frZ: number | null;
  bbwPct: number | null;
  er: number | null;
  adx: number | null;
  ddPct: number;
  boosted: boolean;
  headwind: boolean;
  haltedUntil: number;
}

export interface RegimeMartingaleRunInput {
  idPrefix: string;
  candles: MartingaleCandle[];
  funding: MartingaleFundingPoint[];
  /** 每根 15m 对齐后的 4H 状态（bar 收盘后可知） */
  regimeByBar: (FourHourRegimePoint | null)[];
  /** 每根 15m 对齐后的资金费率与 Z-Score */
  fundingRateByBar: (number | null)[];
  fundingZByBar: (number | null)[];
  /** 每根 15m 对齐后的 1h ATR 占价格比例（小数） */
  atr1hPctByBar: (number | null)[];
  entryContext: EntrySignalContext;
  config: RegimeMartingaleConfig;
  warmupBars?: number;
}

export interface RegimeMartingaleRunOutput {
  result: MartingaleResult;
  signals: RegimeMartingaleSignal[];
  regimeBars: Record<Regime4H, number>;
  regimeTrades: Record<
    Regime4H,
    { trades: number; wins: number; pnl: number }
  >;
  regimeTimeline: { ts: number; regime: Regime4H; cap: number }[];
  lastState: RegimeMartingaleStateSnapshot | null;
  hardStops: number;
  monthlyHalts: number;
  trailingExits: number;
  timeStops: number;
  maxCombinedMarginUsed: number;
}

const BAR_MS = 15 * 60_000;
const HOUR_MS = 60 * 60_000;

function unrealizedGross(
  side: MartingaleSide,
  qty: number,
  avgPrice: number,
  price: number,
): number {
  return side === 'long' ? qty * (price - avgPrice) : qty * (avgPrice - price);
}

function regimeEvidence(
  point: FourHourRegimePoint | null,
  fallbackRegime: Regime4H,
): RegimeEvidence {
  const regime = point?.regime ?? fallbackRegime;
  const bandPct = point?.bbwPct != null ? point.bbwPct * 100 : null;
  const label = regime === 'RANGE' || regime === 'HOLD' ? 'range' : 'trend';
  return {
    label,
    gate: 'band-only',
    adx: point?.adx ?? null,
    adxTrend: regime === 'UP' || regime === 'DOWN',
    bandWidth: point?.bbw != null ? Number((point.bbw * 100).toFixed(2)) : null,
    bandPct: bandPct != null ? Number(bandPct.toFixed(0)) : null,
    bandTrend: (point?.bbwPct ?? 0) >= BBW_COMPRESSED_MIN,
    devAtr: null,
    devPct: null,
    devTrend: false,
    votes: regime === 'UP' || regime === 'DOWN' ? 1 : 0,
    text:
      `4H 状态 ${regime}：ER ${point?.er != null ? point.er.toFixed(2) : '--'} · ` +
      `ADX ${point?.adx != null ? point.adx.toFixed(1) : '--'} · ` +
      `带宽分位 ${bandPct != null ? `${bandPct.toFixed(0)}%` : '--'}`,
  };
}

function monthKeyOf(ts: number): string {
  const date = new Date(ts);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

export function runRegimeMartingale(
  input: RegimeMartingaleRunInput,
): RegimeMartingaleRunOutput {
  const {
    idPrefix,
    candles,
    funding,
    regimeByBar,
    fundingRateByBar,
    fundingZByBar,
    atr1hPctByBar,
    entryContext,
    config,
    warmupBars = 60,
  } = input;
  const {
    leverage,
    baseL0Margin,
    stepMult,
    maxLayers,
    feeRate,
    maintenanceMarginRate,
    capBaseMargin,
    capBoostMargin,
  } = config;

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

  const layerWeightSum = (() => {
    let sum = 0;
    for (let k = 0; k < maxLayers; k += 1) sum += stepMult ** k;
    return sum;
  })();
  /** 首单名义（L0）= 2,000 × 10 = 20,000；每层按 1.25x */
  const baseNotional = baseL0Margin * leverage;
  const layerNotional = (layer: number) => baseNotional * stepMult ** layer;
  const layerMargin = (layer: number) => baseL0Margin * stepMult ** layer;
  void layerWeightSum;

  let balance = MARTINGALE_START_BALANCE;
  const cycles: Record<MartingaleSide, OpenCycle | null> = {
    long: null,
    short: null,
  };
  let peakEquity = MARTINGALE_START_BALANCE;
  let maxMtMDrawdownPct = 0;
  const trades: MartingaleTrade[] = [];
  const equity: { ts: number; balance: number }[] = [
    { ts: candles[0]?.timestamp ?? 0, balance: MARTINGALE_START_BALANCE },
  ];
  const signals: RegimeMartingaleSignal[] = [];
  const regimeTimeline: { ts: number; regime: Regime4H; cap: number }[] = [];
  const regimeBars: Record<Regime4H, number> = {
    UP: 0,
    DOWN: 0,
    RANGE: 0,
    HOLD: 0,
  };
  const regimeTrades: Record<
    Regime4H,
    { trades: number; wins: number; pnl: number }
  > = {
    UP: { trades: 0, wins: 0, pnl: 0 },
    DOWN: { trades: 0, wins: 0, pnl: 0 },
    RANGE: { trades: 0, wins: 0, pnl: 0 },
    HOLD: { trades: 0, wins: 0, pnl: 0 },
  };

  const totalFunding = { cost: 0, paid: 0, received: 0, periods: 0, missing: 0 };
  let totalRealized = 0;
  let prevCap = capBaseMargin;
  let monthKey = candles.length ? monthKeyOf(candles[0].timestamp) : '';
  let monthStartEquity = MARTINGALE_START_BALANCE;
  const haltedMonths = new Set<string>();
  let haltUntil = 0;
  let hardStops = 0;
  let hardStopped = false;
  let monthlyHalts = 0;
  let trailingExits = 0;
  let timeStops = 0;
  let maxCombinedMarginUsed = 0;
  let lastState: RegimeMartingaleStateSnapshot | null = null;
  let lastRegime: Regime4H = 'HOLD';
  let lastRaw: Regime4H = 'HOLD';

  const pendingEntry: Record<MartingaleSide, { triggerTs: number; note: string } | null> = {
    long: null,
    short: null,
  };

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

  const usedMarginTotal = () =>
    (cycles.long ? cycles.long.marginUsed : 0) +
    (cycles.short ? cycles.short.marginUsed : 0);

  const fundingCostTotal = () =>
    (cycles.long ? cycles.long.fundingCost : 0) +
    (cycles.short ? cycles.short.fundingCost : 0);

  const markEquityAt = (price: number): number => {
    let gross = 0;
    let exitFees = 0;
    let fundingCost = 0;
    for (const side of ['long', 'short'] as MartingaleSide[]) {
      const open = cycles[side];
      if (!open) continue;
      const avg = open.costBasis / open.qty;
      gross += unrealizedGross(open.side, open.qty, avg, price);
      exitFees += open.qty * price * feeRate;
      fundingCost += open.fundingCost;
    }
    return balance + gross - exitFees - fundingCost;
  };

  const liqOf = (open: OpenCycle): number => {
    if (!(open.qty > 0)) return 0;
    const avg = open.costBasis / open.qty;
    return crossLiquidationPriceOf(
      open.side,
      avg,
      open.qty,
      balance,
      open.fundingCost,
      maintenanceMarginRate,
    );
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
      if (amount >= 0) open.fundingPaid += amount;
      else open.fundingReceived += -amount;
      open.fundingPeriods += 1;
    }
    open.lastFundingTs = Math.max(open.lastFundingTs, toTs);
  };

  /** 净盈利比例（相对本轮名义）：已扣开仓 / 加仓手续费、预估平仓手续费与已计资金费 */
  const netPctAt = (open: OpenCycle, price: number): number => {
    const avg = open.costBasis / open.qty;
    const gross = unrealizedGross(open.side, open.qty, avg, price);
    const closeFee = open.qty * price * feeRate;
    return (gross - open.entryFee - closeFee - open.fundingCost) / open.costBasis;
  };

  /** 求净盈利比例等于 target 时的价格 */
  const priceForNetPct = (open: OpenCycle, target: number): number => {
    const avg = open.costBasis / open.qty;
    const targetAmount = target * open.costBasis;
    if (open.side === 'long') {
      return (
        (targetAmount + open.qty * avg + open.entryFee + open.fundingCost) /
        (open.qty * (1 - feeRate))
      );
    }
    return (
      (open.qty * avg - open.entryFee - open.fundingCost - targetAmount) /
      (open.qty * (1 + feeRate))
    );
  };

  const spacingFor = (open: OpenCycle, layerIndex: number): number => {
    // layerIndex：即将开的层号，L1 = 1 → 首层间距；L2 = 2 → 1.30×；L3 = 3 → 1.30²×；L4 = 4 → 1.30³×
    return open.baseSpacing * config.spacingGrow ** (layerIndex - 1);
  };

  const addPriceFor = (open: OpenCycle): number => {
    const dist = spacingFor(open, open.layers);
    return open.side === 'long'
      ? open.lastFillPrice * (1 - dist)
      : open.lastFillPrice * (1 + dist);
  };

  const closeCycle = (
    open: OpenCycle,
    price: number,
    ts: number,
    reason: MartingaleReason,
    index: number,
    extraNotes: string[] = [],
  ) => {
    updateRisk(open, price, price);
    const avg = open.costBasis / open.qty;
    const gross = unrealizedGross(open.side, open.qty, avg, price);
    const closeFee = open.qty * price * feeRate;
    const totalFee = open.entryFee + closeFee;
    const pnl = gross - totalFee - open.fundingCost;
    balance = Number((balance + gross - closeFee - open.fundingCost).toFixed(4));
    totalRealized += pnl;
    totalFunding.cost += open.fundingCost;
    totalFunding.paid += open.fundingPaid;
    totalFunding.received += open.fundingReceived;
    totalFunding.periods += open.fundingPeriods;
    totalFunding.missing += open.fundingMissingPeriods;

    const reasonLabel =
      reason === 'tp'
        ? '深层固定限价逃生'
        : reason === 'trail'
          ? '浅层移动止盈'
          : reason === 'timeout'
            ? '时间止损'
            : reason === 'circuit'
              ? '账户硬熔断'
              : reason === 'liquidation'
                ? '爆仓强平'
                : reason === 'stop'
                  ? '硬止损'
                  : '反手';
    const notes = [
      ...open.baseNotes,
      ...open.layerLog,
      ...extraNotes,
      `结束（${reasonLabel}）：${timeLabel(ts)} @ ${fmt(
        price,
      )}，持仓均价 ${fmt(avg)}，共 ${open.layers} 层，持仓 ${Math.max(
        0,
        Math.round((ts - open.entryTs) / BAR_MS),
      )} 根 15m`,
      `强平价（全仓 10x / MMR ${(maintenanceMarginRate * 100).toFixed(1)}%）：${fmt(
        open.liquidationPrice,
      )}；期间最小强平缓冲 ${Math.max(
        0,
        open.minLiquidationBufferPct,
      ).toFixed(2)}%`,
      `本轮峰值保证金 ${fmt(open.peakMarginUsed, 2)} USDT（占本轮起始权益 ${fmt(
        open.peakMarginRatioPct,
        2,
      )}%），最大浮亏 ${fmt(open.maxFloatingLoss, 2)} USDT（${fmt(
        open.maxFloatingLossPct,
        2,
      )}%）`,
    ];
    const point = regimeByBar[open.entryIndex] ?? null;
    const market = regimeEvidence(point, open.entryRegime);
    const trade: MartingaleTrade = {
      id: `${idPrefix}-${open.side}-${open.entryTs}`,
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
      marginMode: 'cross',
      barsHeld: Math.max(0, Math.round((ts - open.entryTs) / BAR_MS)),
      entryNotes: notes,
      regime: market.label,
      market,
      multiplier: stepMult,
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
    };
    trades.push(trade);
    const bucket = regimeTrades[open.entryRegime];
    bucket.trades += 1;
    if (pnl > 0) bucket.wins += 1;
    bucket.pnl += pnl;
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
    cycles[open.side] = null;
  };

  const openCycle = (
    side: MartingaleSide,
    index: number,
    bar: MartingaleCandle,
    regime: Regime4H,
    cap: number,
    triggerNote: string,
    entryRegimePoint: FourHourRegimePoint | null,
    frRate: number | null,
    frZ: number | null,
  ) => {
    const price = bar.close;
    if (!(price > 0)) return;
    const notional = layerNotional(0);
    const qty = notional / price;
    const margin = layerMargin(0);
    const fee = notional * feeRate;
    const equityAtEntry = balance;
    balance -= fee;
    const atrPct = atr1hPctByBar[index];
    const atrSpacing = Number.isFinite(atrPct)
      ? config.atr1hMult * (atrPct as number)
      : Number.NaN;
    const baseSpacing = Math.max(
      config.minFirstSpacingPct,
      Number.isFinite(atrSpacing) ? atrSpacing : 0,
    );
    const entryTs = bar.timestamp;
    const boost = cap >= capBoostMargin;
    const baseNotes = [
      `4H 状态：${regime}（${regimeEvidence(entryRegimePoint, regime).text}）${
        boost ? '；资金费率顺风 → 总保证金上限升档 20,000 USDT' : '；总保证金上限 10,000 USDT'
      }${frRate !== null && frZ !== null ? `；资金费率 ${(frRate * 100).toFixed(4)}% · Z-Score ${frZ.toFixed(2)}` : ''}`,
      triggerNote,
      `仓位：全仓 ${leverage}x，L0 保证金 ${fmt(baseL0Margin, 0)} USDT（名义 ${fmt(
        notional,
        0,
      )} USDT），加仓倍数 ${stepMult}x、最多 ${maxLayers} 层；首层间距 ${(
        baseSpacing * 100
      ).toFixed(2)}%（max(2%, 1.5×ATR_1h%)，后续每层 ×${config.spacingGrow} 递宽，补仓间隔至少 ${config.addCooldownHours}h）`,
      `离场规则：浅层 L0–L1 净利 ≥${(config.shallowTakeProfitPct * 100).toFixed(1)}% 激活移动止盈（保本锁 +${(config.trailingLockPct * 100).toFixed(1)}%，回撤 ${(config.trailingDrawdownPct * 100).toFixed(1)}% 平仓）；深层 L2+ 均价净利 +${(config.deepTakeProfitPct * 100).toFixed(1)}% 固定限价逃生；持仓 >${config.timeStopHours1}h 降为保本微利逃生，>${config.timeStopHours2}h 深套且趋势转强则全平`,
    ];
    const initialLiq = crossLiquidationPriceOf(
      side,
      price,
      qty,
      balance,
      0,
      maintenanceMarginRate,
    );
    const open: OpenCycle = {
      side,
      entryTs,
      entryIndex: index,
      entryRegime: regime,
      entryCap: cap,
      boost,
      firstEntryPrice: price,
      lastFillPrice: price,
      lastFillTs: entryTs + BAR_MS,
      baseSpacing,
      equityAtEntry,
      qty,
      costBasis: notional,
      marginUsed: margin,
      entryFee: fee,
      layers: 1,
      addCount: 0,
      layerDetails: [
        { ts: entryTs, price, qty, notional, margin, fee },
      ],
      layerLog: [],
      baseNotes,
      fundingCost: 0,
      fundingPeriods: 0,
      fundingMissingPeriods: 0,
      fundingPaid: 0,
      fundingReceived: 0,
      lastFundingTs: entryTs,
      peakMarginUsed: margin,
      peakMarginRatioPct: 0,
      peakExposurePct: 0,
      peakNotional: notional,
      peakLayers: 1,
      maxFloatingLoss: 0,
      maxFloatingLossPct: 0,
      minLiquidationBufferPct: Number.POSITIVE_INFINITY,
      initialLiquidationPrice: initialLiq,
      liquidationPrice: initialLiq,
      skippedAdds: 0,
      trailActive: false,
      trailPeakNetPct: 0,
    };
    updateRisk(open, price, price);
    cycles[side] = open;
    const notes = [...baseNotes];
    lastSignal = { ts: entryTs, price, side, notes };
    if (index === lastIndex) {
      lastBarActions.push({ type: 'open', side, ts: entryTs, price, notes });
      lastBarSignal = { side, notes };
    }
  };

  const canOpenNew = (
    side: MartingaleSide,
    regime: Regime4H,
    haltActive: boolean,
  ): boolean => {
    if (haltActive) return false;
    if (cycles[side]) return false;
    const other = cycles[side === 'long' ? 'short' : 'long'];
    if (regime === 'UP') {
      if (side !== 'long') return false;
      return !other && !cycles.long;
    }
    if (regime === 'DOWN') {
      if (side !== 'short') return false;
      return !other && !cycles.short;
    }
    if (regime === 'RANGE') {
      // 若另一侧已到 L2+（3 层），暂停本侧新开 L0
      if (other && other.layers >= 3) return false;
      return true;
    }
    return false;
  };

  const tryAdd = (
    open: OpenCycle,
    index: number,
    bar: MartingaleCandle,
    regime: Regime4H,
    cap: number,
    frZ: number | null,
    haltActive: boolean,
  ) => {
    if (open.layers >= maxLayers) return;
    if (haltActive) return;
    if (isHeadwind(open.side, frZ, config)) return;
    const matches =
      regime === 'RANGE' ||
      (regime === 'UP' && open.side === 'long') ||
      (regime === 'DOWN' && open.side === 'short');
    if (!matches) return;
    const fillTs = bar.timestamp + BAR_MS;
    if (fillTs - open.lastFillTs < config.addCooldownHours * HOUR_MS) {
      return;
    }
    const nextLayer = open.layers;
    const need = layerMargin(nextLayer);
    if (usedMarginTotal() + need > cap + 1e-9) return;
    const adversePrice = open.side === 'long' ? bar.low : bar.high;
    const available =
      markEquityAt(adversePrice) - usedMarginTotal();
    if (need > available + 1e-9) {
      open.skippedAdds += 1;
      return;
    }
    const addPrice = addPriceFor(open);
    if (!(addPrice > 0)) return;
    const hit =
      open.side === 'long' ? bar.low <= addPrice : bar.high >= addPrice;
    if (!hit) return;
    const fill =
      open.side === 'long'
        ? Math.min(bar.open, addPrice)
        : Math.max(bar.open, addPrice);
    const notional = layerNotional(nextLayer);
    const qty = notional / fill;
    const fee = notional * feeRate;
    balance -= fee;
    open.qty += qty;
    open.costBasis += notional;
    open.marginUsed += need;
    open.entryFee += fee;
    open.layers += 1;
    open.addCount += 1;
    open.lastFillPrice = fill;
    open.lastFillTs = bar.timestamp + BAR_MS;
    open.peakLayers = Math.max(open.peakLayers, open.layers);
    open.peakMarginUsed = Math.max(
      open.peakMarginUsed,
      open.marginUsed,
    );
    open.peakNotional = Math.max(open.peakNotional, open.costBasis);
    open.layerDetails.push({
      ts: bar.timestamp,
      price: fill,
      qty,
      notional,
      margin: need,
      fee,
    });
    open.layerLog.push(
      `加仓单 L${nextLayer} ${timeLabel(bar.timestamp)} @ ${fmt(fill)}（距上一层 ${
        open.side === 'long' ? '下跌' : '上涨'
      } ${(spacingFor(open, nextLayer) * 100).toFixed(2)}%），本层保证金 ${fmt(
        need,
        2,
      )} USDT / 名义 ${fmt(notional, 2)} USDT；当前累计保证金 ${fmt(
        usedMarginTotal(),
        2,
      )} USDT（上限 ${fmt(cap, 0)} USDT）`,
    );
    updateRisk(open, fill, fill);
  };

  const processCycle = (
    side: MartingaleSide,
    index: number,
    bar: MartingaleCandle,
    point: FourHourRegimePoint | null,
    fundingRate: number | null,
    fundingZ: number | null,
    cap: number,
    haltActive: boolean,
  ) => {
    const open = cycles[side];
    if (!open) return;
    const regime: Regime4H = point?.regime ?? 'HOLD';
    const long = open.side === 'long';

    // 1) 资金费
    const intervalStart =
      Math.floor(open.lastFundingTs / MARTINGALE_FUNDING_INTERVAL_MS) + 1;
    const intervalEnd = Math.floor(bar.timestamp / MARTINGALE_FUNDING_INTERVAL_MS);
    if (intervalEnd >= intervalStart) {
      const mark = index > 0 ? candles[index - 1].close : bar.open;
      accrueFunding(open, bar.timestamp, mark);
    } else {
      open.lastFundingTs = Math.max(open.lastFundingTs, bar.timestamp);
    }

    // 2) 强平（跳空 / 盘中）
    const liqBefore = liqOf(open);
    if (long ? bar.open <= liqBefore : bar.open >= liqBefore) {
      closeCycle(open, bar.open, bar.timestamp, 'liquidation', index);
      return;
    }
    if (long ? bar.low <= liqBefore : bar.high >= liqBefore) {
      closeCycle(open, liqBefore, bar.timestamp, 'liquidation', index);
      return;
    }

    // 3) 沿不利方向补仓（受上限、逆风、4H 冷却与状态限制）
    if (cycles[side]) {
      tryAdd(open, index, bar, regime, cap, fundingZ, haltActive);
    }
    if (!cycles[side]) return;

    const avgAfter = open.costBasis / open.qty;
    const favorable = long ? bar.high : bar.low;
    const adverse = long ? bar.low : bar.high;
    updateRisk(open, adverse, adverse);

    // 4) 浅层移动止盈 / 深层固定限价逃生
    if (open.layers <= 2) {
      if (!open.trailActive) {
        const peakCandidate = netPctAt(open, favorable);
        if (peakCandidate >= config.shallowTakeProfitPct) {
          open.trailActive = true;
          open.trailPeakNetPct = peakCandidate;
        }
      } else {
        const peakCandidate = netPctAt(open, favorable);
        if (peakCandidate > open.trailPeakNetPct) {
          open.trailPeakNetPct = peakCandidate;
        }
      }
      if (open.trailActive) {
        const floorPct = Math.max(
          config.trailingLockPct,
          open.trailPeakNetPct - config.trailingDrawdownPct,
        );
        const exitPrice = priceForNetPct(open, floorPct);
        const hit = long ? bar.low <= exitPrice : bar.high >= exitPrice;
        if (hit) {
          const fill = long
            ? Math.min(bar.open, exitPrice)
            : Math.max(bar.open, exitPrice);
          const note = `触发浅层移动止盈：净利曾达 ${(
            open.trailPeakNetPct * 100
          ).toFixed(2)}%（≥${(config.shallowTakeProfitPct * 100).toFixed(
            1,
          )}% 激活），回撤至锁定下限 ${(floorPct * 100).toFixed(
            2,
          )}%（保本锁 +${
            config.trailingLockPct * 100
          }% / 回撤 ${(config.trailingDrawdownPct * 100).toFixed(1)}%）平仓`;
          trailingExits += 1;
          closeCycle(open, fill, bar.timestamp, 'trail', index, [note]);
          return;
        }
      }
    } else {
      const tpPrice = priceForNetPct(open, config.deepTakeProfitPct);
      const hit = long ? bar.high >= tpPrice : bar.low <= tpPrice;
      if (hit) {
        const fill = long
          ? Math.max(bar.open, tpPrice)
          : Math.min(bar.open, tpPrice);
        const note = `触发深层固定限价逃生：L${open.layers - 1} 深层持仓，均价净利达到 +${(
          config.deepTakeProfitPct * 100
        ).toFixed(1)}% 立即全平`;
        closeCycle(open, fill, bar.timestamp, 'tp', index, [note]);
        return;
      }
    }

    // 5) 时间止损（按 15m 收盘判定）
    const barsHeld = Math.max(
      0,
      Math.round((bar.timestamp + BAR_MS - open.entryTs) / BAR_MS),
    );
    const netAtClose = netPctAt(open, bar.close);
    if (barsHeld > (config.timeStopHours1 * 60) / 15) {
      if (netAtClose >= (config.timeStopBreakevenPct ?? 0.001)) {
        timeStops += 1;
        closeCycle(open, bar.close, bar.timestamp, 'timeout', index, [
          `触发 36h 时间止损：持仓 ${barsHeld} 根 15m（>${config.timeStopHours1}h），降为保本微利逃生，当根收盘净利 +${(
            netAtClose * 100
          ).toFixed(2)}% 平仓`,
        ]);
        return;
      }
    }
    if (
      barsHeld > (config.timeStopHours2 * 60) / 15 &&
      netAtClose < (config.timeStopDeepPct ?? -0.02) &&
      trendStrengtheningAgainst(open.side, point)
    ) {
      timeStops += 1;
      closeCycle(open, bar.close, bar.timestamp, 'timeout', index, [
        `触发 48h 时间止损：持仓 ${barsHeld} 根 15m（>${config.timeStopHours2}h），仍深套（净利 ${(
          netAtClose * 100
        ).toFixed(2)}%）且 4H 趋势转强不利，按当根收盘全平`,
      ]);
    }
  };

  const trendStrengtheningAgainst = (
    side: MartingaleSide,
    point: FourHourRegimePoint | null,
  ): boolean => {
    if (!point) return false;
    if (side === 'long') {
      return point.regime === 'DOWN' || (point.ema50Prev != null && point.ema50 != null && point.ema50 < point.ema50Prev);
    }
    return point.regime === 'UP' || (point.ema50Prev != null && point.ema50 != null && point.ema50 > point.ema50Prev);
  };

  for (let i = 0; i < candles.length; i += 1) {
    const bar = candles[i];
    const point = regimeByBar[i] ?? null;
    const regime: Regime4H = point?.regime ?? 'HOLD';
    const raw: Regime4H = point?.raw ?? 'HOLD';
    const frRate = fundingRateByBar[i] ?? null;
    const frZ = fundingZByBar[i] ?? null;
    const bbwPct = point?.bbwPct ?? null;
    // 盘中可用信息：上一根 15m 收盘时已知的 4H 状态与资金费率，避免在 4H 收盘当根盘中提前使用新状态
    const intraPoint = i > 0 ? regimeByBar[i - 1] ?? null : null;
    const intraRegime: Regime4H = intraPoint?.regime ?? 'HOLD';
    const intraFrRate = i > 0 ? fundingRateByBar[i - 1] ?? null : null;
    const intraFrZ = i > 0 ? fundingZByBar[i - 1] ?? null : null;
    const barCloseTs = bar.timestamp + BAR_MS;

    regimeBars[regime] += 1;
    if (regime !== lastRegime) {
      if (i > 0) {
        signals.push({
          ts: bar.timestamp,
          side: regime === 'DOWN' ? 'short' : regime === 'UP' ? 'long' : regime === 'RANGE' ? 'long' : 'long',
          label: `4H 状态切换 → ${regime}`,
          note: `连续 2 根 4H 确认后切换为 ${regime}：${regimeEvidence(point, regime).text}`,
        });
      }
      lastRegime = regime;
      regimeTimeline.push({ ts: bar.timestamp, regime, cap: capBaseMargin });
    }
    lastRaw = raw;

    // 月初重置月度亏损基准
    const currentMonth = monthKeyOf(bar.timestamp);
    if (currentMonth !== monthKey) {
      monthKey = currentMonth;
      monthStartEquity = markEquityAt(i > 0 ? candles[i - 1].close : bar.open);
    }

    const haltActive = hardStopped || bar.timestamp < haltUntil || barCloseTs < haltUntil;

    // 当前权益回撤（上一根收盘估值），用于动态上限锁档
    const priorPrice = i > 0 ? candles[i - 1].close : bar.open;
    const priorEquity = markEquityAt(priorPrice);
    if (priorEquity > peakEquity) peakEquity = priorEquity;
    const ddPct =
      peakEquity > 0 ? (priorEquity - peakEquity) / peakEquity : 0;
    const capIntra = resolveCapMargin({
      regime: intraRegime,
      frRate: intraFrRate,
      frZ: intraFrZ,
      bbwPct: intraPoint?.bbwPct ?? null,
      ddPct,
      prevCap,
      config,
    });
    const cap = resolveCapMargin({
      regime,
      frRate,
      frZ,
      bbwPct,
      ddPct,
      prevCap: capIntra,
      config,
    });
    // 盘中用 capIntra（上一根 15m 收盘已知），收盘开首单用 cap（当根收盘已知）
    prevCap = cap;
    if (regimeTimeline.length) {
      regimeTimeline[regimeTimeline.length - 1].cap = cap;
    }

    const headwind = isHeadwind(cycles.long ? 'long' : cycles.short ? 'short' : regime === 'UP' ? 'long' : regime === 'DOWN' ? 'short' : 'long', frZ, config);

    // 逆风降档停补、HOLD 冻结、旧方向换向停补都在 tryAdd 内按状态 / 风控处理
    processCycle('long', i, bar, intraPoint, intraFrRate, intraFrZ, capIntra, haltActive);
    processCycle('short', i, bar, intraPoint, intraFrRate, intraFrZ, capIntra, haltActive);

    const combinedMargin = usedMarginTotal();
    if (combinedMargin > maxCombinedMarginUsed) {
      maxCombinedMarginUsed = combinedMargin;
    }
    if (combinedMargin > 0) {
      const eqForRatio = balance;
      const ratio = eqForRatio > 0 ? (combinedMargin / eqForRatio) * 100 : 0;
      for (const side of ['long', 'short'] as MartingaleSide[]) {
        const open = cycles[side];
        if (open) open.peakMarginRatioPct = Math.max(open.peakMarginRatioPct, ratio);
      }
    }

    // 账户级权益与包含浮亏的回撤
    const markEq = markEquityAt(bar.close);
    if (markEq > peakEquity) peakEquity = markEq;
    if (peakEquity > 0) {
      maxMtMDrawdownPct = Math.max(
        maxMtMDrawdownPct,
        ((peakEquity - markEq) / peakEquity) * 100,
      );
    }

    // 单月亏损 -18%：停机 72h（每月最多触发一次）
    const monthLossPct = (markEq - monthStartEquity) / monthStartEquity;
    if (
      monthLossPct <= config.monthlyStopPct &&
      !haltedMonths.has(currentMonth)
    ) {
      haltedMonths.add(currentMonth);
      haltUntil = Math.max(
        haltUntil,
        barCloseTs + config.monthlyStopHours * HOUR_MS,
      );
      monthlyHalts += 1;
      signals.push({
        ts: bar.timestamp,
        side: regime === 'DOWN' ? 'short' : 'long',
        label: '单月亏损熔断',
        note: `当月权益较低点回撤 ${(monthLossPct * 100).toFixed(2)}%（≤-18%），停机 72 小时（至 ${timeLabel(
          haltUntil,
        )}）`,
      });
    }

    // 账户硬熔断：持仓期间含浮亏权益达总本金 -15% 平掉全部持仓并停止后续开仓 / 补仓
    const hasOpenPosition = Boolean(cycles.long || cycles.short);
    if (
      !hardStopped &&
      hasOpenPosition &&
      markEq <= MARTINGALE_START_BALANCE * (1 + config.hardStopPct)
    ) {
      let closedAny = false;
      for (const side of ['long', 'short'] as MartingaleSide[]) {
        const open = cycles[side];
        if (!open) continue;
        closeCycle(open, bar.close, bar.timestamp, 'circuit', i, [
          `触发账户硬熔断：账户权益 ${fmt(markEq, 2)} USDT 相对初始本金 100,000 USDT 浮亏达到 ${(
            ((markEq - MARTINGALE_START_BALANCE) / MARTINGALE_START_BALANCE) *
            100
          ).toFixed(2)}%（≤-15%），按当根收盘价平掉全部持仓`,
        ]);
        closedAny = true;
      }
      hardStopped = true;
      if (closedAny) hardStops += 1;
      haltUntil = 8.64e15;
      signals.push({
        ts: bar.timestamp,
        side: regime === 'DOWN' ? 'short' : 'long',
        label: '账户硬熔断',
        note: '全仓浮亏达总本金 -15%，全部平仓并停止后续开仓 / 补仓',
      });
    }

    // 4H 状态切换：旧方向不强行平仓，仅停补，等待止盈 / 时间止损；只在日志记录
    // 15m 入场：先执行上一根挂起的“次根确认”信号，再根据当根收盘生成新的挂起信号
    if (i >= warmupBars) {
      for (const side of ['long', 'short'] as MartingaleSide[]) {
        const pending = pendingEntry[side];
        if (!pending) continue;
        pendingEntry[side] = null;
        const haltNow = barCloseTs < haltUntil;
        if (!canOpenNew(side, regime, haltNow)) continue;
        const need = layerMargin(0);
        if (usedMarginTotal() + need > cap + 1e-9) continue;
        const available = markEquityAt(bar.close) - usedMarginTotal();
        if (need > available + 1e-9) continue;
        openCycle(
          side,
          i,
          bar,
          regime,
          cap,
          `次根确认开首单：${pending.note}，信号当根收盘确认、本根 15m 收盘执行`,
          point,
          frRate,
          frZ,
        );
      }

      for (const side of ['long', 'short'] as MartingaleSide[]) {
        if (cycles[side]) continue;
        const haltNow = barCloseTs < haltUntil;
        if (!canOpenNew(side, regime, haltNow)) continue;
        const need = layerMargin(0);
        if (usedMarginTotal() + need > cap + 1e-9) continue;
        const mid = entryContext.bbMid[i];
        const upper = entryContext.bbUpper[i];
        const lower = entryContext.bbLower[i];
        if (!Number.isFinite(mid) || !Number.isFinite(upper) || !Number.isFinite(lower)) {
          continue;
        }
        let triggerNote: string | null = null;
        const entryMode = config.entryMode ?? 'both';
        const allowSfp = entryMode !== 'band';
        const allowBand = entryMode !== 'sfp';
        const trendTouch = config.trendBandTouch ?? 'mid';
        const longTouch = trendTouch === 'band' ? lower : mid;
        const shortTouch = trendTouch === 'band' ? upper : mid;
        if (side === 'long') {
          if (regime === 'UP') {
            if (allowSfp && entryContext.sfpLow[i]) {
              triggerNote = `顺势做多（UP）SFP 扫低收回：low 跌破前 ${config.sweepLookback} 根低点且收盘收回，成交量 ≥ ${config.sfpVolumeMult}×MA20`;
            } else if (allowBand && bar.low <= longTouch) {
              triggerNote =
                trendTouch === 'band'
                  ? '顺势做多（UP）15m 回调触及布林带中下轨 / 下轨'
                  : '顺势做多（UP）15m 回调触及布林带中轨';
            }
          } else if (regime === 'RANGE') {
            if (allowSfp && entryContext.sfpLow[i]) {
              triggerNote = `震荡双开（RANGE）下轨侧 SFP 扫低收回：low 跌破前 ${config.sweepLookback} 根低点且收盘收回，成交量 ≥ ${config.sfpVolumeMult}×MA20`;
            } else if (allowBand && bar.low <= lower) {
              triggerNote = '震荡双开（RANGE）下轨侧触及布林带下轨';
            }
          }
        } else {
          if (regime === 'DOWN') {
            if (allowSfp && entryContext.sfpHigh[i]) {
              triggerNote = `顺势做空（DOWN）SFP 扫高收回：high 突破前 ${config.sweepLookback} 根高点且收盘跌回，成交量 ≥ ${config.sfpVolumeMult}×MA20`;
            } else if (allowBand && bar.high >= shortTouch) {
              triggerNote =
                trendTouch === 'band'
                  ? '顺势做空（DOWN）15m 反弹触及布林带中上轨 / 上轨'
                  : '顺势做空（DOWN）15m 反弹触及布林带中轨';
            }
          } else if (regime === 'RANGE') {
            if (allowSfp && entryContext.sfpHigh[i]) {
              triggerNote = `震荡双开（RANGE）上轨侧 SFP 扫高收回：high 突破前 ${config.sweepLookback} 根高点且收盘跌回，成交量 ≥ ${config.sfpVolumeMult}×MA20`;
            } else if (allowBand && bar.high >= upper) {
              triggerNote = '震荡双开（RANGE）上轨侧触及布林带上轨';
            }
          }
        }
        if (triggerNote) {
          pendingEntry[side] = { triggerTs: bar.timestamp, note: triggerNote };
        }
      }
    }

    if (i === lastIndex) {
      lastState = {
        ts: barCloseTs,
        regime,
        raw,
        cap,
        frRate,
        frZ,
        bbwPct,
        er: point?.er ?? null,
        adx: point?.adx ?? null,
        ddPct: Number((ddPct * 100).toFixed(2)),
        boosted: cap >= capBoostMargin,
        headwind,
        haltedUntil: haltUntil,
      };
    }
  }

  // 末尾浮动持仓：优先取层数更多 / 先开的一侧
  const openAtEnd = cycles.long ?? cycles.short;
  let floating: MartingaleFloating | null = null;
  let holding: SimStatus['holding'] = null;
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
    const refTarget =
      open.layers <= 2
        ? open.trailActive
          ? Math.max(
              config.trailingLockPct,
              open.trailPeakNetPct - config.trailingDrawdownPct,
            )
          : config.shallowTakeProfitPct
        : config.deepTakeProfitPct;
    const tpPrice = priceForNetPct(open, refTarget);
    const notes = [
      ...open.baseNotes,
      ...open.layerLog,
      `当前持仓：${open.layers} 层，均价 ${fmt(avg)}，浮亏峰值 ${fmt(
        open.maxFloatingLoss,
        2,
      )} USDT${open.trailActive ? `；移动止盈已激活（峰值净利 ${(open.trailPeakNetPct * 100).toFixed(2)}%）` : ''}`,
      `强平价（全仓 10x）：${fmt(liq)}，当前距强平 ${bufferPct.toFixed(2)}%，峰值保证金 ${fmt(
        open.peakMarginUsed,
        2,
      )} USDT`,
    ];
    floating = {
      side: open.side,
      entryTs: open.entryTs,
      multiplier: stepMult,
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
      marginMode: 'cross',
      liquidationPrice: Number(liq.toFixed(2)),
      liquidationBufferPct: Number(bufferPct.toFixed(2)),
      takeProfitPrice: Number(tpPrice.toFixed(2)),
      stopLossPrice: null,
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
    marginBudget: capBaseMargin,
    maxLayers,
    multiplier: stepMult,
    spacing: { type: 'fixed', pct: config.minFirstSpacingPct },
    takeProfitPct: config.deepTakeProfitPct,
    maintenanceMarginRate,
    feeRate,
    marginMode: 'cross',
  };
  const risk = computeRisk(trades, riskConfig, maxMtMDrawdownPct);
  risk.peakMarginUsed = Number(maxCombinedMarginUsed.toFixed(2));
  const peakEq = Math.max(1, MARTINGALE_START_BALANCE + totalRealized);
  risk.peakMarginRatioPct = Number(
    ((maxCombinedMarginUsed / peakEq) * 100).toFixed(2),
  );
  risk.peakAccountExposurePct = Number(
    ((maxCombinedMarginUsed * leverage / peakEq) * 100).toFixed(2),
  );
  risk.peakExposurePct = risk.peakAccountExposurePct;
  risk.peakNotional = Number((maxCombinedMarginUsed * leverage).toFixed(2));
  risk.reversals = 0;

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

  const result: MartingaleResult = {
    mode: 'reverse',
    marginMode: 'cross',
    label: '状态机马丁格尔',
    note: '4H 状态机定方向 + 8h 资金费率门控 + 15m 触发；全仓 10x、L0 2,000 U、1.25x 几何加仓、动态上限 1 万 / 2 万 U',
    stats,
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
    equityValue: Number(
      (balanceRounded + (floating?.pnl ?? 0)).toFixed(2),
    ),
    reversals: 0,
    floating,
    status,
    trades,
    equity,
  };

  return {
    result,
    signals,
    regimeBars,
    regimeTrades,
    regimeTimeline,
    lastState,
    hardStops,
    monthlyHalts,
    trailingExits,
    timeStops,
    maxCombinedMarginUsed,
  };
}
