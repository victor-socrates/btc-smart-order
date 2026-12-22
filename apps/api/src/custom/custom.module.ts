import { Module } from '@nestjs/common';
import { MarketModule } from '../market/market.module';
import { CustomController } from './custom.controller';
import { KdjResonanceService } from './kdj-resonance.service';

@Module({
  imports: [MarketModule],
  controllers: [CustomController],
  providers: [KdjResonanceService],
})
export class CustomModule {}
