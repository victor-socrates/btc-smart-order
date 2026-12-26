import { useEffect, useMemo, useState } from 'react';
import { BarChart3, LoaderCircle, TriangleAlert, X } from 'lucide-react';
import {
  fetchMartingaleScan,
  type MartingaleScanCandidate,
  type MartingaleScanResponse,
} from '@/api/custom';
import { StickyTable } from '@/components/StickyTable';
import {
  PNL_YEARS,
  buildYearPnl,
  buildYearlyPnl,
  computeAverageYearAnnualized,
  formatYearAnnualized,
  formatYearPnl,
} from '@/features/backtest/ui';
import { MartingaleScoreBadge } from '@/features/custom/MartingaleScoreBadge';
import {
  scoreMartingaleScheme,
  type MartingaleScoreResult,
} from '@/features/custom/martingaleScore';
import { fixed, fixedSigned } from '@/features/market/lib/format';
import type {
  MartingaleAtrMultiple,
  MartingaleMarginBudget,
  MartingaleMarginMode,
  MartingaleResult,
  MartingaleSchemeId,
  MartingaleTrendRule,
} from '@/types/custom';

interface Props {
  schemeId: MartingaleSchemeId;
  schemeLabel: string;
  marginMode: MartingaleMarginMode;
  m8Rule: MartingaleTrendRule;
  atrMultiple: MartingaleAtrMultiple;
  marginBudget: MartingaleMarginBudget;
  onClose: () => void;
}

interface ScoredCandidate extends MartingaleScanCandidate {
  score: number;
  scoreResult: MartingaleScoreResult;
}

function scoreOf(data: MartingaleScanResponse, candidate: MartingaleScanCandidate) {
  const yearlyPnl = buildYearlyPnl(candidate.yearly, data.from, data.to);
  const annualizedPct = computeAverageYearAnnualized(yearlyPnl);
  return scoreMartingaleScheme({
    annualizedPct,
    yearlyPnl,
    result: {
      stats: candidate.stats,
      risk: candidate.risk,
      funding: { totalCost: candidate.fundingCost },
      trades: [],
      floating: null,
    } as unknown as MartingaleResult,
    fees: candidate.fees,
    principal: data.principal,
    marginBudget: data.marginBudget,
  });
}

const STOP_LABEL = (stop: number | null) => (stop === null ? '—' : `${stop}%`);

/** M8 四档趋势市判定口径：页面与参数扫描弹层共用同一组选项 */
export const M8_RULE_OPTIONS: { value: MartingaleTrendRule; label: string }[] = [
  { value: 'early', label: '早识别 8b（均衡）' },
  { value: 'accurate', label: '最高正确率 6（偏晚）' },
  { value: 'two_stage', label: '两段式 8b+6/7d（保守）' },
  { value: 'steady', label: '稳健 7d（高召回低风险）' },
];

export function MartingaleScanModal({
  schemeId,
  schemeLabel,
  marginMode,
  m8Rule,
  atrMultiple,
  marginBudget,
  onClose,
}: Props) {
  const [data, setData] = useState<MartingaleScanResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<'score' | 'net'>('score');
  const [only90, setOnly90] = useState(false);
  const [trendRule, setTrendRule] = useState<MartingaleTrendRule>(m8Rule);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    fetchMartingaleScan(schemeId, marginMode, trendRule, atrMultiple, marginBudget)
      .then((response) => {
        if (!cancelled) setData(response);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : '参数扫描失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [schemeId, marginMode, trendRule, atrMultiple, marginBudget]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const scored = useMemo<ScoredCandidate[]>(() => {
    if (!data) return [];
    return data.candidates.map((candidate) => {
      const scoreResult = scoreOf(data, candidate);
      return { ...candidate, score: scoreResult.total, scoreResult };
    });
  }, [data]);

  const eligible = useMemo(
    () => scored.filter((item) => item.score >= 85),
    [scored],
  );

  const rows = useMemo(() => {
    // 没有任何组合达到 85 分时退回展示全部候选，避免弹层只留表头没有内容
    const base = eligible.length ? eligible : scored;
    const filtered = only90
      ? base.filter((item) => item.score >= 90)
      : base;
    return [...filtered].sort((a, b) =>
      sortMode === 'score'
        ? b.score - a.score || b.stats.netPnl - a.stats.netPnl
        : b.stats.netPnl - a.stats.netPnl || b.score - a.score,
    );
  }, [eligible, scored, only90, sortMode]);

  const bestScore = useMemo(
    () =>
      [...eligible].sort(
        (a, b) => b.score - a.score || b.stats.netPnl - a.stats.netPnl,
      )[0] ?? null,
    [eligible],
  );
  const bestNet = useMemo(
    () =>
      [...eligible].sort(
        (a, b) => b.stats.netPnl - a.stats.netPnl || b.score - a.score,
      )[0] ?? null,
    [eligible],
  );

  const yearlyOf = (candidate: MartingaleScanCandidate, year: number) =>
    buildYearPnl(
      candidate.yearly.find((item) => item.year === year) ?? {
        year,
        pnl: null,
      },
      data?.from,
      data?.to,
    );

  return (
    <div className="scan-modal-backdrop" onClick={onClose} role="presentation">
      <div
        className="scan-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`${schemeLabel} 参数扫描对比`}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="scan-modal-head">
          <div>
            <h3>
              <BarChart3 size={16} />
              {schemeLabel} · 参数扫描对比
            </h3>
            <p>
              按当前{marginMode === 'cross' ? '全仓' : '逐仓'}模式扫描：杠杆{' '}
              {data?.leverageOptions.join(' / ') ?? '3 / 4 / 5 / 6 / 8 / 10'}x · 层数{' '}
              {data?.layerOptions.join(' / ') ?? '5 / 8 / 10'} · 止盈{' '}
              {data?.takeProfitOptions.join(' / ') ?? '0.8 / 1 / 2 / 3'}% · 硬止损{' '}
              {data?.stopLossOptions
                .map((stop) => (stop === null ? '—' : `${stop}%`))
                .join(' / ') ?? '3 / 5 / 8%'}
              ；每轮保证金 {fixed(data?.marginBudget ?? marginBudget, 0)} USDT · 双边 taker 0.05% · 含资金费 · 2025-01-01 起全部 15m · 样本内
            </p>
          </div>
          <button type="button" className="scan-modal-close" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </header>

        {loading ? (
          <div className="scan-modal-state">
            <LoaderCircle className="spin" size={18} />
            正在扫描 {schemeLabel} 的杠杆 / 层数 / 止盈 / 硬止损组合，首次计算需要数秒…
          </div>
        ) : error ? (
          <div className="scan-modal-state error">
            <TriangleAlert size={16} />
            {error}
          </div>
        ) : data ? (
          <>
            {bestScore && bestNet ? (
              <div className="scan-summary-cards">
                <div className="scan-card">
                  <span>最高评分</span>
                  <b>{bestScore.score} 分</b>
                  <em>
                    {bestScore.design.leverage}x · {bestScore.design.layers} 层 · 止盈 {bestScore.design.tp}% · 止损{' '}
                    {STOP_LABEL(bestScore.design.stop)}
                  </em>
                  <small>净盈亏 {fixed(bestScore.stats.netPnl, 0)} USDT</small>
                </div>
                <div className="scan-card">
                  <span>最高净盈亏</span>
                  <b>{fixed(bestNet.stats.netPnl, 0)} USDT</b>
                  <em>
                    {bestNet.design.leverage}x · {bestNet.design.layers} 层 · 止盈 {bestNet.design.tp}% · 止损{' '}
                    {STOP_LABEL(bestNet.design.stop)}
                  </em>
                  <small>评分 {bestNet.score} 分 · 爆仓 {bestNet.risk.liquidations} 次</small>
                </div>
                <div className="scan-card muted">
                  <span>本次组合</span>
                  <b>{eligible.length} 组</b>
                  <em>
                    ≥85 分（共扫描 {data.candidates.length} 组）· 最长空档{' '}
                    {Math.max(0, ...eligible.map((item) => item.maxFlatBars))} 根 15m
                  </em>
                  <small>评分与净盈亏均按当前页面评分口径与固定本金计算</small>
                </div>
              </div>
            ) : (
              <div className="scan-modal-state">
                本次扫描没有评分 ≥85 的组合（最高{' '}
                {scored.length ? Math.max(...scored.map((item) => item.score)) : 0}{' '}
                分），已展示全部 {scored.length} 组候选
              </div>
            )}

            <div className="scan-toolbar">
              <div className="scan-sort">
                <button
                  type="button"
                  className={sortMode === 'score' ? 'active' : ''}
                  onClick={() => setSortMode('score')}
                >
                  按评分排序
                </button>
                <button
                  type="button"
                  className={sortMode === 'net' ? 'active' : ''}
                  onClick={() => setSortMode('net')}
                >
                  按净盈亏排序
                </button>
              </div>
              <div className="scan-toolbar-actions">
                {schemeId === 'M8' ? (
                  <label className="scan-rule-select">
                    <span>趋势口径</span>
                    <select
                      aria-label="M8 趋势市判定口径"
                      value={trendRule}
                      onChange={(event) =>
                        setTrendRule(event.target.value as MartingaleTrendRule)
                      }
                    >
                      {M8_RULE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <label className="scan-filter">
                  <input
                    type="checkbox"
                    checked={only90}
                    onChange={(event) => setOnly90(event.target.checked)}
                  />
                  只看评分 ≥90（{eligible.filter((item) => item.score >= 90).length} 组）
                </label>
              </div>
            </div>

            <div className="scan-table-wrap">
              <StickyTable
                className="martingale-compare-table scan-compare-table"
                colWidths={[
                  60, 50, 60, 70, 120, 101, 145, 86, 92, 92, 90, 114, 114, 168,
                  86, 114, 135, 131, 92, 60, 160, 120, 130, 140, 125, 90, 96,
                  100, 150, 105, 235,
                ]}
                head={
                  <>
                    <tr className="martingale-group-row">
                      <th colSpan={4}>参数</th>
                      <th colSpan={2}>综合评估</th>
                      <th colSpan={2}>成交与成本</th>
                      <th colSpan={11}>收益与回撤</th>
                      <th colSpan={9}>风险与仓位</th>
                      <th colSpan={3}>反手 / 突破与结论</th>
                    </tr>
                    <tr>
                      <th>杠杆</th>
                      <th>层数</th>
                      <th>止盈</th>
                      <th>硬止损</th>
                      <th>综合评分</th>
                      <th>总开仓次数</th>
                      <th>手续费</th>
                      <th>累计资金费</th>
                      <th>2025 年盈亏</th>
                      <th>2026 年盈亏</th>
                      <th>净盈亏</th>
                      {PNL_YEARS.map((year) => (
                        <th key={year}>{year} 年化收益率</th>
                      ))}
                      <th>胜率</th>
                      <th>盈亏比</th>
                      <th>期望收益</th>
                      <th>最大回撤</th>
                      <th>单轮最大亏损</th>
                      <th>最大连亏</th>
                      <th>爆仓</th>
                      <th>最大浮亏</th>
                      <th>最小强平缓冲</th>
                      <th>峰值保证金</th>
                      <th>最大敞口</th>
                      <th>平均层数</th>
                      <th>跳过加仓</th>
                      <th>平均持仓</th>
                      <th>最长空档</th>
                      <th>反手离场</th>
                      <th>突破信号</th>
                      <th>风险结论</th>
                    </tr>
                  </>
                }
              >
                {rows.map((row) => {
                  const st = row.stats;
                  const k = row.risk;
                  const risky = k.liquidations > 0 || st.netPnl <= 0;
                  const verdictParts = [
                    k.liquidations > 0
                      ? `爆仓 ${k.liquidations} 次`
                      : '无爆仓',
                    st.netPnl <= 0 ? '全周期亏损' : '全周期盈利',
                    k.stopLosses > 0 ? `止损 ${k.stopLosses} 次` : null,
                    k.reversals > 0 && data.reversalLabel
                      ? `${data.reversalLabel} ${k.reversals} 次`
                      : null,
                  ].filter(Boolean);
                  return (
                    <tr
                      key={`${row.design.leverage}-${row.design.layers}-${row.design.tp}-${row.design.stop}`}
                    >
                      <td>{row.design.leverage}x</td>
                      <td>{row.design.layers}</td>
                      <td>{row.design.tp}%</td>
                      <td>{STOP_LABEL(row.design.stop)}</td>
                      <td className="martingale-score-cell">
                        <MartingaleScoreBadge score={row.scoreResult} />
                      </td>
                      <td>
                        <span className="martingale-cell-main">{row.orders}</span>
                        <span className="martingale-cell-sub"> · {row.rounds} 轮</span>
                      </td>
                      <td>
                        <span className="martingale-cell-main">{fixed(row.fees, 2)}</span>
                        <span className="martingale-cell-sub">
                          {' '}
                          · {fixed((row.fees / data.principal) * 100, 2)}%本金
                        </span>
                      </td>
                      <td
                        className={
                          row.fundingCost > 0 ? 'down' : row.fundingCost < 0 ? 'up' : ''
                        }
                      >
                        <span className="martingale-cell-main">
                          {fixedSigned(row.fundingCost, 2)}
                        </span>
                      </td>
                      {PNL_YEARS.map((year) => {
                        const item = yearlyOf(row, year);
                        return (
                          <td
                            key={year}
                            className={
                              item.pnl === null ? '' : item.pnl >= 0 ? 'up' : 'down'
                            }
                          >
                            <span className="martingale-cell-main">
                              {formatYearPnl(item)}
                            </span>
                          </td>
                        );
                      })}
                      <td className={st.netPnl >= 0 ? 'up' : 'down'}>
                        <span className="martingale-cell-main">
                          {fixedSigned(st.netPnl, 2)}
                        </span>
                      </td>
                      {PNL_YEARS.map((year) => {
                        const item = yearlyOf(row, year);
                        return (
                          <td
                            key={year}
                            className={
                              item.annualizedPct === null
                                ? ''
                                : item.annualizedPct >= 0
                                  ? 'up'
                                  : 'down'
                            }
                          >
                            <span className="martingale-cell-main">
                              {formatYearAnnualized(item)}
                            </span>
                          </td>
                        );
                      })}
                      <td>
                        <span className="martingale-cell-main">
                          {fixed(st.winRate, 1)}%
                        </span>
                        <span className="martingale-cell-sub">
                          {' '}
                          · {st.wins} 胜 / {st.losses} 负
                        </span>
                      </td>
                      <td>
                        <span className="martingale-cell-main">
                          {fixed(st.profitFactor, 2)}
                        </span>
                      </td>
                      <td>
                        <span className="martingale-cell-main">
                          {fixedSigned(st.expectancy, 2)}
                        </span>
                        <span className="martingale-cell-sub"> USDT / 轮</span>
                      </td>
                      <td>
                        <span className="martingale-cell-main">
                          {fixed(st.maxDrawdown, 1)}%
                        </span>
                        <span className="martingale-cell-sub">
                          {' '}
                          / 含浮亏 {fixed(k.maxMtMDrawdownPct, 1)}%
                        </span>
                      </td>
                      <td className={k.worstCycleLoss < 0 ? 'down' : ''}>
                        <span className="martingale-cell-main">
                          {fixedSigned(k.worstCycleLoss, 0)}
                        </span>
                        <span className="martingale-cell-sub">
                          {' '}
                          · {fixed(k.worstCycleLossPct, 1)}%本金
                        </span>
                      </td>
                      <td className={st.maxConsecutiveLosses >= 5 ? 'down' : ''}>
                        <span className="martingale-cell-main">
                          {st.maxConsecutiveLosses} 轮
                        </span>
                      </td>
                      <td className={k.liquidations > 0 ? 'down' : ''}>
                        <span className="martingale-cell-main">
                          {k.liquidations} 次
                        </span>
                        <span className="martingale-cell-sub">
                          {' '}
                          · {fixed(k.liquidationRatePct, 2)}%
                          {k.liquidations > 0
                            ? ` · 亏损 ${fixed(k.liquidationLoss, 0)} USDT`
                            : null}
                        </span>
                      </td>
                      <td className={k.maxFloatingLoss > 0 ? 'down' : ''}>
                        <span className="martingale-cell-main">
                          −{fixed(k.maxFloatingLoss, 0)}
                        </span>
                        <span className="martingale-cell-sub">
                          {' '}
                          · {fixed(k.maxFloatingLossPct, 1)}%本金
                        </span>
                      </td>
                      <td className={k.minLiquidationBufferPct <= 1 ? 'down' : ''}>
                        <span className="martingale-cell-main">
                          {fixed(k.minLiquidationBufferPct, 2)}%
                        </span>
                      </td>
                      <td>
                        <span className="martingale-cell-main">
                          {fixed(k.peakMarginUsed, 0)}
                        </span>
                        <span className="martingale-cell-sub">
                          {' '}
                          / {fixed(k.peakMarginRatioPct, 1)}%
                        </span>
                      </td>
                      <td>
                        <span className="martingale-cell-main">
                          {fixed(k.peakNotional, 0)}
                        </span>
                        <span className="martingale-cell-sub">
                          {' '}
                          / {fixed(k.peakExposurePct, 1)}% 权益
                        </span>
                      </td>
                      <td>
                        <span className="martingale-cell-main">
                          {fixed(k.avgLayers, 2)}
                        </span>
                        <span className="martingale-cell-sub">
                          {' '}
                          / 最高 {k.maxLayersReached}
                        </span>
                      </td>
                      <td className={k.skippedAdds > 0 ? 'down' : ''}>
                        <span className="martingale-cell-main">
                          {k.skippedAdds} 次
                        </span>
                      </td>
                      <td>
                        <span className="martingale-cell-main">
                          {fixed(k.avgHoldingBars, 1)}
                        </span>
                        <span className="martingale-cell-sub"> 根 15m</span>
                      </td>
                      <td className={row.maxFlatBars > 0 ? 'down' : ''}>
                        <span className="martingale-cell-main">{row.maxFlatBars} 根</span>
                        <span className="martingale-cell-sub"> · 累计 {row.flatBars}</span>
                      </td>
                      <td>
                        <span className="martingale-cell-main">
                          {k.reversals > 0 ? `${k.reversals} 次` : '—'}
                        </span>
                        <span className="martingale-cell-sub">
                          {k.reversals > 0
                            ? ` · ${data.reversalLabel ?? '反手'} · 净 ${fixedSigned(
                                row.reversePnl,
                                0,
                              )}`
                            : null}
                        </span>
                      </td>
                      <td>
                        <span className="martingale-cell-main">
                          {data.breakout ? `${data.breakout.signals} 根` : '—'}
                        </span>
                        <span className="martingale-cell-sub">
                          {data.breakout ? ` · ${data.breakout.mode} 口径` : null}
                        </span>
                      </td>
                      <td className={risky ? 'down' : 'up'}>
                        {verdictParts.map((part, index) => (
                          <span key={part}>
                            {index > 0 ? ' · ' : ''}
                            <span className="martingale-cell-main">{part}</span>
                          </span>
                        ))}
                      </td>
                    </tr>
                  );
                })}
              </StickyTable>
              {!rows.length ? <div className="scan-empty">当前筛选条件下没有组合</div> : null}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
