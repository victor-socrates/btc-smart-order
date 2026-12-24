import {
  Controller,
  Get,
  Query,
  Sse,
  type MessageEvent,
} from '@nestjs/common';
import { Observable, interval, map, merge } from 'rxjs';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
  candlesQuerySchema,
  closedBarQuerySchema,
  type CandlesQuery,
  type ClosedBarQuery,
} from './dto/market-query.schema';
import { MarketStreamService } from './market-stream.service';
import { MarketService } from './market.service';

/** SSE 心跳间隔：交易所静默时也让连接保持活跃，前端据此判断链路是否还活着 */
const SSE_HEARTBEAT_MS = 15_000;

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
    const { source, candles } = query.around
      ? await this.marketService.getCandlesAround(
          query.timeframe,
          query.limit,
          query.around,
        )
      : query.before
        ? await this.marketService.getCandlesBefore(
            query.timeframe,
            query.limit,
            query.before,
          )
        : await this.marketService.getCandles(query.timeframe, query.limit);
    return { source, timeframe: query.timeframe, candles };
  }

  /** 最新一根已收盘 K 线：策略页据此判断回测/信号缓存是否已经落后 */
  @Get('closed-bar')
  async getClosedBar(
    @Query(new ZodValidationPipe(closedBarQuerySchema)) query: ClosedBarQuery,
  ) {
    const { source, candle } = await this.marketService.getLatestClosedCandle(
      query.timeframe,
    );
    return { source, timeframe: query.timeframe, bar: candle };
  }

  /** 24h 行情快照（SSE 断开时的兜底轮询） */
  @Get('ticker')
  getTicker() {
    return this.marketService.getTicker();
  }

  /** 实时推送：逐笔成交 + 24h 行情，浏览器侧用 EventSource 订阅 */
  @Sse('stream')
  stream(): Observable<MessageEvent> {
    return merge(
      this.marketStreamService.subscribe(),
      // 15 秒一次的 SSE 心跳：交易所静默或链路半开时也能让代理与前端察觉连接是否还活着
      interval(SSE_HEARTBEAT_MS).pipe(
        map(() => ({ type: 'heartbeat' as const, data: Date.now() })),
      ),
    ).pipe(map((event) => ({ type: event.type, data: JSON.stringify(event.data) })));
  }
}
