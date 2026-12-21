import { Injectable } from '@nestjs/common';
import type { Candle } from '../market/types';
import type {
  CloseReason,
  PaperState,
  PaperStats,
  Position,
  Side,
  Signal,
  StrategyId,
  Trade,
} from './types';

const START_BALANCE = 10_000;
/** 单笔风险：账户权益的 0.5% */
const RISK_PER_TRADE = 0.005;
/** 名义仓位上限：账户权益的 3 倍 */
const MAX_NOTIONAL_RATIO = 3;
/** 双边手续费按 taker 0.05% 计 */
const FEE_RATE = 0.0005;
/** 保留全部成交（1 年 15m 回测约千笔），统计要覆盖完整曲线 */
const MAX_TRADES = 3000;

const MAX_BARS: Record<StrategyId, number> = {
  A: 12,
  B: 16,
  C: 20,
  D: 24,
  E: 24,
  F: 24,
  G: 24,
};

interface OpenInput {
  signal: Signal;
  bar: Candle;
}

@Injectable()
export class PaperService {
  private readonly states = new Map<StrategyId, PaperState>();

  constructor() {
    this.reset('A');
    this.reset('B');
  }

  reset(strategy: StrategyId): PaperState {
    const state: PaperState = {
      strategy,
      startBalance: START_BALANCE,
      balance: START_BALANCE,
      equity: START_BALANCE,
      position: null,
      trades: [],
      stats: emptyStats(),
      updatedAt: Date.now(),
    };
    this.states.set(strategy, state);
    return state;
  }

  getState(strategy: StrategyId): PaperState {
    return this.states.get(strategy) ?? this.reset(strategy);
  }

  getAll(): Record<StrategyId, PaperState> {
    return {
      A: this.getState('A'),
      B: this.getState('B'),
      C: this.getState('C'),
      D: this.getState('D'),
      E: this.getState('E'),
      F: this.getState('F'),
      G: this.getState('G'),
    };
  }

  /**
   * 处理一根已收盘的 K 线：先结算已有持仓，再决定是否按信号开新仓。
   * 全程只使用已收盘数据，不做盘中触发。
   * maxBars 允许调用方覆盖默认持仓上限（情绪策略复用同一套撮合与统计）。
   */
  onBar(
    strategy: StrategyId,
    bar: Candle,
    signal: Signal | null,
    maxBars = MAX_BARS[strategy],
  ): PaperState {
    const state = this.getState(strategy);

    if (state.position) {
      const position = { ...state.position, barsHeld: state.position.barsHeld + 1 };
      const hitStop =
        position.side === 'long'
          ? bar.low <= position.stopLoss
          : bar.high >= position.stopLoss;
      const hitTake =
        position.side === 'long'
          ? bar.high >= position.takeProfit
          : bar.low <= position.takeProfit;

      // 同一根里同时触发时按最坏情况先算止损
      if (hitStop) {
        this.close(state, position, position.stopLoss, bar.timestamp, 'sl');
      } else if (hitTake) {
        this.close(state, position, position.takeProfit, bar.timestamp, 'tp');
      } else if (position.barsHeld >= maxBars) {
        this.close(state, position, bar.close, bar.timestamp, 'timeout');
      } else {
        state.position = position;
      }
    }

    if (!state.position && signal && signal.barTs === bar.timestamp) {
      this.open(state, { signal, bar });
    }

    state.updatedAt = Date.now();
    state.stats = computeStats(state.trades, state.startBalance);
    state.equity = state.balance;
    return state;
  }

  private open(state: PaperState, { signal, bar }: OpenInput) {
    const entry = bar.close;
    const distance = Math.abs(entry - signal.stopLoss);
    if (!(distance > 0)) return;

    const riskAmount = state.balance * RISK_PER_TRADE;
    let qty = riskAmount / distance;
    const maxQty = (state.balance * MAX_NOTIONAL_RATIO) / entry;
    qty = Math.min(qty, maxQty);
    if (!(qty > 0)) return;

    const position: Position = {
      id: `pos-${signal.strategy}-${bar.timestamp}`,
      strategy: signal.strategy,
      side: signal.side,
      signalId: signal.id,
      entryTs: bar.timestamp,
      entryPrice: entry,
      qty: Number(qty.toFixed(6)),
      stopLoss: signal.stopLoss,
      takeProfit: signal.takeProfit,
      barsHeld: 0,
    };
    state.position = position;
  }

  private close(
    state: PaperState,
    position: Position,
    exitPrice: number,
    exitTs: number,
    reason: CloseReason,
  ) {
    const direction: Side = position.side;
    const gross =
      (exitPrice - position.entryPrice) * position.qty * (direction === 'long' ? 1 : -1);
    const fee =
      (position.entryPrice + exitPrice) * position.qty * FEE_RATE;
    const pnl = gross - fee;
    const notional = position.entryPrice * position.qty;

    const trade: Trade = {
      id: position.id,
      strategy: position.strategy,
      side: direction,
      entryTs: position.entryTs,
      entryPrice: position.entryPrice,
      exitTs,
      exitPrice,
      qty: position.qty,
      fee: Number(fee.toFixed(4)),
      pnl: Number(pnl.toFixed(4)),
      pnlPct: Number(((pnl / notional) * 100).toFixed(3)),
      reason,
      barsHeld: position.barsHeld,
    };

    state.balance = Number((state.balance + pnl).toFixed(4));
    state.trades = [...state.trades, trade].slice(-MAX_TRADES);
    state.position = null;
  }
}

function emptyStats(): PaperStats {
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

function computeStats(trades: Trade[], startBalance: number): PaperStats {
  if (!trades.length) return emptyStats();

  const wins = trades.filter((trade) => trade.pnl > 0).length;
  const losses = trades.filter((trade) => trade.pnl <= 0).length;
  const grossProfit = trades
    .filter((trade) => trade.pnl > 0)
    .reduce((sum, trade) => sum + trade.pnl, 0);
  const grossLoss = Math.abs(
    trades
      .filter((trade) => trade.pnl <= 0)
      .reduce((sum, trade) => sum + trade.pnl, 0),
  );
  const netPnl = trades.reduce((sum, trade) => sum + trade.pnl, 0);

  let peak = startBalance;
  let equity = startBalance;
  let maxDrawdown = 0;
  let streak = 0;
  let maxStreak = 0;

  trades.forEach((trade) => {
    equity += trade.pnl;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, ((peak - equity) / peak) * 100);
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
