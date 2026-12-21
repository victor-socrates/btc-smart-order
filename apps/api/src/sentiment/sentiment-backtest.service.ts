import { Injectable, Logger } from '@nestjs/common';
import { MarketService } from '../market/market.service';
import type { Candle } from '../market/types';
import { adx, atr, sma } from '../signals/indicators';
import { PaperService } from '../signals/paper.service';
import type { PaperStats, Signal, StrategyId } from '../signals/types';
import { analyzeLevels, type LevelAnalysis, type PriceLevel } from './levels';
import { OkxMetricsService, type SentimentMetrics } from './okx-metrics.service';

export type SentimentStrategyId = 'S1' | 'S2' | 'S3' | 'S4';

export interface SentimentTrade {
  id: string;
  side: 'long' | 'short';
  entryTs: number;
  entryPrice: number;
  exitTs: number;
  exitPrice: number;
  pnl: number;
  pnlPct: number;
  reason: 'tp' | 'sl' | 'timeout';
  barsHeld: number;
  /** 开仓依据（含当时的具体数值），前端标记的 hover 卡片直接用 */
  entryNotes: string[];
}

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
  stats: PaperStats;
  balance: number;
  trades: SentimentTrade[];
  equity: SentimentEquityPoint[];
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
  exits: string[];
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
  generatedAt: number;
  levels: LevelAnalysis | null;
  strategies: Record<SentimentStrategyId, SentimentStrategyResult>;
  /** 综合策略：S1–S4 投票组合的组合搜索结果 */
  combo: ComboResult;
  sources: SentimentSourceCoverage[];
  degraded: string[];
}

/** 15m 一天 96 根 */
const BARS_PER_DAY = 96;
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
/** 前 70% 选规则、后 30% 验证 */
const COMBO_TRAIN_RATIO = 0.7;

type Vote = -1 | 0 | 1;

interface ComboVotes {
  s1: Int8Array;
  s2: Int8Array;
  s3: Int8Array;
  s4: Int8Array;
}

export interface ComboSegmentStats {
  from: number | null;
  to: number | null;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number;
  netPnl: number;
  balance: number;
  maxDrawdown: number;
}

export interface ComboCandidate {
  id: string;
  label: string;
  /** 规则的文字描述，直接展示在页面上 */
  rule: string;
  /** 用到的子信号，例如 S1、S2 */
  signals: string[];
  /** 训练段是否够 30 笔，不够不参与排名 */
  eligible: boolean;
  train: ComboSegmentStats;
  validate: ComboSegmentStats;
  /** 训练段好看但验证段亏钱 */
  overfitRisk: boolean;
}

export interface ComboResult {
  params: {
    stopAtr: number;
    takeAtr: number;
    maxBars: number;
    trainRatio: number;
    minTrades: number;
    s3VoteBars: number;
    s4VoteBars: number;
  };
  segments: {
    train: { from: number; to: number; bars: number };
    validate: { from: number; to: number; bars: number };
  };
  /** 各子信号非零投票的占比，用来判断某个信号是否几乎不发声 */
  voteShare: Record<'s1' | 's2' | 's3' | 's4', number>;
  candidates: ComboCandidate[];
  /** 训练段最优且合格的候选；没有合格候选时为 null */
  bestId: string | null;
  /** 验证段是否至少有一个候选赚钱 */
  usable: boolean;
  note: string;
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

const STRATEGY_META: Record<
  SentimentStrategyId,
  { label: string; description: string; rules: string[]; exits: string[] }
> = {
  S1: {
    label: 'S1 · 撑压回归（触及 + 放量）',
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
  },
  S2: {
    label: 'S2 · 撑压突破（放量确认）',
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
  },
  S3: {
    label: 'S3 · 资金费率极值 + 持仓量变化（反向）',
    description:
      '资金费率进入近 30 天极高分位说明多头付费拥挤，且持仓量仍在上升时反向做空；极低分位且持仓量下降时反向做多。',
    rules: [
      '数据：OKX 资金费率历史（BTC-USDT-SWAP，8 小时结算一次，接口只保留约 97 天）',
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
  },
  S4: {
    label: 'S4 · 多空账户比极值（回归）',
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
  },
};

/** 复用 PaperService 的纸面账户槽位：情绪策略统一挂在 A 槽，只取统计与成交 */
const PAPER_SLOT: StrategyId = 'A';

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

/**
 * 单个策略口径的回放器：负责把候选条件转成 Signal 交给 PaperService，
 * 并按开仓时间记录依据文案（PaperService 只保留成交，不保留信号）。
 */
class Runner {
  readonly paper = new PaperService();
  private readonly notes = new Map<number, string[]>();

  constructor(private readonly maxBars: number) {}

  step(bar: Candle, candidate: Candidate | null): void {
    let signal: Signal | null = null;
    if (candidate) {
      const { signal: body, notes } = candidate;
      signal = {
        id: `sentiment-${bar.timestamp}`,
        strategy: PAPER_SLOT,
        side: body.side,
        barTs: bar.timestamp,
        price: bar.close,
        score: body.score,
        total: body.total,
        hits: body.hits,
        atr: Number(body.atr.toFixed(2)),
        stopLoss: Number(body.stopLoss.toFixed(1)),
        takeProfit: Number(body.takeProfit.toFixed(1)),
        createdAt: Date.now(),
        historical: true,
      };
      this.notes.set(bar.timestamp, notes);
    }
    this.paper.onBar(PAPER_SLOT, bar, signal, this.maxBars);
  }

  result(): { stats: PaperStats; balance: number; trades: SentimentTrade[] } {
    const state = this.paper.getState(PAPER_SLOT);
    return {
      stats: state.stats,
      balance: state.balance,
      trades: state.trades.map((trade) => ({
        id: trade.id,
        side: trade.side,
        entryTs: trade.entryTs,
        entryPrice: trade.entryPrice,
        exitTs: trade.exitTs,
        exitPrice: trade.exitPrice,
        pnl: trade.pnl,
        pnlPct: trade.pnlPct,
        reason: trade.reason,
        barsHeld: trade.barsHeld,
        entryNotes: this.notes.get(trade.entryTs) ?? [],
      })),
    };
  }
}

@Injectable()
export class SentimentBacktestService {
  private readonly logger = new Logger(SentimentBacktestService.name);
  private readonly cache = new Map<
    number,
    { at: number; result: SentimentBacktestResult }
  >();

  constructor(
    private readonly marketService: MarketService,
    private readonly metricsService: OkxMetricsService,
  ) {}

  async run(days: number): Promise<SentimentBacktestResult> {
    const cached = this.cache.get(days);
    if (cached && Date.now() - cached.at < CACHE_TTL) return cached.result;

    const started = Date.now();
    const [{ source, candles }, metrics] = await Promise.all([
      this.marketService.getHistory('15m', days * BARS_PER_DAY),
      this.metricsService.get(),
    ]);
    if (candles.length < MIN_INDEX + 50) {
      throw new Error(`历史 K 线不足，只拿到 ${candles.length} 根`);
    }

    const result = this.simulate(days, source.label, candles, metrics);
    this.cache.set(days, { at: Date.now(), result });
    this.logger.log(
      `情绪策略回测完成：${days} 天 / ${candles.length} 根 / ` +
        Object.values(result.strategies)
          .map(
            (strategy) =>
              `${strategy.id} ${strategy.variants
                .map((variant) => `${variant.key}=${variant.trades.length}`)
                .join('/')}`,
          )
          .join(' · ') +
        `，耗时 ${Date.now() - started} ms`,
    );
    return result;
  }

  private simulate(
    days: number,
    source: string,
    candles: Candle[],
    metrics: SentimentMetrics,
  ): SentimentBacktestResult {
    const volumes = candles.map((candle) => candle.volume);
    const atrSeries = atr(candles, ADX_PERIOD);
    const volMa20 = sma(volumes, 20);
    const adxSeries = adx(candles, ADX_PERIOD);

    const s1Raw = new Runner(MAX_BARS);
    const s1Filtered = new Runner(MAX_BARS);
    const s2Raw = new Runner(MAX_BARS);
    const s2Filtered = new Runner(MAX_BARS);
    const s3 = new Runner(EVENT_MAX_BARS);
    const s4 = new Runner(EVENT_MAX_BARS);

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

      s1Raw.step(bar, reversion);
      s1Filtered.step(bar, trend ? null : reversion);
      s2Raw.step(bar, breakout);
      s2Filtered.step(bar, trend ? breakout : null);

      const fundingEvent = this.pickup(s3Events, s3Cursor, prevTs, bar.timestamp);
      s3.step(
        bar,
        fundingEvent ? this.toEventCandidate(fundingEvent, bar, atrValue) : null,
      );

      const ratioEvent = this.pickup(s4Events, s4Cursor, prevTs, bar.timestamp);
      s4.step(
        bar,
        ratioEvent ? this.toEventCandidate(ratioEvent, bar, atrValue) : null,
      );

      // 投票：S1/S2 只看当根有无信号，S3/S4 事件后在有效期内保持方向
      if (reversion) votes.s1[i] = reversion.signal.side === 'long' ? 1 : -1;
      if (breakout) votes.s2[i] = breakout.signal.side === 'long' ? 1 : -1;
      if (fundingEvent) {
        s3Sign = fundingEvent.side === 'long' ? 1 : -1;
        s3Until = i + S3_VOTE_BARS;
      }
      if (ratioEvent) {
        s4Sign = ratioEvent.side === 'long' ? 1 : -1;
        s4Until = i + S4_VOTE_BARS;
      }
      if (i <= s3Until) votes.s3[i] = s3Sign;
      if (i <= s4Until) votes.s4[i] = s4Sign;
    }

    const combo = this.runCombo(candles, atrSeries, votes);

    const baseTs = candles[MIN_INDEX]?.timestamp ?? candles[0].timestamp;

    return {
      days,
      timeframe: '15m',
      source,
      bars: candles.length,
      from: candles[0].timestamp,
      to: candles[candles.length - 1].timestamp,
      generatedAt: Date.now(),
      levels: analyzeLevels(candles, candles.length - 1, {
        lookback: LEVEL_LOOKBACK,
      }),
      strategies: {
        S1: this.toStrategy('S1', baseTs, [
          { key: 'raw', label: '加过滤前', note: '不限制市场状态', runner: s1Raw },
          {
            key: 'filtered',
            label: '加过滤后',
            note: `ADX(14) < ${ADX_TREND}（震荡）才开仓`,
            runner: s1Filtered,
          },
        ]),
        S2: this.toStrategy('S2', baseTs, [
          { key: 'raw', label: '加过滤前', note: '不限制市场状态', runner: s2Raw },
          {
            key: 'filtered',
            label: '加过滤后',
            note: `ADX(14) ≥ ${ADX_TREND}（趋势）才开仓`,
            runner: s2Filtered,
          },
        ]),
        S3: this.toStrategy(
          'S3',
          baseTs,
          [{ key: 'single', label: '唯一口径', note: '分位 + 持仓量确认', runner: s3 }],
          this.fundingCoverage(metrics),
        ),
        S4: this.toStrategy(
          'S4',
          baseTs,
          [{ key: 'single', label: '唯一口径', note: '分位极值回归', runner: s4 }],
          this.ratioCoverage(metrics),
        ),
      },
      combo,
      sources: this.toSources(metrics),
      degraded: metrics.degraded,
    };
  }

  /**
   * 综合策略：把 S1–S4 的逐根投票按候选规则组合，
   * 前 70% 选规则、后 30% 验证，两段成绩都返回。
   */
  private runCombo(
    candles: Candle[],
    atrSeries: number[],
    votes: ComboVotes,
  ): ComboResult {
    const start = MIN_INDEX;
    const splitIndex = Math.max(
      start + 1,
      Math.floor(start + (candles.length - start) * COMBO_TRAIN_RATIO),
    );
    const splitTs = candles[Math.min(splitIndex, candles.length - 1)].timestamp;

    const candidates = COMBO_RULES.map((rule) =>
      this.runComboRule(rule, candles, atrSeries, votes, start, splitTs),
    );

    const eligible = candidates.filter((candidate) => candidate.eligible);
    const ranked = [...eligible].sort((a, b) => b.train.netPnl - a.train.netPnl);
    const bestId = ranked.length ? ranked[0].id : null;
    const usable = candidates.some((candidate) => candidate.validate.netPnl > 0);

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
        trainRatio: COMBO_TRAIN_RATIO,
        minTrades: COMBO_MIN_TRADES,
        s3VoteBars: S3_VOTE_BARS,
        s4VoteBars: S4_VOTE_BARS,
      },
      segments: {
        train: {
          from: candles[start].timestamp,
          to: splitTs - BAR_MS,
          bars: splitIndex - start,
        },
        validate: {
          from: splitTs,
          to: candles[candles.length - 1].timestamp,
          bars: candles.length - splitIndex,
        },
      },
      voteShare: {
        s1: count(votes.s1),
        s2: count(votes.s2),
        s3: count(votes.s3),
        s4: count(votes.s4),
      },
      candidates,
      bestId,
      usable,
      note: usable
        ? '验证段至少有一个候选赚钱；结论以验证段为准，训练段只用于挑选规则。'
        : '所有候选在验证段都是负收益，没有可用的综合策略；训练段最好成绩不能当作结论。',
    };
  }

  private runComboRule(
    rule: ComboRule,
    candles: Candle[],
    atrSeries: number[],
    votes: ComboVotes,
    start: number,
    splitTs: number,
  ): ComboCandidate {
    const runner = new Runner(COMBO_MAX_BARS);
    for (let i = start; i < candles.length; i += 1) {
      const atrValue = atrSeries[i];
      const side: Vote =
        Number.isFinite(atrValue) && atrValue > 0 ? rule.decide(votes, i) : 0;
      runner.step(
        candles[i],
        side === 0
          ? null
          : this.toComboCandidate(
              rule,
              side === 1 ? 'long' : 'short',
              candles[i],
              atrValue,
            ),
      );
    }

    const { trades } = runner.result();
    const train = comboStats(trades.filter((trade) => trade.entryTs < splitTs));
    const validate = comboStats(trades.filter((trade) => trade.entryTs >= splitTs));

    return {
      id: rule.id,
      label: rule.label,
      rule: rule.text,
      signals: rule.signals,
      eligible: train.trades >= COMBO_MIN_TRADES,
      train,
      validate,
      overfitRisk: train.netPnl > 0 && validate.netPnl <= 0,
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
    baseTs: number,
    variants: {
      key: SentimentVariantKey;
      label: string;
      note: string;
      runner: Runner;
    }[],
    coverage: SentimentCoverage | null = null,
  ): SentimentStrategyResult {
    const meta = STRATEGY_META[id];
    return {
      id,
      label: meta.label,
      description: meta.description,
      rules: meta.rules,
      exits: meta.exits,
      coverage,
      variants: variants.map((variant) => {
        const { stats, balance, trades } = variant.runner.result();
        const mapped = trades.map((trade) => ({
          ...trade,
          id: trade.id.replace(/^pos-A-/, `${id.toLowerCase()}-`),
        }));
        return {
          key: variant.key,
          label: variant.label,
          note: variant.note,
          stats,
          balance,
          trades: mapped,
          equity: buildEquity(baseTs, mapped),
        };
      }),
    };
  }

  private fundingCoverage(metrics: SentimentMetrics): SentimentCoverage {
    const { funding } = metrics;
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
    return {
      from: usable.ts,
      to: funding[funding.length - 1].ts,
      points: funding.length,
      interval: '8h',
      note: `OKX 只保留约 ${funding.length} 个结算点（${Math.round(
        ((funding[funding.length - 1].ts - funding[0].ts) / DAY_MS) * 10,
      ) / 10} 天），前 ${FUNDING_MIN_SAMPLES} 个点用于建立分位样本`,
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
        note: 'OKX /public/funding-rate-history，limit=100 分页，接口只保留最近约 97 天',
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

/** 单段（训练 / 验证）的统计：胜率、盈亏比、净值、最大回撤都在这里算 */
function comboStats(trades: SentimentTrade[]): ComboSegmentStats {
  const startBalance = 10_000;
  let balance = startBalance;
  let peak = startBalance;
  let maxDrawdown = 0;
  let wins = 0;
  let losses = 0;
  let grossProfit = 0;
  let grossLoss = 0;

  trades.forEach((trade) => {
    balance += trade.pnl;
    if (trade.pnl >= 0) {
      wins += 1;
      grossProfit += trade.pnl;
    } else {
      losses += 1;
      grossLoss += -trade.pnl;
    }
    peak = Math.max(peak, balance);
    if (peak > 0) {
      maxDrawdown = Math.max(maxDrawdown, ((peak - balance) / peak) * 100);
    }
  });

  return {
    from: trades.length ? trades[0].entryTs : null,
    to: trades.length ? trades[trades.length - 1].exitTs : null,
    trades: trades.length,
    wins,
    losses,
    winRate: trades.length ? (wins / trades.length) * 100 : 0,
    profitFactor:
      grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 99 : 0,
    netPnl: balance - startBalance,
    balance,
    maxDrawdown,
  };
}

/** 小于 value 的样本占比，0–1 */
function percentileRank(values: number[], value: number): number {  if (!values.length) return Number.NaN;
  let below = 0;
  for (const item of values) {
    if (item < value) below += 1;
  }
  return below / values.length;
}

function buildEquity(baseTs: number, trades: SentimentTrade[]): SentimentEquityPoint[] {
  const startBalance = 10_000;
  const points: SentimentEquityPoint[] = [{ ts: baseTs, balance: startBalance }];
  let balance = startBalance;
  trades.forEach((trade) => {
    balance = Number((balance + trade.pnl).toFixed(2));
    points.push({ ts: trade.exitTs, balance });
  });

  const maxPoints = 360;
  if (points.length <= maxPoints) return points;
  const stride = Math.ceil(points.length / maxPoints);
  return points.filter(
    (_, index) => index === 0 || index === points.length - 1 || index % stride === 0,
  );
}
