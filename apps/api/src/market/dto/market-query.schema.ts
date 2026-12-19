import { z } from 'zod';
import { TIMEFRAMES } from '../types';

/** GET /api/market/candles 的查询参数 */
export const candlesQuerySchema = z.object({
  timeframe: z.enum(TIMEFRAMES).default('15m'),
  limit: z.coerce.number().int().min(50).max(1000).default(500),
});

export type CandlesQuery = z.infer<typeof candlesQuerySchema>;
