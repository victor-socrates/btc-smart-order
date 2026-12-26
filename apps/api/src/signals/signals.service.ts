import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Subject, type Observable } from 'rxjs';
import type { Candle } from '../market/types';
import { closedCandles } from '../market/timeframes';
import { MarketService } from '../market/market.service';
import { PaperService } from './paper.service';
import { STRATEGY_META, buildSeries, evaluateAt } from './strategies';
import type {
  Signal,
  SignalsOverview,
  SignalStreamEvent,
  StrategyId,
  StrategyOutput,
} from './types';

/** 信号引擎固定跑 15 分钟周期 */
const TIMEFRAME = '15m';
/** 每次评估都重新拉一遍最近的 K 线，10 秒轮询足够覆盖 15m 收盘节奏 */
const POLL_MS = 10_000;
/** 启动时回放多少根历史 K 线来预热纸面账户（≥500 才能覆盖策略 F 的 480 根筹码窗口） */
const REPLAY_BARS = 500;
/** 4H EMA80 需要约 1280 根 15m 预热 */
const MIN_BARS = 1300;
/**
 * 实时评估用的指标预热窗口：
 * 策略 B 的 4H EMA80 需要约 1280 根 15m，再叠加策略 F 的 480 根筹码窗口，取 1800 以保证慢线有效。
 */
const WARMUP_BARS = 1800;
const KEEP_SIGNALS = 40;

@Injectable()
export class SignalsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SignalsService.name);
  private readonly subject = new Subject<SignalStreamEvent>();
  private readonly signals: Signal[] = [];

  private timer: NodeJS.Timeout | null = null;
  private lastBarTs = 0;
  private barTs: number | null = null;
  private replayBars = 0;
  private sourceLabel = '连接中';

  constructor(
    private readonly marketService: MarketService,
    private readonly paperService: PaperService,
  ) {}

  async onModuleInit() {
    await this.bootstrap();
    this.timer = setInterval(() => {
      void this.tick();
    }, POLL_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.subject.complete();
  }

  subscribe(): Observable<SignalStreamEvent> {
    return this.subject.asObservable();
  }

  resetPaper(strategy: StrategyId) {
    return this.paperService.reset(strategy);
  }

  async overview(): Promise<SignalsOverview> {
    try {
      const source = await this.marketService.getSource();
      this.sourceLabel = source.label;
    } catch {
      // 行情源不可用时保留上一次的标签
    }

    return {
      source: this.sourceLabel,
      timeframe: TIMEFRAME,
      barTs: this.barTs,
      strategies: STRATEGY_META,
      signals: [...this.signals].reverse().slice(0, 30),
      paper: this.paperService.getAll(),
      replayBars: this.replayBars,
      updatedAt: Date.now(),
    };
  }

  /** 启动时用最近的历史 K 线回放，让纸面账户一上来就有成交与统计 */
  private async bootstrap() {
    try {
      const candles = await this.loadClosed();
      if (candles.length < MIN_BARS) return;

      const replayStart = Math.max(0, candles.length - REPLAY_BARS);
      for (let i = replayStart; i < candles.length; i += 1) {
        const slice = candles.slice(0, i + 1);
        const bar = candles[i];
        this.runStrategies(slice, bar, true);
      }

      this.replayBars = candles.length - replayStart;
      this.barTs = candles[candles.length - 1].timestamp;
      this.lastBarTs = this.barTs;
      this.logger.log(
        `信号引擎已预热：回放 ${this.replayBars} 根 15m K 线（指标预热 ${candles.length} 根），` +
          `A ${this.paperService.getState('A').trades.length} 笔 / ` +
          `B ${this.paperService.getState('B').trades.length} 笔 / ` +
          `C ${this.paperService.getState('C').trades.length} 笔 / ` +
          `D ${this.paperService.getState('D').trades.length} 笔 / ` +
          `E ${this.paperService.getState('E').trades.length} 笔 / ` +
          `F ${this.paperService.getState('F').trades.length} 笔`,
      );
    } catch (error) {
      this.logger.warn(`信号引擎预热失败：${(error as Error).message}`);
    }
  }

  private async tick() {
    try {
      const candles = await this.loadClosed();
      const bar = candles[candles.length - 1];
      if (!bar) return;
      if (bar.timestamp <= this.lastBarTs) return;

      this.lastBarTs = bar.timestamp;
      this.barTs = bar.timestamp;
      this.runStrategies(candles, bar, false);
    } catch (error) {
      this.logger.warn(`信号轮询失败：${(error as Error).message}`);
    }
  }

  /** 只取已收盘的 K 线：交易所返回的最后一根是盘中数据，按收盘时间剔除 */
  private async loadClosed(): Promise<Candle[]> {
    const { source, candles } = await this.marketService.getClosedCandles(
      TIMEFRAME,
      WARMUP_BARS,
    );
    this.sourceLabel = source.label;
    return closedCandles(candles, TIMEFRAME);
  }

  private runStrategies(
    candles: Candle[],
    bar: Candle,
    historical: boolean,
  ): void {
    // A–F 共用同一份指标序列，避免每个策略重复计算
    const series = buildSeries(candles);
    const index = candles.length - 1;
    (['A', 'B', 'C', 'D', 'E', 'F'] as const).forEach((strategy) => {
      const result = evaluateAt(strategy, candles, series, index);
      const signal = result ? this.makeSignal(strategy, bar, result, historical) : null;

      if (signal) {
        this.signals.push(signal);
        if (this.signals.length > KEEP_SIGNALS) this.signals.shift();
        if (!historical) this.subject.next({ type: 'signal', data: signal });
      }

      const state = this.paperService.onBar(strategy, bar, signal);
      if (!historical) this.subject.next({ type: 'paper', data: state });
    });
  }

  private makeSignal(
    strategy: StrategyId,
    bar: Candle,
    result: StrategyOutput,
    historical: boolean,
  ): Signal {
    return {
      id: `sig-${strategy}-${bar.timestamp}`,
      strategy,
      side: result.side,
      barTs: bar.timestamp,
      price: bar.close,
      score: result.score,
      total: result.total,
      hits: result.hits,
      atr: Number(result.atr.toFixed(2)),
      stopLoss: Number(result.stopLoss.toFixed(1)),
      takeProfit: Number(result.takeProfit.toFixed(1)),
      createdAt: Date.now(),
      historical,
    };
  }
}
