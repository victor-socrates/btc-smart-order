import type { Candle, MarketProvider, Timeframe, Ticker } from '../types';
import { aggregateCandles, getTimeframeSpec } from '../timeframes';

/** 公开行情统一 6 秒超时，避免不可达域名把接口拖死（如 OKCoin 在当前网络不可达） */
const REQUEST_TIMEOUT_MS = 6_000;
const MAX_PAGE_SIZE = 300;
/** 深度历史接口同样 300 根一页，但只对更早的数据生效 */
const HISTORY_PAGE_SIZE = 300;

export interface OkxLikeConfig {
  id: string;
  label: string;
  restBase: string;
  wsUrl: string;
  instId: string;
}

interface OkxEnvelope<T> {
  code: string;
  msg?: string;
  data?: T;
}

interface TickerRow {
  last: string;
  open24h: string;
  high24h: string;
  low24h: string;
  vol24h: string;
  volCcy24h: string;
  ts: string;
}

/**
 * 用同一套 v5 协议生成供应商实现，OKCoin 与 OKX 只是域名与标的参数不同。
 * 标的走永续合约（BTC-USDT-SWAP），成交量统一换算成基础币（BTC）。
 */
export function createOkxLikeProvider(config: OkxLikeConfig): MarketProvider {
  const { id, label, restBase, wsUrl, instId } = config;

  let contractValue: number | null = null;
  let contractValueTask: Promise<number> | null = null;

  async function request<T>(path: string, params?: Record<string, string>): Promise<T> {
    const url = new URL(`${restBase}${path}`);
    Object.entries(params ?? {}).forEach(([key, value]) => {
      url.searchParams.set(key, value);
    });

    const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${label} 接口 HTTP ${res.status}`);

    const json = (await res.json()) as OkxEnvelope<T>;
    if (json.code !== '0') {
      throw new Error(`${label} 接口 ${json.code} ${json.msg ?? ''}`.trim());
    }
    if (!json.data) throw new Error(`${label} 接口返回空数据`);
    return json.data;
  }

  /**
   * 单页 K 线。`after` 是时间锚点，交易所只返回早于它（不含）的数据。
   * /market/candles 只保留最近约 1440 根，更早的历史必须走 /market/history-candles。
   */
  async function fetchCandlePage(
    bar: string,
    limit: number,
    after: number | undefined,
    deep: boolean,
  ): Promise<string[][]> {
    return request<string[][]>(
      deep ? '/market/history-candles' : '/market/candles',
      {
        instId,
        bar,
        limit: String(Math.min(limit, deep ? HISTORY_PAGE_SIZE : MAX_PAGE_SIZE)),
        ...(after ? { after: String(after) } : {}),
      },
    );
  }

  function toTicker(row: TickerRow): Ticker {
    const last = Number(row.last);
    const open24h = Number(row.open24h);
    const baseVolume = Number(row.volCcy24h) || 0;
    return {
      last,
      changePercent: open24h ? ((last - open24h) / open24h) * 100 : 0,
      high24h: Number(row.high24h),
      low24h: Number(row.low24h),
      volume24h: baseVolume,
      quoteVolume24h: baseVolume * last,
      ts: Number(row.ts),
    };
  }

  return {
    id,
    label,
    instId,
    stream: { wsUrl, instId },

    async fetchCandles(
      timeframe: Timeframe,
      limit: number,
      endTime?: number,
    ): Promise<Candle[]> {
      const spec = getTimeframeSpec(timeframe);
      // 目标周期由原生周期聚合而来，因此需要多取 ratio 倍的原生 K 线
      const needed = Math.min(
        Math.ceil(limit * spec.ratio) + (spec.ratio > 1 ? spec.ratio : 0),
        1_200,
      );
      const rows: string[][] = [];
      // 时间锚点：给了 endTime 就从该时刻向前回溯，否则从最新一根开始。
      // 带锚点翻历史页时直接走深度历史接口，避免每页先打一次必然为空的 /market/candles。
      let after = endTime;
      let deep = endTime !== undefined;

      // 单次最多 300 根，用 after 向前翻页
      while (rows.length < needed) {
        const page = await fetchCandlePage(
          spec.native,
          needed - rows.length,
          after,
          deep,
        );

        if (!page.length) {
          // 翻出了最近窗口：换深度历史接口，从同一锚点继续向前取
          if (!deep && after !== undefined) {
            deep = true;
            continue;
          }
          break;
        }

        rows.push(...page);
        const oldest = Number(page[page.length - 1][0]);
        if (!Number.isFinite(oldest) || oldest === after) break;
        after = oldest;
      }

      const unique = new Map<number, Candle>();
      rows.forEach((row) => {
        // [时间, 开, 高, 低, 收, 成交量(张), 成交量(币), 成交额, 是否收盘]
        const candle: Candle = {
          timestamp: Number(row[0]),
          open: Number(row[1]),
          high: Number(row[2]),
          low: Number(row[3]),
          close: Number(row[4]),
          volume: Number(row[6]),
        };
        unique.set(candle.timestamp, candle);
      });

      const sorted = [...unique.values()].sort((a, b) => a.timestamp - b.timestamp);
      return aggregateCandles(sorted, spec).slice(-limit);
    },

    async fetchTicker(): Promise<Ticker> {
      const rows = await request<TickerRow[]>('/market/ticker', { instId });
      const row = rows[0];
      if (!row) throw new Error(`${label} 行情接口返回空数据`);
      return toTicker(row);
    },

    async getContractValue(): Promise<number> {
      if (contractValue !== null) return contractValue;
      if (!contractValueTask) {
        contractValueTask = request<{ ctVal?: string }[]>('/public/instruments', {
          instType: 'SWAP',
          instId,
        })
          .then((rows) => {
            contractValue = Number(rows[0]?.ctVal) || 0.01;
            return contractValue;
          })
          .catch(() => {
            contractValue = 0.01;
            return contractValue;
          })
          .finally(() => {
            contractValueTask = null;
          });
      }
      return contractValueTask;
    },
  };
}
