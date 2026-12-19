import type { ConnState } from '@/types/market';

/** AICoin 盘面不做千分位，价格保留 1 位小数 */
export function formatPrice(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? value.toFixed(1)
    : '--';
}

export function formatSignedPercent(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`;
}

export function formatCompact(
  value: number | null | undefined,
  unit: string,
): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
  if (value >= 1e8) return `${(value / 1e8).toFixed(2)} 亿 ${unit}`;
  if (value >= 1e4) return `${(value / 1e4).toFixed(2)} 万 ${unit}`;
  return `${value.toFixed(2)} ${unit}`;
}

export const CONN_LABEL: Record<ConnState, string> = {
  connecting: '连接中',
  live: '实时推送',
  reconnecting: '重连中',
  error: '连接异常',
};
