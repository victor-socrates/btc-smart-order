import {
  Controller,
  Get,
  Query,
  Sse,
  type MessageEvent,
} from '@nestjs/common';
import { Observable, map } from 'rxjs';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
  candlesQuerySchema,
  type CandlesQuery,
} from './dto/market-query.schema';
import { MarketStreamService } from './market-stream.service';
import { MarketService } from './market.service';

@Controller('market')
export class MarketController {
  constructor(
    private readonly marketService: MarketService,
    private readonly marketStreamService: MarketStreamService,
  ) {}

  /** 当前生效的数据源与降级情况 */
  @Get('source')
  getSource() {
    return this.marketService.getSource();
  }

  /** 历史 K 线（已按目标周期聚合） */
  @Get('candles')
  async getCandles(
    @Query(new ZodValidationPipe(candlesQuerySchema)) query: CandlesQuery,
  ) {
    const { source, candles } = await this.marketService.getCandles(
      query.timeframe,
      query.limit,
    );
    return { source, timeframe: query.timeframe, candles };
  }

  /** 24h 行情快照（SSE 断开时的兜底轮询） */
  @Get('ticker')
  getTicker() {
    return this.marketService.getTicker();
  }

  /** 实时推送：逐笔成交 + 24h 行情，浏览器侧用 EventSource 订阅 */
  @Sse('stream')
  stream(): Observable<MessageEvent> {
    return this.marketStreamService
      .subscribe()
      .pipe(map((event) => ({ type: event.type, data: JSON.stringify(event.data) })));
  }
}
