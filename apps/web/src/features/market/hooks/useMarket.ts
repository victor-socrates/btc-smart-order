import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchCandles,
  fetchCandlesBefore,
  fetchMarketSource,
  fetchTicker,
} from '@/api/market';
import { timeframeMs } from '@/features/market/lib/timeframes';
import { usePreferences } from '@/stores/preferences';
import type { Candle, ConnState, Timeframe, Ticker } from '@/types/market';

/**
 * 默认载入的 K 线根数：1600 根可覆盖 EMA1280 等长周期均线的预热窗口
 * （EMA1280 需要 1280 根才算出第一个值），并让首屏默认展示的最近 300 根都有值。
 */
export const BAR_COUNT = 1600;
/**
 * 首屏先只请求一页（交易所单页上限 300 根），数据一到就先渲染；
 * 剩余根数由后台按时间锚点向前分页补齐，再拼接进图表。
 */
const FIRST_BATCH = Math.min(300, BAR_COUNT);

interface StreamTrade {
  price: number;
  size: number;
  ts: number;
}

/** 月线 / 年线按自然月切分，避免用固定毫秒桶导致最后一根无法更新 */
function isSameCalendarBucket(
  timeframe: Timeframe,
  left: number,
  right: number,
): boolean {
  const a = new Date(left);
  const b = new Date(right);
  if (a.getFullYear() !== b.getFullYear()) return false;
  if (timeframe === '1Y') return true;
  return a.getMonth() === b.getMonth();
}

export function useMarket() {
  const timeframe = usePreferences((state) => state.timeframe);
  const setStoredTimeframe = usePreferences((state) => state.setTimeframe);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [dataVersion, setDataVersion] = useState(0);
  const [connState, setConnState] = useState<ConnState>('connecting');
  const [liveTicker, setLiveTicker] = useState<Ticker | null>(null);

  const timeframeRef = useRef(timeframe);
  timeframeRef.current = timeframe;
  const loadTokenRef = useRef(0);

  const sourceQuery = useQuery({
    queryKey: ['market', 'source'],
    queryFn: fetchMarketSource,
    staleTime: 60_000,
  });

  const candlesQuery = useQuery({
    queryKey: ['market', 'candles', timeframe],
    queryFn: () => fetchCandles(timeframe, FIRST_BATCH),
    staleTime: 15_000,
  });

  const tickerQuery = useQuery({
    queryKey: ['market', 'ticker'],
    queryFn: fetchTicker,
    refetchInterval: 20_000,
  });

  // 历史 K 线落到本地状态：SSE 只增量改最后一根，避免整屏重绘。
  // 首屏只等第一页；更早的 K 线在后台逐页补齐，每来一页就前插合并并推进版本号。
  useEffect(() => {
    const data = candlesQuery.data;
    if (!data) return;

    const firstBatch = data.candles;
    setCandles(firstBatch);
    setDataVersion((version) => version + 1);

    if (!firstBatch.length || firstBatch.length >= BAR_COUNT) return;
    const token = ++loadTokenRef.current;
    let cancelled = false;
    let oldest = firstBatch[0].timestamp;
    let loaded = firstBatch.length;

    void (async () => {
      while (!cancelled && loaded < BAR_COUNT) {
        const limit = Math.min(FIRST_BATCH, BAR_COUNT - loaded);
        let response: Awaited<ReturnType<typeof fetchCandlesBefore>>;
        try {
          response = await fetchCandlesBefore(timeframe, limit, oldest);
        } catch {
          // 补齐失败保留已渲染的 K 线，下次刷新再取
          break;
        }
        if (cancelled || token !== loadTokenRef.current) return;

        const older = response.candles
          .filter((candle) => Number.isFinite(candle.timestamp) && candle.timestamp < oldest)
          .sort((a, b) => a.timestamp - b.timestamp);
        if (!older.length) break;

        oldest = older[0].timestamp;
        loaded += older.length;
        setCandles((prev) => {
          if (!prev.length) return older;
          const prevFirst = prev[0].timestamp;
          const uniqueOlder = older.filter((candle) => candle.timestamp < prevFirst);
          if (!uniqueOlder.length) return prev;
          const merged = [...uniqueOlder, ...prev];
          return merged.length > BAR_COUNT
            ? merged.slice(merged.length - BAR_COUNT)
            : merged;
        });
        setDataVersion((version) => version + 1);
      }
    })();

    return () => {
      cancelled = true;
      loadTokenRef.current += 1;
    };
  }, [candlesQuery.data, timeframe]);

  // 实时推送：服务端 SSE 转发交易所逐笔成交与 24h 行情
  useEffect(() => {
    let stream: EventSource | null = null;
    let lastMessageAt = Date.now();

    const onOpen = () => {
      lastMessageAt = Date.now();
      setConnState('live');
    };
    const onError = () => setConnState('reconnecting');

    const onState = (event: MessageEvent) => {
      setConnState(JSON.parse(event.data as string) as ConnState);
    };

    const onTicker = (event: MessageEvent) => {
      lastMessageAt = Date.now();
      setLiveTicker(JSON.parse(event.data as string) as Ticker);
    };

    const onTrade = (event: MessageEvent) => {
      lastMessageAt = Date.now();
      const trade = JSON.parse(event.data as string) as StreamTrade;
      const current = timeframeRef.current;

      setCandles((prev) => {
        if (!prev.length) return prev;
        const last = prev[prev.length - 1];
        const next = prev.slice();

        const calendar = current === '1M' || current === '1Y';
        const interval = timeframeMs(current);
        const bucket = Math.floor(trade.ts / interval) * interval;
        const sameBucket = calendar
          ? isSameCalendarBucket(current, last.timestamp, trade.ts)
          : bucket === last.timestamp;

        if (sameBucket || (calendar && bucket < last.timestamp)) {
          next[next.length - 1] = {
            ...last,
            close: trade.price,
            high: Math.max(last.high, trade.price),
            low: Math.min(last.low, trade.price),
            volume: last.volume + trade.size,
          };
        } else if (bucket > last.timestamp) {
          next.push({
            timestamp: bucket,
            open: trade.price,
            high: trade.price,
            low: trade.price,
            close: trade.price,
            volume: trade.size,
          });
          if (next.length > BAR_COUNT) next.splice(0, next.length - BAR_COUNT);
        }

        return next;
      });
    };

    const onHeartbeat = () => {
      lastMessageAt = Date.now();
    };

    const attach = () => {
      const source = new EventSource('/api/market/stream');
      stream = source;
      source.addEventListener('open', onOpen);
      source.addEventListener('error', onError);
      source.addEventListener('state', onState);
      source.addEventListener('ticker', onTicker);
      source.addEventListener('trade', onTrade);
      source.addEventListener('heartbeat', onHeartbeat);
    };

    const detach = () => {
      const current = stream;
      if (!current) return;
      current.removeEventListener('open', onOpen);
      current.removeEventListener('error', onError);
      current.removeEventListener('state', onState);
      current.removeEventListener('ticker', onTicker);
      current.removeEventListener('trade', onTrade);
      current.removeEventListener('heartbeat', onHeartbeat);
      current.close();
      stream = null;
    };

    attach();

    // EventSource 在 TCP 半开时不会触发 error，会一直停在 open 状态收不到数据；
    // 服务端每 15s 发一次心跳，超过 45s 完全没有消息就强制重建连接
    const watchdog = window.setInterval(() => {
      if (Date.now() - lastMessageAt < 45_000) return;
      detach();
      lastMessageAt = Date.now();
      setConnState('reconnecting');
      attach();
    }, 10_000);

    return () => {
      window.clearInterval(watchdog);
      detach();
    };
  }, []);
  const setTimeframe = useCallback(
    (next: Timeframe) => {
      if (timeframeRef.current === next) return;
      timeframeRef.current = next;
      loadTokenRef.current += 1;
      setCandles([]);
      setStoredTimeframe(next);
    },
    [setStoredTimeframe],
  );

  const reload = useCallback(() => {
    void candlesQuery.refetch();
    void tickerQuery.refetch();
  }, [candlesQuery, tickerQuery]);

  const source = sourceQuery.data ?? null;
  const ticker = liveTicker ?? tickerQuery.data?.ticker ?? null;

  return {
    source,
    timeframe,
    setTimeframe,
    candles,
    ticker,
    connState,
    loading: candlesQuery.isPending,
    error: candlesQuery.error
      ? `K 线加载失败：${(candlesQuery.error as Error).message}`
      : null,
    fallbackNote: source?.degraded.length
      ? `${source.degraded.join('、')} 不可用，已降级`
      : '',
    dataVersion,
    reload,
  };
}
