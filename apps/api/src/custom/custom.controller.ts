import { Controller, Get, Query } from '@nestjs/common';
import { KdjResonanceService } from './kdj-resonance.service';
import { EmaTrendService } from './ema-trend.service';
import { FearGreedStrategyService } from './fear-greed-strategy.service';
import {
  MARTINGALE_MARGIN_BUDGET_OPTIONS,
  MartingaleService,
} from './martingale.service';
import { RegimeMartingaleService } from './regime-martingale.service';
import { TrendResonanceMartingaleService } from './trend-resonance-martingale.service';
import { MonthlyMartingaleService } from './monthly-martingale.service';

@Controller('custom')
export class CustomController {
  constructor(
    private readonly kdjResonance: KdjResonanceService,
    private readonly emaTrend: EmaTrendService,
    private readonly fearGreedStrategy: FearGreedStrategyService,
    private readonly martingale: MartingaleService,
    private readonly regimeMartingale: RegimeMartingaleService,
    private readonly trendResonance: TrendResonanceMartingaleService,
    private readonly monthlyMartingale: MonthlyMartingaleService,
  ) {}

  /** 六、KDJ 双周期拐点共振（两年窗口，A/B/C 口径 × 反手 + 风控方案；leverage=1|3|5|8|10；margin=isolated|cross；risk=baseline|atr20|atr25|pct5|trend|trend_atr25） */
  @Get('kdj-resonance')
  run(
    @Query('leverage') leverage?: string,
    @Query('margin') margin?: string,
    @Query('risk') risk?: string,
  ) {
    return this.kdjResonance.run(leverage, margin, risk);
  }

  /** 九、双均线趋势反手（2025-01-01 起，始终在场 + 反手模式；method=ema|ma 控制 15m EMA50 × 4H EMA80 或 15m MA50 × 4H MA80；leverage=1|3|5|8|10；margin=isolated|cross） */
  @Get('ema-trend')
  emaTrendBacktest(
    @Query('leverage') leverage?: string,
    @Query('margin') margin?: string,
    @Query('method') method?: string,
  ) {
    return this.emaTrend.run(leverage, margin, method);
  }

  /** 九、趋势反手变种对照（滞回带 / 长周期固定候选横向比较；leverage=1|3|5|8|10；margin=isolated|cross） */
  @Get('ema-trend/compare')
  emaTrendCompare(
    @Query('leverage') leverage?: string,
    @Query('margin') margin?: string,
  ) {
    return this.emaTrend.runCompare(leverage, margin);
  }

  /** 七、恐惧指数极值确认（两年窗口，6 档阈值候选 × 两种离场口径） */
  @Get('fear-greed')
  fearGreed() {
    return this.fearGreedStrategy.run();
  }

  /** 八、合约马丁格尔（2025-01-01 起全部，16 套方案逐套回测 + 风险建模；margin=isolated|cross，layers=5|8|10，tp=0.8|1|2|3，rule=early|accurate|two_stage|steady 控制 M8 趋势市口径，atr=2|3|4|6|8|10 控制 M3 / M3L 动态间距倍数，stop=3|5|8 覆盖 M5 / M6 / M7 / M9 / M10 / M11 / M12 硬止损档位，budget=10000|20000 控制每轮保证金预算；M13 / M14 / M15 为 M4 系列精选混合方案，固定 8 层与止盈 / 止损） */
  @Get('martingale-scan')
  martingaleScan(
    @Query('scheme') scheme?: string,
    @Query('margin') margin?: string,
    @Query('rule') rule?: string,
    @Query('atr') atr?: string,
    @Query('budget') budget?: string,
  ) {
    const parsedBudget = Number(budget);
    const marginBudget = MARTINGALE_MARGIN_BUDGET_OPTIONS.includes(
      parsedBudget as (typeof MARTINGALE_MARGIN_BUDGET_OPTIONS)[number],
    )
      ? parsedBudget
      : MARTINGALE_MARGIN_BUDGET_OPTIONS[0];
    return this.martingale.scan(
      scheme ?? 'M12',
      margin === 'isolated' ? 'isolated' : 'cross',
      rule === 'accurate' || rule === 'two_stage' || rule === 'steady' ? rule : 'early',
      Number(atr) === 3 || Number(atr) === 4 || Number(atr) === 6 || Number(atr) === 8 || Number(atr) === 10 ? Number(atr) : 2,
      marginBudget,
    );
  }

  /** 九、状态机马丁格尔（4H 定方向 · 8h 资金费率门控 · 15m 触发；全仓 10x、L0 2,000 U、1.25x、动态上限 1 万 / 2 万 U） */
  @Get('regime-martingale')
  regimeMartingaleBacktest() {
    return this.regimeMartingale.run();
  }

  /** 十、多周期趋势共振马丁（4H EMA50/200 + ADX 定方向 · 15m/1H 布林+RSI 极值确认 · 1H ATR 间距；margin=cross|isolated，leverage=3|5|8|10，layers=5|8|10，tp=1|1.2|1.5|2|3，stop=5|8|10|12|15 或不传，budget=10000|20000） */
  @Get('trend-resonance-martingale')
  trendResonanceBacktest(
    @Query('margin') margin?: string,
    @Query('leverage') leverage?: string,
    @Query('layers') layers?: string,
    @Query('tp') tp?: string,
    @Query('stop') stop?: string,
    @Query('budget') budget?: string,
  ) {
    const parsedTp = Number(tp);
    const takeProfitPct = [1, 1.2, 1.5, 2, 3].includes(parsedTp)
      ? parsedTp / 100
      : 0.012;
    const parsedStop = Number(stop);
    const stopLossPct = [5, 8, 10, 12, 15].includes(parsedStop)
      ? parsedStop / 100
      : undefined;
    return this.trendResonance.run({
      marginMode: margin === 'isolated' ? 'isolated' : 'cross',
      leverage: Number(leverage) || 10,
      layers: Number(layers) || 5,
      takeProfitPct,
      stopLossPct,
      marginBudget: Number(budget) || 10_000,
    });
  }

  /** 十一、月度马丁（4 套方案 MM1–MM4：P3 基准 / P3-Elite 收益增强 / P3-Plus 高收益 / P3-Max 极致收益；固定全仓 10x、每轮保证金预算 20,000 U、24 个自然月逐月明细 + 月末市值权益） */
  @Get('monthly-martingale')
  monthlyMartingaleBacktest() {
    return this.monthlyMartingale.run();
  }

  @Get('martingale')
  martingaleBacktest(
    @Query('margin') margin?: string,
    @Query('layers') layers?: string,
    @Query('tp') tp?: string,
    @Query('rule') rule?: string,
    @Query('atr') atr?: string,
    @Query('stop') stop?: string,
    @Query('budget') budget?: string,
  ) {
    const parsedLayers = Number(layers);
    const parsedTp = Number(tp);
    const parsedAtr = Number(atr);
    const takeProfitPct = [0.8, 1, 2, 3].includes(parsedTp)
      ? parsedTp / 100
      : 0.008;
    const trendRule =
      rule === 'accurate' || rule === 'two_stage' || rule === 'steady'
        ? rule
        : 'early';
    const atrMultiple = [2, 3, 4, 6, 8, 10].includes(parsedAtr) ? parsedAtr : 2;
    const parsedStop = Number(stop);
    const stopLossOverridePct = [3, 5, 8].includes(parsedStop)
      ? parsedStop / 100
      : undefined;
    const parsedBudget = Number(budget);
    const marginBudget = MARTINGALE_MARGIN_BUDGET_OPTIONS.includes(
      parsedBudget as (typeof MARTINGALE_MARGIN_BUDGET_OPTIONS)[number],
    )
      ? parsedBudget
      : MARTINGALE_MARGIN_BUDGET_OPTIONS[0];
    return this.martingale.run(
      margin === 'cross' ? 'cross' : 'isolated',
      parsedLayers === 8 || parsedLayers === 10 ? parsedLayers : 5,
      takeProfitPct,
      trendRule,
      atrMultiple,
      stopLossOverridePct,
      marginBudget,
    );
  }
}
