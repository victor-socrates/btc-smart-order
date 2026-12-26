import { useMemo, useRef, type UIEvent } from 'react';
import { usePreferences } from '@/stores/preferences';
import { Info, LayoutGrid, LoaderCircle, TriangleAlert } from 'lucide-react';
import { Tooltip } from '@/components/Tooltip';
import {
  ExitModeTabs,
  PAYOFF_RATIO_TIP,
  PNL_YEARS,
  WIN_RATE_TIP,
  computeAverageYearAnnualized,
  computeYearlyPnl,
  formatYearAnnualized,
  formatYearPnl,
  yearAnnualizedMethodTipProps,
  yearAnnualizedTipProps,
  yearPnlMethodTipProps,
  yearPnlTipProps,
} from '@/features/backtest/ui';
import { useKdjResonance } from '@/features/custom/hooks/useKdjResonance';
import { useEmaTrend } from '@/features/custom/hooks/useEmaTrend';
import { useTrendCompare } from '@/features/custom/hooks/useTrendCompare';
import { useFearGreedStrategy } from '@/features/custom/hooks/useFearGreedStrategy';
import { useMartingale } from '@/features/custom/hooks/useMartingale';
import { useRegimeMartingale } from '@/features/custom/hooks/useRegimeMartingale';
import { useTrendResonance } from '@/features/custom/hooks/useTrendResonance';
import { useMonthlyMartingale } from '@/features/custom/hooks/useMonthlyMartingale';
import { MartingaleScoreBadge } from '@/features/custom/MartingaleScoreBadge';
import {
  MARTINGALE_SCORE_TIP,
  scoreMartingaleScheme,
} from '@/features/custom/martingaleScore';
import { fixed, fixedSigned } from '@/features/market/lib/format';
import { useSentimentBacktest } from '@/features/sentiment/hooks/useSentiment';
import { useBacktest } from '@/features/signals/hooks/useBacktest';
import { useSignals } from '@/features/signals/hooks/useSignals';
import type { GuideRegime } from '@/features/strategy-guide/guideDocs';
import type { SimResult } from '@/types/backtest';
import type {
  KdjRiskSchemeId,
  MartingaleResult,
  MonthlyMartingaleSchemeId,
} from '@/types/custom';
import type { StrategyId } from '@/types/signals';
import {
  STRATEGY_BASES,
  SUMMARY_GROUPS,
  buildComboSteps,
  buildEmaTrendSteps,
  buildFearGreedSteps,
  buildKdjSteps,
  buildMartingaleSteps,
  buildRegimeMartingaleSteps,
  buildTrendResonanceSteps,
  buildMonthlyMartingaleSteps,
  buildSteps,
  type FlowStage,
  type FlowStep,
} from './summaryFlows';



/** 汇总总览表 15 列固定列宽（px）：表头与表体各自成表，靠同一组列宽保证横向滚动时对齐 */
const SUMMARY_COL_WIDTHS = [145, 180, 72, 48, 56, 66, 96, 96, 82, 112, 112, 76, 62, 116, 62, 360];

const STRATEGY_IDS: StrategyId[] = ['A', 'B', 'C', 'D', 'E', 'F'];
const SENTIMENT_IDS = ['S1', 'S2', 'S3', 'S4'] as const;
const MARTINGALE_IDS = [
  'M1',
  'M2',
  'M3L',
  'M3',
  'M4',
  'M5',
  'M6',
  'M7',
  'M8',
  'M9',
  'M10',
  'M11',
  'M12',
  'M13',
  'M14',
  'M15',
] as const;

const TREND_RESONANCE_IDS = [
  'TM1',
  'TM2',
  'TM3',
  'TM4',
  'TM5',
  'TM6',
] as const;

const MONTHLY_MARTINGALE_IDS: MonthlyMartingaleSchemeId[] = [
  'MM1',
  'MM2',
  'MM3',
  'MM4',
];

const isMartingaleKey = (key: string) =>
  key === 'RM' ||
  (MARTINGALE_IDS as readonly string[]).includes(key) ||
  (TREND_RESONANCE_IDS as readonly string[]).includes(key) ||
  (MONTHLY_MARTINGALE_IDS as readonly string[]).includes(key);

/** 从回测结果中取出合约马丁格尔结果（含 risk 字段）用于综合评分 */
const asMartingaleResult = (
  key: string,
  result: SimResult | null,
): MartingaleResult | null =>
  result && isMartingaleKey(key) && 'risk' in result
    ? (result as MartingaleResult)
    : null;
const KDJ_RISK_LABELS: Record<KdjRiskSchemeId, string> = {
  baseline: '现状（反手无止损）',
  atr20: 'ATR 2× 固定止损',
  atr25: 'ATR 2.5× 固定止损',
  pct5: '固定 5% 止损',
  trend: '1h EMA200 趋势过滤',
  trend_atr25: '趋势过滤 + ATR 2.5× 止损',
};

const REGIME_TEXT: Record<GuideRegime, string> = {
  range: '震荡市',
  trend: '趋势市',
  both: '不限市况',
};

const POSITION_TEXT = {
  long: '持多',
  short: '持空',
  flat: '空仓',
} as const;

const STAGE_CLASS: Record<FlowStage, string> = {
  数据: 'data',
  过滤: 'filter',
  开仓: 'open',
  平仓: 'close',
  执行: 'exec',
};

/** 所有策略共用的总流程：数据 → 指标 → 市况 → 过滤 → 开仓 → 离场 → 统计 */
const PIPELINE: { title: string; text: string }[] = [
  {
    title: '数据输入',
    text: '15m 已收盘 K 线；情绪 S1–S4 另用撑压线 / OKX 资金费率、持仓量、多空比；KDJ 双周期拐点共振另用 1h K 线，恐惧指数极值确认另用 alternative.me 每日恐惧贪婪指数',
  },
  {
    title: '指标计算',
    text: '各策略按需计算 BOLL、EMA、KDJ、ADX、ATR、VPVR 等指标，只用当时及之前已收盘数据',
  },
  {
    title: '市况判定',
    text: '所有策略统一仅用 BOLL 判断市况：布林带宽近 96 根分位 ≥ 60% 为趋势市，< 60% 为震荡市（至少 48 个样本）',
  },
  {
    title: '策略过滤',
    text: 'A / S1 / S3 / S4 只在震荡市；B / C / D / E / S2 只在趋势市；F / K2 / K1 / T1 / T2 / T3 与合约马丁格尔不限市况；各策略内部阈值同时生效',
  },
  {
    title: '开仓投票',
    text: '各策略按自身规则投票 / 阈值判定方向，多空冲突或未达门槛则不开仓',
  },
  {
    title: '统一离场',
    text: 'ATR 口径：ATR 止损 + ATR 止盈 + 持有超时；反手口径：无止损止盈，反向信号即平旧仓并反向开仓',
  },
  {
    title: '结果统计',
    text: 'A–F / 情绪 / 恐惧指数：固定本金 100,000 USDT、每笔保证金 10,000 USDT、1x 杠杆；KDJ 双周期拐点共振与双均线趋势反手（EMA / MA / 滞回带与长周期对照）：同一本金、每笔保证金 10,000 USDT、可选 1x / 3x / 5x / 8x / 10x（默认 5x），开仓名义 = 保证金 × 杠杆并逐笔检查逐仓 / 全仓强平；合约马丁格尔：同一本金、10x、每轮保证金 10,000 / 20,000 USDT 可选（默认 10,000，保证金模式逐仓 / 全仓可选），逐根建模保证金占用 / 强平价 / 最大浮亏 / 爆仓次数；所有方案按 8 小时结算点计资金费，输出笔数（马丁为轮次）/ 胜率 / 盈亏比 / 盈亏净值 / 资金费 / 最大回撤 / 当前持仓 / 风险备注',
  },
];

interface StatRow {
  key: string;
  label: string;
  result: SimResult | null;
  note?: string;
  /** 该行回测区间，用于按自然年汇总已实现盈亏 */
  from?: number | null;
  to?: number | null;
}

interface SummaryCard {
  key: string;
  label: string;
  regime: GuideRegime;
  description: string;
  steps: FlowStep[];
  stats: StatRow[];
  loading: boolean;
}

interface GroupedCard extends SummaryCard {
  /** 所属一级分类，取顶部导航 VIEW_GROUPS 的名称 */
  category: string;
}

interface SummaryGroupData {
  id: string;
  label: string;
  cards: GroupedCard[];
}

function SummaryCardView({ card }: { card: GroupedCard }) {
  return (
    <article className="summary-card">
      <header className="summary-card-head">
        <h4>{card.label}</h4>
        <span className="summary-category-tag">{card.category}</span>
        <span className={`strategy-tag regime-${card.regime}`}>
          适用市况：{REGIME_TEXT[card.regime]}
        </span>
        {card.loading ? (
          <span className="strategy-tag muted">
            <LoaderCircle className="ui-icon animate-spin" size={11} />
            回测加载中
          </span>
        ) : null}
      </header>
      <p className="summary-card-desc">{card.description}</p>
      <div className="summary-flow">
        {card.steps.map((step) => (
          <section className="summary-flow-step" key={step.stage}>
            <span className={`summary-flow-stage stage-${STAGE_CLASS[step.stage]}`}>
              {step.stage}
            </span>
            <ul>
              {step.items.map((item, index) => (
                <li key={`${index}-${item}`}>{item}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="summary-stats">
        {card.stats.map((stat) => {
          const result = stat.result;
          const stats = result?.stats;
          const yearlyPnl = computeYearlyPnl(
            result,
            stat.from ?? null,
            stat.to ?? null,
          );
          const annualizedPct = computeAverageYearAnnualized(yearlyPnl);
          const martingaleResult = asMartingaleResult(card.key, result);
          const score = martingaleResult
            ? scoreMartingaleScheme({
                annualizedPct,
                yearlyPnl,
                result: martingaleResult,
                principal: 100_000,
                marginBudget: martingaleResult.risk.marginBudget,
              })
            : null;
          return (
            <div className="summary-stat-row" key={stat.key}>
              {stat.label ? <span className="summary-stat-label">{stat.label}</span> : null}
              <span className="summary-metric">
                <em>笔数</em>
                <b>{stats ? stats.count : '--'}</b>
              </span>
              <span className="summary-metric">
                <em className="th-tip-label">
                  胜率
                  <Tooltip title="胜率" content={WIN_RATE_TIP} focusable>
                    <Info className="ui-icon th-tip-icon" size={11} aria-label="胜率说明" />
                  </Tooltip>
                </em>
                <b>{stats ? `${fixed(stats.winRate, 1)}%` : '--'}</b>
              </span>
              <span className="summary-metric">
                <em className="th-tip-label">
                  盈亏比
                  <Tooltip title="盈亏比" content={PAYOFF_RATIO_TIP} focusable>
                    <Info
                      className="ui-icon th-tip-icon"
                      size={11}
                      aria-label="盈亏比说明"
                    />
                  </Tooltip>
                </em>
                <b>{stats ? fixed(stats.profitFactor, 2) : '--'}</b>
              </span>
              <span className="summary-metric">
                <em>累计盈亏</em>
                <b className={stats ? (stats.netPnl >= 0 ? 'up' : 'down') : ''}>
                  {stats ? fixedSigned(stats.netPnl, 2) : '--'}
                </b>
              </span>
              {yearlyPnl.map((item) => (
                <span className="summary-metric" key={item.year}>
                  <em className="th-tip-label">
                    {item.year} 年盈亏
                    <Tooltip {...yearPnlTipProps(item)} focusable>
                      <Info
                        className="ui-icon th-tip-icon"
                        size={11}
                        aria-label={`${item.year} 年盈亏说明`}
                      />
                    </Tooltip>
                  </em>
                  <b
                    className={
                      item.pnl === null
                        ? ''
                        : item.pnl >= 0
                          ? 'up'
                          : 'down'
                    }
                  >
                    {formatYearPnl(item)}
                  </b>
                </span>
              ))}
              {yearlyPnl.map((item) => (
                <span className="summary-metric" key={`annualized-${item.year}`}>
                  <em className="th-tip-label">
                    {item.year} 年化收益率
                    <Tooltip {...yearAnnualizedTipProps(item)} focusable>
                      <Info
                        className="ui-icon th-tip-icon"
                        size={11}
                        aria-label={`${item.year} 年化收益率说明`}
                      />
                    </Tooltip>
                  </em>
                  <b
                    className={
                      item.annualizedPct === null
                        ? ''
                        : item.annualizedPct >= 0
                          ? 'up'
                          : 'down'
                    }
                  >
                    {formatYearAnnualized(item)}
                  </b>
                </span>
              ))}
              <span className="summary-metric">
                <em className="th-tip-label">
                  累计资金费
                  <Tooltip
                    title="累计资金费"
                    content={
                      result?.funding?.applied
                        ? result.funding.note
                        : '仅反手模式按 OKX 8 小时结算点逐期扣资金费；ATR 止损止盈口径不计资金费'
                    }
                    focusable
                  >
                    <Info className="ui-icon th-tip-icon" size={11} aria-label="累计资金费说明" />
                  </Tooltip>
                </em>
                <b
                  className={
                    result?.funding?.applied
                      ? result.funding.totalCost > 0
                        ? 'down'
                        : result.funding.totalCost < 0
                          ? 'up'
                          : ''
                      : ''
                  }
                >
                  {result?.funding?.applied ? fixedSigned(result.funding.totalCost, 2) : '—'}
                </b>
              </span>
              <span className="summary-metric">
                <em>最大回撤</em>
                <b>{stats ? `${fixed(stats.maxDrawdown, 2)}%` : '--'}</b>
              </span>
              {score ? (
                <span className="summary-metric">
                  <em>综合评分</em>
                  <b>
                    <MartingaleScoreBadge score={score} />
                  </b>
                </span>
              ) : null}
              <span className="summary-metric">
                <em>当前持仓</em>
                <b
                  className={
                    result?.status && result.status.position !== 'flat'
                      ? result.status.position
                      : ''
                  }
                >
                  {result?.status ? POSITION_TEXT[result.status.position] : '--'}
                </b>
              </span>
              {stat.note ? <span className="summary-stat-note">{stat.note}</span> : null}
            </div>
          );
        })}
      </div>
    </article>
  );
}

function SummaryTableColGroup() {
  return (
    <colgroup>
      {SUMMARY_COL_WIDTHS.map((width, index) => (
        <col key={index} style={{ width }} />
      ))}
    </colgroup>
  );
}

function SummaryTableHead() {
  return (
    <thead>
      <tr>
        <th>大分类</th>
        <th>策略 / 口径</th>
        <th>适用市况</th>
        <th className="num-head">笔数</th>
        <th className="num-head">
          <span className="th-tip-label">
            胜率
            <Tooltip title="胜率" content={WIN_RATE_TIP} focusable>
              <Info className="ui-icon th-tip-icon" size={11} aria-label="胜率说明" />
            </Tooltip>
          </span>
        </th>
        <th className="num-head">
          <span className="th-tip-label">
            盈亏比
            <Tooltip title="盈亏比" content={PAYOFF_RATIO_TIP} focusable>
              <Info className="ui-icon th-tip-icon" size={11} aria-label="盈亏比说明" />
            </Tooltip>
          </span>
        </th>
        <th className="num-head">
          <span className="th-tip-label">
            2025 年盈亏
            <Tooltip {...yearPnlMethodTipProps(2025)} focusable>
              <Info
                className="ui-icon th-tip-icon"
                size={11}
                aria-label="2025 年盈亏说明"
              />
            </Tooltip>
          </span>
        </th>
        <th className="num-head">
          <span className="th-tip-label">
            2026 年盈亏
            <Tooltip {...yearPnlMethodTipProps(2026)} focusable>
              <Info
                className="ui-icon th-tip-icon"
                size={11}
                aria-label="2026 年盈亏说明"
              />
            </Tooltip>
          </span>
        </th>
        <th className="num-head">累计盈亏</th>
        {PNL_YEARS.map((year) => (
          <th className="num-head" key={year}>
            <span className="th-tip-label">
              {year} 年化收益率
              <Tooltip {...yearAnnualizedMethodTipProps(year)} focusable>
                <Info
                  className="ui-icon th-tip-icon"
                  size={11}
                  aria-label={`${year} 年化收益率说明`}
                />
              </Tooltip>
            </span>
          </th>
        ))}
        <th className="num-head">累计资金费</th>
        <th className="num-head">最大回撤</th>
        <th className="num-head">
          <span className="th-tip-label">
            综合评分
            <Tooltip
              title="综合评分"
              content={MARTINGALE_SCORE_TIP}
              width={480}
              focusable
            >
              <Info
                className="ui-icon th-tip-icon"
                size={11}
                aria-label="综合评分说明"
              />
            </Tooltip>
          </span>
        </th>
        <th>当前持仓</th>
        <th>风险 / 备注</th>
      </tr>
    </thead>
  );
}

/**
 * 策略汇总页：顶部导航「策略汇总」进入的独立整页，按分类列出全部策略的总流程与回测结果。
 * 复用各策略页同一套回测 hooks（React Query 缓存共享），切换离场口径时全页一起切换。
 */
export function StrategySummaryPage() {
  const mode = usePreferences((state) => state.exitMode);
  const setMode = usePreferences((state) => state.setExitMode);
  const kdjLeverage = usePreferences((state) => state.kdjLeverage);
  const kdjMarginMode = usePreferences((state) => state.kdjMarginMode);
  const setKdjMarginMode = usePreferences((state) => state.setKdjMarginMode);
  const kdjRiskScheme = usePreferences((state) => state.kdjRiskScheme);
  const kdjMarginLabel = kdjMarginMode === 'cross' ? '全仓' : '逐仓';
  const kdjRiskLabel = KDJ_RISK_LABELS[kdjRiskScheme];
  const emaTrendLeverage = usePreferences((state) => state.emaTrendLeverage);
  const emaTrendMarginMode = usePreferences((state) => state.emaTrendMarginMode);
  const setEmaTrendMarginMode = usePreferences(
    (state) => state.setEmaTrendMarginMode,
  );
  const emaTrendMarginLabel = emaTrendMarginMode === 'cross' ? '全仓' : '逐仓';
  const martingaleMarginMode = usePreferences(
    (state) => state.martingaleMarginMode,
  );
  const setMartingaleMarginMode = usePreferences(
    (state) => state.setMartingaleMarginMode,
  );
  const trendResonanceMarginMode = usePreferences(
    (state) => state.trendResonanceMarginMode,
  );
  const setTrendResonanceMarginMode = usePreferences(
    (state) => state.setTrendResonanceMarginMode,
  );
  /** 汇总页统一保证金模式：三处偏好一致时取该值，不一致时按逐仓展示并在切换时统一同步 */
  const summaryMarginMode: 'isolated' | 'cross' =
    kdjMarginMode === emaTrendMarginMode &&
    emaTrendMarginMode === martingaleMarginMode &&
    martingaleMarginMode === trendResonanceMarginMode
      ? martingaleMarginMode
      : 'isolated';
  const summaryMarginLabel = summaryMarginMode === 'cross' ? '全仓' : '逐仓';
  const setSummaryMarginMode = (next: 'isolated' | 'cross') => {
    setKdjMarginMode(next);
    setEmaTrendMarginMode(next);
    setMartingaleMarginMode(next);
    setTrendResonanceMarginMode(next);
  };
  const martingaleLayers = usePreferences((state) => state.martingaleLayers);
  const martingaleTakeProfit = usePreferences(
    (state) => state.martingaleTakeProfit,
  );
  const martingaleAtrMultiple = usePreferences(
    (state) => state.martingaleAtrMultiple,
  );
  const martingaleM8Rule = usePreferences((state) => state.martingaleM8Rule);
  const martingaleStopLossTier = usePreferences(
    (state) => state.martingaleStopLossTier,
  );
  const martingaleMarginBudget = usePreferences(
    (state) => state.martingaleMarginBudget,
  );
  const trendResonanceLeverage = usePreferences(
    (state) => state.trendResonanceLeverage,
  );
  const trendResonanceLayers = usePreferences(
    (state) => state.trendResonanceLayers,
  );
  const trendResonanceTakeProfit = usePreferences(
    (state) => state.trendResonanceTakeProfit,
  );
  const trendResonanceStopLossTier = usePreferences(
    (state) => state.trendResonanceStopLossTier,
  );
  const trendResonanceMarginBudget = usePreferences(
    (state) => state.trendResonanceMarginBudget,
  );

  const overview = useSignals();
  const signalsBacktest = useBacktest();
  const sentimentBacktest = useSentimentBacktest();
  const kdjBacktest = useKdjResonance(kdjLeverage, kdjMarginMode, kdjRiskScheme);
  const emaTrendBacktest = useEmaTrend(emaTrendLeverage, emaTrendMarginMode, 'ema');
  const maTrendBacktest = useEmaTrend(emaTrendLeverage, emaTrendMarginMode, 'ma');
  const trendCompareBacktest = useTrendCompare(
    emaTrendLeverage,
    emaTrendMarginMode,
  );
  const fearGreedBacktest = useFearGreedStrategy();
  const martingaleBacktest = useMartingale(
    martingaleMarginMode,
    martingaleLayers,
    martingaleTakeProfit,
    martingaleM8Rule,
    martingaleAtrMultiple,
    martingaleStopLossTier,
    martingaleMarginBudget,
  );
  const regimeBacktest = useRegimeMartingale();
  const trendResonanceBacktest = useTrendResonance(
    trendResonanceMarginMode,
    trendResonanceLeverage,
    trendResonanceLayers,
    trendResonanceTakeProfit,
    trendResonanceStopLossTier,
    trendResonanceMarginBudget,
  );
  const monthlyMartingaleBacktest = useMonthlyMartingale();
  /** 吸顶表头与横向滚动表体各自成表，表体横向滚动时同步表头的滚动位置 */
  const tableHeadRef = useRef<HTMLDivElement>(null);
  const handleTableBodyScroll = (event: UIEvent<HTMLDivElement>) => {
    if (tableHeadRef.current) {
      tableHeadRef.current.scrollLeft = event.currentTarget.scrollLeft;
    }
  };

  const grouped = useMemo<SummaryGroupData[]>(() => {
    const metaById = new Map(
      (overview.data?.strategies ?? []).map((meta) => [meta.id, meta]),
    );
    const cardMap: Record<string, SummaryCard> = {};

    STRATEGY_IDS.forEach((id) => {
      const base = STRATEGY_BASES[id];
      const meta = metaById.get(id);
      const rules = meta?.rules ?? [];
      // 趋势策略 B / C / E 没有反手模式：固定展示「ATR 止损 + 固定止盈 5%」默认组合，
      // 其余组合与数据可在策略 B / C / E 页的「止损 × 固定止盈回测对比」里查看
      const isTrendExit = id === 'B' || id === 'C' || id === 'E';
      const exits = isTrendExit
        ? meta?.exits ?? []
        : (mode === 'atr' ? meta?.exits : meta?.exitsReverse) ?? [];
      const variants = signalsBacktest.data?.strategies[id]?.exitVariants;
      const result = isTrendExit && variants?.length
        ? (variants.find((variant) => variant.key === 'atr-5')?.result ?? variants[0].result)
        : signalsBacktest.data?.strategies[id]?.modes[mode] ?? null;
      cardMap[id] = {
        key: id,
        label: meta?.label ?? base.label,
        regime: meta?.regime ?? base.regime,
        description: meta?.description ?? base.description,
        steps: buildSteps({
          data: base.data,
          rules,
          exits,
          loading: overview.isLoading,
        }),
        stats: [
          {
            key: id,
            label: '',
            result,
            from: signalsBacktest.data?.from ?? null,
            to: signalsBacktest.data?.to ?? null,
          },
        ],
        loading: signalsBacktest.isLoading,
      };
    });

    const sentimentData = sentimentBacktest.data;
    SENTIMENT_IDS.forEach((id) => {
      const base = STRATEGY_BASES[id];
      const res = sentimentData?.strategies[id];
      const variantKey = id === 'S1' || id === 'S2' ? 'filtered' : 'single';
      const variant =
        res?.variants.find((item) => item.key === variantKey) ??
        res?.variants[res.variants.length - 1];
      const rules = res?.rules ?? [];
      const exits = (mode === 'atr' ? res?.exits : res?.exitsReverse) ?? [];
      cardMap[id] = {
        key: id,
        label: res?.label ?? base.label,
        regime: res?.regime ?? base.regime,
        description: res?.description ?? base.description,
        steps: buildSteps({
          data: base.data,
          rules,
          exits,
          loading: sentimentBacktest.isLoading,
        }),
        stats: [
          {
            key: id,
            label: variant?.label ?? '',
            result: variant?.modes[mode] ?? null,
            note: variant?.note,
            from: sentimentData?.from ?? null,
            to: sentimentData?.to ?? null,
          },
        ],
        loading: sentimentBacktest.isLoading,
      };
    });

    const combo = sentimentData?.combo;
    const bestCandidate =
      combo?.candidates.find((candidate) => candidate.id === combo.best[mode]) ?? null;
    cardMap.COMBO = {
      key: 'COMBO',
      label: STRATEGY_BASES.COMBO.label,
      regime: 'both',
      description: STRATEGY_BASES.COMBO.description,
      steps: buildComboSteps({
        mode,
        voteShare: combo?.voteShare,
        bestLabel: bestCandidate?.label,
        bestRule: bestCandidate?.rule,
        minTrades: combo?.params.minTrades ?? 30,
        params: combo?.params,
        loading: sentimentBacktest.isLoading,
      }),
      stats: [
        {
          key: 'COMBO',
          label: bestCandidate?.label ?? '',
          result: bestCandidate?.modes[mode] ?? null,
          note: combo?.note[mode],
          from: sentimentData?.from ?? null,
          to: sentimentData?.to ?? null,
        },
      ],
      loading: sentimentBacktest.isLoading,
    };

    const kdj = kdjBacktest.data;
    const kdjVariants = kdj ? kdj.variants : [];
    cardMap.K1 = {
      key: 'K1',
      label: `${STRATEGY_BASES.K1.label} · ${kdjMarginLabel} ${kdjLeverage}x 反手 · ${kdjRiskLabel}`,
      regime: 'both',
      description: `${STRATEGY_BASES.K1.description} 保证金模式、杠杆与风控方案会记忆在浏览器本地，汇总页与策略页共用同一份设置；当前为${kdjMarginLabel} ${kdjLeverage}x · ${kdjRiskLabel}（每笔保证金口径 10,000 USDT，开仓名义 ${(
        10_000 * kdjLeverage
      ).toLocaleString('en-US')} USDT）。`,
      steps: buildKdjSteps({
        exitsReverse: kdj?.exitsReverse ?? [],
        risk: kdj?.risk,
        loading: kdjBacktest.isLoading,
      }),
      stats: kdjVariants.length
        ? kdjVariants.map((variant) => ({
            key: variant.id,
            label: variant.alignmentLabel,
            result: variant.result,
            from: kdj?.from ?? null,
            to: kdj?.to ?? null,
            note: `${
              variant.enough
                ? ''
                : `样本不足 ${kdj?.params.minTrades ?? 30} 笔，仅作参考；`
            }${kdjMarginLabel} ${kdjLeverage}x · ${kdjRiskLabel}，强平 ${variant.liquidationCount} 次（${variant.liquidationRatePct}%），剔除前5大盈利后 ${fixedSigned(variant.netExTop5, 2)}`,
          }))
        : [{ key: 'K1', label: '三档共振口径', result: null }],
      loading: kdjBacktest.isLoading,
    };

    const buildTrendCard = (
      key: 'T1' | 'T2',
      method: 'ema' | 'ma',
      backtest: typeof emaTrendBacktest,
    ): SummaryCard => {
      const data = backtest.data;
      const base = STRATEGY_BASES[key];
      const label = method === 'ma' ? 'MA' : 'EMA';
      return {
        key,
        label: `${base.label} · ${emaTrendMarginLabel} ${emaTrendLeverage}x 反手`,
        regime: 'both',
        description: `${base.description} 保证金模式与杠杆会记忆在浏览器本地，汇总页与策略页共用同一份设置；当前为${emaTrendMarginLabel} ${emaTrendLeverage}x（每笔保证金口径 10,000 USDT，开仓名义 ${(
          10_000 * emaTrendLeverage
        ).toLocaleString('en-US')} USDT）。`,
        steps: buildEmaTrendSteps({
          exitsReverse: data?.exitsReverse ?? [],
          risk: data?.risk,
          method,
          loading: backtest.isLoading,
        }),
        stats: [
          {
            key,
            label: `${label}(${data?.params.ma.fast ?? 20},${
              data?.params.ma.slow ?? 60
            }) · 始终在场 · 仅反手模式`,
            result: data?.result ?? null,
            from: data?.from ?? null,
            to: data?.to ?? null,
            note: data
              ? `${
                  data.enough
                    ? ''
                    : `样本不足 ${data.params.minTrades} 笔，仅作参考；`
                }${emaTrendMarginLabel} ${emaTrendLeverage}x，反手 ${data.result.reversals} 次，强平 ${
                  data.liquidationCount
                } 次（${data.liquidationRatePct}%），剔除前5大盈利后 ${fixedSigned(data.netExTop5, 2)}${data.verdict}`
              : undefined,
          },
        ],
        loading: backtest.isLoading,
      };
    };
    cardMap.T1 = buildTrendCard('T1', 'ema', emaTrendBacktest);
    cardMap.T2 = buildTrendCard('T2', 'ma', maTrendBacktest);

    const trendCompare = trendCompareBacktest.data;
    const baselineVariant = trendCompare?.variants[0] ?? null;
    cardMap.T3 = {
      key: 'T3',
      label: `${STRATEGY_BASES.T3.label} · ${emaTrendMarginLabel} ${emaTrendLeverage}x 反手`,
      regime: 'both',
      description: `${STRATEGY_BASES.T3.description} 当前为${emaTrendMarginLabel} ${emaTrendLeverage}x（与 T1 / T2 共用本地记忆）；下列 6 行对应 6 组固定候选，扣费前毛利、手续费与净盈亏可直接横向对比。`,
      steps: buildEmaTrendSteps({
        exitsReverse: baselineVariant?.result.exitsReverse ?? [],
        risk: trendCompare?.risk,
        method: 'ema',
        loading: trendCompareBacktest.isLoading,
      }),
      stats: trendCompare
        ? trendCompare.variants.map((variant) => {
            const res = variant.result;
            return {
              key: variant.id,
              label: variant.label,
              result: res.result,
              from: res.from,
              to: res.to,
              note: `${emaTrendMarginLabel} ${emaTrendLeverage}x · 扣费前毛利 ${fixedSigned(
                res.grossPnl,
                2,
              )} − 手续费 ${fixed(res.totalFee, 2)} − 资金费 ${fixedSigned(
                res.result.funding?.totalCost ?? 0,
                2,
              )} = 净盈亏 ${fixedSigned(res.result.stats.netPnl, 2)}；强平 ${
                res.liquidationCount
              } 次；${trendCompare.overfitNote}`,
            };
          })
        : [{ key: 'T3', label: '6 组滞回带 / 长周期候选', result: null }],
      loading: trendCompareBacktest.isLoading,
    };

    const fearGreed = fearGreedBacktest.data;
    const fngBestId = fearGreed?.best[mode] ?? null;
    const fngBest =
      fearGreed?.candidates.find((candidate) => candidate.id === fngBestId) ?? null;
    const fngBestResult = fngBest?.modes[mode] ?? null;
    cardMap.K2 = {
      key: 'K2',
      label: STRATEGY_BASES.K2.label,
      regime: 'both',
      description: STRATEGY_BASES.K2.description,
      steps: buildFearGreedSteps({
        mode,
        exits: fearGreed?.exits ?? [],
        exitsReverse: fearGreed?.exitsReverse ?? [],
        bestLabel: fngBest?.label ?? null,
        selectionNote: fearGreed?.selectionNote[mode] ?? null,
        loading: fearGreedBacktest.isLoading,
      }),
      stats: [
        {
          key: 'K2',
          label: fngBest?.label ?? '6 档阈值候选',
          result: fngBestResult,
          from: fearGreed?.from ?? null,
          to: fearGreed?.to ?? null,
          note:
            fngBest && fearGreed
              ? fngBestResult && fngBestResult.stats.count < fearGreed.params.minTrades
                ? `样本不足 ${fearGreed.params.minTrades} 笔，仅作参考`
                : '当前口径胜率最高候选，样本内选择，存在过拟合风险'
              : undefined,
        },
      ],
      loading: fearGreedBacktest.isLoading,
    };

    const martingale = martingaleBacktest.data;
    MARTINGALE_IDS.forEach((id) => {
      const base = STRATEGY_BASES[id];
      const scheme = martingale?.schemes.find((item) => item.id === id) ?? null;
      const result = scheme?.result ?? null;
      const risk = result?.risk;
      const reversalLabel = scheme?.params.trendRegimeReversal
        ? scheme.params.trendRegimeStopOnly
          ? '趋势市反向止损'
          : '趋势市反手'
        : scheme?.params.breakoutReversal
          ? `突破止损${scheme.params.breakoutMode ? ` ${scheme.params.breakoutMode}` : ''}`
          : scheme?.params.reversalOnTrend
            ? scheme.id === 'M9' || scheme.id === 'M11'
              ? '趋势加速反手'
              : scheme.params.entryConfirmTrend
                ? '趋势确认反手'
                : '趋势反转反手'
            : '反手';
      const riskNote = result && risk
        ? `风险：爆仓 ${risk.liquidations} 次（${fixed(risk.liquidationRatePct, 2)}%）${risk.reversals > 0 ? ` · ${reversalLabel} ${risk.reversals} 次` : ''} · 峰值保证金 ${fixed(
            risk.peakMarginUsed,
            0,
          )} USDT（占权益 ${fixed(risk.peakMarginRatioPct, 2)}%）· 最大浮亏 −${fixed(
            risk.maxFloatingLoss,
            2,
          )} USDT（${fixed(risk.maxFloatingLossPct, 2)}% 本金）· 单轮最大亏损 ${fixedSigned(
            risk.worstCycleLoss,
            2,
          )} · 最小强平缓冲 ${fixed(risk.minLiquidationBufferPct, 2)}% · 含浮亏最大回撤 ${fixed(
            risk.maxMtMDrawdownPct,
            2,
          )}%；胜率不含爆仓尾部风险，参数为样本内人工挑选`
        : undefined;
      cardMap[id] = {
        key: id,
        label: scheme?.label ?? base.label,
        regime: 'both',
        description: scheme?.summary ?? base.description,
        steps: buildMartingaleSteps({
          scheme,
          loading: martingaleBacktest.isLoading,
        }),
        stats: [
          {
            key: id,
            label: '',
            result,
            note: riskNote,
            from: martingale?.from ?? null,
            to: martingale?.to ?? null,
          },
        ],
        loading: martingaleBacktest.isLoading,
      };
    });

    const regimeMartingale = regimeBacktest.data;
    cardMap.RM = {
      key: 'RM',
      label: regimeMartingale?.label ?? STRATEGY_BASES.RM.label,
      regime: 'both',
      description: regimeMartingale?.summary ?? STRATEGY_BASES.RM.description,
      steps: buildRegimeMartingaleSteps({
        data: regimeMartingale ?? null,
        loading: regimeBacktest.isLoading,
      }),
      stats: [
        {
          key: 'RM',
          label: '',
          result: regimeMartingale?.result ?? null,
          note:
            regimeMartingale && regimeMartingale.result.risk
              ? `全仓 10x · L0 2,000 / 20,000 名义 · 1.25x 5 层 · 动态上限 10,000 / 20,000 USDT · 峰值合计保证金 ${fixed(
                  regimeMartingale.counters.maxCombinedMarginUsed,
                  0,
                )} USDT · 爆仓 ${regimeMartingale.result.risk.liquidations} 次 · 硬熔断 ${
                  regimeMartingale.counters.hardStops
                } 次 · 月度停机 ${regimeMartingale.counters.monthlyHalts} 次 · 移动止盈 ${
                  regimeMartingale.counters.trailingExits
                } 次 · 时间止损 ${regimeMartingale.counters.timeStops} 次 · 含浮亏最大回撤 ${fixed(
                  regimeMartingale.result.risk.maxMtMDrawdownPct,
                  2,
                )}%`
              : undefined,
          from: regimeMartingale?.from ?? null,
          to: regimeMartingale?.to ?? null,
        },
      ],
      loading: regimeBacktest.isLoading,
    };

    const trendResonance = trendResonanceBacktest.data;
    TREND_RESONANCE_IDS.forEach((id) => {
      const base = STRATEGY_BASES[id];
      const scheme =
        trendResonance?.schemes.find((item) => item.id === id) ?? null;
      const result = scheme?.result ?? null;
      const risk = result?.risk;
      cardMap[id] = {
        key: id,
        label: scheme?.label ?? base.label,
        regime: 'both',
        description: scheme?.summary ?? base.description,
        steps: buildTrendResonanceSteps({
          scheme,
          data: trendResonance ?? null,
          loading: trendResonanceBacktest.isLoading,
        }),
        stats: [
          {
            key: id,
            label: '',
            result,
            note:
              result && risk && scheme
                ? `${scheme.params.directionLabel} · ${
                    scheme.params.entryTimeframe === '1h' ? '1H' : '15m'
                  } 确认 · ${scheme.params.atr1hMultiple}×ATR_1h · ${
                    scheme.params.fibSequence
                      ? `斐波那契 ${scheme.params.layerWeights.join('-')}`
                      : `${scheme.params.multiplier}x`
                  } · ${scheme.params.maxLayers} 层 · 止盈 ${Number(
                    (scheme.params.takeProfitPct * 100).toFixed(2),
                  )}%${
                    scheme.params.midBandExit ? ' + 中轨回归' : ''
                  } · ${
                    scheme.params.stopLossPct
                      ? `硬止损 ${Number(
                          (scheme.params.stopLossPct * 100).toFixed(2),
                        )}%`
                      : '不设硬止损'
                  } · 含浮亏 ${fixedSigned(
                    result.stats.netPnl + (result.floating?.pnl ?? 0),
                    2,
                  )} USDT · 爆仓 ${risk.liquidations} 次 · 硬止损 ${
                    scheme.exitSummary.stop
                  } 次 · 最大浮亏 ${fixed(
                    risk.maxFloatingLoss,
                    2,
                  )} USDT · 含浮亏最大回撤 ${fixed(
                    risk.maxMtMDrawdownPct,
                    2,
                  )}%`
                : undefined,
            from: trendResonance?.from ?? null,
            to: trendResonance?.to ?? null,
          },
        ],
        loading: trendResonanceBacktest.isLoading,
      };
    });

    const monthlyMartingale = monthlyMartingaleBacktest.data;
    MONTHLY_MARTINGALE_IDS.forEach((id) => {
      const base = STRATEGY_BASES[id];
      const scheme =
        monthlyMartingale?.schemes.find((item) => item.id === id) ?? null;
      const result = scheme?.result ?? null;
      const risk = result?.risk;
      cardMap[id] = {
        key: id,
        label: scheme?.label ?? base.label,
        regime: 'both',
        description: scheme?.summary ?? base.description,
        steps: buildMonthlyMartingaleSteps({
          scheme,
          data: monthlyMartingale ?? null,
          loading: monthlyMartingaleBacktest.isLoading,
        }),
        stats: [
          {
            key: id,
            label: '',
            result,
            note:
              result && risk && scheme
                ? `${scheme.params.directionLabel} · 标准 6 VWAP ${fixed(
                    scheme.params.confirmVwapPct,
                    1,
                  )}% · BOLL ≥ ${scheme.params.regimeThresholdPct}% 用 ${
                    scheme.params.trendMultiplier
                  }x / 否则 ${scheme.params.rangeMultiplier}x · ${
                    scheme.params.maxLayers
                  } 层 · 间距 ${fixed(
                    scheme.params.spacingPct * 100,
                    2,
                  )}% · 止盈 ${fixed(
                    scheme.params.takeProfitPct * 100,
                    2,
                  )}% · 无硬止损 · 月度已实现正收益 ${
                    scheme.monthlySummary.positiveMonths
                  }/${scheme.monthlySummary.totalMonths}（最差 ${
                    scheme.monthlySummary.minMonth?.month ?? '--'
                  } ${fixedSigned(scheme.monthlySummary.minMonth?.pnl ?? 0, 2)} USDT）· 月末含浮亏负月 ${
                    scheme.monthlySummary.mtmNegativeMonths
                  } 个 · 单轮最大浮亏 ${fixed(
                    risk.maxFloatingLoss,
                    2,
                  )} USDT（${fixed(
                    risk.maxFloatingLossPct,
                    2,
                  )}% 本金）· 含浮亏最大回撤 ${fixed(
                    risk.maxMtMDrawdownPct,
                    2,
                  )}%`
                : undefined,
            from: monthlyMartingale?.from ?? null,
            to: monthlyMartingale?.to ?? null,
          },
        ],
        loading: monthlyMartingaleBacktest.isLoading,
      };
    });

    return SUMMARY_GROUPS.map((group) => ({
      id: group.id,
      label: group.label,
      cards: group.keys
        .map((key) => cardMap[key])
        .filter(Boolean)
        .map((card) => ({ ...card, category: group.label })),
    }));
  }, [
    mode,
    kdjLeverage,
    kdjMarginMode,
    kdjMarginLabel,
    kdjRiskScheme,
    kdjRiskLabel,
    emaTrendLeverage,
    emaTrendMarginMode,
    emaTrendMarginLabel,
    martingaleMarginMode,
    martingaleLayers,
    martingaleTakeProfit,
    martingaleAtrMultiple,
    martingaleM8Rule,
    martingaleStopLossTier,
    martingaleMarginBudget,
    overview.data,
    overview.isLoading,
    signalsBacktest.data,
    signalsBacktest.isLoading,
    sentimentBacktest.data,
    sentimentBacktest.isLoading,
    kdjBacktest.data,
    kdjBacktest.isLoading,
    emaTrendBacktest.data,
    emaTrendBacktest.isLoading,
    maTrendBacktest.data,
    maTrendBacktest.isLoading,
    trendCompareBacktest.data,
    trendCompareBacktest.isLoading,
    fearGreedBacktest.data,
    fearGreedBacktest.isLoading,
    martingaleBacktest.data,
    martingaleBacktest.isLoading,
    regimeBacktest.data,
    regimeBacktest.isLoading,
    trendResonanceBacktest.data,
    trendResonanceBacktest.isLoading,
    monthlyMartingaleBacktest.data,
    monthlyMartingaleBacktest.isLoading,
    trendResonanceLeverage,
    trendResonanceLayers,
    trendResonanceTakeProfit,
    trendResonanceStopLossTier,
    trendResonanceMarginBudget,
  ]);

  const overviewRowCount = grouped.reduce(
    (total, group) =>
      total +
      group.cards.reduce((count, card) => count + card.stats.length, 0),
    0,
  );

  const errors = [
    overview.error
      ? `策略规则加载失败：${(overview.error as Error).message}`
      : null,
    signalsBacktest.error
      ? `A–F 回测加载失败：${(signalsBacktest.error as Error).message}`
      : null,
    sentimentBacktest.error
      ? `情绪回测加载失败：${(sentimentBacktest.error as Error).message}`
      : null,
    kdjBacktest.error
      ? `KDJ 双周期拐点共振回测加载失败：${(kdjBacktest.error as Error).message}`
      : null,
    emaTrendBacktest.error
      ? `EMA 双均线趋势反手回测加载失败：${(emaTrendBacktest.error as Error).message}`
      : null,
    maTrendBacktest.error
      ? `MA 双均线趋势反手回测加载失败：${(maTrendBacktest.error as Error).message}`
      : null,
    trendCompareBacktest.error
      ? `均线滞回带 / 周期对照回测加载失败：${(trendCompareBacktest.error as Error).message}`
      : null,
    fearGreedBacktest.error
      ? `恐惧指数极值确认回测加载失败：${(fearGreedBacktest.error as Error).message}`
      : null,
    martingaleBacktest.error
      ? `合约马丁格尔回测加载失败：${(martingaleBacktest.error as Error).message}`
      : null,
    regimeBacktest.error
      ? `状态机马丁格尔回测加载失败：${(regimeBacktest.error as Error).message}`
      : null,
    trendResonanceBacktest.error
      ? `多周期趋势共振马丁回测加载失败：${(trendResonanceBacktest.error as Error).message}`
      : null,
    monthlyMartingaleBacktest.error
      ? `月度马丁回测加载失败：${(monthlyMartingaleBacktest.error as Error).message}`
      : null,
  ].filter(Boolean) as string[];
  const degraded = sentimentBacktest.data?.degraded ?? [];
  const windowFrom =
    signalsBacktest.data?.from ??
    sentimentBacktest.data?.from ??
    kdjBacktest.data?.from ??
    emaTrendBacktest.data?.from ??
    maTrendBacktest.data?.from ??
    trendCompareBacktest.data?.from ??
    fearGreedBacktest.data?.from ??
    martingaleBacktest.data?.from ??
    regimeBacktest.data?.from ??
    trendResonanceBacktest.data?.from ??
    monthlyMartingaleBacktest.data?.from ??
    null;
  const windowTo =
    signalsBacktest.data?.to ??
    sentimentBacktest.data?.to ??
    kdjBacktest.data?.to ??
    emaTrendBacktest.data?.to ??
    maTrendBacktest.data?.to ??
    trendCompareBacktest.data?.to ??
    fearGreedBacktest.data?.to ??
    martingaleBacktest.data?.to ??
    regimeBacktest.data?.to ??
    trendResonanceBacktest.data?.to ??
    monthlyMartingaleBacktest.data?.to ??
    null;
  const anyLoading =
    overview.isLoading ||
    signalsBacktest.isLoading ||
    sentimentBacktest.isLoading ||
    kdjBacktest.isLoading ||
    emaTrendBacktest.isLoading ||
    maTrendBacktest.isLoading ||
    trendCompareBacktest.isLoading ||
    fearGreedBacktest.isLoading ||
    martingaleBacktest.isLoading ||
    regimeBacktest.isLoading ||
    trendResonanceBacktest.isLoading ||
    monthlyMartingaleBacktest.isLoading;

  return (
    <div className="strategy-page summary-page">
      <header className="strategy-head">
        <div className="strategy-title">
          <h2>
            <LayoutGrid className="ui-icon" size={16} />
            策略汇总 · 总流程总览
          </h2>
          <span className="strategy-tag">
            全部策略统一回测 2025-01-01 至今
          </span>
        </div>
        <p className="strategy-desc">
          列出全部策略的数据输入 → 过滤 → 开仓 → 平仓 → 执行口径，并汇总所选离场口径下的回测结果与当前持仓；内容较长可直接整页滚动查看。
        </p>
        <div className="strategy-foot">
          <div className="summary-toolbar">
            <ExitModeTabs
              value={mode}
              onChange={setMode}
              modes={{
                atr: { label: 'ATR 止损止盈', note: '' },
                reverse: { label: '反手模式', note: '' },
              }}
            />
            <div className="switch" role="group" aria-label="保证金模式">
              {(
                [
                  { value: 'isolated', label: '逐仓' },
                  { value: 'cross', label: '全仓' },
                ] as const
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={
                    summaryMarginMode === option.value ? 'active' : ''
                  }
                  onClick={() => setSummaryMarginMode(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <span className="strategy-tag muted">
              {mode === 'atr'
                ? 'ATR 止损止盈：ATR 止损 + ATR 止盈 + 超时'
                : '反手模式：无止损止盈，反向信号即反手'}
              {anyLoading ? ' · 正在加载回测…' : ''}
            </span>
            <span className="strategy-tag muted">
              保证金模式：{summaryMarginLabel}（对 KDJ 双周期拐点共振 / 双均线趋势反手 /
              合约马丁格尔生效，并同步到对应策略页设置）
            </span>
          </div>
        </div>
      </header>

      <div className="summary-content">
        {anyLoading ? (
            <div className="summary-notice">
              <LoaderCircle className="ui-icon animate-spin" size={13} />
              正在加载全部策略的回测结果，首次计算可能需要几十秒；完成后各策略卡片自动更新。
            </div>
          ) : null}

          {errors.map((message) => (
            <div className="summary-notice error" key={message}>
              <TriangleAlert className="ui-icon" size={13} />
              {message}
            </div>
          ))}

          {degraded.length ? (
            <div className="summary-notice error">
              <TriangleAlert className="ui-icon" size={13} />
              以下情绪数据接口本次抓取失败，对应策略结果为空：{degraded.join('、')}
            </div>
          ) : null}

          <section className="summary-section">
            <h3 className="summary-section-title">全局总流程</h3>
            <ol className="summary-pipeline">
              {PIPELINE.map((item, index) => (
                <li key={item.title}>
                  <span className="summary-pipeline-index">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <b>{item.title}</b>
                  <span className="summary-pipeline-text">{item.text}</span>
                </li>
              ))}
            </ol>
          </section>

          <section className="summary-section">
            <h3 className="summary-section-title">
              全部策略回测总览（{mode === 'atr' ? 'ATR 止损止盈' : '反手模式'}）
            </h3>
            <div className="summary-table-box">
              <div className="summary-table-sticky" ref={tableHeadRef}>
                <table className="summary-table summary-table-head">
                  <SummaryTableColGroup />
                  <SummaryTableHead />
                </table>
              </div>
              <div className="summary-table-wrap" onScroll={handleTableBodyScroll}>
                <table className="summary-table">
                  <SummaryTableColGroup />
                  <tbody>
                  {grouped.map((group) => {
                    const groupRows = group.cards.flatMap((card) =>
                      card.stats.map((stat) => ({ card, stat })),
                    );
                    return groupRows.map(({ card, stat }, rowIndex) => {
                      const result = stat.result;
                      const stats = result?.stats;
                      const yearlyPnl = computeYearlyPnl(
                        result,
                        stat.from ?? windowFrom,
                        stat.to ?? windowTo,
                      );
                      const annualizedReturnPct = computeAverageYearAnnualized(yearlyPnl);
                      const martingaleResult = asMartingaleResult(card.key, result);
                      const score = martingaleResult
                        ? scoreMartingaleScheme({
                            annualizedPct: annualizedReturnPct,
                            yearlyPnl,
                            result: martingaleResult,
                            principal:
                              martingaleBacktest.data?.params.principal ?? 100_000,
                            marginBudget: martingaleResult.risk.marginBudget,
                          })
                        : null;
                      return (
                        <tr
                          key={`${card.key}-${stat.key}`}
                          className={rowIndex === 0 ? 'summary-group-start' : ''}
                        >
                          {rowIndex === 0 ? (
                            <th
                              scope="rowgroup"
                              rowSpan={groupRows.length}
                              className="summary-category-cell"
                            >
                              {group.label}
                            </th>
                          ) : null}
                          <th scope="row">
                            <span>{card.label}</span>
                            {stat.label ? (
                              <span className="summary-row-variant">{stat.label}</span>
                            ) : null}
                            {card.loading ? (
                              <span className="summary-row-loading">
                                <LoaderCircle className="ui-icon animate-spin" size={10} />
                                加载中
                              </span>
                            ) : null}
                          </th>
                          <td>
                            <span className={`summary-regime regime-${card.regime}`}>
                              {REGIME_TEXT[card.regime]}
                            </span>
                          </td>
                          <td className="num-cell">{stats ? stats.count : '--'}</td>
                          <td className="num-cell">{stats ? `${fixed(stats.winRate, 1)}%` : '--'}</td>
                          <td className="num-cell">{stats ? fixed(stats.profitFactor, 2) : '--'}</td>
                          {yearlyPnl.map((item) => (
                            <td
                              key={item.year}
                              className={`num-cell ${
                                item.pnl === null
                                  ? ''
                                  : item.pnl >= 0
                                    ? 'up'
                                    : 'down'
                              }`}
                            >
                              {formatYearPnl(item)}
                            </td>
                          ))}
                          <td className={`num-cell ${stats ? (stats.netPnl >= 0 ? 'up' : 'down') : ''}`}>
                            {stats ? fixedSigned(stats.netPnl, 2) : '--'}
                          </td>
                          {yearlyPnl.map((item) => (
                            <td
                              key={item.year}
                              className={`num-cell ${
                                item.annualizedPct === null
                                  ? ''
                                  : item.annualizedPct >= 0
                                    ? 'up'
                                    : 'down'
                              }`}
                            >
                              {formatYearAnnualized(item)}
                            </td>
                          ))}
                          <td
                            className={`num-cell ${
                              result?.funding?.applied
                                ? result.funding.totalCost > 0
                                  ? 'down'
                                  : result.funding.totalCost < 0
                                    ? 'up'
                                    : ''
                                : ''
                            }`}
                          >
                            {result?.funding?.applied
                              ? fixedSigned(result.funding.totalCost, 2)
                              : '—'}
                          </td>
                          <td className="num-cell">{stats ? `${fixed(stats.maxDrawdown, 2)}%` : '--'}</td>
                          <td className="num-cell">
                            {score ? (
                              <MartingaleScoreBadge score={score} />
                            ) : (
                              '—'
                            )}
                          </td>
                          <td
                            className={
                              result?.status && result.status.position !== 'flat'
                                ? result.status.position
                                : ''
                            }
                          >
                            {result?.status ? POSITION_TEXT[result.status.position] : '--'}
                          </td>
                          <td className="summary-risk-note" title={stat.note}>
                            {stat.note ?? '—'}
                          </td>
                        </tr>
                      );
                    });
                  })}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          {grouped.map((group) => (
            <section className="summary-section" key={group.id}>
              <h3 className="summary-section-title">{group.label}</h3>
              <div className="summary-group">
                {group.cards.map((card) => (
                  <SummaryCardView key={card.key} card={card} />
                ))}
              </div>
            </section>
          ))}
      </div>

      <p className="disclaimer">
        共 {overviewRowCount} 条策略 / 口径 · 数据来自各策略页同一套回测接口，仅用于评估规则，不构成任何投资建议。
      </p>
    </div>
  );
}
