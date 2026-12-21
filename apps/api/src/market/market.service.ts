import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { MARKET_PROVIDERS } from './providers';
import { timeframeMs } from './timeframes';
import type {
  Candle,
  MarketProvider,
  SourceInfo,
  Ticker,
  Timeframe,
} from './types';

interface Selection {
  provider: MarketProvider;
  /** 探测失败并被降级的源名称 */
  degraded: string[];
  at: number;
}

/** 数据源探测结果缓存 5 分钟，避免每次请求都去试不可达的域名 */
const SELECTION_TTL = 5 * 60_000;
/** 历史 K 线缓存 5 秒：SSE 会负责最后一根 K 线的实时更新 */
const CANDLE_CACHE_TTL = 5_000;
const TICKER_CACHE_TTL = 1_500;
/** 历史回补单页根数：交易所公开接口单页上限 300 */
const HISTORY_PAGE = 300;
/** 翻页次数上限，防止异常数据导致无限回溯 */
const MAX_HISTORY_PAGES = 600;

@Injectable()
export class MarketService {
  private readonly logger = new Logger(MarketService.name);
  private selection: Selection | null = null;
  private readonly candleCache = new Map<
    string,
    { at: number; candles: Candle[] }
  >();
  private tickerCache: { at: number; ticker: Ticker } | null = null;

  /** 按优先级探测可用的行情源，第一个能返回行情的源生效 */
  async resolve(force = false): Promise<Selection> {
    if (
      !force &&
      this.selection &&
      Date.now() - this.selection.at < SELECTION_TTL
    ) {
      return this.selection;
    }

    const degraded: string[] = [];
    for (const provider of MARKET_PROVIDERS) {
      try {
        await provider.fetchTicker();
        this.selection = { provider, degraded, at: Date.now() };
        if (degraded.length) {
          this.logger.warn(`${degraded.join('、')} 不可用，已降级到 ${provider.label}`);
        }
        return this.selection;
      } catch (error) {
        degraded.push(provider.label);
        this.logger.warn(
          `${provider.label} 探测失败：${(error as Error).message}`,
        );
      }
    }

    this.selection = null;
    throw new ServiceUnavailableException(
      `当前网络下没有可用的行情源（${degraded.join(' / ')}）`,
    );
  }

  async getSource(): Promise<SourceInfo> {
    const { provider, degraded } = await this.resolve();
    return this.toSourceInfo(provider, degraded);
  }

  async getTicker(): Promise<{ source: SourceInfo; ticker: Ticker }> {
    if (this.tickerCache && Date.now() - this.tickerCache.at < TICKER_CACHE_TTL) {
      const { provider, degraded } = await this.resolve();
      return {
        source: this.toSourceInfo(provider, degraded),
        ticker: this.tickerCache.ticker,
      };
    }

    const { value, selection } = await this.withFallback((provider) =>
      provider.fetchTicker(),
    );
    this.tickerCache = { at: Date.now(), ticker: value };
    return {
      source: this.toSourceInfo(selection.provider, selection.degraded),
      ticker: value,
    };
  }

  async getCandles(
    timeframe: Timeframe,
    limit: number,
  ): Promise<{ source: SourceInfo; candles: Candle[] }> {
    const cacheKey = `${timeframe}:${limit}`;
    const cached = this.candleCache.get(cacheKey);

    if (cached && Date.now() - cached.at < CANDLE_CACHE_TTL) {
      const { provider, degraded } = await this.resolve();
      return {
        source: this.toSourceInfo(provider, degraded),
        candles: cached.candles,
      };
    }

    const { value, selection } = await this.withFallback((provider) =>
      this.backfill(provider, timeframe, limit),
    );
    this.candleCache.set(cacheKey, { at: Date.now(), candles: value });

    return {
      source: this.toSourceInfo(selection.provider, selection.degraded),
      candles: value,
    };
  }

  /**
   * 回溯取长历史：带时间锚点向前翻页，凑够 totalBars 根连续 K 线。
   * 交易所单页上限只有 300 根（聚合周期还要再乘 ratio），一次请求拿不到 1000 根，
   * 所以默认根数改成 1000 后必须由这里多页拼够；回测要几万根 15m 同样走这里。
   * getCandles 命中 5 秒短缓存，getHistory 刻意不进缓存，避免长历史挤掉实时 K 线。
   */
  async getHistory(
    timeframe: Timeframe,
    totalBars: number,
  ): Promise<{ source: SourceInfo; candles: Candle[] }> {
    const { value, selection } = await this.withFallback((provider) =>
      this.backfill(provider, timeframe, totalBars),
    );

    return {
      source: this.toSourceInfo(selection.provider, selection.degraded),
      candles: value,
    };
  }

  /** 单页 300 根向前回溯，直到凑够 target 根或用尽交易所历史 */
  private async backfill(
    provider: MarketProvider,
    timeframe: Timeframe,
    totalBars: number,
  ): Promise<Candle[]> {
    const target = Math.max(1, Math.ceil(totalBars));
    // 目标区间的最早时刻：回溯到它之前就说明整段区间已经取全
    const floor = Date.now() - target * timeframeMs(timeframe) * 1.05;
    const unique = new Map<number, Candle>();
    let anchor: number | undefined;

    for (
      let page = 0;
      page < MAX_HISTORY_PAGES && unique.size < target;
      page += 1
    ) {
      const batch = await provider.fetchCandles(timeframe, HISTORY_PAGE, anchor);
      if (!batch.length) break;

      // 相邻两页在锚点处会重叠一根，用更早那一页的数据覆盖，保证聚合完整
      batch.forEach((candle) => unique.set(candle.timestamp, candle));

      const oldest = batch[0].timestamp;
      if (!Number.isFinite(oldest) || oldest === anchor) break;
      anchor = oldest;
      if (oldest <= floor) break;
    }

    return [...unique.values()]
      .sort((a, b) => a.timestamp - b.timestamp)
      .slice(-target);
  }

  /** 主源请求失败时立刻失效探测结果，重新择优并重试一次 */
  private async withFallback<T>(
    action: (provider: MarketProvider) => Promise<T>,
  ): Promise<{ value: T; selection: Selection }> {
    let selection = await this.resolve();

    try {
      return { value: await action(selection.provider), selection };
    } catch (error) {
      const failedLabel = selection.provider.label;
      this.logger.warn(`${failedLabel} 请求失败：${(error as Error).message}`);
      this.selection = null;
      this.tickerCache = null;
      this.candleCache.clear();

      selection = await this.resolve(true);
      if (!selection.degraded.includes(failedLabel)) {
        selection = { ...selection, degraded: [...selection.degraded, failedLabel] };
      }
      return { value: await action(selection.provider), selection };
    }
  }

  private toSourceInfo(provider: MarketProvider, degraded: string[]): SourceInfo {
    return {
      id: provider.id,
      label: provider.label,
      instId: provider.instId,
      degraded,
    };
  }
}
