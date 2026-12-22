export const DAY_MS = 24 * 60 * 60_000;

/**
 * 自然年起点：当年 1 月 1 日 00:00（本地时区）。
 * yearsBack = 0：当年自然年（1 月 1 日 → 今天，逐日自动追加到年底）；
 * yearsBack = 1：两年窗口（去年 1 月 1 日 → 今天，当前即 2025-01-01 起）。
 */
export function naturalYearStart(now: number, yearsBack = 0): number {
  const date = new Date(now);
  return new Date(date.getFullYear() - yearsBack, 0, 1, 0, 0, 0, 0).getTime();
}

/** 窗口展示天数：按起始时刻到最后已收盘 K 线向上取整，至少 1 天 */
export function windowDays(from: number, to: number): number {
  return Math.max(1, Math.ceil((to - from) / DAY_MS));
}
