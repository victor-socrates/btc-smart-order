import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { MarketService } from '../market/market.service';
import { OkxMetricsService } from '../sentiment/okx-metrics.service';
import { PulseService } from '../pulse/pulse.service';
import type { Timeframe } from '../market/types';

const MINUTE_MS = 60_000;
const CANDLE_INTERVAL_MS = MINUTE_MS;
const FUNDING_INTERVAL_MS = 10 * MINUTE_MS;
const METRICS_INTERVAL_MS = 30 * MINUTE_MS;
const STARTUP_DELAY_MS = 3_000;
/** 公共历史库需要持续保持最新的 K 线周期 */
const CANDLE_TIMEFRAMES: Timeframe[] = ['15m', '1h'];

@Injectable()
export class DataSyncService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DataSyncService.name);
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly running = new Set<string>();
  private readonly lastCandleTs = new Map<string, number>();

  constructor(
    private readonly marketService: MarketService,
    private readonly metricsService: OkxMetricsService,
    private readonly pulseService: PulseService,
  ) {}

  onApplicationBootstrap(): void {
    const startup = setTimeout(() => {
      void this.runAll();
    }, STARTUP_DELAY_MS);
    startup.unref();
    this.timers.push(startup);

    const candles = setInterval(() => {
      void this.runExclusive('candles', () => this.syncCandles());
    }, CANDLE_INTERVAL_MS);
    const funding = setInterval(() => {
      void this.runExclusive('funding', () => this.syncFunding());
    }, FUNDING_INTERVAL_MS);
    const metrics = setInterval(() => {
      void this.runExclusive('metrics', () => this.syncMetrics());
    }, METRICS_INTERVAL_MS);
    [candles, funding, metrics].forEach((timer) => {
      timer.unref();
      this.timers.push(timer);
    });
    this.logger.log(
      `定时同步已启动：K 线每 ${CANDLE_INTERVAL_MS / MINUTE_MS} 分钟（${CANDLE_TIMEFRAMES.join(' / ')}），资金费率每 ${FUNDING_INTERVAL_MS / MINUTE_MS} 分钟，其余指标每 ${METRICS_INTERVAL_MS / MINUTE_MS} 分钟`,
    );
  }

  onModuleDestroy(): void {
    this.timers.forEach((timer) => clearInterval(timer));
    this.timers.length = 0;
  }

  private async runAll(): Promise<void> {
    await Promise.allSettled([
      this.runExclusive('candles', () => this.syncCandles()),
      this.runExclusive('funding', () => this.syncFunding()),
      this.runExclusive('metrics', () => this.syncMetrics()),
    ]);
  }

  private async runExclusive(
    name: string,
    task: () => Promise<void>,
  ): Promise<void> {
    if (this.running.has(name)) return;
    this.running.add(name);
    try {
      await task();
    } catch (error) {
      this.logger.warn(
        `定时同步 ${name} 失败：${(error as Error).message}`,
      );
    } finally {
      this.running.delete(name);
    }
  }

  private async syncCandles(): Promise<void> {
    for (const timeframe of CANDLE_TIMEFRAMES) {
      const candles = await this.marketService.syncLatestCandles(timeframe, 5);
      const latest = candles[candles.length - 1]?.timestamp;
      if (!latest) continue;
      if (this.lastCandleTs.get(timeframe) !== latest) {
        this.lastCandleTs.set(timeframe, latest);
        this.logger.log(
          `${timeframe} 最新已收盘 K 线已入库：${new Date(latest).toISOString()}`,
        );
      }
    }
  }

  private async syncFunding(): Promise<void> {
    const { latest } = await this.metricsService.syncLatestFunding();
    if (latest && this.lastCandleTs.get('funding') !== latest) {
      this.lastCandleTs.set('funding', latest);
      this.logger.log(
        `资金费率最新结算点已入库：${new Date(latest).toISOString()}`,
      );
    }
  }

  private async syncMetrics(): Promise<void> {
    const [pulse, daily] = await Promise.allSettled([
      this.pulseService.syncLatest(),
      this.metricsService.syncLatestDailyMetrics(),
    ]);
    if (pulse.status === 'fulfilled') {
      const { fearGreed, longShortHourly } = pulse.value;
      if (fearGreed && this.lastCandleTs.get('fear_greed') !== fearGreed) {
        this.lastCandleTs.set('fear_greed', fearGreed);
        this.logger.log(
          `恐惧贪婪指数最新点已入库：${new Date(fearGreed).toISOString()}`,
        );
      }
      if (
        longShortHourly &&
        this.lastCandleTs.get('long_short_hourly') !== longShortHourly
      ) {
        this.lastCandleTs.set('long_short_hourly', longShortHourly);
        this.logger.log(
          `多空账户比 1H 最新点已入库：${new Date(longShortHourly).toISOString()}`,
        );
      }
    } else {
      this.logger.warn(
        `情绪历史指标定时同步失败：${(pulse.reason as Error).message}`,
      );
    }
    if (daily.status === 'fulfilled') {
      const { openInterest, longShort } = daily.value;
      if (openInterest && this.lastCandleTs.get('open_interest') !== openInterest) {
        this.lastCandleTs.set('open_interest', openInterest);
        this.logger.log(
          `持仓量/成交额日线最新点已入库：${new Date(openInterest).toISOString()}`,
        );
      }
      if (longShort && this.lastCandleTs.get('long_short_daily') !== longShort) {
        this.lastCandleTs.set('long_short_daily', longShort);
        this.logger.log(
          `多空账户比日线最新点已入库：${new Date(longShort).toISOString()}`,
        );
      }
    } else {
      this.logger.warn(
        `日线情绪指标定时同步失败：${(daily.reason as Error).message}`,
      );
    }
  }
}
