import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchCandles, fetchMarketSource, fetchTicker } from '@/api/market';
import { timeframeMs } from '@/features/market/lib/timeframes';
import type { Candle, ConnState, Timeframe, Ticker } from '@/types/market';

export const BAR_COUNT = 1000;

interface StreamTrade {
  price: number;
  size: number;
  ts: number;
}

/** 月线 / 季线 / 年线按自然月切分，避免用固定毫秒桶导致最后一根无法更新 */
function isSameCalendarBucket(
  timeframe: Timeframe,
  left: number,
  right: number,
): boolean {
  const a = new Date(left);
  const b = new Date(right);
  if (a.getFullYear() !== b.getFullYear()) return false;
  if (timeframe === '1Y') return true;
  if (timeframe === '1Q') {
    return Math.floor(a.getMonth() / 3) === Math.floor(b.getMonth() / 3);
  }
  return a.getMonth() === b.getMonth();
}

export function useMarket() {
  const [timeframe, setTimeframeState] = useState<Timeframe>('15m');
  const [candles, setCandles] = useState<Candle[]>([]);
  const [dataVersion, setDataVersion] = useState(0);
  const [connState, setConnState] = useState<ConnState>('connecting');
  const [liveTicker, setLiveTicker] = useState<Ticker | null>(null);

  const timeframeRef = useRef(timeframe);
  timeframeRef.current = timeframe;

  const sourceQuery = useQuery({
    queryKey: ['market', 'source'],
    queryFn: fetchMarketSource,
    staleTime: 60_000,
  });

  const candlesQuery = useQuery({
    queryKey: ['market', 'candles', timeframe],
    queryFn: () => fetchCandles(timeframe, BAR_COUNT),
    staleTime: 15_000,
  });

  const tickerQuery = useQuery({
    queryKey: ['market', 'ticker'],
    queryFn: fetchTicker,
    refetchInterval: 20_000,
  });

  // 历史 K 线落到本地状态：SSE 只增量改最后一根，避免整屏重绘
  useEffect(() => {
    if (!candlesQuery.data) return;
    setCandles(candlesQuery.data.candles);
    setDataVersion((version) => version + 1);
  }, [candlesQuery.data]);

  // 实时推送：服务端 SSE 转发交易所逐笔成交与 24h 行情
  useEffect(() => {
    const stream = new EventSource('/api/market/stream');

    const onOpen = () => setConnState('live');
    const onError = () => setConnState('reconnecting');

    const onState = (event: MessageEvent) => {
      setConnState(JSON.parse(event.data as string) as ConnState);
    };

    const onTicker = (event: MessageEvent) => {
      setLiveTicker(JSON.parse(event.data as string) as Ticker);
    };

    const onTrade = (event: MessageEvent) => {
      const trade = JSON.parse(event.data as string) as StreamTrade;
      const current = timeframeRef.current;

      setCandles((prev) => {
        if (!prev.length) return prev;
        const last = prev[prev.length - 1];
        const next = prev.slice();

        const calendar = current === '1M' || current === '1Q' || current === '1Y';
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

    stream.addEventListener('open', onOpen);
    stream.addEventListener('error', onError);
    stream.addEventListener('state', onState);
    stream.addEventListener('ticker', onTicker);
    stream.addEventListener('trade', onTrade);

    return () => {
      stream.removeEventListener('open', onOpen);
      stream.removeEventListener('error', onError);
      stream.removeEventListener('state', onState);
      stream.removeEventListener('ticker', onTicker);
      stream.removeEventListener('trade', onTrade);
      stream.close();
    };
  }, []);

  const setTimeframe = useCallback((next: Timeframe) => {
    if (timeframeRef.current === next) return;
    timeframeRef.current = next;
    setCandles([]);
    setTimeframeState(next);
  }, []);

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
