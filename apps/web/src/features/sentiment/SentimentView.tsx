import { useMemo, useState } from 'react';
import { usePreferences } from '@/stores/preferences';
import {
  ArrowUpDown,
  ChevronDown,
  Clock,
  Database,
  Gauge,
  Info,
  LoaderCircle,
  LogIn,
  LogOut,
  SlidersHorizontal,
  Target,
  TriangleAlert,
  Trophy,
} from 'lucide-react';
import { StickyTable } from '@/components/StickyTable';
import { Tooltip } from '@/components/Tooltip';
import { IndicatorBar } from '@/features/market/components/IndicatorBar';
import {
  ChartPanel,
  type ChartMarker,
  type ChartPriceLine,
} from '@/features/market/components/ChartPanel';
import { useChartHistory } from '@/features/market/hooks/useChartHistory';
import { useTradeFocus } from '@/features/market/hooks/useTradeFocus';
import { DailyEquityChart } from '@/features/backtest/DailyEquityChart';
import { buildChartMarkers } from '@/features/backtest/markers';
import type { ColorMode, Theme } from '@/features/market/lib/chartTheme';
import { fixed, fixedSigned, openInterval } from '@/features/market/lib/format';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import {
  ExitModeControl,
  PAYOFF_RATIO_TIP,
  PNL_YEARS,
  REGIME_LABEL,
  StatsCards,
  WIN_RATE_TIP,
  StatusPanel,
  TradeSectionTitle,
  TradeTable,
  computeYearlyPnl,
  dayOf,
  formatYearAnnualized,
  formatYearPnl,
  yearAnnualizedMethodText,
  yearAnnualizedMethodTipProps,
  yearPnlMethodText,
  yearPnlMethodTipProps,
} from '@/features/backtest/ui';
import type { Candle, Timeframe } from '@/types/market';
import type { ExitMode, SimResult } from '@/types/backtest';
import type {
  ComboCandidate,
  ComboResult,
  SentimentStrategyTab,
  SentimentVariant,
} from '@/types/sentiment';
import { useLevels, useSentimentBacktest } from './hooks/useSentiment';

interface Props {
  candles: Candle[];
  dataVersion: number;
  timeframe: Timeframe;
  config: IndicatorConfig;
  onConfigChange: (config: IndicatorConfig) => void;
  theme: Theme;
  colorMode: ColorMode;
  /** 当前情绪子策略提到 MarketView，供顶部「指标说明」按当前策略展示 */
  strategy: SentimentStrategyTab;
  onStrategyChange: (strategy: SentimentStrategyTab) => void;
}

const BAR_COUNT = 1000;
/** 主图最多画 6 条最强撑压线，完整清单在下方列表里 */
const MAX_CHART_LEVELS = 6;

const SOURCE_LABEL = {
  volume: '成交密集',
  swing: '摆动点',
  'value-area': '价值区',
} as const;

const STRATEGY_ORDER: SentimentStrategyTab[] = ['S1', 'S2', 'S3', 'S4', 'COMBO'];
const STRATEGY_SHORT: Record<SentimentStrategyTab, string> = {
  S1: 'S1 撑压回归',
  S2: 'S2 撑压突破',
  S3: 'S3 资金费率',
  S4: 'S4 多空比',
  COMBO: '综合',
};
const STRATEGY_COLOR: Record<SentimentStrategyTab, string> = {
  S1: '#4a9eff',
  S2: '#f0a020',
  S3: '#a06bff',
  S4: '#26a380',
  COMBO: '#ded645',
};
/** 综合策略本身不再额外加闸门：S1/S3/S4 只在震荡市发声、S2 只在趋势市发声 */
const STRATEGY_REGIME: Record<SentimentStrategyTab, 'range' | 'trend' | 'both'> = {
  S1: 'range',
  S2: 'trend',
  S3: 'range',
  S4: 'range',
  COMBO: 'both',
};

/** 综合策略的规则说明：与后端 COMBO_RULES、投票有效期常量逐条对应 */
const COMBO_RULES = [
  '把 S1–S4 在同一根 15m K 线上各压成 -1 / 0 / +1 三态投票',
  'S1/S2：当根出现撑压回归或突破信号即为 ±1，不额外加 ADX 过滤，由组合规则自己决定方向',
  'S3：资金费率事件触发的方向在之后 32 根（8 小时）内保持有效',
  'S4：多空比事件触发的方向在之后 96 根（1 天）内保持有效',
  '候选规则：2/3/4-of-4 多数票、两组带权投票（S1×2、S3&S4×2）、6 组 AND 两两组合、6 组 OR 两两组合，共 17 种',
  '综合策略本身不再额外加市况闸门：S1/S3/S4 只在震荡市发声、S2 只在趋势市发声，组合投票天然继承了子信号的闸门',
  '全周期单段连续回测（不做训练/验证切分），每笔只用当时及之前已收盘的数据；不足 30 笔的候选不参与排名',
];

const FIXED_SIZING_RULE =
  '本金与杠杆：固定本金 100,000 USDT，每笔开仓名义固定 10,000 USDT，1 倍杠杆（不加杠杆倍数）；不按盈亏复利，仓位不随账户盈亏放大或缩小';
const FIXED_FEE_RULE =
  '手续费：开仓、平仓各按 10,000 USDT 名义 × 0.05% = 5 USDT 收取，单笔往返合计 10 USDT；反手时平旧仓与开新仓分别计费';
const FIXED_PNL_RULE =
  '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费 10 USDT；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另计浮动';

const COMBO_ATR_EXITS = [
  '止损：入场收盘价 ∓ 1.5×ATR(14)',
  '止盈：入场收盘价 ± 3×ATR(14)',
  '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
  '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
  '每笔开仓名义固定 10,000 USDT，BTC 数量 = 10,000 USDT ÷ 开仓价',
  FIXED_SIZING_RULE,
  FIXED_FEE_RULE,
  FIXED_PNL_RULE,
];

const COMBO_REVERSE_EXITS = [
  '没有止损、没有止盈、没有超时',
  '反向信号即当根收盘价平旧仓并立刻反向开仓，手续费按「平 + 开」两笔各收一次',
  '资金费：仅反手模式按 OKX 8 小时结算点逐期扣减（多头付正费率、空头收正费率），每期 = 10,000 USDT 名义 × 当期费率；覆盖不到的结算点按 0 未计并标注',
  '每笔开仓名义固定 10,000 USDT，BTC 数量 = 10,000 USDT ÷ 开仓价',
  FIXED_SIZING_RULE,
  FIXED_FEE_RULE,
  '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费 10 USDT − 资金费；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另计浮动',
  '数据末尾未平仓位按最后收盘价计浮动，不计入已平仓统计',
];

function StatsTable({
  rows,
  columns,
}: {
  rows: {
    label: string;
    tip?: string;
    values: { key: string; value: string; tone?: 'up' | 'down' }[];
  }[];
  columns: { key: string; title: string; note?: string }[];
}) {
  return (
    <StickyTable
      className="sentiment-variant-table"
      colWidths={[150, ...columns.map(() => 400)]}
      head={
        <tr>
          <th>指标</th>
          {columns.map((column) => (
            <th key={column.key} className="num-head">
              {column.title}
              {column.note ? (
                <>
                  <br />
                  {column.note}
                </>
              ) : null}
            </th>
          ))}
        </tr>
      }
    >
      {rows.map((row) => (
        <tr key={row.label}>
          <th scope="row">
            {row.tip ? (
              <span className="th-tip-label">
                {row.label}
                <Tooltip title={row.label} content={row.tip} focusable>
                  <Info
                    className="ui-icon th-tip-icon"
                    size={11}
                    aria-label={`${row.label}说明`}
                  />
                </Tooltip>
              </span>
            ) : (
              row.label
            )}
          </th>
          {row.values.map((item) => (
            <td key={item.key} className={`num-cell ${item.tone ?? ''}`}>
              {item.value}
            </td>
          ))}
        </tr>
      ))}
    </StickyTable>
  );
}

/** 口径对比：S1/S2 并排「加过滤前 / 加过滤后」，跟随当前离场口径 */
function VariantCompare({
  variants,
  mode,
  from,
  to,
}: {
  variants: SentimentVariant[];
  mode: ExitMode;
  from: number | null;
  to: number | null;
}) {
  const rows = [
    {
      label: '成交笔数',
      values: variants.map((variant) => ({
        key: variant.key,
        value: `${variant.modes[mode].stats.count}`,
      })),
    },
    {
      label: '胜率',
      tip: WIN_RATE_TIP,
      values: variants.map((variant) => ({
        key: variant.key,
        value: `${fixed(variant.modes[mode].stats.winRate, 1)}%`,
      })),
    },
    {
      label: '盈亏比',
      tip: PAYOFF_RATIO_TIP,
      values: variants.map((variant) => ({
        key: variant.key,
        value: fixed(variant.modes[mode].stats.profitFactor, 2),
      })),
    },
    ...([2025, 2026] as const).map((year) => ({
      label: `${year} 年盈亏`,
      tip: yearPnlMethodText(year),
      values: variants.map((variant) => {
        const item = computeYearlyPnl(
          variant.modes[mode],
          from,
          to,
        ).find((entry) => entry.year === year);
        const pnl = item?.pnl ?? null;
        return {
          key: variant.key,
          value: item ? formatYearPnl(item) : '--',
          tone:
            pnl === null
              ? undefined
              : ((pnl >= 0 ? 'up' : 'down') as 'up' | 'down'),
        };
      }),
    })),
    {
      label: '累计盈亏',
      values: variants.map((variant) => ({
        key: variant.key,
        value: fixedSigned(variant.modes[mode].stats.netPnl, 2),
        tone: (variant.modes[mode].stats.netPnl >= 0 ? 'up' : 'down') as 'up' | 'down',
      })),
    },
    ...PNL_YEARS.map((year) => ({
      label: `${year} 年化收益率`,
      tip: yearAnnualizedMethodText(year, from, to),
      values: variants.map((variant) => {
        const item = computeYearlyPnl(
          variant.modes[mode],
          from,
          to,
        ).find((entry) => entry.year === year);
        const pct = item?.annualizedPct ?? null;
        return {
          key: variant.key,
          value: item ? formatYearAnnualized(item) : '--',
          tone:
            pct === null
              ? undefined
              : ((pct >= 0 ? 'up' : 'down') as 'up' | 'down'),
        };
      }),
    })),
    {
      label: '每笔期望',
      values: variants.map((variant) => ({
        key: variant.key,
        value: fixedSigned(variant.modes[mode].stats.expectancy, 2),
        tone: (variant.modes[mode].stats.expectancy >= 0 ? 'up' : 'down') as 'up' | 'down',
      })),
    },
    {
      label: '最大回撤',
      values: variants.map((variant) => ({
        key: variant.key,
        value: `${fixed(variant.modes[mode].stats.maxDrawdown, 2)}%`,
      })),
    },
    {
      label: '最大连亏',
      values: variants.map((variant) => ({
        key: variant.key,
        value: `${variant.modes[mode].stats.maxConsecutiveLosses}`,
      })),
    },
    {
      label: '累计资金费',
      tip: '仅反手模式按 8 小时结算点逐期扣资金费（正 = 净支付，负 = 净收取）；费率历史从 2025-01-01 起（OKX 近期 + Binance 早期补齐），仍覆盖不到的结算点按 0 未计',
      values: variants.map((variant) => ({
        key: variant.key,
        value: variant.modes[mode].funding?.applied
          ? fixedSigned(variant.modes[mode].funding.totalCost, 2)
          : '—',
      })),
    },
    {
      label: '平均开仓间隔',
      values: variants.map((variant) => ({
        key: variant.key,
        value: openInterval(from, to, variant.modes[mode].stats.count).value,
      })),
    },
  ];

  return (
    <StatsTable
      rows={rows}
      columns={variants.map((variant) => ({
        key: variant.key,
        title: variant.label,
        note: variant.note,
      }))}
    />
  );
}

function ComboPanel({
  combo,
  mode,
  selected,
  onSelect,
  from,
  to,
}: {
  combo: ComboResult;
  mode: ExitMode;
  selected: ComboCandidate | null;
  onSelect: (id: string) => void;
  from: number;
  to: number;
}) {
  const bestId = combo.best[mode];
  return (
    <>
      <p className={`chart-hint ${combo.usable[mode] ? '' : 'down'}`}>
        {combo.usable[mode] ? '结论：' : '结论（无可用组合）：'}
        {combo.note[mode]}
        {bestId
          ? ` 当前口径（${mode === 'atr' ? 'ATR 止损止盈' : '反手'}）排名第一的是 ${
              combo.candidates.find((item) => item.id === bestId)?.label ?? bestId
            }。`
          : ` 没有任何候选达到 ${combo.params.minTrades} 笔。`}
      </p>

      <section className="panel-block">
        <h3>
          <SlidersHorizontal className="ui-icon" size={14} />
          组合参数
        </h3>
        <p className="chart-hint">
          ATR 口径：止损 {combo.params.stopAtr} ATR · 止盈 {combo.params.takeAtr} ATR ·
          超时 {combo.params.maxBars} 根 15m；反手口径：无止损止盈，反向信号即反手。
          全周期单段回测（不切训练/验证），最少 {combo.params.minTrades} 笔才参与排名；
          S3 投票延续 {combo.params.s3VoteBars} 根（8 小时）、S4 延续{' '}
          {combo.params.s4VoteBars} 根（1 天）。
        </p>
        <p className="chart-hint">
          回测区间 {dayOf(from)} → {dayOf(to)}（{combo.window.bars} 根 15m，连续单段，
          每笔只用当时及之前已收盘的数据）
        </p>
        <p className="chart-hint">
          子信号发声占比：S1 {(combo.voteShare.s1 * 100).toFixed(1)}% · S2{' '}
          {(combo.voteShare.s2 * 100).toFixed(1)}% · S3{' '}
          {(combo.voteShare.s3 * 100).toFixed(1)}% · S4{' '}
          {(combo.voteShare.s4 * 100).toFixed(1)}%（占全部 15m K 线的比例，已剔除市况闸门挡掉的信号）
        </p>
      </section>

      <section className="panel-block">
        <h3>
          <Trophy className="ui-icon" size={14} />
          候选规则对比 · 共 {combo.candidates.length} 种（当前口径：
          {mode === 'atr' ? 'ATR 止损止盈' : '反手模式'}，点击行查看该候选的全周期成绩）
        </h3>
        <StickyTable
          className="sentiment-combo-table"
          colWidths={[160, 56, 68, 78, 110, 110, 94, 118, 118, 72, 86, 348]}
          head={
            <tr>
              <th>规则</th>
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
                    <Info
                      className="ui-icon th-tip-icon"
                      size={11}
                      aria-label="盈亏比说明"
                    />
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
              <th className="num-head">盈亏</th>
              {PNL_YEARS.map((year) => (
                <th className="num-head" key={year}>
                  <span className="th-tip-label">
                    {year} 年化收益率
                    <Tooltip
                      {...yearAnnualizedMethodTipProps(year, from, to)}
                      focusable
                    >
                      <Info
                        className="ui-icon th-tip-icon"
                        size={11}
                        aria-label={`${year} 年化收益率说明`}
                      />
                    </Tooltip>
                  </span>
                </th>
              ))}
              <th className="num-head">资金费</th>
              <th className="num-head">最大回撤</th>
              <th>备注</th>
            </tr>
          }
        >
          {combo.candidates.map((candidate) => {
            const result = candidate.modes[mode];
            const yearlyPnl = computeYearlyPnl(result, from, to);
            const flag =
              result.stats.count < combo.params.minTrades
                ? `样本不足 ${combo.params.minTrades} 笔，不参与排名`
                : result.stats.netPnl <= 0
                  ? '全周期亏损'
                  : '';
            return (
              <tr
                key={candidate.id}
                className={`combo-row ${selected?.id === candidate.id ? 'selected' : ''}`}
                onClick={() => onSelect(candidate.id)}
              >
                <td>{candidate.label}</td>
                <td className="num-cell">{result.stats.count}</td>
                <td className="num-cell">{fixed(result.stats.winRate, 1)}%</td>
                <td className="num-cell">{fixed(result.stats.profitFactor, 2)}</td>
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
                <td className={`num-cell ${result.stats.netPnl >= 0 ? 'up' : 'down'}`}>
                  {fixedSigned(result.stats.netPnl, 2)}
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
                    result.funding?.applied
                      ? result.funding.totalCost > 0
                        ? 'down'
                        : result.funding.totalCost < 0
                          ? 'up'
                          : ''
                      : ''
                  }`}
                >
                  {result.funding?.applied
                    ? fixedSigned(result.funding.totalCost, 2)
                    : '—'}
                </td>
                <td className="num-cell">{fixed(result.stats.maxDrawdown, 2)}%</td>
                <td className={flag ? 'down' : ''}>{flag || '—'}</td>
              </tr>
            );
          })}
        </StickyTable>
      </section>

      {selected ? (
        <section className="panel-block">
          <h3>
            <Target className="ui-icon" size={14} />
            当前候选 · {selected.label}
            {bestId === selected.id ? '（当前口径第一）' : ''}
          </h3>
          <p className="chart-hint">规则：{selected.rule}</p>
          <p className="chart-hint">用到子信号：{selected.signals.join('、')}</p>
        </section>
      ) : (
        <p className="empty-hint">没有可展示的候选规则。</p>
      )}
    </>
  );
}

export function SentimentView({
  candles,
  dataVersion,
  timeframe,
  config,
  onConfigChange,
  theme,
  colorMode,
  strategy,
  onStrategyChange,
}: Props) {
  const levels = useLevels(timeframe, BAR_COUNT);
  const backtest = useSentimentBacktest();
  const days = backtest.data?.days ?? null;
  const [variantKey, setVariantKey] = useState<string>('filtered');
  const [comboId, setComboId] = useState<string | null>(null);
  const mode = usePreferences((state) => state.exitMode);
  const setMode = usePreferences((state) => state.setExitMode);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const isCombo = strategy === 'COMBO';
  const analysis = levels.data?.analysis ?? null;
  const strategyResult = isCombo ? null : backtest.data?.strategies[strategy] ?? null;
  const combo = backtest.data?.combo ?? null;
  const variants = strategyResult?.variants ?? [];
  const activeVariant =
    variants.find((variant) => variant.key === variantKey) ??
    variants[variants.length - 1] ??
    null;
  const selectedCombo = combo
    ? combo.candidates.find((candidate) => candidate.id === comboId) ??
      combo.candidates.find((candidate) => candidate.id === combo.best[mode]) ??
      combo.candidates[0] ??
      null
    : null;

  // 当前口径的结果：S1–S4 取所选变体，综合取所选候选
  const activeMode: SimResult | null = isCombo
    ? selectedCombo?.modes[mode] ?? null
    : activeVariant?.modes[mode] ?? null;

  const history = useChartHistory({
    candles,
    dataVersion,
    timeframe,
    resetKey: `sentiment-${strategy}`,
    targetTs: backtest.data?.from ?? null,
  });
  const tradeFocus = useTradeFocus(
    history.ensureTimestamp,
    `sentiment-${strategy}-${mode}-${isCombo ? comboId ?? '' : variantKey}`,
  );

  const priceLines = useMemo<ChartPriceLine[]>(
    () =>
      (analysis?.levels ?? [])
        .slice(0, MAX_CHART_LEVELS)
        .map((level) => ({
          price: level.price,
          kind: level.kind,
          label: fixed(level.price, 1),
          strength: level.strength,
        })),
    [analysis],
  );

  const markers = useMemo<ChartMarker[] | undefined>(() => {
    if (!activeMode) return undefined;
    return buildChartMarkers(
      activeMode.trades,
      activeMode.floating,
      activeMode.status?.barTs ?? backtest.data?.barTs ?? null,
    );
  }, [activeMode, backtest.data?.barTs]);

  // 成交明细按时间正序展示（最新一行在最后），与当前状态、K 线最新标记对齐
  const trades = activeMode ? activeMode.trades : [];
  const regime = strategyResult?.regime ?? STRATEGY_REGIME[strategy];
  const exits = isCombo
    ? mode === 'atr'
      ? COMBO_ATR_EXITS
      : COMBO_REVERSE_EXITS
    : mode === 'atr'
      ? strategyResult?.exits ?? []
      : strategyResult?.exitsReverse ?? [];

  return (
    <div className="strategy-page">
      <header className={`strategy-head${detailsOpen ? '' : ' stuck'}`}>
        <div className="strategy-title">
          <h2>
            <Gauge className="ui-icon" size={16} />
            情绪 · {STRATEGY_SHORT[strategy]}
          </h2>
          <div className="strategy-actions">
            <ExitModeControl
              value={mode}
              onChange={setMode}
              modes={
                backtest.data?.modes ?? {
                  atr: { label: 'ATR 止损止盈', note: 'ATR 止损 + ATR 止盈 + 超时' },
                  reverse: { label: '反手模式', note: '无止损止盈，反向信号即反手' },
                }
              }
            />
            <button
              type="button"
              className={`strategy-collapse-btn ${detailsOpen ? '' : 'collapsed'}`}
              aria-label={detailsOpen ? '收起策略详情' : '展开策略详情'}
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              <ChevronDown className="ui-icon" size={14} />
            </button>
          </div>
        </div>
        {detailsOpen ? (
          <div className="strategy-tags">
            <span className="strategy-tag">
              <Clock className="ui-icon" size={11} />
              15m · 回测 2025-01-01 起{days ? ` ${days} 天` : ''}
            </span>
            <span className="strategy-tag">
              <ArrowUpDown className="ui-icon" size={11} />
              多空双向
            </span>
            <span className={`strategy-tag regime-${regime}`}>
              <Gauge className="ui-icon" size={11} />
              适用市况：{REGIME_LABEL[regime]}
              {isCombo ? '（子信号各自设闸门）' : ''}
            </span>
            {backtest.data ? (
              <span className="strategy-tag muted">
                <Database className="ui-icon" size={11} />
                {backtest.data.bars} 根 · {dayOf(backtest.data.from)} →{' '}
                {dayOf(backtest.data.to)} · {backtest.data.source}
              </span>
            ) : null}
          </div>
        ) : null}
        {detailsOpen ? (
          <>
            <p className="strategy-desc">
              撑压线由当前周期 K 线的分价位成交量与摆动高低点实时计算；策略信号来自 15m
              历史 K 线、补齐后的资金费率历史（2025-01-01 起：Binance 补齐早期 + OKX
              近期）、持仓量日线与多空账户比日线（各 180 天）。爆仓量没有历史数据，不参与任何信号。
            </p>
            <div className="strategy-foot">
              <div className="rule-groups">
                <section className="rule-group">
                  <span className="rule-group-title">
                    <LogIn className="ui-icon" size={11} />
                    开仓依据
                  </span>
                  <ul className="rule-list">
                    {(isCombo ? COMBO_RULES : strategyResult?.rules ?? []).map((rule) => (
                      <li key={rule}>{rule}</li>
                    ))}
                  </ul>
                </section>
                <section className="rule-group">
                  <span className="rule-group-title exit">
                    <LogOut className="ui-icon" size={11} />
                    平仓依据
                  </span>
                  <ul className="rule-list">
                    {exits.map((rule) => (
                      <li key={rule}>{rule}</li>
                    ))}
                  </ul>
                </section>
              </div>
              <div className="switch" role="group" aria-label="情绪策略">
                {STRATEGY_ORDER.map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={strategy === id ? 'active' : ''}
                    onClick={() => {
                      onStrategyChange(id);
                      if (id !== 'COMBO') {
                        setVariantKey(id === 'S1' || id === 'S2' ? 'filtered' : 'single');
                      }
                    }}
                  >
                    {STRATEGY_SHORT[id]}
                  </button>
                ))}
              </div>
            </div>
            {!isCombo && variants.length > 1 ? (
              <div className="strategy-foot">
                <div className="switch" role="group" aria-label="口径">
                  {variants.map((variant) => (
                    <button
                      key={variant.key}
                      type="button"
                      className={activeVariant?.key === variant.key ? 'active' : ''}
                      onClick={() => setVariantKey(variant.key)}
                    >
                      {variant.label}
                    </button>
                  ))}
                </div>
                <span className="strategy-tag muted">
                  对比表同时列出两套口径，统计卡 / 盈亏净值曲线 / 成交明细 / 图标记跟随所选口径
                </span>
              </div>
            ) : null}
          </>
        ) : null}
      </header>

      {backtest.isLoading ? (
        <div className="backtest-loading">
          <LoaderCircle className="ui-icon animate-spin" size={14} />
          <span>
            正在拉取 2025-01-01 至今的 15m 已收盘历史与资金费率/持仓量/多空比，逐根回放撑压线，首次约
            15–40 秒；之后每根新 K 线收盘自动重算…
          </span>
        </div>
      ) : null}
      {backtest.error ? (
        <div className="backtest-loading error">
          <TriangleAlert className="ui-icon" size={14} />
          <span>回测失败：{(backtest.error as Error)?.message ?? '未知错误'}</span>
        </div>
      ) : null}
      {backtest.data?.degraded.length ? (
        <div className="backtest-loading error">
          <TriangleAlert className="ui-icon" size={14} />
          <span>以下接口本次抓取失败，对应策略结果为空：{backtest.data.degraded.join('、')}</span>
        </div>
      ) : null}

      {isCombo && combo ? (
        <ComboPanel
          combo={combo}
          mode={mode}
          selected={selectedCombo}
          onSelect={setComboId}
          from={backtest.data?.from ?? 0}
          to={backtest.data?.to ?? 0}
        />
      ) : null}

      {strategyResult ? (
        <>
          <p className="strategy-desc">{strategyResult.description}</p>
          {strategyResult.coverage ? (
            <p className="chart-hint">
              数据覆盖：{dayOf(strategyResult.coverage.from)} →{' '}
              {dayOf(strategyResult.coverage.to)} · {strategyResult.coverage.points} 个
              {strategyResult.coverage.interval} 样本 · {strategyResult.coverage.note}
              ；覆盖不足 {days ?? '整个回测窗口'} 天的部分不参与该策略判断。
            </p>
          ) : null}

          {variants.length > 1 ? (
            <section className="panel-block">
              <h3>
                口径对比（当前离场口径：{mode === 'atr' ? 'ATR 止损止盈' : '反手模式'}）
              </h3>
              <VariantCompare
                variants={variants}
                mode={mode}
                from={backtest.data?.from ?? null}
                to={backtest.data?.to ?? null}
              />
            </section>
          ) : null}
        </>
      ) : null}

      {activeMode ? (
        <>
          <StatusPanel
            status={activeMode.status}
            refreshing={backtest.isFetching}
            modeLabel={activeMode.label}
          />

          <StatsCards
            result={activeMode}
            from={backtest.data?.from ?? null}
            to={backtest.data?.to ?? null}
          />

          <section className="strategy-chart-wrap" ref={tradeFocus.chartSectionRef}>
            <div className="strategy-chart">
              <ChartPanel
                candles={history.candles}
                config={config}
                theme={theme}
                colorMode={colorMode}
                timeframe={timeframe}
                dataVersion={history.dataVersion}
                markers={markers}
                markerColor={STRATEGY_COLOR[strategy]}
                priceLines={priceLines}
                equity={activeMode.equity}
                onLoadOlder={history.loadOlder}
                loadingOlder={history.loadingOlder}
                hasOlder={history.hasOlder}
                focusRequest={tradeFocus.focusRequest}
              />
            </div>
            <p className="chart-hint">
              虚线 = 智能撑压线（绿=支撑 / 红=压力），线越粗越强，右端标注强度分。
            </p>
            <IndicatorBar
              config={config}
              onChange={onConfigChange}
              timeframe={timeframe}
            />
          </section>

          <section className="panel-block">
            <h3>
              智能撑压线
            </h3>
            <div className="strategy-title">
              <span className="strategy-tag">
                {timeframe} · {analysis?.bars ?? 0} 根 · 分价位成交量 + 摆动高低点
              </span>
              {analysis ? (
                <span className="strategy-tag muted">
                  POC {fixed(analysis.pointOfControl, 1)} · 价值区{' '}
                  {fixed(analysis.valueAreaLow, 1)} – {fixed(analysis.valueAreaHigh, 1)}
                </span>
              ) : null}
            </div>
            {levels.isLoading ? <p className="empty-hint">正在计算撑压线…</p> : null}
            {levels.error ? (
              <p className="empty-hint">
                撑压线请求失败：{(levels.error as Error)?.message ?? '未知错误'}
              </p>
            ) : null}
            <div className="level-list">
              {(analysis?.levels ?? []).map((level) => (
                <div className="level-row" key={`${level.kind}-${level.price}`}>
                  <span className={`level-kind ${level.kind}`}>
                    {level.kind === 'support' ? '支撑' : '压力'}
                  </span>
                  <b className="level-price">{fixed(level.price, 1)}</b>
                  <span className="level-dist">{fixedSigned(level.distancePct, 2)}%</span>
                  <span className="level-bar">
                    <i style={{ width: `${level.strength}%` }} />
                  </span>
                  <span className="level-score">{level.strength}</span>
                  <span className="level-meta">
                    成交占比 {fixed(level.volumeShare, 2)}% · 触碰 {level.touches} 次 ·{' '}
                    {level.sources
                      .map((source) => SOURCE_LABEL[source] ?? source)
                      .join(' / ')}
                  </span>
                </div>
              ))}
            </div>
            {!levels.isLoading && !levels.error && analysis?.levels.length === 0 ? (
              <p className="empty-hint">当前窗口没有达到强度阈值的撑压线。</p>
            ) : null}
          </section>

          <section className="panel-block">
            <h3>按日盈亏净值走势 · {activeMode.label}</h3>
            <DailyEquityChart points={activeMode.equity} />
          </section>

          <section className="panel-block">
            <TradeSectionTitle
              label={activeMode.label}
              count={trades.length}
              note={backtest.data?.regimeNote}
            />
            {trades.length || activeMode.floating ? (
              <TradeTable
                trades={trades}
                floating={activeMode.floating}
                lastBarTs={activeMode.status?.barTs ?? backtest.data?.barTs ?? null}
                fundingApplied={activeMode.funding?.applied ?? false}
                onTradeClick={tradeFocus.focusTrade}
                selectedTradeId={tradeFocus.selectedTradeId}
              />
            ) : (
              <p className="empty-hint">该区间没有成交。</p>
            )}
          </section>
        </>
      ) : null}

      <ul className="disclaimer disclaimer-list">
        <li>
          回测使用交易所历史 15m 已收盘 K 线逐根回放，撑压线只使用当根之前的数据计算（刷新间隔 2 小时、放量时立即重算），按收盘价成交
        </li>
        <li>
          固定本金 100,000 USDT，每笔开仓名义固定 10,000 USDT（1 倍杠杆，不加杠杆倍数，不按盈亏复利），单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费
        </li>
        <li>
          开仓、平仓各按 10,000 USDT 名义 × 0.05% = 5 USDT 收取（双边共 10 USDT，反手按平仓 + 开仓两笔分别计费）
        </li>
        <li>
          盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另标浮动，不含滑点；反手模式按 8 小时结算点逐期扣资金费（多头付正费率、空头收正费率），费率历史从 2025-01-01 起（OKX 近期 + Binance U 本位 BTCUSDT 永续补齐早期），仍覆盖不到的结算点没有编造费率、按 0 未计并逐笔标注；ATR 口径不计资金费
        </li>
        <li>
          S1/S2 用「成交量放大」作为可回溯的确认条件；S3/S4 用公开的资金费率历史（Binance 补齐 2025-01-01 起 + OKX 近期）、持仓量日线与多空账户比日线，全部只用已结算数据
        </li>
        <li>爆仓量没有历史数据，因此不参与任何信号。</li>
        {backtest.data ? <li>{backtest.data.regimeOverfitNote}。</li> : null}
        <li>结果仅用于评估规则，不构成任何投资建议。</li>
      </ul>
    </div>
  );
}
