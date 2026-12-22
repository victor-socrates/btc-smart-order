import { Injectable, Logger } from '@nestjs/common';
import { MarketService } from '../market/market.service';
import type { Candle } from '../market/types';
import { adx, atr } from '../signals/indicators';
import {
  ATR_POSITION_RULE,
  FEE_RATE,
  FEE_RULE,
  FUNDING_RULE,
  LEVERAGE,
  LEVERAGE_RULE,
  MODE_META,
  NOTIONAL_PER_TRADE,
  PNL_RULE,
  REVERSE_PNL_RULE,
  REVERSE_POSITION_RULE,
  START_BALANCE,
  runSimulation,
  type ExitMode,
  type FundingRatePoint,
  type SimResult,
  type SimSignal,
} from '../backtest/engine';
import {
  buildRegimes,
  MARKET_REGIME_OVERFIT_NOTE,
  MARKET_REGIME_RULE,
} from '../backtest/regime';
import { naturalYearStart, windowDays } from '../backtest/window';
import { OkxMetricsService } from '../sentiment/okx-metrics.service';
import { PulseService, type PulseHistoryPoint } from '../pulse/pulse.service';

const CACHE_TTL = 30 * 60_000;
const MIN_BARS = 400;
/** 少于这个笔数视为样本不足，结论需谨慎 */
const MIN_TRADES = 30;

/** ATR 口径与 A–F / KDJ 双周期拐点共振共用同一套参数 */
const ATR_STOP = 1.5;
const ATR_TAKE = 3;
const ATR_MAX_BARS = 24;
const ATR_PERIOD = 14;

type Side = 'long' | 'short';

interface ThresholdSpec {
  low: number;
  high: number;
  label: string;
  note: string;
}

const THRESHOLDS: ThresholdSpec[] = [
  {
    low: 10,
    high: 90,
    label: '恐惧≤10 / 贪婪≥90',
    note: '极度恐惧 ≤ 10 做多；极度贪婪 ≥ 90 做空',
  },
  {
    low: 15,
    high: 85,
    label: '恐惧≤15 / 贪婪≥85',
    note: '极度恐惧 ≤ 15 做多；极度贪婪 ≥ 85 做空',
  },
  {
    low: 20,
    high: 80,
    label: '恐惧≤20 / 贪婪≥80',
    note: '极度恐惧 ≤ 20 做多；极度贪婪 ≥ 80 做空',
  },
  {
    low: 25,
    high: 75,
    label: '恐惧≤25 / 贪婪≥75',
    note: '极度恐惧 ≤ 25 做多；极度贪婪 ≥ 75 做空（官方极度恐惧 / 极度贪婪分界）',
  },
  {
    low: 30,
    high: 70,
    label: '恐惧≤30 / 贪婪≥70',
    note: '恐惧 ≤ 30 做多；贪婪 ≥ 70 做空（放宽档位）',
  },
  {
    low: 35,
    high: 65,
    label: '恐惧≤35 / 贪婪≥65',
    note: '恐惧 ≤ 35 做多；贪婪 ≥ 65 做空（更宽档位）',
  },
];

const OVERFIT_NOTE =
  '以上 6 档阈值是在 2025-01-01 起的同一段历史上横向比较、按胜率挑出来的（样本内选择），存在过拟合风险：胜率最高不代表未来有效；同一档极端情绪往往持续多个交易日，且极端区间内每根 15m 都允许再次开仓，多笔成交会共用或相邻同一个每日恐惧指数，独立样本量小于成交笔数；胜率差距可能来自少数几笔，请结合笔数与样本量门槛谨慎看待';

export interface FearGreedCandidate {
  id: string;
  low: number;
  high: number;
  thresholdLabel: string;
  label: string;
  note: string;
  /** 同一份逐根信号按 ATR / 反手两种离场口径各回放一遍 */
  modes: Record<ExitMode, SimResult>;
}

export interface FearGreedCoverage {
  source: string;
  points: number;
  from: number | null;
  to: number | null;
  interval: string;
  note: string;
}

export interface FearGreedStrategyResult {
  days: number;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  barTs: number;
  generatedAt: number;
  modes: Record<ExitMode, { label: string; note: string }>;
  /** 成交明细「市场」列的判定口径说明 */
  regimeNote: string;
  /** 按市况挑策略的过拟合提示（本策略不设市况闸门，仅作口径说明） */
  regimeOverfitNote: string;
  /** 候选阈值横向挑选的过拟合提示 */
  overfitNote: string;
  /** 恐惧贪婪指数数据覆盖 */
  fearGreed: FearGreedCoverage;
  params: {
    principal: number;
    notionalPerTrade: number;
    leverage: number;
    feeRate: number;
    minTrades: number;
    atrStop: number;
    atrTake: number;
    atrMaxBars: number;
  };
  rules: string[];
  exits: string[];
  exitsReverse: string[];
  candidates: FearGreedCandidate[];
  /** 每个离场口径下自动选出的候选 id（优先 30 笔以上胜率最高，否则样本量最大） */
  best: Record<ExitMode, string | null>;
  /** 自动选出的候选是否达到 30 笔统计门槛 */
  selectionEnough: Record<ExitMode, boolean>;
  /** 选择说明，包含样本量与门槛说明 */
  selectionNote: Record<ExitMode, string>;
}

const pad2 = (value: number) => String(value).padStart(2, '0');

function dayLabel(ts: number): string {
  const date = new Date(ts);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(
    date.getUTCDate(),
  )}`;
}

function timeLabel(ts: number): string {
  const date = new Date(ts);
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

@Injectable()
export class FearGreedStrategyService {
  private readonly logger = new Logger(FearGreedStrategyService.name);
  private readonly cache = new Map<
    number,
    { at: number; barTs: number; result: FearGreedStrategyResult }
  >();
  private readonly pending = new Map<string, Promise<FearGreedStrategyResult>>();

  constructor(
    private readonly marketService: MarketService,
    private readonly metricsService: OkxMetricsService,
    private readonly pulseService: PulseService,
  ) {}

  async run(): Promise<FearGreedStrategyResult> {
    // 恐惧指数极值确认单独取两年：去年 1 月 1 日（当前即 2025-01-01）→ 今天
    const start = naturalYearStart(Date.now(), 1);
    const { candle } = await this.marketService.getLatestClosedCandle('15m');
    const latestBarTs = candle?.timestamp ?? 0;
    const cached = this.cache.get(start);
    if (
      cached &&
      cached.barTs === latestBarTs &&
      Date.now() - cached.at < CACHE_TTL
    ) {
      return cached.result;
    }

    const pendingKey = `${start}:${latestBarTs}`;
    const inflight = this.pending.get(pendingKey);
    if (inflight) return inflight;

    const task = this.compute(start, latestBarTs).finally(() => {
      this.pending.delete(pendingKey);
    });
    this.pending.set(pendingKey, task);
    return task;
  }

  private async compute(
    start: number,
    latestBarTs: number,
  ): Promise<FearGreedStrategyResult> {
    const started = Date.now();
    const [fifteen, fearGreedSeries, metrics] = await Promise.all([
      this.marketService.getHistorySince('15m', start),
      this.pulseService.getFearGreedSeries(),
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

    const points = fearGreedSeries
      .filter(
        (point) =>
          Number.isFinite(point.ts) &&
          Number.isFinite(point.value) &&
          point.value >= 0 &&
          point.value <= 100 &&
          point.ts >= start,
      )
      .sort((a, b) => a.ts - b.ts);
    if (!points.length) {
      throw new Error('恐惧贪婪指数历史为空');
    }

    const result = this.simulate(
      start,
      fifteen.source.label,
      fifteen.candles,
      points,
      metrics?.funding ?? [],
    );
    this.cache.set(start, { at: Date.now(), barTs: latestBarTs, result });
    this.logger.log(
      `恐惧指数策略回测（全周期单段 · 两年）完成：${result.days} 天 / 15m ${
        fifteen.candles.length
      } 根 / 恐惧指数 ${points.length} 点 / ` +
        (['atr', 'reverse'] as ExitMode[])
          .map((mode) => {
            const best = result.candidates.find(
              (candidate) => candidate.id === result.best[mode],
            );
            return best
              ? `${mode}=${best.id} ${best.modes[mode].stats.count} 笔 胜率 ${best.modes[mode].stats.winRate}%`
              : `${mode}=无候选`;
          })
          .join(' · ') +
        `，耗时 ${Date.now() - started} ms`,
    );
    return result;
  }

  private simulate(
    start: number,
    source: string,
    candles: Candle[],
    fngPoints: PulseHistoryPoint[],
    funding: FundingRatePoint[],
  ): FearGreedStrategyResult {
    const days = windowDays(start, candles[candles.length - 1].timestamp);
    const atrSeries = atr(candles, ATR_PERIOD);
    const adxSeries = adx(candles, ATR_PERIOD);
    const regimes = buildRegimes(candles, adxSeries, atrSeries);

    const windowFrom = candles[0].timestamp;
    const windowTo = candles[candles.length - 1].timestamp;

    const candidates: FearGreedCandidate[] = [];
    THRESHOLDS.forEach((threshold) => {
      const signals = this.buildSignals({
        candles,
        fngPoints,
        threshold,
        atr: atrSeries,
      });
      const modes = {} as Record<ExitMode, SimResult>;
      (['atr', 'reverse'] as ExitMode[]).forEach((mode) => {
        modes[mode] = runSimulation({
          idPrefix: `fng-${threshold.low}-${threshold.high}-${mode}`,
          candles,
          startIndex: 0,
          mode,
          regimes,
          atr: atrSeries,
          maxBars: ATR_MAX_BARS,
          stopAtr: ATR_STOP,
          takeAtr: ATR_TAKE,
          funding,
          signalAt: (index) => signals[index],
        });
      });
      candidates.push({
        id: `${threshold.low}-${threshold.high}`,
        low: threshold.low,
        high: threshold.high,
        thresholdLabel: threshold.label,
        label: threshold.label,
        note: threshold.note,
        modes,
      });
    });

    const best: Record<ExitMode, string | null> = { atr: null, reverse: null };
    const selectionEnough: Record<ExitMode, boolean> = {
      atr: false,
      reverse: false,
    };
    const selectionNote: Record<ExitMode, string> = { atr: '', reverse: '' };

    (['atr', 'reverse'] as ExitMode[]).forEach((mode) => {
      const statsOf = (candidate: FearGreedCandidate) =>
        candidate.modes[mode].stats;
      const rank = (a: FearGreedCandidate, b: FearGreedCandidate) =>
        statsOf(b).winRate - statsOf(a).winRate ||
        statsOf(b).count - statsOf(a).count ||
        statsOf(b).profitFactor - statsOf(a).profitFactor;

      const eligible = candidates
        .filter((candidate) => statsOf(candidate).count >= MIN_TRADES)
        .sort(rank);
      const enough = eligible.length > 0;
      // 没有候选达到 30 笔时，不按 1 笔 100% 这类极端值选，退而取样本量最大者
      const pick = enough
        ? eligible[0]
        : [...candidates]
            .filter((candidate) => statsOf(candidate).count > 0)
            .sort(
              (a, b) =>
                statsOf(b).count - statsOf(a).count ||
                statsOf(b).winRate - statsOf(a).winRate ||
                statsOf(b).profitFactor - statsOf(a).profitFactor,
            )[0];

      if (!pick) {
        selectionNote[mode] = `当前离场口径（${MODE_META[mode].label}）下所有候选都没有成交。`;
        return;
      }

      const stats = statsOf(pick);
      best[mode] = pick.id;
      selectionEnough[mode] = enough;
      selectionNote[mode] = enough
        ? `当前离场口径（${MODE_META[mode].label}）按胜率最高选择（胜率并列时取笔数更多 / 盈亏比更高者）：${pick.label}（${stats.count} 笔，胜率 ${stats.winRate.toFixed(
            1,
          )}%，达到 ${MIN_TRADES} 笔统计门槛）。`
        : `当前离场口径（${MODE_META[mode].label}）没有候选达到 ${MIN_TRADES} 笔，按样本量最大兜底选择（笔数并列时取胜率 / 盈亏比更高者）：${pick.label}（${stats.count} 笔，胜率 ${stats.winRate.toFixed(
            1,
          )}%，样本量不足）。${
            mode === 'reverse'
              ? '反手模式只在出现反向信号时平仓、持仓期间同向信号不加仓，极端恐惧与极端贪婪区间的切换次数有限，可平仓笔数天然很少。'
              : ''
          }`;
    });

    const coverage: FearGreedCoverage = {
      source: 'alternative.me',
      points: fngPoints.length,
      from: fngPoints[0]?.ts ?? null,
      to: fngPoints[fngPoints.length - 1]?.ts ?? null,
      interval: '1D',
      note: `alternative.me 恐惧贪婪指数按日更新，回测纳入 ${fngPoints.length} 个日度指数点（${dayLabel(
        fngPoints[0].ts,
      )} → ${dayLabel(
        fngPoints[fngPoints.length - 1].ts,
      )}）；每个指数点只在其时间戳（UTC 00:00）之后的 15m K 线上生效，不使用未来数据`,
    };

    return {
      days,
      timeframe: '15m',
      source,
      bars: candles.length,
      from: windowFrom,
      to: windowTo,
      barTs: windowTo,
      generatedAt: Date.now(),
      modes: MODE_META,
      regimeNote: MARKET_REGIME_RULE,
      regimeOverfitNote: MARKET_REGIME_OVERFIT_NOTE,
      overfitNote: OVERFIT_NOTE,
      fearGreed: coverage,
      params: {
        principal: START_BALANCE,
        notionalPerTrade: NOTIONAL_PER_TRADE,
        leverage: LEVERAGE,
        feeRate: FEE_RATE,
        minTrades: MIN_TRADES,
        atrStop: ATR_STOP,
        atrTake: ATR_TAKE,
        atrMaxBars: ATR_MAX_BARS,
      },
      rules: [
        '数据：alternative.me 恐惧贪婪指数（0–100，按日更新，UTC 00:00 生效；回测使用 2025-01-01 起的全部指数点） + 15m 已收盘 K 线（仅用于按收盘价成交与回测逐根回放），不使用未来数据',
        '开仓只按恐惧指数阈值判定：不加任何 K 线确认条件；指数 ≤ 阈值下限为极度恐惧只做多，指数 ≥ 阈值上限为极度贪婪只做空',
        '六档阈值候选：恐惧≤10 / 贪婪≥90、恐惧≤15 / 贪婪≥85、恐惧≤20 / 贪婪≥80、恐惧≤25 / 贪婪≥75、恐惧≤30 / 贪婪≥70、恐惧≤35 / 贪婪≥65（25 / 75 为官方极度恐惧 / 极度贪婪分界，30/70、35/65 为放宽档位）',
        '触发规则：每根已收盘 15m K 线都检查当天生效的恐惧指数，只要处于极端区间且当前空仓就按该根收盘价开仓；不设每日限流、冷却期或其他过滤条件；持仓期间同向信号不加仓，反手模式遇到反向信号才反手',
        '候选共 6 档阈值，全部在同一段历史上连续单段回测；每个离场口径优先在达到 30 笔的候选中按胜率最高选择，没有候选达到 30 笔时按样本量最大兜底并标注样本不足',
        '不限市况：不额外加震荡 / 趋势市况闸门，成交明细的「市场」列仅按通用口径标注供复盘',
        '同一时刻只持一个方向，不加仓也不减仓（共享回测引擎的仓位口径）；两种离场口径见平仓依据',
        MARKET_REGIME_RULE,
      ],
      exits: [
        `止损：多头 开仓价 − ${ATR_STOP}×ATR(14)，空头 开仓价 + ${ATR_STOP}×ATR(14)，最低/最高价触及即按该价成交`,
        `止盈：多头 开仓价 + ${ATR_TAKE}×ATR(14)，空头 开仓价 − ${ATR_TAKE}×ATR(14)`,
        `超时：持有满 ${ATR_MAX_BARS} 根 15m（6 小时）按当根收盘价平仓`,
        '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
        ATR_POSITION_RULE,
        LEVERAGE_RULE,
        FEE_RULE,
        PNL_RULE,
      ],
      exitsReverse: [
        '没有止损、没有止盈、没有超时，任何情况下都不强制离场',
        '持多期间出现做空信号 → 当根 15m 收盘价平多并立刻开空，反之同理（反手）',
        '平仓与反向开仓在同一时点完成，手续费按「平 + 开」两笔各收一次',
        REVERSE_POSITION_RULE,
        LEVERAGE_RULE,
        FEE_RULE,
        FUNDING_RULE,
        REVERSE_PNL_RULE,
        '数据末尾未平仓位按最后收盘价计浮动，不计入已平仓笔数与胜负统计',
      ],
      candidates,
      best,
      selectionEnough,
      selectionNote,
    };
  }

  /** 逐根生成候选信号：纯恐惧指数阈值，每根已收盘 15m 都按当天指数判定，不设每日限流 */
  private buildSignals(input: {
    candles: Candle[];
    fngPoints: PulseHistoryPoint[];
    threshold: ThresholdSpec;
    atr: number[];
  }): (SimSignal | null)[] {
    const { candles, fngPoints, threshold, atr } = input;
    const signals: (SimSignal | null)[] = new Array(candles.length).fill(null);
    let fngIndex = -1;

    for (let i = 0; i < candles.length; i += 1) {
      const bar = candles[i];
      while (
        fngIndex + 1 < fngPoints.length &&
        fngPoints[fngIndex + 1].ts <= bar.timestamp
      ) {
        fngIndex += 1;
      }
      if (fngIndex < 0) continue;

      const point = fngPoints[fngIndex];
      const value = point.value;
      const side: Side | null =
        value <= threshold.low
          ? 'long'
          : value >= threshold.high
            ? 'short'
            : null;
      if (!side) continue;

      const atrValue = atr[i];
      if (!Number.isFinite(atrValue) || atrValue <= 0) continue;

      const extreme =
        side === 'long'
          ? `极度恐惧 ≤ ${threshold.low}`
          : `极度贪婪 ≥ ${threshold.high}`;
      signals[i] = {
        side,
        notes: [
          `恐惧指数 ${value}（${extreme}，UTC 日 ${dayLabel(point.ts)} 生效）`,
          `${timeLabel(bar.timestamp)} 15m K 线收盘价入场`,
        ],
      };
    }

    return signals;
  }
}
