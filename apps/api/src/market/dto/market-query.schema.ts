import { z } from 'zod';
import { TIMEFRAMES } from '../types';

/** GET /api/market/candles 的查询参数 */
export const candlesQuerySchema = z.object({
  timeframe: z.enum(TIMEFRAMES).default('15m'),
  // 默认 1000 根；交易所单页上限只有 300，服务端会按时间锚点回溯翻页拼够
  limit: z.coerce.number().int().min(50).max(1000).default(1000),
  // 历史分页锚点（毫秒）：只返回早于该时刻的 K 线，用于策略页向左追溯
  before: z.coerce.number().int().positive().optional(),
  // 定位锚点（毫秒）：返回以该时刻为中心的一段连续 K 线，用于成交明细点击定位
  around: z.coerce.number().int().positive().optional(),
});

export type CandlesQuery = z.infer<typeof candlesQuerySchema>;

/** GET /api/market/closed-bar 的查询参数：只取最新一根已收盘 K 线 */
export const closedBarQuerySchema = z.object({
  timeframe: z.enum(TIMEFRAMES).default('15m'),
});

export type ClosedBarQuery = z.infer<typeof closedBarQuerySchema>;
