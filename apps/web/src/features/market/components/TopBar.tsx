import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  CircleDollarSign,
  Gauge,
  LoaderCircle,
  Minus,
  Scale,
  TrendingDown,
  TrendingUp,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { Tooltip } from '@/components/Tooltip';
import type { ConnState, Ticker } from '@/types/market';
import type { MarketPulse } from '@/types/pulse';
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
  /** 恐惧贪婪 / 多空账户比；请求失败时为空，位置降级成占位符 */
  pulse: MarketPulse | null;
}

const pad = (value: number) => String(value).padStart(2, '0');

function shortDate(date: string): string {
  // 后端给的是 YYYY-MM-DD，顶栏只留 月-日
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.slice(5) : date;
}

function hourMinute(ts: number): string {
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '--';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 恐惧贪婪的着色：贪婪偏多、恐惧偏空 */
function fearGreedTone(label: string | undefined): 'up' | 'down' | '' {
  if (!label) return '';
  if (label.includes('贪婪')) return 'up';
  if (label.includes('恐惧')) return 'down';
  return '';
}

export function TopBar({
  ticker,
  connState,
  sourceLabel,
  fallbackNote,
  pulse,
}: Props) {
  const change = ticker?.changePercent;
  // 0 或缺失时既不是涨也不是跌，用中性色，避免被当成下跌标红
  const changeDirection: 'up' | 'down' | 'flat' =
    typeof change === 'number' && Number.isFinite(change) && change !== 0
      ? change > 0
        ? 'up'
        : 'down'
      : 'flat';

  // 最新价颜色跟着实时推送走：比上一口价高显示绿色、低显示红色，持平保持上一次方向
  const [priceTone, setPriceTone] = useState<'up' | 'down' | 'flat'>('flat');
  const prevPriceRef = useRef<number | null>(null);

  useEffect(() => {
    const current = ticker?.last;
    if (typeof current !== 'number' || !Number.isFinite(current)) return;
    const previous = prevPriceRef.current;
    prevPriceRef.current = current;
    if (previous === null || current === previous) return;
    setPriceTone(current > previous ? 'up' : 'down');
  }, [ticker?.last]);

  const fearGreed = pulse?.fearGreed ?? null;
  const longShort = pulse?.longShort ?? null;
  const ratioTone: 'up' | 'down' | '' =
    longShort && longShort.ratio !== 1
      ? longShort.ratio > 1
        ? 'up'
        : 'down'
      : '';

  const fearGreedTip = {
    title: '恐惧贪婪指数',
    meta: 'alternative.me',
    sections: [
      {
        label: '当前读数',
        content: fearGreed
          ? `${fearGreed.value} · ${fearGreed.label}`
          : '恐惧贪婪指数暂不可用',
      },
      { label: '数据日期', content: fearGreed ? fearGreed.date : '暂无数据' },
      ...(fearGreed?.stale
        ? [{ label: '状态', content: '本次刷新失败，显示缓存' }]
        : []),
    ],
  };

  const longShortTip = {
    title: '多空账户比 1H',
    meta: 'OKX',
    sections: [
      {
        label: '当前读数',
        content: longShort
          ? `${longShort.ratio.toFixed(2)} · 多 ${longShort.longPct.toFixed(
              1,
            )}% / 空 ${longShort.shortPct.toFixed(1)}%`
          : 'OKX 多空账户比暂不可用',
      },
      {
        label: '数据周期',
        content: longShort
          ? `${longShort.period} · ${hourMinute(longShort.ts)}`
          : '暂无数据',
      },
      ...(longShort?.stale
        ? [{ label: '状态', content: '本次刷新失败，显示缓存' }]
        : []),
    ],
  };

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-logo">
          <img
            className="logo-dark"
            src="/logo-dark.png"
            alt=""
            width={32}
            height={32}
          />
          <img
            className="logo-light"
            src="/logo.png"
            alt=""
            width={32}
            height={32}
          />
        </span>
        <span className="brand-mark">AIOrder</span>
      </div>

      <div className="symbol">
        <div className="symbol-name">BTC/USDT</div>
        <div className="symbol-tag">
          {sourceLabel} USDT永续
          {fallbackNote ? <em className="fallback">（{fallbackNote}）</em> : null}
        </div>
      </div>

      <div className="price-block">
        <span className={`last-price ${priceTone}`}>{formatPrice(ticker?.last)}</span>
        <span className={`change-pill ${changeDirection}`}>
          {changeDirection === 'up' ? (
            <TrendingUp className="ui-icon" size={12} />
          ) : changeDirection === 'down' ? (
            <TrendingDown className="ui-icon" size={12} />
          ) : (
            <Minus className="ui-icon" size={12} />
          )}
          {formatSignedPercent(ticker?.changePercent)}
        </span>
      </div>

      <div className="stats">
        <div className="stat">
          <span className="stat-label">
            <ArrowUpRight className="ui-icon" size={11} />
            24h 最高
          </span>
          <span className="stat-value up">{formatPrice(ticker?.high24h)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">
            <ArrowDownRight className="ui-icon" size={11} />
            24h 最低
          </span>
          <span className="stat-value down">{formatPrice(ticker?.low24h)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">
            <BarChart3 className="ui-icon" size={11} />
            24h 成交量
          </span>
          <span className="stat-value">{formatCompact(ticker?.volume24h, 'BTC')}</span>
        </div>
        <div className="stat">
          <span className="stat-label">
            <CircleDollarSign className="ui-icon" size={11} />
            24h 成交额
          </span>
          <span className="stat-value">
            {formatCompact(ticker?.quoteVolume24h, 'USDT')}
          </span>
        </div>
      </div>

      <div className="pulse-stats">
        <Tooltip {...fearGreedTip} focusable>
          <div className="stat">
            <span className="stat-label">
              <Gauge className="ui-icon" size={11} />
              恐惧贪婪
            </span>
            <span className={`stat-value ${fearGreedTone(fearGreed?.label)}`}>
              {fearGreed ? (
                <>
                  {fearGreed.value}
                  <span className="stat-note"> · {fearGreed.label}</span>
                </>
              ) : (
                '--'
              )}
            </span>
            <span className="stat-sub">
              {fearGreed
                ? `${shortDate(fearGreed.date)}${fearGreed.stale ? ' 缓存' : ''}`
                : '暂无数据'}
            </span>
          </div>
        </Tooltip>
        <Tooltip {...longShortTip} focusable>
          <div className="stat">
            <span className="stat-label">
              <Scale className="ui-icon" size={11} />
              多空账户比 1H
            </span>
            <span className={`stat-value ${ratioTone}`}>
              {longShort ? longShort.ratio.toFixed(2) : '--'}
            </span>
            <span className="stat-sub">
              {longShort
                ? `多 ${longShort.longPct.toFixed(1)}% / 空 ${longShort.shortPct.toFixed(
                    1,
                  )}% · ${hourMinute(longShort.ts)}`
                : '暂无数据'}
            </span>
          </div>
        </Tooltip>
      </div>

      <div className={`conn ${connState}`}>
        <span className="dot" />
        {connState === 'live' ? (
          <Wifi className="ui-icon" size={12} />
        ) : connState === 'error' ? (
          <WifiOff className="ui-icon" size={12} />
        ) : (
          <LoaderCircle className="ui-icon animate-spin" size={12} />
        )}
        {CONN_LABEL[connState]}
      </div>
    </header>
  );
}
