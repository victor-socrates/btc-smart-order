import { Injectable, Logger } from '@nestjs/common';
import { MarketService } from '../market/market.service';
import type { Candle } from '../market/types';
import { adx, atr, ema, kdj } from '../signals/indicators';
import {
  MAINTENANCE_MARGIN_RATE,
  isolatedLiquidationPrice,
  NOTIONAL_PER_TRADE,
  START_BALANCE,
  runSimulation,
  type FundingRatePoint,
  type ReverseStopLoss,
  type SimResult,
  type SimSignal,
  type SimTrade,
} from '../backtest/engine';
import {
  buildRegimes,
  MARKET_REGIME_OVERFIT_NOTE,
  MARKET_REGIME_RULE,
  type RegimeEvidence,
} from '../backtest/regime';
import { STRATEGY_START_TS, windowDays } from '../backtest/window';
import { OkxMetricsService } from '../sentiment/okx-metrics.service';

const HOUR_MS = 60 * 60_000;
const CACHE_TTL = 30 * 60_000;
/** KDJ 预热 + 至少几百根才有统计意义 */
const MIN_BARS = 400;

const KDJ_N = 9;
const KDJ_K = 3;
const KDJ_D = 3;

/** 少于这个笔数视为样本不足，结论需谨慎 */
const MIN_TRADES = 30;

/** 每笔保证金固定 1 万，开仓名义 = 保证金 × 杠杆（与引擎 leverage 口径一致） */
const MARGIN_PER_TRADE = NOTIONAL_PER_TRADE;
/** taker 0.05% 单边，开仓、平仓各收一次 */
const FEE_RATE = 0.0005;

export const LEVERAGE_OPTIONS = [3, 5, 8, 10] as const;
export type KdjLeverage = (typeof LEVERAGE_OPTIONS)[number];
export const DEFAULT_LEVERAGE: KdjLeverage = 5;

/** 保证金模式：逐仓（单笔保证金独立）或全仓（账户本金 100,000 USDT 共同担保） */
export type KdjMarginMode = 'isolated' | 'cross';
export const DEFAULT_MARGIN_MODE: KdjMarginMode = 'isolated';

/** 风控方案：固定 7 套对照，避免对单段历史做参数网格搜索 */
export const RISK_SCHEME_IDS = [
  'baseline',
  'atr20',
  'atr25',
  'pct5',
  'trend',
  'trend_atr25',
  'range0',
] as const;
export type KdjRiskSchemeId = (typeof RISK_SCHEME_IDS)[number];
export const DEFAULT_RISK_SCHEME: KdjRiskSchemeId = 'baseline';
export type KdjTrendFilter = 'none' | 'ema200-1h';

interface KdjRiskSchemeDef {
  id: KdjRiskSchemeId;
  label: string;
  shortLabel: string;
  note: string;
  stopLoss: ReverseStopLoss | null;
  trendFilter: KdjTrendFilter;
  strictRange: boolean;
}

const RISK_SCHEMES: KdjRiskSchemeDef[] = [
  {
    id: 'baseline',
    label: '现状（反手无止损）',
    shortLabel: '',
    note: '无止损、无趋势过滤，市况 votes ≤ 1 视为震荡市',
    stopLoss: null,
    trendFilter: 'none',
    strictRange: false,
  },
  {
    id: 'atr20',
    label: 'ATR 2× 固定止损',
    shortLabel: 'ATR 2×止损',
    note: '开仓价 ± 2 × ATR(14) 固定止损，其余与现状一致',
    stopLoss: { type: 'atr', multiple: 2 },
    trendFilter: 'none',
    strictRange: false,
  },
  {
    id: 'atr25',
    label: 'ATR 2.5× 固定止损',
    shortLabel: 'ATR 2.5×止损',
    note: '开仓价 ± 2.5 × ATR(14) 固定止损，其余与现状一致',
    stopLoss: { type: 'atr', multiple: 2.5 },
    trendFilter: 'none',
    strictRange: false,
  },
  {
    id: 'pct5',
    label: '固定 5% 止损',
    shortLabel: '固定 5% 止损',
    note: '相对开仓价 5% 固定止损，其余与现状一致',
    stopLoss: { type: 'pct', value: 0.05 },
    trendFilter: 'none',
    strictRange: false,
  },
  {
    id: 'trend',
    label: '1h EMA200 趋势过滤',
    shortLabel: '1h EMA200 趋势',
    note: '只做与最新已收盘 1h EMA200 同向的共振：做多要求开仓价 > EMA200，做空要求开仓价 < EMA200',
    stopLoss: null,
    trendFilter: 'ema200-1h',
    strictRange: false,
  },
  {
    id: 'trend_atr25',
    label: '趋势过滤 + ATR 2.5× 止损',
    shortLabel: '趋势+ATR 2.5×止损',
    note: '1h EMA200 同向过滤 + 开仓价 ± 2.5 × ATR(14) 固定止损',
    stopLoss: { type: 'atr', multiple: 2.5 },
    trendFilter: 'ema200-1h',
    strictRange: false,
  },
  {
    id: 'range0',
    label: '严格震荡（0 票趋势）',
    shortLabel: '严格震荡 0 票',
    note: '三项市况投票必须 0 票趋势才允许开仓（ADX、带宽分位、偏离分位全部不过线）',
    stopLoss: null,
    trendFilter: 'none',
    strictRange: true,
  },
];

type Side = 'long' | 'short';
type Pivot = 'up' | 'down' | null;
type Alignment = 'strict' | 'loose' | 'wide';

export type KdjTrade = SimTrade;

export interface KdjVariant {
  id: string;
  alignment: Alignment;
  alignmentLabel: string;
  label: string;
  note: string;
  /** 该共振口径的全周期单段成绩（仅反手模式） */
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
}

export interface KdjRiskSchemeAlignmentSummary {
  alignment: Alignment;
  alignmentLabel: string;
  count: number;
  winRate: number;
  profitFactor: number;
  netPnl: number;
  maxDrawdown: number;
  maxSingleLoss: number;
  liquidationCount: number;
  netExTop5: number;
  top5ProfitSharePct: number;
  top5NetSharePct: number;
  enough: boolean;
}

export interface KdjRiskSchemeSummary {
  id: KdjRiskSchemeId;
  label: string;
  note: string;
  stopLoss: ReverseStopLoss | null;
  trendFilter: KdjTrendFilter;
  strictRange: boolean;
  byAlignment: KdjRiskSchemeAlignmentSummary[];
}

export interface KdjRiskSummary {
  marginMode: KdjMarginMode;
  leverage: number;
  marginPerTrade: number;
  notionalPerTrade: number;
  maintenanceMarginRate: number;
  feePerSide: number;
  roundTripFee: number;
  /**
   * 强平价因子：
   * - 逐仓：多头 = (1 − 1/杠杆) ÷ (1 − 维持保证金率)，空头 = (1 + 1/杠杆) ÷ (1 + 维持保证金率)
   * - 全仓：按初始账户净值 100,000 USDT、零资金费的参考值；实际强平价随账户净值与已计资金费逐根重算
   */
  longLiquidationFactor: number;
  /** 同上（空头） */
  shortLiquidationFactor: number;
  /** 强平价相对开仓价的变动百分比（多头为负、空头为正） */
  longLiquidationMovePct: number;
  shortLiquidationMovePct: number;
}

export interface KdjResonanceResult {
  days: number;
  timeframe: '15m';
  confirmTimeframe: '1h';
  source: string;
  bars: number;
  h1Bars: number;
  from: number;
  to: number;
  /** 本次回测使用的最后一根已收盘 15m K 线时间（缓存按它失效） */
  barTs: number;
  generatedAt: number;
  /** 本次回测使用的保证金模式 */
  marginMode: KdjMarginMode;
  /** 本次回测使用的风控方案 */
  riskScheme: KdjRiskSchemeId;
  /** 全部风控方案的统计摘要（用于横向对比，不含成交明细） */
  riskSchemes: KdjRiskSchemeSummary[];
  /** 本次回测使用的杠杆 */
  leverage: number;
  leverageOptions: number[];
  defaultLeverage: number;
  /** 成交明细「市场」列的判定口径说明 */
  regimeNote: string;
  /** 按市况挑策略的过拟合提示 */
  regimeOverfitNote: string;
  /** A/B/C 同一段历史里挑口径的过拟合提示 */
  alignmentOverfitNote: string;
  /** KDJ 属于反转指标，只在震荡市开仓 */
  regime: 'range';
  /** 当前杠杆下每笔保证金占用与强平价口径 */
  risk: KdjRiskSummary;
  params: {
    kdj: { n: number; k: number; d: number };
    principal: number;
    marginMode: KdjMarginMode;
    riskScheme: KdjRiskSchemeId;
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
  variants: KdjVariant[];
  /** 全周期净盈亏为正的变体 id */
  profitable: string[];
  /** 直白结论：三档口径在当前杠杆下是否赚钱 */
  verdict: string;
}

interface PivotSeries {
  pivots: Pivot[];
  jTurns: Pivot[];
}

const pad2 = (value: number) => String(value).padStart(2, '0');

function timeLabel(ts: number): string {
  const date = new Date(ts);
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

function normalizeLeverage(raw?: string | number): KdjLeverage {
  const value = typeof raw === 'number' ? raw : Number(raw);
  return (LEVERAGE_OPTIONS as readonly number[]).includes(value)
    ? (value as KdjLeverage)
    : DEFAULT_LEVERAGE;
}

function normalizeMarginMode(raw?: string | number): KdjMarginMode {
  return raw === 'cross' ? 'cross' : DEFAULT_MARGIN_MODE;
}

function normalizeRiskScheme(raw?: string | number): KdjRiskSchemeId {
  return (RISK_SCHEME_IDS as readonly string[]).includes(String(raw))
    ? (raw as KdjRiskSchemeId)
    : DEFAULT_RISK_SCHEME;
}

function stopLossLabel(stop: ReverseStopLoss | null): string {
  if (!stop) return '无止损';
  return stop.type === 'pct'
    ? `固定 ${(stop.value * 100).toFixed(1)}% 止损`
    : `ATR ${stop.multiple}× 固定止损`;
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
    top5NetSharePct:
      net > 0 ? Number(((top5 / net) * 100).toFixed(1)) : 0,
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

/** K 上穿 D 记金叉、下穿记死叉；J 拐头单独取一列 */
function pivotSeries(candles: Candle[]): PivotSeries {
  const { k, d, j } = kdj(candles, KDJ_N, KDJ_K, KDJ_D);
  const pivots: Pivot[] = new Array(candles.length).fill(null);
  const jTurns: Pivot[] = new Array(candles.length).fill(null);

  for (let i = 1; i < candles.length; i += 1) {
    if (
      Number.isFinite(k[i]) &&
      Number.isFinite(d[i]) &&
      Number.isFinite(k[i - 1]) &&
      Number.isFinite(d[i - 1])
    ) {
      if (k[i] > d[i] && k[i - 1] <= d[i - 1]) pivots[i] = 'up';
      else if (k[i] < d[i] && k[i - 1] >= d[i - 1]) pivots[i] = 'down';
    }
    if (
      i >= 2 &&
      Number.isFinite(j[i]) &&
      Number.isFinite(j[i - 1]) &&
      Number.isFinite(j[i - 2])
    ) {
      if (j[i] > j[i - 1] && j[i - 1] <= j[i - 2]) jTurns[i] = 'up';
      else if (j[i] < j[i - 1] && j[i - 1] >= j[i - 2]) jTurns[i] = 'down';
    }
  }

  return { pivots, jTurns };
}

const ALIGNMENT_META: Record<Alignment, { label: string; note: string }> = {
  strict: {
    label: 'A 严格同小时',
    note: '15m 拐点收盘时间与 1h 拐点收盘时间相同（差 0 根 15m）',
  },
  loose: {
    label: 'B 放宽一根',
    note: '15m 拐点收盘时间比 1h 拐点晚 0~1 根 15m（15 分钟），1h 拐点晚于 15m 拐点不匹配',
  },
  wide: {
    label: 'C 放宽两根',
    note: '15m 拐点收盘时间比 1h 拐点晚 0~2 根 15m（30 分钟），1h 拐点晚于 15m 拐点不匹配',
  },
};

const ALIGNMENTS: Alignment[] = ['strict', 'loose', 'wide'];
/** 15m 拐点收盘时间可以比 1h 拐点收盘时间晚的 15m 根数（单向，不能更早） */
const ALIGNMENT_TOLERANCE_BARS: Record<Alignment, number> = {
  strict: 0,
  loose: 1,
  wide: 2,
};
const ALIGNMENT_OVERFIT_NOTE =
  '口径 A / B / C 是在同一段历史数据上横向比较挑出来的（样本内选择），存在过拟合风险：放宽到 C（2 根容差）后笔数增加，不代表未来更有效，需结合样本量（≥30 笔）谨慎看待';

@Injectable()
export class KdjResonanceService {
  private readonly logger = new Logger(KdjResonanceService.name);
  private readonly cache = new Map<
    string,
    { at: number; barTs: number; result: KdjResonanceResult }
  >();
  private readonly pending = new Map<string, Promise<KdjResonanceResult>>();

  constructor(
    private readonly marketService: MarketService,
    private readonly metricsService: OkxMetricsService,
  ) {}

  async run(
    rawLeverage?: string | number,
    rawMarginMode?: string | number,
    rawRiskScheme?: string | number,
  ): Promise<KdjResonanceResult> {
    const leverage = normalizeLeverage(rawLeverage);
    const marginMode = normalizeMarginMode(rawMarginMode);
    const riskScheme = normalizeRiskScheme(rawRiskScheme);
    // KDJ 双周期拐点共振成交笔数少，单独取两年：去年 1 月 1 日（当前即 2025-01-01）→ 今天
    const start = STRATEGY_START_TS;
    // 缓存只在「同一杠杆 + 同一保证金模式 + 同一风控方案 + 同一根最新已收盘 15m K 线」下复用；新 K 线收盘或切换参数都立即失效重算
    const { candle } = await this.marketService.getLatestClosedCandle('15m');
    const latestBarTs = candle?.timestamp ?? 0;
    const cacheKey = `${start}:${leverage}:${marginMode}:${riskScheme}`;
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

    const task = this.compute(
      start,
      latestBarTs,
      leverage,
      marginMode,
      riskScheme,
    ).finally(() => {
      this.pending.delete(pendingKey);
    });
    this.pending.set(pendingKey, task);
    return task;
  }

  private async compute(
    start: number,
    latestBarTs: number,
    leverage: KdjLeverage,
    marginMode: KdjMarginMode,
    riskScheme: KdjRiskSchemeId,
  ): Promise<KdjResonanceResult> {
    const started = Date.now();
    // 交易周期 15m，1h 只做确认；getHistorySince 只返回已收盘的 K 线
    const [fifteen, hourly, metrics] = await Promise.all([
      this.marketService.getHistorySince('15m', start),
      this.marketService.getHistorySince('1h', start),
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
    if (hourly.candles.length < 24) {
      throw new Error(`1h 历史 K 线不足，只拿到 ${hourly.candles.length} 根`);
    }

    const result = this.simulate(
      start,
      fifteen.source.label,
      fifteen.candles,
      hourly.candles,
      metrics?.funding ?? [],
      leverage,
      marginMode,
      riskScheme,
    );
    this.cache.set(`${start}:${leverage}:${marginMode}:${riskScheme}`, {
      at: Date.now(),
      barTs: latestBarTs,
      result,
    });
    const marginLabel = marginMode === 'cross' ? '全仓' : '逐仓';
    const scheme = RISK_SCHEMES.find((item) => item.id === riskScheme) ?? RISK_SCHEMES[0];
    this.logger.log(
      `KDJ 双周期回测（全周期单段 · 两年 · ${marginLabel} · ${leverage}x 反手 · ${scheme.label}）完成：${result.days} 天 / 15m ${
        fifteen.candles.length
      } 根 / 1h ${hourly.candles.length} 根 / ` +
        result.variants
          .map(
            (variant) =>
              `${variant.id} ${variant.result.trades.length} 笔` +
              ` 强平 ${variant.liquidationCount} 次`,
          )
          .join(' · ') +
        `，耗时 ${Date.now() - started} ms`,
    );
    return result;
  }

  private simulate(
    start: number,
    source: string,
    candles: Candle[],
    hourly: Candle[],
    funding: FundingRatePoint[],
    leverage: KdjLeverage,
    marginMode: KdjMarginMode,
    riskSchemeId: KdjRiskSchemeId,
  ): KdjResonanceResult {
    const isCross = marginMode === 'cross';
    const marginLabel = isCross ? '全仓' : '逐仓';
    const scheme =
      RISK_SCHEMES.find((item) => item.id === riskSchemeId) ?? RISK_SCHEMES[0];
    // getHistorySince 已经剔除盘中 K 线，这里拿到的全部是已收盘的 15m 与 1h
    const closed15 = candles;
    const closed1h = hourly;
    const days = windowDays(start, closed15[closed15.length - 1].timestamp);

    const five15 = pivotSeries(closed15);
    const oneHour = pivotSeries(closed1h);
    const atrSeries = atr(closed15, 14);
    const regimes = buildRegimes(closed15, adx(closed15, 14), atrSeries);
    const ema200_1h = ema(
      closed1h.map((candle) => candle.close),
      200,
    );

    const windowFrom = closed15[0].timestamp;
    const windowTo = closed15[closed15.length - 1].timestamp;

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
    const risk: KdjRiskSummary = {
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

    const crossLiquidationRule =
      `全仓强平：维持保证金率 ${(MAINTENANCE_MARGIN_RATE * 100).toFixed(
        1,
      )}%，账户固定本金 ${fmtMoney(START_BALANCE)} USDT 全部作为持仓的共同担保（不再把单笔亏损限于 ${fmtMoney(
        marginPerTrade,
      )} USDT 保证金）；多头强平价 = (数量 × 开仓价 − 当前净值 + 已计资金费) ÷ [数量 × (1 − 维持保证金率)]，空头强平价 = (当前净值 + 数量 × 开仓价 − 已计资金费) ÷ [数量 × (1 + 维持保证金率)]；每根 15m 按已实现净值、持仓数量与已计资金费动态重算，最低价 / 最高价触及时按强平价强平（开盘跳空越过按开盘价），强平后须等下一次共振信号才能重新入场`;

    const variants: KdjVariant[] = [];
    const riskSchemes: KdjRiskSchemeSummary[] = RISK_SCHEMES.map((schemeDef) => {
      const byAlignment: KdjRiskSchemeAlignmentSummary[] = ALIGNMENTS.map(
        (alignment) => {
          const signals = this.buildSignals({
            alignment,
            candles: closed15,
            pivots15: five15.pivots,
            jTurns: five15.jTurns,
            hourly: closed1h,
            pivots1h: oneHour.pivots,
            regimes,
            leverage,
            marginMode,
            scheme: schemeDef,
            ema200_1h,
            atrSeries,
          });

          const idPrefix =
            schemeDef.id === 'baseline'
              ? `kdj-${alignment}-reverse-${marginMode}-${leverage}x`
              : `kdj-${alignment}-reverse-${marginMode}-${leverage}x-${schemeDef.id}`;
          // 只保留反手模式；按所选风控方案附带固定止损 / 强平检查（逐仓固定强平价 / 全仓动态强平价）
          const result = runSimulation({
            idPrefix,
            candles: closed15,
            startIndex: 0,
            mode: 'reverse',
            regimes,
            atr: atrSeries,
            leverage,
            maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
            marginMode,
            stopLoss: schemeDef.stopLoss ?? undefined,
            funding,
            signalAt: (index) => signals[index],
          });
          const liquidationCount = result.trades.filter(
            (trade) => trade.reason === 'liquidation',
          ).length;
          const concentration = concentrationOf(result.trades);
          const enough = result.stats.count >= MIN_TRADES;

          if (schemeDef.id === scheme.id) {
            const reverseModeText = schemeDef.stopLoss
              ? `反手模式 + ${stopLossLabel(
                  schemeDef.stopLoss,
                )}：没有止盈、没有超时，出现反向共振信号按当根 15m 收盘价平旧仓并立刻反手；固定止损触及时先离场，止损后当根不再开新仓`
              : '反手模式：无止损、无止盈、无超时，出现反向共振信号按当根 15m 收盘价平旧仓并立刻反手';
            const schemePrefix =
              schemeDef.id === 'baseline'
                ? ''
                : `风控方案「${schemeDef.label}」：${schemeDef.note}；`;
            const suffix = schemeDef.shortLabel
              ? ` · ${schemeDef.shortLabel}`
              : '';
            variants.push({
              id: `${alignment}-j1`,
              alignment,
              alignmentLabel: ALIGNMENT_META[alignment].label,
              label: `${ALIGNMENT_META[alignment].label} · 反手模式 · ${marginLabel} ${leverage}x${suffix}`,
              note: isCross
                ? `${ALIGNMENT_META[alignment].note}；${schemePrefix}${reverseModeText}；全仓 ${leverage}x，账户本金 ${fmtMoney(
                    START_BALANCE,
                  )} USDT 共同担保，每笔初始保证金口径 ${fmtMoney(
                    marginPerTrade,
                  )} USDT，开仓名义 ${fmtMoney(
                    notionalPerTrade,
                  )} USDT；全仓强平价随账户净值与已计资金费逐根重算，初始净值下多头参考因子约 ${longLiquidationFactor.toFixed(
                    4,
                  )}、空头约 ${shortLiquidationFactor.toFixed(4)}`
                : `${ALIGNMENT_META[alignment].note}；${schemePrefix}${reverseModeText}；逐仓 ${leverage}x，每笔保证金占用 ${fmtMoney(
                    marginPerTrade,
                  )} USDT，开仓名义 ${fmtMoney(
                    notionalPerTrade,
                  )} USDT，多头强平价 = 开仓价 × ${longLiquidationFactor.toFixed(
                    4,
                  )}，空头强平价 = 开仓价 × ${shortLiquidationFactor.toFixed(4)}`,
              result,
              enough,
              liquidationCount,
              liquidationRatePct:
                result.stats.count > 0
                  ? Number(
                      ((liquidationCount / result.stats.count) * 100).toFixed(1),
                    )
                  : 0,
              maxSingleLoss: concentration.maxSingleLoss,
              netExTop5: concentration.netExTop5,
              top5ProfitSharePct: concentration.top5ProfitSharePct,
              top5NetSharePct: concentration.top5NetSharePct,
            });
          }

          return {
            alignment,
            alignmentLabel: ALIGNMENT_META[alignment].label,
            count: result.stats.count,
            winRate: result.stats.winRate,
            profitFactor: result.stats.profitFactor,
            netPnl: result.stats.netPnl,
            maxDrawdown: result.stats.maxDrawdown,
            maxSingleLoss: concentration.maxSingleLoss,
            liquidationCount,
            netExTop5: concentration.netExTop5,
            top5ProfitSharePct: concentration.top5ProfitSharePct,
            top5NetSharePct: concentration.top5NetSharePct,
            enough,
          };
        },
      );
      return {
        id: schemeDef.id,
        label: schemeDef.label,
        note: schemeDef.note,
        stopLoss: schemeDef.stopLoss,
        trendFilter: schemeDef.trendFilter,
        strictRange: schemeDef.strictRange,
        byAlignment,
      };
    });

    const profitable = variants
      .filter((variant) => variant.result.stats.netPnl > 0)
      .map((variant) => variant.id);
    const detail = variants
      .map(
        (variant) =>
          `${variant.alignmentLabel}：净盈亏 ${fmtSigned(
            variant.result.stats.netPnl,
          )}，盈亏净值 ${variant.result.balance.toFixed(2)}（含浮动 ${variant.result.equityValue.toFixed(
            2,
          )}），强平 ${variant.liquidationCount} 次`,
      )
      .join('；');
    const verdict = `${
      profitable.length
        ? `当前 ${scheme.label} · ${marginLabel} ${leverage}x 杠杆下全周期赚钱的是 ${variants
            .filter((variant) => variant.result.stats.netPnl > 0)
            .map((variant) => variant.alignmentLabel)
            .join('、')}。`
        : `三档共振口径在当前 ${scheme.label} · ${marginLabel} ${leverage}x 杠杆下都不赚钱。`
    }${detail}。`;

    return {
      days,
      timeframe: '15m',
      confirmTimeframe: '1h',
      source,
      bars: closed15.length,
      h1Bars: closed1h.length,
      from: windowFrom,
      to: windowTo,
      barTs: windowTo,
      generatedAt: Date.now(),
      marginMode,
      riskScheme: scheme.id,
      riskSchemes,
      leverage,
      leverageOptions: [...LEVERAGE_OPTIONS],
      defaultLeverage: DEFAULT_LEVERAGE,
      regimeNote: MARKET_REGIME_RULE,
      regimeOverfitNote: MARKET_REGIME_OVERFIT_NOTE,
      alignmentOverfitNote: ALIGNMENT_OVERFIT_NOTE,
      regime: 'range',
      risk,
      params: {
        kdj: { n: KDJ_N, k: KDJ_K, d: KDJ_D },
        principal: START_BALANCE,
        marginMode,
        riskScheme: scheme.id,
        marginPerTrade,
        notionalPerTrade,
        leverage,
        maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
        feeRate: FEE_RATE,
        minTrades: MIN_TRADES,
      },
      rules: [
        '全周期单段回测：不做训练/验证切分，每笔开仓只用当时及之前已收盘的数据（15m 当根收盘 + 收盘时间不晚于开仓时刻的 1h K 线），不使用未来数据',
        '15m KDJ(9,3,3)：K 上穿 D 为金叉（做多方向），K 下穿 D 为死叉（做空方向）',
        '1h KDJ(9,3,3)：同一方向也要出现拐点，且只用已收盘的 1h K 线',
        '口径 A 严格同小时：15m 拐点收盘时间与 1h 拐点收盘时间相同（差 0 根 15m）',
        '口径 B 放宽一根：15m 拐点收盘时间比 1h 拐点收盘时间晚 0~1 根 15m（15 分钟）；1h 拐点收盘晚于 15m 拐点一律不匹配',
        '口径 C 放宽两根：15m 拐点收盘时间比 1h 拐点收盘时间晚 0~2 根 15m（30 分钟）；1h 拐点收盘晚于 15m 拐点一律不匹配',
        '口径 A / B / C 是同一段历史里比较挑出来的口径，存在过拟合风险；C 样本量是否足够按 30 笔门槛标注',
        'J 同向拐头是硬性条件：15m 的 J 由降转升配多、由升转降配空，方向不一致就放弃该次共振',
        '做多：15m 金叉 + 1h 金叉 + J 由降转升 三项同向；做空：15m 死叉 + 1h 死叉 + J 由升转降 三项同向',
        ...(scheme.trendFilter === 'ema200-1h'
          ? [
              '趋势过滤（1h EMA200）：只做与最新已收盘 1h EMA200 同向的共振——做多要求开仓价高于 1h EMA200，做空要求开仓价低于 1h EMA200；EMA 未预热或不同向直接放弃该次共振',
            ]
          : []),
        ...(scheme.strictRange
          ? [
              '严格震荡闸门：三项市况投票必须 0 票趋势才允许开仓（ADX(14) < 25、布林带宽分位 < 60%、均线偏离分位 < 60% 全部成立）',
            ]
          : []),
        `杠杆与保证金：可选 ${LEVERAGE_OPTIONS.join('x / ')}x（当前 ${leverage}x，默认 ${DEFAULT_LEVERAGE}x）；保证金模式可选逐仓 / 全仓（当前${marginLabel}，默认逐仓）；每笔开仓保证金口径固定 ${fmtMoney(
          marginPerTrade,
        )} USDT，开仓名义 = 保证金 × 杠杆 = ${fmtMoney(
          notionalPerTrade,
        )} USDT，BTC 数量 = 开仓名义 ÷ 开仓价；不按盈亏复利`,
        isCross
          ? crossLiquidationRule
          : `逐仓强平：维持保证金率 ${(MAINTENANCE_MARGIN_RATE * 100).toFixed(
              1,
            )}%，多头强平价 = 开仓价 × (1 − 1/杠杆) ÷ (1 − 维持保证金率) = 开仓价 × ${longLiquidationFactor.toFixed(
              4,
            )}（约 ${risk.longLiquidationMovePct.toFixed(
              2,
            )}%）；空头强平价 = 开仓价 × (1 + 1/杠杆) ÷ (1 + 维持保证金率) = 开仓价 × ${shortLiquidationFactor.toFixed(
              4,
            )}（约 +${risk.shortLiquidationMovePct.toFixed(
              2,
            )}%）；每根 15m 的最低价 / 最高价触及时按强平价强平，保证金基本归零，强平后须等下一次共振信号才能重新入场`,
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
        '市况闸门：KDJ 属反转指标，只在震荡市开仓与反手；判定为趋势市时该次共振直接作废。反手模式仍是「始终在场」：闸门只拦开仓 / 反手，不强制平仓，趋势市中保持原仓位不动',
        MARKET_REGIME_RULE,
      ],
      exitsReverse: [
        scheme.stopLoss
          ? `设固定止损（${stopLossLabel(scheme.stopLoss)}）；没有止盈、没有超时，除固定止损与${marginLabel}强平外不主动离场`
          : `没有止损、没有止盈、没有超时，任何情况下都不强制离场（${marginLabel}强平除外）`,
        '持多期间出现做空共振 → 当根 15m 收盘价平多并立刻开空，反之同理（反手）',
        ...(scheme.stopLoss
          ? [
              scheme.stopLoss.type === 'pct'
                ? `固定止损：开仓价 ± ${(scheme.stopLoss.value * 100).toFixed(
                    1,
                  )}% 设置固定止损价；15m 最低 / 最高价触及时按止损价成交（开盘跳空越过按开盘价），成交原因记为「止损」；止损后当根不再开新仓，等待下一次共振信号`
                : `固定止损：开仓价 ± ${scheme.stopLoss.multiple} × ATR(14)（取开仓那根已收盘 15m 的 ATR）设置固定止损价；15m 最低 / 最高价触及时按止损价成交（开盘跳空越过按开盘价），成交原因记为「止损」；止损后当根不再开新仓，等待下一次共振信号`,
            ]
          : []),
        '平仓与反向开仓在同一时点完成，手续费按「平 + 开」两笔各收一次',
        isCross
          ? `全仓强平：维持保证金率 ${(MAINTENANCE_MARGIN_RATE * 100).toFixed(
              1,
            )}%，按账户整体权益动态重算多头强平价 = (数量 × 开仓价 − 当前净值 + 已计资金费) ÷ [数量 × (1 − 维持保证金率)]、空头强平价 = (当前净值 + 数量 × 开仓价 − 已计资金费) ÷ [数量 × (1 + 维持保证金率)]；15m 最低 / 最高价触及时按强平价强平（开盘跳空越过按开盘价），亏损由整个账户权益承担`
          : `逐仓强平：维持保证金率 ${(MAINTENANCE_MARGIN_RATE * 100).toFixed(
              1,
            )}%；多头强平价 = 开仓价 × ${longLiquidationFactor.toFixed(
              4,
            )}（约 ${risk.longLiquidationMovePct.toFixed(
              2,
            )}%），空头强平价 = 开仓价 × ${shortLiquidationFactor.toFixed(
              4,
            )}（约 +${risk.shortLiquidationMovePct.toFixed(
              2,
            )}%）；15m 最低 / 最高价触及时按强平价强平，强平价随杠杆变化，杠杆越高越容易触发`,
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
        `不因 KDJ 反向拐头、浮亏扩大或持有时间过长而离场（除${
          scheme.stopLoss ? '固定止损与' : ''
        }${marginLabel}强平外）`,
      ],
      variants,
      profitable,
      verdict,
    };
  }

  /**
   * 把一个共振口径下的所有触发点压成逐根信号。
   * 同一根 1h 只确认一次、同一个 15m 拐点只用一次。
   */
  private buildSignals(input: {
    alignment: Alignment;
    candles: Candle[];
    pivots15: Pivot[];
    jTurns: Pivot[];
    hourly: Candle[];
    pivots1h: Pivot[];
    regimes: (RegimeEvidence | null)[];
    leverage: KdjLeverage;
    marginMode: KdjMarginMode;
    scheme: KdjRiskSchemeDef;
    ema200_1h: number[];
    atrSeries: number[];
  }): (SimSignal | null)[] {
    const {
      alignment,
      candles,
      pivots15,
      jTurns,
      hourly,
      pivots1h,
      regimes,
      leverage,
      marginMode,
      scheme,
      ema200_1h,
      atrSeries,
    } = input;
    const signals: (SimSignal | null)[] = new Array(candles.length).fill(null);
    const usedHours = new Set<number>();
    const usedPivots = new Set<number>();
    let hourIndex = -1;

    const isCross = marginMode === 'cross';
    const marginPerTrade = MARGIN_PER_TRADE;
    const notionalPerTrade = marginPerTrade * leverage;
    const longLiquidationFactor =
      (1 - 1 / leverage) / (1 - MAINTENANCE_MARGIN_RATE);
    const shortLiquidationFactor =
      (1 + 1 / leverage) / (1 + MAINTENANCE_MARGIN_RATE);

    for (let i = 0; i < candles.length; i += 1) {
      const bar = candles[i];
      const closeTs = bar.timestamp + 15 * 60_000;

      // 集齐已收盘的 1h：收盘时间不晚于当前 15m 的收盘时间
      while (
        hourIndex + 1 < hourly.length &&
        hourly[hourIndex + 1].timestamp + HOUR_MS <= closeTs
      ) {
        hourIndex += 1;
      }
      if (hourIndex < 0) continue;

      const pivot1 = pivots1h[hourIndex];
      if (!pivot1 || usedHours.has(hourIndex)) continue;

      const hourTs = hourly[hourIndex].timestamp;
      const pivotAt = this.findPivot15(
        i,
        pivot1,
        candles,
        pivots15,
        hourTs,
        alignment,
      );
      if (pivotAt < 0 || usedPivots.has(pivotAt)) continue;
      if (jTurns[pivotAt] !== pivot1) continue;

      const side: Side = pivot1 === 'up' ? 'long' : 'short';
      usedHours.add(hourIndex);
      usedPivots.add(pivotAt);

      // 市况闸门：KDJ 属反转指标，只在震荡市开仓 / 反手；趋势市里该次共振直接作废；range0 要求 0 票趋势
      const regime = regimes[i];
      if (scheme.strictRange) {
        if (regime?.label !== 'range' || regime.votes !== 0) continue;
      } else if (regime?.label !== 'range') {
        continue;
      }

      const entryPrice = bar.close;
      // 趋势过滤：只做与最新已收盘 1h EMA200 同向的共振
      const ema200 = ema200_1h[hourIndex];
      if (scheme.trendFilter === 'ema200-1h') {
        if (!Number.isFinite(ema200) || ema200 <= 0) continue;
        if (side === 'long' && !(entryPrice > ema200)) continue;
        if (side === 'short' && !(entryPrice < ema200)) continue;
      }

      const schemeNotes: string[] = [];
      if (scheme.stopLoss) {
        if (scheme.stopLoss.type === 'pct') {
          const stopPrice =
            side === 'long'
              ? entryPrice * (1 - scheme.stopLoss.value)
              : entryPrice * (1 + scheme.stopLoss.value);
          schemeNotes.push(
            `风控方案「${scheme.label}」：固定止损价 ${stopPrice.toFixed(1)}（${side === 'long' ? '多单' : '空单'}相对开仓价 ${side === 'long' ? '−' : '+'}${(scheme.stopLoss.value * 100).toFixed(1)}%）`,
          );
        } else {
          const atrValue = atrSeries[i];
          const stopPrice =
            Number.isFinite(atrValue) && atrValue > 0
              ? side === 'long'
                ? entryPrice - scheme.stopLoss.multiple * atrValue
                : entryPrice + scheme.stopLoss.multiple * atrValue
              : Number.NaN;
          schemeNotes.push(
            `风控方案「${scheme.label}」：固定止损价 ${
              Number.isFinite(stopPrice) ? stopPrice.toFixed(1) : '--'
            }（${side === 'long' ? '多单' : '空单'}相对开仓价 ${side === 'long' ? '−' : '+'}${
              scheme.stopLoss.multiple
            }×ATR(14) = ${Number.isFinite(atrValue) ? atrValue.toFixed(1) : '--'}）`,
          );
        }
      }
      if (scheme.trendFilter === 'ema200-1h') {
        schemeNotes.push(
          `趋势过滤「1h EMA200」：${side === 'long' ? '做多要求开仓价高于 EMA200' : '做空要求开仓价低于 EMA200'}，当时 EMA200 ${Number.isFinite(ema200) ? ema200.toFixed(1) : '--'}`,
        );
      }
      if (scheme.strictRange) {
        schemeNotes.push('严格震荡闸门：当时市况三项投票 0 票趋势');
      }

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
          `15m KDJ ${side === 'long' ? '金叉' : '死叉'} ${timeLabel(
            candles[pivotAt].timestamp,
          )}（K ${side === 'long' ? '上穿' : '下穿'} D 拐点）`,
          `1h KDJ ${pivot1 === 'up' ? '金叉' : '死叉'} ${timeLabel(hourTs)}（该 1h 已收盘）`,
          alignment === 'strict'
            ? '口径 A：15m 与 1h 拐点收盘时间相同'
            : alignment === 'loose'
              ? '口径 B：15m 拐点收盘比 1h 晚 0~15 分钟'
              : '口径 C：15m 拐点收盘比 1h 晚 0~30 分钟',
          `J ${pivot1 === 'up' ? '由降转升' : '由升转降'}，方向一致`,
          ...schemeNotes,
          ...liquidationNotes,
        ],
      };
    }

    return signals;
  }

  /**
   * 找最近一根满足口径的 15m 拐点。
   * KDJ 是滞后指标，放宽只能往历史一侧放：1h 拐点收盘时间必须不晚于 15m 拐点收盘时间，
   * 即 diff = 15m 收盘时间 − 1h 收盘时间 ∈ [0, 容忍根数 × 15 分钟]；
   * 1h 拐点收盘晚于 15m 拐点（diff < 0）一律不匹配，同时也挡住未来数据。
   * strict：diff = 0；loose：diff ∈ [0, 1 根 15m]；wide：diff ∈ [0, 2 根 15m]。
   */
  private findPivot15(
    index: number,
    direction: Exclude<Pivot, null>,
    candles: Candle[],
    pivots: Pivot[],
    hourTs: number,
    alignment: Alignment,
  ): number {
    const from = Math.max(0, index - 4);
    const hourClose = hourTs + HOUR_MS;
    const tolerance = ALIGNMENT_TOLERANCE_BARS[alignment] * 15 * 60_000;
    for (let p = index; p >= from; p -= 1) {
      if (pivots[p] !== direction) continue;
      const close = candles[p].timestamp + 15 * 60_000;
      const diff = close - hourClose;
      if (diff >= 0 && diff <= tolerance) return p;
    }
    return -1;
  }
}
