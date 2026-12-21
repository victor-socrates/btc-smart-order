import { Injectable, Logger } from '@nestjs/common';

/** 资金费率结算点（8 小时一次） */
export interface FundingPoint {
  ts: number;
  rate: number;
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
  openInterest: OpenInterestPoint[];
  longShort: LongShortPoint[];
  fetchedAt: number;
  /** 本次抓取失败的接口，回测里会说明覆盖缺口 */
  degraded: string[];
}

const OKX_BASE = 'https://www.okx.com/api/v5';
const TIMEOUT_MS = 15_000;
const CACHE_TTL = 30 * 60_000;
/** 资金费率历史每页上限 100 条，接口只保留约 3 页 */
const FUNDING_PAGE = 100;
const FUNDING_MAX_PAGES = 4;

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

  private async collect(): Promise<SentimentMetrics> {
    const degraded: string[] = [];
    const [funding, openInterest, longShort] = await Promise.all([
      this.fetchFunding().catch((error) => {
        degraded.push('资金费率');
        this.logger.warn(`资金费率历史失败：${(error as Error).message}`);
        return [] as FundingPoint[];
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

    return { funding, openInterest, longShort, fetchedAt: Date.now(), degraded };
  }

  /** 资金费率历史：向后翻页必须用 after=当前最旧时间，接口按时间倒序返回 */
  private async fetchFunding(): Promise<FundingPoint[]> {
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
    const response = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as OkxEnvelope<T>;
    if (body.code !== '0') throw new Error(`OKX code ${body.code} ${body.msg ?? ''}`);
    return body.data;
  }
}
