import { Injectable, Logger } from '@nestjs/common';
import { MarketService } from '../market/market.service';
import { STRATEGY_START_TS, windowDays } from '../backtest/window';
import { OkxMetricsService } from '../sentiment/okx-metrics.service';
import { adx, atr, dmi, ema, rsi } from '../signals/indicators';
import { buildRegimes } from '../backtest/regime';
import {
  buildHtfEmaSeries,
  buildTrendFlags,
} from './martingale-trend';
import {
  MARTINGALE_START_BALANCE,
  runMartingale,
  type MartingaleConfig,
  type MartingaleMonthlySnapshot,
  type MartingaleResult,
} from './martingale-engine';

const CACHE_TTL = 30 * 60_000;
const MIN_BARS = 400;
const FEE_RATE = 0.0005;
const MAINTENANCE_MARGIN_RATE = 0.005;
const LEVERAGE = 10;
const MARGIN_BUDGET = 20_000;
const ATR_PERIOD = 14;
const WARMUP_BARS = 60;
const MONTH_OFFSET_MS = 8 * 60 * 60_000;
const P3_FAST_PERIOD = 20;
const P3_SLOW_PERIOD = 50;

export type MonthlyMartingaleSchemeId = 'MM1' | 'MM2' | 'MM3' | 'MM4';

export interface MonthlyMartingaleMonthView {
  month: string;
  year: number;
  monthNumber: number;
  from: number;
  to: number;
  /** 月初权益（上月最后收盘市值权益，首月为 100,000） */
  startingEquity: number;
  /** 月末收盘市值权益（含浮仓） */
  endingEquity: number;
  /** 月末已实现余额（不含浮仓） */
  realizedBalance: number;
  /** 月末浮动盈亏（含预估平仓费与资金费） */
  floatingPnl: number;
  highEquity: number;
  lowEquity: number;
  /** 月内按 15m 收盘市值权益的最大回撤（%） */
  maxEquityDrawdownPct: number;
  /** 当月已实现净盈亏（按平仓时间归属） */
  realizedPnl: number;
  /** 当月市值权益变化（含浮仓） */
  mtmPnl: number;
  mtmReturnPct: number;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number;
  expectancy: number;
  grossProfit: number;
  grossLoss: number;
  fees: number;
  fundingCost: number;
  bestTrade: number | null;
  worstTrade: number | null;
  avgLayers: number;
  maxLayers: number;
  avgHoldingBars: number;
  maxHoldingBars: number;
  takeProfits: number;
  stopLosses: number;
  reversals: number;
  liquidations: number;
  /** 当月单轮最大浮亏（USDT，全部轮次最大值） */
  maxFloatingLoss: number;
  maxFloatingLossPct: number;
  /** 月末是否仍持仓及持仓明细 */
  openPosition: MartingaleMonthlySnapshot['openPosition'];
}

export interface MonthlyMartingaleScheme {
  id: MonthlyMartingaleSchemeId;
  label: string;
  shortLabel: string;
  category: string;
  summary: string;
  rules: string[];
  riskNotes: string[];
  params: {
    directionLabel: string;
    fastPeriod: number;
    slowPeriod: number;
    confirmVwapPct: number;
    trendMultiplier: number;
    rangeMultiplier: number;
    regimeThresholdPct: number;
    regimeTakeProfitScale: number;
    maxLayers: number;
    spacingPct: number;
    takeProfitPct: number;
    stopLossPct: number | null;
    leverage: number;
    marginMode: 'cross';
    marginBudget: number;
    layerNotionals: number[];
    trendLayerNotionals: number[];
    totalNotional: number;
  };
  result: MartingaleResult;
  monthly: MonthlyMartingaleMonthView[];
  monthlySummary: {
    totalMonths: number;
    positiveMonths: number;
    zeroMonths: number;
    negativeMonths: number;
    monthlyWinRatePct: number;
    minMonth: { month: string; pnl: number } | null;
    maxMonth: { month: string; pnl: number } | null;
    averageMonthlyPnl: number;
    mtmPositiveMonths: number;
    mtmZeroMonths: number;
    mtmNegativeMonths: number;
    minMtmMonth: { month: string; pnl: number } | null;
    maxMtmMonth: { month: string; pnl: number } | null;
    maxMonthDrawdownPct: number;
    maxMonthDrawdownMonth: string | null;
    maxMonthEndFloating: number;
    maxMonthEndFloatingMonth: string | null;
    maxFloatingLoss: number;
    maxFloatingLossPct: number;
    maxFloatingLossMonth: string | null;
    bestTrade: number | null;
    worstTrade: number | null;
    totalFees: number;
    totalFundingCost: number;
    totalTrades: number;
  };
  fees: number;
  yearly: { year: number; pnl: number; trades: number }[];
}

export interface MonthlyMartingaleResponse {
  days: number;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  barTs: number;
  generatedAt: number;
  label: string;
  summary: string;
  params: {
    principal: number;
    leverage: number;
    marginMode: 'cross';
    marginBudget: number;
    feeRate: number;
    maintenanceMarginRate: number;
    warmupBars: number;
    fundingInterval: string;
  };
  funding: {
    points: number;
    from: number | null;
    to: number | null;
    note: string;
  };
  schemes: MonthlyMartingaleScheme[];
  riskNotes: string[];
  overfitNote: string;
}

interface SchemeMeta {
  id: MonthlyMartingaleSchemeId;
  label: string;
  shortLabel: string;
  category: string;
  summary: string;
  trendMultiplier: number;
  rangeMultiplier: number;
  regimeThresholdPct: number;
  maxLayers: number;
  spacingPct: number;
  takeProfitPct: number;
  winNote: string;
}

const RISK_NOTES = [
  '月度正收益为「已实现口径」：按平仓时间归属自然月，不含月末未平仓的浮仓盈亏；月末含浮亏权益可能低于月初（例如 2026-06 月末浮亏约 1.9 万 USDT），报告中同时给出月末市值权益与浮仓明细，请勿把已实现月度正收益等同于月末账户权益一定上涨。',
  '四套方案均只靠固定止盈离场，不设硬止损、不做趋势市反手 / EMA 交叉反手 / 突破止损；月度全正依赖不触发止损、以浮亏等待价格回归止盈价。实测若加 5% 硬止损会触发 19–26 次止损并使多月转负，不能当作低风险策略使用。',
  '单轮最大浮亏 27.1–33.5% 本金、含浮亏最大回撤 14.9–24.5%，单轮最差浮亏对应持仓 15–46 天；虽然最小强平缓冲约 44%，但全仓模式下极端行情仍可能穿仓或长期占用资金。',
  '手续费约 3.5 万–4.5 万 USDT（占本金 35%–45%），对滑点、费率与资金费变化高度敏感；所有参数来自 2025-01-01 至 2026-12-26 同一样本内搜索，存在过拟合与行情切换衰减风险；2026-12 仅覆盖至 26 日，为部分月。',
];

const SCHEME_META: SchemeMeta[] = [
  {
    id: 'MM1',
    label: 'MM1 · P3 基准',
    shortLabel: 'P3 基准',
    category: '月度马丁 · 基准方案',
    summary:
      '月度马丁的基准版本（P3）：15m EMA20 ≥ 4H EMA50 定方向做多、否则做空，开仓需通过标准 6 收紧确认（VWAP 偏离 ≥1.2% + OBV 20 新高/低 + ATR% 扩张 + 排除 V 反）；每轮按 BOLL(20,2) 带宽近 96 根分位 ≥80% 用 1.2x、否则 2.2x，最多 5 层、固定 0.9% 间距、固定 0.8% 止盈，触发止盈后同价续单且续单同样需标准 6 确认；不设硬止损、不做反手。2025-01 至 2026-12 共 24 个自然月已实现净盈亏全部为正，样本内净盈亏约 +291,360 USDT、综合评分 95、最差月 +2,291.52 USDT。',
    trendMultiplier: 1.2,
    rangeMultiplier: 2.2,
    regimeThresholdPct: 80,
    maxLayers: 5,
    spacingPct: 0.009,
    takeProfitPct: 0.008,
    winNote:
      '样本内净盈亏约 +291,360.41 USDT、综合评分约 95（95.03）、24/24 月已实现正收益（最差 2025-07 +2,291.52）、已实现回撤 0% / 含浮亏 14.92%、单轮最大浮亏 27.51%（27,510.84 USDT）',
  },
  {
    id: 'MM2',
    label: 'MM2 · P3-Elite 收益增强',
    shortLabel: 'P3-Elite 收益增强',
    category: '月度马丁 · 收益增强',
    summary:
      'P3 的收益增强版本（P3-Elite）：方向、标准 6 确认（VWAP 1.2%）、止盈续单与不设硬止损口径不变；BOLL 分位阈值下调到 50%，≥50% 用 1.1x、否则 2.2x，固定间距放宽到 1.1%，仍为 5 层、固定 0.8% 止盈。24 个月全部已实现正收益，样本内净盈亏约 +310,033 USDT、综合评分 95、最差月 +2,580.47 USDT，单轮最大浮亏 27.13% 略低于基准 P3。',
    trendMultiplier: 1.1,
    rangeMultiplier: 2.2,
    regimeThresholdPct: 50,
    maxLayers: 5,
    spacingPct: 0.011,
    takeProfitPct: 0.008,
    winNote:
      '样本内净盈亏约 +310,032.51 USDT、综合评分约 95（94.82）、24/24 月已实现正收益（最差 2025-09 +2,580.47）、已实现回撤 0% / 含浮亏 14.92%、单轮最大浮亏 27.13%（27,130.68 USDT）',
  },
  {
    id: 'MM3',
    label: 'MM3 · P3-Plus 高收益',
    shortLabel: 'P3-Plus 高收益',
    category: '月度马丁 · 高收益',
    summary:
      'P3 的高收益版本（P3-Plus）：标准 6 确认 VWAP 1.2% 与 P3 相同；BOLL 分位阈值 60%，≥60% 用 1.1x、否则 2.2x，固定 0.9% 间距、5 层、固定 0.8% 止盈，止盈续单开启且续单需标准 6 确认；不设硬止损、不做反手。24 个月全部已实现正收益，样本内净盈亏约 +340,206 USDT、综合评分 93、最差月 +2,894.98 USDT。',
    trendMultiplier: 1.1,
    rangeMultiplier: 2.2,
    regimeThresholdPct: 60,
    maxLayers: 5,
    spacingPct: 0.009,
    takeProfitPct: 0.008,
    winNote:
      '样本内净盈亏约 +340,206.43 USDT、综合评分约 93（92.95）、24/24 月已实现正收益（最差 2025-09 +2,894.98）、已实现回撤 0% / 含浮亏 20.08%、单轮最大浮亏 28.25%（28,251.25 USDT）',
  },
  {
    id: 'MM4',
    label: 'MM4 · P3-Max 极致收益',
    shortLabel: 'P3-Max 极致收益',
    category: '月度马丁 · 极致收益',
    summary:
      'P3 的极致收益版本（P3-Max）：标准 6 确认 VWAP 1.2%；BOLL 分位阈值 60%，≥60% 用 1.1x、否则 1.9x；层数压缩到 4 层、固定 0.9% 间距、固定 0.8% 止盈，止盈续单开启且续单需标准 6 确认；不设硬止损、不做反手。24 个月全部已实现正收益，样本内净盈亏约 +382,993 USDT、综合评分 91、最差月 +3,470.32 USDT，但单轮最大浮亏 33.47%、含浮亏回撤 24.45%，为四套中风险最高。',
    trendMultiplier: 1.1,
    rangeMultiplier: 1.9,
    regimeThresholdPct: 60,
    maxLayers: 4,
    spacingPct: 0.009,
    takeProfitPct: 0.008,
    winNote:
      '样本内净盈亏约 +382,993.40 USDT、综合评分约 91（91.03）、24/24 月已实现正收益（最差 2025-09 +3,470.32）、已实现回撤 0% / 含浮亏 24.45%、单轮最大浮亏 33.47%（33,469.52 USDT）',
  },
];

function layerWeightsOf(multiplier: number, layers: number): number[] {
  return Array.from({ length: layers }, (_, index) => multiplier ** index);
}

function layerNotionalsOf(
  marginBudget: number,
  leverage: number,
  multiplier: number,
  layers: number,
): number[] {
  const weights = layerWeightsOf(multiplier, layers);
  const sum = weights.reduce((acc, value) => acc + value, 0);
  const base = (marginBudget * leverage) / sum;
  return weights.map((weight) => Number((base * weight).toFixed(2)));
}

function buildConfig(meta: SchemeMeta): MartingaleConfig {
  return {
    id: meta.id,
    leverage: LEVERAGE,
    marginBudget: MARGIN_BUDGET,
    maxLayers: meta.maxLayers,
    multiplier: meta.rangeMultiplier,
    regimeMultiplier: {
      trend: meta.trendMultiplier,
      range: meta.rangeMultiplier,
    },
    regimeThresholdPct: meta.regimeThresholdPct,
    spacing: { type: 'fixed', pct: meta.spacingPct },
    takeProfitPct: meta.takeProfitPct,
    stopLossPct: undefined,
    trendFilter: true,
    trendFastLabel: '15m EMA20',
    trendSlowLabel: '4H EMA50',
    reversalOnTrend: false,
    trendRegimeReversal: false,
    breakoutReversal: false,
    entryConfirmTrend: true,
    skipConfirmOnRollover: false,
    rolloverOnTakeProfit: true,
    recheckTrendOnRollover: false,
    maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
    feeRate: FEE_RATE,
    marginMode: 'cross',
  };
}

function buildMonthlyBounds(fromTs: number, toTs: number) {
  const bounds: { month: string; year: number; monthNumber: number; start: number; end: number }[] = [];
  const first = new Date(fromTs + MONTH_OFFSET_MS);
  let year = first.getUTCFullYear();
  let month = first.getUTCMonth();
  for (;;) {
    const start = Date.UTC(year, month, 1) - MONTH_OFFSET_MS;
    const nextStart = Date.UTC(year, month + 1, 1) - MONTH_OFFSET_MS;
    if (start > toTs) break;
    bounds.push({
      month: `${year}-${String(month + 1).padStart(2, '0')}`,
      year,
      monthNumber: month + 1,
      start,
      end: nextStart,
    });
    month += 1;
    if (month >= 12) {
      month = 0;
      year += 1;
    }
  }
  return bounds;
}

function buildMonthViews(
  trades: MartingaleResult['trades'],
  snapshots: MartingaleMonthlySnapshot[],
  fromTs: number,
  toTs: number,
): MonthlyMartingaleMonthView[] {
  const bounds = buildMonthlyBounds(fromTs, toTs);
  const snapshotByMonth = new Map(snapshots.map((item) => [item.month, item]));
  let previousEndingEquity = MARTINGALE_START_BALANCE;
  return bounds.map((bound) => {
    const monthTrades = trades.filter(
      (trade) => trade.exitTs >= bound.start && trade.exitTs < bound.end,
    );
    const wins = monthTrades.filter((trade) => trade.pnl > 0).length;
    const losses = monthTrades.length - wins;
    const grossProfit = monthTrades
      .filter((trade) => trade.pnl > 0)
      .reduce((sum, trade) => sum + trade.pnl, 0);
    const grossLoss = Math.abs(
      monthTrades
        .filter((trade) => trade.pnl <= 0)
        .reduce((sum, trade) => sum + trade.pnl, 0),
    );
    const realizedPnl = monthTrades.reduce((sum, trade) => sum + trade.pnl, 0);
    const fees = monthTrades.reduce((sum, trade) => sum + trade.fee, 0);
    const fundingCost = monthTrades.reduce(
      (sum, trade) => sum + trade.fundingCost,
      0,
    );
    const snapshot = snapshotByMonth.get(bound.month) ?? null;
    const startingEquity = snapshot?.startingEquity ?? previousEndingEquity;
    const endingEquity = snapshot?.endingEquity ?? startingEquity + realizedPnl;
    previousEndingEquity = endingEquity;
    const metricsOf = <T extends MartingaleResult['trades'][number]>(
      list: T[],
      pick: (trade: T) => number,
    ): number | null =>
      list.length
        ? Number(Math.max(...list.map(pick)).toFixed(2))
        : null;
    const worstOf = <T extends MartingaleResult['trades'][number]>(
      list: T[],
      pick: (trade: T) => number,
    ): number | null =>
      list.length
        ? Number(Math.min(...list.map(pick)).toFixed(2))
        : null;
    const bestTrade = metricsOf(monthTrades, (trade) => trade.pnl);
    const worstTrade = worstOf(monthTrades, (trade) => trade.pnl);
    const maxFloatingLoss = monthTrades.length
      ? Math.max(...monthTrades.map((trade) => trade.maxFloatingLoss))
      : 0;
    const countReason = (reason: string) =>
      monthTrades.filter((trade) => trade.reason === reason).length;
    const mtmPnl = endingEquity - startingEquity;
    return {
      month: bound.month,
      year: bound.year,
      monthNumber: bound.monthNumber,
      from: bound.start,
      to: bound.end,
      startingEquity: Number(startingEquity.toFixed(2)),
      endingEquity: Number(endingEquity.toFixed(2)),
      realizedBalance: Number(
        (snapshot?.realizedBalance ?? previousEndingEquity).toFixed(2),
      ),
      floatingPnl: Number((snapshot?.floatingPnl ?? 0).toFixed(2)),
      highEquity: Number((snapshot?.highEquity ?? endingEquity).toFixed(2)),
      lowEquity: Number((snapshot?.lowEquity ?? endingEquity).toFixed(2)),
      maxEquityDrawdownPct: Number((snapshot?.maxDrawdownPct ?? 0).toFixed(2)),
      realizedPnl: Number(realizedPnl.toFixed(2)),
      mtmPnl: Number(mtmPnl.toFixed(2)),
      mtmReturnPct: Number(
        (startingEquity > 0 ? (mtmPnl / startingEquity) * 100 : 0).toFixed(2),
      ),
      trades: monthTrades.length,
      wins,
      losses,
      winRate: monthTrades.length
        ? Number(((wins / monthTrades.length) * 100).toFixed(1))
        : 0,
      profitFactor: grossLoss > 0
        ? Number((grossProfit / grossLoss).toFixed(2))
        : grossProfit > 0
          ? 99
          : 0,
      expectancy: monthTrades.length
        ? Number((realizedPnl / monthTrades.length).toFixed(2))
        : 0,
      grossProfit: Number(grossProfit.toFixed(2)),
      grossLoss: Number(grossLoss.toFixed(2)),
      fees: Number(fees.toFixed(2)),
      fundingCost: Number(fundingCost.toFixed(4)),
      bestTrade,
      worstTrade,
      avgLayers: monthTrades.length
        ? Number(
            (
              monthTrades.reduce((sum, trade) => sum + trade.layers, 0) /
              monthTrades.length
            ).toFixed(2),
          )
        : 0,
      maxLayers: monthTrades.length
        ? Math.max(...monthTrades.map((trade) => trade.layers))
        : 0,
      avgHoldingBars: monthTrades.length
        ? Number(
            (
              monthTrades.reduce((sum, trade) => sum + trade.barsHeld, 0) /
              monthTrades.length
            ).toFixed(1),
          )
        : 0,
      maxHoldingBars: monthTrades.length
        ? Math.max(...monthTrades.map((trade) => trade.barsHeld))
        : 0,
      takeProfits: countReason('tp'),
      stopLosses: countReason('stop'),
      reversals: countReason('reverse'),
      liquidations: countReason('liquidation'),
      maxFloatingLoss: Number(maxFloatingLoss.toFixed(2)),
      maxFloatingLossPct: Number(
        ((maxFloatingLoss / MARTINGALE_START_BALANCE) * 100).toFixed(2),
      ),
      openPosition: snapshot?.openPosition ?? null,
    };
  });
}

function buildYearly(trades: MartingaleResult['trades']) {
  const yearStart = (year: number) =>
    Date.parse(`${year}-01-01T00:00:00+08:00`);
  return [2025, 2026].map((year) => {
    const from = yearStart(year);
    const to = yearStart(year + 1);
    const list = trades.filter(
      (trade) => trade.exitTs >= from && trade.exitTs < to,
    );
    return {
      year,
      pnl: Number(list.reduce((sum, trade) => sum + trade.pnl, 0).toFixed(2)),
      trades: list.length,
    };
  });
}

const MONTHLY_SUMMARY_NOTE =
  '本页四套月度马丁方案来自「2025-01 至 2026-12 共 24 个自然月已实现净盈亏全部为正」约束下的 P3 邻域收益最大化搜索：方向固定为 15m EMA20 ≥ 4H EMA50 做多 / 否则做空，开仓确认固定为标准 6 VWAP 1.2%，止盈续单开启且续单需标准 6 确认，不设硬止损、不做趋势市反手 / EMA 交叉反手 / 突破止损，每轮按 BOLL 带宽分位在 1.1x–2.2x 间切换倍率；四套差异只在 BOLL 分位阈值、趋势 / 震荡倍率、层数、间距与止盈放大上。';

const OVERFIT_NOTE =
  '以上四套方案均为 2025-01-01 至 2026-12-26 同一段 15m 历史样本内的参数搜索落点：月度已实现收益全正的前提是不设硬止损、无主动反手，以浮亏持有等待止盈；一旦实盘出现超出样本的单边行情或长期横盘，浮亏可能扩大到月末权益为负甚至触发全仓强平。历史回测未模拟滑点、盘口深度、阶梯维持保证金与 ADL，手续费占本金约 35%–45%，对费率与滑点非常敏感。所有内容仅为历史统计，不构成投资建议。';

@Injectable()
export class MonthlyMartingaleService {
  private readonly logger = new Logger(MonthlyMartingaleService.name);
  private readonly cache = new Map<
    string,
    { at: number; barTs: number; result: MonthlyMartingaleResponse }
  >();
  private readonly pending = new Map<string, Promise<MonthlyMartingaleResponse>>();

  constructor(
    private readonly marketService: MarketService,
    private readonly metricsService: OkxMetricsService,
  ) {}

  async run(): Promise<MonthlyMartingaleResponse> {
    const key = 'monthly-martingale:v1';
    const cached = this.cache.get(key);
    let latestBarTs = 0;
    try {
      const { candle } = await this.marketService.getLatestClosedCandle('15m');
      latestBarTs = candle?.timestamp ?? 0;
    } catch (error) {
      if (cached) {
        this.logger.warn(
          `最新 15m K 线获取失败，先返回缓存结果：${(error as Error).message}`,
        );
        return cached.result;
      }
      throw error;
    }
    if (
      cached &&
      cached.barTs === latestBarTs &&
      Date.now() - cached.at < CACHE_TTL
    ) {
      return cached.result;
    }
    const inflight = this.pending.get(key);
    if (inflight) {
      return inflight.catch(() => {
        const stale = this.cache.get(key);
        if (stale) return stale.result;
        throw new Error('月度马丁回测失败');
      });
    }
    const task = this.compute()
      .then((result) => {
        this.cache.set(key, { at: Date.now(), barTs: latestBarTs, result });
        return result;
      })
      .catch((error) => {
        const stale = this.cache.get(key);
        if (stale) {
          this.logger.warn(
            `月度马丁回测刷新失败，先返回缓存结果：${(error as Error).message}`,
          );
          return stale.result;
        }
        throw error;
      })
      .finally(() => {
        this.pending.delete(key);
      });
    this.pending.set(key, task);
    return task;
  }

  private async compute(): Promise<MonthlyMartingaleResponse> {
    const started = Date.now();
    const start = STRATEGY_START_TS;
    const [fifteen, fundingHistory] = await Promise.all([
      this.marketService.getHistorySince('15m', start),
      this.metricsService.getFundingHistory().catch((error) => {
        this.logger.warn(
          `资金费率历史抓取失败，马丁格尔资金费将按缺口标注：${(error as Error).message}`,
        );
        return null;
      }),
    ]);
    const candles = fifteen.candles;
    if (candles.length < MIN_BARS) {
      throw new Error(`15m 历史 K 线不足，只拿到 ${candles.length} 根`);
    }
    const closes = candles.map((candle) => candle.close);
    const atrSeries = atr(candles, ATR_PERIOD);
    const m4EmaFast = ema(closes, P3_FAST_PERIOD);
    const m4EmaSlow = buildHtfEmaSeries(candles, 240, P3_SLOW_PERIOD);
    const adxSeries = adx(candles, ATR_PERIOD);
    const dmiSeries = dmi(candles, ATR_PERIOD);
    const rsiSeries = rsi(closes, 14);
    const regimes = buildRegimes(candles, adxSeries, atrSeries);
    const confirmFlags = buildTrendFlags(candles, {
      mode: 'accurate',
      atr: atrSeries,
      adx: dmiSeries.adx,
      pdi: dmiSeries.pdi,
      mdi: dmiSeries.mdi,
      rsi: rsiSeries,
      accurateVwapThreshold: 1.2,
    });
    const funding = fundingHistory?.points ?? [];
    const fromTs = candles[0].timestamp;
    const toTs = candles[candles.length - 1].timestamp;
    const schemes: MonthlyMartingaleScheme[] = SCHEME_META.map((meta) => {
      const config = buildConfig(meta);
      const result = runMartingale({
        idPrefix: `monthly-${meta.id}`,
        candles,
        funding,
        atr: atrSeries,
        ema20: m4EmaFast,
        ema60: m4EmaSlow,
        regimes,
        trends: confirmFlags,
        confirmTrends: confirmFlags,
        config,
        warmupBars: WARMUP_BARS,
        label: meta.label,
      });
      const monthly = buildMonthViews(
        result.trades,
        result.monthlyMtm ?? [],
        fromTs,
        toTs,
      );
      const fees =
        result.trades.reduce((sum, trade) => sum + trade.fee, 0) +
        (result.floating?.layerDetails.reduce((sum, layer) => sum + layer.fee, 0) ??
          0);
      const withPnl = monthly.filter((item) => item.realizedPnl > 0);
      const zeroMonths = monthly.filter(
        (item) => Math.abs(item.realizedPnl) < 1e-9,
      );
      const negativeMonths = monthly.filter((item) => item.realizedPnl < 0);
      const byRealized = [...monthly].sort(
        (a, b) => a.realizedPnl - b.realizedPnl,
      );
      const byMtm = [...monthly].sort((a, b) => a.mtmPnl - b.mtmPnl);
      const maxDrawdownItem = monthly.reduce(
        (worst, item) =>
          item.maxEquityDrawdownPct > worst.maxEquityDrawdownPct ? item : worst,
        monthly[0],
      );
      const maxFloatingItem = monthly.reduce(
        (worst, item) =>
          Math.abs(item.floatingPnl) > Math.abs(worst.floatingPnl) ? item : worst,
        monthly[0],
      );
      const maxFloatingLossMonth = monthly.reduce(
        (worst, item) =>
          item.maxFloatingLoss > worst.maxFloatingLoss ? item : worst,
        monthly[0],
      );
      const allTrades = result.trades;
      const layerNotionals = layerNotionalsOf(
        MARGIN_BUDGET,
        LEVERAGE,
        meta.rangeMultiplier,
        meta.maxLayers,
      );
      const trendLayerNotionals = layerNotionalsOf(
        MARGIN_BUDGET,
        LEVERAGE,
        meta.trendMultiplier,
        meta.maxLayers,
      );
      const rules = [
        '方向：每轮开首单时看当根已收盘 15m EMA20 与 4H EMA50（4H EMA50 取最近已收盘 4H 柱，盘中不变），15m EMA20 ≥ 4H EMA50 做多、否则做空，多空双向。',
        '开仓确认：普通空仓开首单与反手后开仓要求标准 6（accurate）趋势信号与方向一致——做多需 24h VWAP（96 根 15m 滚动）偏离 ≥1.2% + OBV 创 20 根新高 + ATR%(14) 高于近 20 根 ATR% 均值 + 非 V 反插针；做空镜像（VWAP ≤ −1.2% + OBV 创 20 根新低 + ATR% 扩张 + 非 V 反）；未确认保持空仓、下一根 15m 再判。',
        `仓位与倍率：每轮开首单时按 BOLL(20,2) 带宽近 96 根分位判定——≥${meta.regimeThresholdPct}% 使用 ${meta.trendMultiplier}x 软马丁，<${meta.regimeThresholdPct}% 使用 ${meta.rangeMultiplier}x 二叉马丁；一轮内倍率固定。`,
        `加仓：多头相对当前持仓均价每下跌 ${Number((meta.spacingPct * 100).toFixed(2))}%、空头相对均价每上涨 ${Number((meta.spacingPct * 100).toFixed(2))}%，按本轮固定倍率加仓，最多 ${meta.maxLayers} 层；${meta.trendMultiplier}x 首单 ${trendLayerNotionals[0].toFixed(2)} USDT、${meta.rangeMultiplier}x 首单 ${layerNotionals[0].toFixed(2)} USDT（满层名义合计 200,000 USDT）。`,
        `离场：多头持仓均价 +${Number((meta.takeProfitPct * 100).toFixed(2))}%、空头均价 −${Number((meta.takeProfitPct * 100).toFixed(2))}% 固定止盈；触发止盈后立即按止盈价续开下一轮（方向延续上一轮），续单同样需通过标准 6 确认，未确认先空仓等待下一根。不设硬止损、不做趋势市反手 / EMA 交叉反手 / 突破止损。`,
        '风控与成本：全仓 10x、每轮保证金预算 20,000 USDT；taker 手续费 0.05%，8 小时资金费逐期计费；爆仓由全仓权益推导的强平价兜底（样本内 0 次）。',
      ].filter(Boolean);
      return {
        id: meta.id,
        label: meta.label,
        shortLabel: meta.shortLabel,
        category: meta.category,
        summary: meta.summary,
        rules,
        riskNotes: [meta.winNote, ...RISK_NOTES],
        params: {
          directionLabel: '15m EMA20 × 4H EMA50',
          fastPeriod: P3_FAST_PERIOD,
          slowPeriod: P3_SLOW_PERIOD,
          confirmVwapPct: 1.2,
          trendMultiplier: meta.trendMultiplier,
          rangeMultiplier: meta.rangeMultiplier,
          regimeThresholdPct: meta.regimeThresholdPct,
          regimeTakeProfitScale: 1,
          maxLayers: meta.maxLayers,
          spacingPct: meta.spacingPct,
          takeProfitPct: meta.takeProfitPct,
          stopLossPct: null,
          leverage: LEVERAGE,
          marginMode: 'cross',
          marginBudget: MARGIN_BUDGET,
          layerNotionals,
          trendLayerNotionals,
          totalNotional: MARGIN_BUDGET * LEVERAGE,
        },
        result,
        monthly,
        monthlySummary: {
          totalMonths: monthly.length,
          positiveMonths: withPnl.length,
          zeroMonths: zeroMonths.length,
          negativeMonths: negativeMonths.length,
          monthlyWinRatePct: monthly.length
            ? Number(((withPnl.length / monthly.length) * 100).toFixed(1))
            : 0,
          minMonth: byRealized[0]
            ? { month: byRealized[0].month, pnl: byRealized[0].realizedPnl }
            : null,
          maxMonth: byRealized.length
            ? {
                month: byRealized[byRealized.length - 1].month,
                pnl: byRealized[byRealized.length - 1].realizedPnl,
              }
            : null,
          averageMonthlyPnl: monthly.length
            ? Number(
                (
                  monthly.reduce((sum, item) => sum + item.realizedPnl, 0) /
                  monthly.length
                ).toFixed(2),
              )
            : 0,
          mtmPositiveMonths: monthly.filter((item) => item.mtmPnl > 0).length,
          mtmZeroMonths: monthly.filter(
            (item) => Math.abs(item.mtmPnl) < 1e-9,
          ).length,
          mtmNegativeMonths: monthly.filter((item) => item.mtmPnl < 0).length,
          minMtmMonth: byMtm[0]
            ? { month: byMtm[0].month, pnl: byMtm[0].mtmPnl }
            : null,
          maxMtmMonth: byMtm.length
            ? {
                month: byMtm[byMtm.length - 1].month,
                pnl: byMtm[byMtm.length - 1].mtmPnl,
              }
            : null,
          maxMonthDrawdownPct: maxDrawdownItem?.maxEquityDrawdownPct ?? 0,
          maxMonthDrawdownMonth: maxDrawdownItem?.month ?? null,
          maxMonthEndFloating: maxFloatingItem?.floatingPnl ?? 0,
          maxMonthEndFloatingMonth: maxFloatingItem?.month ?? null,
          maxFloatingLoss: maxFloatingLossMonth?.maxFloatingLoss ?? 0,
          maxFloatingLossPct: maxFloatingLossMonth?.maxFloatingLossPct ?? 0,
          maxFloatingLossMonth: maxFloatingLossMonth?.month ?? null,
          bestTrade: allTrades.length
            ? Number(Math.max(...allTrades.map((trade) => trade.pnl)).toFixed(2))
            : null,
          worstTrade: allTrades.length
            ? Number(Math.min(...allTrades.map((trade) => trade.pnl)).toFixed(2))
            : null,
          totalFees: Number(fees.toFixed(2)),
          totalFundingCost: result.funding.totalCost,
          totalTrades: result.trades.length,
        },
        fees: Number(fees.toFixed(2)),
        yearly: buildYearly(result.trades),
      };
    });
    const first = schemes[0];
    const response: MonthlyMartingaleResponse = {
      days: windowDays(start, toTs),
      timeframe: '15m',
      source: fifteen.source.label,
      bars: candles.length,
      from: fromTs,
      to: toTs,
      barTs: toTs,
      generatedAt: Date.now(),
      label: '十一、月度马丁',
      summary: MONTHLY_SUMMARY_NOTE,
      params: {
        principal: MARTINGALE_START_BALANCE,
        leverage: LEVERAGE,
        marginMode: 'cross',
        marginBudget: MARGIN_BUDGET,
        feeRate: FEE_RATE,
        maintenanceMarginRate: MAINTENANCE_MARGIN_RATE,
        warmupBars: WARMUP_BARS,
        fundingInterval: '8h',
      },
      funding: {
        points: fundingHistory?.points.length ?? 0,
        from: funding[0]?.ts ?? null,
        to: funding[funding.length - 1]?.ts ?? null,
        note: first?.result.funding.note ?? '',
      },
      schemes,
      riskNotes: RISK_NOTES,
      overfitNote: OVERFIT_NOTE,
    };
    this.logger.log(
      `月度马丁回测完成：${schemes.length} 套 · ${candles.length} 根 15m · ${Date.now() - started}ms`,
    );
    return response;
  }
}
