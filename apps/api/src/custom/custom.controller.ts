import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { KdjResonanceService } from './kdj-resonance.service';

const kdjQuerySchema = z.object({
  days: z.coerce.number().int().min(30).max(365).default(365),
});

@Controller('custom')
export class CustomController {
  constructor(private readonly kdjResonance: KdjResonanceService) {}

  /** 自定义 1：KDJ 双周期拐点共振（A/B 口径 × J 硬性条件，全周期单段反手模式） */
  @Get('kdj-resonance')
  run(
    @Query(new ZodValidationPipe(kdjQuerySchema))
    query: { days: number },
  ) {
    return this.kdjResonance.run(query.days);
  }
}
