import { Module } from '@nestjs/common';
import { MarketModule } from '../market/market.module';
import { OkxMetricsService } from './okx-metrics.service';
import { SentimentBacktestService } from './sentiment-backtest.service';
import { SentimentController } from './sentiment.controller';

@Module({
  imports: [MarketModule],
  controllers: [SentimentController],
  providers: [OkxMetricsService, SentimentBacktestService],
  exports: [OkxMetricsService],
})
export class SentimentModule {}
