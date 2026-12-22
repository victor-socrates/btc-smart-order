import { Module } from '@nestjs/common';
import { MarketModule } from '../market/market.module';
import { SentimentModule } from '../sentiment/sentiment.module';
import { BacktestService } from './backtest.service';
import { PaperService } from './paper.service';
import { SignalsController } from './signals.controller';
import { SignalsService } from './signals.service';

@Module({
  imports: [MarketModule, SentimentModule],
  controllers: [SignalsController],
  providers: [SignalsService, PaperService, BacktestService],
  exports: [SignalsService],
})
export class SignalsModule {}
