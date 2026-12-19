import type { ConnState, Ticker } from '@/types/market';
import {
  CONN_LABEL,
  formatCompact,
  formatPrice,
  formatSignedPercent,
} from '@/features/market/lib/format';

interface Props {
  ticker: Ticker | null;
  connState: ConnState;
  sourceLabel: string;
  fallbackNote: string;
}

export function TopBar({ ticker, connState, sourceLabel, fallbackNote }: Props) {
  const change = ticker?.changePercent ?? 0;
  const direction = change >= 0 ? 'up' : 'down';

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark">AICoin</span>
        <span className="brand-sub">行情终端</span>
      </div>

      <div className="symbol">
        <div className="symbol-name">BTC/USDT</div>
        <div className="symbol-tag">
          {sourceLabel} USDT永续
          {fallbackNote ? <em className="fallback">（{fallbackNote}）</em> : null}
        </div>
      </div>

      <div className="price-block">
        <span className={`last-price ${direction}`}>{formatPrice(ticker?.last)}</span>
        <span className={`change-pill ${direction}`}>
          {formatSignedPercent(ticker?.changePercent)}
        </span>
      </div>

      <div className="stats">
        <div className="stat">
          <span className="stat-label">24h 最高</span>
          <span className="stat-value up">{formatPrice(ticker?.high24h)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">24h 最低</span>
          <span className="stat-value down">{formatPrice(ticker?.low24h)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">24h 成交量</span>
          <span className="stat-value">{formatCompact(ticker?.volume24h, 'BTC')}</span>
        </div>
        <div className="stat">
          <span className="stat-label">24h 成交额</span>
          <span className="stat-value">
            {formatCompact(ticker?.quoteVolume24h, 'USDT')}
          </span>
        </div>
      </div>

      <div className={`conn ${connState}`}>
        <span className="dot" />
        {CONN_LABEL[connState]}
      </div>
    </header>
  );
}
