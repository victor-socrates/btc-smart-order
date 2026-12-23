import type { ChartMarker } from '@/features/market/components/ChartPanel';
import type { SimFloatingPosition, SimTrade } from '@/types/backtest';

/**
 * 回测成交转 K 线标记：已平仓成交 + 当前未平仓位（open=true）。
 * 未平仓位以最后一根已收盘 K 线为终点画持有虚线，保证当前持仓在图上可见。
 */
export function buildChartMarkers(
  trades: SimTrade[],
  floating: SimFloatingPosition | null,
  lastBarTs: number | null,
): ChartMarker[] {
  const markers: ChartMarker[] = trades.map((trade) => ({
    id: trade.id,
    side: trade.side,
    entryTs: trade.entryTs,
    entryPrice: trade.entryPrice,
    exitTs: trade.exitTs,
    exitPrice: trade.exitPrice,
    pnl: trade.pnl,
    notes: trade.entryNotes,
    market: trade.market ?? null,
    reason: trade.reason,
    pnlPct: trade.pnlPct,
  }));

  if (floating) {
    // 未平仓位的终点：最后一根已收盘 K 线（缺失时回退到开仓那根）
    const endTs = Math.max(floating.entryTs, lastBarTs ?? floating.entryTs);
    markers.push({
      id: `open-${floating.side}-${floating.entryTs}`,
      side: floating.side,
      entryTs: floating.entryTs,
      entryPrice: floating.entryPrice,
      exitTs: endTs,
      exitPrice: floating.lastPrice,
      pnl: floating.pnl,
      notes: floating.entryNotes,
      market: floating.market ?? null,
      pnlPct: floating.pnlPct,
      open: true,
    });
  }

  return markers;
}
