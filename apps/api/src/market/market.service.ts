import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { MARKET_PROVIDERS } from './providers';
import { MarketDataStoreService } from './market-data-store.service';
import { RedisService } from '../redis/redis.service';
import { closedCandles, getTimeframeSpec, timeframeMs } from './timeframes';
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
/** 低优先级源先返回时，短暂等待更高优先级源，避免慢/不可达源长时间阻塞首屏 */
const PRIORITY_GRACE_MS = 300;
/** 历史 K 线缓存 5 秒：SSE 会负责最后一根 K 线的实时更新 */
const CANDLE_CACHE_TTL = 5_000;
const TICKER_CACHE_TTL = 1_500;
/** 历史回补单页根数：交易所公开接口单页上限 300 */
const HISTORY_PAGE = 300;
/** 翻页次数上限，防止异常数据导致无限回溯 */
const MAX_HISTORY_PAGES = 600;
/** 单页历史请求失败时的重试次数与退避基数（429 单独放大退避） */
const PAGE_RETRY_ATTEMPTS = 4;
const PAGE_RETRY_BASE_MS = 300;
const PAGE_RETRY_429_MS = 1_200;
/** Redis 中的长历史 K 线缓存 TTL：每次增量补齐后刷新 */
const CANDLE_REDIS_TTL_SECONDS = 12 * 60 * 60;
const CANDLE_REDIS_PREFIX = 'bso:candles:v1';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

@Injectable()
export class MarketService {
  private readonly logger = new Logger(MarketService.name);
  private selection: Selection | null = null;
  /** 并发请求共用同一次探测，避免首屏多个接口同时重复探测不可达源 */
  private resolving: Promise<Selection> | null = null;
  private readonly candleCache = new Map<
    string,
    { at: number; candles: Candle[] }
  >();
  /**
   * 长历史缓存（只存已收盘 K 线）：下次请求只补最近一页并向前合并，
   * 避免每根新 K 线收盘都把几万根历史整段重新翻页。
   */
  private readonly historyCache = new Map<string, Candle[]>();
  private tickerCache: { at: number; ticker: Ticker } | null = null;

  constructor(
    private readonly dataStore: MarketDataStoreService,
    private readonly redis: RedisService,
  ) {}

  /** 历史库统一使用永续合约标的，OKX 与 OKCoin 为同一合约 */
  private get storeSymbol(): string {
    return MARKET_PROVIDERS[0]?.instId ?? 'BTC-USDT-SWAP';
  }

  /** 按优先级探测可用的行情源，第一个能返回行情的源生效 */
  async resolve(force = false): Promise<Selection> {
    if (
      !force &&
      this.selection &&
      Date.now() - this.selection.at < SELECTION_TTL
    ) {
      return this.selection;
    }
    if (!force && this.resolving) return this.resolving;

    const task = this.probeProviders().finally(() => {
      if (this.resolving === task) this.resolving = null;
    });
    this.resolving = task;
    return task;
  }

  /**
   * 并发探测所有源：先按优先级保留语义，但不再被不可达源的 6 秒超时串行阻塞。
   * 低优先级源先成功时只等更高优先级源一小段时间，之后直接采用已成功的源。
   */
  private async probeProviders(): Promise<Selection> {
    type Probe =
      | { index: number; ok: true }
      | { index: number; ok: false; message: string };

    const results = new Map<number, Probe>();
    const probes = MARKET_PROVIDERS.map((provider, index) =>
      provider.fetchTicker().then(
        (): Probe => {
          const outcome: Probe = { index, ok: true };
          results.set(index, outcome);
          return outcome;
        },
        (error: unknown): Probe => {
          const outcome: Probe = {
            index,
            ok: false,
            message: (error as Error).message,
          };
          results.set(index, outcome);
          return outcome;
        },
      ),
    );

    const remaining = new Set(probes.map((_, index) => index));
    let firstSuccess = -1;
    while (remaining.size) {
      const outcome = await Promise.race(
        [...remaining].map((index) => probes[index]),
      );
      remaining.delete(outcome.index);
      if (outcome.ok) {
        firstSuccess = outcome.index;
        break;
      }
    }

    if (firstSuccess < 0) {
      const degraded = MARKET_PROVIDERS.map((provider) => provider.label);
      MARKET_PROVIDERS.forEach((provider, index) => {
        const outcome = results.get(index);
        if (outcome && !outcome.ok) {
          this.logger.warn(`${provider.label} 探测失败：${outcome.message}`);
        }
      });
      this.selection = null;
      throw new ServiceUnavailableException(
        `当前网络下没有可用的行情源（${degraded.join(' / ')}）`,
      );
    }

    const higherPending = [...remaining].filter(
      (index) => index < firstSuccess,
    );
    if (higherPending.length) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.all(higherPending.map((index) => probes[index])),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, PRIORITY_GRACE_MS);
        }),
      ]);
      if (timer) clearTimeout(timer);
    }

    const chosenIndex = [...results.values()]
      .filter((outcome) => outcome.ok)
      .map((outcome) => outcome.index)
      .sort((a, b) => a - b)[0];
    const degraded: string[] = [];
    MARKET_PROVIDERS.forEach((provider, index) => {
      if (index >= chosenIndex) return;
      degraded.push(provider.label);
      const outcome = results.get(index);
      if (outcome && !outcome.ok) {
        this.logger.warn(`${provider.label} 探测失败：${outcome.message}`);
      }
    });

    this.selection = {
      provider: MARKET_PROVIDERS[chosenIndex],
      degraded,
      at: Date.now(),
    };
    if (degraded.length) {
      this.logger.warn(
        `${degraded.join('、')} 不可用，已降级到 ${this.selection.provider.label}`,
      );
    }
    return this.selection;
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
   * 历史分页：取早于 before（毫秒，不含）的 limit 根连续 K 线。
   * 交易所接口的 after 锚点本身是排他的，前端用当前最老一根的时间戳作为
   * 下一页 before，天然不会和已有数据重复或跳空。
   * 优先读本地历史库，只有库内不足或存在断档时才回退交易所。
   */
  async getCandlesBefore(
    timeframe: Timeframe,
    limit: number,
    before: number,
  ): Promise<{ source: SourceInfo; candles: Candle[] }> {
    const count = Math.max(1, Math.floor(limit));
    const span = timeframeMs(timeframe);
    if (this.dataStore.available && !getTimeframeSpec(timeframe).calendar) {
      const from = before - (count + 2) * span;
      const stored = await this.dataStore.loadCandles(
        this.storeSymbol,
        timeframe,
        from,
      );
      if (stored?.length) {
        const rows = stored
          .filter((candle) => candle.timestamp < before)
          .slice(-count);
        const contiguous =
          rows.length >= count &&
          rows[rows.length - 1].timestamp === before - span &&
          rows.every(
            (candle, index) =>
              index === 0 || candle.timestamp - rows[index - 1].timestamp === span,
          );
        if (contiguous) {
          return { source: await this.currentSourceInfo(), candles: rows };
        }
      }
    }

    const { value, selection } = await this.withFallback((provider) =>
      provider.fetchCandles(timeframe, limit, before),
    );

    return {
      source: this.toSourceInfo(selection.provider, selection.degraded),
      candles: value,
    };
  }

  /**
   * 以 around 时刻为中心的一段连续 K 线（约一半在前 / 一半在后），
   * 用于点击成交明细后直接定位到对应时间附近的图表窗口，避免逐页向前翻历史。
   */
  async getCandlesAround(
    timeframe: Timeframe,
    limit: number,
    around: number,
  ): Promise<{ source: SourceInfo; candles: Candle[] }> {
    const count = Math.max(1, Math.floor(limit));
    const span = timeframeMs(timeframe);
    const half = Math.floor(count / 2);
    const from = around - half * span;
    const to = around + (count - half) * span;
    if (this.dataStore.available && !getTimeframeSpec(timeframe).calendar) {
      const stored = await this.dataStore.loadCandles(
        this.storeSymbol,
        timeframe,
        from,
        to,
      );
      if (stored?.length) {
        return {
          source: await this.currentSourceInfo(),
          candles: stored.slice(-count),
        };
      }
    }

    const { value, selection } = await this.withFallback((provider) =>
      provider.fetchCandles(timeframe, count, to + span),
    );
    return {
      source: this.toSourceInfo(selection.provider, selection.degraded),
      candles: value
        .filter((candle) => candle.timestamp >= from && candle.timestamp <= to)
        .slice(-count),
    };
  }

  /**
   * 最近 limit 根已收盘 K 线：走共享历史库/Redis，避免每次向交易所拉上千根。
   * 用于支撑压力线、信号预热和最新收盘 K 线判定。
   */
  async getClosedCandles(
    timeframe: Timeframe,
    limit: number,
  ): Promise<{ source: SourceInfo; candles: Candle[] }> {
    const count = Math.max(1, Math.floor(limit));
    const spec = getTimeframeSpec(timeframe);
    if (!spec.calendar && spec.id !== '1M') {
      const span = timeframeMs(timeframe);
      const latest = Math.floor((Date.now() - span) / span) * span;
      const from = latest - (count - 1) * span;
      const stored = await this.loadHistorySinceFromStore(
        timeframe,
        from,
        count,
      );
      if (stored?.length) {
        return {
          source: await this.currentSourceInfo(),
          candles: stored.slice(-count),
        };
      }
    }

    const { value, selection } = await this.withFallback((provider) =>
      this.backfill(provider, timeframe, count),
    );
    return {
      source: this.toSourceInfo(selection.provider, selection.degraded),
      candles: closedCandles(value, timeframe).slice(-count),
    };
  }

  /** 定时任务调用：只补齐最近 lookback 根已收盘 K 线，并确保写入数据库 */
  async syncLatestCandles(
    timeframe: Timeframe,
    lookback = 5,
  ): Promise<Candle[]> {
    const count = Math.max(1, Math.floor(lookback));
    const spec = getTimeframeSpec(timeframe);
    if (spec.calendar || spec.id === '1M') return [];
    const span = timeframeMs(timeframe);
    const latest = Math.floor((Date.now() - span) / span) * span;
    const from = latest - (count - 1) * span;

    const stored = await this.loadHistorySinceFromStore(timeframe, from, count);
    if (stored?.length) return stored.slice(-count);

    const { value, selection } = await this.withFallback((provider) =>
      this.backfill(provider, timeframe, count),
    );
    const closed = closedCandles(value, timeframe).slice(-count);
    await this.dataStore.upsertCandles(
      this.storeSymbol,
      timeframe,
      selection.provider.label,
      closed,
    );
    return closed;
  }

  private async currentSourceInfo(): Promise<SourceInfo> {
    try {
      const { provider, degraded } = await this.resolve();
      return this.toSourceInfo(provider, degraded);
    } catch {
      return this.localSourceInfo();
    }
  }

  /** 最新一根已收盘 K 线（剔除交易所返回的盘中 K 线），用于判断缓存是否过期 */
  async getLatestClosedCandle(
    timeframe: Timeframe,
  ): Promise<{ source: SourceInfo; candle: Candle | null }> {
    const { source, candles } = await this.getClosedCandles(timeframe, 50);
    return { source, candle: candles[candles.length - 1] ?? null };
  }

  /**
   * 回溯取长历史：带时间锚点向前翻页，凑够 totalBars 根连续 K 线。
   * 交易所单页上限只有 300 根（聚合周期还要再乘 ratio），一次请求拿不到 1000 根，
   * 所以默认根数改成 1000 后必须由这里多页拼够；回测要几万根 15m 同样走这里。
   * 只返回已收盘 K 线；长历史单独缓存在 historyCache，避免挤掉实时 K 线短缓存。
   */
  async getHistory(
    timeframe: Timeframe,
    totalBars: number,
  ): Promise<{ source: SourceInfo; candles: Candle[] }> {
    const target = Math.max(1, Math.ceil(totalBars));
    const key = `${timeframe}:${target}`;
    const { value, selection } = await this.withFallback((provider) =>
      this.loadHistory(provider, timeframe, target, key),
    );
    this.rememberHistory(key, value);

    return {
      source: this.toSourceInfo(selection.provider, selection.degraded),
      candles: value,
    };
  }

  /**
   * 取 from（毫秒时间戳）之后直到最新已收盘的全部 K 线，用于 2025-01-01 起这类固定起点窗口。
   * 缓存按起点锚定（同一起点跨天复用），新 K 线收盘后只补最近一页再向前拼接。
   */
  async getHistorySince(
    timeframe: Timeframe,
    from: number,
  ): Promise<{ source: SourceInfo; candles: Candle[] }> {
    const span = timeframeMs(timeframe);
    const target = Math.max(
      1,
      Math.ceil((Date.now() - from) / span) + 2,
    );
    const key = `${timeframe}:since:${from}`;
    const redisKey = `${CANDLE_REDIS_PREFIX}:${this.storeSymbol}:${timeframe}:since:${from}`;
    const expectedLatest = Math.floor((Date.now() - span) / span) * span;

    // L1 内存缓存：最新已收盘 K 线已覆盖时直接返回
    const cached = this.historyCache.get(key);
    if (cached?.length && cached[cached.length - 1].timestamp >= expectedLatest) {
      return {
        source: this.localSourceInfo(),
        candles: cached.slice(-target),
      };
    }

    // L2 Redis 共享缓存：跨进程/重启复用，命中后回填内存缓存
    const fromRedis = await this.readCandleRedis(redisKey);
    if (fromRedis?.length && fromRedis[fromRedis.length - 1].timestamp >= expectedLatest) {
      const candles = fromRedis.slice(-target);
      this.rememberHistory(key, fromRedis);
      return { source: this.localSourceInfo(), candles };
    }

    const fromStore = await this.loadHistorySinceFromStore(timeframe, from, target);
    if (fromStore) {
      this.rememberHistory(key, fromStore);
      await this.writeCandleRedis(redisKey, fromStore);
      return { source: this.localSourceInfo(), candles: fromStore };
    }

    try {
      const { value, selection } = await this.withFallback((provider) =>
        this.loadHistorySince(provider, timeframe, target, from, key),
      );
      this.rememberHistory(key, value);
      await this.dataStore.upsertCandles(
        this.storeSymbol,
        timeframe,
        selection.provider.label,
        value,
      );
      await this.writeCandleRedis(redisKey, value);
      return {
        source: this.toSourceInfo(selection.provider, selection.degraded),
        candles: value,
      };
    } catch (error) {
      // 交易所也失败时，退回 Redis 中的旧快照，避免整页报错
      if (fromRedis?.length) {
        this.logger.warn(
          `K 线全量拉取失败，先返回 Redis 历史快照：${(error as Error).message}`,
        );
        const candles = fromRedis.slice(-target);
        this.rememberHistory(key, fromRedis);
        return { source: this.localSourceInfo(), candles };
      }
      throw error;
    }
  }

  private localSourceInfo(): SourceInfo {
    return {
      id: 'local-cache',
      label: '本地历史库',
      instId: this.storeSymbol,
      degraded: [],
    };
  }

  private async readCandleRedis(redisKey: string): Promise<Candle[] | null> {
    const rows = await this.redis.getJson<number[][]>(redisKey);
    if (!rows?.length) return null;
    return rows
      .filter((row) => Array.isArray(row) && row.length >= 6)
      .map(([timestamp, open, high, low, close, volume]) => ({
        timestamp,
        open,
        high,
        low,
        close,
        volume,
      }));
  }

  private async writeCandleRedis(
    redisKey: string,
    candles: Candle[],
  ): Promise<void> {
    if (!candles.length) return;
    await this.redis.setJson(
      redisKey,
      candles.map((candle) => [
        candle.timestamp,
        candle.open,
        candle.high,
        candle.low,
        candle.close,
        candle.volume,
      ]),
      CANDLE_REDIS_TTL_SECONDS,
    );
  }

  /**
   * 优先从数据库读取已收盘 K 线：
   * - 库为空 / 首尾不完整 / 有断档时返回 null，回退交易所全量并落库；
   * - 只缺最新尾巴时仅向交易所补缺口，再把增量写回数据库。
   */
  private async loadHistorySinceFromStore(
    timeframe: Timeframe,
    from: number,
    target: number,
  ): Promise<Candle[] | null> {
    if (!this.dataStore.available) return null;
    const symbol = this.storeSymbol;
    const span = timeframeMs(timeframe);
    const stored = await this.dataStore.loadCandles(symbol, timeframe, from);
    if (!stored || !stored.length) return null;
    if (stored[0].timestamp > from + span) return null;

    for (let index = 1; index < stored.length; index += 1) {
      if (stored[index].timestamp - stored[index - 1].timestamp > span) {
        return null;
      }
    }

    const expectedLatest =
      Math.floor((Date.now() - span) / span) * span;
    const last = stored[stored.length - 1].timestamp;
    if (last >= expectedLatest) {
      return stored.slice(-target);
    }

    try {
      const selection = await this.resolve();
      const tail = await this.fetchCandleTail(
        selection.provider,
        timeframe,
        last + span,
      );
      if (tail.length) {
        await this.dataStore.upsertCandles(
          symbol,
          timeframe,
          selection.provider.label,
          tail,
        );
      }
      const merged = new Map<number, Candle>();
      stored.forEach((candle) => merged.set(candle.timestamp, candle));
      tail.forEach((candle) => merged.set(candle.timestamp, candle));
      return [...merged.values()]
        .sort((a, b) => a.timestamp - b.timestamp)
        .slice(-target);
    } catch (error) {
      this.logger.warn(
        `K 线增量补齐失败，先返回本地历史库数据：${(error as Error).message}`,
      );
      return stored.slice(-target);
    }
  }

  /** 从最新一页向前翻，直到覆盖 fromTs 之后的全部已收盘 K 线 */
  private async fetchCandleTail(
    provider: MarketProvider,
    timeframe: Timeframe,
    fromTs: number,
  ): Promise<Candle[]> {
    const span = timeframeMs(timeframe);
    const collected = new Map<number, Candle>();
    let anchor: number | undefined;
    for (let page = 0; page < MAX_HISTORY_PAGES; page += 1) {
      const batch = closedCandles(
        await this.fetchHistoryPage(provider, timeframe, anchor),
        timeframe,
      );
      if (!batch.length) break;
      batch.forEach((candle) => {
        if (candle.timestamp >= fromTs) collected.set(candle.timestamp, candle);
      });
      const oldest = batch[0].timestamp;
      if (oldest <= fromTs) break;
      if (!Number.isFinite(oldest) || oldest === anchor) break;
      anchor = oldest;
      if (batch.length && batch[batch.length - 1].timestamp - batch[0].timestamp < span) {
        break;
      }
    }
    return [...collected.values()].sort((a, b) => a.timestamp - b.timestamp);
  }

  private async loadHistorySince(
    provider: MarketProvider,
    timeframe: Timeframe,
    target: number,
    from: number,
    key: string,
  ): Promise<Candle[]> {
    const span = timeframeMs(timeframe);
    const recent = closedCandles(
      await provider.fetchCandles(timeframe, HISTORY_PAGE),
      timeframe,
    ).filter((candle) => candle.timestamp >= from);

    if (recent.length >= target) return recent.slice(-target);
    // 最近一页已从窗口起点覆盖到最新一根：窗口不足一页
    if (recent.length && recent[0].timestamp < from + span) return recent;

    const cached = this.historyCache.get(key);
    if (cached?.length && recent.length) {
      const overlapStart = recent[0].timestamp;
      const older = cached.filter((candle) => candle.timestamp < overlapStart);
      const joined =
        older.length > 0 &&
        older[older.length - 1].timestamp + span === overlapStart;
      if (joined) return [...older, ...recent];
    }

    const raw = await this.backfill(provider, timeframe, target + 1, recent);
    return closedCandles(raw, timeframe).filter(
      (candle) => candle.timestamp >= from,
    );
  }

  /**
   * 先取最近一页已收盘 K 线：
   * - 与缓存首尾相接时只把新收盘的几根并到缓存前面，几万根历史不用重新翻页；
   * - 缓存缺失、出现断档或最近一页不够目标根数时，回退到完整翻页。
   */
  private async loadHistory(
    provider: MarketProvider,
    timeframe: Timeframe,
    target: number,
    key: string,
  ): Promise<Candle[]> {
    const span = timeframeMs(timeframe);
    const recent = closedCandles(
      await provider.fetchCandles(timeframe, HISTORY_PAGE),
      timeframe,
    );

    if (recent.length >= target) return recent.slice(-target);

    const cached = this.historyCache.get(key);
    if (cached?.length && recent.length) {
      const overlapStart = recent[0].timestamp;
      const older = cached.filter((candle) => candle.timestamp < overlapStart);
      const joined =
        older.length > 0 &&
        older[older.length - 1].timestamp + span === overlapStart;
      if (joined) {
        const merged = [...older, ...recent];
        if (merged.length >= target) return merged.slice(-target);
      }
    }

    const raw = await this.backfill(provider, timeframe, target + 1, recent);
    return closedCandles(raw, timeframe).slice(-target);
  }

  /** 历史缓存只保留最近几次不同目标根数的请求 */
  private rememberHistory(key: string, candles: Candle[]): void {
    this.historyCache.set(key, candles);
    while (this.historyCache.size > 8) {
      const oldest = this.historyCache.keys().next().value;
      if (oldest === undefined) break;
      this.historyCache.delete(oldest);
    }
  }

  /**
   * 单页 300 根向前回溯，直到凑够 target 根或用尽交易所历史。
   * seed 是调用方已经取到的最近一页，用来避免把最新一页再翻一遍。
   */
  private async backfill(
    provider: MarketProvider,
    timeframe: Timeframe,
    totalBars: number,
    seed?: Candle[],
  ): Promise<Candle[]> {
    const target = Math.max(1, Math.ceil(totalBars));
    // 目标区间的最早时刻：回溯到它之前就说明整段区间已经取全
    const floor = Date.now() - target * timeframeMs(timeframe) * 1.05;
    const unique = new Map<number, Candle>();
    let anchor: number | undefined;

    if (seed?.length) {
      seed.forEach((candle) => unique.set(candle.timestamp, candle));
      anchor = seed.reduce(
        (oldest, candle) => Math.min(oldest, candle.timestamp),
        Number.POSITIVE_INFINITY,
      );
      if (!Number.isFinite(anchor)) anchor = undefined;
    }

    for (
      let page = 0;
      page < MAX_HISTORY_PAGES && unique.size < target;
      page += 1
    ) {
      if (anchor !== undefined && anchor <= floor) break;
      const batch = await this.fetchHistoryPage(provider, timeframe, anchor);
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

  /** 单页历史拉取：瞬断 / 限流时原地退避重试，避免整段历史从第一页重翻 */
  private async fetchHistoryPage(
    provider: MarketProvider,
    timeframe: Timeframe,
    anchor: number | undefined,
  ): Promise<Candle[]> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= PAGE_RETRY_ATTEMPTS; attempt += 1) {
      try {
        return await provider.fetchCandles(timeframe, HISTORY_PAGE, anchor);
      } catch (error) {
        lastError = error;
        if (attempt === PAGE_RETRY_ATTEMPTS) break;
        const message = (error as Error).message ?? '';
        const rateLimited = message.includes('429');
        const delay =
          (rateLimited ? PAGE_RETRY_429_MS : PAGE_RETRY_BASE_MS) * attempt;
        this.logger.warn(
          `历史 K 线分页请求失败（第 ${attempt} 次），${delay} ms 后重试：${message}`,
        );
        await sleep(delay);
      }
    }
    throw lastError;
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
      this.historyCache.clear();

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
