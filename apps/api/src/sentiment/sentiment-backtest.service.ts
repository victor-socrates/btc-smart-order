import { Injectable, Logger } from '@nestjs/common';
import { MarketService } from '../market/market.service';
import type { Candle } from '../market/types';
import { adx, atr, sma } from '../signals/indicators';
import type { Signal } from '../signals/types';
import {
  ATR_POSITION_RULE,
  FEE_RULE,
  FUNDING_RULE,
  LEVERAGE_RULE,
  MODE_META,
  PNL_RULE,
  REVERSE_PNL_RULE,
  REVERSE_POSITION_RULE,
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
  type RegimeApplicability,
  type RegimeEvidence,
} from '../backtest/regime';
import { STRATEGY_START_TS, windowDays } from '../backtest/window';
import { analyzeLevels, type LevelAnalysis, type PriceLevel } from './levels';
import { OkxMetricsService, type SentimentMetrics } from './okx-metrics.service';

export type SentimentStrategyId = 'S1' | 'S2' | 'S3' | 'S4';

export type SentimentTrade = SimTrade;

export interface SentimentEquityPoint {
  ts: number;
  balance: number;
}

export type SentimentVariantKey = 'raw' | 'filtered' | 'single';

export interface SentimentVariant {
  key: SentimentVariantKey;
  label: string;
  /** 该口径的额外说明，例如 ADX 过滤阈值 */
  note: string;
  /** 同一份信号按 ATR / 反手两种离场口径各回放一遍 */
  modes: Record<ExitMode, SimResult>;
}

export interface SentimentCoverage {
  from: number | null;
  to: number | null;
  points: number;
  interval: string;
  note: string;
}

export interface SentimentStrategyResult {
  id: SentimentStrategyId;
  label: string;
  description: string;
  rules: string[];
  /** 适用市况：range 只在震荡市开仓，trend 只在趋势市开仓 */
  regime: RegimeApplicability;
  /** ATR 口径的平仓说明 */
  exits: string[];
  /** 反手口径的平仓说明 */
  exitsReverse: string[];
  coverage: SentimentCoverage | null;
  /** S1/S2 返回「加过滤前 / 加过滤后」两个口径，S3/S4 只有一个 */
  variants: SentimentVariant[];
}

export interface SentimentSourceCoverage {
  key: 'funding' | 'openInterest' | 'longShort';
  label: string;
  from: number | null;
  to: number | null;
  points: number;
  interval: string;
  note: string;
}

export interface SentimentBacktestResult {
  days: number;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  /** 本次回测使用的最后一根已收盘 K 线时间（缓存按它失效） */
  barTs: number;
  generatedAt: number;
  /** 两种离场口径的名称与说明，前端 Tab 直接用 */
  modes: Record<ExitMode, { label: string; note: string }>;
  /** 成交明细「市场」列的判定口径说明 */
  regimeNote: string;
  /** 按市况挑策略的过拟合提示 */
  regimeOverfitNote: string;
  levels: LevelAnalysis | null;
  strategies: Record<SentimentStrategyId, SentimentStrategyResult>;
  /** 综合策略：S1–S4 投票组合的组合搜索结果 */
  combo: ComboResult;
  sources: SentimentSourceCoverage[];
  degraded: string[];
}

const BAR_MS = 15 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const CACHE_TTL = 30 * 60_000;
/** 至少 140 根才开始：ATR(14) / 均量(20) / ADX(14) / 撑压窗口都要预热 */
const MIN_INDEX = 140;
/** 撑压线回看窗口：15m 480 根 ≈ 5 天 */
const LEVEL_LOOKBACK = 480;
/** 撑压线最多 8 根（2 小时）重算一次，遇到放量 K 线再立即重算 */
const LEVEL_REFRESH = 8;
const MAX_BARS = 24;

/** ADX(14) 趋势阈值：≥25 视为趋势，<25 视为震荡 */
const ADX_PERIOD = 14;
const ADX_TREND = 25;

/** 资金费率分位窗口：前 90 个结算点 ≈ 30 天；至少 60 个样本才判断 */
const FUNDING_WINDOW = 90;
const FUNDING_MIN_SAMPLES = 60;
/** 持仓量 24 小时变化确认阈值（%），用于确认拥挤方向仍在加仓 */
const OI_CONFIRM_PCT = 1.5;
/** 多空比分位窗口：前 30 个交易日；至少 20 个样本才判断 */
const RATIO_WINDOW = 30;
const RATIO_MIN_SAMPLES = 20;
/** 资金费率 / 多空比类信号的持仓上限：96 根 15m = 1 天 */
const EVENT_MAX_BARS = 96;
/** 事件策略的止损 / 止盈（ATR 倍数） */
const EVENT_STOP_ATR = 1.5;
const EVENT_TAKE_ATR = 3;

/** 综合策略：S3 资金费率事件在 15m 上的有效期（8 小时 = 一个结算周期） */
const S3_VOTE_BARS = 32;
/** 综合策略：S4 多空比事件在 15m 上的有效期（1 天） */
const S4_VOTE_BARS = 96;
/** 综合策略统一口径，便于横向比较 */
const COMBO_STOP_ATR = 1.5;
const COMBO_TAKE_ATR = 3;
const COMBO_MAX_BARS = 24;
/** 少于 30 笔不参与排名 */
const COMBO_MIN_TRADES = 30;

type Vote = -1 | 0 | 1;

interface ComboVotes {
  s1: Int8Array;
  s2: Int8Array;
  s3: Int8Array;
  s4: Int8Array;
}

export interface ComboCandidate {
  id: string;
  label: string;
  /** 规则的文字描述，直接展示在页面上 */
  rule: string;
  /** 用到的子信号，例如 S1、S2 */
  signals: string[];
  /** 全周期单段：同一份投票按两种离场口径各回放一遍 */
  modes: Record<ExitMode, SimResult>;
}

export interface ComboResult {
  params: {
    stopAtr: number;
    takeAtr: number;
    maxBars: number;
    minTrades: number;
    s3VoteBars: number;
    s4VoteBars: number;
  };
  /** 全周期单段区间，不再切训练/验证 */
  window: { from: number; to: number; bars: number };
  /** 各子信号非零投票的占比，用来判断某个信号是否几乎不发声 */
  voteShare: Record<'s1' | 's2' | 's3' | 's4', number>;
  candidates: ComboCandidate[];
  /** 每种口径下全周期净盈亏最高且合格的候选；没有则为 null */
  best: Record<ExitMode, string | null>;
  /** 每种口径下是否有候选赚钱 */
  usable: Record<ExitMode, boolean>;
  /** 每种口径的结论文案 */
  note: Record<ExitMode, string>;
}

type VoteKey = keyof ComboVotes;

interface ComboRule {
  id: string;
  label: string;
  /** 展示在页面上的规则文案 */
  text: string;
  signals: string[];
  decide: (votes: ComboVotes, index: number) => Vote;
}

const voteOf = (sum: number, threshold: number): Vote =>
  sum >= threshold ? 1 : sum <= -threshold ? -1 : 0;

const sumVotes = (votes: ComboVotes, index: number): number =>
  votes.s1[index] + votes.s2[index] + votes.s3[index] + votes.s4[index];

/** a、b 两票同时同向才算数 */
const bothSame = (a: VoteKey, b: VoteKey) => (votes: ComboVotes, index: number): Vote => {
  const left = votes[a][index] as Vote;
  const right = votes[b][index] as Vote;
  return left !== 0 && left === right ? left : 0;
};

/** 任一票有方向就跟随；两票方向相反视为冲突，不进场的 */
const eitherSide = (a: VoteKey, b: VoteKey) => (votes: ComboVotes, index: number): Vote => {
  const left = votes[a][index] as Vote;
  const right = votes[b][index] as Vote;
  if (left && right) return left === right ? left : 0;
  return (left || right) as Vote;
};

const PAIRS: [VoteKey, VoteKey, string][] = [
  ['s1', 's2', 'S1 & S2'],
  ['s1', 's3', 'S1 & S3'],
  ['s1', 's4', 'S1 & S4'],
  ['s2', 's3', 'S2 & S3'],
  ['s2', 's4', 'S2 & S4'],
  ['s3', 's4', 'S3 & S4'],
];

const COMBO_RULES: ComboRule[] = [
  {
    id: 'k2',
    label: '2-of-4 多数票',
    text: '四票求和，≥ +2 做多、≤ −2 做空（至少两票同向）',
    signals: ['S1', 'S2', 'S3', 'S4'],
    decide: (votes, index) => voteOf(sumVotes(votes, index), 2),
  },
  {
    id: 'k3',
    label: '3-of-4 多数票',
    text: '四票求和，≥ +3 做多、≤ −3 做空（至少三票同向）',
    signals: ['S1', 'S2', 'S3', 'S4'],
    decide: (votes, index) => voteOf(sumVotes(votes, index), 3),
  },
  {
    id: 'k4',
    label: '4-of-4 一致票',
    text: '四票求和，≥ +4 做多、≤ −4 做空（四票完全同向）',
    signals: ['S1', 'S2', 'S3', 'S4'],
    decide: (votes, index) => voteOf(sumVotes(votes, index), 4),
  },
  {
    id: 'w2111',
    label: '带权投票 S1×2',
    text: 'S1 权重 2、S2/S3/S4 权重 1，加权和 ≥ +2 做多、≤ −2 做空',
    signals: ['S1', 'S2', 'S3', 'S4'],
    decide: (votes, index) =>
      voteOf(
        votes.s1[index] * 2 +
          votes.s2[index] +
          votes.s3[index] +
          votes.s4[index],
        2,
      ),
  },
  {
    id: 'w1122',
    label: '带权投票 S3/S4×2',
    text: 'S3、S4 权重 2，S1、S2 权重 1，加权和 ≥ +2 做多、≤ −2 做空',
    signals: ['S1', 'S2', 'S3', 'S4'],
    decide: (votes, index) =>
      voteOf(
        votes.s1[index] +
          votes.s2[index] +
          votes.s3[index] * 2 +
          votes.s4[index] * 2,
        2,
      ),
  },
  ...PAIRS.map<ComboRule>(([a, b, name]) => ({
    id: `and-${a}-${b}`,
    label: `${name} 同时成立`,
    text: `${name} 两票同时同向才进场（AND）`,
    signals: [name],
    decide: bothSame(a, b),
  })),
  ...PAIRS.map<ComboRule>(([a, b, name]) => ({
    id: `or-${a}-${b}`,
    label: `${name} 任一成立`,
    text: `${name} 任一票有方向就跟随，两票方向相反时放弃（OR）`,
    signals: [name],
    decide: eitherSide(a, b),
  })),
];

/** 反手口径（S1–S4 共用）：无止损无止盈，反向信号即反手 */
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

const STRATEGY_META: Record<
  SentimentStrategyId,
  {
    label: string;
    description: string;
    rules: string[];
    /** 适用市况：range 只在震荡市开仓，trend 只在趋势市开仓 */
    regime: RegimeApplicability;
    exits: string[];
    exitsReverse: string[];
  }
> = {
  S1: {
    label: 'S1 · 撑压回归（触及 + 放量）',
    regime: 'range',
    description:
      '价格下探到强支撑并收回、或上冲强压力后回落，同时成交量放大到 20 根均量 1.5 倍时反向进场，博取区间内的回归。',
    rules: [
      '只取每一侧强度最高的 3 条撑压线，要求线强度 ≥ 65（0–100）',
      '做多：当根最低价 ≤ 支撑价，且收盘价高于支撑价 0.05% 以上，同时当根收阳',
      '做空：当根最高价 ≥ 压力价，且收盘价低于压力价 0.05% 以上，同时当根收阴',
      '成交量：当根成交量 ≥ 1.5×MA20（20 根均量）',
      '同一根同时满足多空时，按强度更高的那条线的方向进场',
      '加过滤后额外要求 ADX(14) < 25（震荡市），趋势市不开仓',
    ],
    exits: [
      '止损：多头 = min(当根最低价, 支撑价) − 0.8×ATR(14)；空头 = max(当根最高价, 压力价) + 0.8×ATR(14)',
      '止盈：多头 = 入场收盘价 + 2.2×ATR(14)；空头 = 入场收盘价 − 2.2×ATR(14)',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因指标转弱或出现反向信号提前离场',
    ],
    exitsReverse: REVERSE_EXITS,
  },
  S2: {
    label: 'S2 · 撑压突破（放量确认）',
    regime: 'trend',
    description:
      '收盘放量突破强压力（或跌破强支撑）且成交量达到 20 根均量 1.8 倍时顺势进场，跟随突破方向。',
    rules: [
      '只取每一侧强度最高的 3 条撑压线，突破方向对应的线强度 ≥ 60（0–100）',
      '做多：上一根收盘价 ≤ 压力价，当根收盘价高于压力价 0.05% 以上，且当根收阳',
      '做空：上一根收盘价 ≥ 支撑价，当根收盘价低于支撑价 0.05% 以上，且当根收阴',
      '成交量：当根成交量 ≥ 1.8×MA20（20 根均量）',
      '同一根只取强度最高的那条被突破线，顺突破方向进场',
      '加过滤后额外要求 ADX(14) ≥ 25（趋势市），震荡市不开仓',
    ],
    exits: [
      '止损：多头 = min(压力价 − 0.8×ATR(14), 入场收盘价 − 1.2×ATR(14))；空头 = max(支撑价 + 0.8×ATR(14), 入场收盘价 + 1.2×ATR(14))',
      '止盈：多头 = 入场收盘价 + 3×ATR(14)；空头 = 入场收盘价 − 3×ATR(14)',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因跌回通道内或出现反向突破提前离场',
    ],
    exitsReverse: REVERSE_EXITS,
  },
  S3: {
    label: 'S3 · 资金费率极值 + 持仓量变化（反向）',
    regime: 'range',
    description:
      '资金费率进入近 30 天极高分位说明多头付费拥挤，且持仓量仍在上升时反向做空；极低分位且持仓量下降时反向做多。',
    rules: [
      '数据：资金费率历史（2025-01-01 起，近期来自 OKX BTC-USDT-SWAP，更早区间由 Binance U 本位 BTCUSDT 永续补齐，均 8 小时结算一次）',
      '分位：每个结算点与之前 90 个结算点（30 天）比较，样本不足 60 个不判断',
      '做空：资金费率 ≥ 近 30 天 90 分位，且持仓量 24 小时变化 ≥ +1.5%（多头仍在加仓）',
      '做多：资金费率 ≤ 近 30 天 10 分位，且持仓量 24 小时变化 ≤ −1.5%（空头仍在加仓）',
      '触发时点：结算时间所在的那根 15m K 线收盘价入场，只用已结算数据',
      '爆仓量没有历史数据，不参与任何判断',
    ],
    exits: [
      '止损：入场价 ∓ 1.5×ATR(14)',
      '止盈：入场价 ± 3×ATR(14)（盈亏比 2:1）',
      '超时：持有满 96 根 15m（24 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
    ],
    exitsReverse: REVERSE_EXITS,
  },
  S4: {
    label: 'S4 · 多空账户比极值（回归）',
    regime: 'range',
    description:
      '多空账户比冲到近 30 日极值说明散户账户一边倒，次日反向进场，博取情绪修复。',
    rules: [
      '数据：OKX 多空账户比日线（多账户数 / 空账户数，接口保留约 180 天）',
      '分位：每个交易日与之前 30 个交易日比较，样本不足 20 天不判断',
      '做空：多空比 ≥ 近 30 日 90 分位（多头账户过度拥挤）',
      '做多：多空比 ≤ 近 30 日 10 分位（空头账户过度拥挤）',
      '触发时点：该交易日结束后的第一根 15m K 线收盘价入场，避免用到未来数据',
      '爆仓量没有历史数据，不参与任何判断',
    ],
    exits: [
      '止损：入场价 ∓ 1.5×ATR(14)',
      '止盈：入场价 ± 3×ATR(14)（盈亏比 2:1）',
      '超时：持有满 96 根 15m（24 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
    ],
    exitsReverse: REVERSE_EXITS,
  },
};

// 四个子策略统一附带市况闸门与市场状态口径说明，与 A–F、KDJ 使用同一段文字
Object.values(STRATEGY_META).forEach((meta) => {
  meta.rules.push(
    meta.regime === 'range'
      ? '市况闸门：只在震荡市开仓，判定为趋势市时当根信号直接作废（偏反转 / 回归类指标）'
      : '市况闸门：只在趋势市开仓，判定为震荡市时当根信号直接作废（偏趋势跟随类指标）',
  );
  meta.rules.push(MARKET_REGIME_RULE);
  // 仓位与手续费口径：固定本金 10 万、每笔名义 1 万、1x、历史成交按新口径重跑
  meta.exits.push(ATR_POSITION_RULE, LEVERAGE_RULE, FEE_RULE, PNL_RULE);
});

interface CandidateSignal {
  side: 'long' | 'short';
  score: number;
  total: number;
  hits: Signal['hits'];
  atr: number;
  stopLoss: number;
  takeProfit: number;
}

interface Candidate {
  signal: CandidateSignal;
  /** 写进成交明细、前端 hover 卡片用的开仓依据 */
  notes: string[];
}

/** 事件类策略（S3/S4）预先算好的触发点 */
interface EventSignal {
  ts: number;
  side: 'long' | 'short';
  notes: string[];
}

/** 每个口径的逐根候选（与 K 线等长），两套离场口径共用同一份信号 */
type CandidateSeries = (Candidate | null)[];

function toSimSignal(candidate: Candidate | null): SimSignal | null {
  if (!candidate) return null;
  return {
    side: candidate.signal.side,
    stopLoss: candidate.signal.stopLoss,
    takeProfit: candidate.signal.takeProfit,
    notes: candidate.notes,
  };
}

@Injectable()
export class SentimentBacktestService {
  private readonly logger = new Logger(SentimentBacktestService.name);
  private readonly cache = new Map<
    number,
    { at: number; barTs: number; result: SentimentBacktestResult }
  >();
  private readonly pending = new Map<string, Promise<SentimentBacktestResult>>();

  constructor(
    private readonly marketService: MarketService,
    private readonly metricsService: OkxMetricsService,
  ) {}

  async run(): Promise<SentimentBacktestResult> {
    // 全站统一窗口：2025-01-01 00:00 起算，每多一天自动追加
    const start = STRATEGY_START_TS;
    // 缓存只在「同一根最新已收盘 K 线」下复用；新 K 线收盘后立即失效重算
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
  ): Promise<SentimentBacktestResult> {
    const started = Date.now();
    const [{ source, candles }, metrics] = await Promise.all([
      this.marketService.getHistorySince('15m', start),
      this.metricsService.get(),
    ]);
    if (candles.length < MIN_INDEX + 50) {
      throw new Error(`历史 K 线不足，只拿到 ${candles.length} 根`);
    }

    const result = this.simulate(start, source.label, candles, metrics);
    this.cache.set(start, { at: Date.now(), barTs: latestBarTs, result });
    this.logger.log(
      `情绪策略回测完成（2025-01-01 起）：${result.days} 天 / ${candles.length} 根 / ` +
        Object.values(result.strategies)
          .map(
            (strategy) =>
              `${strategy.id} ${strategy.variants
                .map(
                  (variant) =>
                    `${variant.key}=ATR ${variant.modes.atr.trades.length} / 反手 ${variant.modes.reverse.trades.length}`,
                )
                .join('/')}`,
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
    metrics: SentimentMetrics,
  ): SentimentBacktestResult {
    const days = windowDays(start, candles[candles.length - 1].timestamp);
    const volumes = candles.map((candle) => candle.volume);
    const atrSeries = atr(candles, ADX_PERIOD);
    const volMa20 = sma(volumes, 20);
    const adxSeries = adx(candles, ADX_PERIOD);
    const regimes = buildRegimes(candles, adxSeries, atrSeries);

    // 每个口径的逐根候选：两套离场口径共用同一份信号，避免统计口径漂移
    const s1Raw: CandidateSeries = new Array(candles.length).fill(null);
    const s1Filtered: CandidateSeries = new Array(candles.length).fill(null);
    const s2Raw: CandidateSeries = new Array(candles.length).fill(null);
    const s2Filtered: CandidateSeries = new Array(candles.length).fill(null);
    const s3: CandidateSeries = new Array(candles.length).fill(null);
    const s4: CandidateSeries = new Array(candles.length).fill(null);

    const s3Events = this.buildFundingEvents(metrics);
    const s4Events = this.buildRatioEvents(metrics);
    const s3Cursor = { index: 0 };
    const s4Cursor = { index: 0 };

    // 综合策略用的逐根投票：S1/S2 当根有效，S3/S4 按事件后续有效期延续
    const votes: ComboVotes = {
      s1: new Int8Array(candles.length),
      s2: new Int8Array(candles.length),
      s3: new Int8Array(candles.length),
      s4: new Int8Array(candles.length),
    };
    let s3Sign: Vote = 0;
    let s4Sign: Vote = 0;
    let s3Until = -1;
    let s4Until = -1;

    let analysis: LevelAnalysis | null = null;
    let analysisAt = -Infinity;

    for (let i = MIN_INDEX; i < candles.length; i += 1) {
      const bar = candles[i];
      const prevTs = candles[i - 1]?.timestamp ?? bar.timestamp - BAR_MS;
      const atrValue = atrSeries[i];
      const averageVolume = volMa20[i];
      const trend = Number.isFinite(adxSeries[i]) && adxSeries[i] >= ADX_TREND;

      // 只在需要判断信号时重算撑压线：定时刷新 + 放量 K 线立即刷新
      const volumeSurge =
        Number.isFinite(averageVolume) &&
        averageVolume > 0 &&
        bar.volume >= averageVolume * 1.3;
      if (!analysis || i - analysisAt >= LEVEL_REFRESH || volumeSurge) {
        // 用 i-1 及之前的数据算线：当根 K 线只负责判断是否触及，不能参与定义自己的撑压线
        analysis = analyzeLevels(candles, i - 1, {
          lookback: LEVEL_LOOKBACK,
          bins: 72,
          swing: 5,
        });
        analysisAt = i;
      }

      let reversion: Candidate | null = null;
      let breakout: Candidate | null = null;
      if (
        analysis &&
        Number.isFinite(atrValue) &&
        atrValue > 0 &&
        Number.isFinite(averageVolume) &&
        averageVolume > 0
      ) {
        reversion = this.evaluateReversion(
          analysis,
          candles,
          i,
          atrValue,
          averageVolume,
        );
        breakout = this.evaluateBreakout(
          analysis,
          candles,
          i,
          atrValue,
          averageVolume,
        );
      }

      // 市况闸门：S1/S3/S4 只在震荡市、S2 只在趋势市发声，不匹配的信号直接作废
      const market = regimes[i]?.label ?? null;
      const s1Gated = market === 'range' ? reversion : null;
      const s2Gated = market === 'trend' ? breakout : null;

      s1Raw[i] = s1Gated;
      s1Filtered[i] = trend ? null : s1Gated;
      s2Raw[i] = s2Gated;
      s2Filtered[i] = trend ? s2Gated : null;

      const fundingEvent = this.pickup(s3Events, s3Cursor, prevTs, bar.timestamp);
      s3[i] =
        market === 'range' && fundingEvent
          ? this.toEventCandidate(fundingEvent, bar, atrValue)
          : null;

      const ratioEvent = this.pickup(s4Events, s4Cursor, prevTs, bar.timestamp);
      s4[i] =
        market === 'range' && ratioEvent
          ? this.toEventCandidate(ratioEvent, bar, atrValue)
          : null;

      // 投票：S1/S2 只看当根有无信号，S3/S4 事件后在有效期内保持方向
      if (s1Gated) votes.s1[i] = s1Gated.signal.side === 'long' ? 1 : -1;
      if (s2Gated) votes.s2[i] = s2Gated.signal.side === 'long' ? 1 : -1;
      if (fundingEvent) {
        s3Sign = fundingEvent.side === 'long' ? 1 : -1;
        s3Until = i + S3_VOTE_BARS;
      }
      if (ratioEvent) {
        s4Sign = ratioEvent.side === 'long' ? 1 : -1;
        s4Until = i + S4_VOTE_BARS;
      }
      // S3/S4 属于震荡市信号，趋势市里即使票还在有效期内也不参与投票
      if (market === 'range') {
        if (i <= s3Until) votes.s3[i] = s3Sign;
        if (i <= s4Until) votes.s4[i] = s4Sign;
      }
    }

    const combo = this.runCombo(candles, atrSeries, regimes, votes, metrics.funding);

    return {
      days,
      timeframe: '15m',
      source,
      bars: candles.length,
      from: candles[0].timestamp,
      to: candles[candles.length - 1].timestamp,
      barTs: candles[candles.length - 1].timestamp,
      generatedAt: Date.now(),
      modes: MODE_META,
      regimeNote: MARKET_REGIME_RULE,
      regimeOverfitNote: MARKET_REGIME_OVERFIT_NOTE,
      levels: analyzeLevels(candles, candles.length - 1, {
        lookback: LEVEL_LOOKBACK,
      }),
      strategies: {
        S1: this.toStrategy('S1', candles, atrSeries, regimes, metrics.funding, [
          { key: 'raw', label: '加过滤前', note: '不限制市场状态', candidates: s1Raw, maxBars: MAX_BARS },
          {
            key: 'filtered',
            label: '加过滤后',
            note: `ADX(14) < ${ADX_TREND}（震荡）才开仓`,
            candidates: s1Filtered,
            maxBars: MAX_BARS,
          },
        ]),
        S2: this.toStrategy('S2', candles, atrSeries, regimes, metrics.funding, [
          { key: 'raw', label: '加过滤前', note: '不限制市场状态', candidates: s2Raw, maxBars: MAX_BARS },
          {
            key: 'filtered',
            label: '加过滤后',
            note: `ADX(14) ≥ ${ADX_TREND}（趋势）才开仓`,
            candidates: s2Filtered,
            maxBars: MAX_BARS,
          },
        ]),
        S3: this.toStrategy(
          'S3',
          candles,
          atrSeries,
          regimes,
          metrics.funding,
          [
            {
              key: 'single',
              label: '唯一口径',
              note: '分位 + 持仓量确认',
              candidates: s3,
              maxBars: EVENT_MAX_BARS,
            },
          ],
          this.fundingCoverage(metrics),
        ),
        S4: this.toStrategy(
          'S4',
          candles,
          atrSeries,
          regimes,
          metrics.funding,
          [
            {
              key: 'single',
              label: '唯一口径',
              note: '分位极值回归',
              candidates: s4,
              maxBars: EVENT_MAX_BARS,
            },
          ],
          this.ratioCoverage(metrics),
        ),
      },
      combo,
      sources: this.toSources(metrics),
      degraded: metrics.degraded,
    };
  }

  /**
   * 综合策略：把 S1–S4 的逐根投票按候选规则组合，整段连续回测，
   * 不再切训练/验证；排名与结论都看全周期。
   */
  private runCombo(
    candles: Candle[],
    atrSeries: number[],
    regimes: (RegimeEvidence | null)[],
    votes: ComboVotes,
    funding: FundingRatePoint[],
  ): ComboResult {
    const start = MIN_INDEX;

    const candidates = COMBO_RULES.map((rule) =>
      this.runComboRule(rule, candles, atrSeries, regimes, votes, funding, start),
    );

    const best: Record<ExitMode, string | null> = { atr: null, reverse: null };
    const usable: Record<ExitMode, boolean> = { atr: false, reverse: false };
    const note: Record<ExitMode, string> = { atr: '', reverse: '' };

    (['atr', 'reverse'] as ExitMode[]).forEach((mode) => {
      const eligible = candidates.filter(
        (candidate) => candidate.modes[mode].stats.count >= COMBO_MIN_TRADES,
      );
      const ranked = [...eligible].sort(
        (a, b) => b.modes[mode].stats.netPnl - a.modes[mode].stats.netPnl,
      );
      best[mode] = ranked.length ? ranked[0].id : null;
      usable[mode] = candidates.some((candidate) => candidate.modes[mode].stats.netPnl > 0);
      note[mode] = usable[mode]
        ? '全周期单段：以上候选按当前口径的全周期净盈亏排名，没有做样本外验证，排名靠前不代表未来有效。'
        : '全周期单段：所有候选在当前口径下都是负收益，没有可用的综合策略。';
    });

    const span = Math.max(1, candles.length - start);
    const count = (series: Int8Array) => {
      let total = 0;
      for (let i = start; i < candles.length; i += 1) {
        if (series[i] !== 0) total += 1;
      }
      return total / span;
    };

    return {
      params: {
        stopAtr: COMBO_STOP_ATR,
        takeAtr: COMBO_TAKE_ATR,
        maxBars: COMBO_MAX_BARS,
        minTrades: COMBO_MIN_TRADES,
        s3VoteBars: S3_VOTE_BARS,
        s4VoteBars: S4_VOTE_BARS,
      },
      window: {
        from: candles[start].timestamp,
        to: candles[candles.length - 1].timestamp,
        bars: candles.length - start,
      },
      voteShare: {
        s1: count(votes.s1),
        s2: count(votes.s2),
        s3: count(votes.s3),
        s4: count(votes.s4),
      },
      candidates,
      best,
      usable,
      note,
    };
  }

  private runComboRule(
    rule: ComboRule,
    candles: Candle[],
    atrSeries: number[],
    regimes: (RegimeEvidence | null)[],
    votes: ComboVotes,
    funding: FundingRatePoint[],
    start: number,
  ): ComboCandidate {
    const candidates: CandidateSeries = new Array(candles.length).fill(null);
    for (let i = start; i < candles.length; i += 1) {
      const atrValue = atrSeries[i];
      const side: Vote =
        Number.isFinite(atrValue) && atrValue > 0 ? rule.decide(votes, i) : 0;
      if (side === 0) continue;
      candidates[i] = this.toComboCandidate(
        rule,
        side === 1 ? 'long' : 'short',
        candles[i],
        atrValue,
      );
    }

    return {
      id: rule.id,
      label: rule.label,
      rule: rule.text,
      signals: rule.signals,
      modes: {
        atr: runSimulation({
          idPrefix: `combo-${rule.id}-atr`,
          candles,
          startIndex: start,
          mode: 'atr',
          regimes,
          atr: atrSeries,
          maxBars: COMBO_MAX_BARS,
          stopAtr: COMBO_STOP_ATR,
          takeAtr: COMBO_TAKE_ATR,
          signalAt: (index) => toSimSignal(candidates[index]),
        }),
        reverse: runSimulation({
          idPrefix: `combo-${rule.id}-reverse`,
          candles,
          startIndex: start,
          mode: 'reverse',
          regimes,
          atr: atrSeries,
          funding,
          signalAt: (index) => toSimSignal(candidates[index]),
        }),
      },
    };
  }

  private toComboCandidate(
    rule: ComboRule,
    side: 'long' | 'short',
    bar: Candle,
    atrValue: number,
  ): Candidate {
    const entry = bar.close;
    const stopLoss =
      side === 'long'
        ? entry - atrValue * COMBO_STOP_ATR
        : entry + atrValue * COMBO_STOP_ATR;
    const takeProfit =
      side === 'long'
        ? entry + atrValue * COMBO_TAKE_ATR
        : entry - atrValue * COMBO_TAKE_ATR;

    return {
      signal: {
        side,
        score: 1,
        total: 1,
        hits: [
          {
            key: `combo-${rule.id}`,
            label: `${rule.label} → ${side === 'long' ? '做多' : '做空'}`,
            family: '量能',
          },
        ],
        atr: atrValue,
        stopLoss,
        takeProfit,
      },
      notes: [
        `${rule.text}`,
        `止损 ${COMBO_STOP_ATR} ATR / 止盈 ${COMBO_TAKE_ATR} ATR / 超时 ${COMBO_MAX_BARS} 根`,
      ],
    };
  }

  /** 取出落在 (上一根, 当根] 之间的事件，防止同一事件重复开仓 */
  private pickup(
    events: EventSignal[],
    cursor: { index: number },
    prevTs: number,
    barTs: number,
  ): EventSignal | null {
    let picked: EventSignal | null = null;
    while (cursor.index < events.length && events[cursor.index].ts <= barTs) {
      const event = events[cursor.index];
      cursor.index += 1;
      // 时间早于当根的事件说明回测起点之前的信号，直接丢弃
      if (event.ts > prevTs) picked = event;
    }
    return picked;
  }

  private toEventCandidate(
    event: EventSignal,
    bar: Candle,
    atrValue: number,
  ): Candidate | null {
    if (!Number.isFinite(atrValue) || atrValue <= 0) return null;
    const entry = bar.close;
    const stopLoss =
      event.side === 'long'
        ? entry - atrValue * EVENT_STOP_ATR
        : entry + atrValue * EVENT_STOP_ATR;
    const takeProfit =
      event.side === 'long'
        ? entry + atrValue * EVENT_TAKE_ATR
        : entry - atrValue * EVENT_TAKE_ATR;
    if (event.side === 'long' ? !(stopLoss < entry && takeProfit > entry) : !(stopLoss > entry && takeProfit < entry)) {
      return null;
    }
    return {
      signal: {
        side: event.side,
        score: 80,
        total: 100,
        hits: event.notes.map((label, index) => ({
          key: `sentiment-event-${index}`,
          label,
          family: '量能' as const,
        })),
        atr: atrValue,
        stopLoss,
        takeProfit,
      },
      notes: [
        ...event.notes,
        `反向${event.side === 'long' ? '做多' : '做空'}，止损 ${EVENT_STOP_ATR} ATR / 止盈 ${EVENT_TAKE_ATR} ATR / 超时 ${EVENT_MAX_BARS} 根`,
      ],
    };
  }

  /** 资金费率极值 + 持仓量 24h 变化 → 反向 */
  private buildFundingEvents(metrics: SentimentMetrics): EventSignal[] {
    const { funding, openInterest } = metrics;
    if (funding.length <= FUNDING_MIN_SAMPLES) return [];

    const events: EventSignal[] = [];
    for (let i = FUNDING_MIN_SAMPLES; i < funding.length; i += 1) {
      const point = funding[i];
      const window = funding
        .slice(Math.max(0, i - FUNDING_WINDOW), i)
        .map((item) => item.rate);
      if (window.length < FUNDING_MIN_SAMPLES) continue;

      const percentile = percentileRank(window, point.rate) * 100;
      const extremeHigh = percentile >= 90;
      const extremeLow = percentile <= 10;
      if (!extremeHigh && !extremeLow) continue;

      const oiChange = this.openInterestChange(openInterest, point.ts);
      if (oiChange === null) continue;
      // 多头拥挤要看到持仓量继续上升，空头拥挤要看到持仓量下降
      if (extremeHigh && oiChange < OI_CONFIRM_PCT) continue;
      if (extremeLow && oiChange > -OI_CONFIRM_PCT) continue;

      const side: 'long' | 'short' = extremeHigh ? 'short' : 'long';
      events.push({
        ts: point.ts,
        side,
        notes: [
          `资金费率 ${(point.rate * 100).toFixed(4)}%（近 30 天 ${percentile.toFixed(0)} 分位，${extremeHigh ? '≥90 分位，多头拥挤' : '≤10 分位，空头拥挤'}）`,
          `持仓量 24h 变化 ${oiChange >= 0 ? '+' : ''}${oiChange.toFixed(2)}%（${extremeHigh ? '≥ +1.5%，多头仍在加仓' : '≤ −1.5%，空头仍在加仓'}）`,
        ],
      });
    }
    return events;
  }

  /** 多空账户比极值 → 次日反向 */
  private buildRatioEvents(metrics: SentimentMetrics): EventSignal[] {
    const { longShort } = metrics;
    if (longShort.length <= RATIO_MIN_SAMPLES) return [];

    const events: EventSignal[] = [];
    for (let i = RATIO_MIN_SAMPLES; i < longShort.length; i += 1) {
      const point = longShort[i];
      const window = longShort
        .slice(Math.max(0, i - RATIO_WINDOW), i)
        .map((item) => item.ratio);
      if (window.length < RATIO_MIN_SAMPLES) continue;

      const percentile = percentileRank(window, point.ratio) * 100;
      const extremeHigh = percentile >= 90;
      const extremeLow = percentile <= 10;
      if (!extremeHigh && !extremeLow) continue;

      events.push({
        ts: point.ts + DAY_MS,
        side: extremeHigh ? 'short' : 'long',
        notes: [
          `多空账户比 ${point.ratio.toFixed(2)}（近 30 日 ${percentile.toFixed(0)} 分位，${extremeHigh ? '≥90 分位，多头账户拥挤' : '≤10 分位，空头账户拥挤'}）`,
          `信号来自 ${new Date(point.ts).toISOString().slice(0, 10)} 的日线，次日开盘后入场`,
        ],
      });
    }
    return events;
  }

  /** 最近一个不晚于 ts 的日线持仓量，相对前一天的变化（%） */
  private openInterestChange(
    series: { ts: number; oiUsd: number }[],
    ts: number,
  ): number | null {
    let index = -1;
    for (let i = series.length - 1; i >= 0; i -= 1) {
      if (series[i].ts <= ts) {
        index = i;
        break;
      }
    }
    if (index < 1) return null;
    const previous = series[index - 1].oiUsd;
    if (!(previous > 0)) return null;
    return ((series[index].oiUsd - previous) / previous) * 100;
  }

  /** 触及强撑压 + 放量 + 反包，做区间回归 */
  private evaluateReversion(
    analysis: LevelAnalysis,
    candles: Candle[],
    index: number,
    atrValue: number,
    averageVolume: number,
  ): Candidate | null {
    const bar = candles[index];
    if (!(bar.volume >= averageVolume * 1.5)) return null;

    // 只看每一侧最强的 3 条线，避免把贴近现价的弱线当成「强撑压」
    const topSupports = analysis.levels
      .filter((level) => level.kind === 'support')
      .sort((a, b) => b.strength - a.strength)
      .slice(0, 3);
    const topResistances = analysis.levels
      .filter((level) => level.kind === 'resistance')
      .sort((a, b) => b.strength - a.strength)
      .slice(0, 3);

    const supports = topSupports.filter(
      (level) =>
        level.strength >= 65 &&
        bar.low <= level.price &&
        bar.close > level.price * 1.0005,
    );
    const resistances = topResistances.filter(
      (level) =>
        level.strength >= 65 &&
        bar.high >= level.price &&
        bar.close < level.price * 0.9995,
    );

    const options: { side: 'long' | 'short'; level: PriceLevel }[] = [];
    if (supports[0] && bar.close > bar.open) {
      options.push({ side: 'long', level: supports[0] });
    }
    if (resistances[0] && bar.close < bar.open) {
      options.push({ side: 'short', level: resistances[0] });
    }
    if (!options.length) return null;

    options.sort((a, b) => b.level.strength - a.level.strength);
    const { side, level } = options[0];
    const volumeRatio = bar.volume / averageVolume;

    if (side === 'long') {
      const stopLoss = Math.min(bar.low, level.price) - atrValue * 0.8;
      const takeProfit = bar.close + atrValue * 2.2;
      if (!(stopLoss < bar.close && takeProfit > bar.close)) return null;
      return {
        signal: {
          side,
          score: level.strength,
          total: 100,
          hits: [
            { key: 'sr-touch', label: `触及支撑 ${level.price}`, family: '量能' },
            { key: 'volume', label: '成交量 ≥ 1.5×MA20', family: '量能' },
          ],
          atr: atrValue,
          stopLoss,
          takeProfit,
        },
        notes: [
          `触及强支撑 ${level.price.toFixed(1)}（强度 ${level.strength}）`,
          `收回支撑上方，当根收阳（收 ${bar.close.toFixed(1)}）`,
          `成交量 ${volumeRatio.toFixed(2)}×MA20（≥1.5）`,
        ],
      };
    }

    const stopLoss = Math.max(bar.high, level.price) + atrValue * 0.8;
    const takeProfit = bar.close - atrValue * 2.2;
    if (!(stopLoss > bar.close && takeProfit < bar.close)) return null;
    return {
      signal: {
        side,
        score: level.strength,
        total: 100,
        hits: [
          { key: 'sr-touch', label: `触及压力 ${level.price}`, family: '量能' },
          { key: 'volume', label: '成交量 ≥ 1.5×MA20', family: '量能' },
        ],
        atr: atrValue,
        stopLoss,
        takeProfit,
      },
      notes: [
        `触及强压力 ${level.price.toFixed(1)}（强度 ${level.strength}）`,
        `压回压力下方，当根收阴（收 ${bar.close.toFixed(1)}）`,
        `成交量 ${volumeRatio.toFixed(2)}×MA20（≥1.5）`,
      ],
    };
  }

  /** 放量突破强撑压线，顺突破方向进场 */
  private evaluateBreakout(
    analysis: LevelAnalysis,
    candles: Candle[],
    index: number,
    atrValue: number,
    averageVolume: number,
  ): Candidate | null {
    const bar = candles[index];
    const prev = candles[index - 1];
    if (!prev) return null;
    if (!(bar.volume >= averageVolume * 1.8)) return null;

    const topResistances = analysis.levels
      .filter((item) => item.kind === 'resistance')
      .sort((a, b) => b.strength - a.strength)
      .slice(0, 3);
    const topSupports = analysis.levels
      .filter((item) => item.kind === 'support')
      .sort((a, b) => b.strength - a.strength)
      .slice(0, 3);
    const volumeRatio = bar.volume / averageVolume;

    if (bar.close > bar.open) {
      const level = topResistances.find(
        (item) =>
          item.strength >= 60 &&
          prev.close <= item.price &&
          bar.close > item.price * 1.0005,
      );
      if (level) {
        const stopLoss = Math.min(
          level.price - atrValue * 0.8,
          bar.close - atrValue * 1.2,
        );
        const takeProfit = bar.close + atrValue * 3;
        if (stopLoss < bar.close && takeProfit > bar.close) {
          return {
            signal: {
              side: 'long',
              score: level.strength,
              total: 100,
              hits: [
                { key: 'breakout', label: `放量突破压力 ${level.price}`, family: '趋势' },
                { key: 'volume', label: '成交量 ≥ 1.8×MA20', family: '量能' },
              ],
              atr: atrValue,
              stopLoss,
              takeProfit,
            },
            notes: [
              `放量突破强压力 ${level.price.toFixed(1)}（强度 ${level.strength}）`,
              `上一根收 ${prev.close.toFixed(1)} ≤ 压力价，当根收 ${bar.close.toFixed(1)} 站上`,
              `成交量 ${volumeRatio.toFixed(2)}×MA20（≥1.8）`,
            ],
          };
        }
      }
    }

    if (bar.close < bar.open) {
      const level = topSupports.find(
        (item) =>
          item.strength >= 60 &&
          prev.close >= item.price &&
          bar.close < item.price * 0.9995,
      );
      if (level) {
        const stopLoss = Math.max(
          level.price + atrValue * 0.8,
          bar.close + atrValue * 1.2,
        );
        const takeProfit = bar.close - atrValue * 3;
        if (stopLoss > bar.close && takeProfit < bar.close) {
          return {
            signal: {
              side: 'short',
              score: level.strength,
              total: 100,
              hits: [
                { key: 'breakout', label: `放量跌破支撑 ${level.price}`, family: '趋势' },
                { key: 'volume', label: '成交量 ≥ 1.8×MA20', family: '量能' },
              ],
              atr: atrValue,
              stopLoss,
              takeProfit,
            },
            notes: [
              `放量跌破强支撑 ${level.price.toFixed(1)}（强度 ${level.strength}）`,
              `上一根收 ${prev.close.toFixed(1)} ≥ 支撑价，当根收 ${bar.close.toFixed(1)} 跌破`,
              `成交量 ${volumeRatio.toFixed(2)}×MA20（≥1.8）`,
            ],
          };
        }
      }
    }

    return null;
  }

  private toStrategy(
    id: SentimentStrategyId,
    candles: Candle[],
    atrSeries: number[],
    regimes: (RegimeEvidence | null)[],
    funding: FundingRatePoint[],
    variants: {
      key: SentimentVariantKey;
      label: string;
      note: string;
      candidates: CandidateSeries;
      maxBars: number;
    }[],
    coverage: SentimentCoverage | null = null,
  ): SentimentStrategyResult {
    const meta = STRATEGY_META[id];
    return {
      id,
      label: meta.label,
      description: meta.description,
      rules: meta.rules,
      regime: meta.regime,
      exits: meta.exits,
      exitsReverse: meta.exitsReverse,
      coverage,
      variants: variants.map((variant) => {
        const run = (mode: ExitMode) =>
          runSimulation({
            idPrefix: `${id.toLowerCase()}-${variant.key}-${mode}`,
            candles,
            startIndex: MIN_INDEX,
            mode,
            regimes,
            atr: atrSeries,
            maxBars: variant.maxBars,
            stopAtr: EVENT_STOP_ATR,
            takeAtr: EVENT_TAKE_ATR,
            funding,
            signalAt: (index) => toSimSignal(variant.candidates[index]),
          });
        return {
          key: variant.key,
          label: variant.label,
          note: variant.note,
          modes: { atr: run('atr'), reverse: run('reverse') },
        };
      }),
    };
  }

  private fundingCoverage(metrics: SentimentMetrics): SentimentCoverage {
    const { funding, fundingSegments } = metrics;
    if (!funding.length) {
      return {
        from: null,
        to: null,
        points: 0,
        interval: '8h',
        note: '资金费率历史不可用',
      };
    }
    // 前 60 个结算点用于建立分位样本，实际可开仓区间从第 61 个开始
    const usable = funding[Math.min(FUNDING_MIN_SAMPLES, funding.length - 1)];
    const sourceNote = fundingSegments.length
      ? `，由 ${fundingSegments
          .map((segment) => `${segment.source} ${segment.points} 点`)
          .join(' + ')} 拼接`
      : '';
    return {
      from: usable.ts,
      to: funding[funding.length - 1].ts,
      points: funding.length,
      interval: '8h',
      note: `资金费率历史共 ${funding.length} 个结算点（${Math.round(
        ((funding[funding.length - 1].ts - funding[0].ts) / DAY_MS) * 10,
      ) / 10} 天）${sourceNote}，前 ${FUNDING_MIN_SAMPLES} 个点用于建立分位样本`,
    };
  }

  private ratioCoverage(metrics: SentimentMetrics): SentimentCoverage {
    const { longShort } = metrics;
    if (!longShort.length) {
      return {
        from: null,
        to: null,
        points: 0,
        interval: '1d',
        note: '多空比日线不可用',
      };
    }
    const usable = longShort[Math.min(RATIO_MIN_SAMPLES, longShort.length - 1)];
    return {
      from: usable.ts + DAY_MS,
      to: longShort[longShort.length - 1].ts + DAY_MS,
      points: longShort.length,
      interval: '1d',
      note: `OKX 只返回最近 ${longShort.length} 个交易日，前 ${RATIO_MIN_SAMPLES} 个点用于建立分位样本`,
    };
  }

  private toSources(metrics: SentimentMetrics): SentimentSourceCoverage[] {
    const span = (list: { ts: number }[]) => ({
      from: list.length ? list[0].ts : null,
      to: list.length ? list[list.length - 1].ts : null,
      points: list.length,
    });
    return [
      {
        key: 'funding',
        label: '资金费率历史',
        ...span(metrics.funding),
        interval: '8h',
        note: 'Binance U 本位 BTCUSDT 永续补齐 2025-01-01 至 OKX 起点，OKX /public/funding-rate-history 覆盖近约 3 个月，两段均 8 小时结算',
      },
      {
        key: 'openInterest',
        label: '持仓量日线',
        ...span(metrics.openInterest),
        interval: '1d',
        note: 'OKX rubik open-interest-volume，只返回最近 180 天',
      },
      {
        key: 'longShort',
        label: '多空账户比日线',
        ...span(metrics.longShort),
        interval: '1d',
        note: 'OKX rubik long-short-account-ratio，只返回最近 180 天',
      },
    ];
  }
}

/** 小于 value 的样本占比，0–1 */
function percentileRank(values: number[], value: number): number {
  if (!values.length) return Number.NaN;
  let below = 0;
  for (const item of values) {
    if (item < value) below += 1;
  }
  return below / values.length;
}
