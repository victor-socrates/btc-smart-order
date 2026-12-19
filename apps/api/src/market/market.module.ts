import { Module } from '@nestjs/common';
import { MarketController } from './market.controller';
import { MarketStreamService } from './market-stream.service';
import { MarketService } from './market.service';

@Module({
  controllers: [MarketController],
  providers: [MarketService, MarketStreamService],
  exports: [MarketService],
})
export class MarketModule {}
