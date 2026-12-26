import { Module } from '@nestjs/common';
import { MarketModule } from '../market/market.module';
import { PulseModule } from '../pulse/pulse.module';
import { SentimentModule } from '../sentiment/sentiment.module';
import { CustomController } from './custom.controller';
import { KdjResonanceService } from './kdj-resonance.service';
import { EmaTrendService } from './ema-trend.service';
import { FearGreedStrategyService } from './fear-greed-strategy.service';
import { MartingaleService } from './martingale.service';
import { RegimeMartingaleService } from './regime-martingale.service';
import { TrendResonanceMartingaleService } from './trend-resonance-martingale.service';
import { MonthlyMartingaleService } from './monthly-martingale.service';

@Module({
  imports: [MarketModule, SentimentModule, PulseModule],
  controllers: [CustomController],
  providers: [
    KdjResonanceService,
    EmaTrendService,
    FearGreedStrategyService,
    MartingaleService,
    RegimeMartingaleService,
    TrendResonanceMartingaleService,
    MonthlyMartingaleService,
  ],
})
export class CustomModule {}
