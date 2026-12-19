import { createOkxLikeProvider } from './okx-like.provider';

/** OKX 的 BTC/USDT 永续，与 OKCoin 同一合约，作为降级源 */
export const okxProvider = createOkxLikeProvider({
  id: 'okx',
  label: 'OKX',
  restBase: 'https://www.okx.com/api/v5',
  wsUrl: 'wss://ws.okx.com:8443/ws/v5/public',
  instId: 'BTC-USDT-SWAP',
});
