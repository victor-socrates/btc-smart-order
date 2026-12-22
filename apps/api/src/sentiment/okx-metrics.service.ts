import { Injectable, Logger } from '@nestjs/common';

/** 资金费率结算点（8 小时一次） */
export interface FundingPoint {
  ts: number;
  rate: number;
}

/** 资金费率历史来源分段（Binance 补齐早期 + OKX 覆盖近期） */
export interface FundingSegment {
  source: string;
  label: string;
  from: number;
  to: number;
  points: number;
}

export interface FundingHistory {
  points: FundingPoint[];
  segments: FundingSegment[];
}

/** 持仓量日线：oiUsd = 未平仓合约名义价值（USD），volumeUsd = 当日成交额（USD） */
export interface OpenInterestPoint {
  ts: number;
  oiUsd: number;
  volumeUsd: number;
}

/** 多空账户比日线：ratio = 多账户数 / 空账户数 */
export interface LongShortPoint {
  ts: number;
  ratio: number;
}

export interface SentimentMetrics {
  funding: FundingPoint[];
  /** 资金费率来源分段：Binance 补齐 2025-01-01 至 OKX 起点，OKX 覆盖近期 */
  fundingSegments: FundingSegment[];
  openInterest: OpenInterestPoint[];
  longShort: LongShortPoint[];
  fetchedAt: number;
  /** 本次抓取失败的接口，回测里会说明覆盖缺口 */
  degraded: string[];
}

const OKX_BASE = 'https://www.okx.com/api/v5';
const BINANCE_FUNDING_URL = 'https://fapi.binance.com/fapi/v1/fundingRate';
const TIMEOUT_MS = 15_000;
const CACHE_TTL = 30 * 60_000;
/** OKX 资金费率历史每页上限 100 条，接口只保留约 3 页 */
const FUNDING_PAGE = 100;
const FUNDING_MAX_PAGES = 4;
/** Binance 资金费率历史每页上限 1000 条 */
const BINANCE_FUNDING_PAGE = 1000;
const BINANCE_FUNDING_MAX_PAGES = 6;
/** 资金费率历史起点：2025-01-01 00:00（北京时间） */
export const FUNDING_START_TS = Date.UTC(2024, 11, 31, 16, 0, 0);
/** 8 小时结算周期，用于跨数据源去重 */
const FUNDING_INTERVAL_MS = 8 * 60 * 60_000;

interface OkxEnvelope<T> {
  code: string;
  msg?: string;
  data: T;
}

@Injectable()
export class OkxMetricsService {
  private readonly logger = new Logger(OkxMetricsService.name);
  private cache: { at: number; value: SentimentMetrics } | null = null;
  private pending: Promise<SentimentMetrics> | null = null;
  private fundingCache: { at: number; value: FundingHistory } | null = null;
  private fundingPending: Promise<FundingHistory> | null = null;

  /** 三个接口都是公开行情数据，失败时只降级对应片段，不阻塞回测 */
  async get(): Promise<SentimentMetrics> {
    if (this.cache && Date.now() - this.cache.at < CACHE_TTL) {
      return this.cache.value;
    }
    if (this.pending) return this.pending;

    this.pending = this.collect()
      .then((value) => {
        this.cache = { at: Date.now(), value };
        return value;
      })
      .catch((error) => {
        if (this.cache) {
          this.logger.warn(`情绪指标抓取失败，沿用旧数据：${(error as Error).message}`);
          return this.cache.value;
        }
        throw error;
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  /**
   * 顶栏走势与三处回测共用的资金费率历史：
   * OKX 只保留近约 3 个月，2025-01-01 至 OKX 起点之前用 Binance U 本位 BTCUSDT 永续补齐。
   * 两段都是 8 小时结算，同一个结算点只保留一条（OKX 优先），不编造缺失数据。
   */
  async getFundingHistory(): Promise<FundingHistory> {
    if (
      this.fundingCache &&
      Date.now() - this.fundingCache.at < CACHE_TTL
    ) {
      return this.fundingCache.value;
    }
    if (!this.fundingPending) {
      this.fundingPending = this.fetchMergedFunding()
        .then((value) => {
          this.fundingCache = { at: Date.now(), value };
          return value;
        })
        .catch((error) => {
          if (this.fundingCache) {
            this.logger.warn(
              `资金费率历史抓取失败，沿用旧数据：${(error as Error).message}`,
            );
            return this.fundingCache.value;
          }
          throw error;
        })
        .finally(() => {
          this.fundingPending = null;
        });
    }
    return this.fundingPending;
  }

  private async collect(): Promise<SentimentMetrics> {
    const degraded: string[] = [];
    const [fundingHistory, openInterest, longShort] = await Promise.all([
      this.getFundingHistory().catch((error) => {
        degraded.push('资金费率');
        this.logger.warn(`资金费率历史失败：${(error as Error).message}`);
        return { points: [] as FundingPoint[], segments: [] as FundingSegment[] };
      }),
      this.fetchOpenInterest().catch((error) => {
        degraded.push('持仓量');
        this.logger.warn(`持仓量失败：${(error as Error).message}`);
        return [] as OpenInterestPoint[];
      }),
      this.fetchLongShort().catch((error) => {
        degraded.push('多空比');
        this.logger.warn(`多空比失败：${(error as Error).message}`);
        return [] as LongShortPoint[];
      }),
    ]);

    return {
      funding: fundingHistory.points,
      fundingSegments: fundingHistory.segments,
      openInterest,
      longShort,
      fetchedAt: Date.now(),
      degraded,
    };
  }

  /** 合并 OKX 近期与 Binance 补齐的早期资金费率历史 */
  private async fetchMergedFunding(): Promise<FundingHistory> {
    const okx = await this.fetchOkxFunding();
    const okxStart = okx[0]?.ts ?? null;

    let binance: FundingPoint[] = [];
    const endTs = okxStart ?? Date.now() + FUNDING_INTERVAL_MS;
    if (!okx.length || endTs > FUNDING_START_TS) {
      try {
        binance = await this.fetchBinanceFunding(endTs);
      } catch (error) {
        this.logger.warn(
          `Binance 资金费率历史补齐失败：${(error as Error).message}`,
        );
        if (!okx.length) throw error;
      }
    }

    const okxBuckets = new Set(
      okx.map((point) => Math.floor(point.ts / FUNDING_INTERVAL_MS)),
    );
    const binancePoints = binance.filter(
      (point) => !okxBuckets.has(Math.floor(point.ts / FUNDING_INTERVAL_MS)),
    );

    const segments: FundingSegment[] = [];
    if (binancePoints.length) {
      segments.push({
        source: 'Binance',
        label: 'Binance U 本位 BTCUSDT 永续',
        from: binancePoints[0].ts,
        to: binancePoints[binancePoints.length - 1].ts,
        points: binancePoints.length,
      });
    }
    if (okx.length) {
      segments.push({
        source: 'OKX',
        label: 'OKX BTC-USDT-SWAP 永续',
        from: okx[0].ts,
        to: okx[okx.length - 1].ts,
        points: okx.length,
      });
    }

    return { points: [...binancePoints, ...okx], segments };
  }

  /** OKX 资金费率历史：向后翻页必须用 after=当前最旧时间，接口按时间倒序返回 */
  private async fetchOkxFunding(): Promise<FundingPoint[]> {
    const seen = new Map<number, number>();
    let after: number | null = null;

    for (let page = 0; page < FUNDING_MAX_PAGES; page += 1) {
      const params = new URLSearchParams({
        instId: 'BTC-USDT-SWAP',
        limit: String(FUNDING_PAGE),
      });
      if (after) params.set('after', String(after));

      const rows = await this.request<
        { fundingTime: string; fundingRate: string; realizedRate?: string }[]
      >(`${OKX_BASE}/public/funding-rate-history?${params.toString()}`);

      if (!rows.length) break;
      let oldest: number = after ?? Number.POSITIVE_INFINITY;
      rows.forEach((row) => {
        const ts = Number(row.fundingTime);
        const rate = Number(row.realizedRate ?? row.fundingRate);
        if (!Number.isFinite(ts) || !Number.isFinite(rate)) return;
        seen.set(ts, rate);
        oldest = Math.min(oldest, ts);
      });

      // 没有更早的数据了：最旧时间不再前移
      if (!Number.isFinite(oldest) || oldest === after) break;
      after = oldest;
    }

    return [...seen.entries()]
      .map(([ts, rate]) => ({ ts, rate }))
      .sort((a, b) => a.ts - b.ts);
  }

  /** Binance U 本位 BTCUSDT 永续资金费率历史，从 2025-01-01 补到 OKX 起点之前 */
  private async fetchBinanceFunding(endTs: number): Promise<FundingPoint[]> {
    const seen = new Map<number, FundingPoint>();
    let cursor = FUNDING_START_TS;

    for (let page = 0; page < BINANCE_FUNDING_MAX_PAGES; page += 1) {
      const params = new URLSearchParams({
        symbol: 'BTCUSDT',
        startTime: String(cursor),
        endTime: String(endTs),
        limit: String(BINANCE_FUNDING_PAGE),
      });
      const raw = await this.requestRaw<unknown>(
        `${BINANCE_FUNDING_URL}?${params.toString()}`,
      );
      if (!Array.isArray(raw)) {
        const message =
          raw && typeof raw === 'object' && 'msg' in raw
            ? String((raw as { msg?: unknown }).msg ?? '')
            : '';
        throw new Error(`Binance 返回结构不符合预期${message ? `：${message}` : ''}`);
      }

      const rows = raw as {
        fundingTime?: string | number;
        fundingRate?: string | number;
      }[];
      if (!rows.length) break;

      let newest = cursor;
      rows.forEach((row) => {
        const rawTs = Number(row.fundingTime);
        const rate = Number(row.fundingRate);
        if (!Number.isFinite(rawTs)) return;
        newest = Math.max(newest, rawTs);
        if (!Number.isFinite(rate)) return;
        // Binance 的 fundingTime 带几毫秒执行延迟，归整到所在 8 小时结算边界
        const bucket = Math.floor(rawTs / FUNDING_INTERVAL_MS);
        const ts = bucket * FUNDING_INTERVAL_MS;
        if (ts < FUNDING_START_TS || ts >= endTs) return;
        seen.set(bucket, { ts, rate });
      });

      if (rows.length < BINANCE_FUNDING_PAGE) break;
      if (newest >= endTs || newest <= cursor) break;
      cursor = newest + 1;
    }

    return [...seen.values()].sort((a, b) => a.ts - b.ts);
  }

  /** 持仓量 + 成交额日线，接口只给最近 180 天 */
  private async fetchOpenInterest(): Promise<OpenInterestPoint[]> {
    const rows = await this.request<string[][]>(
      `${OKX_BASE}/rubik/stat/contracts/open-interest-volume?ccy=BTC&period=1D`,
    );
    return rows
      .map(([ts, oiUsd, volumeUsd]) => ({
        ts: Number(ts),
        oiUsd: Number(oiUsd),
        volumeUsd: Number(volumeUsd),
      }))
      .filter(
        (row) =>
          Number.isFinite(row.ts) &&
          Number.isFinite(row.oiUsd) &&
          Number.isFinite(row.volumeUsd),
      )
      .sort((a, b) => a.ts - b.ts);
  }

  /** 多空账户比日线，接口只给最近 180 天 */
  private async fetchLongShort(): Promise<LongShortPoint[]> {
    const rows = await this.request<string[][]>(
      `${OKX_BASE}/rubik/stat/contracts/long-short-account-ratio?ccy=BTC&period=1D`,
    );
    return rows
      .map(([ts, ratio]) => ({ ts: Number(ts), ratio: Number(ratio) }))
      .filter((row) => Number.isFinite(row.ts) && Number.isFinite(row.ratio))
      .sort((a, b) => a.ts - b.ts);
  }

  private async request<T>(url: string): Promise<T> {
    const body = await this.requestRaw<OkxEnvelope<T>>(url);
    if (body.code !== '0') throw new Error(`OKX code ${body.code} ${body.msg ?? ''}`);
    return body.data;
  }

  private async requestRaw<T>(url: string): Promise<T> {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  }
}
