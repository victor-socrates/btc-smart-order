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
    const { source, candles } = await this.marketService.getClosedCandles(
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

  /** 情绪策略回测：2025-01-01 至今，复用 15m 历史 K 线 */
  @Get('backtest')
  backtest() {
    return this.backtestService.run();
  }
}
