import type { Candle } from '../market/types';
import type { MarketRegime, RegimeEvidence } from './regime';

/**
 * 三处策略页（A–F、情绪 S1–S4/综合、自定义 KDJ）共用的回测引擎。
 * 同一份逐根信号分别按两种离场口径回放，保证统计口径完全一致：
 * - atr：ATR 止损 + ATR 止盈 + 持有上限超时
 * - reverse：无止损无止盈无超时，反向信号即平旧仓并立刻反手开仓
 */

export type ExitMode = 'atr' | 'reverse';
export type Side = 'long' | 'short';
export type TradeReason = 'tp' | 'sl' | 'timeout' | 'reverse';

/** 固定本金 10 万 USDT（不按盈亏复利，仓位不随账户盈亏放大缩小） */
export const START_BALANCE = 100_000;
/** 每笔开仓名义固定 1 万 USDT */
export const NOTIONAL_PER_TRADE = 10_000;
/** 固定 1 倍杠杆（不额外乘杠杆倍数） */
export const LEVERAGE = 1;
/** 手续费按 1 万名义的 taker 0.05% 单边收取，开仓 + 平仓各一次 */
export const FEE_RATE = 0.0005;
export const FEE_PER_SIDE = NOTIONAL_PER_TRADE * FEE_RATE;
export const ROUND_TRIP_FEE = FEE_PER_SIDE * 2;
const BAR_MS = 15 * 60_000;

/** 仓位与费用口径说明：三处策略页的规则区直接复用同一段文字 */
export const LEVERAGE_RULE =
  '本金与杠杆：固定本金 100,000 USDT，每笔开仓名义固定 10,000 USDT，1 倍杠杆（不加杠杆倍数）；不按盈亏复利，仓位不随账户盈亏放大或缩小';
export const FEE_RULE =
  '手续费：开仓、平仓各按 10,000 USDT 名义 × 0.05% = 5 USDT 收取，单笔往返合计 10 USDT；反手时平旧仓与开新仓分别计费';
export const ATR_POSITION_RULE =
  '每笔开仓名义固定 10,000 USDT，BTC 数量 = 10,000 USDT ÷ 开仓价；与止损距离、当时盈亏净值无关';
export const REVERSE_POSITION_RULE =
  '反手口径仓位与 ATR 口径相同：每笔开仓名义固定 10,000 USDT，BTC 数量 = 10,000 USDT ÷ 开仓价';
export const PNL_RULE =
  '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费 10 USDT；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另计浮动';

/** 逐根信号：离场点位由策略自己给，没给就用 stopAtr / takeAtr 现算 */
export interface SimSignal {
  side: Side;
  stopLoss?: number;
  takeProfit?: number;
  /** 开仓依据，写进成交明细与 K 线 hover 卡片 */
  notes: string[];
}

export interface SimTrade {
  id: string;
  side: Side;
  entryTs: number;
  entryPrice: number;
  /** 开仓时的已实现净值（余额），用来核算开仓名义 */
  equityAtEntry: number;
  /** 开仓名义金额（USDT）= BTC 数量 × 开仓价 */
  notional: number;
  /** 开仓 BTC 数量 */
  qty: number;
  exitTs: number;
  exitPrice: number;
  fee: number;
  pnl: number;
  /** 这笔成交平仓后的净资金（含开仓 + 平仓两笔手续费） */
  balanceAfter: number;
  pnlPct: number;
  reason: TradeReason;
  barsHeld: number;
  entryNotes: string[];
  /** 开仓那根 K 线的市场状态（ADX + 布林带宽 + 均线偏离三项投票） */
  regime: MarketRegime | null;
  /** 判定依据，鼠标悬停时展示 */
  market: RegimeEvidence | null;
}

/** 数据末尾仍未平的仓位：只按最后收盘价估值，不算进已平仓统计 */
export interface SimFloatingPosition {
  side: Side;
  entryTs: number;
  entryPrice: number;
  /** 开仓时的已实现净值（余额） */
  equityAtEntry: number;
  /** 开仓名义金额（USDT）= BTC 数量 × 开仓价 */
  notional: number;
  /** 开仓 BTC 数量 */
  qty: number;
  lastPrice: number;
  bars: number;
  pnl: number;
  pnlPct: number;
  entryNotes: string[];
}

/** 最后一根已收盘 K 线上发生的动作：开仓 / 平仓（反手 = 平旧仓 + 反向开仓两条） */
export interface SimStatusAction {
  type: 'open' | 'close';
  /** 开仓方向，或平掉的仓位方向 */
  side: Side;
  ts: number;
  price: number;
  /** 平仓原因，开仓为空 */
  reason?: TradeReason;
  notes: string[];
}

/** 当前仍持有的仓位（按最后一根已收盘 K 线收盘价估值） */
export interface SimStatusHolding {
  side: Side;
  entryTs: number;
  entryPrice: number;
  qty: number;
  bars: number;
  stopLoss: number;
  takeProfit: number;
  pnl: number;
  pnlPct: number;
  notes: string[];
}

/** 最近一次实际开仓的信号（时刻 + 价格） */
export interface SimStatusSignal {
  ts: number;
  price: number;
  side: Side;
  notes: string[];
}

/** 最近一次平仓动作 */
export interface SimStatusClose {
  ts: number;
  price: number;
  side: Side;
  reason: TradeReason;
}

/**
 * 策略当前状态：全部来自逐根回放的最后一根已收盘 K 线，
 * 与 K 线上的成交标记、成交明细最后一行使用同一份数据，保证三处口径一致。
 */
export interface SimStatus {
  /** 最后一根已收盘 K 线的时间与收盘价 */
  barTs: number;
  barClose: number;
  /** 处理完最后一根已收盘 K 线后的仓位方向 */
  position: Side | 'flat';
  holding: SimStatusHolding | null;
  /** 最后一根已收盘 K 线触发的动作（可能同时有平仓 + 开仓 = 反手） */
  lastBarActions: SimStatusAction[];
  /** 最后一根已收盘 K 线是否出现原始开仓信号（已有持仓时可能被忽略） */
  lastBarSignal: { side: Side; notes: string[] } | null;
  /** 最近一次实际开仓的信号（时刻 + 价格） */
  lastSignal: SimStatusSignal | null;
  /** 最近一次平仓动作（时刻 + 价格 + 原因） */
  lastClose: SimStatusClose | null;
}

export interface SimEquityPoint {
  ts: number;
  balance: number;
}

export interface SimStats {
  count: number;
  wins: number;
  losses: number;
  winRate: number;
  /** 总盈利 / 总亏损 */
  profitFactor: number;
  /** 每笔平均盈亏（USDT） */
  expectancy: number;
  maxDrawdown: number;
  maxConsecutiveLosses: number;
  netPnl: number;
}

export interface SimResult {
  mode: ExitMode;
  label: string;
  note: string;
  stats: SimStats;
  /** 已平仓净值（不含浮动持仓） */
  balance: number;
  /** 已平仓净值 + 浮动盈亏 */
  equityValue: number;
  /** 反手次数：平旧仓 + 反向开仓记一次，ATR 口径恒为 0 */
  reversals: number;
  floating: SimFloatingPosition | null;
  /** 当前状态（按最后一根已收盘 K 线） */
  status: SimStatus | null;
  trades: SimTrade[];
  equity: SimEquityPoint[];
}

interface OpenPosition {
  side: Side;
  entryTs: number;
  entryIndex: number;
  entryPrice: number;
  /** 开仓时的已实现净值（余额），开仓时记录 */
  equityAtEntry: number;
  qty: number;
  stopLoss: number;
  takeProfit: number;
  barsHeld: number;
  notes: string[];
}

export const MODE_META: Record<ExitMode, { label: string; note: string }> = {
  atr: {
    label: 'ATR 止损止盈',
    note: 'ATR 止损 + ATR 止盈 + 持有上限超时，同一根同时触发按最坏情况先结算止损',
  },
  reverse: {
    label: '反手模式',
    note: '无止损无止盈无超时，反向信号即平旧仓并同时反向开仓，手续费按「平 + 开」两笔计',
  },
};

/**
 * 按给定口径回放一整段 K 线。
 * signalAt 只在每根 K 线收盘后被调用，拿到的都是当时及之前的数据。
 */
export function runSimulation(input: {
  idPrefix: string;
  candles: Candle[];
  startIndex: number;
  mode: ExitMode;
  /** 与 candles 等长的市场状态，用于标注每笔开仓时的行情 */
  regimes: (RegimeEvidence | null)[];
  /** 与 candles 等长的 ATR(14)，信号没给离场点位时按倍数现算 */
  atr: number[];
  /** ATR 口径的持有上限（根） */
  maxBars?: number;
  /** 信号没给离场价时，按这两个 ATR 倍数现算 */
  stopAtr?: number;
  takeAtr?: number;
  signalAt: (index: number) => SimSignal | null;
}): SimResult {
  const {
    idPrefix,
    candles,
    startIndex,
    mode,
    regimes,
    atr,
    maxBars = 24,
    stopAtr = 1.5,
    takeAtr = 3,
    signalAt,
  } = input;

  const start = Math.max(0, Math.min(startIndex, candles.length - 1));
  const trades: SimTrade[] = [];
  const equity: SimEquityPoint[] = [
    { ts: candles[start]?.timestamp ?? 0, balance: START_BALANCE },
  ];

  let balance = START_BALANCE;
  let position: OpenPosition | null = null;
  let reversals = 0;
  const lastIndex = candles.length - 1;
  const lastBar = candles.length ? candles[lastIndex] : null;
  const lastBarActions: SimStatusAction[] = [];
  let lastBarSignal: { side: Side; notes: string[] } | null = null;
  let lastSignal: SimStatusSignal | null = null;
  let lastClose: SimStatusClose | null = null;

  /** 记录实际开仓的动作：最后一根上触发时写进 lastBarActions */
  const recordOpen = (index: number, bar: Candle, signal: SimSignal) => {
    if (index === lastIndex) {
      lastBarActions.push({
        type: 'open',
        side: signal.side,
        ts: bar.timestamp,
        price: bar.close,
        notes: signal.notes,
      });
    }
    lastSignal = {
      ts: bar.timestamp,
      price: bar.close,
      side: signal.side,
      notes: signal.notes,
    };
  };

  for (let i = start; i < candles.length; i += 1) {
    const bar = candles[i];

    if (position && mode === 'atr') {
      position.barsHeld += 1;
      const hitStop =
        position.side === 'long'
          ? bar.low <= position.stopLoss
          : bar.high >= position.stopLoss;
      const hitTake =
        position.side === 'long'
          ? bar.high >= position.takeProfit
          : bar.low <= position.takeProfit;

      if (hitStop) {
        balance = closePosition(trades, equity, position, position.stopLoss, bar.timestamp, balance, 'sl', i);
        position = null;
      } else if (hitTake) {
        balance = closePosition(trades, equity, position, position.takeProfit, bar.timestamp, balance, 'tp', i);
        position = null;
      } else if (position.barsHeld >= maxBars) {
        balance = closePosition(trades, equity, position, bar.close, bar.timestamp, balance, 'timeout', i);
        position = null;
      }
    }

    const signal = signalAt(i);
    if (i === lastIndex && signal) {
      lastBarSignal = { side: signal.side, notes: signal.notes };
    }
    if (!signal) continue;

    if (mode === 'reverse') {
      // 同向信号只算一次已消化，不加减仓
      if (position && position.side === signal.side) continue;
      if (position) {
        balance = closePosition(trades, equity, position, bar.close, bar.timestamp, balance, 'reverse', i);
        reversals += 1;
        position = null;
      }
      const qty = NOTIONAL_PER_TRADE / bar.close;
      if (!(qty > 0) || !Number.isFinite(qty)) continue;
      position = {
        side: signal.side,
        entryTs: bar.timestamp,
        entryIndex: i,
        entryPrice: bar.close,
        equityAtEntry: balance,
        qty: Number(qty.toFixed(8)),
        stopLoss: 0,
        takeProfit: 0,
        barsHeld: 0,
        notes: signal.notes,
      };
      recordOpen(i, bar, signal);
      continue;
    }

    if (position) continue;

    const entry = bar.close;
    const atrValue = atr[i];
    const stopLoss =
      signal.stopLoss ??
      (signal.side === 'long' ? entry - stopAtr * atrValue : entry + stopAtr * atrValue);
    const takeProfit =
      signal.takeProfit ??
      (signal.side === 'long' ? entry + takeAtr * atrValue : entry - takeAtr * atrValue);
    if (!Number.isFinite(stopLoss) || !Number.isFinite(takeProfit)) continue;
    if (signal.side === 'long' ? !(stopLoss < entry && takeProfit > entry) : !(stopLoss > entry && takeProfit < entry)) {
      continue;
    }

    // 固定本金模式：仓位与止损距离 / 账户盈亏无关，每笔名义固定 10,000 USDT
    const qty = NOTIONAL_PER_TRADE / entry;
    if (!(qty > 0) || !Number.isFinite(qty)) continue;

    position = {
      side: signal.side,
      entryTs: bar.timestamp,
      entryIndex: i,
      entryPrice: entry,
      equityAtEntry: balance,
      qty: Number(qty.toFixed(8)),
      stopLoss,
      takeProfit,
      barsHeld: 0,
      notes: signal.notes,
    };
    recordOpen(i, bar, signal);
  }

  let floating: SimFloatingPosition | null = null;
  let holding: SimStatusHolding | null = null;
  if (position && lastBar) {
    const direction = position.side === 'long' ? 1 : -1;
    // 浮动盈亏按最后收盘价估值，并预估扣除开 + 平两笔固定手续费
    const gross =
      (direction * (lastBar.close - position.entryPrice)) / position.entryPrice * NOTIONAL_PER_TRADE;
    const bars = Math.max(0, lastIndex - position.entryIndex);
    const pnl = Number((gross - ROUND_TRIP_FEE).toFixed(2));
    const pnlPct = Number(((pnl / NOTIONAL_PER_TRADE) * 100).toFixed(2));
    floating = {
      side: position.side,
      entryTs: position.entryTs,
      entryPrice: position.entryPrice,
      equityAtEntry: position.equityAtEntry,
      notional: NOTIONAL_PER_TRADE,
      qty: position.qty,
      lastPrice: lastBar.close,
      bars,
      pnl,
      pnlPct,
      entryNotes: position.notes,
    };
    holding = {
      side: position.side,
      entryTs: position.entryTs,
      entryPrice: position.entryPrice,
      qty: position.qty,
      bars,
      stopLoss: position.stopLoss,
      takeProfit: position.takeProfit,
      pnl,
      pnlPct,
      notes: position.notes,
    };
    // 盈亏净值序列只累计已实现盈亏；末尾未平仓位单独记在 floating 里
  }

  const stats = computeStats(trades);
  const total = stats.netPnl;
  const status: SimStatus | null = lastBar
    ? {
        barTs: lastBar.timestamp,
        barClose: lastBar.close,
        position: position?.side ?? 'flat',
        holding,
        lastBarActions,
        lastBarSignal,
        lastSignal,
        lastClose,
      }
    : null;

  return {
    mode,
    label: MODE_META[mode].label,
    note: MODE_META[mode].note,
    stats,
    balance: Number((START_BALANCE + total).toFixed(2)),
    equityValue: Number((START_BALANCE + total + (floating?.pnl ?? 0)).toFixed(2)),
    reversals,
    floating,
    status,
    trades,
    equity,
  };

  function closePosition(
    list: SimTrade[],
    points: SimEquityPoint[],
    open: OpenPosition,
    exitPrice: number,
    exitTs: number,
    current: number,
    reason: TradeReason,
    barIndex: number,
  ): number {
    const direction = open.side === 'long' ? 1 : -1;
    // 单笔盈亏 = 方向 × (平仓价 − 开仓价) / 开仓价 × 10,000 − 固定双边手续费 10 USDT
    const gross =
      (direction * (exitPrice - open.entryPrice)) / open.entryPrice * NOTIONAL_PER_TRADE;
    const fee = ROUND_TRIP_FEE;
    const pnl = gross - fee;
    const notional = NOTIONAL_PER_TRADE;
    const next = Number((current + pnl).toFixed(4));
    const market = regimes[open.entryIndex] ?? null;

    list.push({
      id: `${idPrefix}-${open.entryTs}`,
      side: open.side,
      entryTs: open.entryTs,
      entryPrice: open.entryPrice,
      equityAtEntry: open.equityAtEntry,
      notional,
      qty: open.qty,
      exitTs,
      exitPrice,
      fee: Number(fee.toFixed(4)),
      pnl: Number(pnl.toFixed(4)),
      balanceAfter: next,
      pnlPct: Number(((pnl / notional) * 100).toFixed(3)),
      reason,
      barsHeld: Math.max(0, Math.round((exitTs - open.entryTs) / BAR_MS)),
      entryNotes: open.notes,
      regime: market?.label ?? null,
      market,
    });
    points.push({ ts: exitTs, balance: next });
    lastClose = { ts: exitTs, price: exitPrice, side: open.side, reason };
    if (barIndex === lastIndex) {
      lastBarActions.push({
        type: 'close',
        side: open.side,
        ts: exitTs,
        price: exitPrice,
        reason,
        notes: open.notes,
      });
    }
    return next;
  }
}

function computeStats(trades: SimTrade[]): SimStats {
  if (!trades.length) {
    return {
      count: 0,
      wins: 0,
      losses: 0,
      winRate: 0,
      profitFactor: 0,
      expectancy: 0,
      maxDrawdown: 0,
      maxConsecutiveLosses: 0,
      netPnl: 0,
    };
  }

  const wins = trades.filter((trade) => trade.pnl > 0).length;
  const losses = trades.length - wins;
  const grossProfit = trades
    .filter((trade) => trade.pnl > 0)
    .reduce((sum, trade) => sum + trade.pnl, 0);
  const grossLoss = Math.abs(
    trades.filter((trade) => trade.pnl <= 0).reduce((sum, trade) => sum + trade.pnl, 0),
  );
  const netPnl = trades.reduce((sum, trade) => sum + trade.pnl, 0);

  let peak = START_BALANCE;
  let running = START_BALANCE;
  let maxDrawdown = 0;
  let streak = 0;
  let maxStreak = 0;

  trades.forEach((trade) => {
    running += trade.pnl;
    peak = Math.max(peak, running);
    if (peak > 0) maxDrawdown = Math.max(maxDrawdown, ((peak - running) / peak) * 100);
    if (trade.pnl <= 0) {
      streak += 1;
      maxStreak = Math.max(maxStreak, streak);
    } else {
      streak = 0;
    }
  });

  return {
    count: trades.length,
    wins,
    losses,
    winRate: Number(((wins / trades.length) * 100).toFixed(1)),
    profitFactor: grossLoss
      ? Number((grossProfit / grossLoss).toFixed(2))
      : grossProfit > 0
        ? 99
        : 0,
    expectancy: Number((netPnl / trades.length).toFixed(2)),
    maxDrawdown: Number(maxDrawdown.toFixed(2)),
    maxConsecutiveLosses: maxStreak,
    netPnl: Number(netPnl.toFixed(2)),
  };
}
