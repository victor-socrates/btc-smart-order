import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CustomModule } from './custom/custom.module';
import { HealthController } from './health.controller';
import { MarketModule } from './market/market.module';
import { PrismaModule } from './prisma/prisma.module';
import { PulseModule } from './pulse/pulse.module';
import { SentimentModule } from './sentiment/sentiment.module';
import { SignalsModule } from './signals/signals.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    MarketModule,
    SignalsModule,
    SentimentModule,
    CustomModule,
    PulseModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
