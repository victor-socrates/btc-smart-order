import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { MarketService } from '../market/market.service';
import { TIMEFRAMES } from '../market/types';
import { analyzeLevels } from './levels';
import { SentimentBacktestService } from './sentiment-backtest.service';

const levelsQuerySchema = z.object({
  timeframe: z.enum(TIMEFRAMES).default('15m'),
  limit: z.coerce.number().int().min(50).max(1000).default(1000),
});

const backtestQuerySchema = z.object({
  days: z.coerce.number().int().min(30).max(365).default(180),
});

@Controller('sentiment')
export class SentimentController {
  constructor(
    private readonly backtestService: SentimentBacktestService,
    private readonly marketService: MarketService,
  ) {}

  /** 分价位成交量 + 摆动高低点算出的支撑/压力线 */
  @Get('levels')
  async levels(
    @Query(new ZodValidationPipe(levelsQuerySchema))
    query: { timeframe: (typeof TIMEFRAMES)[number]; limit: number },
  ) {
    const { source, candles } = await this.marketService.getCandles(
      query.timeframe,
      query.limit,
    );
    return {
      source: source.label,
      timeframe: query.timeframe,
      bars: candles.length,
      analysis: analyzeLevels(candles, candles.length - 1),
    };
  }

  /** 情绪策略回测：撑压回归 / 撑压突破 / 资金费率 / 多空比，复用 15m 历史 K 线 */
  @Get('backtest')
  backtest(
    @Query(new ZodValidationPipe(backtestQuerySchema))
    query: { days: number },
  ) {
    return this.backtestService.run(query.days);
  }
}
