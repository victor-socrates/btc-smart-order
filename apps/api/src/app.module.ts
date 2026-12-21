import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HealthController } from './health.controller';
import { MarketModule } from './market/market.module';
import { PrismaModule } from './prisma/prisma.module';
import { SignalsModule } from './signals/signals.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    MarketModule,
    SignalsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
