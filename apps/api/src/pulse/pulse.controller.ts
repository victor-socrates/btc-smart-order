import { Controller, Get, Param } from '@nestjs/common';
import { z } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { PulseService, type PulseMetric } from './pulse.service';

const historyParamSchema = z.object({
  metric: z.enum(['long-short', 'funding', 'fear-greed']),
});

@Controller('pulse')
export class PulseController {
  constructor(private readonly pulseService: PulseService) {}

  /** 顶栏情绪指标：恐惧贪婪 + OKX 多空账户比 + OKX 资金费率 */
  @Get()
  get() {
    return this.pulseService.get();
  }

  /** 顶栏三项指标的历史序列，供点击弹窗走势图使用 */
  @Get('history/:metric')
  history(
    @Param(new ZodValidationPipe(historyParamSchema))
    params: { metric: PulseMetric },
  ) {
    return this.pulseService.history(params.metric);
  }
}
