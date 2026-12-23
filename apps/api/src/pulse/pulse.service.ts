import { Injectable, Logger } from '@nestjs/common';
import { MarketDataStoreService } from '../market/market-data-store.service';
import { OkxMetricsService } from '../sentiment/okx-metrics.service';

export interface FearGreedSnapshot {
  /** 0–100 */
  value: number;
  /** 中文分类：极度恐惧 / 恐惧 / 中性 / 贪婪 / 极度贪婪 */
  label: string;
  /** 数据日期（该日指数） */
  date: string;
  source: string;
  fetchedAt: number;
  /** 本次刷新失败，沿用上一次成功的数据 */
  stale: boolean;
}

export interface LongShortSnapshot {
  /** 多账户数 / 空账户数 */
  ratio: number;
  longPct: number;
  shortPct: number;
  /** 该档位的时间戳 */
  ts: number;
  period: '1H';
  source: string;
  fetchedAt: number;
  stale: boolean;
}

export interface FundingSnapshot {
  /** 资金费率，小数形式（0.0001 = 0.01%） */
  rate: number;
  /** 该期结算时间 */
  ts: number;
  source: string;
  fetchedAt: number;
  stale: boolean;
}

export interface MarketPulse {
  fearGreed: FearGreedSnapshot | null;
  longShort: LongShortSnapshot | null;
  funding: FundingSnapshot | null;
  /** 本次抓取失败的字段 */
  degraded: string[];
}

export type PulseMetric = 'long-short' | 'funding' | 'fear-greed';

export interface PulseHistoryPoint {
  ts: number;
  value: number;
  /** 恐惧贪婪的中文分类，其余指标为空 */
  label?: string;
}

export interface PulseHistorySegment {
  /** 数据源简称：Binance / OKX */
  source: string;
  /** 数据源完整说明 */
  label: string;
  /** 该段第一个数据点时间 */
  from: number;
  /** 该段最后一个数据点时间 */
  to: number;
  points: number;
}

export interface PulseHistory {
  metric: PulseMetric;
  source: string;
  interval: string;
  points: PulseHistoryPoint[];
  /** 多数据源拼接时的来源分段（按时间升序），单源时省略 */
  segments?: PulseHistorySegment[];
  /** 本次刷新失败，沿用上一次成功的缓存 */
  stale: boolean;
}

interface HistoryPayload {
  points: PulseHistoryPoint[];
  segments?: PulseHistorySegment[];
}

const FNG_URL = 'https://api.alternative.me/fng/';
const OKX_RATIO_URL =
  'https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=BTC&period=1H';
const OKX_FUNDING_URL =
  'https://www.okx.com/api/v5/public/funding-rate-history?instId=BTC-USDT-SWAP';
const TIMEOUT_MS = 10_000;
/** 恐惧贪婪按天更新，10 分钟刷新足够 */
const FNG_TTL = 10 * 60_000;
/** 多空比按小时出档，1 分钟刷新足够 */
const RATIO_TTL = 60_000;
/** 资金费率 8 小时一档，1 分钟刷新足够 */
const FUNDING_TTL = 60_000;
/** 恐惧贪婪历史最多取最近 1 年 */
const FNG_HISTORY_LIMIT = 365;

const FNG_LABEL: Record<string, string> = {
  'Extreme Fear': '极度恐惧',
  Fear: '恐惧',
  Neutral: '中性',
  Greed: '贪婪',
  'Extreme Greed': '极度贪婪',
};

interface HistoryMeta {
  name: string;
  source: string;
  interval: string;
  ttl: number;
}

const HISTORY_META: Record<PulseMetric, HistoryMeta> = {
  'long-short': {
    name: '多空账户比',
    source: 'OKX',
    interval: '1H',
    ttl: 60_000,
  },
  funding: {
    name: '资金费率',
    source: 'Binance + OKX',
    interval: '8H',
    ttl: 30 * 60_000,
  },
  'fear-greed': {
    name: '恐惧贪婪指数',
    source: 'alternative.me',
    interval: '1D',
    ttl: FNG_TTL,
  },
};

interface OkxEnvelope<T> {
  code: string;
  msg?: string;
  data: T;
}

@Injectable()
export class PulseService {
  private readonly logger = new Logger(PulseService.name);
  private fngCache: { at: number; value: FearGreedSnapshot } | null = null;
  private fngSeriesCache: { at: number; value: PulseHistoryPoint[] } | null = null;
  private fngSeriesPending: Promise<PulseHistoryPoint[]> | null = null;
  private ratioCache: { at: number; value: LongShortSnapshot } | null = null;
  private fundingCache: { at: number; value: FundingSnapshot } | null = null;
  private fngPending: Promise<FearGreedSnapshot | null> | null = null;
  private ratioPending: Promise<LongShortSnapshot | null> | null = null;
  private fundingPending: Promise<FundingSnapshot | null> | null = null;
  private historyCache = new Map<
    PulseMetric,
    { at: number; value: PulseHistory }
  >();
  private historyPending = new Map<PulseMetric, Promise<PulseHistory>>();

  constructor(
    private readonly metricsService: OkxMetricsService,
    private readonly dataStore: MarketDataStoreService,
  ) {}

  /**
   * 定时任务调用：恐惧贪婪指数按 UTC 日线补最新点，多空账户比按小时补最新档。
   * 已有最新数据时只查数据库，不访问交易所。
   */
  async syncLatest(): Promise<{
    fearGreed: number | null;
    longShortHourly: number | null;
  }> {
    const dayStart = Math.floor(Date.now() / (24 * 60 * 60_000)) * 24 * 60 * 60_000;
    let fearGreed =
      (await this.loadStoredMetric('fear_greed', 'alternative.me'))?.at(-1)?.ts ??
      null;
    if (!fearGreed || fearGreed < dayStart) {
      try {
        const fresh = await this.fetchFearGreedSeries();
        await this.persistMetric('fear_greed', 'alternative.me', fresh);
        fearGreed = fresh[fresh.length - 1]?.ts ?? null;
        this.fngCache = null;
        this.fngSeriesCache = null;
        this.historyCache.delete('fear-greed');
      } catch (error) {
        this.logger.warn(
          `恐惧贪婪指数定时刷新失败，保留旧数据：${(error as Error).message}`,
        );
      }
    }

    const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    let longShortHourly =
      (await this.loadStoredMetric('long_short_hourly', 'OKX'))?.at(-1)?.ts ??
      null;
    if (!longShortHourly || longShortHourly < hourStart) {
      try {
        const fresh = await this.fetchLongShortHistory(true);
        longShortHourly = fresh[fresh.length - 1]?.ts ?? null;
        this.ratioCache = null;
        this.historyCache.delete('long-short');
      } catch (error) {
        this.logger.warn(
          `多空账户比定时刷新失败，保留旧数据：${(error as Error).message}`,
        );
      }
    }

    return { fearGreed, longShortHourly };
  }

  /** 三个来源互相独立：任一失败只留空对应位置，不抛错整页 */
  async get(): Promise<MarketPulse> {
    const degraded: string[] = [];
    const [fearGreed, longShort, funding] = await Promise.all([
      this.fearGreed(degraded),
      this.longShort(degraded),
      this.funding(degraded),
    ]);
    return { fearGreed, longShort, funding, degraded };
  }

  /**
   * 恐惧贪婪指数全量历史（2018 年至今，按天升序）：
   * 自定义「恐惧指数」策略从 2025-01-01 回测，需要超过顶栏 365 天的窗口。
   */
  async getFearGreedSeries(): Promise<PulseHistoryPoint[]> {
    if (
      this.fngSeriesCache &&
      Date.now() - this.fngSeriesCache.at < FNG_TTL
    ) {
      return this.fngSeriesCache.value;
    }
    if (!this.fngSeriesPending) {
      this.fngSeriesPending = this.loadFearGreedSeries()
        .then((value) => {
          this.fngSeriesCache = { at: Date.now(), value };
          return value;
        })
        .catch((error) => {
          this.logger.warn(`恐惧贪婪指数全量历史抓取失败：${(error as Error).message}`);
          if (this.fngSeriesCache) return this.fngSeriesCache.value;
          throw error;
        })
        .finally(() => {
          this.fngSeriesPending = null;
        });
    }
    return this.fngSeriesPending;
  }

  /** 顶栏三个指标共用的历史序列，带各自 TTL 缓存与失败回退 */
  async history(metric: PulseMetric): Promise<PulseHistory> {
    const meta = HISTORY_META[metric];
    const cached = this.historyCache.get(metric);
    if (cached && Date.now() - cached.at < meta.ttl) {
      return cached.value;
    }

    let pending = this.historyPending.get(metric);
    if (!pending) {
      pending = this.fetchHistoryPayload(metric)
        .then((payload) => {
          const value: PulseHistory = {
            metric,
            source: meta.source,
            interval: meta.interval,
            points: payload.points,
            ...(payload.segments ? { segments: payload.segments } : {}),
            stale: false,
          };
          this.historyCache.set(metric, { at: Date.now(), value });
          return value;
        })
        .catch((error) => {
          this.logger.warn(`${meta.name}历史抓取失败：${(error as Error).message}`);
          if (cached) return { ...cached.value, stale: true };
          throw error;
        })
        .finally(() => {
          this.historyPending.delete(metric);
        });
      this.historyPending.set(metric, pending);
    }
    return pending;
  }

  private async fetchHistoryPayload(metric: PulseMetric): Promise<HistoryPayload> {
    if (metric === 'long-short') {
      return { points: await this.fetchLongShortHistory() };
    }
    if (metric === 'funding') return this.fetchFundingHistory();
    return { points: await this.fetchFearGreedHistory() };
  }

  /** 与回测共用同一份补齐后的资金费率历史（Binance 早期 + OKX 近期） */
  private async fetchFundingHistory(): Promise<HistoryPayload> {
    const { points, segments } = await this.metricsService.getFundingHistory();
    return {
      points: points.map((point) => ({ ts: point.ts, value: point.rate })),
      segments: segments.map((segment) => ({
        source: segment.source,
        label: segment.label,
        from: segment.from,
        to: segment.to,
        points: segment.points,
      })),
    };
  }

  private async fearGreed(degraded: string[]): Promise<FearGreedSnapshot | null> {
    if (this.fngCache && Date.now() - this.fngCache.at < FNG_TTL) {
      return this.fngCache.value;
    }
    if (!this.fngPending) {
      this.fngPending = this.fetchFearGreed()
        .then((value) => {
          this.fngCache = { at: Date.now(), value };
          return value;
        })
        .catch((error) => {
          degraded.push('恐惧贪婪指数');
          this.logger.warn(`恐惧贪婪指数抓取失败：${(error as Error).message}`);
          return this.fngCache ? { ...this.fngCache.value, stale: true } : null;
        })
        .finally(() => {
          this.fngPending = null;
        });
    }
    return this.fngPending;
  }

  private async longShort(degraded: string[]): Promise<LongShortSnapshot | null> {
    if (this.ratioCache && Date.now() - this.ratioCache.at < RATIO_TTL) {
      return this.ratioCache.value;
    }
    if (!this.ratioPending) {
      this.ratioPending = this.fetchLongShort()
        .then((value) => {
          this.ratioCache = { at: Date.now(), value };
          return value;
        })
        .catch((error) => {
          degraded.push('多空账户比');
          this.logger.warn(`OKX 多空账户比抓取失败：${(error as Error).message}`);
          return this.ratioCache ? { ...this.ratioCache.value, stale: true } : null;
        })
        .finally(() => {
          this.ratioPending = null;
        });
    }
    return this.ratioPending;
  }

  private async funding(degraded: string[]): Promise<FundingSnapshot | null> {
    if (this.fundingCache && Date.now() - this.fundingCache.at < FUNDING_TTL) {
      return this.fundingCache.value;
    }
    if (!this.fundingPending) {
      this.fundingPending = this.fetchFunding()
        .then((value) => {
          this.fundingCache = { at: Date.now(), value };
          return value;
        })
        .catch((error) => {
          degraded.push('资金费率');
          this.logger.warn(`OKX 资金费率抓取失败：${(error as Error).message}`);
          return this.fundingCache
            ? { ...this.fundingCache.value, stale: true }
            : null;
        })
        .finally(() => {
          this.fundingPending = null;
        });
    }
    return this.fundingPending;
  }

  private async fetchFearGreed(): Promise<FearGreedSnapshot> {
    const body = await this.requestJson<{
      data?: {
        value?: string;
        value_classification?: string;
        timestamp?: string;
      }[];
    }>(`${FNG_URL}?limit=1`);
    const row = body.data?.[0];
    const value = Number(row?.value);
    const ts = Number(row?.timestamp) * 1000;
    if (!row || !Number.isFinite(value) || !Number.isFinite(ts)) {
      throw new Error('返回结构不符合预期');
    }

    return {
      value,
      label: FNG_LABEL[row.value_classification ?? ''] ?? row.value_classification ?? '未知',
      date: new Date(ts).toISOString().slice(0, 10),
      source: 'alternative.me',
      fetchedAt: Date.now(),
      stale: false,
    };
  }

  /** OKX 返回按时间倒序的 [ts, ratio] 数组，取最新一档 */
  private async fetchLongShort(): Promise<LongShortSnapshot> {
    const body = await this.requestJson<OkxEnvelope<string[][]>>(OKX_RATIO_URL);
    if (body.code !== '0') throw new Error(`OKX code ${body.code} ${body.msg ?? ''}`);

    const latest = body.data?.[0];
    const ts = Number(latest?.[0]);
    const ratio = Number(latest?.[1]);
    if (!Number.isFinite(ts) || !Number.isFinite(ratio) || ratio <= 0) {
      throw new Error('返回结构不符合预期');
    }

    const longPct = (ratio / (1 + ratio)) * 100;
    return {
      ratio,
      longPct: Number(longPct.toFixed(1)),
      shortPct: Number((100 - longPct).toFixed(1)),
      ts,
      period: '1H',
      source: 'OKX',
      fetchedAt: Date.now(),
      stale: false,
    };
  }

  /** 资金费率历史最新一条就是最近一期已结算费率 */
  private async fetchFunding(): Promise<FundingSnapshot> {
    const body = await this.requestJson<
      OkxEnvelope<
        { fundingTime: string; fundingRate: string; realizedRate?: string }[]
      >
    >(`${OKX_FUNDING_URL}&limit=1`);
    if (body.code !== '0') throw new Error(`OKX code ${body.code} ${body.msg ?? ''}`);

    const latest = body.data?.[0];
    const ts = Number(latest?.fundingTime);
    const rate = Number(latest?.realizedRate ?? latest?.fundingRate);
    if (!Number.isFinite(ts) || !Number.isFinite(rate)) {
      throw new Error('返回结构不符合预期');
    }

    return {
      rate,
      ts,
      source: 'OKX',
      fetchedAt: Date.now(),
      stale: false,
    };
  }

  private async loadFearGreedSeries(): Promise<PulseHistoryPoint[]> {
    const stored = await this.loadStoredMetric('fear_greed', 'alternative.me');
    // 策略回测需要覆盖 2025-01-01 起，只有顶栏 365 天时仍需补全量历史
    const coversBacktestWindow = Boolean(
      stored?.length && stored[0].ts <= Date.UTC(2024, 11, 31, 16, 0, 0),
    );
    if (
      stored &&
      stored.length &&
      coversBacktestWindow &&
      this.isFresh(stored, 36 * 60 * 60_000)
    ) {
      return stored;
    }
    try {
      const fresh = await this.fetchFearGreedSeries();
      await this.persistMetric('fear_greed', 'alternative.me', fresh);
      return fresh;
    } catch (error) {
      if (stored && stored.length) {
        this.logger.warn(
          `恐惧贪婪指数刷新失败，先返回本地历史库数据：${(error as Error).message}`,
        );
        return stored;
      }
      throw error;
    }
  }

  /** 恐惧贪婪历史：按天，接口倒序返回，这里统一升序 */
  private async fetchFearGreedHistory(): Promise<PulseHistoryPoint[]> {
    const stored = await this.loadStoredMetric('fear_greed', 'alternative.me');
    if (
      stored &&
      stored.length >= FNG_HISTORY_LIMIT &&
      this.isFresh(stored, 36 * 60 * 60_000)
    ) {
      return stored.slice(-FNG_HISTORY_LIMIT);
    }
    const body = await this.requestJson<{
      data?: {
        value?: string;
        value_classification?: string;
        timestamp?: string;
      }[];
    }>(`${FNG_URL}?limit=${FNG_HISTORY_LIMIT}`);
    const points = this.parseFearGreed(body);
    await this.persistMetric('fear_greed', 'alternative.me', points);
    return points;
  }

  /** 恐惧贪婪全量历史：limit=0 返回 2018 年至今全部日线 */
  private async fetchFearGreedSeries(): Promise<PulseHistoryPoint[]> {
    const body = await this.requestJson<{
      data?: {
        value?: string;
        value_classification?: string;
        timestamp?: string;
      }[];
    }>(`${FNG_URL}?limit=0`);
    return this.parseFearGreed(body);
  }

  private parseFearGreed(body: {
    data?: {
      value?: string;
      value_classification?: string;
      timestamp?: string;
    }[];
  }): PulseHistoryPoint[] {
    const byTs = new Map<number, PulseHistoryPoint>();
    (body.data ?? []).forEach((row) => {
      const ts = Number(row.timestamp) * 1000;
      const value = Number(row.value);
      if (!Number.isFinite(ts) || !Number.isFinite(value)) return;
      byTs.set(ts, {
        ts,
        value,
        label:
          FNG_LABEL[row.value_classification ?? ''] ??
          row.value_classification ??
          undefined,
      });
    });
    return [...byTs.values()].sort((a, b) => a.ts - b.ts);
  }

  /** 多空账户比 1H 历史：OKX 直接返回最近约 30 天 */
  private async fetchLongShortHistory(
    force = false,
  ): Promise<PulseHistoryPoint[]> {
    const stored = await this.loadStoredMetric('long_short_hourly', 'OKX');
    if (
      !force &&
      stored &&
      stored.length &&
      this.isFresh(stored, 2 * 60 * 60_000)
    ) {
      return stored;
    }
    try {
      const body = await this.requestJson<OkxEnvelope<string[][]>>(OKX_RATIO_URL);
      if (body.code !== '0') throw new Error(`OKX code ${body.code} ${body.msg ?? ''}`);

      const byTs = new Map<number, PulseHistoryPoint>();
      (body.data ?? []).forEach((row) => {
        const ts = Number(row?.[0]);
        const ratio = Number(row?.[1]);
        if (!Number.isFinite(ts) || !Number.isFinite(ratio) || ratio <= 0) return;
        byTs.set(ts, { ts, value: ratio });
      });
      const points = [...byTs.values()].sort((a, b) => a.ts - b.ts);
      await this.persistMetric('long_short_hourly', 'OKX', points);
      return points;
    } catch (error) {
      if (stored && stored.length) {
        this.logger.warn(
          `多空账户比历史刷新失败，先返回本地历史库数据：${(error as Error).message}`,
        );
        return stored;
      }
      throw error;
    }
  }

  private async loadStoredMetric(
    metric: string,
    source: string,
  ): Promise<PulseHistoryPoint[] | null> {
    const rows = await this.dataStore.loadMetricPoints(metric, source);
    if (!rows) return null;
    return rows.map((row) => ({
      ts: row.ts,
      value: row.value,
      ...(row.label ? { label: row.label } : {}),
    }));
  }

  private async persistMetric(
    metric: string,
    source: string,
    points: PulseHistoryPoint[],
  ): Promise<void> {
    await this.dataStore.upsertMetricPoints(
      metric,
      source,
      points.map((point) => ({
        ts: point.ts,
        value: point.value,
        label: point.label ?? null,
      })),
    );
  }

  private isFresh(points: PulseHistoryPoint[], maxAgeMs: number): boolean {
    const last = points[points.length - 1];
    return Boolean(last && last.ts >= Date.now() - maxAgeMs);
  }

  private async requestJson<T>(url: string): Promise<T> {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  }
}
