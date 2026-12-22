import {
  Controller,
  Get,
  Param,
  Post,
  Sse,
  type MessageEvent,
} from '@nestjs/common';
import { Observable, map } from 'rxjs';
import { z } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { BacktestService } from './backtest.service';
import { SignalsService } from './signals.service';
import type { StrategyId } from './types';

const strategyParamSchema = z.object({
  strategy: z.enum(['A', 'B', 'C', 'D', 'E', 'F']),
});

@Controller('signals')
export class SignalsController {
  constructor(
    private readonly signalsService: SignalsService,
    private readonly backtestService: BacktestService,
  ) {}

  /** 策略说明、最近信号与两个策略的纸面账户状态 */
  @Get('overview')
  overview() {
    return this.signalsService.overview();
  }

  /** 历史回测：自然年窗口（当年 1 月 1 日至今）15m，结果缓存 30 分钟 */
  @Get('backtest')
  backtest() {
    return this.backtestService.run();
  }

  /** 重置某个策略的纸面账户 */
  @Post('paper/:strategy/reset')
  reset(
    @Param(new ZodValidationPipe(strategyParamSchema))
    params: { strategy: StrategyId },
  ) {
    return this.signalsService.resetPaper(params.strategy);
  }

  /** 实时信号与纸面账户变动 */
  @Sse('stream')
  stream(): Observable<MessageEvent> {
    return this.signalsService
      .subscribe()
      .pipe(
        map((event) => ({ type: event.type, data: JSON.stringify(event.data) })),
      );
  }
}
