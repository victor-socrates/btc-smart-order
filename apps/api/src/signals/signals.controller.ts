import {
  Controller,
  Get,
  Param,
  Post,
  Query,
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

const backtestQuerySchema = z.object({
  days: z.coerce.number().int().min(30).max(365).default(365),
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

  /** 历史回测：默认 1 年 15m，结果缓存 30 分钟 */
  @Get('backtest')
  backtest(
    @Query(new ZodValidationPipe(backtestQuerySchema))
    query: { days: number },
  ) {
    return this.backtestService.run(query.days);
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
