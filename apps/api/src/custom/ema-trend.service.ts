import { Injectable, Logger } from '@nestjs/common';
import { MarketService } from '../market/market.service';
import type { Candle } from '../market/types';
import { adx, atr, ema, sma } from '../signals/indicators';
import {
  MAINTENANCE_MARGIN_RATE,
  isolatedLiquidationPrice,
  NOTIONAL_PER_TRADE,
  START_BALANCE,
  runSimulation,
  type FundingRatePoint,
  type SimResult,
  type SimSignal,
  type SimTrade,
} from '../backtest/engine';
import { buildRegimes, MARKET_REGIME_RULE } from '../backtest/regime';
import { STRATEGY_START_TS, windowDays } from '../backtest/window';
import { OkxMetricsService } from '../sentiment/okx-metrics.service';
import { buildHtfEmaSeries, buildHtfSmaSeries } from './martingale-trend';

const CACHE_TTL = 30 * 60_000;
/** 4H EMA80 / MA80 需要约 1280 根 15m 预热，再留缓冲 */
const MIN_BARS = 1600;

/** 全站统一趋势口径：15m 快线 50 × 4H 慢线 80 */
const EMA_FAST = 50;
const EMA_SLOW = 80;
/** 滞回带默认 0：与 15m EMA50 × 4H EMA80 / 15m MA50 × 4H MA80 反手完全一致 */
const DEFAULT_BAND_PCT = 0;

interface TrendConfig {
  method: TrendMethod;
  fast: number;
  slow: number;
  /** 滞回带：快线需超过慢线 × (1 + bandPct) 才做多、低于慢线 × (1 − bandPct) 才做空；带内维持原方向 */
  bandPct: number;
}

/** T3 对照页的固定候选（全部在同一段历史里比较，注意参数敏感性） */
const COMPARE_PRESETS: {
  id: string;
  label: string;
  note: string;
  config: TrendConfig;
}[] = [
  {
    id: 'ema-15m50-4h80-band0',
    label: '15m EMA50 × 4H EMA80 · 无滞回（基线）',
    note: '与 T1 完全一致：15m EMA50 ≥ 4H EMA80 即做多，< 即做空',
    config: { method: 'ema', fast: 50, slow: 80, bandPct: 0 },
  },
  {
    id: 'ema-15m50-4h80-band025',
    label: '15m EMA50 × 4H EMA80 · 滞回 0.25%',
    note: '15m EMA50 超过 4H EMA80 0.25% 才反多、低于 4H EMA80 0.25% 才反空，带内维持原方向',
    config: { method: 'ema', fast: 50, slow: 80, bandPct: 0.0025 },
  },
  {
    id: 'ema-15m50-4h80-band050',
    label: '15m EMA50 × 4H EMA80 · 滞回 0.5%',
    note: '15m EMA50 超过 4H EMA80 0.5% 才反多、低于 4H EMA80 0.5% 才反空，带内维持原方向',
    config: { method: 'ema', fast: 50, slow: 80, bandPct: 0.005 },
  },
  {
    id: 'ema-15m50-4h80-band080',
    label: '15m EMA50 × 4H EMA80 · 滞回 0.8%',
    note: '15m EMA50 超过 4H EMA80 0.8% 才反多、低于 4H EMA80 0.8% 才反空，带内维持原方向',
    config: { method: 'ema', fast: 50, slow: 80, bandPct: 0.008 },
  },
  {
    id: 'ema-15m50-4h100-band075',
    label: '15m EMA50 × 4H EMA100 · 滞回 0.75%',
    note: '慢线拉长到 4H EMA100，叠加 0.75% 滞回带',
    config: { method: 'ema', fast: 50, slow: 100, bandPct: 0.0075 },
  },
  {
    id: 'ema-15m25-4h100-band0',
    label: '15m EMA25 × 4H EMA100 · 快线加速对照',
    note: '快线缩短到 15m EMA25、慢线 4H EMA100，不加滞回带',
    config: { method: 'ema', fast: 25, slow: 100, bandPct: 0 },
  },
];

const TREND_OVERFIT_NOTE =
  '滞回带宽度与均线周期是在同一段历史上横向比较挑出来的（样本内选择），参数稍变（例如 0.25% 与 0.3%）结果可能大幅变化，存在明显过拟合风险；请同时看扣费前毛利、笔数、2025 / 2026 分年盈亏与最大回撤，不要只看净盈亏排名';

/** 少于这个笔数视为样本不足，结论需谨慎 */
const MIN_TRADES = 30;

/** 每笔保证金固定 1 万，开仓名义 = 保证金 × 杠杆（与引擎 leverage 口径一致） */
const MARGIN_PER_TRADE = NOTIONAL_PER_TRADE;
/** taker 0.05% 单边，开仓、平仓各收一次 */
const FEE_RATE = 0.0005;

export const LEVERAGE_OPTIONS = [1, 3, 5, 8, 10] as const;
export type EmaTrendLeverage = (typeof LEVERAGE_OPTIONS)[number];
export const DEFAULT_LEVERAGE: EmaTrendLeverage = 5;

/** 保证金模式：逐仓（单笔保证金独立）或全仓（账户本金 100,000 USDT 共同担保） */
export type EmaTrendMarginMode = 'isolated' | 'cross';
export const DEFAULT_MARGIN_MODE: EmaTrendMarginMode = 'isolated';

/** 均线口径：EMA（指数移动平均）或 MA（简单移动平均） */
export type TrendMethod = 'ema' | 'ma';
export const DEFAULT_METHOD: TrendMethod = 'ema';
export const METHOD_LABEL: Record<TrendMethod, string> = {
  ema: 'EMA',
  ma: 'MA',
};

type Side = 'long' | 'short';

export interface EmaTrendRiskSummary {
  marginMode: EmaTrendMarginMode;
  leverage: number;
  marginPerTrade: number;
  notionalPerTrade: number;
  maintenanceMarginRate: number;
  feePerSide: number;
  roundTripFee: number;
  /** 逐仓强平价因子；全仓为初始净值 100,000 USDT、零资金费的参考因子 */
  longLiquidationFactor: number;
  shortLiquidationFactor: number;
  /** 强平价相对开仓价的变动百分比（多头为负、空头为正） */
  longLiquidationMovePct: number;
  shortLiquidationMovePct: number;
}

export interface EmaTrendResult {
  days: number;
  /** 均线口径：ema = 15m EMA50 × 4H EMA80，ma = 15m MA50 × 4H MA80 */
  method: TrendMethod;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  /** 本次回测使用的最后一根已收盘 15m K 线时间（缓存按它失效） */
  barTs: number;
  generatedAt: number;
  /** 本次回测使用的保证金模式 */
  marginMode: EmaTrendMarginMode;
  /** 本次回测使用的杠杆 */
  leverage: number;
  leverageOptions: number[];
  defaultLeverage: number;
  /** 成交明细「市场」列的判定口径说明 */
  regimeNote: string;
  /** EMA 趋势策略不限市况 */
  regime: 'both';
  /** 当前杠杆下每笔保证金占用与强平价口径 */
  risk: EmaTrendRiskSummary;
  /** 扣费前毛利（已平仓成交，未扣手续费与资金费） */
  grossPnl: number;
  /** 已平仓成交双边手续费合计 */
  totalFee: number;
  params: {
    ma: { kind: TrendMethod; fast: number; slow: number; bandPct: number };
    principal: number;
    marginMode: EmaTrendMarginMode;
    marginPerTrade: number;
    notionalPerTrade: number;
    leverage: number;
    maintenanceMarginRate: number;
    feeRate: number;
    minTrades: number;
  };
  rules: string[];
  /** 反手口径的平仓说明（唯一离场口径） */
  exitsReverse: string[];
  /** 全周期单段回测结果（仅反手模式） */
  result: SimResult;
  /** 笔数是否达到 30 笔的统计门槛 */
  enough: boolean;
  /** 本口径被强平的笔数 */
  liquidationCount: number;
  /** 强平占已平仓笔数的比例（%） */
  liquidationRatePct: number;
  /** 最差单笔盈亏（负数） */
  maxSingleLoss: number;
  /** 净盈亏 − 前 5 大盈利之和 */
  netExTop5: number;
  /** 前 5 大盈利之和 ÷ 全部盈利之和（%） */
  top5ProfitSharePct: number;
  /** 前 5 大盈利之和 ÷ 净盈亏（%，净盈亏 ≤ 0 时为 0） */
  top5NetSharePct: number;
  /** 直白结论：当前杠杆下是否赚钱 */
  verdict: string;
}

export interface TrendCompareVariant {
  id: string;
  label: string;
  note: string;
  config: { fast: number; slow: number; bandPct: number };
  result: EmaTrendResult;
}

export interface TrendCompareResult {
  days: number;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  barTs: number;
  generatedAt: number;
  marginMode: EmaTrendMarginMode;
  leverage: number;
  leverageOptions: number[];
  defaultLeverage: number;
  regimeNote: string;
  regime: 'both';
  risk: EmaTrendRiskSummary;
  overfitNote: string;
  params: {
    principal: number;
    marginMode: EmaTrendMarginMode;
    marginPerTrade: number;
    notionalPerTrade: number;
    leverage: number;
    maintenanceMarginRate: number;
    feeRate: number;
    minTrades: number;
  };
  variants: TrendCompareVariant[];
}

const pad2 = (value: number) => String(value).padStart(2, '0');

function timeLabel(ts: number): string {
  const date = new Date(ts);
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

function normalizeLeverage(raw?: string | number): EmaTrendLeverage {
  const value = typeof raw === 'number' ? raw : Number(raw);
  return (LEVERAGE_OPTIONS as readonly number[]).includes(value)
    ? (value as EmaTrendLeverage)
    : DEFAULT_LEVERAGE;
}

function normalizeMarginMode(raw?: string | number): EmaTrendMarginMode {
  return raw === 'cross' ? 'cross' : DEFAULT_MARGIN_MODE;
}

function normalizeMethod(raw?: string | number): TrendMethod {
  return raw === 'ma' ? 'ma' : DEFAULT_METHOD;
}

function concentrationOf(trades: SimTrade[]): {
  maxSingleLoss: number;
  netExTop5: number;
  top5ProfitSharePct: number;
  top5NetSharePct: number;
} {
  if (!trades.length) {
    return {
      maxSingleLoss: 0,
      netExTop5: 0,
      top5ProfitSharePct: 0,
      top5NetSharePct: 0,
    };
  }
  const net = trades.reduce((sum, trade) => sum + trade.pnl, 0);
  const wins = trades
    .filter((trade) => trade.pnl > 0)
    .map((trade) => trade.pnl)
    .sort((a, b) => b - a);
  const grossWins = wins.reduce((sum, value) => sum + value, 0);
  const top5 = wins.slice(0, 5).reduce((sum, value) => sum + value, 0);
  const worst = trades.reduce(
    (min, trade) => Math.min(min, trade.pnl),
    Number.POSITIVE_INFINITY,
  );
  return {
    maxSingleLoss: Number(worst.toFixed(2)),
    netExTop5: Number((net - top5).toFixed(2)),
    top5ProfitSharePct:
      grossWins > 0 ? Number(((top5 / grossWins) * 100).toFixed(1)) : 0,
    top5NetSharePct: net > 0 ? Number(((top5 / net) * 100).toFixed(1)) : 0,
  };
}

function fmtMoney(value: number): string {
  return Number.isInteger(value)
    ? value.toLocaleString('en-US')
    : value.toFixed(2);
}

function fmtSigned(value: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}`;
}

@Injectable()
export class EmaTrendService {
  private readonly logger = new Logger(EmaTrendService.name);
  private readonly cache = new Map<
    string,
    { at: number; barTs: number; result: EmaTrendResult }
  >();
  private readonly pending = new Map<string, Promise<EmaTrendResult>>();
  private readonly compareCache = new Map<
    string,
    { at: number; barTs: number; result: TrendCompareResult }
  >();
  private readonly comparePending = new Map<string, Promise<TrendCompareResult>>();

  constructor(
    private readonly marketService: MarketService,
    private readonly metricsService: OkxMetricsService,
  ) {}

  async run(
    rawLeverage?: string | number,
    rawMarginMode?: string | number,
    rawMethod?: string | number,
  ): Promise<EmaTrendResult> {
    const leverage = normalizeLeverage(rawLeverage);
    const marginMode = normalizeMarginMode(rawMarginMode);
    const method = normalizeMethod(rawMethod);
    // 与全站统一窗口：2025-01-01 起至今
    const start = STRATEGY_START_TS;
    // 缓存只在「同一均线口径 + 同一杠杆 + 同一保证金模式 + 同一根最新已收盘 15m K 线」下复用
    const { candle } = await this.marketService.getLatestClosedCandle('15m');
    const latestBarTs = candle?.timestamp ?? 0;
    const cacheKey = `${start}:${method}:${leverage}:${marginMode}`;
    const cached = this.cache.get(cacheKey);
    if (
      cached &&
      cached.barTs === latestBarTs &&
      Date.now() - cached.at < CACHE_TTL
    ) {
      return cached.result;
    }

    const pendingKey = `${cacheKey}:${latestBarTs}`;
    const inflight = this.pending.get(pendingKey);
    if (inflight) return inflight;

    const config: TrendConfig = {
      method,
      fast: EMA_FAST,
      slow: EMA_SLOW,
      bandPct: DEFAULT_BAND_PCT,
    };
    const task = this.compute(start, leverage, marginMode, config).finally(() => {
      this.pending.delete(pendingKey);
    });
    this.pending.set(pendingKey, task);
    return task;
  }

  async runCompare(
    rawLeverage?: string | number,
    rawMarginMode?: string | number,
  ): Promise<TrendCompareResult> {
    const leverage = normalizeLeverage(rawLeverage);
    const marginMode = normalizeMarginMode(rawMarginMode);
    const start = STRATEGY_START_TS;
    const { candle } = await this.marketService.getLatestClosedCandle('15m');
    const latestBarTs = candle?.timestamp ?? 0;
    const cacheKey = `${start}:compare:${leverage}:${marginMode}`;
    const cached = this.compareCache.get(cacheKey);
    if (
      cached &&
      cached.barTs === latestBarTs &&
      Date.now() - cached.at < CACHE_TTL
    ) {
      return cached.result;
    }
    const pendingKey = `${cacheKey}:${latestBarTs}`;
    const inflight = this.comparePending.get(pendingKey);
    if (inflight) return inflight;
    const task = this.computeCompare(start, leverage, marginMode)
      .then((result) => {
        this.compareCache.set(cacheKey, {
          at: Date.now(),
          barTs: latestBarTs,
          result,
        });
        return result;
      })
      .finally(() => {
        this.comparePending.delete(pendingKey);
      });
    this.comparePending.set(pendingKey, task);
    return task;
  }

  private async loadHistory(start: number): Promise<{
    candles: Candle[];
    source: string;
    funding: FundingRatePoint[];
  }> {
    const [fifteen, metrics] = await Promise.all([
      this.marketService.getHistorySince('15m', start),
      this.metricsService.get().catch((error) => {
        this.logger.warn(
          `资金费率历史抓取失败，反手模式资金费将按缺口标注：${(error as Error).message}`,
        );
        return null;
      }),
    ]);
    if (fifteen.candles.length < MIN_BARS) {
      throw new Error(`15m 历史 K 线不足，只拿到 ${fifteen.candles.length} 根`);
    }
    return {
      candles: fifteen.candles,
      source: fifteen.source.label,
      funding: metrics?.funding ?? [],
    };
  }

  private async computeCompare(
    start: number,
    leverage: EmaTrendLeverage,
    marginMode: EmaTrendMarginMode,
  ): Promise<TrendCompareResult> {
    const { candles, source, funding } = await this.loadHistory(start);
    const variants: TrendCompareVariant[] = COMPARE_PRESETS.map((preset) => ({
      id: preset.id,
      label: preset.label,
      note: preset.note,
      config: {
        fast: preset.config.fast,
        slow: preset.config.slow,
        bandPct: preset.config.bandPct,
      },
      result: this.simulate(
        start,
        source,
        candles,
        funding,
        leverage,
        marginMode,
        preset.config,
      ),
    }));
    const first = variants[0].result;
    return {
      days: first.days,
      timeframe: '15m',
      source,
      bars: first.bars,
      from: first.from,
      to: first.to,
      barTs: first.barTs,
      generatedAt: Date.now(),
      marginMode,
      leverage,
      leverageOptions: [...LEVERAGE_OPTIONS],
      defaultLeverage: DEFAULT_LEVERAGE,
      regimeNote: MARKET_REGIME_RULE,
      regime: 'both',
      risk: first.risk,
      overfitNote: TREND_OVERFIT_NOTE,
      params: {
        principal: first.params.principal,
        marginMode,
        marginPerTrade: first.params.marginPerTrade,
        notionalPerTrade: first.params.notionalPerTrade,
        leverage,
        maintenanceMarginRate: first.params.maintenanceMarginRate,
        feeRate: first.params.feeRate,
        minTrades: first.params.minTrades,
      },
      variants,
    };
  }

  private async compute(
    start: number,
    leverage: EmaTrendLeverage,
    marginMode: EmaTrendMarginMode,
    config: TrendConfig,
  ): Promise<EmaTrendResult> {
    const method = config.method;
    const started = Date.now();
    const { candles, source, funding } = await this.loadHistory(start);

    const result = this.simulate(
      start,
      source,
      candles,
      funding,
      leverage,
      marginMode,
      config,
    );
    this.cache.set(
      `${start}:${method}:${config.fast}:${config.slow}:${config.bandPct}:${leverage}:${marginMode}`,
      {
        at: Date.now(),
        barTs: candles[candles.length - 1].timestamp,
        result,
      },
    );
    const marginLabel = marginMode === 'cross' ? '全仓' : '逐仓';
    const label = METHOD_LABEL[method];
    this.logger.log(
      `${label}${config.fast} × 4H ${label}${config.slow}${
        config.bandPct > 0 ? ` 滞回 ${(config.bandPct * 100).toFixed(2)}%` : ''
      } 趋势反手回测（全周期单段 · ${marginLabel} · ${leverage}x 反手）完成：${result.days} 天 / 15m ${
        candles.length
      } 根 / ${result.result.trades.length} 笔 / 强平 ${
        result.liquidationCount
      } 次，耗时 ${Date.now() - started} ms`,
    );
    return result;
  }

  private simulate(
    start: number,
    source: string,
    candles: Candle[],
    funding: FundingRatePoint[],
    leverage: EmaTrendLeverage,
    marginMode: EmaTrendMarginMode,
    config: TrendConfig,
  ): EmaTrendResult {
    const { method, fast, slow, bandPct } = config;
    const isCross = marginMode === 'cross';
    const marginLabel = isCross ? '全仓' : '逐仓';
    const label = METHOD_LABEL[method];
    const days = windowDays(start, candles[candles.length - 1].timestamp);

    const closes = candles.map((candle) => candle.close);
    const average =
      method === 'ma'
        ? (values: number[], period: number) => sma(values, period)
        : (values: number[], period: number) => ema(values, period);
    const fastSeries = average(closes, fast);
    /** 慢线固定取 4H 周期：由完整 4H 柱计算并映射回 15m，盘中保持不变 */
    const slowSeries =
      method === 'ma'
        ? buildHtfSmaSeries(candles, 240, slow)
        : buildHtfEmaSeries(candles, 240, slow);
    const fastLabel = `15m ${label}${fast}`;
    const slowLabel = `4H ${label}${slow}`;
    const atrSeries = atr(candles, 14);
    const regimes = buildRegimes(candles, adx(candles, 14), atrSeries);

    const windowFrom = candles[0].timestamp;
    const windowTo = candles[candles.length - 1].timestamp;

    const marginPerTrade = MARGIN_PER_TRADE;
    const notionalPerTrade = marginPerTrade * leverage;
    const feePerSide = notionalPerTrade * FEE_RATE;
    const roundTripFee = feePerSide * 2;
    // 逐仓按开仓价推导固定强平价；全仓按账户权益共同担保，这里给出初始净值 100,000 USDT、零资金费的参考因子
    const longLiquidationFactor = isCross
      ? Math.max(
          0,
          (notionalPerTrade - START_BALANCE) /
            (notionalPerTrade * (1 - MAINTENANCE_MARGIN_RATE)),
        )
      : (1 - 1 / leverage) / (1 - MAINTENANCE_MARGIN_RATE);
    const shortLiquidationFactor = isCross
      ? (START_BALANCE + notionalPerTrade) /
        (notionalPerTrade * (1 + MAINTENANCE_MARGIN_RATE))
      : (1 + 1 / leverage) / (1 + MAINTENANCE_MARGIN_RATE);
    const risk: EmaTrendRiskSummary = {
      marginMode,
      leverage,
      marginPerTrade,
      notionalPerTrade,
      maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
      feePerSide: Number(feePerSide.toFixed(2)),
      roundTripFee: Number(roundTripFee.toFixed(2)),
      longLiquidationFactor: Number(longLiquidationFactor.toFixed(6)),
      shortLiquidationFactor: Number(shortLiquidationFactor.toFixed(6)),
      longLiquidationMovePct: Number(
        ((longLiquidationFactor - 1) * 100).toFixed(2),
      ),
      shortLiquidationMovePct: Number(
        ((shortLiquidationFactor - 1) * 100).toFixed(2),
      ),
    };

    const crossLiquidationRule = `全仓强平：维持保证金率 ${(
      MAINTENANCE_MARGIN_RATE * 100
    ).toFixed(1)}%，账户固定本金 ${fmtMoney(
      START_BALANCE,
    )} USDT 全部作为持仓的共同担保（不再把单笔亏损限于 ${fmtMoney(
      marginPerTrade,
    )} USDT 保证金）；多头强平价 = (数量 × 开仓价 − 当前净值 + 已计资金费) ÷ [数量 × (1 − 维持保证金率)]，空头强平价 = (当前净值 + 数量 × 开仓价 − 已计资金费) ÷ [数量 × (1 + 维持保证金率)]；每根 15m 按已实现净值、持仓数量与已计资金费动态重算，最低价 / 最高价触及时按强平价强平（开盘跳空越过按开盘价），强平后若当根收盘目标方向仍有效则当根收盘重新开仓，保持始终在场`;

    const signals = this.buildSignals({
      candles,
      fastSeries,
      slowSeries,
      leverage,
      marginMode,
      label,
      fast,
      slow,
      bandPct,
    });

    const result = runSimulation({
      idPrefix: `${method}-${fast}-${slow}${bandPct > 0 ? `-band${bandPct}` : ''}-reverse-${marginMode}-${leverage}x`,
      candles,
      startIndex: 0,
      mode: 'reverse',
      regimes,
      atr: atrSeries,
      leverage,
      maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
      marginMode,
      funding,
      signalAt: (index) => signals[index],
    });

    const liquidationCount = result.trades.filter(
      (trade) => trade.reason === 'liquidation',
    ).length;
    const concentration = concentrationOf(result.trades);
    const enough = result.stats.count >= MIN_TRADES;
    const totalFee = result.trades.length * roundTripFee;
    const grossPnl =
      result.stats.netPnl + totalFee + (result.funding?.totalCost ?? 0);

    const verdict = `当前 ${marginLabel} ${leverage}x 杠杆下全周期净盈亏 ${fmtSigned(
      result.stats.netPnl,
    )} USDT，盈亏净值 ${result.balance.toFixed(2)}（含浮动 ${result.equityValue.toFixed(
      2,
    )}），共 ${result.stats.count} 笔、反手 ${result.reversals} 次、强平 ${liquidationCount} 次。`;

    return {
      days,
      method,
      timeframe: '15m',
      source,
      bars: candles.length,
      from: windowFrom,
      to: windowTo,
      barTs: windowTo,
      generatedAt: Date.now(),
      marginMode,
      leverage,
      leverageOptions: [...LEVERAGE_OPTIONS],
      defaultLeverage: DEFAULT_LEVERAGE,
      regimeNote: MARKET_REGIME_RULE,
      regime: 'both',
      risk,
      grossPnl: Number(grossPnl.toFixed(2)),
      totalFee: Number(totalFee.toFixed(2)),
      params: {
        ma: { kind: method, fast, slow, bandPct },
        principal: START_BALANCE,
        marginMode,
        marginPerTrade,
        notionalPerTrade,
        leverage,
        maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
        feeRate: FEE_RATE,
        minTrades: MIN_TRADES,
      },
      rules: [
        '全周期单段回测：不做训练/验证切分，每笔开仓只用当时及之前已收盘的 15m K 线，不使用未来数据',
        bandPct > 0
          ? `方向判定（滞回带 ${(bandPct * 100).toFixed(2)}%）：每根已收盘 15m 用收盘价计算 ${fastLabel}，慢线取最近一根已收盘 4H K 线计算的 ${slowLabel}（盘中保持不变）；快线 > 慢线 × (1 + ${(bandPct * 100).toFixed(2)}%) 目标方向为做多，快线 < 慢线 × (1 − ${(bandPct * 100).toFixed(2)}%) 目标方向为做空，带内维持上一根的目标方向不变`
          : `方向判定：每根已收盘 15m 用收盘价计算 ${fastLabel}，慢线取最近一根已收盘 4H K 线计算的 ${slowLabel}（盘中保持不变）；${fastLabel} ≥ ${slowLabel} 目标方向为做多，${fastLabel} < ${slowLabel} 目标方向为做空`,
        `始终在场：${slowLabel} 预热完成（约 80 根 4H K 线 ≈ 13.3 天）后的第一根已收盘 15m 按收盘价开仓；此后每根 15m 按目标方向对齐仓位——同向继续持有，方向翻转时立刻反手，不留空仓`,
        '反手模式：方向由多转空时当根 15m 收盘价平多并立刻开空，由空转多时当根 15m 收盘价平空并立刻开多；不设止损、不设止盈、不设超时',
        `杠杆与保证金：可选 ${LEVERAGE_OPTIONS.join('x / ')}x（当前 ${leverage}x，默认 ${DEFAULT_LEVERAGE}x）；保证金模式可选逐仓 / 全仓（当前${marginLabel}，默认逐仓）；每笔开仓保证金口径固定 ${fmtMoney(
          marginPerTrade,
        )} USDT，开仓名义 = 保证金 × 杠杆 = ${fmtMoney(
          notionalPerTrade,
        )} USDT，BTC 数量 = 开仓名义 ÷ 开仓价；不按盈亏复利`,
        isCross
          ? crossLiquidationRule
          : `逐仓强平：维持保证金率 ${(
              MAINTENANCE_MARGIN_RATE * 100
            ).toFixed(
              1,
            )}%，多头强平价 = 开仓价 × (1 − 1/杠杆) ÷ (1 − 维持保证金率) = 开仓价 × ${longLiquidationFactor.toFixed(
              4,
            )}（约 ${risk.longLiquidationMovePct.toFixed(
              2,
            )}%）；空头强平价 = 开仓价 × (1 + 1/杠杆) ÷ (1 + 维持保证金率) = 开仓价 × ${shortLiquidationFactor.toFixed(
              4,
            )}（约 +${risk.shortLiquidationMovePct.toFixed(
              2,
            )}%）；每根 15m 的最低价 / 最高价触及时按强平价强平，保证金基本归零，强平后若当根收盘目标方向仍有效则当根收盘重新开仓，保持始终在场`,
        isCross
          ? `全仓模式下初始本金 ${fmtMoney(
              START_BALANCE,
            )} USDT 共同担保：当前 ${leverage}x 开仓名义 ${fmtMoney(
              notionalPerTrade,
            )} USDT，初始净值下多头参考强平价因子约 ${longLiquidationFactor.toFixed(
              4,
            )}（${risk.longLiquidationMovePct.toFixed(
              2,
            )}%）、空头约 ${shortLiquidationFactor.toFixed(
              4,
            )}（${risk.shortLiquidationMovePct.toFixed(
              2,
            )}%）；实际强平价随账户净值与已计资金费逐根变化，开仓名义、手续费、资金费与盈亏都随杠杆放大`
          : `杠杆越高强平价越近：3x 多头约 −33.0%、5x 约 −19.6%、8x 约 −12.1%、10x 约 −9.5%，越容易触发强平；保证金占用固定 ${fmtMoney(
              marginPerTrade,
            )} USDT，但开仓名义、手续费、资金费与盈亏都随杠杆放大`,
        '手续费：开仓、平仓各按开仓名义 × 0.05% 收取，单笔往返合计 2 × 开仓名义 × 0.05%；反手时平旧仓与开新仓分别计费',
        '同一时刻只持一个方向，不加仓也不减仓；唯一离场口径为反手模式，见平仓依据',
        `不设市况过滤：${label} 趋势策略在震荡市与趋势市都照常开仓与反手（成交明细「市场」列仅按通用口径标注供复盘）`,
        MARKET_REGIME_RULE,
      ],
      exitsReverse: [
        `没有止损、没有止盈、没有超时，任何情况下都不主动离场（${marginLabel}强平除外）`,
        bandPct > 0
          ? `持多期间 ${fastLabel} 跌破 ${slowLabel} × (1 − ${(bandPct * 100).toFixed(2)}%)（目标方向变为做空）→ 当根 15m 收盘价平多并立刻开空，反之同理（反手）`
          : `持多期间 ${fastLabel} 下穿 ${slowLabel}（目标方向变为做空）→ 当根 15m 收盘价平多并立刻开空，反之同理（反手）`,
        '平仓与反向开仓在同一时点完成，手续费按「平 + 开」两笔各收一次',
        isCross
          ? `全仓强平：维持保证金率 ${(
              MAINTENANCE_MARGIN_RATE * 100
            ).toFixed(
              1,
            )}%，按账户整体权益动态重算多头强平价 = (数量 × 开仓价 − 当前净值 + 已计资金费) ÷ [数量 × (1 − 维持保证金率)]、空头强平价 = (当前净值 + 数量 × 开仓价 − 已计资金费) ÷ [数量 × (1 + 维持保证金率)]；15m 最低 / 最高价触及时按强平价强平（开盘跳空越过按开盘价），亏损由整个账户权益承担；强平后若当根收盘目标方向仍有效则当根收盘重新开仓`
          : `逐仓强平：维持保证金率 ${(
              MAINTENANCE_MARGIN_RATE * 100
            ).toFixed(1)}%；多头强平价 = 开仓价 × ${longLiquidationFactor.toFixed(
              4,
            )}（约 ${risk.longLiquidationMovePct.toFixed(
              2,
            )}%），空头强平价 = 开仓价 × ${shortLiquidationFactor.toFixed(
              4,
            )}（约 +${risk.shortLiquidationMovePct.toFixed(
              2,
            )}%）；15m 最低 / 最高价触及时按强平价强平，强平价随杠杆变化，杠杆越高越容易触发；强平后若当根收盘目标方向仍有效则当根收盘重新开仓`,
        `仓位与保证金：每笔保证金口径固定 ${fmtMoney(
          marginPerTrade,
        )} USDT${
          isCross ? '（全仓下由账户 100,000 USDT 权益共同担保，非亏损上限）' : ''
        }，开仓名义 = 保证金 × ${leverage}x = ${fmtMoney(
          notionalPerTrade,
        )} USDT，BTC 数量 = 开仓名义 ÷ 开仓价；同一时刻只持一个方向、不加仓`,
        `资金费：反手模式按 8 小时结算点逐期扣减（多头付正费率、空头收正费率），每期 = ${fmtMoney(
          notionalPerTrade,
        )} USDT 名义 × 当期费率；覆盖不到的结算点按 0 未计并标注`,
        `单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × ${fmtMoney(
          notionalPerTrade,
        )} USDT − 手续费（开、平各 ${fmtMoney(
          feePerSide,
        )} USDT）− 资金费；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另计浮动`,
        '数据末尾未平仓位按最后收盘价计浮动，不计入已平仓笔数与胜负统计',
        `不因浮亏扩大或持有时间过长而离场（${marginLabel}强平除外）`,
      ],
      result,
      enough,
      liquidationCount,
      liquidationRatePct:
        result.stats.count > 0
          ? Number(((liquidationCount / result.stats.count) * 100).toFixed(1))
          : 0,
      maxSingleLoss: concentration.maxSingleLoss,
      netExTop5: concentration.netExTop5,
      top5ProfitSharePct: concentration.top5ProfitSharePct,
      top5NetSharePct: concentration.top5NetSharePct,
      verdict,
    };
  }

  /**
   * 每根已收盘 15m 都给出当前目标方向：
   * 快线 ≥ 慢线 → 做多，快线 < 慢线 → 做空（EMA 或 MA 口径）。
   * 引擎在反手模式下同向信号只消化不动仓、反向信号即平旧仓并开新仓、空仓即开仓，
   * 因此始终在场，且方向翻转时自动反手。
   */
  private buildSignals(input: {
    candles: Candle[];
    fastSeries: number[];
    slowSeries: number[];
    leverage: EmaTrendLeverage;
    marginMode: EmaTrendMarginMode;
    label: string;
    fast: number;
    slow: number;
    bandPct: number;
  }): (SimSignal | null)[] {
    const {
      candles,
      fastSeries,
      slowSeries,
      leverage,
      marginMode,
      label,
      fast: fastPeriod,
      slow: slowPeriod,
      bandPct,
    } = input;
    const signals: (SimSignal | null)[] = new Array(candles.length).fill(null);
    const isCross = marginMode === 'cross';
    const marginPerTrade = MARGIN_PER_TRADE;
    const notionalPerTrade = marginPerTrade * leverage;
    const longLiquidationFactor =
      (1 - 1 / leverage) / (1 - MAINTENANCE_MARGIN_RATE);
    const shortLiquidationFactor =
      (1 + 1 / leverage) / (1 + MAINTENANCE_MARGIN_RATE);
    let prevSide: Side | null = null;

    for (let i = 0; i < candles.length; i += 1) {
      const fast = fastSeries[i];
      const slow = slowSeries[i];
      if (!Number.isFinite(fast) || !Number.isFinite(slow)) continue;

      let side: Side;
      if (bandPct > 0 && prevSide) {
        if (fast > slow * (1 + bandPct)) side = 'long';
        else if (fast < slow * (1 - bandPct)) side = 'short';
        else side = prevSide;
      } else {
        side = fast >= slow ? 'long' : 'short';
      }
      prevSide = side;
      const bar = candles[i];
      const entryPrice = bar.close;

      let liquidationNotes: string[];
      if (isCross) {
        liquidationNotes = [
          `杠杆 ${leverage}x 全仓：每笔保证金口径 ${fmtMoney(
            marginPerTrade,
          )} USDT，开仓名义 ${fmtMoney(
            notionalPerTrade,
          )} USDT（= 保证金 × ${leverage}）；账户本金 ${fmtMoney(
            START_BALANCE,
          )} USDT 共同担保`,
          `全仓强平价随账户净值与已计资金费逐根重算（维持保证金率 ${(
            MAINTENANCE_MARGIN_RATE * 100
          ).toFixed(1)}%）：多头 = (数量 × 开仓价 − 当前净值 + 已计资金费) ÷ [数量 × (1 − 维持保证金率)]，空头 = (当前净值 + 数量 × 开仓价 − 已计资金费) ÷ [数量 × (1 + 维持保证金率)]`,
        ];
      } else {
        const liquidationPrice = isolatedLiquidationPrice(
          side,
          entryPrice,
          leverage,
          MAINTENANCE_MARGIN_RATE,
        );
        const factor =
          side === 'long' ? longLiquidationFactor : shortLiquidationFactor;
        liquidationNotes = [
          `杠杆 ${leverage}x 逐仓：每笔保证金占用 ${fmtMoney(
            marginPerTrade,
          )} USDT，开仓名义 ${fmtMoney(
            notionalPerTrade,
          )} USDT（= 保证金 × ${leverage}）`,
          `${side === 'long' ? '多头' : '空头'}强平价 ${liquidationPrice.toFixed(
            1,
          )}（开仓价 ${entryPrice.toFixed(
            1,
          )} × ${factor.toFixed(4)}，维持保证金率 ${(
            MAINTENANCE_MARGIN_RATE * 100
          ).toFixed(1)}%）`,
        ];
      }

      signals[i] = {
        side,
        notes: [
          `15m ${timeLabel(bar.timestamp)}：15m ${label}${fastPeriod} ${fast.toFixed(
            1,
          )} ${fast >= slow ? '≥' : '<'} 4H ${label}${slowPeriod} ${slow.toFixed(
            1,
          )}${
            bandPct > 0
              ? `（滞回 ±${(bandPct * 100).toFixed(2)}%）`
              : ''
          } → 目标方向${side === 'long' ? '做多' : '做空'}`,
          ...liquidationNotes,
        ],
      };
    }

    return signals;
  }
}
