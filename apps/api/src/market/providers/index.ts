import type { MarketProvider } from '../types';
import { okcoinProvider } from './okcoin.provider';
import { okxProvider } from './okx.provider';

/**
 * 数据源优先级：按顺序探测，第一个能返回行情的源生效，失败自动降级到下一个。
 * 标的是 BTC/USDT 永续合约，OKCoin 与 OKX 为同一合约，避免与现货口径混用。
 *
 * 切到 AiCoin 时，把 aicoinProvider 放到数组第一位即可。
 */
export const MARKET_PROVIDERS: MarketProvider[] = [okcoinProvider, okxProvider];

export { aicoinProvider } from './aicoin.provider';
