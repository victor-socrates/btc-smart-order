import { z } from 'zod';
import { TIMEFRAMES } from '../types';

/** GET /api/market/candles 的查询参数 */
export const candlesQuerySchema = z.object({
  timeframe: z.enum(TIMEFRAMES).default('15m'),
  // 默认 1000 根；交易所单页上限只有 300，服务端会按时间锚点回溯翻页拼够
  limit: z.coerce.number().int().min(50).max(1000).default(1000),
});

export type CandlesQuery = z.infer<typeof candlesQuerySchema>;
