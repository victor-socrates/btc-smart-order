import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchCandlesAround, fetchCandlesBefore } from '@/api/market';
import { timeframeMs } from '@/features/market/lib/timeframes';
import type { Candle, Timeframe } from '@/types/market';

/** 每次向左翻页加载的根数，与首页默认 1000 根一致 */
const PAGE_SIZE = 1000;
/** 前端最多保留的 K 线根数，避免无限翻页把内存和指标计算拖垮 */
const MAX_BARS = 40_000;

interface Options {
  /** 当前周期的基准 K 线（来自 useMarket） */
  candles: Candle[];
  /** 基准数据版本号 */
  dataVersion: number;
  timeframe: Timeframe;
  /** 策略 / 页面标识：变化时丢弃已加载的更早历史，回到当前区间 */
  resetKey: string;
  /** 回测起始时间戳：翻到早于它的 K 线后停止，保证能看到第一笔开仓 */
  targetTs: number | null;
}

interface HistoryState {
  key: string;
  /** 已加载的更早历史（升序，时间戳都早于基准数据） */
  pages: Candle[];
  exhausted: boolean;
}

/** 两个升序数组按时间戳归并，重复时间戳保留 base（更新的一份） */
function mergeCandles(older: Candle[], base: Candle[]): Candle[] {
  if (!older.length) return base;
  const result: Candle[] = new Array(older.length + base.length);
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < older.length || j < base.length) {
    if (j >= base.length || (i < older.length && older[i].timestamp < base[j].timestamp)) {
      result[k++] = older[i++];
    } else if (i >= older.length || base[j].timestamp < older[i].timestamp) {
      result[k++] = base[j++];
    } else {
      result[k++] = base[j++];
      i += 1;
    }
  }
  result.length = k;
  return result;
}

/**
 * 策略页 K 线历史分页：在基准 K 线左侧按需前插更早数据。
 * - 切换策略（resetKey）或切换周期时清空已加载历史，回到当前区间；
 * - 以当前最老一根的时间戳作为 before 锚点，服务端返回更早的连续 K 线，天然不重复；
 * - 早于回测起始（targetTs）后停止，避免无意义地一直翻到交易所最早数据。
 */
export function useChartHistory({
  candles,
  dataVersion,
  timeframe,
  resetKey,
  targetTs,
}: Options) {
  const key = `${resetKey}:${timeframe}`;
  const [state, setState] = useState<HistoryState>({
    key,
    pages: [],
    exhausted: false,
  });
  const [historyVersion, setHistoryVersion] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const loadingRef = useRef(false);
  const tokenRef = useRef(0);

  // 切换策略或周期：丢弃旧历史并作废进行中的请求
  useEffect(() => {
    if (state.key === key) return;
    tokenRef.current += 1;
    loadingRef.current = false;
    setLoadingOlder(false);
    setState({ key, pages: [], exhausted: false });
  }, [key, state.key]);

  const active = state.key === key ? state : { key, pages: [], exhausted: false };
  const merged = useMemo(
    () => mergeCandles(active.pages, candles),
    [active.pages, candles],
  );
  const mergedRef = useRef(merged);
  mergedRef.current = merged;

  const hasMore = Boolean(
    targetTs !== null &&
      merged.length > 0 &&
      merged.length < MAX_BARS &&
      !active.exhausted &&
      merged[0].timestamp >= targetTs,
  );
  const hasMoreRef = useRef(hasMore);
  hasMoreRef.current = hasMore;
  const targetRef = useRef(targetTs);
  targetRef.current = targetTs;
  const timeframeRef = useRef(timeframe);
  timeframeRef.current = timeframe;
  const keyRef = useRef(key);
  keyRef.current = key;
  const baseCountRef = useRef(candles.length);
  baseCountRef.current = candles.length;

  const loadOlder = useCallback(() => {
    if (loadingRef.current || !hasMoreRef.current) return;
    const list = mergedRef.current;
    if (!list.length) return;
    const before = list[0].timestamp;
    const requestKey = keyRef.current;
    const token = ++tokenRef.current;
    loadingRef.current = true;
    setLoadingOlder(true);

    void (async () => {
      try {
        const response = await fetchCandlesBefore(
          timeframeRef.current,
          PAGE_SIZE,
          before,
        );
        if (token !== tokenRef.current || requestKey !== keyRef.current) return;

        const older = response.candles
          .filter((candle) => Number.isFinite(candle.timestamp) && candle.timestamp < before)
          .sort((a, b) => a.timestamp - b.timestamp);

        if (!older.length) {
          setState((prev) => {
            const base = prev.key === requestKey ? prev : { key: requestKey, pages: [], exhausted: false };
            return { ...base, exhausted: true };
          });
          return;
        }

        setState((prev) => {
          const base = prev.key === requestKey ? prev : { key: requestKey, pages: [], exhausted: false };
          const seen = new Set(base.pages.map((candle) => candle.timestamp));
          const nextPages = [
            ...older.filter((candle) => !seen.has(candle.timestamp)),
            ...base.pages,
          ];
          const target = targetRef.current;
          const oldest = nextPages[0]?.timestamp ?? before;
          const done = target !== null && oldest < target;
          return {
            key: requestKey,
            pages: nextPages,
            exhausted: done || nextPages.length + baseCountRef.current >= MAX_BARS,
          };
        });
        setHistoryVersion((value) => value + 1);
      } catch {
        // 单次加载失败保留已有数据，下次滑到左端还会重试
      } finally {
        if (token === tokenRef.current) {
          loadingRef.current = false;
          setLoadingOlder(false);
        }
      }
    })();
  }, []);

  /**
   * 确保目标时间戳附近存在 K 线数据（用于成交明细点击定位）：
   * 已加载数据覆盖该时刻则直接返回；否则向服务端请求一段以该时刻为中心的窗口，
   * 并入当前历史分段（与既有分页 / 基准数据按时间戳归并去重）。
   */
  const ensureTimestamp = useCallback(async (ts: number): Promise<void> => {
    const span = timeframeMs(timeframeRef.current);
    const covers = (list: Candle[]) => {
      if (!list.length) return false;
      if (ts < list[0].timestamp || ts > list[list.length - 1].timestamp + span) {
        return false;
      }
      let lo = 0;
      let hi = list.length - 1;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (list[mid].timestamp <= ts) lo = mid;
        else hi = mid - 1;
      }
      // 目标前后都要留足 K 线，否则即使已加载也无法把它滚到图表正中央
      return (
        ts - list[lo].timestamp < span &&
        lo >= 200 &&
        list.length - 1 - lo >= 200
      );
    };
    if (covers(mergedRef.current)) return;

    const requestKey = keyRef.current;
    const token = ++tokenRef.current;
    loadingRef.current = true;
    setLoadingOlder(true);
    try {
      const response = await fetchCandlesAround(
        timeframeRef.current,
        PAGE_SIZE,
        ts,
      );
      if (token !== tokenRef.current || requestKey !== keyRef.current) return;
      const windowCandles = response.candles
        .filter((candle) => Number.isFinite(candle.timestamp))
        .sort((a, b) => a.timestamp - b.timestamp);
      if (!windowCandles.length) return;
      setState((prev) => {
        const base =
          prev.key === requestKey
            ? prev
            : { key: requestKey, pages: [], exhausted: false };
        const seen = new Set(base.pages.map((candle) => candle.timestamp));
        const nextPages = [
          ...base.pages,
          ...windowCandles.filter((candle) => !seen.has(candle.timestamp)),
        ].sort((a, b) => a.timestamp - b.timestamp);
        return { ...base, pages: nextPages };
      });
      setHistoryVersion((value) => value + 1);
    } catch {
      // 单次定位窗口加载失败不改变现有数据，用户可再次点击重试
    } finally {
      if (token === tokenRef.current) {
        loadingRef.current = false;
        setLoadingOlder(false);
      }
    }
  }, []);

  return {
    candles: merged,
    /** 基准版本或历史分页变化时都要让图表重新同步数据 */
    dataVersion: `${key}|${dataVersion}|${historyVersion}`,
    loadingOlder,
    hasOlder: hasMore,
    loadOlder,
    ensureTimestamp,
  };
}
