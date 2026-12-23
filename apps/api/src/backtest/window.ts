export const DAY_MS = 24 * 60 * 60_000;

/** 全站所有策略统一的回测数据起点：2025-01-01 00:00（本地时区） */
export const STRATEGY_START_TS = new Date(2025, 0, 1, 0, 0, 0, 0).getTime();

/** 窗口展示天数：按起始时刻到最后已收盘 K 线向上取整，至少 1 天 */
export function windowDays(from: number, to: number): number {
  return Math.max(1, Math.ceil((to - from) / DAY_MS));
}
