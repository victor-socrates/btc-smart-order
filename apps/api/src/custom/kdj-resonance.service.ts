import { Injectable, Logger } from '@nestjs/common';
import { MarketService } from '../market/market.service';
import type { Candle } from '../market/types';
import { adx, atr, kdj } from '../signals/indicators';
import {
  ATR_POSITION_RULE,
  FEE_RULE,
  FUNDING_RULE,
  LEVERAGE_RULE,
  MODE_META,
  PNL_RULE,
  REVERSE_PNL_RULE,
  REVERSE_POSITION_RULE,
  START_BALANCE,
  NOTIONAL_PER_TRADE,
  LEVERAGE,
  runSimulation,
  type ExitMode,
  type FundingRatePoint,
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
import { naturalYearStart, windowDays } from '../backtest/window';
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

/** ATR 口径：止损 / 止盈 / 持有上限，与 A–F 的 ATR 口径同一套参数 */
const ATR_STOP = 1.5;
const ATR_TAKE = 3;
const ATR_MAX_BARS = 24;
/** 手续费按 1 万名义的 taker 0.05% 单边收取 */
const FEE_RATE = 0.0005;
const ATR_PERIOD = 14;

type Side = 'long' | 'short';
type Pivot = 'up' | 'down' | null;
type Alignment = 'strict' | 'loose' | 'wide';

export type KdjTrade = SimTrade;

export interface KdjVariant {
  id: string;
  alignment: Alignment;
  alignmentLabel: string;
  mode: ExitMode;
  label: string;
  note: string;
  /** 该「共振口径 × 离场口径」的全周期单段成绩 */
  result: SimResult;
  /** 笔数是否达到 30 笔的统计门槛 */
  enough: boolean;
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
  modes: Record<ExitMode, { label: string; note: string }>;
  /** 成交明细「市场」列的判定口径说明 */
  regimeNote: string;
  /** 按市况挑策略的过拟合提示 */
  regimeOverfitNote: string;
  /** A/B/C 同一段历史里挑口径的过拟合提示 */
  alignmentOverfitNote: string;
  /** KDJ 属于反转指标，只在震荡市开仓 */
  regime: 'range';
  params: {
    kdj: { n: number; k: number; d: number };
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
  /** ATR 口径的平仓说明 */
  exits: string[];
  /** 反手口径的平仓说明 */
  exitsReverse: string[];
  variants: KdjVariant[];
  /** 全周期净盈亏为正的变体 id */
  profitable: string[];
  /** 直白结论：各变体在全周期是否赚钱 */
  verdict: Record<ExitMode, string>;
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
    number,
    { at: number; barTs: number; result: KdjResonanceResult }
  >();
  private readonly pending = new Map<string, Promise<KdjResonanceResult>>();

  constructor(
    private readonly marketService: MarketService,
    private readonly metricsService: OkxMetricsService,
  ) {}

  async run(): Promise<KdjResonanceResult> {
    // KDJ 双周期拐点共振成交笔数少，单独取两年：去年 1 月 1 日（当前即 2025-01-01）→ 今天
    const start = naturalYearStart(Date.now(), 1);
    // 缓存只在「同一根最新已收盘 15m K 线」下复用；新 K 线收盘后立即失效重算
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
    );
    this.cache.set(start, { at: Date.now(), barTs: latestBarTs, result });
    this.logger.log(
      `KDJ 双周期回测（全周期单段 · 两年）完成：${result.days} 天 / 15m ${
        fifteen.candles.length
      } 根 / 1h ${hourly.candles.length} 根 / ` +
        result.variants
          .map(
            (variant) =>
              `${variant.id} ${variant.result.trades.length} 笔` +
              (variant.mode === 'reverse' ? ` 反手 ${variant.result.reversals} 次` : ''),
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
  ): KdjResonanceResult {
    // getHistorySince 已经剔除盘中 K 线，这里拿到的全部是已收盘的 15m 与 1h
    const closed15 = candles;
    const closed1h = hourly;
    const days = windowDays(start, closed15[closed15.length - 1].timestamp);

    const five15 = pivotSeries(closed15);
    const oneHour = pivotSeries(closed1h);
    const atrSeries = atr(closed15, ATR_PERIOD);
    const regimes = buildRegimes(closed15, adx(closed15, ATR_PERIOD), atrSeries);

    const windowFrom = closed15[0].timestamp;
    const windowTo = closed15[closed15.length - 1].timestamp;

    const variants: KdjVariant[] = [];
    ALIGNMENTS.forEach((alignment) => {
      const signals = this.buildSignals({
        alignment,
        candles: closed15,
        pivots15: five15.pivots,
        jTurns: five15.jTurns,
        hourly: closed1h,
        pivots1h: oneHour.pivots,
        regimes,
      });

      (['atr', 'reverse'] as ExitMode[]).forEach((mode) => {
        const result = runSimulation({
          idPrefix: `kdj-${alignment}-${mode}`,
          candles: closed15,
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
        variants.push({
          id: `${alignment}-j1-${mode}`,
          alignment,
          alignmentLabel: ALIGNMENT_META[alignment].label,
          mode,
          label: `${ALIGNMENT_META[alignment].label} · ${MODE_META[mode].label}`,
          note: `${ALIGNMENT_META[alignment].note}；${MODE_META[mode].note}`,
          result,
          enough: result.stats.count >= MIN_TRADES,
        });
      });
    });

    const profitable = variants
      .filter((variant) => variant.result.stats.netPnl > 0)
      .map((variant) => variant.id);
    const detailFor = (mode: ExitMode) =>
      variants
        .filter((variant) => variant.mode === mode)
        .map(
          (variant) =>
            `${variant.alignmentLabel}：净盈亏 ${fmtSigned(
              variant.result.stats.netPnl,
            )}，盈亏净值 ${variant.result.balance.toFixed(2)}（含浮动 ${variant.result.equityValue.toFixed(
              2,
            )}）`,
        )
        .join('；');
    const verdict = (['atr', 'reverse'] as ExitMode[]).reduce(
      (acc, mode) => {
        const list = variants.filter(
          (variant) => variant.mode === mode && variant.result.stats.netPnl > 0,
        );
        acc[mode] = `${
          list.length
            ? `全周期赚钱的是 ${list
                .map((variant) => variant.alignmentLabel)
                .join('、')}。`
            : '三档共振口径都不赚钱。'
        }${detailFor(mode)}。`;
        return acc;
      },
      {} as Record<ExitMode, string>,
    );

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
      modes: MODE_META,
      regimeNote: MARKET_REGIME_RULE,
      regimeOverfitNote: MARKET_REGIME_OVERFIT_NOTE,
      alignmentOverfitNote: ALIGNMENT_OVERFIT_NOTE,
      regime: 'range',
      params: {
        kdj: { n: KDJ_N, k: KDJ_K, d: KDJ_D },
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
        '全周期单段回测：不做训练/验证切分，每笔开仓只用当时及之前已收盘的数据（15m 当根收盘 + 收盘时间不晚于开仓时刻的 1h K 线），不使用未来数据',
        '15m KDJ(9,3,3)：K 上穿 D 为金叉（做多方向），K 下穿 D 为死叉（做空方向）',
        '1h KDJ(9,3,3)：同一方向也要出现拐点，且只用已收盘的 1h K 线',
        '口径 A 严格同小时：15m 拐点收盘时间与 1h 拐点收盘时间相同（差 0 根 15m）',
        '口径 B 放宽一根：15m 拐点收盘时间比 1h 拐点收盘时间晚 0~1 根 15m（15 分钟）；1h 拐点收盘晚于 15m 拐点一律不匹配',
        '口径 C 放宽两根：15m 拐点收盘时间比 1h 拐点收盘时间晚 0~2 根 15m（30 分钟）；1h 拐点收盘晚于 15m 拐点一律不匹配',
        '口径 A / B / C 是同一段历史里比较挑出来的口径，存在过拟合风险；C 样本量是否足够按 30 笔门槛标注',
        'J 同向拐头是硬性条件：15m 的 J 由降转升配多、由升转降配空，方向不一致就放弃该次共振',
        '做多：15m 金叉 + 1h 金叉 + J 由降转升 三项同向；做空：15m 死叉 + 1h 死叉 + J 由升转降 三项同向',
        '同一时刻只持一个方向，不加仓也不减仓；两种离场口径见平仓依据',
        '市况闸门：KDJ 属反转指标，只在震荡市开仓与反手；判定为趋势市时该次共振直接作废。反手模式仍是「始终在场」：闸门只拦开仓 / 反手，不强制平仓，趋势市中保持原仓位不动',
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
        '持多期间出现做空共振 → 当根 15m 收盘价平多并立刻开空，反之同理（反手）',
        '平仓与反向开仓在同一时点完成，手续费按「平 + 开」两笔各收一次',
        REVERSE_POSITION_RULE,
        LEVERAGE_RULE,
        FEE_RULE,
        FUNDING_RULE,
        REVERSE_PNL_RULE,
        '数据末尾未平仓位按最后收盘价计浮动，不计入已平仓笔数与胜负统计',
      ],
      variants,
      profitable,
      verdict,
    };
  }

  /**
   * 把一个共振口径下的所有触发点压成逐根信号，两种离场口径共用同一份。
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
  }): (SimSignal | null)[] {
    const { alignment, candles, pivots15, jTurns, hourly, pivots1h, regimes } =
      input;
    const signals: (SimSignal | null)[] = new Array(candles.length).fill(null);
    const usedHours = new Set<number>();
    const usedPivots = new Set<number>();
    let hourIndex = -1;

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

      // 市况闸门：KDJ 属反转指标，只在震荡市开仓 / 反手；趋势市里该次共振直接作废
      if (regimes[i]?.label !== 'range') continue;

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

function fmtSigned(value: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}`;
}
