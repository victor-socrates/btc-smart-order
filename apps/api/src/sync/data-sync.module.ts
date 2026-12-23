import { Module } from '@nestjs/common';
import { MarketModule } from '../market/market.module';
import { PulseModule } from '../pulse/pulse.module';
import { SentimentModule } from '../sentiment/sentiment.module';
import { DataSyncService } from './data-sync.service';

@Module({
  imports: [MarketModule, SentimentModule, PulseModule],
  providers: [DataSyncService],
})
export class DataSyncModule {}
