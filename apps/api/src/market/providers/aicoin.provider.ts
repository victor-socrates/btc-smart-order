import type { MarketProvider } from '../types';

/**
 * AiCoin 数据源占位实现。
 *
 * 将来接入 AiCoin 时，只需要在本文件补全三个方法（保持 Candle / Ticker 结构不变），
 * 再把 providers/index.ts 里 MARKET_PROVIDERS 的第一项换成 aicoinProvider。
 * 控制器、SSE 通道与前端图表代码都无需改动。
 */
function notImplemented(): never {
  throw new Error('AiCoin 数据源尚未接入，请补全 providers/aicoin.provider.ts');
}

export const aicoinProvider: MarketProvider = {
  id: 'aicoin',
  label: 'AiCoin',
  instId: 'BTC-USDT-SWAP',
  stream: { wsUrl: '', instId: 'BTC-USDT-SWAP' },
  // 接入时需实现带 endTime 时间锚点的向前分页，签名与 okx-like.provider 保持一致
  fetchCandles: (): Promise<never> => Promise.reject(notImplemented()),
  fetchTicker: (): Promise<never> => Promise.reject(notImplemented()),
  getContractValue: (): Promise<never> => Promise.reject(notImplemented()),
};
