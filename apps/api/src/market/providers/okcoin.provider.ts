import { createOkxLikeProvider } from './okx-like.provider';

/** OKCoin 的 BTC/USDT 永续（AICoin 图表对应标的） */
export const okcoinProvider = createOkxLikeProvider({
  id: 'okcoin',
  label: 'OKCoin',
  restBase: 'https://www.okcoin.com/api/v5',
  wsUrl: 'wss://ws.okcoin.com:8443/ws/v5/public',
  instId: 'BTC-USDT-SWAP',
});
