import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Activity,
  CircleDollarSign,
  Clock,
  Coins,
  Hash,
  LoaderCircle,
  Repeat,
  Scale,
  ShieldCheck,
  Target,
  Timer,
  TrendingDown,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { Tooltip } from '@/components/Tooltip';
import { fixed, fixedSigned, openInterval } from '@/features/market/lib/format';
import type {
  ExitMode,
  ModeMeta,
  RegimeEvidence,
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

/** BTC 数量展示：保留最多 8 位小数并去掉末尾多余的 0 */
function qtyText(qty: number): string {
  return qty.toFixed(8).replace(/\.?0+$/, '') || '0';
}

/** 成交明细固定列宽（百分比，合计 100%）：配合 table-layout: fixed，滚动条显隐不挤动列位 */
const TRADE_COLUMNS: { label: string; width: string; title?: string }[] = [
  { label: '开仓', width: '8.5%' },
  { label: '平仓', width: '8.5%' },
  { label: '方向', width: '4.5%' },
  { label: '入场', width: '7.5%' },
  { label: '出场', width: '7.5%' },
  {
    label: '名义金额',
    width: '8.5%',
    title:
      '每笔开仓名义固定 10,000 USDT（1x 杠杆，不按盈亏复利）；名义金额 = BTC 数量 × 开仓价',
  },
  {
    label: 'BTC 数量',
    width: '7.5%',
    title: '开仓 BTC 数量 = 10,000 USDT ÷ 开仓价',
  },
  {
    label: '盈亏',
    width: '7.5%',
    title:
      '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费 10 USDT（开仓、平仓各 5 USDT）',
  },
  {
    label: '盈亏净值',
    width: '8%',
    title:
      '这笔成交平仓后的盈亏净值 = 固定本金 100,000 + 累计已实现盈亏（已扣开 + 平两笔手续费共 10 USDT）',
  },
  {
    label: '市场',
    width: '7%',
    title: '按开仓那根 K 线的市况判定（ADX + 布林带宽 + 均线偏离）',
  },
  { label: '原因', width: '5.5%' },
  { label: '持有', width: '4.5%' },
  { label: '开仓依据', width: '15%' },
];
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

/** 成交明细单元格的 Tooltip 内容：统一按「标题行 + 分段」组织 */
function notionalTip(equityAtEntry: number) {
  return {
    title: '名义金额',
    meta: '固定 10,000 USDT',
    sections: [
      {
        label: '计算方法',
        content:
          '每笔开仓名义固定 10,000 USDT（1x 杠杆，不按盈亏复利）；名义金额 = BTC 数量 × 开仓价',
      },
      { label: '开仓时盈亏净值', content: `${fixed(equityAtEntry, 2)} USDT` },
    ],
  };
}

function qtyTip(qty: number, entryPrice: number) {
  return {
    title: 'BTC 数量',
    meta: `${qtyText(qty)} BTC`,
    sections: [
      {
        label: '计算方法',
        content: `10,000 USDT ÷ 开仓价 ${fixed(entryPrice, 1)}`,
      },
      {
        label: '数量核对',
        content: `${qtyText(qty)} BTC × 入场价 ${fixed(entryPrice, 1)}`,
      },
    ],
  };
}

function marketTip(market: RegimeEvidence | null) {
  if (!market) {
    return {
      title: '市场',
      meta: '未判定',
      content: '该根数据不足，未判定市况',
    };
  }
  const label =
    market.label === 'trend' ? REGIME_LABEL.trend : REGIME_LABEL.range;
  const vote = (trend: boolean) => (trend ? '计 1 票' : '不计票');
  return {
    title: `市场 · ${label}`,
    meta: `${market.votes}/3 票趋势`,
    sections: [
      {
        label: 'ADX(14)',
        content: `${market.adx ?? '--'} ${market.adxTrend ? '≥' : '<'} 25 · ${vote(
          market.adxTrend,
        )}`,
      },
      {
        label: '布林带宽',
        content: `${market.bandWidth ?? '--'}% · 近 96 根 ${
          market.bandPct ?? '--'
        }% 分位 ${market.bandTrend ? '≥' : '<'} 60% · ${vote(market.bandTrend)}`,
      },
      {
        label: '均线偏离',
        content: `${market.devAtr ?? '--'}×ATR · 近 96 根 ${
          market.devPct ?? '--'
        }% 分位 ${market.devTrend ? '≥' : '<'} 60% · ${vote(market.devTrend)}`,
      },
      {
        label: '判定规则',
        content:
          '三项中 ≥ 2 项成立记为趋势市，否则记为震荡市；只用开仓那根及之前已收盘的数据',
      },
    ],
  };
}

function notesTip(notes: string[]) {
  return {
    title: '开仓依据',
    meta: `${notes.length} 项`,
    content: notes.length ? (
      <ul className="tooltip-list">
        {notes.map((note, index) => (
          <li key={`${index}-${note}`}>{note}</li>
        ))}
      </ul>
    ) : (
      '没有记录开仓依据'
    ),
  };
}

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
          <Activity className="ui-icon" size={14} />
          当前状态{modeLabel ? ` · ${modeLabel}` : ''}
        </span>
        <span className={`status-badge ${position}`}>{POSITION_LABEL[position]}</span>
        {refreshing ? (
          <span className="status-refreshing">
            <LoaderCircle className="ui-icon animate-spin" size={12} />
            新 K 线已收盘，正在按最新已收盘 K 线重算…
          </span>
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
      {(['atr', 'reverse'] as ExitMode[]).map((mode) => {
        const ModeIcon = mode === 'atr' ? ShieldCheck : Repeat;
        return (
          <button
            key={mode}
            type="button"
            className={value === mode ? 'active' : ''}
            onClick={() => onChange(mode)}
          >
            <ModeIcon className="ui-icon" size={12} />
            {modes[mode].label}
          </button>
        );
      })}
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
  const startBalance = 100_000;
  const stats = result.stats;
  const totalPct = ((result.balance - startBalance) / startBalance) * 100;
  const interval = openInterval(from, to, stats.count);

  const cards: {
    label: string;
    icon: LucideIcon;
    value: string;
    hint: string;
    tone?: 'up' | 'down';
  }[] = [
    {
      label: '盈亏净值',
      icon: Wallet,
      value: fixed(result.balance, 2),
      hint: `已平仓，固定本金 ${startBalance}`,
    },
    {
      label: '累计盈亏',
      icon: CircleDollarSign,
      value: fixedSigned(stats.netPnl, 2),
      hint: `${fixedSigned(totalPct, 2)}%`,
      tone: stats.netPnl >= 0 ? 'up' : 'down',
    },
    {
      label: '胜率',
      icon: Target,
      value: `${fixed(stats.winRate, 1)}%`,
      hint: `${stats.wins} 胜 / ${stats.losses} 负`,
    },
    {
      label: '盈亏比',
      icon: Scale,
      value: fixed(stats.profitFactor, 2),
      hint: '总盈利 / 总亏损',
    },
    {
      label: '每笔期望',
      icon: Coins,
      value: fixed(stats.expectancy, 2),
      hint: 'USDT / 笔',
    },
    {
      label: '最大回撤',
      icon: TrendingDown,
      value: `${fixed(stats.maxDrawdown, 2)}%`,
      hint: '按盈亏净值峰谷',
    },
    {
      label: '最大连亏',
      icon: TrendingDown,
      value: `${stats.maxConsecutiveLosses}`,
      hint: '笔',
    },
    {
      label: '成交笔数',
      icon: Hash,
      value: `${stats.count}`,
      hint: '已平仓',
    },
    {
      label: '平均开仓间隔',
      icon: Timer,
      value: interval.value,
      hint: interval.hint,
    },
  ];

  if (result.mode === 'reverse') {
    cards.push({
      label: '反手次数',
      icon: Repeat,
      value: `${result.reversals}`,
      hint: '平旧仓 + 反向开仓',
    });
  }

  cards.push({
    label: '浮动持仓',
    icon: Clock,
    value: result.floating ? fixedSigned(result.floating.pnl, 2) : '无',
    hint: result.floating
      ? `${result.floating.side === 'long' ? '多' : '空'} ${
          result.floating.bars
        } 根未平，按最后收盘价并预估扣 10 USDT 双边手续费；含浮动盈亏净值 ${fixed(
          result.equityValue,
          2,
        )}`
      : '末尾无未平仓位',
    tone: result.floating ? (result.floating.pnl >= 0 ? 'up' : 'down') : undefined,
  });

  return (
    <section className="stats-grid">
      {cards.map((card) => {
        const CardIcon = card.icon;
        return (
          <div className="stat-card" key={card.label}>
            <span className="stat-card-label">
              <CardIcon className="ui-icon" size={12} />
              {card.label}
            </span>
            <span className={`stat-card-value ${card.tone ?? ''}`}>{card.value}</span>
            <span className="stat-card-hint">{card.hint}</span>
          </div>
        );
      })}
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
      <table className="trades-table trade-table">
        <colgroup>
          {TRADE_COLUMNS.map((column) => (
            <col key={column.label} style={{ width: column.width }} />
          ))}
        </colgroup>
        <thead ref={headRef}>
          <tr>
            {TRADE_COLUMNS.map((column) => (
              <th
                key={column.label}
                className={column.label === '开仓依据' ? 'trade-basis' : undefined}
              >
                {column.title ? (
                  <Tooltip
                    title={column.label}
                    meta="列说明"
                    content={column.title}
                    focusable
                  >
                    {column.label}
                  </Tooltip>
                ) : (
                  column.label
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {topPad > 0 ? (
            <tr aria-hidden="true">
              <td colSpan={TRADE_COLUMNS.length} className="trade-spacer" style={{ height: topPad }} />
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
                <td>
                  <Tooltip {...notionalTip(trade.equityAtEntry)} focusable>
                    {fixed(trade.notional, 2)}
                  </Tooltip>
                </td>
                <td>
                  <Tooltip {...qtyTip(trade.qty, trade.entryPrice)} focusable>
                    {qtyText(trade.qty)}
                  </Tooltip>
                </td>
                <td className={trade.pnl >= 0 ? 'up' : 'down'}>{fixedSigned(trade.pnl, 2)}</td>
                <td>{fixed(trade.balanceAfter, 2)}</td>
                <td className={trade.regime === 'trend' ? 'regime-trend' : 'regime-range'}>
                  <Tooltip {...marketTip(trade.market)} focusable>
                    <span>
                      {trade.regime === 'trend'
                        ? REGIME_LABEL.trend
                        : trade.regime === 'range'
                          ? REGIME_LABEL.range
                          : '—'}
                      {trade.market ? (
                        <span className="regime-votes"> {trade.market.votes}/3</span>
                      ) : null}
                    </span>
                  </Tooltip>
                </td>
                <td>{REASON_LABEL[trade.reason]}</td>
                <td>{trade.barsHeld}</td>
                <td className="trade-basis">
                  <Tooltip {...notesTip(trade.entryNotes)} focusable className="block">
                    <div className="trade-basis-text">{trade.entryNotes.join('；')}</div>
                  </Tooltip>
                </td>
              </tr>
            );
          })}
          {bottomPad > 0 ? (
            <tr aria-hidden="true">
              <td colSpan={TRADE_COLUMNS.length} className="trade-spacer" style={{ height: bottomPad }} />
            </tr>
          ) : null}
          {floating ? (
            <tr className="trade-row floating-row" data-floating="true">
              <td>{formatTime(floating.entryTs)}</td>
              <td>
                <Tooltip
                  title="浮动持仓"
                  meta="未平仓"
                  content="当前未平仓位，按最新已收盘 K 线收盘价估值"
                  focusable
                >
                  持仓中
                </Tooltip>
              </td>
              <td>
                <span className={`side-badge ${floating.side}`}>
                  {SIDE_LABEL[floating.side]}
                </span>
              </td>
              <td>{fixed(floating.entryPrice, 1)}</td>
              <td>{fixed(floating.lastPrice, 1)}</td>
              <td>
                <Tooltip {...notionalTip(floating.equityAtEntry)} focusable>
                  {fixed(floating.notional, 2)}
                </Tooltip>
              </td>
              <td>
                <Tooltip {...qtyTip(floating.qty, floating.entryPrice)} focusable>
                  {qtyText(floating.qty)}
                </Tooltip>
              </td>
              <td className={floating.pnl >= 0 ? 'up' : 'down'}>
                {fixedSigned(floating.pnl, 2)}
              </td>
              <td>—</td>
              <td>—</td>
              <td>未平仓</td>
              <td>{floating.bars}</td>
              <td className="trade-basis">
                <Tooltip {...notesTip(floating.entryNotes)} focusable className="block">
                  <div className="trade-basis-text">{floating.entryNotes.join('；')}</div>
                </Tooltip>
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
