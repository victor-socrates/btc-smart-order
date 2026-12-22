import type { ConnState } from '@/types/market';

/**
 * 全站唯一的数值格式化入口。
 * 取值链路上的数字随时可能是 undefined / null / NaN / ±Infinity：
 * 新 K 线刚开出、指标还没算完、回测或信号数据还没返回、SSE 首帧、切周期瞬间都会出现。
 * 这类值直接 .toFixed() 会抛 TypeError 并把整棵 React 树打掉（白屏），所以统一在这里兜底成占位符。
 */
export function fixed(
  value: number | null | undefined,
  digits = 1,
  fallback = '--',
): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? value.toFixed(digits)
    : fallback;
}

/** 同上，但正数补 "+"，用于涨跌幅、盈亏这类带方向的数值 */
export function fixedSigned(
  value: number | null | undefined,
  digits = 2,
  fallback = '--',
): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return `${value >= 0 ? '+' : ''}${value.toFixed(digits)}`;
}

/** AICoin 盘面不做千分位，价格保留 1 位小数 */
export function formatPrice(value: number | null | undefined): string {
  return fixed(value, 1);
}

export function formatSignedPercent(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
  return `${fixedSigned(value, 2)}%`;
}

export function formatCompact(
  value: number | null | undefined,
  unit: string,
): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
  if (value >= 1e8) return `${fixed(value / 1e8, 2)} 亿 ${unit}`;
  if (value >= 1e4) return `${fixed(value / 1e4, 2)} 万 ${unit}`;
  return `${fixed(value, 2)} ${unit}`;
}

export const CONN_LABEL: Record<ConnState, string> = {
  connecting: '连接中',
  live: '实时推送',
  reconnecting: '重连中',
  error: '连接异常',
};

/**
 * 平均开仓间隔 = 区间总时长 / 开仓次数。
 * 超过 24 小时用「天」做主单位，否则用「小时」；另一个单位放在提示里，避免只说一个口径看不出量级。
 */
export function openInterval(
  from: number | null | undefined,
  to: number | null | undefined,
  count: number,
): { value: string; hint: string } {
  if (!from || !to || to <= from || count <= 0) {
    return { value: '--', hint: '没有开仓记录' };
  }
  const hours = (to - from) / 3_600_000 / count;
  const days = hours / 24;
  return hours >= 24
    ? { value: `${fixed(days, 2)} 天`, hint: `≈ ${fixed(hours, 1)} 小时 / 仓` }
    : { value: `${fixed(hours, 1)} 小时`, hint: `≈ ${fixed(days, 2)} 天 / 仓` };
}
