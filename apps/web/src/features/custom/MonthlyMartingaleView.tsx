import { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Layers,
  LoaderCircle,
  TriangleAlert,
} from 'lucide-react';
import { fixed, fixedSigned } from '@/features/market/lib/format';
import {
  computeAverageYearAnnualized,
  computeYearlyPnl,
  dayOf,
} from '@/features/backtest/ui';
import type {
  MonthlyMartingaleMonth,
  MonthlyMartingaleScheme,
  MonthlyMartingaleSchemeId,
} from '@/types/custom';
import { useMonthlyMartingale } from './hooks/useMonthlyMartingale';
import { MartingaleTradeTable } from './MartingaleTradeTable';
import { MartingaleScoreBadge } from './MartingaleScoreBadge';
import {
  MARTINGALE_SCORE_TIP,
  scoreMartingaleScheme,
  type MartingaleScoreResult,
} from './martingaleScore';

const SCHEME_ORDER: MonthlyMartingaleSchemeId[] = ['MM1', 'MM2', 'MM3', 'MM4'];

function fmtU(value: number, digits = 2): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function fmtSignedU(value: number, digits = 2): string {
  return `${value >= 0 ? '+' : '−'}${fmtU(Math.abs(value), digits)}`;
}

function fmtPct(value: number, digits = 2): string {
  return `${fixed(value, digits)}%`;
}

function monthTitle(month: string): string {
  const [year, monthText] = month.split('-');
  return `${year} 年 ${Number(monthText)} 月`;
}

function fl(state: 'long' | 'short'): string {
  return state === 'long' ? '多' : '空';
}

function positionText(month: MonthlyMartingaleMonth): string {
  const position = month.openPosition;
  if (!position) return '月末空仓';
  return `${fl(position.side)} ${position.layers} 层 · 浮盈/亏 ${fmtSignedU(position.unrealizedPnl)} U`;
}

function exitMix(month: MonthlyMartingaleMonth): string {
  return `止盈 ${month.takeProfits} / 止损 ${month.stopLosses} / 反手 ${month.reversals} / 爆仓 ${month.liquidations}`;
}

/** 十一、月度马丁：4 套 P3 系列子策略 + 24 个自然月逐月明细与月末市值权益 */
export function MonthlyMartingaleView({
  schemeId,
  onSchemeChange,
}: {
  schemeId: MonthlyMartingaleSchemeId;
  onSchemeChange: (schemeId: MonthlyMartingaleSchemeId) => void;
}) {
  const backtest = useMonthlyMartingale();
  const data = backtest.data;
  const scheme = data?.schemes.find((item) => item.id === schemeId) ?? null;
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);

  useEffect(() => {
    setSelectedMonth(null);
  }, [schemeId]);

  const scoreById = useMemo(() => {
    const map = new Map<MonthlyMartingaleSchemeId, MartingaleScoreResult>();
    if (!data) return map;
    data.schemes.forEach((item) => {
      const yearlyPnl = computeYearlyPnl(item.result, data.from, data.to);
      const annualizedPct = computeAverageYearAnnualized(yearlyPnl);
      map.set(
        item.id,
        scoreMartingaleScheme({
          annualizedPct,
          yearlyPnl,
          result: item.result,
          fees: item.fees,
          principal: data.params.principal,
          marginBudget: item.params.marginBudget,
        }),
      );
    });
    return map;
  }, [data]);

  const orderedSchemes = useMemo(() => {
    if (!data) return [];
    return [...data.schemes].sort(
      (a, b) => SCHEME_ORDER.indexOf(a.id) - SCHEME_ORDER.indexOf(b.id),
    );
  }, [data]);

  const selected = useMemo(
    () => scheme?.monthly.find((item) => item.month === selectedMonth) ?? null,
    [scheme, selectedMonth],
  );
  const selectedTrades = useMemo(() => {
    if (!scheme || !selected) return [];
    return scheme.result.trades.filter(
      (trade) => trade.exitTs >= selected.from && trade.exitTs < selected.to,
    );
  }, [scheme, selected]);

  const score = scheme ? (scoreById.get(scheme.id) ?? null) : null;
  const stats = scheme?.result.stats ?? null;
  const risk = scheme?.result.risk ?? null;
  const monthlySummary = scheme?.monthlySummary ?? null;

  return (
    <div className="strategy-page monthly-martingale-page">
      <header className="strategy-head stuck">
        <div className="strategy-title">
          <Layers className="ui-icon" size={16} />
          <h1>十一、月度马丁</h1>
          <span className="strategy-tag muted">
            {scheme ? scheme.shortLabel : '4 套子策略'}
          </span>
        </div>
        <div className="strategy-actions">
          <span className="strategy-tag muted">
            全仓 10x · 每轮保证金 20,000 U
          </span>
          <span className="strategy-tag muted">15m EMA20 × 4H EMA50</span>
          <span className="strategy-tag muted">24 个自然月逐月统计</span>
        </div>
        <p className="strategy-desc">
          以大方向「十一、月度马丁」收录 P3 系列 4 套子策略（P3 基准 / P3-Elite 收益增强 /
          P3-Plus 高收益 / P3-Max 极致收益），主要展示{' '}
          <b>2025-01 至 2026-12 每个月的完整数据概览</b>：已实现盈亏、月末含浮亏权益变化、浮仓明细、回撤、轮次质量、手续费 / 资金费与当月全部成交。
        </p>
        {scheme ? <p className="chart-hint">{scheme.summary}</p> : null}
      </header>

      {backtest.isLoading ? (
        <div className="backtest-loading">
          <LoaderCircle className="ui-icon animate-spin" size={14} />
          正在回放 4 套月度马丁方案（15m 全历史 + 24 个月度快照）…
        </div>
      ) : backtest.error ? (
        <div className="backtest-loading error">
          <TriangleAlert className="ui-icon" size={14} />
          <span>{(backtest.error as Error).message || '月度马丁回测失败'}</span>
          <button onClick={() => backtest.refetch()}>重试</button>
        </div>
      ) : data && scheme && stats && risk && monthlySummary ? (
        <>
          <section className="panel-block">
            <h3>
              <Layers className="ui-icon" size={13} />
              4 套子策略横向对比（点击行切换）
            </h3>
            <div className="monthly-table-wrap">
              <table className="plain-table monthly-compare-table">
                <thead>
                  <tr>
                    <th>方案</th>
                    <th>综合评分</th>
                    <th>净盈亏（已实现）</th>
                    <th>2025 / 2026 盈亏</th>
                    <th>已实现正收益月</th>
                    <th>最差月份（已实现）</th>
                    <th>月末含浮亏正收益月</th>
                    <th>最差月份（含浮亏）</th>
                    <th>单轮最大浮亏</th>
                    <th>已实现 / 含浮亏回撤</th>
                    <th>轮次 / 胜率</th>
                  </tr>
                </thead>
                <tbody>
                  {orderedSchemes.map((item) => {
                    const itemScore = scoreById.get(item.id);
                    const itemSummary = item.monthlySummary;
                    const itemStats = item.result.stats;
                    const itemRisk = item.result.risk;
                    const active = item.id === schemeId;
                    return (
                      <tr
                        key={item.id}
                        className={active ? 'selected clickable' : 'clickable'}
                        onClick={() => onSchemeChange(item.id)}
                      >
                        <td>
                          <b>{item.label}</b>
                          <br />
                          <small className="chart-hint">{item.category}</small>
                        </td>
                        <td className="martingale-score-cell">
                          {itemScore ? (
                            <MartingaleScoreBadge score={itemScore} />
                          ) : (
                            '--'
                          )}
                        </td>
                        <td
                          className={
                            itemStats.netPnl >= 0 ? 'up' : 'down'
                          }
                        >
                          {fmtSignedU(itemStats.netPnl)} U
                        </td>
                        <td>
                          {fmtSignedU(item.yearly[0]?.pnl ?? 0, 0)} /{' '}
                          {fmtSignedU(item.yearly[1]?.pnl ?? 0, 0)} U
                        </td>
                        <td>
                          {itemSummary.positiveMonths} /{' '}
                          {itemSummary.totalMonths}
                          <br />
                          <small className="chart-hint">
                            最差{' '}
                            {itemSummary.minMonth
                              ? `${fmtSignedU(itemSummary.minMonth.pnl)} U（${itemSummary.minMonth.month}）`
                              : '--'}
                          </small>
                        </td>
                        <td
                          className={
                            (itemSummary.minMonth?.pnl ?? 0) >= 0
                              ? 'up'
                              : 'down'
                          }
                        >
                          {itemSummary.minMonth
                            ? `${fmtSignedU(itemSummary.minMonth.pnl)} U`
                            : '--'}
                          <br />
                          <small className="chart-hint">
                            {itemSummary.minMonth?.month ?? '--'}
                          </small>
                        </td>
                        <td>
                          {itemSummary.mtmPositiveMonths} /{' '}
                          {itemSummary.totalMonths}
                          <br />
                          <small className="chart-hint">
                            {itemSummary.mtmNegativeMonths
                              ? `${itemSummary.mtmNegativeMonths} 个月月末含浮亏为负`
                              : '无月末含浮亏为负月份'}
                          </small>
                        </td>
                        <td
                          className={
                            (itemSummary.minMtmMonth?.pnl ?? 0) >= 0
                              ? 'up'
                              : 'down'
                          }
                        >
                          {itemSummary.minMtmMonth
                            ? `${fmtSignedU(itemSummary.minMtmMonth.pnl)} U`
                            : '--'}
                          <br />
                          <small className="chart-hint">
                            {itemSummary.minMtmMonth?.month ?? '--'}
                          </small>
                        </td>
                        <td>
                          {fmtU(itemRisk.maxFloatingLoss)} U
                          <br />
                          <small className="chart-hint">
                            {fmtPct(itemRisk.maxFloatingLossPct)} 本金 ·{' '}
                            {itemSummary.maxFloatingLossMonth ?? '--'}
                          </small>
                        </td>
                        <td>
                          {fmtPct(itemStats.maxDrawdown)} /{' '}
                          {fmtPct(itemRisk.maxMtMDrawdownPct)}
                        </td>
                        <td>
                          {itemStats.count} / {fmtPct(itemStats.winRate, 1)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="chart-hint">
              {MARTINGALE_SCORE_TIP}
            </p>
          </section>

          <section className="panel-block">
            <h3>
              <Layers className="ui-icon" size={13} />
              当前方案 · {scheme.label}
            </h3>
            <div className="monthly-score-row">
              <div className="monthly-score-main">
                {score ? <MartingaleScoreBadge score={score} /> : null}
                <span className="chart-hint">
                  评分沿用合约马丁格尔同一套 100 分制绝对评分；悬停徽标查看五维拆解与封顶规则。
                </span>
              </div>
              <div className="monthly-param-chips">
                <span className="strategy-tag">
                  {scheme.params.directionLabel}
                </span>
                <span className="strategy-tag">
                  标准 6 VWAP ≥ {fixed(scheme.params.confirmVwapPct, 1)}%
                </span>
                <span className="strategy-tag">
                  BOLL ≥ {scheme.params.regimeThresholdPct}%：
                  {scheme.params.trendMultiplier}x / 否则{' '}
                  {scheme.params.rangeMultiplier}x
                </span>
                <span className="strategy-tag">
                  {scheme.params.maxLayers} 层 · 间距{' '}
                  {fixed(scheme.params.spacingPct * 100, 2)}% · 止盈{' '}
                  {fixed(scheme.params.takeProfitPct * 100, 2)}%
                </span>
                <span className="strategy-tag">止盈续单（续单需确认）</span>
                <span className="strategy-tag">无硬止损 · 无反手</span>
              </div>
            </div>

            <div className="monthly-kpi-grid">
              <div className="monthly-kpi">
                <span>净盈亏（已实现）</span>
                <b className={stats.netPnl >= 0 ? 'up' : 'down'}>
                  {fmtSignedU(stats.netPnl)} U
                </b>
                <small>
                  2025 {fmtSignedU(scheme.yearly[0]?.pnl ?? 0, 0)} / 2026{' '}
                  {fmtSignedU(scheme.yearly[1]?.pnl ?? 0, 0)} U
                </small>
              </div>
              <div className="monthly-kpi">
                <span>月度已实现正收益</span>
                <b>
                  {monthlySummary.positiveMonths} /{' '}
                  {monthlySummary.totalMonths} 个月
                </b>
                <small>
                  最差月{' '}
                  {monthlySummary.minMonth
                    ? `${fmtSignedU(monthlySummary.minMonth.pnl)} U（${monthlySummary.minMonth.month}）`
                    : '--'}{' '}
                  · 月均 {fmtSignedU(monthlySummary.averageMonthlyPnl)} U
                </small>
              </div>
              <div className="monthly-kpi">
                <span>月末含浮亏正收益</span>
                <b
                  className={
                    monthlySummary.mtmNegativeMonths === 0 ? 'up' : 'down'
                  }
                >
                  {monthlySummary.mtmPositiveMonths} /{' '}
                  {monthlySummary.totalMonths} 个月
                </b>
                <small>
                  最差月末 MTM{' '}
                  {monthlySummary.minMtmMonth
                    ? `${fmtSignedU(monthlySummary.minMtmMonth.pnl)} U（${monthlySummary.minMtmMonth.month}）`
                    : '--'}
                </small>
              </div>
              <div className="monthly-kpi">
                <span>单轮最大浮亏</span>
                <b>{fmtU(risk.maxFloatingLoss)} U</b>
                <small>
                  {fmtPct(risk.maxFloatingLossPct)} 本金 · 当轮起始权益{' '}
                  {fmtPct(risk.maxFloatingLossCyclePct)} ·{' '}
                  {monthlySummary.maxFloatingLossMonth ?? '--'}
                </small>
              </div>
              <div className="monthly-kpi">
                <span>已实现 / 含浮亏回撤</span>
                <b>
                  {fmtPct(stats.maxDrawdown)} /{' '}
                  {fmtPct(risk.maxMtMDrawdownPct)}
                </b>
                <small>
                  月内最大含浮亏回撤{' '}
                  {fmtPct(monthlySummary.maxMonthDrawdownPct)}（
                  {monthlySummary.maxMonthDrawdownMonth ?? '--'}）· 月末最大浮亏{' '}
                  {fmtSignedU(monthlySummary.maxMonthEndFloating)} U
                </small>
              </div>
              <div className="monthly-kpi">
                <span>手续费 / 资金费</span>
                <b>{fmtU(scheme.fees)} U</b>
                <small>
                  资金费净
                  {monthlySummary.totalFundingCost >= 0 ? '付' : '收'}{' '}
                  {fmtU(Math.abs(monthlySummary.totalFundingCost), 2)} U · 手续费占本金{' '}
                  {fmtPct((scheme.fees / data.params.principal) * 100, 1)}
                </small>
              </div>
              <div className="monthly-kpi">
                <span>轮次 / 胜率 / 盈亏比</span>
                <b>
                  {stats.count} 轮 · {fmtPct(stats.winRate, 1)}
                </b>
                <small>
                  盈亏比 {fixed(stats.profitFactor, 2)} · 期望{' '}
                  {fmtSignedU(stats.expectancy)} U/轮 · 最差单轮{' '}
                  {fmtSignedU(risk.worstCycleLoss)} U
                </small>
              </div>
              <div className="monthly-kpi">
                <span>持仓与保证金</span>
                <b>
                  平均 {fixed(risk.avgLayers, 2)} 层 / 最高{' '}
                  {risk.maxLayersReached} 层
                </b>
                <small>
                  平均持仓 {fixed(risk.avgHoldingBars, 1)} 根 15m · 峰值保证金{' '}
                  {fmtU(risk.peakMarginUsed, 0)} U · 最小强平缓冲{' '}
                  {fmtPct(risk.minLiquidationBufferPct)}
                </small>
              </div>
            </div>

            <p className="chart-hint">
              回测区间 {dayOf(data.from)} → {dayOf(data.to)}（{data.bars} 根 15m，延迟数据源：
              {data.source}）；每轮保证金预算 {fmtU(scheme.params.marginBudget, 0)} U
              （满层名义 {fmtU(scheme.params.totalNotional, 0)} U），taker 手续费{' '}
              {fixed(data.params.feeRate * 100, 2)}%，8 小时资金费逐期计入。
            </p>
          </section>

          <section className="panel-block">
            <h3>
              <Layers className="ui-icon" size={13} />
              每月数据概览（2025-01 → 2026-12，共 {monthlySummary.totalMonths} 个自然月）
            </h3>
            <p className="chart-hint">
              已实现盈亏 = 当月按平仓时间归属的已平仓轮次净盈亏（不含月末浮仓）；月末含浮盈亏
              = 月末收盘市值权益 − 月初市值权益；【单轮最差浮亏】为当月全部轮次的单轮最大浮亏最大值（占固定本金
              100,000 U）。点击任意月份行可展开当月全部指标与成交明细。
            </p>
            <div className="monthly-table-wrap">
              <table className="plain-table monthly-martingale-table">
                <thead>
                  <tr>
                    <th>月份</th>
                    <th>已实现盈亏</th>
                    <th>月末含浮盈亏</th>
                    <th>月末浮盈/亏</th>
                    <th>月末持仓</th>
                    <th>月初 → 月末权益</th>
                    <th>月内最高 / 最低权益</th>
                    <th>月内最大回撤</th>
                    <th>轮次 / 胜·负</th>
                    <th>胜率 / 盈亏比</th>
                    <th>平均 / 最差单轮</th>
                    <th>毛利 / 毛亏</th>
                    <th>手续费 / 资金费</th>
                    <th>平均 / 最高层</th>
                    <th>平均 / 最长持仓</th>
                    <th>单轮最差浮亏</th>
                    <th>离场分布</th>
                    <th>详情</th>
                  </tr>
                </thead>
                <tbody>
                  {scheme.monthly.map((month) => {
                    const active = selectedMonth === month.month;
                    return (
                      <tr
                        key={month.month}
                        className={
                          active
                            ? 'clickable selected'
                            : selectedMonth
                              ? 'clickable'
                              : 'clickable'
                        }
                        onClick={() =>
                          setSelectedMonth(active ? null : month.month)
                        }
                      >
                        <td className="monthly-month-cell">
                          <b>{month.month}</b>
                          <br />
                          <small className="chart-hint">
                            {month.monthNumber} 月
                          </small>
                        </td>
                        <td
                          className={
                            month.realizedPnl >= 0 ? 'up' : 'down'
                          }
                        >
                          <b>{fmtSignedU(month.realizedPnl)}</b>
                        </td>
                        <td
                          className={month.mtmPnl >= 0 ? 'up' : 'down'}
                        >
                          {fmtSignedU(month.mtmPnl)}
                          <br />
                          <small className="chart-hint">
                            {fmtSignedU(month.mtmReturnPct)}%
                          </small>
                        </td>
                        <td
                          className={
                            month.floatingPnl >= 0 ? 'up' : 'down'
                          }
                        >
                          {fmtSignedU(month.floatingPnl)}
                        </td>
                        <td>{positionText(month)}</td>
                        <td>
                          {fmtU(month.startingEquity, 0)} →{' '}
                          {fmtU(month.endingEquity, 0)}
                        </td>
                        <td>
                          高 {fmtU(month.highEquity, 0)} / 低{' '}
                          {fmtU(month.lowEquity, 0)}
                        </td>
                        <td>{fmtPct(month.maxEquityDrawdownPct)}</td>
                        <td>
                          {month.trades} /{' '}
                          <span className="up">{month.wins}</span>·{' '}
                          <span className={month.losses ? 'down' : ''}>
                            {month.losses}
                          </span>
                        </td>
                        <td>
                          {fmtPct(month.winRate, 1)} /{' '}
                          {fixed(month.profitFactor, 2)}
                        </td>
                        <td>
                          {fmtSignedU(month.expectancy)} /{' '}
                          <span
                            className={
                              (month.worstTrade ?? 0) >= 0 ? 'up' : 'down'
                            }
                          >
                            {month.worstTrade === null
                              ? '--'
                              : fmtSignedU(month.worstTrade)}
                          </span>
                        </td>
                        <td>
                          {fmtU(month.grossProfit)} / {fmtU(month.grossLoss)}
                        </td>
                        <td>
                          {fmtU(month.fees)} /{' '}
                          {month.fundingCost >= 0
                            ? fmtU(month.fundingCost, 2)
                            : `收 ${fmtU(Math.abs(month.fundingCost), 2)}`}
                        </td>
                        <td>
                          {fixed(month.avgLayers, 2)} / {month.maxLayers}
                        </td>
                        <td>
                          {fixed(month.avgHoldingBars, 1)} /{' '}
                          {month.maxHoldingBars} 根
                        </td>
                        <td>
                          {fmtU(month.maxFloatingLoss)} U
                          <br />
                          <small className="chart-hint">
                            {fmtPct(month.maxFloatingLossPct)} 本金
                          </small>
                        </td>
                        <td>{exitMix(month)}</td>
                        <td>
                          <button
                            type="button"
                            className="monthly-expand-btn"
                            onClick={(event) => {
                              event.stopPropagation();
                              setSelectedMonth(active ? null : month.month);
                            }}
                          >
                            {active ? (
                              <ChevronDown className="ui-icon" size={12} />
                            ) : (
                              <ChevronRight className="ui-icon" size={12} />
                            )}
                            {active ? '收起' : '展开'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="chart-hint">
              {monthlySummary.positiveMonths} / {monthlySummary.totalMonths}{' '}
              个月的月度已实现盈亏为正（最差月{' '}
              {monthlySummary.minMonth
                ? `${monthlySummary.minMonth.month} ${fmtSignedU(monthlySummary.minMonth.pnl)} U`
                : '--'}
              ）；若按月末含浮亏权益计算，有 {monthlySummary.mtmNegativeMonths}{' '}
              个月为负（最差{' '}
              {monthlySummary.minMtmMonth
                ? `${monthlySummary.minMtmMonth.month} ${fmtSignedU(monthlySummary.minMtmMonth.pnl)} U`
                : '--'}
              ），具体浮仓见每行「月末浮盈/亏 / 月末持仓」。
            </p>
          </section>

          {selected ? (
            <section className="panel-block monthly-detail-panel">
              <h3>
                <Layers className="ui-icon" size={13} />
                {monthTitle(selected.month)} 详细数据
                <span className="strategy-tag muted">
                  {scheme.shortLabel}
                </span>
              </h3>
              <div className="monthly-detail-grid">
                <div className="monthly-detail-item">
                  <span>已实现盈亏</span>
                  <b
                    className={selected.realizedPnl >= 0 ? 'up' : 'down'}
                  >
                    {fmtSignedU(selected.realizedPnl)} U
                  </b>
                </div>
                <div className="monthly-detail-item">
                  <span>月末含浮盈亏 / 收益率</span>
                  <b className={selected.mtmPnl >= 0 ? 'up' : 'down'}>
                    {fmtSignedU(selected.mtmPnl)} U /{' '}
                    {fmtSignedU(selected.mtmReturnPct)}%
                  </b>
                </div>
                <div className="monthly-detail-item">
                  <span>月初 → 月末市值权益</span>
                  <b>
                    {fmtU(selected.startingEquity)} →{' '}
                    {fmtU(selected.endingEquity)} U
                  </b>
                </div>
                <div className="monthly-detail-item">
                  <span>月末已实现余额 / 月末浮盈亏</span>
                  <b
                    className={
                      selected.floatingPnl >= 0 ? 'up' : 'down'
                    }
                  >
                    {fmtU(selected.realizedBalance)} /{' '}
                    {fmtSignedU(selected.floatingPnl)} U
                  </b>
                </div>
                <div className="monthly-detail-item">
                  <span>月内最高 / 最低权益</span>
                  <b>
                    {fmtU(selected.highEquity)} / {fmtU(selected.lowEquity)} U
                  </b>
                </div>
                <div className="monthly-detail-item">
                  <span>月内最大含浮亏回撤</span>
                  <b>{fmtPct(selected.maxEquityDrawdownPct)}</b>
                </div>
                <div className="monthly-detail-item">
                  <span>月末持仓</span>
                  <b>
                    {selected.openPosition
                      ? `${fl(selected.openPosition.side)} ${selected.openPosition.layers} 层 · 均价 ${fixed(selected.openPosition.avgPrice, 1)} · 数量 ${fixed(selected.openPosition.qty, 4)} BTC`
                      : '月末空仓（无浮仓）'}
                  </b>
                  {selected.openPosition ? (
                    <small>
                      名义 {fmtU(selected.openPosition.notional)} U · 浮盈/亏{' '}
                      {fmtSignedU(selected.openPosition.unrealizedPnl)} U ·
                      已计资金费 {fmtU(selected.openPosition.fundingCost, 2)}{' '}
                      U
                    </small>
                  ) : null}
                </div>
                <div className="monthly-detail-item">
                  <span>轮次 / 胜 / 负 / 胜率</span>
                  <b>
                    {selected.trades} / {selected.wins} / {selected.losses} /{' '}
                    {fmtPct(selected.winRate, 1)}
                  </b>
                </div>
                <div className="monthly-detail-item">
                  <span>盈亏比 / 每轮期望</span>
                  <b>
                    {fixed(selected.profitFactor, 2)} /{' '}
                    {fmtSignedU(selected.expectancy)} U
                  </b>
                </div>
                <div className="monthly-detail-item">
                  <span>毛利 / 毛亏</span>
                  <b>
                    {fmtU(selected.grossProfit)} / {fmtU(selected.grossLoss)} U
                  </b>
                </div>
                <div className="monthly-detail-item">
                  <span>手续费 / 资金费</span>
                  <b>
                    {fmtU(selected.fees)} /{' '}
                    {selected.fundingCost >= 0
                      ? fmtU(selected.fundingCost, 2)
                      : `净收 ${fmtU(Math.abs(selected.fundingCost), 2)}`}{' '}
                    U
                  </b>
                </div>
                <div className="monthly-detail-item">
                  <span>最佳 / 最差单轮</span>
                  <b>
                    {selected.bestTrade === null
                      ? '--'
                      : fmtSignedU(selected.bestTrade)}{' '}
                    /{' '}
                    {selected.worstTrade === null
                      ? '--'
                      : fmtSignedU(selected.worstTrade)}{' '}
                    U
                  </b>
                </div>
                <div className="monthly-detail-item">
                  <span>平均 / 最高层数</span>
                  <b>
                    {fixed(selected.avgLayers, 2)} / {selected.maxLayers} 层
                  </b>
                </div>
                <div className="monthly-detail-item">
                  <span>平均 / 最长持仓</span>
                  <b>
                    {fixed(selected.avgHoldingBars, 1)} /{' '}
                    {selected.maxHoldingBars} 根 15m
                  </b>
                </div>
                <div className="monthly-detail-item">
                  <span>当月单轮最大浮亏</span>
                  <b>
                    {fmtU(selected.maxFloatingLoss)} U（
                    {fmtPct(selected.maxFloatingLossPct)} 本金）
                  </b>
                </div>
                <div className="monthly-detail-item">
                  <span>离场分布</span>
                  <b>{exitMix(selected)}</b>
                </div>
              </div>

              <h4 className="monthly-detail-subtitle">
                当月全部已平仓轮次（{selectedTrades.length} 笔）
              </h4>
              {selectedTrades.length ? (
                <MartingaleTradeTable
                  trades={selectedTrades}
                  lastBarTs={selected.to - 1}
                />
              ) : (
                <p className="empty-hint">
                  当月没有已平仓轮次，整月持仓等待止盈；月末浮仓见上方「月末持仓」。
                </p>
              )}
            </section>
          ) : null}

          <section className="panel-block">
            <h3>
              <Layers className="ui-icon" size={13} />
              {scheme.shortLabel} 规则说明
            </h3>
            <ul className="rule-list">
              {scheme.rules.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
          </section>

          <ul className="disclaimer disclaimer-list panel-block">
            {scheme.riskNotes.map((note) => (
              <li key={note}>{note}</li>
            ))}
            {data.riskNotes
              .filter((note) => !scheme.riskNotes.includes(note))
              .map((note) => (
                <li key={note}>{note}</li>
              ))}
            <li>{data.overfitNote}</li>
            <li>{data.funding.note}</li>
          </ul>
        </>
      ) : null}
    </div>
  );
}

export default MonthlyMartingaleView;
