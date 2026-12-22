import { Injectable, Logger } from '@nestjs/common';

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

export interface MarketPulse {
  fearGreed: FearGreedSnapshot | null;
  longShort: LongShortSnapshot | null;
  /** 本次抓取失败的字段 */
  degraded: string[];
}

const FNG_URL = 'https://api.alternative.me/fng/?limit=1';
const OKX_RATIO_URL =
  'https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=BTC&period=1H';
const TIMEOUT_MS = 10_000;
/** 恐惧贪婪按天更新，10 分钟刷新足够 */
const FNG_TTL = 10 * 60_000;
/** 多空比按小时出档，1 分钟刷新足够 */
const RATIO_TTL = 60_000;

const FNG_LABEL: Record<string, string> = {
  'Extreme Fear': '极度恐惧',
  Fear: '恐惧',
  Neutral: '中性',
  Greed: '贪婪',
  'Extreme Greed': '极度贪婪',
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
  private ratioCache: { at: number; value: LongShortSnapshot } | null = null;
  private fngPending: Promise<FearGreedSnapshot | null> | null = null;
  private ratioPending: Promise<LongShortSnapshot | null> | null = null;

  /** 两个来源互相独立：任一失败只留空对应位置，不抛错整页 */
  async get(): Promise<MarketPulse> {
    const degraded: string[] = [];
    const [fearGreed, longShort] = await Promise.all([
      this.fearGreed(degraded),
      this.longShort(degraded),
    ]);
    return { fearGreed, longShort, degraded };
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

  private async fetchFearGreed(): Promise<FearGreedSnapshot> {
    const response = await fetch(FNG_URL, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const body = (await response.json()) as {
      data?: {
        value?: string;
        value_classification?: string;
        timestamp?: string;
      }[];
    };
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
    const response = await fetch(OKX_RATIO_URL, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const body = (await response.json()) as OkxEnvelope<string[][]>;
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
}
