import { useCallback, useEffect, useRef, useState } from 'react';

export interface TradeFocusRequest {
  ts: number;
  nonce: number;
}

/**
 * 成交明细点击定位：记录选中行、滚动到 K 线区块，
 * 并在目标时间附近数据就绪后让图表把该时间居中。
 */
export function useTradeFocus(
  ensureTimestamp: (ts: number) => Promise<void>,
  resetKey: string,
) {
  const [selectedTradeId, setSelectedTradeId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<TradeFocusRequest | null>(
    null,
  );
  const chartSectionRef = useRef<HTMLElement | null>(null);
  const nonceRef = useRef(0);
  const requestRef = useRef(0);

  useEffect(() => {
    requestRef.current += 1;
    setSelectedTradeId(null);
    setFocusRequest(null);
  }, [resetKey]);

  const focusTrade = useCallback(
    async (id: string, ts: number) => {
      const request = ++requestRef.current;
      setSelectedTradeId(id);
      chartSectionRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
      await ensureTimestamp(ts);
      if (request !== requestRef.current) return;
      nonceRef.current += 1;
      setFocusRequest({ ts, nonce: nonceRef.current });
    },
    [ensureTimestamp],
  );

  return { chartSectionRef, selectedTradeId, focusRequest, focusTrade };
}
