import { Module } from '@nestjs/common';
import { MarketModule } from '../market/market.module';
import { BacktestService } from './backtest.service';
import { PaperService } from './paper.service';
import { SignalsController } from './signals.controller';
import { SignalsService } from './signals.service';

@Module({
  imports: [MarketModule],
  controllers: [SignalsController],
  providers: [SignalsService, PaperService, BacktestService],
  exports: [SignalsService],
})
export class SignalsModule {}
