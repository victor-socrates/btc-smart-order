import { Module } from '@nestjs/common';
import { SentimentModule } from '../sentiment/sentiment.module';
import { PulseController } from './pulse.controller';
import { PulseService } from './pulse.service';

@Module({
  imports: [SentimentModule],
  controllers: [PulseController],
  providers: [PulseService],
  exports: [PulseService],
})
export class PulseModule {}
