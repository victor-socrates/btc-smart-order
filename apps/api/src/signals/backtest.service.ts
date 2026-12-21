import { Injectable, Logger } from '@nestjs/common';
import { MarketService } from '../market/market.service';
import type { Candle } from '../market/types';
import { PaperService } from './paper.service';
import { buildSeries, evaluateAt } from './strategies';
import type { PaperStats, Signal, StrategyId } from './types';

export interface BacktestTrade {
  id: string;
  side: 'long' | 'short';
  entryTs: number;
  entryPrice: number;
  exitTs: number;
  exitPrice: number;
  pnl: number;
  reason: 'tp' | 'sl' | 'timeout';
  barsHeld: number;
}

export interface BacktestStrategyResult {
  stats: PaperStats;
  balance: number;
  trades: BacktestTrade[];
}

export interface BacktestResult {
  days: number;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  generatedAt: number;
  strategies: Record<StrategyId, BacktestStrategyResult>;
}

/** 15m 一天 96 根 */
const BARS_PER_DAY = 96;
const CACHE_TTL = 30 * 60_000;
const MIN_INDEX = 60;

@Injectable()
export class BacktestService {
  private readonly logger = new Logger(BacktestService.name);
  private readonly cache = new Map<number, { at: number; result: BacktestResult }>();

  constructor(private readonly marketService: MarketService) {}

  async run(days: number): Promise<BacktestResult> {
    const cached = this.cache.get(days);
    if (cached && Date.now() - cached.at < CACHE_TTL) return cached.result;

    const started = Date.now();
    const { source, candles } = await this.marketService.getHistory(
      '15m',
      days * BARS_PER_DAY,
    );

    if (candles.length < MIN_INDEX + 10) {
      throw new Error(`历史 K 线不足，只拿到 ${candles.length} 根`);
    }

    const result = this.simulate(days, source.label, candles);
    this.cache.set(days, { at: Date.now(), result });
    this.logger.log(
      `回测完成：${days} 天 / ${candles.length} 根 / ` +
        `A ${result.strategies.A.trades.length} 笔 / B ${result.strategies.B.trades.length} 笔 / ` +
        `C ${result.strategies.C.trades.length} 笔 / D ${result.strategies.D.trades.length} 笔 / ` +
        `E ${result.strategies.E.trades.length} 笔 / F ${result.strategies.F.trades.length} 笔 / ` +
        `G ${result.strategies.G.trades.length} 笔，耗时 ${Date.now() - started} ms`,
    );
    return result;
  }

  private simulate(
    days: number,
    source: string,
    candles: Candle[],
  ): BacktestResult {
    const series = buildSeries(candles);
    const strategies = {} as Record<StrategyId, BacktestStrategyResult>;

    (['A', 'B', 'C', 'D', 'E', 'F', 'G'] as const).forEach((strategy) => {
      const paper = new PaperService();

      for (let i = MIN_INDEX; i < candles.length; i += 1) {
        const bar = candles[i];
        const output = evaluateAt(strategy, candles, series, i);
        // 只回放做多信号：统计与图上的标记保持同一口径
        const signal: Signal | null =
          output && output.side === 'long'
            ? {
              id: `bt-${strategy}-${bar.timestamp}`,
              strategy,
              side: output.side,
              barTs: bar.timestamp,
              price: bar.close,
              score: output.score,
              total: output.total,
              hits: output.hits,
              atr: output.atr,
              stopLoss: output.stopLoss,
              takeProfit: output.takeProfit,
              createdAt: Date.now(),
              historical: true,
            }
          : null;
        paper.onBar(strategy, bar, signal);
      }

      const state = paper.getState(strategy);
      strategies[strategy] = {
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
          reason: trade.reason,
          barsHeld: trade.barsHeld,
        })),
      };
    });

    return {
      days,
      timeframe: '15m',
      source,
      bars: candles.length,
      from: candles[0].timestamp,
      to: candles[candles.length - 1].timestamp,
      generatedAt: Date.now(),
      strategies,
    };
  }
}
