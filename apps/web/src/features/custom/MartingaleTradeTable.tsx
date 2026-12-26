import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Tooltip } from '@/components/Tooltip';
import { fixed, fixedSigned } from '@/features/market/lib/format';
import {
  REGIME_LABEL,
  REASON_LABEL,
  SIDE_LABEL,
  formatDateTime,
  marketTip,
} from '@/features/backtest/ui';
import type {
  MartingaleFloating,
  MartingaleTrade,
} from '@/types/custom';

const ROW_HEIGHT = 27;
const OVERSCAN = 8;

/** 列宽百分比合计 100%，与其它策略页的成交明细一样固定列宽 */
interface MartingaleColumn {
  label: string;
  width: string;
  tip?: string;
  /** 数值列：右对齐 + 等宽数字字体 */
  numeric?: boolean;
  /** 时间列：保持左对齐，仅使用等宽数字字体 */
  mono?: boolean;
}

const COLUMNS: MartingaleColumn[] = [
  { label: '开仓', width: '9.5%', mono: true, tip: '本轮首单开仓时间（第一层成交）' },
  {
    label: '持仓时长',
    width: '6.4%',
    tip: '平仓时间 − 首单开仓时间；未平仓位按首单到最新已收盘 K 线计算',
  },
  { label: '方向', width: '3%' },
  {
    label: '类别',
    width: '8%',
    tip: '按本轮开首单时确定的加仓倍数分类：2x 为经典二叉马丁，<2x 为软马丁（1.5x / 1.9x）；M10 / M11 / M12 每轮由 BOLL 带宽分位决定本轮用哪一种，一轮内固定',
  },
  { label: '首单价', width: '5.2%', numeric: true, tip: '第一层开仓成交价' },
  {
    label: '持仓均价',
    width: '5.4%',
    numeric: true,
    tip: '各层 BTC 数量加权后的持仓均价；悬停可看逐层加仓价格',
  },
  { label: '出场价', width: '5%', numeric: true, tip: '整轮平仓价；爆仓按强平价（跳空按开盘价），趋势反转反手按 EMA 交叉确认当根 15m 收盘价，突破止损按突破信号确认当根 15m 收盘价' },
  { label: 'BTC 数量', width: '5%', numeric: true, tip: '各层 BTC 数量合计' },
  {
    label: '名义 / 保证金',
    width: '6.5%',
    numeric: true,
    tip: '名义 = 各层开仓名义合计；保证金 = 各层名义 ÷ 杠杆（初始保证金，逐仓下为本轮占用，全仓下由整个账户权益共同担保）',
  },
  {
    label: '强平价',
    width: '5.2%',
    numeric: true,
    tip: '按所选保证金模式（逐仓按最终持仓均价，全仓按账户整体权益）、10x 杠杆与维持保证金率 0.5% 计算的强平价；悬停可看首单强平价与期间最小强平缓冲',
  },
  {
    label: '最大浮亏',
    width: '5.8%',
    numeric: true,
    tip: '本轮持仓期间相对本轮起始权益的最大浮亏（含已付手续费与资金费），正数展示为 −金额；百分比相对本轮起始权益',
  },
  {
    label: '盈亏',
    width: '6.2%',
    numeric: true,
    tip: '整轮净盈亏 = 方向 × (出场价 − 持仓均价) × 总数量 − 手续费（开仓 + 加仓 + 平仓）− 资金费',
  },
  {
    label: '资金费',
    width: '5%',
    numeric: true,
    tip: '按 8 小时结算点对当前持仓逐期计费：每期 = 持仓 BTC 数量 × 结算时价格 × 当期费率；多头付正费率、空头收正费率，正数 = 净支付，负数 = 净收取',
  },
  {
    label: '盈亏净值',
    width: '5.6%',
    numeric: true,
    tip: '整轮平仓后的账户盈亏净值 = 固定本金 100,000 + 截至本轮的累计已实现盈亏',
  },
  {
    label: '市场',
    width: '5.5%',
    tip: '按开首单那根 K 线的市况判定（布林带宽分位）：BOLL(20,2) 带宽近 96 根分位 ≥60% 为趋势市，<60% 为震荡市；仅作复盘标注，不参与马丁格尔开仓过滤',
  },
  {
    label: '平仓原因',
    width: '6.5%',
    tip: '止盈 / 硬止损 / 爆仓强平 / 趋势反转反手（M5 / M9：15m EMA50 × 4H EMA80 金叉死叉）/ 趋势市反手（M8：按所选趋势市口径判定方向，与持仓相反时当根收盘平旧轮并同价反手，同向不动、空仓不追）/ 突破止损（M6 C2 / M7 C6：持空遇放量向上突破或持多遇放量向下突破时，方向相反才收盘止损；下一根 15m 按 M4 的 15m EMA50 × 4H EMA80 重新判断开仓方向；持同向仓不操作）/ M10 与 M5 相同：15m EMA50 × 4H EMA80 金叉 / 死叉当根 15m 收盘反手；止盈与硬止损按页面档位配置（止盈默认 0.8%、硬止损默认 5%，可选 3% / 5% / 8%），离场按所选止盈、所选硬止损、趋势反转反手、强平与止盈滚动续单/ M11 与 M9 相同（放宽到 VWAP 1.0%，续单免确认）',
  },
  {
    label: '开仓依据',
    width: '6.2%',
    tip: '首单依据、逐层加仓记录、持仓均价、强平价、反手触发与浮亏记录；悬停查看完整内容',
  },
];

function qtyText(qty: number): string {
  return qty.toFixed(8).replace(/\.?0+$/, '') || '0';
}

function categoryInfo(
  multiplier: number,
  regimeTrend: boolean | null,
): { label: string; tip: string } {
  const soft = multiplier < 1.999999;
  const kind = soft ? '软马丁' : '经典二叉马丁';
  const rate = `${Number(multiplier.toFixed(2))}x`;
  const regime =
    regimeTrend === null
      ? ''
      : `；本轮 BOLL 带宽分位 ${regimeTrend ? '≥ 阈值 → 宽幅/趋势市' : '< 阈值 → 常态/震荡市'}`;
  return {
    label: `${kind} ${rate}`,
    tip: soft
      ? `软马丁（本轮加仓倍数 ${rate}）：首单名义更大、加仓斜率更小，满层摊低均价能力弱于 2x；按开首单时的倍数计算${regime}。`
      : `经典二叉马丁（本轮加仓倍数 ${rate}）：每层按上一层的 ${rate} 名义加仓${regime}。`,
  };
}

function formatDuration(entryTs: number, exitTs: number): string {
  const minutes = Math.max(0, Math.round((exitTs - entryTs) / 60_000));
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const mins = minutes % 60;
  if (days > 0) return hours > 0 ? `${days} 天 ${hours} 小时` : `${days} 天`;
  if (hours > 0) return mins > 0 ? `${hours} 小时 ${mins} 分钟` : `${hours} 小时`;
  return `${mins} 分钟`;
}

function notesTip(notes: string[]) {
  return {
    title: '开仓依据与风控记录',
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

function avgTip(trade: MartingaleTrade) {
  return {
    title: '持仓均价',
    meta: `${trade.layers} 层 · 加仓 ${trade.addCount} 次`,
    sections: [
      {
        label: '首单价格',
        content: `${fixed(trade.firstEntryPrice, 1)} · 各层名义合计 ${fixed(
          trade.notional,
          2,
        )} USDT`,
      },
      {
        label: '逐层价格',
        content: trade.layerDetails
          .map(
            (layer, index) =>
              `${index === 0 ? '初始订单' : `加仓单 #${index}`} ${fixed(
                layer.price,
                1,
              )}（${fixed(layer.notional, 2)} USDT）`,
          )
          .join(' → '),
      },
      {
        label: '持仓均价',
        content: `${fixed(trade.entryPrice, 2)} · 总数量 ${qtyText(trade.qty)} BTC`,
      },
    ],
  };
}

function marginTip(trade: MartingaleTrade) {
  return {
    title: '名义与保证金占用',
    meta: `${fixed(trade.notional, 2)} USDT 名义`,
    sections: [
      {
        label: '杠杆 / 模式 / 层数',
        content: `${trade.leverage}x ${trade.marginMode === 'cross' ? '全仓' : '逐仓'} · ${trade.layers} 层`,
      },
      {
        label: '峰值保证金',
        content: `${fixed(trade.marginUsed, 2)} USDT（占本轮权益 ${fixed(
          trade.peakMarginRatioPct,
          2,
        )}%）`,
      },
      {
        label: '峰值名义',
        content: `${fixed(trade.peakNotional, 2)} USDT（占本轮权益 ${fixed(
          trade.peakExposurePct,
          2,
        )}%）`,
      },
      ...(trade.skippedAdds
        ? [{ label: '保证金不足', content: `有 ${trade.skippedAdds} 次加仓因可用保证金不足被跳过` }]
        : []),
    ],
  };
}

function liqTip(trade: MartingaleTrade) {
  return {
    title: `强平价（${trade.marginMode === 'cross' ? '全仓' : '逐仓'}）`,
    meta: `${fixed(trade.liquidationPrice, 1)}`,
    sections: [
      {
        label: '首单强平价',
        content: `${fixed(trade.initialLiquidationPrice, 1)}（首单成交后）`,
      },
      {
        label: '最终强平价',
        content:
          trade.marginMode === 'cross'
            ? `${fixed(trade.liquidationPrice, 1)}（按最终持仓数量 ${qtyText(
                trade.qty,
              )} BTC、账户钱包余额与已计资金费、${trade.leverage}x 全仓与 MMR 0.5% 推导）`
            : `${fixed(trade.liquidationPrice, 1)}（按最终持仓均价 ${fixed(
                trade.entryPrice,
                1,
              )} 与 ${trade.leverage}x 逐仓、MMR 0.5% 推导）`,
      },
      {
        label: '最小强平缓冲',
        content: trade.liquidated
          ? '本轮已触发强平，缓冲归 0'
          : `持仓期间价格距强平价最近 ${fixed(trade.minLiquidationBufferPct, 2)}%`,
      },
    ],
  };
}

function fundingTip(cost: number, periods: number, missing: number) {
  return {
    title: '资金费',
    meta: `${fixedSigned(cost, 2)} USDT（${cost >= 0 ? '净支付' : '净收取'}）`,
    sections: [
      {
        label: '计费方式',
        content:
          '按 8 小时结算点对当前持仓逐期计费：每期 = 持仓 BTC 数量 × 结算时价格 × 当期资金费率；多头付正费率、空头收正费率',
      },
      {
        label: '本轮成交',
        content: `已计费 ${periods} 期${
          missing > 0 ? `；缺资金费率数据未计 ${missing} 期（按 0，不编造费率）` : ''
        }`,
      },
    ],
  };
}

type ReversalKind = 'trend' | 'trendRegime' | 'breakout';

const REASON_LABEL_MG: Record<string, string> = {
  ...REASON_LABEL,
  tp: '止盈',
  liquidation: '爆仓强平',
  stop: '硬止损',
};

/** 把「反手」拆成趋势反转反手 / 突破止损，并给出可读的触发说明 */
function exitReasonInfo(
  trade: MartingaleTrade,
  reversalKind: ReversalKind | null,
  breakoutMode: string | null,
  trendRegimeStopOnly = false,
): { label: string; tone: 'tp' | 'stop' | 'liquidation' | 'reverse'; tip: string } {
  if (trade.reason === 'reverse') {
    /** 优先按该笔交易的实际触发来源展示，老数据缺少 reverseKind 时退回方案级默认类型 */
    const kind: ReversalKind | null =
      trade.reverseKind === 'trendRegime'
        ? 'trendRegime'
        : trade.reverseKind === 'emaCross'
          ? 'trend'
          : trade.reverseKind === 'breakout'
            ? 'breakout'
            : reversalKind === 'trendRegime'
              ? 'trendRegime'
              : reversalKind === 'breakout'
                ? 'breakout'
                : reversalKind === 'trend'
                  ? 'trend'
                  : null;
    if (kind === 'breakout') {
      const modeLabel = breakoutMode ? ` ${breakoutMode} 口径` : '';
      return {
        label: '突破止损',
        tone: 'reverse',
        tip: `突破止损（${modeLabel.trim() || '突破止损'}）：双向放量突破止损。持空仓遇到放量向上突破信号（方向相反），或持多仓遇到放量向下突破信号（方向相反），在信号确认的当根 15m 收盘立即按收盘价平掉当前轮止损（只收平仓费）；不在同一收盘价强制开仓，下一根 15m 收盘严格按 M4 的 15m EMA50 × 4H EMA80 趋势过滤重新判断开仓方向与时机。持同向仓（多遇向上 / 空遇向下）不平仓、不操作。`,
      };
    }
    if (kind === 'trendRegime') {
      if (trendRegimeStopOnly) {
        return {
          label: '趋势市反向止损',
          tone: 'reverse',
          tip: '趋势市反向止损（M8）：持仓期间按所选趋势市口径（早识别标准 8b / 最高正确率标准 6 / 两段式 8b+6/7d / 稳健 7d）判断方向；同向不操作，方向相反时在信号确认的当根 15m 收盘立即按收盘价平掉当前轮止损（只收平仓手续费）；不在同一收盘价强制开仓，下一根 15m 收盘按 15m EMA50 × 4H EMA80 趋势过滤重新判断方向与开仓时机；空仓不追信号。',
        };
      }
      return {
        label: '趋势市反手',
        tone: 'reverse',
        tip: '趋势市止损反手（M13–M15）：持仓期间按方案配置的标准 6（VWAP 1.0%–1.5%）趋势信号判断方向；同向不操作，方向相反时在信号确认的当根 15m 收盘立即按收盘价平掉当前轮，并立刻以同一收盘价按趋势信号方向开新一轮；平仓与开仓分别收手续费，空仓不追信号。',
      };
    }
    if (kind === 'trend') {
      return {
        label: '趋势反转反手',
        tone: 'reverse',
        tip: '趋势反转反手：持仓期间 15m EMA50 与 4H EMA80 出现金叉 / 死叉（4H EMA80 取最近一根已收盘 4H K 线，盘中不变），在确认当根 15m 收盘立即按收盘价平掉当前轮，并按新趋势方向在同一收盘价反向开新一轮；平仓与开仓分别收手续费（M13–M15 另要求持仓满 32 根 15m 且当根 BOLL 带宽分位 ≥40%）。',
      };
    }
    return {
      label: '反手',
      tone: 'reverse',
      tip: '主动平掉旧仓并在同一收盘价反向开新一轮，平旧仓与开新仓分别收手续费。',
    };
  }
  if (trade.reason === 'liquidation') {
    return {
      label: '爆仓强平',
      tone: 'liquidation',
      tip: '价格触及强平价，按强平价整轮强平（若当根跳空越过强平价则按开盘价成交）；手续费与资金费照计。',
    };
  }
  if (trade.reason === 'stop') {
    return {
      label: '硬止损',
      tone: 'stop',
      tip: '价格触及相对持仓均价反向的固定止损比例，整轮按止损价平仓（跳空按开盘价）。',
    };
  }
  if (trade.reason === 'trail') {
    return {
      label: '移动止盈',
      tone: 'tp',
      tip: '浅层 L0–L1 净利达到 +0.9% 激活移动止盈，保本锁 +0.5%、自峰值回撤 0.3% 平仓。',
    };
  }
  if (trade.reason === 'timeout') {
    return {
      label: '时间止损',
      tone: 'stop',
      tip: '持仓超过 36h 降为保本微利逃生（净利 ≥ +0.1% 按收盘平仓）；超过 48h 仍深套且 4H 趋势转强不利时按当根收盘全平。',
    };
  }
  if (trade.reason === 'circuit') {
    return {
      label: '账户硬熔断',
      tone: 'liquidation',
      tip: '账户含浮亏权益相对初始本金 100,000 USDT 浮亏达 −15% 时按当根收盘价平掉全部持仓，并停止后续开仓 / 补仓。',
    };
  }
  if (trade.reason === 'tp') {
    return {
      label: '止盈',
      tone: 'tp',
      tip: '价格触及相对持仓均价的固定止盈档位，整轮止盈平仓。',
    };
  }
  return {
    label: REASON_LABEL_MG[trade.reason] ?? trade.reason,
    tone: 'tp',
    tip: '按该方案的离场条件整轮平仓。',
  };
}

/** 合约马丁格尔成交明细：样式与其它策略页一致，额外展示强平价 / 最大浮亏 / 保证金占用与明确的反手止损原因 */
export function MartingaleTradeTable({
  trades,
  floating,
  lastBarTs,
  reversalKind = null,
  breakoutMode = null,
  trendRegimeStopOnly = false,
  onTradeClick,
  selectedTradeId = null,
}: {
  trades: MartingaleTrade[];
  floating?: MartingaleFloating | null;
  lastBarTs?: number | null;
  reversalKind?: ReversalKind | null;
  breakoutMode?: string | null;
  /** 趋势市反向信号是否只平仓不强开（M8 为 true，M13–M15 为 false） */
  trendRegimeStopOnly?: boolean;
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

  // 默认滚到最新一行，与其它策略页的成交明细一致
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
    <div className="trades-scroll martingale-scroll" ref={scrollRef}>
      <table className="trades-table trade-table martingale-trade-table">
        <colgroup>
          {COLUMNS.map((column) => (
            <col key={column.label} style={{ width: column.width }} />
          ))}
        </colgroup>
        <thead ref={headRef}>
          <tr>
            {COLUMNS.map((column) => (
              <th key={column.label} className={column.numeric ? 'num-head' : undefined}>
                {column.tip ? (
                  <Tooltip
                    title={column.label}
                    meta="列说明"
                    content={column.tip}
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
              <td colSpan={COLUMNS.length} className="trade-spacer" style={{ height: topPad }} />
            </tr>
          ) : null}
          {virtualRows.map((virtualRow) => {
            const trade = trades[virtualRow.index];
            const liquidated = trade.reason === 'liquidation';
            const reasonInfo = exitReasonInfo(
              trade,
              reversalKind,
              breakoutMode,
              trendRegimeStopOnly,
            );
            const clickable = Boolean(onTradeClick);
            const selected = selectedTradeId === trade.id;
            return (
              <tr
                key={virtualRow.key}
                className={`trade-row ${trade.reason === 'reverse' ? 'reverse-row' : ''} ${clickable ? 'clickable-row' : ''} ${selected ? 'selected-row' : ''}`}
                data-index={virtualRow.index}
                data-reason={trade.reason}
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
                  <span className={`side-badge ${trade.side}`}>
                    {SIDE_LABEL[trade.side]}
                  </span>
                </td>
                <td>
                  <Tooltip
                    title="类别"
                    meta={categoryInfo(trade.multiplier, trade.regimeTrend).label}
                    content={categoryInfo(trade.multiplier, trade.regimeTrend).tip}
                    focusable
                  >
                    <span>{categoryInfo(trade.multiplier, trade.regimeTrend).label}</span>
                  </Tooltip>
                </td>
                <td className="num-cell">{fixed(trade.firstEntryPrice, 1)}</td>
                <td className="num-cell">
                  <Tooltip {...avgTip(trade)} focusable>
                    <span>{fixed(trade.entryPrice, 1)}</span>
                  </Tooltip>
                </td>
                <td className="num-cell">{fixed(trade.exitPrice, 1)}</td>
                <td className="num-cell">
                  <Tooltip
                    title="BTC 数量"
                    meta={`${qtyText(trade.qty)} BTC`}
                    content={`各层 BTC 数量合计；名义 ${fixed(
                      trade.notional,
                      2,
                    )} USDT ÷ 持仓均价 ${fixed(trade.entryPrice, 1)}`}
                    focusable
                  >
                    <span>{qtyText(trade.qty)}</span>
                  </Tooltip>
                </td>
                <td className="num-cell">
                  <Tooltip {...marginTip(trade)} focusable>
                    <span>{fixed(trade.notional, 0)}</span>
                  </Tooltip>
                </td>
                <td className={`num-cell ${liquidated ? 'down' : ''}`}>
                  <Tooltip {...liqTip(trade)} focusable>
                    <span>
                      {fixed(trade.liquidationPrice, 1)}
                      {liquidated ? ' !' : ''}
                    </span>
                  </Tooltip>
                </td>
                <td className={`num-cell ${trade.maxFloatingLoss > 0 ? 'down' : ''}`}>
                  <Tooltip
                    title="最大浮亏"
                    meta={`−${fixed(trade.maxFloatingLoss, 2)} USDT（${fixed(
                      trade.maxFloatingLossPct,
                      2,
                    )}%）`}
                    content={`相对本轮起始权益的最大浮亏（含已付开仓 / 加仓手续费与已计资金费），按该轮 15m 最高 / 最低价的最不利极值统计；本轮起始权益 ${fixed(
                      trade.equityAtEntry,
                      2,
                    )} USDT`}
                    focusable
                  >
                    <span>
                      {trade.maxFloatingLoss > 0
                        ? `−${fixed(trade.maxFloatingLoss, 2)}`
                        : '0.00'}
                    </span>
                  </Tooltip>
                </td>
                <td className={`num-cell ${trade.pnl >= 0 ? 'up' : 'down'}`}>
                  {fixedSigned(trade.pnl, 2)}
                </td>
                <td
                  className={`num-cell ${
                    trade.fundingCost > 0
                      ? 'down'
                      : trade.fundingCost < 0
                        ? 'up'
                        : ''
                  }`}
                >
                  <Tooltip
                    {...fundingTip(
                      trade.fundingCost,
                      trade.fundingPeriods,
                      trade.fundingMissingPeriods,
                    )}
                    focusable
                  >
                    <span>{fixedSigned(trade.fundingCost, 2)}</span>
                  </Tooltip>
                </td>
                <td className="num-cell">{fixed(trade.balanceAfter, 2)}</td>
                <td
                  className={
                    trade.regime === 'trend' ? 'regime-trend' : 'regime-range'
                  }
                >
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
                <td>
                  <Tooltip
                    title="平仓原因"
                    meta={reasonInfo.label}
                    content={reasonInfo.tip}
                    focusable
                  >
                    <span className={`trade-reason-badge ${reasonInfo.tone}`}>
                      {reasonInfo.label}
                    </span>
                  </Tooltip>
                </td>
                <td className="trade-basis">
                  <Tooltip {...notesTip(trade.entryNotes)} focusable>
                    <div className="trade-basis-text">
                      {trade.entryNotes.join('；')}
                    </div>
                  </Tooltip>
                </td>
              </tr>
            );
          })}
          {bottomPad > 0 ? (
            <tr aria-hidden="true">
              <td colSpan={COLUMNS.length} className="trade-spacer" style={{ height: bottomPad }} />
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
                {lastBarTs != null
                  ? formatDuration(floating.entryTs, lastBarTs)
                  : '—'}
              </td>
              <td>
                <span className={`side-badge ${floating.side}`}>
                  {SIDE_LABEL[floating.side]}
                </span>
              </td>
              <td>
                <Tooltip
                  title="类别"
                  meta={categoryInfo(floating.multiplier, floating.regimeTrend).label}
                  content={categoryInfo(floating.multiplier, floating.regimeTrend).tip}
                  focusable
                >
                  <span>{categoryInfo(floating.multiplier, floating.regimeTrend).label}</span>
                </Tooltip>
              </td>
              <td className="num-cell">{fixed(floating.firstEntryPrice, 1)}</td>
              <td className="num-cell">
                <Tooltip
                  title="持仓均价"
                  meta={`${floating.layers} 层 · 加仓 ${floating.addCount} 次`}
                  sections={[
                    {
                      label: '逐层价格',
                      content: floating.layerDetails
                        .map(
                          (layer, index) =>
                            `${index === 0 ? '初始订单' : `加仓单 #${index}`} ${fixed(
                              layer.price,
                              1,
                            )}`,
                        )
                        .join(' → '),
                    },
                    {
                      label: '持仓均价',
                      content: `${fixed(floating.entryPrice, 2)} · 总数量 ${qtyText(
                        floating.qty,
                      )} BTC`,
                    },
                  ]}
                  focusable
                >
                  <span>{fixed(floating.entryPrice, 1)}</span>
                </Tooltip>
              </td>
              <td className="num-cell">{fixed(floating.lastPrice, 1)}</td>
              <td className="num-cell">
                <Tooltip
                  title="BTC 数量"
                  meta={`${qtyText(floating.qty)} BTC`}
                  content={`当前总数量；名义 ${fixed(
                    floating.notional,
                    2,
                  )} USDT`}
                  focusable
                >
                  <span>{qtyText(floating.qty)}</span>
                </Tooltip>
              </td>
              <td className="num-cell">
                <Tooltip
                  title="名义与保证金占用"
                  meta={`${fixed(floating.notional, 2)} USDT 名义`}
                  content={`${floating.leverage}x ${floating.marginMode === 'cross' ? '全仓' : '逐仓'} · ${floating.layers} 层 · 峰值保证金 ${fixed(
                    floating.marginUsed,
                    2,
                  )} USDT（占本轮权益 ${fixed(
                    floating.peakMarginRatioPct,
                    2,
                  )}%）· 峰值名义占本轮权益 ${fixed(
                    floating.peakExposurePct,
                    2,
                  )}%`}
                  focusable
                >
                  <span>{fixed(floating.notional, 0)}</span>
                </Tooltip>
              </td>
              <td className="num-cell">
                <Tooltip
                  title="强平价（当前浮仓）"
                  meta={`${fixed(floating.liquidationPrice, 1)}`}
                  content={`按当前持仓数量 ${qtyText(floating.qty)} BTC、${
                    floating.marginMode === 'cross'
                      ? '账户钱包余额与已计资金费'
                      : `当前均价 ${fixed(floating.entryPrice, 1)}`
                  }、${floating.leverage}x ${
                    floating.marginMode === 'cross' ? '全仓' : '逐仓'
                  }与 MMR 0.5% 推导；当前距强平 ${fixed(
                    floating.liquidationBufferPct,
                    2,
                  )}%；止盈价 ${fixed(floating.takeProfitPrice, 1)}${
                    floating.stopLossPrice !== null
                      ? `，止损价 ${fixed(floating.stopLossPrice, 1)}`
                      : ''
                  }`}
                  focusable
                >
                  <span>{fixed(floating.liquidationPrice, 1)}</span>
                </Tooltip>
              </td>
              <td className={`num-cell ${floating.maxFloatingLoss > 0 ? 'down' : ''}`}>
                <Tooltip
                  title="最大浮亏（本轮至今）"
                  meta={`−${fixed(floating.maxFloatingLoss, 2)} USDT（${fixed(
                    floating.maxFloatingLossPct,
                    2,
                  )}%）`}
                  content="本轮从开首单到最新已收盘 K 线之间相对本轮起始权益的最大浮亏（含已付手续费与已计资金费）"
                  focusable
                >
                  <span>
                    {floating.maxFloatingLoss > 0
                      ? `−${fixed(floating.maxFloatingLoss, 2)}`
                      : '0.00'}
                  </span>
                </Tooltip>
              </td>
              <td className={`num-cell ${floating.pnl >= 0 ? 'up' : 'down'}`}>
                {fixedSigned(floating.pnl, 2)}
              </td>
              <td
                className={`num-cell ${
                  floating.fundingCost > 0
                    ? 'down'
                    : floating.fundingCost < 0
                      ? 'up'
                      : ''
                }`}
              >
                <Tooltip
                  {...fundingTip(
                    floating.fundingCost,
                    floating.fundingPeriods,
                    floating.fundingMissingPeriods,
                  )}
                  focusable
                >
                  <span>{fixedSigned(floating.fundingCost, 2)}</span>
                </Tooltip>
              </td>
              <td className="num-cell">—</td>
              <td>—</td>
              <td>未平仓</td>
              <td className="trade-basis">
                <Tooltip {...notesTip(floating.entryNotes)} focusable>
                  <div className="trade-basis-text">
                    {floating.entryNotes.join('；')}
                  </div>
                </Tooltip>
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
