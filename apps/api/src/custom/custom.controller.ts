import { Controller, Get } from '@nestjs/common';
import { KdjResonanceService } from './kdj-resonance.service';

@Controller('custom')
export class CustomController {
  constructor(private readonly kdjResonance: KdjResonanceService) {}

  /** 自定义 1：KDJ 双周期拐点共振（两年窗口，A/B/C 口径 × 两种离场口径） */
  @Get('kdj-resonance')
  run() {
    return this.kdjResonance.run();
  }
}
