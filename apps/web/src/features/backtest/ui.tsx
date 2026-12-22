import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fixed, fixedSigned, openInterval } from '@/features/market/lib/format';
import type {
  ExitMode,
  ModeMeta,
  SimFloatingPosition,
  SimResult,
  SimStatus,
  SimStatusAction,
  SimTrade,
} from '@/types/backtest';

/**
 * 三处策略页（A–F / 情绪 / 自定义 KDJ）共用的展示组件：
 * 两个离场口径的 Tab、统计卡、全量成交明细。保证每页区块顺序与统计口径完全一致。
 */

const pad = (value: number) => String(value).padStart(2, '0');

export function formatTime(ts: number): string {
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '--';
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function dayOf(ts: number | null): string {
  if (ts === null) return '--';
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '--';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const SIDE_LABEL = { long: '多', short: '空' } as const;
export const REASON_LABEL = {
  tp: '止盈',
  sl: '止损',
  timeout: '超时',
  reverse: '反手',
} as const;

export const REGIME_LABEL = {
  range: '震荡市',
  trend: '趋势市',
  both: '不限市况',
} as const;

const POSITION_LABEL = {
  long: '持多',
  short: '持空',
  flat: '空仓',
} as const;

const STATUS_SIDE_LABEL = { long: '做多', short: '做空' } as const;

function describeAction(action: SimStatusAction): string {
  if (action.type === 'open') {
    return action.side === 'long' ? '开多' : '开空';
  }
  const reason = action.reason ? REASON_LABEL[action.reason] : '';
  return `${action.side === 'long' ? '平多' : '平空'}${reason ? `（${reason}）` : ''}`;
}

function describeLastBar(status: SimStatus): string {
  const actions = status.lastBarActions;
  if (!actions.length) {
    if (status.lastBarSignal) {
      return `未触发开仓 / 平仓 / 反手（本根出现${STATUS_SIDE_LABEL[status.lastBarSignal.side]}信号，未产生动作）`;
    }
    return '未触发开仓 / 平仓 / 反手';
  }
  const isReverse =
    actions.some((action) => action.type === 'close' && action.reason === 'reverse') &&
    actions.some((action) => action.type === 'open');
  const text = actions.map(describeAction).join(' → ');
  return isReverse ? `反手：${text}` : text;
}

/**
 * 当前状态面板：三处策略页共用，直接渲染后端逐根回放得到的 status，
 * 与 K 线成交标记、成交明细最后一行使用同一份数据。
 */
export function StatusPanel({
  status,
  refreshing,
  modeLabel,
}: {
  status: SimStatus | null;
  refreshing?: boolean;
  modeLabel?: string;
}) {
  if (!status) {
    return null;
  }
  const position = status.position;
  const holding = status.holding;
  const last = status.lastSignal;
  const actionText = describeLastBar(status);
  const triggered = status.lastBarActions.length > 0;
  const hasSignal = status.lastBarSignal !== null;

  return (
    <section
      className="status-panel"
      data-status-position={position}
      data-status-bar-ts={status.barTs}
      data-status-action={triggered ? status.lastBarActions.map((a) => a.type).join('+') : 'none'}
    >
      <div className="status-head">
        <span className="status-title">
          当前状态{modeLabel ? ` · ${modeLabel}` : ''}
        </span>
        <span className={`status-badge ${position}`}>{POSITION_LABEL[position]}</span>
        {refreshing ? (
          <span className="status-refreshing">新 K 线已收盘，正在按最新已收盘 K 线重算…</span>
        ) : (
          <span className="strategy-tag muted">
            已按最新已收盘 K 线 {formatTime(status.barTs)} 重算，只用已收盘数据
          </span>
        )}
      </div>
      <div className="status-grid">
        <div className="status-cell">
          <span className="status-label">当前持仓</span>
          <b className={`status-value ${position === 'flat' ? '' : position}`}>
            {POSITION_LABEL[position]}
            {holding
              ? ` · ${holding.side === 'long' ? '多' : '空'} @ ${fixed(holding.entryPrice, 1)}`
              : ''}
          </b>
          <span className="status-hint">
            {holding
              ? `入场 ${formatTime(holding.entryTs)}，持有 ${holding.bars} 根，浮动 ${fixedSigned(
                  holding.pnl,
                  2,
                )}（${fixedSigned(holding.pnlPct, 2)}%）`
              : '当前没有未平仓位'}
          </span>
        </div>
        <div className="status-cell">
          <span className="status-label">最新已收盘 K 线</span>
          <b className="status-value">{formatTime(status.barTs)}</b>
          <span className="status-hint">收盘价 {fixed(status.barClose, 1)}</span>
        </div>
        <div className="status-cell">
          <span className="status-label">本根触发</span>
          <b
            className={`status-value ${
              triggered
                ? status.lastBarActions.some((a) => a.type === 'open')
                  ? 'long'
                  : 'short'
                : ''
            }`}
          >
            {actionText}
          </b>
          <span className="status-hint">
            {triggered
              ? status.lastBarActions
                  .map((action) => `${describeAction(action)} @ ${fixed(action.price, 1)}`)
                  .join('；')
              : hasSignal && status.lastBarSignal
                ? `最新一根已收盘 K 线出现${STATUS_SIDE_LABEL[status.lastBarSignal.side]}信号`
                : '最新一根已收盘 K 线没有新的开平仓动作'}
          </span>
        </div>
        <div className="status-cell">
          <span className="status-label">最近一次信号</span>
          <b className={`status-value ${last ? last.side : ''}`}>
            {last
              ? `${STATUS_SIDE_LABEL[last.side]} · ${formatTime(last.ts)} · ${fixed(last.price, 1)}`
              : '暂无信号'}
          </b>
          <span className="status-hint">
            {status.lastClose
              ? `最近平仓：${formatTime(status.lastClose.ts)} @ ${fixed(
                  status.lastClose.price,
                  1,
                )}（${REASON_LABEL[status.lastClose.reason]}）`
              : '最近一次实际开仓的信号（时刻与价格）'}
          </span>
        </div>
      </div>
    </section>
  );
}

/** 两个离场口径的切换 Tab */
export function ExitModeTabs({
  value,
  onChange,
  modes,
}: {
  value: ExitMode;
  onChange: (mode: ExitMode) => void;
  modes: ModeMeta;
}) {
  return (
    <div className="switch" role="group" aria-label="离场口径">
      {(['atr', 'reverse'] as ExitMode[]).map((mode) => (
        <button
          key={mode}
          type="button"
          className={value === mode ? 'active' : ''}
          onClick={() => onChange(mode)}
        >
          {modes[mode].label}
        </button>
      ))}
    </div>
  );
}

/** 统计卡：两种口径同一套顺序与字段 */
export function StatsCards({
  result,
  from,
  to,
}: {
  result: SimResult;
  from: number | null;
  to: number | null;
}) {
  const startBalance = 10_000;
  const stats = result.stats;
  const totalPct = ((result.balance - startBalance) / startBalance) * 100;
  const interval = openInterval(from, to, stats.count);

  const cards: {
    label: string;
    value: string;
    hint: string;
    tone?: 'up' | 'down';
  }[] = [
    {
      label: '回测净值',
      value: fixed(result.balance, 2),
      hint: `已平仓，初始 ${startBalance}`,
    },
    {
      label: '累计盈亏',
      value: fixedSigned(stats.netPnl, 2),
      hint: `${fixedSigned(totalPct, 2)}%`,
      tone: stats.netPnl >= 0 ? 'up' : 'down',
    },
    {
      label: '胜率',
      value: `${fixed(stats.winRate, 1)}%`,
      hint: `${stats.wins} 胜 / ${stats.losses} 负`,
    },
    { label: '盈亏比', value: fixed(stats.profitFactor, 2), hint: '总盈利 / 总亏损' },
    { label: '每笔期望', value: fixed(stats.expectancy, 2), hint: 'USDT / 笔' },
    { label: '最大回撤', value: `${fixed(stats.maxDrawdown, 2)}%`, hint: '按净值峰谷' },
    { label: '最大连亏', value: `${stats.maxConsecutiveLosses}`, hint: '笔' },
    { label: '成交笔数', value: `${stats.count}`, hint: '已平仓' },
    { label: '平均开仓间隔', value: interval.value, hint: interval.hint },
  ];

  if (result.mode === 'reverse') {
    cards.push({
      label: '反手次数',
      value: `${result.reversals}`,
      hint: '平旧仓 + 反向开仓',
    });
  }

  cards.push({
    label: '浮动持仓',
    value: result.floating ? fixedSigned(result.floating.pnl, 2) : '无',
    hint: result.floating
      ? `${result.floating.side === 'long' ? '多' : '空'} ${
          result.floating.bars
        } 根未平，计入后净值 ${fixed(result.equityValue, 2)}`
      : '末尾无未平仓位',
    tone: result.floating ? (result.floating.pnl >= 0 ? 'up' : 'down') : undefined,
  });

  return (
    <section className="stats-grid">
      {cards.map((card) => (
        <div className="stat-card" key={card.label}>
          <span className="stat-card-label">{card.label}</span>
          <span className={`stat-card-value ${card.tone ?? ''}`}>{card.value}</span>
          <span className="stat-card-hint">{card.hint}</span>
        </div>
      ))}
    </section>
  );
}

const ROW_HEIGHT = 27;
const OVERSCAN = 8;

/**
 * 全量成交明细：数据不截断，按可视区虚拟渲染，行高固定。
 * 行按开仓时间正序排列（最早在上、最新在下），未平仓的当前持仓追加为最后一行，
 * 这样最后一行始终与页面顶部「当前状态」、K 线最新标记同源一致。
 */
export function TradeTable({
  trades,
  floating,
}: {
  trades: SimTrade[];
  floating?: SimFloatingPosition | null;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLTableSectionElement>(null);
  const [headHeight, setHeadHeight] = useState(0);

  // 表头在滚动容器内吸顶，虚拟列表起点需要向下偏移表头高度
  useLayoutEffect(() => {
    const head = headRef.current;
    if (!head) return;
    const next = head.getBoundingClientRect().height;
    setHeadHeight((prev) => (Math.abs(prev - next) > 0.5 ? next : prev));
  }, [trades]);

  // 默认滚到最新一行，成交明细最后一行直接可见
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const timer = window.setTimeout(() => {
      element.scrollTop = element.scrollHeight;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [trades, floating?.entryTs]);

  const virtualizer = useVirtualizer({
    count: trades.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: OVERSCAN,
    scrollMargin: headHeight,
  });

  const virtualRows = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();
  const firstRow = virtualRows[0];
  const lastRow = virtualRows[virtualRows.length - 1];
  const topPad = firstRow ? Math.max(0, firstRow.start - headHeight) : 0;
  const bottomPad = lastRow ? Math.max(0, totalSize - lastRow.end + headHeight) : 0;

  return (
    <div className="trades-scroll" ref={scrollRef}>
      <table className="trades-table">
        <thead ref={headRef}>
          <tr>
            <th>开仓</th>
            <th>平仓</th>
            <th>方向</th>
            <th>入场</th>
            <th>出场</th>
            <th>盈亏</th>
            <th title="这笔成交平仓后的净资金（从 1 万本金起算，已扣开 + 平两笔手续费）">净资金</th>
            <th title="按开仓那根 K 线的市况判定（ADX + 布林带宽 + 均线偏离）">市场</th>
            <th>原因</th>
            <th>持有</th>
            <th className="trade-basis">开仓依据</th>
          </tr>
        </thead>
        <tbody>
          {topPad > 0 ? (
            <tr aria-hidden="true">
              <td colSpan={11} className="trade-spacer" style={{ height: topPad }} />
            </tr>
          ) : null}
          {virtualRows.map((virtualRow) => {
            const trade = trades[virtualRow.index];
            return (
              <tr key={virtualRow.key} className="trade-row" data-index={virtualRow.index}>
                <td>{formatTime(trade.entryTs)}</td>
                <td>{formatTime(trade.exitTs)}</td>
                <td>
                  <span className={`side-badge ${trade.side}`}>{SIDE_LABEL[trade.side]}</span>
                </td>
                <td>{fixed(trade.entryPrice, 1)}</td>
                <td>{fixed(trade.exitPrice, 1)}</td>
                <td className={trade.pnl >= 0 ? 'up' : 'down'}>{fixedSigned(trade.pnl, 2)}</td>
                <td>{fixed(trade.balanceAfter, 2)}</td>
                <td
                  className={trade.regime === 'trend' ? 'regime-trend' : 'regime-range'}
                  title={trade.market?.text ?? '该根数据不足，未判定市况'}
                >
                  {trade.regime === 'trend'
                    ? REGIME_LABEL.trend
                    : trade.regime === 'range'
                      ? REGIME_LABEL.range
                      : '—'}
                  {trade.market ? (
                    <span className="regime-votes"> {trade.market.votes}/3</span>
                  ) : null}
                </td>
                <td>{REASON_LABEL[trade.reason]}</td>
                <td>{trade.barsHeld}</td>
                <td className="trade-basis">
                  <div className="trade-basis-text" title={trade.entryNotes.join('；')}>
                    {trade.entryNotes.join('；')}
                  </div>
                </td>
              </tr>
            );
          })}
          {bottomPad > 0 ? (
            <tr aria-hidden="true">
              <td colSpan={11} className="trade-spacer" style={{ height: bottomPad }} />
            </tr>
          ) : null}
          {floating ? (
            <tr
              className="trade-row floating-row"
              data-floating="true"
              title="当前未平仓位，按最新已收盘 K 线收盘价估值"
            >
              <td>{formatTime(floating.entryTs)}</td>
              <td>持仓中</td>
              <td>
                <span className={`side-badge ${floating.side}`}>
                  {SIDE_LABEL[floating.side]}
                </span>
              </td>
              <td>{fixed(floating.entryPrice, 1)}</td>
              <td>{fixed(floating.lastPrice, 1)}</td>
              <td className={floating.pnl >= 0 ? 'up' : 'down'}>
                {fixedSigned(floating.pnl, 2)}
              </td>
              <td>—</td>
              <td>—</td>
              <td>未平仓</td>
              <td>{floating.bars}</td>
              <td className="trade-basis">
                <div className="trade-basis-text" title={floating.entryNotes.join('；')}>
                  {floating.entryNotes.join('；')}
                </div>
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

/** 成交明细标题：全量条数 */
export function TradeCount({ count }: { count: number }) {
  return <>共 {count} 笔（全部列出）</>;
}
