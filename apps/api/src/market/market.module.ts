import { Module } from '@nestjs/common';
import { MarketController } from './market.controller';
import { MarketDataStoreService } from './market-data-store.service';
import { MarketStreamService } from './market-stream.service';
import { MarketService } from './market.service';

@Module({
  controllers: [MarketController],
  providers: [MarketService, MarketStreamService, MarketDataStoreService],
  exports: [MarketService, MarketDataStoreService],
})
export class MarketModule {}
