import { Controller, Get } from '@nestjs/common';
import { KdjResonanceService } from './kdj-resonance.service';
import { FearGreedStrategyService } from './fear-greed-strategy.service';

@Controller('custom')
export class CustomController {
  constructor(
    private readonly kdjResonance: KdjResonanceService,
    private readonly fearGreedStrategy: FearGreedStrategyService,
  ) {}

  /** 六、KDJ 双周期拐点共振（两年窗口，A/B/C 口径 × 两种离场口径） */
  @Get('kdj-resonance')
  run() {
    return this.kdjResonance.run();
  }

  /** 七、恐惧指数极值确认（两年窗口，6 档阈值候选 × 两种离场口径） */
  @Get('fear-greed')
  fearGreed() {
    return this.fearGreedStrategy.run();
  }
}
