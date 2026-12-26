import { useVirtualizer } from '@tanstack/react-virtual';
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Activity, Info, LoaderCircle, Repeat, ShieldCheck } from 'lucide-react';
import { Tooltip, type TooltipProps } from '@/components/Tooltip';
import {
  fixed,
  fixedSigned,
  formatSignedPercent,
  openInterval,
} from '@/features/market/lib/format';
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
 * 策略页（A–F / 情绪 / KDJ 双周期拐点共振 / 恐惧指数极值确认）共用的展示组件：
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

/** 成交明细跨年展示：开仓 / 平仓列统一带年份 */
export function formatDateTime(ts: number): string {
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '--';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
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
interface TradeColumn {
  label: string;
  width: string;
  title?: string;
  /** 数值列：右对齐 + 等宽数字字体 */
  numeric?: boolean;
  /** 时间列：保持左对齐，仅使用等宽数字字体 */
  mono?: boolean;
}

const TRADE_COLUMNS: TradeColumn[] = [
  { label: '开仓', width: '11.5%', mono: true },
  {
    label: '持仓时长',
    width: '10.5%',
    title:
      '持仓时长 = 平仓时间 − 开仓时间；未平仓位按开仓时间到最新已收盘 K 线计算',
  },
  { label: '方向', width: '3.5%' },
  { label: '入场价', width: '6.5%', numeric: true },
  { label: '出场价', width: '6.5%', numeric: true },
  {
    label: 'BTC 数量',
    width: '6.5%',
    numeric: true,
    title:
      '开仓 BTC 数量 = 开仓名义 USDT ÷ 开仓价（开仓名义 = 每笔保证金 × 杠杆；默认保证金 10,000 USDT、1x 杠杆）',
  },
  {
    label: '盈亏',
    width: '7%',
    numeric: true,
    title:
      '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 开仓名义 − 双边手续费（开仓、平仓各按开仓名义 × 0.05%）− 资金费（仅反手模式）；开仓名义 = 每笔保证金 × 杠杆',
  },
  {
    label: '资金费',
    width: '7%',
    numeric: true,
    title:
      '仅反手模式按 8 小时结算点逐期扣费：每期 = 开仓名义 USDT × 当期资金费率，多头付正费率、空头收正费率；正数 = 净支付，负数 = 净收取。费率历史从 2025-01-01 起（近期 OKX BTC-USDT-SWAP，更早区间由 Binance U 本位 BTCUSDT 永续补齐），仍覆盖不到的结算点不编造费率、按 0 未计并标注',
  },
  {
    label: '成交前净值',
    width: '7.5%',
    numeric: true,
    title:
      '成交前盈亏净值 = 固定本金 100,000 + 截至上一笔的累计已实现盈亏；第一笔为初始本金 100,000',
  },
  {
    label: '盈亏净值',
    width: '7.5%',
    numeric: true,
    title:
      '这笔成交平仓后的盈亏净值 = 固定本金 100,000 + 累计已实现盈亏（已扣开 + 平两笔手续费，默认 1x/10,000 名义共 10 USDT；当前杠杆下随开仓名义变化，反手模式另扣资金费）',
  },
  {
    label: '市场',
    width: '6%',
    title: '按开仓那根 K 线的市况判定（布林带宽分位）：带宽分位 ≥60% 趋势市，<60% 震荡市',
  },
  { label: '原因', width: '4.5%' },
  { label: '开仓依据', width: '15.5%' },
];
export const REASON_LABEL = {
  tp: '止盈',
  sl: '止损',
  timeout: '超时',
  reverse: '反手',
  liquidation: '强平',
  stop: '止损',
  trail: '移动止盈',
  circuit: '硬熔断',
} as const;

export const REGIME_LABEL = {
  range: '震荡市',
  trend: '趋势市',
  both: '不限市况',
} as const;

/** 持仓时长：按开仓到平仓的实际时间间隔展示，例如「2 天 3 小时」「15 分钟」 */
function formatDuration(entryTs: number, exitTs: number): string {
  const minutes = Math.max(0, Math.round((exitTs - entryTs) / 60_000));
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const mins = minutes % 60;
  if (days > 0) return hours > 0 ? `${days} 天 ${hours} 小时` : `${days} 天`;
  if (hours > 0) return mins > 0 ? `${hours} 小时 ${mins} 分钟` : `${hours} 小时`;
  return `${mins} 分钟`;
}

function qtyTip(qty: number, entryPrice: number, notional: number) {
  return {
    title: 'BTC 数量',
    meta: `${qtyText(qty)} BTC`,
    sections: [
      {
        label: '计算方法',
        content: `${notional.toLocaleString('en-US')} USDT ÷ 开仓价 ${fixed(
          entryPrice,
          1,
        )}`,
      },
      {
        label: '数量核对',
        content: `${qtyText(qty)} BTC × 入场价 ${fixed(entryPrice, 1)}`,
      },
    ],
  };
}

export function marketTip(market: RegimeEvidence | null) {
  if (!market) {
    return {
      title: '市场',
      meta: '未判定',
      content: '该根数据不足，未判定市况',
    };
  }
  const label =
    market.label === 'trend' ? REGIME_LABEL.trend : REGIME_LABEL.range;
  return {
    title: `市场 · ${label}`,
    meta: `带宽分位 ${market.bandPct ?? '--'}% ${market.bandTrend ? '≥' : '<'} 60%`,
    sections: [
      {
        label: '布林带宽',
        content: `${market.bandWidth ?? '--'}% · 近 96 根 ${
          market.bandPct ?? '--'
        }% 分位 ${market.bandTrend ? '≥' : '<'} 60% · ${
          market.bandTrend ? '趋势市' : '震荡市'
        }`,
      },
      {
        label: '判定规则',
        content:
          '所有策略统一只用布林带宽 BOLL(20,2) 在过去 96 根（不含当根）中的分位判断：≥60% 为趋势市，<60% 为震荡市；至少 48 个历史样本；只用开仓那根及之前已收盘的数据',
      },
    ],
  };
}

function fundingTip(
  cost: number,
  periods: number,
  missing: number,
  notional: number,
) {
  return {
    title: '资金费',
    meta: `${fixedSigned(cost, 2)} USDT（${cost >= 0 ? '净支付' : '净收取'}）`,
    sections: [
      {
        label: '计费方式',
        content: `按 OKX 8 小时结算点逐期扣减：每期 = ${notional.toLocaleString(
          'en-US',
        )} USDT 名义 × 当期资金费率；多头付正费率、空头收正费率`,
      },
      {
        label: '本期成交',
        content: `已计费 ${periods} 期${
          missing > 0 ? `；缺资金费率数据未计 ${missing} 期（按 0，不编造费率）` : ''
        }`,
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

function describeAction(
  action: SimStatusAction,
  reverseReasonLabel?: string,
): string {
  if (action.type === 'open') {
    return action.side === 'long' ? '开多' : '开空';
  }
  const reason =
    action.reason === 'reverse' && reverseReasonLabel
      ? reverseReasonLabel
      : action.reason
        ? REASON_LABEL[action.reason]
        : '';
  return `${action.side === 'long' ? '平多' : '平空'}${reason ? `（${reason}）` : ''}`;
}

function describeLastBar(status: SimStatus, reverseReasonLabel?: string): string {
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
  const text = actions
    .map((action) => describeAction(action, reverseReasonLabel))
    .join(' → ');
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
  reverseReasonLabel,
  children,
}: {
  status: SimStatus | null;
  refreshing?: boolean;
  modeLabel?: string;
  /** 反手平仓的明确文案（如「突破止损 C2」），不传则回退为「反手」 */
  reverseReasonLabel?: string;
  /** 追加入同一面板内的分区（如合约马丁的当前持仓风险），避免拆成两块独立面板 */
  children?: ReactNode;
}) {
  if (!status) {
    return null;
  }
  const position = status.position;
  const holding = status.holding;
  const last = status.lastSignal;
  const actionText = describeLastBar(status, reverseReasonLabel);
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
                  .map(
                    (action) =>
                      `${describeAction(action, reverseReasonLabel)} @ ${fixed(
                        action.price,
                        1,
                      )}`,
                  )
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
                )}（${
                  status.lastClose.reason === 'reverse' && reverseReasonLabel
                    ? reverseReasonLabel
                    : REASON_LABEL[status.lastClose.reason]
                }）`
              : '最近一次实际开仓的信号（时刻与价格）'}
          </span>
        </div>
      </div>
      {children ? <div className="status-extra">{children}</div> : null}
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

/** 策略页顶部离场口径切换：两种口径的说明收进悬停 Tooltip，不占正文篇幅 */
export function ExitModeControl({
  value,
  onChange,
  modes,
}: {
  value: ExitMode;
  onChange: (mode: ExitMode) => void;
  modes: ModeMeta;
}) {
  return (
    <Tooltip
      className="strategy-exit-mode"
      title="离场口径"
      meta={modes[value].label}
      sections={[
        { label: modes.atr.label, content: modes.atr.note },
        { label: modes.reverse.label, content: modes.reverse.note },
      ]}
      footer="切换后统计卡 / 盈亏净值副图 / 成交明细 / K 线标记一起切换"
      width={320}
    >
      <ExitModeTabs value={value} onChange={onChange} modes={modes} />
    </Tooltip>
  );
}

/** 胜率 / 盈亏比的口径说明：全站所有展示这两项指标的位置共用 */
export const WIN_RATE_TIP =
  '胜率 ＝ 盈利笔数 ÷ 总平仓笔数。末尾未平仓位不计入总平仓笔数，也不计入胜率。';
export const PAYOFF_RATIO_TIP =
  '盈亏比（盈利因子）＝ 全部盈利轮次的盈利总额 ÷ 全部亏损轮次的亏损总额（亏损取绝对值，含手续费与资金费）。大于 1 表示整体盈利大于整体亏损，小于 1 表示整体亏损大于整体盈利；需与胜率、每笔期望一起看。';

/** 回测数据横跨 2025 / 2026 两年：按自然年分别汇总已实现盈亏并折算年化收益率 */
export const PNL_YEARS = [2025, 2026] as const;

const YEAR_DAYS = 365;
const DAY_MS = 24 * 60 * 60_000;

export interface YearPnl {
  year: number;
  /** 当年已实现盈亏（USDT，按平仓时间归属当年）；null = 该年不在回测覆盖区间内 */
  pnl: number | null;
  /** 该自然年在回测区间内的覆盖天数（用于按 365 天折算年化）；null = 无覆盖 */
  coveredDays: number | null;
  /** 该自然年年化收益率（%）= 当年盈亏 ÷ 固定本金 × 365 ÷ 覆盖天数 */
  annualizedPct: number | null;
}

function yearRange(year: number): [number, number] {
  return [
    new Date(year, 0, 1, 0, 0, 0, 0).getTime(),
    new Date(year + 1, 0, 1, 0, 0, 0, 0).getTime(),
  ];
}

/** 该自然年在回测区间 [from, to] 内的覆盖天数（按实际起止时间折算） */
export function yearCoveredDays(
  year: number,
  from: number | null | undefined,
  to: number | null | undefined,
): number | null {
  if (
    typeof from !== 'number' ||
    typeof to !== 'number' ||
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    to < from
  ) {
    return null;
  }
  const [yearStart, yearEnd] = yearRange(year);
  const start = Math.max(from, yearStart);
  const end = Math.min(to, yearEnd);
  if (end <= start) return null;
  const days = (end - start) / DAY_MS;
  return days > 0 ? days : null;
}

/** 全站统一固定本金：年度与累计收益率均按固定本金 100,000 USDT 计 */
export const FIXED_PRINCIPAL = 100_000;

function annualizePnl(
  pnl: number | null,
  coveredDays: number | null,
): number | null {
  if (pnl === null || coveredDays === null || !(coveredDays > 0)) return null;
  return (pnl / FIXED_PRINCIPAL) * (YEAR_DAYS / coveredDays) * 100;
}

/** 年度汇总补全「覆盖天数 + 按 365 天折算的年化收益率」 */
export function buildYearPnl(
  row: { year: number; pnl: number | null },
  from: number | null | undefined,
  to: number | null | undefined,
): YearPnl {
  const coveredDays = yearCoveredDays(row.year, from, to);
  return {
    ...row,
    coveredDays,
    annualizedPct: annualizePnl(row.pnl, coveredDays),
  };
}

export function buildYearlyPnl(
  rows: { year: number; pnl: number | null }[],
  from: number | null | undefined,
  to: number | null | undefined,
): YearPnl[] {
  return rows.map((row) => buildYearPnl(row, from, to));
}

/**
 * 按自然年（2025 / 2026）分别汇总已实现盈亏并折算年化收益率：
 * 按平仓时间把每笔已实现盈亏归属到当年，不含末尾未平仓位浮动；
 * 年化 = 当年盈亏 ÷ 固定本金 × 365 ÷ 当年在回测区间内的覆盖天数（不足一年按覆盖天数折算），不复利。
 */
export function computeYearlyPnl(
  result: Pick<SimResult, 'trades'> | null | undefined,
  from: number | null | undefined,
  to: number | null | undefined,
): YearPnl[] {
  return PNL_YEARS.map((year) => {
    const coveredDays = yearCoveredDays(year, from, to);
    if (!result || coveredDays === null) {
      return { year, pnl: null, coveredDays: null, annualizedPct: null };
    }
    const [yearStart, yearEnd] = yearRange(year);
    const pnl = result.trades
      .filter((trade) => trade.exitTs >= yearStart && trade.exitTs < yearEnd)
      .reduce((sum, trade) => sum + trade.pnl, 0);
    return {
      year,
      pnl,
      coveredDays,
      annualizedPct: annualizePnl(pnl, coveredDays),
    };
  });
}

/** 分年年化收益率的算术平均：仅用于综合评分参考，不在页面当作整体年化收益率展示 */
export function computeAverageYearAnnualized(
  yearlyPnl: YearPnl[],
): number | null {
  if (
    !yearlyPnl.length ||
    yearlyPnl.some((item) => item.annualizedPct === null)
  ) {
    return null;
  }
  const total = yearlyPnl.reduce(
    (sum, item) => sum + (item.annualizedPct ?? 0),
    0,
  );
  return total / yearlyPnl.length;
}

/** 单年盈亏 Tooltip：写清按平仓时间归属当年、仅含已实现盈亏 */
export function yearPnlTipProps(
  item: YearPnl,
): Pick<TooltipProps, 'title' | 'meta' | 'sections' | 'footer'> {
  return {
    title: `${item.year} 年总盈亏`,
    meta: item.pnl === null ? '--' : `${fixedSigned(item.pnl, 2)} USDT`,
    sections: [
      {
        label: '统计口径',
        content: `${item.year} 年已平仓成交的已实现盈亏合计（含手续费与资金费），按平仓时间归属当年`,
      },
      {
        label: '不含浮动',
        content: '末尾未平仓位不计入年度盈亏（浮动盈亏见「浮动持仓」）',
      },
    ],
    footer: '固定本金、不复利；2025 / 2026 两年分别汇总，不合并',
  };
}

/** 表头用年度盈亏口径说明 */
export function yearPnlMethodTipProps(
  year: number,
): Pick<TooltipProps, 'title' | 'meta' | 'sections' | 'footer'> {
  return {
    title: `${year} 年总盈亏`,
    meta: 'USDT',
    sections: [
      {
        label: '统计口径',
        content: `${year} 年已平仓成交的已实现盈亏合计（含手续费与资金费），按平仓时间归属当年`,
      },
      {
        label: '不含浮动',
        content: '末尾未平仓位不计入年度盈亏（浮动盈亏见「浮动持仓」）',
      },
    ],
    footer: '固定本金、不复利；2025 / 2026 两年分别汇总，不合并',
  };
}

/** 表格里的年度盈亏展示 */
export function formatYearPnl(item: YearPnl): string {
  return item.pnl === null ? '--' : fixedSigned(item.pnl, 2);
}

/** 年度覆盖天数说明文案 */
function coveredDaysLabel(item: YearPnl): string {
  if (item.coveredDays === null) return '该年不在回测区间内';
  const days = Math.round(item.coveredDays);
  if (days >= YEAR_DAYS) return `覆盖 ${days} 天（满年 365 天）`;
  return `覆盖 ${days} 天，按 365 ÷ ${days} 折算为全年`;
}

/** 单年化收益率 Tooltip：写清公式、覆盖天数与折算方式 */
export function yearAnnualizedTipProps(
  item: YearPnl,
): Pick<TooltipProps, 'title' | 'meta' | 'sections' | 'footer'> {
  const days = item.coveredDays === null ? null : Math.round(item.coveredDays);
  return {
    title: `${item.year} 年化收益率`,
    meta: formatSignedPercent(item.annualizedPct),
    sections: [
      {
        label: '计算公式',
        content: `${item.year} 年已实现盈亏 ÷ 固定本金 ${FIXED_PRINCIPAL.toLocaleString(
          'en-US',
        )} USDT × 365 ÷ ${item.year} 年覆盖天数${
          days !== null ? `（${days} 天）` : ''
        }`,
      },
      {
        label: '覆盖天数',
        content: coveredDaysLabel(item),
      },
      {
        label: '不含浮动',
        content: '仅含已实现盈亏，不含末尾未平仓位浮动，固定本金、不复利',
      },
    ],
    footer: '按自然年分别折算年化收益率，不再把两年累计收益当作单年',
  };
}

/** 表头用分年年化收益率口径说明 */
export function yearAnnualizedMethodTipProps(
  year: number,
  from?: number | null,
  to?: number | null,
): Pick<TooltipProps, 'title' | 'meta' | 'sections' | 'footer'> {
  const coveredDays = yearCoveredDays(year, from, to);
  const days = coveredDays === null ? null : Math.round(coveredDays);
  return {
    title: `${year} 年化收益率`,
    meta: '按自然年折算',
    sections: [
      {
        label: '计算公式',
        content: `${year} 年已实现盈亏 ÷ 固定本金 ${FIXED_PRINCIPAL.toLocaleString(
          'en-US',
        )} USDT × 365 ÷ ${year} 年覆盖天数${
          days !== null ? `（${days} 天）` : ''
        }`,
      },
      {
        label: '覆盖天数',
        content:
          days === null
            ? `${year} 年按该年在回测区间内的实际覆盖天数折算 365 天`
            : days >= YEAR_DAYS
              ? `覆盖 ${days} 天（满年 365 天）`
              : `覆盖 ${days} 天，按 365 ÷ ${days} 折算为全年`,
      },
      {
        label: '不含浮动',
        content: '仅含已实现盈亏，不含末尾未平仓位浮动，固定本金、不复利',
      },
    ],
    footer: '2025 / 2026 两年分别折算，不合并、不复利',
  };
}

/** 多列对比表行标题用分年年化收益率口径说明（纯文本） */
export function yearAnnualizedMethodText(
  year: number,
  from?: number | null,
  to?: number | null,
): string {
  const coveredDays = yearCoveredDays(year, from, to);
  const days = coveredDays === null ? null : Math.round(coveredDays);
  const dayText =
    days === null
      ? '按该年在回测区间内的实际覆盖天数折算'
      : days >= YEAR_DAYS
        ? `覆盖 ${days} 天`
        : `覆盖 ${days} 天，按 365 ÷ ${days} 折算为全年`;
  return `${year} 年化收益率 = ${year} 年已实现盈亏 ÷ 固定本金 100,000 USDT × 365 ÷ 覆盖天数；${
    days !== null ? `${year} 年${dayText}。` : dayText
  }仅含已实现盈亏，不含末尾未平仓位浮动；2025 / 2026 两年分别折算，不合并、不复利。`;
}

/** 分年年化收益率展示（带正负号与百分号） */
export function formatYearAnnualized(
  item: YearPnl | null | undefined,
): string {
  return formatSignedPercent(item?.annualizedPct ?? null);
}

/** 回测区间跨度（年），用于标注累计收益率的统计时长 */
export function formatSpanYears(
  from?: number | null,
  to?: number | null,
): string {
  if (typeof from !== 'number' || typeof to !== 'number' || !(to > from)) {
    return '';
  }
  const years = (to - from) / DAY_MS / YEAR_DAYS;
  return `约 ${years.toFixed(2)} 年`;
}

/** 区间累计收益率说明：跨年累计，不等同于年化收益率 */
export function cumulativeReturnTip(
  from?: number | null,
  to?: number | null,
): string {
  const days =
    typeof from === 'number' && typeof to === 'number' && to > from
      ? Math.round((to - from) / DAY_MS)
      : null;
  const years = days ? (days / YEAR_DAYS).toFixed(2) : null;
  return `累计收益率 = 累计已实现盈亏 ÷ 固定本金 100,000 USDT；仅含已实现盈亏，不含末尾未平仓浮动，不复利${
    days
      ? `；统计区间约 ${years} 年（${days} 天），是跨年累计收益，不等同于单年收益率`
      : ''
  }`;
}

export const MAX_DRAWDOWN_TIP =
  '最大回撤：按每笔已平仓后的累计净值（初始本金 + 已实现盈亏，含手续费与资金费）计算，从历史最高点回落到随后最低点的最大跌幅，公式 =（峰值 − 谷值）÷ 峰值 × 100%。只统计已实现净值，不含未平仓浮盈亏；例如净值从 120,000 跌到 100,000，回撤约 16.67%。合约马丁页另有「含浮亏最大回撤」，会把持仓期间的未实现浮亏计入，可与本指标对照。';

/** 多列对比表行标题用口径说明（纯文本） */
export function yearPnlMethodText(year: number): string {
  return `${year} 年已平仓成交的已实现盈亏合计（含手续费与资金费），按平仓时间归属当年；仅含已实现盈亏，不含末尾未平仓位浮动。固定本金、不复利；2025 / 2026 两年分别汇总，不合并。`;
}

/** 硬止损明细列表：每个时间点可点击，在 K 线图上居中定位该次止损 */
export function StopLossTradeList({
  trades,
  onLocateTrade,
  selectedTradeId = null,
}: {
  trades: SimTrade[];
  onLocateTrade?: (id: string, ts: number) => void;
  selectedTradeId?: string | null;
}) {
  if (!trades.length) {
    return <span>本期未触发硬止损。</span>;
  }
  return (
    <ul className="stop-loss-list">
      {trades.map((trade) => (
        <li key={trade.id}>
          <button
            type="button"
            className={`stop-loss-item ${
              selectedTradeId === trade.id ? 'selected' : ''
            }`}
            title="点击在 K 线图上居中定位该次止损"
            onClick={(event) => {
              onLocateTrade?.(trade.id, trade.exitTs);
              event.currentTarget.blur();
            }}
          >
            <span className="stop-loss-time">{formatDateTime(trade.exitTs)}</span>
            <span className={`side-badge ${trade.side}`}>
              {trade.side === 'long' ? '多' : '空'}
            </span>
            <span className="stop-loss-pnl down">
              {fixedSigned(trade.pnl, 2)} USDT
            </span>
            <span className="stop-loss-prices">
              {fixed(trade.entryPrice, 1)} → {fixed(trade.exitPrice, 1)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** 统计卡：两种口径同一套顺序与字段 */
export function StatsCards({
  result,
  from,
  to,
  hideReversals = false,
  omitLossCards = false,
  countLabel = '成交笔数',
  stopLossCount,
  stopLossPct,
  onLocateTrade,
  selectedTradeId = null,
}: {
  result: SimResult;
  from: number | null;
  to: number | null;
  /** 合约马丁格尔等没有反手口径的页面：只保留资金费卡，不显示反手次数 */
  hideReversals?: boolean;
  /** 合约马丁格尔页把盈亏比 / 最大回撤 / 硬止损 / 最大连亏等亏损相关卡并入「风险指标」面板，主统计卡不再重复展示 */
  omitLossCards?: boolean;
  countLabel?: string;
  /** 设置了硬止损时传入触发次数与止损比例，用于在统计卡中展示硬止损次数 */
  stopLossCount?: number;
  stopLossPct?: number | null;
  /** 硬止损明细列表点击时间点：在 K 线图上居中定位 */
  onLocateTrade?: (id: string, ts: number) => void;
  selectedTradeId?: string | null;
}) {
  const startBalance = 100_000;
  const stats = result.stats;
  const totalPct = ((result.balance - startBalance) / startBalance) * 100;
  const interval = openInterval(from, to, stats.count);
  const yearlyPnl = computeYearlyPnl(result, from, to);
  const spanYears = formatSpanYears(from, to);
  const winTrades = result.trades.filter((trade) => trade.pnl > 0);
  const avgWin =
    winTrades.length > 0
      ? winTrades.reduce((sum, trade) => sum + trade.pnl, 0) / winTrades.length
      : null;
  const stopTrades = result.trades.filter((trade) => trade.reason === 'stop');
  const avgStopPnl =
    stopTrades.length > 0
      ? stopTrades.reduce((sum, trade) => sum + trade.pnl, 0) /
        stopTrades.length
      : null;
  const stopLossAbs = avgStopPnl === null ? null : Math.abs(avgStopPnl);
  const stopLossTip = {
    title: '硬止损明细',
    width: 430,
    meta: stopTrades.length
      ? `${stopTrades.length} 次 · 点击时间定位 K 线`
      : '本期未触发',
    content: (
      <StopLossTradeList
        trades={stopTrades}
        onLocateTrade={onLocateTrade}
        selectedTradeId={selectedTradeId}
      />
    ),
    footer: stopTrades.length
      ? '持仓期间价格相对均价反向触及硬止损线、触发整轮平仓止损的轮次；点击任一时间在 K 线图上居中定位；盈亏为整轮净亏损（含手续费与资金费），价格列为持仓均价 → 止损出场价。'
      : '持仓期间价格相对均价反向触及硬止损线、触发整轮平仓止损的次数；同一根 K 线若先触发止盈 / 强平，则按原有离场处理，不计入硬止损。',
  };

  const cards: {
    label: string;
    value: string;
    hint?: string;
    tip?:
      | string
      | Pick<
          TooltipProps,
          'title' | 'meta' | 'content' | 'sections' | 'footer' | 'width'
        >;
    tone?: 'up' | 'down';
  }[] = [
    {
      label: '累计盈亏',
      value: fixedSigned(stats.netPnl, 2),
      hint: `${fixedSigned(totalPct, 2)}%${
        spanYears ? ` · 累计收益率（${spanYears}）` : ''
      }`,
      tip: cumulativeReturnTip(from, to),
      tone: stats.netPnl >= 0 ? 'up' : 'down',
    },
    ...yearlyPnl.map((item) => ({
      label: `${item.year} 年盈亏`,
      value: formatYearPnl(item),
      hint:
        item.pnl === null
          ? '无覆盖数据'
          : `USDT · 占本金 ${fixedSigned((item.pnl / startBalance) * 100, 2)}%`,
      tip: yearPnlTipProps(item),
      tone:
        item.pnl === null
          ? undefined
          : item.pnl >= 0
            ? ('up' as const)
            : ('down' as const),
    })),
    ...yearlyPnl.map((item) => ({
      label: `${item.year} 年化收益率`,
      value: formatYearAnnualized(item),
      hint:
        item.coveredDays === null
          ? '无覆盖数据'
          : item.coveredDays >= YEAR_DAYS
            ? `${Math.round(item.coveredDays)} 天 · 满年`
            : `${Math.round(item.coveredDays)} 天折算 365 天`,
      tip: yearAnnualizedTipProps(item),
      tone:
        item.annualizedPct === null
          ? undefined
          : item.annualizedPct >= 0
            ? ('up' as const)
            : ('down' as const),
    })),
    {
      label: '胜率',
      value: `${fixed(stats.winRate, 1)}%`,
      hint: `${stats.wins} 胜 / ${stats.losses} 负`,
      tip: WIN_RATE_TIP,
    },
    ...(omitLossCards
      ? []
      : [
          {
            label: '盈亏比',
            value: fixed(stats.profitFactor, 2),
            hint: '总盈利 / 总亏损',
            tip: PAYOFF_RATIO_TIP,
          },
        ]),
    {
      label: '每笔期望',
      value: fixed(stats.expectancy, 2),
      hint: 'USDT / 笔',
    },
    ...(omitLossCards
      ? []
      : [
          {
            label: '最大回撤',
            value: `${fixed(stats.maxDrawdown, 2)}%`,
            hint: '按已实现净值峰谷',
            tip: MAX_DRAWDOWN_TIP,
          },
        ]),
    ...(typeof stopLossCount === 'number' &&
    stopLossPct != null &&
    !omitLossCards
      ? [
          {
            label: '硬止损次数',
            value: `${stopLossCount}`,
            hint: `止损 ${fixed(stopLossPct * 100, 2)}% · 占轮次 ${fixed(
              stats.count ? (stopLossCount / stats.count) * 100 : 0,
              1,
            )}%`,
            tip: stopLossTip,
            tone: (stopLossCount > 0 ? 'down' : undefined) as 'down' | undefined,
          },
        ]
      : []),
    ...(omitLossCards ||
    (typeof stopLossCount === 'number' && stopLossPct != null)
      ? [
          {
            label: '平均盈利（每轮）',
            value: avgWin === null ? '—' : fixedSigned(avgWin, 2),
            hint:
              avgWin === null
                ? '暂无盈利轮'
                : `USDT / 轮 · 共 ${winTrades.length} 个盈利轮`,
            tip: '所有已平仓且净盈亏 > 0 的轮次，按轮平均的净盈利（已扣手续费与资金费）；用于观察马丁「小盈利」的平均量级。',
            tone: (avgWin !== null && avgWin > 0 ? 'up' : undefined) as
              | 'up'
              | undefined,
          },
        ]
      : []),
    ...(typeof stopLossCount === 'number' &&
    stopLossPct != null &&
    !omitLossCards
      ? [
          {
            label: '硬止损平均亏损',
            value: avgStopPnl === null ? '—' : fixedSigned(avgStopPnl, 2),
            hint:
              avgStopPnl === null
                ? '本期未触发硬止损'
                : stopLossAbs !== null && avgWin !== null && avgWin > 0
                  ? `USDT / 次 · 约抵消 ${fixed(stopLossAbs / avgWin, 1)} 轮盈利`
                  : `USDT / 次 · 占本金 ${fixed(
                      stopLossAbs !== null
                        ? (stopLossAbs / startBalance) * 100
                        : 0,
                      2,
                    )}%`,
            tip:
              '平仓原因为硬止损的已平仓轮次，按次平均的净亏损（含手续费与资金费）。可与「平均盈利（每轮）」对比：平均一次硬止损亏损相当于多少轮小盈利，用来判断盈亏比与尾部风险是否匹配。',
            tone: (avgStopPnl !== null && avgStopPnl < 0 ? 'down' : undefined) as
              | 'down'
              | undefined,
          },
        ]
      : []),
    ...(omitLossCards
      ? []
      : [
          {
            label: '最大连亏',
            value: `${stats.maxConsecutiveLosses}`,
            hint: '笔',
          },
        ]),
    {
      label: countLabel,
      value: `${stats.count}`,
      hint: '已平仓',
    },
    {
      label: '平均开仓间隔',
      value: interval.value,
      hint: interval.hint,
    },
  ];

  if (result.mode === 'reverse') {
    if (!hideReversals) {
      cards.push({
        label: '反手次数',
        value: `${result.reversals}`,
        hint: '平旧仓 + 反向开仓',
      });
    }
    const funding = result.funding;
    if (funding) {
      cards.push({
        label: '累计资金费',
        value: fixedSigned(funding.totalCost, 2),
        hint: `已计 ${funding.chargedPeriods} 期${
          funding.missingPeriods ? ` · 缺 ${funding.missingPeriods} 期未计` : ''
        } · 正付负收`,
        tip: `${funding.note}\n累计支付 ${fixed(funding.totalPaid, 2)} USDT，累计收取 ${fixed(
          funding.totalReceived,
          2,
        )} USDT（仅统计已平仓成交，末尾未平仓位见浮动持仓；正数 = 净支付，负数 = 净收取）。`,
        tone:
          funding.totalCost > 0 ? 'down' : funding.totalCost < 0 ? 'up' : undefined,
      });
    }
  }

  cards.push({
    label: '浮动持仓',
    value: result.floating ? fixedSigned(result.floating.pnl, 2) : '无',
    tip: result.floating
      ? `${result.floating.side === 'long' ? '多' : '空'} ${
          result.floating.bars
        } 根未平，按最后收盘价并预估扣 ${fixed(
          result.roundTripFee ?? 10,
          2,
        )} USDT 双边手续费；含浮动盈亏净值 ${fixed(
          result.equityValue,
          2,
        )}`
      : '末尾无未平仓位',
    tone: result.floating ? (result.floating.pnl >= 0 ? 'up' : 'down') : undefined,
  });

  return (
    <>
      <section className="stats-grid">
        {cards.map((card) => {
          const tipProps =
            !card.tip
              ? null
              : typeof card.tip === 'string'
                ? { title: card.label, meta: '说明', content: card.tip }
                : card.tip;
          return (
            <div className="stat-card" key={card.label}>
              <span className="stat-card-label">
                {card.label}
                {tipProps ? (
                  <Tooltip {...tipProps} focusable>
                    <Info
                      className="ui-icon stat-card-tip"
                      size={12}
                      aria-label={`${card.label}说明`}
                    />
                  </Tooltip>
                ) : null}
              </span>
              <span className={`stat-card-value ${card.tone ?? ''}`}>{card.value}</span>
              {card.hint ? <span className="stat-card-hint">{card.hint}</span> : null}
            </div>
          );
        })}
      </section>
      {result.funding?.applied ? (
        <p className="chart-hint">{result.funding.note}</p>
      ) : null}
    </>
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
  lastBarTs,
  fundingApplied = false,
  onTradeClick,
  selectedTradeId = null,
}: {
  trades: SimTrade[];
  floating?: SimFloatingPosition | null;
  /** 最新已收盘 15m K 线时间，用于计算未平仓位的持仓时长 */
  lastBarTs?: number | null;
  /** 当前口径是否逐期计资金费（仅反手模式为 true） */
  fundingApplied?: boolean;
  /** 点击成交行：回传行标识与开仓时间戳，用于在 K 线图上定位 */
  onTradeClick?: (id: string, ts: number) => void;
  selectedTradeId?: string | null;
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
                className={
                  [
                    column.label === '开仓依据' ? 'trade-basis' : '',
                    column.numeric ? 'num-head' : '',
                  ]
                    .filter(Boolean)
                    .join(' ') || undefined
                }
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
            const clickable = Boolean(onTradeClick);
            const selected = selectedTradeId === trade.id;
            return (
              <tr
                key={virtualRow.key}
                className={`trade-row ${clickable ? 'clickable-row' : ''} ${selected ? 'selected-row' : ''}`}
                data-index={virtualRow.index}
                tabIndex={clickable ? 0 : undefined}
                title={clickable ? '点击定位到对应 K 线' : undefined}
                onClick={() => onTradeClick?.(trade.id, trade.entryTs)}
                onKeyDown={(event) => {
                  if (clickable && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault();
                    onTradeClick?.(trade.id, trade.entryTs);
                  }
                }}
              >
                <td className="mono-cell">{formatDateTime(trade.entryTs)}</td>
                <td>{formatDuration(trade.entryTs, trade.exitTs)}</td>
                <td>
                  <span className={`side-badge ${trade.side}`}>{SIDE_LABEL[trade.side]}</span>
                </td>
                <td className="num-cell">{fixed(trade.entryPrice, 1)}</td>
                <td className="num-cell">{fixed(trade.exitPrice, 1)}</td>
                <td className="num-cell">
                  <Tooltip
                    {...qtyTip(trade.qty, trade.entryPrice, trade.notional)}
                    focusable
                  >
                    {qtyText(trade.qty)}
                  </Tooltip>
                </td>
                <td className={`num-cell ${trade.pnl >= 0 ? 'up' : 'down'}`}>
                  {fixedSigned(trade.pnl, 2)}
                </td>
                <td
                  className={`num-cell ${
                    fundingApplied
                      ? trade.fundingCost > 0
                        ? 'down'
                        : trade.fundingCost < 0
                          ? 'up'
                          : ''
                      : ''
                  }`}
                >
                  {fundingApplied ? (
                    <Tooltip
                      {...fundingTip(
                        trade.fundingCost,
                        trade.fundingPeriods,
                        trade.fundingMissingPeriods,
                        trade.notional,
                      )}
                      focusable
                    >
                      <span>{fixedSigned(trade.fundingCost, 2)}</span>
                    </Tooltip>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="num-cell">{fixed(trade.equityAtEntry, 2)}</td>
                <td className="num-cell">{fixed(trade.balanceAfter, 2)}</td>
                <td className={trade.regime === 'trend' ? 'regime-trend' : 'regime-range'}>
                  <Tooltip {...marketTip(trade.market)} focusable>
                    <span>
                      {trade.regime === 'trend'
                        ? REGIME_LABEL.trend
                        : trade.regime === 'range'
                          ? REGIME_LABEL.range
                          : '—'}
                    </span>
                  </Tooltip>
                </td>
                <td>{REASON_LABEL[trade.reason]}</td>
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
            <tr
              className={`trade-row floating-row ${onTradeClick ? 'clickable-row' : ''} ${
                selectedTradeId === `floating-${floating.entryTs}` ? 'selected-row' : ''
              }`}
              data-floating="true"
              tabIndex={onTradeClick ? 0 : undefined}
              title={onTradeClick ? '点击定位到对应 K 线' : undefined}
              onClick={() =>
                onTradeClick?.(`floating-${floating.entryTs}`, floating.entryTs)
              }
              onKeyDown={(event) => {
                if (
                  onTradeClick &&
                  (event.key === 'Enter' || event.key === ' ')
                ) {
                  event.preventDefault();
                  onTradeClick(`floating-${floating.entryTs}`, floating.entryTs);
                }
              }}
            >
              <td className="mono-cell">{formatDateTime(floating.entryTs)}</td>
              <td>
                {lastBarTs != null ? formatDuration(floating.entryTs, lastBarTs) : '—'}
              </td>
              <td>
                <span className={`side-badge ${floating.side}`}>
                  {SIDE_LABEL[floating.side]}
                </span>
              </td>
              <td className="num-cell">{fixed(floating.entryPrice, 1)}</td>
              <td className="num-cell">{fixed(floating.lastPrice, 1)}</td>
              <td className="num-cell">
                <Tooltip
                  {...qtyTip(floating.qty, floating.entryPrice, floating.notional)}
                  focusable
                >
                  {qtyText(floating.qty)}
                </Tooltip>
              </td>
              <td className={`num-cell ${floating.pnl >= 0 ? 'up' : 'down'}`}>
                {fixedSigned(floating.pnl, 2)}
              </td>
              <td
                className={`num-cell ${
                  fundingApplied
                    ? floating.fundingCost > 0
                      ? 'down'
                      : floating.fundingCost < 0
                        ? 'up'
                        : ''
                    : ''
                }`}
              >
                {fundingApplied ? (
                  <Tooltip
                    {...fundingTip(
                      floating.fundingCost,
                      floating.fundingPeriods,
                      floating.fundingMissingPeriods,
                      floating.notional,
                    )}
                    focusable
                  >
                    <span>{fixedSigned(floating.fundingCost, 2)}</span>
                  </Tooltip>
                ) : (
                  '—'
                )}
              </td>
              <td className="num-cell">{fixed(floating.equityAtEntry, 2)}</td>
              <td className="num-cell">—</td>
              <td className="num-cell">—</td>
              <td>未平仓</td>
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

const TRADE_SECTION_HINT =
  '初始本金 100,000 USDT：首笔「成交前净值」= 100,000.00，之后每笔按 10,000 USDT 名义、1x 杠杆加双边手续费 10 USDT 逐笔累计。反手模式另按 8 小时结算点逐期扣资金费（多头付正费率、空头收正费率，正数 = 净支付、负数 = 净收取）；ATR 口径不计资金费。费率历史从 2025-01-01 起（近期 OKX + 早期 Binance U 本位补齐），仍覆盖不到的结算点按 0 未计并在资金费列标注。';

/** 成交明细区块标题：全量条数 + 右侧口径说明 Tooltip（三处策略页共用） */
export function TradeSectionTitle({
  label,
  count,
  note,
  hint,
}: {
  label: string;
  count: number;
  note?: string;
  /** 成交明细口径说明；不传时沿用 1x 固定 10,000 名义的通用文案 */
  hint?: string;
}) {
  return (
    <h3 className="trade-section-title">
      成交明细 · {label}（共 {count} 笔（全部列出））
      <Tooltip
        title="成交明细说明"
        meta="口径"
        sections={[
          { label: '净值与手续费', content: hint ?? TRADE_SECTION_HINT },
          ...(note ? [{ label: '市场判定', content: note }] : []),
        ]}
        focusable
      >
        <Info
          className="ui-icon trade-section-tip"
          size={13}
          aria-label="成交明细说明"
        />
      </Tooltip>
    </h3>
  );
}
