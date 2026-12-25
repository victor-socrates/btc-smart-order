import { Injectable, Logger } from '@nestjs/common';
import { MarketService } from '../market/market.service';
import type { Candle } from '../market/types';
import {
  MODE_META,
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
import { STRATEGY_START_TS, windowDays } from '../backtest/window';
import { OkxMetricsService } from '../sentiment/okx-metrics.service';
import { STRATEGY_META, buildSeries, evaluateAt } from './strategies';
import type { StrategyId } from './types';

/** 趋势策略 B / C / E 的止损 × 固定止盈组合回测 */
export interface TrendExitVariant {
  key: string;
  /** 止损口径：ATR 止损 / 没有止损 */
  stopMode: 'atr' | 'none';
  /** 固定止盈百分比（按开仓价） */
  takeProfitPct: number;
  label: string;
  note: string;
  result: SimResult;
}

const TREND_TAKE_PROFITS = [1, 2, 3, 5] as const;

export interface BacktestStrategyResult {
  id: StrategyId;
  /** 同一份逐根信号，按两种离场口径各回放一遍 */
  modes: Record<ExitMode, SimResult>;
  /** 仅趋势策略 B / C / E：止损（ATR / 无）× 固定止盈（1% / 2% / 3% / 5%）组合 */
  exitVariants?: TrendExitVariant[];
}

export interface BacktestResult {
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
  strategies: Record<StrategyId, BacktestStrategyResult>;
}

const CACHE_TTL = 30 * 60_000;
const MIN_INDEX = 60;

const STRATEGIES = ['A', 'B', 'C', 'D', 'E', 'F'] as const;

@Injectable()
export class BacktestService {
  private readonly logger = new Logger(BacktestService.name);
  private readonly cache = new Map<
    number,
    { at: number; barTs: number; result: BacktestResult }
  >();
  private readonly pending = new Map<string, Promise<BacktestResult>>();

  constructor(
    private readonly marketService: MarketService,
    private readonly metricsService: OkxMetricsService,
  ) {}

  async run(): Promise<BacktestResult> {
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

  private async compute(start: number, latestBarTs: number): Promise<BacktestResult> {
    const started = Date.now();
    const [{ source, candles }, metrics] = await Promise.all([
      this.marketService.getHistorySince('15m', start),
      this.metricsService.get().catch((error) => {
        this.logger.warn(
          `资金费率历史抓取失败，反手模式资金费将按缺口标注：${(error as Error).message}`,
        );
        return null;
      }),
    ]);

    if (candles.length < MIN_INDEX + 10) {
      throw new Error(`历史 K 线不足，只拿到 ${candles.length} 根`);
    }

    const result = this.simulate(start, source.label, candles, metrics?.funding ?? []);
    this.cache.set(start, { at: Date.now(), barTs: latestBarTs, result });
    this.logger.log(
      `回测完成（2025-01-01 起 · 多空双向 · 两口径）：${result.days} 天 / ${candles.length} 根 / ` +
        STRATEGIES.map(
          (id) =>
            `${id} ATR ${result.strategies[id].modes.atr.trades.length} 笔 / 反手 ${
              result.strategies[id].modes.reverse.trades.length
            } 笔`,
        ).join(' · ') +
        `，耗时 ${Date.now() - started} ms`,
    );
    return result;
  }

  private simulate(
    start: number,
    source: string,
    candles: Candle[],
    funding: FundingRatePoint[],
  ): BacktestResult {
    const days = windowDays(start, candles[candles.length - 1].timestamp);
    const series = buildSeries(candles);
    const regimes = buildRegimes(candles, series.adx, series.atr);
    const strategies = {} as Record<StrategyId, BacktestStrategyResult>;

    STRATEGIES.forEach((strategy) => {
      const meta = STRATEGY_META.find((item) => item.id === strategy)!;
      // 每根 K 线最多一个信号，多空双向都保留
      const signals: (SimSignal | null)[] = new Array(candles.length).fill(null);
      for (let i = MIN_INDEX; i < candles.length; i += 1) {
        // 市况闸门：与策略适用市况不匹配时，当根信号直接作废（只用当时及之前的数据）；
        // 所有策略统一使用 BOLL 带宽分位判定（仅带宽一项）
        const regime = regimes[i]?.label;
        if (!regime) continue;
        if (strategy !== 'A' && meta.regime !== 'both' && meta.regime !== regime) continue;
        const output = evaluateAt(strategy, candles, series, i);
        if (!output) continue;
        signals[i] = {
          side: output.side,
          stopLoss: output.stopLoss,
          takeProfit: output.takeProfit,
          notes: output.hits.map((hit) => hit.label),
        };
      }

      const run = (mode: ExitMode) =>
        runSimulation({
          idPrefix: `bt-${strategy}-${mode}`,
          candles,
          startIndex: MIN_INDEX,
          mode,
          regimes,
          atr: series.atr,
          maxBars: meta.risk.maxBars,
          stopAtr: meta.risk.stopAtr,
          takeAtr: meta.risk.takeAtr,
          useSignalExit: strategy === 'A',
          funding,
          signalAt: (index) => signals[index],
        });

      let exitVariants: TrendExitVariant[] | undefined;
      if (strategy === 'B' || strategy === 'C' || strategy === 'E') {
        exitVariants = [];
        for (const stopMode of ['atr', 'none'] as const) {
          for (const takeProfitPct of TREND_TAKE_PROFITS) {
            const variantSignals = signals.map((signal, index) => {
              if (!signal) return null;
              const entry = candles[index].close;
              const takeProfit =
                signal.side === 'long'
                  ? entry * (1 + takeProfitPct / 100)
                  : entry * (1 - takeProfitPct / 100);
              return {
                side: signal.side,
                stopLoss: stopMode === 'atr' ? signal.stopLoss : undefined,
                takeProfit,
                noStop: stopMode === 'none',
                notes: signal.notes,
              };
            });
            const result = runSimulation({
              idPrefix: `bt-${strategy}-${stopMode}-${takeProfitPct}`,
              candles,
              startIndex: MIN_INDEX,
              mode: 'atr',
              regimes,
              atr: series.atr,
              maxBars: meta.risk.maxBars,
              stopAtr: meta.risk.stopAtr,
              takeAtr: meta.risk.takeAtr,
              funding,
              signalAt: (index) => variantSignals[index],
            });
            const stopLabel = stopMode === 'atr' ? `ATR 止损(${meta.risk.stopAtr}×ATR)` : '没有止损';
            exitVariants.push({
              key: `${stopMode}-${takeProfitPct}`,
              stopMode,
              takeProfitPct,
              label: `${stopLabel} + 固定止盈 ${takeProfitPct}%`,
              note: `${stopLabel}；止盈：多头 开仓价 × (1 + ${takeProfitPct}%)，空头 开仓价 × (1 − ${takeProfitPct}%)；持有满 ${meta.risk.maxBars} 根 15m 超时平仓`,
              result,
            });
          }
        }
      }

      strategies[strategy] = {
        id: strategy,
        modes: { atr: run('atr'), reverse: run('reverse') },
        ...(exitVariants ? { exitVariants } : {}),
      };
    });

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
      strategies,
    };
  }
}
