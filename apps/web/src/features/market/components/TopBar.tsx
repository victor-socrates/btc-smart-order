import { useEffect, useRef, useState } from 'react';
import {
  CircleAlert,
  Gauge,
  LoaderCircle,
  Minus,
  Percent,
  Scale,
  TrendingDown,
  TrendingUp,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { Tooltip } from '@/components/Tooltip';
import type { ConnState, Ticker } from '@/types/market';
import type { MarketPulse, PulseMetric } from '@/types/pulse';
import {
  CONN_LABEL,
  formatCompact,
  formatPrice,
  formatSignedPercent,
} from '@/features/market/lib/format';
import {
  PULSE_METRIC_META,
  formatFundingRate,
  hourMinute,
  monthDayTime,
} from '@/features/market/lib/pulseMetrics';
import { PulseHistoryDialog } from './PulseHistoryDialog';

interface Props {
  ticker: Ticker | null;
  connState: ConnState;
  sourceLabel: string;
  fallbackNote: string;
  /** 多空账户比 / 资金费率 / 恐惧贪婪；请求失败时为空，位置降级成占位符 */
  pulse: MarketPulse | null;
}

/** 恐惧贪婪的着色：贪婪偏多、恐惧偏空 */
function fearGreedTone(label: string | undefined): 'up' | 'down' | '' {
  if (!label) return '';
  if (label.includes('贪婪')) return 'up';
  if (label.includes('恐惧')) return 'down';
  return '';
}

function signTone(value: number | undefined): 'up' | 'down' | '' {
  if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) {
    return '';
  }
  return value > 0 ? 'up' : 'down';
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

  /** 当前点开走势弹窗的指标；null 表示弹窗关闭 */
  const [activeMetric, setActiveMetric] = useState<PulseMetric | null>(null);

  const fearGreed = pulse?.fearGreed ?? null;
  const longShort = pulse?.longShort ?? null;
  const funding = pulse?.funding ?? null;
  const ratioTone: 'up' | 'down' | '' =
    longShort && longShort.ratio !== 1
      ? longShort.ratio > 1
        ? 'up'
        : 'down'
      : '';
  const fundingTone = signTone(funding?.rate);

  const longShortTip = {
    title: PULSE_METRIC_META['long-short'].label,
    meta: 'OKX 多空账户比',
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
    footer: '点击指标行查看历史走势',
  };

  const fundingTip = {
    title: PULSE_METRIC_META.funding.label,
    meta: 'OKX / Binance 资金费率历史',
    sections: [
      {
        label: '当前读数',
        content: funding
          ? formatFundingRate(funding.rate)
          : 'OKX 资金费率暂不可用',
      },
      {
        label: '结算时间',
        content: funding ? monthDayTime(funding.ts) : '暂无数据',
      },
      {
        label: '历史来源',
        content: '2025-01-01 起 · Binance 补齐早期 · OKX 覆盖近期',
      },
      ...(funding?.stale
        ? [{ label: '状态', content: '本次刷新失败，显示缓存' }]
        : []),
    ],
    footer: '点击指标行查看历史走势',
  };

  const fearGreedTip = {
    title: PULSE_METRIC_META['fear-greed'].label,
    meta: 'alternative.me 恐惧贪婪指数',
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
    footer: '点击指标行查看历史走势',
  };

  return (
    <>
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
          <span className={`last-price ${priceTone}`}>
            {formatPrice(ticker?.last)}
          </span>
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
            <span className="stat-label">24h 最高</span>
            <span className="stat-value up">{formatPrice(ticker?.high24h)}</span>
          </div>
          <div className="stat">
            <span className="stat-label">24h 最低</span>
            <span className="stat-value down">{formatPrice(ticker?.low24h)}</span>
          </div>
          <div className="stat">
            <span className="stat-label">24h 成交量</span>
            <span className="stat-value">
              {formatCompact(ticker?.volume24h, 'BTC')}
            </span>
          </div>
          <div className="stat">
            <span className="stat-label">24h 成交额</span>
            <span className="stat-value">
              {formatCompact(ticker?.quoteVolume24h, 'USDT')}
            </span>
          </div>
        </div>

        <div className="pulse-stats">
          <button
            type="button"
            className="stat pulse-item"
            onClick={() => setActiveMetric('long-short')}
          >
            <span className="pulse-title">
              <span className="stat-label">
                <Scale className="ui-icon" size={11} />
                多空持仓比
              </span>
              <Tooltip {...longShortTip}>
                <span
                  className="pulse-info"
                  role="img"
                  aria-label="多空持仓比说明"
                  onClick={(event) => event.stopPropagation()}
                >
                  <CircleAlert className="ui-icon" size={11} />
                </span>
              </Tooltip>
            </span>
            <span className={`stat-value ${ratioTone}`}>
              {longShort ? longShort.ratio.toFixed(2) : '--'}
            </span>
          </button>
          <button
            type="button"
            className="stat pulse-item"
            onClick={() => setActiveMetric('funding')}
          >
            <span className="pulse-title">
              <span className="stat-label">
                <Percent className="ui-icon" size={11} />
                资金费率
              </span>
              <Tooltip {...fundingTip}>
                <span
                  className="pulse-info"
                  role="img"
                  aria-label="资金费率说明"
                  onClick={(event) => event.stopPropagation()}
                >
                  <CircleAlert className="ui-icon" size={11} />
                </span>
              </Tooltip>
            </span>
            <span className={`stat-value ${fundingTone}`}>
              {funding ? formatFundingRate(funding.rate) : '--'}
            </span>
          </button>
          <button
            type="button"
            className="stat pulse-item"
            onClick={() => setActiveMetric('fear-greed')}
          >
            <span className="pulse-title">
              <span className="stat-label">
                <Gauge className="ui-icon" size={11} />
                恐惧指数
              </span>
              <Tooltip {...fearGreedTip}>
                <span
                  className="pulse-info"
                  role="img"
                  aria-label="恐惧指数说明"
                  onClick={(event) => event.stopPropagation()}
                >
                  <CircleAlert className="ui-icon" size={11} />
                </span>
              </Tooltip>
            </span>
            <span className={`stat-value ${fearGreedTone(fearGreed?.label)}`}>
              {fearGreed ? fearGreed.value : '--'}
            </span>
          </button>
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

      {activeMetric ? (
        <PulseHistoryDialog
          metric={activeMetric}
          pulse={pulse}
          onClose={() => setActiveMetric(null)}
        />
      ) : null}
    </>
  );
}
