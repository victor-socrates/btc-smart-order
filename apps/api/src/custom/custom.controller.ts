import { Controller, Get, Query } from '@nestjs/common';
import { KdjResonanceService } from './kdj-resonance.service';
import { FearGreedStrategyService } from './fear-greed-strategy.service';
import { MartingaleService } from './martingale.service';

@Controller('custom')
export class CustomController {
  constructor(
    private readonly kdjResonance: KdjResonanceService,
    private readonly fearGreedStrategy: FearGreedStrategyService,
    private readonly martingale: MartingaleService,
  ) {}

  /** 六、KDJ 双周期拐点共振（两年窗口，A/B/C 口径 × 仅反手；leverage=3|5|8|10，默认 5） */
  @Get('kdj-resonance')
  run(@Query('leverage') leverage?: string) {
    return this.kdjResonance.run(leverage);
  }

  /** 七、恐惧指数极值确认（两年窗口，6 档阈值候选 × 两种离场口径） */
  @Get('fear-greed')
  fearGreed() {
    return this.fearGreedStrategy.run();
  }

  /** 八、合约马丁格尔（2025-01-01 起全部，5 套方案逐套回测 + 风险建模；margin=isolated|cross，layers=5|8|10，tp=0.8|1|2|3） */
  @Get('martingale')
  martingaleBacktest(
    @Query('margin') margin?: string,
    @Query('layers') layers?: string,
    @Query('tp') tp?: string,
  ) {
    const parsedLayers = Number(layers);
    const parsedTp = Number(tp);
    const takeProfitPct = [0.8, 1, 2, 3].includes(parsedTp)
      ? parsedTp / 100
      : 0.008;
    return this.martingale.run(
      margin === 'cross' ? 'cross' : 'isolated',
      parsedLayers === 8 || parsedLayers === 10 ? parsedLayers : 5,
      takeProfitPct,
    );
  }
}
