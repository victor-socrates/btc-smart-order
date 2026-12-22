import { Controller, Get } from '@nestjs/common';
import { PulseService } from './pulse.service';

@Controller('pulse')
export class PulseController {
  constructor(private readonly pulseService: PulseService) {}

  /** 顶栏情绪指标：恐惧贪婪指数（10 分钟缓存）+ OKX 多空账户比（1 分钟缓存） */
  @Get()
  get() {
    return this.pulseService.get();
  }
}
