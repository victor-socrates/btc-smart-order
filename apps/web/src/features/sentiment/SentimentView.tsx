import { useMemo, useState } from 'react';
import { IndicatorBar } from '@/features/market/components/IndicatorBar';
import {
  ChartPanel,
  type ChartMarker,
  type ChartPriceLine,
} from '@/features/market/components/ChartPanel';
import type { ColorMode, Theme } from '@/features/market/lib/chartTheme';
import { fixed, fixedSigned } from '@/features/market/lib/format';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import type { Candle, Timeframe } from '@/types/market';
import type {
  ComboCandidate,
  ComboResult,
  ComboSegmentStats,
  PaperStats,
  SentimentStrategyId,
  SentimentTrade,
  SentimentVariant,
} from '@/types/sentiment';
import { EquityChart } from './components/EquityChart';
import { useLevels, useSentimentBacktest } from './hooks/useSentiment';

interface Props {
  candles: Candle[];
  dataVersion: number;
  timeframe: Timeframe;
  config: IndicatorConfig;
  onConfigChange: (config: IndicatorConfig) => void;
  theme: Theme;
  colorMode: ColorMode;
}

const BACKTEST_DAYS = 180;
const BAR_COUNT = 1000;
/** 主图最多画 6 条最强撑压线，完整清单在下方列表里 */
const MAX_CHART_LEVELS = 6;

const SIDE_LABEL = { long: '多', short: '空' } as const;
const REASON_LABEL = { tp: '止盈', sl: '止损', timeout: '超时' } as const;
const SOURCE_LABEL = {
  volume: '成交密集',
  swing: '摆动点',
  'value-area': '价值区',
} as const;

/** 情绪页的策略页签：S1–S4 加一个把四者投票合成的「综合」 */
type StrategyTab = SentimentStrategyId | 'COMBO';

const STRATEGY_ORDER: StrategyTab[] = ['S1', 'S2', 'S3', 'S4', 'COMBO'];
const STRATEGY_SHORT: Record<StrategyTab, string> = {
  S1: 'S1 撑压回归',
  S2: 'S2 撑压突破',
  S3: 'S3 资金费率',
  S4: 'S4 多空比',
  COMBO: '综合',
};
const STRATEGY_COLOR: Record<StrategyTab, string> = {
  S1: '#4a9eff',
  S2: '#f0a020',
  S3: '#a06bff',
  S4: '#26a380',
  COMBO: '#ded645',
};

/** 综合策略的规则说明：与后端 COMBO_RULES、投票有效期常量逐条对应 */
const COMBO_RULES = [
  '把 S1–S4 在同一根 15m K 线上各压成 -1 / 0 / +1 三态投票',
  'S1/S2：当根出现撑压回归或突破信号即为 ±1，不额外加 ADX 过滤，由组合规则自己决定方向',
  'S3：资金费率事件触发的方向在之后 32 根（8 小时）内保持有效',
  'S4：多空比事件触发的方向在之后 96 根（1 天）内保持有效',
  '候选规则：2/3/4-of-4 多数票、两组带权投票（S1×2、S3&S4×2）、6 组 AND 两两组合、6 组 OR 两两组合，共 17 种',
  '前 70% 数据用于挑选规则，后 30% 用于验证；训练段不足 30 笔的候选不参与排名',
];

const COMBO_EXITS = [
  '止损：入场收盘价 ∓ 1.5×ATR(14)',
  '止盈：入场收盘价 ± 3×ATR(14)',
  '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
  '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
];

const pad = (value: number) => String(value).padStart(2, '0');

function formatTime(ts: number): string {
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '--';
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function dayOf(ts: number | null): string {
  if (ts === null) return '--';
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '--';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 指标对比：每个口径一列，加过滤前/后并排，表格样式沿用成交明细那套 */
const COMPARE_ROWS: {
  label: string;
  value: (variant: SentimentVariant) => string;
  tone?: (variant: SentimentVariant) => 'up' | 'down' | '';
}[] = [
  { label: '成交笔数', value: (variant) => `${variant.stats.count}` },
  { label: '胜率', value: (variant) => `${fixed(variant.stats.winRate, 1)}%` },
  { label: '盈亏比', value: (variant) => fixed(variant.stats.profitFactor, 2) },
  {
    label: '累计盈亏',
    value: (variant) => fixedSigned(variant.stats.netPnl, 2),
    tone: (variant) => (variant.stats.netPnl >= 0 ? 'up' : 'down'),
  },
  {
    label: '每笔期望',
    value: (variant) => fixedSigned(variant.stats.expectancy, 2),
    tone: (variant) => (variant.stats.expectancy >= 0 ? 'up' : 'down'),
  },
  {
    label: '最大回撤',
    value: (variant) => `${fixed(variant.stats.maxDrawdown, 2)}%`,
  },
  { label: '最大连亏', value: (variant) => `${variant.stats.maxConsecutiveLosses}` },
  {
    label: '期末净值',
    value: (variant) => fixed(variant.balance, 2),
    tone: (variant) => (variant.balance >= 10_000 ? 'up' : 'down'),
  },
];

function VariantCompare({ variants }: { variants: SentimentVariant[] }) {
  return (
    <table className="trades-table">
      <thead>
        <tr>
          <th>指标</th>
          {variants.map((variant) => (
            <th key={variant.key}>
              {variant.label}
              <br />
              {variant.note}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {COMPARE_ROWS.map((row) => (
          <tr key={row.label}>
            <th scope="row">{row.label}</th>
            {variants.map((variant) => (
              <td key={variant.key} className={row.tone?.(variant) ?? ''}>
                {row.value(variant)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function StatsCards({
  stats,
  balance,
}: {
  stats: PaperStats;
  balance: number;
}) {
  const startBalance = 10_000;
  const totalPct = ((balance - startBalance) / startBalance) * 100;
  const items = [
    { label: '回测净值', value: fixed(balance, 2), hint: `初始 ${startBalance}` },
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
    { label: '成交笔数', value: `${stats.count}`, hint: '含未平仓' },
  ];

  return (
    <section className="stats-grid">
      {items.map((item) => (
        <div className="stat-card" key={item.label}>
          <span className="stat-card-label">{item.label}</span>
          <span className={`stat-card-value ${item.tone ?? ''}`}>{item.value}</span>
          <span className="stat-card-hint">{item.hint}</span>
        </div>
      ))}
    </section>
  );
}

function TradeRows({ trades }: { trades: SentimentTrade[] }) {
  return (
    <table className="trades-table">
      <thead>
        <tr>
          <th>开仓</th>
          <th>平仓</th>
          <th>方向</th>
          <th>入场</th>
          <th>出场</th>
          <th>盈亏</th>
          <th>原因</th>
          <th>持有</th>
          <th className="trade-basis">开仓依据</th>
        </tr>
      </thead>
      <tbody>
        {trades.map((trade) => (
          <tr key={trade.id}>
            <td>{formatTime(trade.entryTs)}</td>
            <td>{formatTime(trade.exitTs)}</td>
            <td>
              <span className={`side-badge ${trade.side}`}>
                {SIDE_LABEL[trade.side]}
              </span>
            </td>
            <td>{fixed(trade.entryPrice, 1)}</td>
            <td>{fixed(trade.exitPrice, 1)}</td>
            <td className={trade.pnl >= 0 ? 'up' : 'down'}>
              {fixedSigned(trade.pnl, 2)}
            </td>
            <td>{REASON_LABEL[trade.reason]}</td>
            <td>{trade.barsHeld}</td>
            <td className="trade-basis">{trade.entryNotes.join('；')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 训练段 / 验证段的成绩对照，列固定，行按指标排 */
function ComboCompare({
  train,
  validate,
}: {
  train: ComboSegmentStats;
  validate: ComboSegmentStats;
}) {
  const rows: {
    label: string;
    pick: (stats: ComboSegmentStats) => string;
    tone?: (stats: ComboSegmentStats) => 'up' | 'down' | '';
  }[] = [
    { label: '成交笔数', pick: (stats) => `${stats.trades}` },
    {
      label: '胜率',
      pick: (stats) => `${fixed(stats.winRate, 1)}%`,
    },
    { label: '盈亏比', pick: (stats) => fixed(stats.profitFactor, 2) },
    {
      label: '累计盈亏',
      pick: (stats) => fixedSigned(stats.netPnl, 2),
      tone: (stats) => (stats.netPnl >= 0 ? 'up' : 'down'),
    },
    {
      label: '期末净值',
      pick: (stats) => fixed(stats.balance, 2),
      tone: (stats) => (stats.balance >= 10_000 ? 'up' : 'down'),
    },
    { label: '最大回撤', pick: (stats) => `${fixed(stats.maxDrawdown, 2)}%` },
    {
      label: '区间',
      pick: (stats) =>
        stats.from === null
          ? '无成交'
          : `${dayOf(stats.from)} → ${dayOf(stats.to)}`,
    },
  ];

  return (
    <table className="trades-table">
      <thead>
        <tr>
          <th>指标</th>
          <th>训练段（前 70%，用于选规则）</th>
          <th>验证段（后 30%，用于判断）</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.label}>
            <td>{row.label}</td>
            <td className={row.tone?.(train) ?? ''}>{row.pick(train)}</td>
            <td className={row.tone?.(validate) ?? ''}>{row.pick(validate)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ComboPanel({
  combo,
  selected,
  onSelect,
}: {
  combo: ComboResult;
  selected: ComboCandidate | null;
  onSelect: (id: string) => void;
}) {
  return (
    <>
      <p className={`chart-hint ${combo.usable ? '' : 'down'}`}>
        {combo.usable ? '结论：' : '结论（无可用组合）：'}
        {combo.note}
        {combo.bestId
          ? ` 训练段排名第一的是 ${combo.candidates.find((item) => item.id === combo.bestId)?.label ?? combo.bestId}。`
          : ' 没有任何候选在训练段达到 30 笔。'}
      </p>

      <section className="panel-block">
        <h3>组合参数</h3>
        <p className="chart-hint">
          止损 {combo.params.stopAtr} ATR · 止盈 {combo.params.takeAtr} ATR · 超时{' '}
          {combo.params.maxBars} 根 15m；训练/验证切分{' '}
          {Math.round(combo.params.trainRatio * 100)}% /{' '}
          {Math.round((1 - combo.params.trainRatio) * 100)}%，最少 {combo.params.minTrades}{' '}
          笔才排名；S3 投票延续 {combo.params.s3VoteBars} 根（8 小时）、S4 延续{' '}
          {combo.params.s4VoteBars} 根（1 天）。
        </p>
        <p className="chart-hint">
          训练段 {dayOf(combo.segments.train.from)} → {dayOf(combo.segments.train.to)}（
          {combo.segments.train.bars} 根）· 验证段 {dayOf(combo.segments.validate.from)} →{' '}
          {dayOf(combo.segments.validate.to)}（{combo.segments.validate.bars} 根）
        </p>
        <p className="chart-hint">
          子信号发声占比：S1 {(combo.voteShare.s1 * 100).toFixed(1)}% · S2{' '}
          {(combo.voteShare.s2 * 100).toFixed(1)}% · S3{' '}
          {(combo.voteShare.s3 * 100).toFixed(1)}% · S4{' '}
          {(combo.voteShare.s4 * 100).toFixed(1)}%（占全部 15m K 线的比例）
        </p>
      </section>

      <section className="panel-block">
        <h3>
          候选规则对比 · 共 {combo.candidates.length} 种（点击行查看该候选的训练/验证成绩）
        </h3>
        <table className="trades-table">
          <thead>
            <tr>
              <th>规则</th>
              <th>训练笔数</th>
              <th>训练胜率</th>
              <th>训练盈亏</th>
              <th>验证笔数</th>
              <th>验证胜率</th>
              <th>验证盈亏</th>
              <th>备注</th>
            </tr>
          </thead>
          <tbody>
            {combo.candidates.map((candidate) => {
              const flag = !candidate.eligible
                ? '样本不足 30 笔，不参与排名'
                : candidate.overfitRisk
                  ? '过拟合风险高'
                  : '';
              return (
                <tr
                  key={candidate.id}
                  className={`combo-row ${selected?.id === candidate.id ? 'selected' : ''}`}
                  onClick={() => onSelect(candidate.id)}
                >
                  <td>{candidate.label}</td>
                  <td>{candidate.train.trades}</td>
                  <td>{fixed(candidate.train.winRate, 1)}%</td>
                  <td className={candidate.train.netPnl >= 0 ? 'up' : 'down'}>
                    {fixedSigned(candidate.train.netPnl, 2)}
                  </td>
                  <td>{candidate.validate.trades}</td>
                  <td>{fixed(candidate.validate.winRate, 1)}%</td>
                  <td className={candidate.validate.netPnl >= 0 ? 'up' : 'down'}>
                    {fixedSigned(candidate.validate.netPnl, 2)}
                  </td>
                  <td className={flag ? 'down' : ''}>{flag || '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      {selected ? (
        <section className="panel-block">
          <h3>
            当前候选 · {selected.label}
            {combo.bestId === selected.id ? '（训练段第一）' : ''}
          </h3>
          <p className="chart-hint">规则：{selected.rule}</p>
          <p className="chart-hint">用到子信号：{selected.signals.join('、')}</p>
          <ComboCompare train={selected.train} validate={selected.validate} />
        </section>
      ) : (
        <p className="empty-hint">没有可展示的候选规则。</p>
      )}
    </>
  );
}

export function SentimentView({  candles,
  dataVersion,
  timeframe,
  config,
  onConfigChange,
  theme,
  colorMode,
}: Props) {
  const levels = useLevels(timeframe, BAR_COUNT);
  const backtest = useSentimentBacktest(BACKTEST_DAYS);
  const [strategy, setStrategy] = useState<StrategyTab>('S1');
  const [variantKey, setVariantKey] = useState<string>('filtered');
  const [comboId, setComboId] = useState<string | null>(null);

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
      combo.candidates.find((candidate) => candidate.id === combo.bestId) ??
      combo.candidates[0] ??
      null
    : null;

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
    // 综合策略的组合结果没有单独的成交曲线，图上不画标记
    if (isCombo || !activeVariant || timeframe !== '15m') return undefined;
    return activeVariant.trades.map((trade) => ({
      id: trade.id,
      side: trade.side,
      entryTs: trade.entryTs,
      entryPrice: trade.entryPrice,
      exitTs: trade.exitTs,
      exitPrice: trade.exitPrice,
      pnl: trade.pnl,
      notes: trade.entryNotes,
      reason: trade.reason,
      pnlPct: trade.pnlPct,
    }));
  }, [activeVariant, isCombo, timeframe]);

  const recentTrades = activeVariant
    ? [...activeVariant.trades].reverse().slice(0, 30)
    : [];

  return (
    <div className="strategy-page">
      <header className="strategy-head">
        <div className="strategy-title">
          <h2>情绪</h2>
          <span className="strategy-tag">15m · 回测 {BACKTEST_DAYS} 天</span>
          <span className="strategy-tag">多空双向</span>
          {backtest.data ? (
            <span className="strategy-tag muted">
              {backtest.data.bars} 根 · {dayOf(backtest.data.from)} →{' '}
              {dayOf(backtest.data.to)} · {backtest.data.source}
            </span>
          ) : null}
        </div>
        <p className="strategy-desc">
          撑压线由当前周期 K 线的分价位成交量与摆动高低点实时计算；策略信号来自 15m
          历史 K 线、OKX 资金费率历史（约 97 天）、持仓量日线与多空账户比日线（各 180
          天）。爆仓量没有历史数据，不参与任何信号。
        </p>
        <div className="strategy-foot">
          <div className="rule-groups">
            <section className="rule-group">
              <span className="rule-group-title">开仓依据</span>
              <ul className="rule-list">
                {(isCombo ? COMBO_RULES : strategyResult?.rules ?? []).map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
              </ul>
            </section>
            <section className="rule-group">
              <span className="rule-group-title exit">平仓依据</span>
              <ul className="rule-list">
                {(isCombo ? COMBO_EXITS : strategyResult?.exits ?? []).map((rule) => (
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
                  setStrategy(id);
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
              对比表同时列出两套口径，净值曲线 / 成交明细 / 图标记跟随所选口径
            </span>
          </div>
        ) : null}
      </header>

      {backtest.isLoading ? (
        <div className="backtest-loading">
          正在拉取 {BACKTEST_DAYS} 天 15m 历史与 OKX 资金费率/持仓量/多空比，逐根回放撑压线，首次约
          15–40 秒（结果缓存 30 分钟）…
        </div>
      ) : null}
      {backtest.error ? (
        <div className="backtest-loading error">
          回测失败：{(backtest.error as Error)?.message ?? '未知错误'}
        </div>
      ) : null}
      {backtest.data?.degraded.length ? (
        <div className="backtest-loading error">
          以下接口本次抓取失败，对应策略结果为空：{backtest.data.degraded.join('、')}
        </div>
      ) : null}

      {isCombo ? (
        combo ? (
          <ComboPanel combo={combo} selected={selectedCombo} onSelect={setComboId} />
        ) : (
          <p className="empty-hint">综合策略结果尚未生成。</p>
        )
      ) : null}

      {strategyResult ? (
        <>
          <p className="strategy-desc">{strategyResult.description}</p>
          {strategyResult.coverage ? (
            <p className="chart-hint">
              数据覆盖：{dayOf(strategyResult.coverage.from)} →{' '}
              {dayOf(strategyResult.coverage.to)} · {strategyResult.coverage.points} 个
              {strategyResult.coverage.interval} 样本 · {strategyResult.coverage.note}
              ；覆盖不足 {BACKTEST_DAYS} 天的部分不参与该策略判断。
            </p>
          ) : null}

          <section className="panel-block">
            <h3>口径对比</h3>
            <VariantCompare variants={variants} />
          </section>

          {activeVariant ? (
            <>
              <StatsCards
                stats={activeVariant.stats}
                balance={activeVariant.balance}
              />

              <div className="equity-wrap">
                <span className="equity-title">
                  净值曲线 · {activeVariant.label}（{activeVariant.note}）
                </span>
                <EquityChart points={activeVariant.equity} />
              </div>

              <section className="panel-block">
                <h3>
                  成交明细 · {activeVariant.label}（最近 {recentTrades.length} 笔 / 共{' '}
                  {activeVariant.trades.length} 笔）
                </h3>
                {recentTrades.length ? (
                  <TradeRows trades={recentTrades} />
                ) : (
                  <p className="empty-hint">该区间没有成交。</p>
                )}
              </section>
            </>
          ) : null}
        </>
      ) : null}

      <section className="panel-block">
        <div className="strategy-title">
          <h3>智能撑压线</h3>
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

        <section className="strategy-chart-wrap">
          <div className="strategy-chart">
            <ChartPanel
              candles={candles}
              config={config}
              theme={theme}
              colorMode={colorMode}
              timeframe={timeframe}
              dataVersion={dataVersion}
              markers={markers}
              markerColor={STRATEGY_COLOR[strategy]}
              priceLines={priceLines}
            />
          </div>
          <p className="chart-hint">
            虚线 = 智能撑压线（绿=支撑 / 红=压力），线越粗越强，右端标注强度分；实心三角 =
            开仓（绿=开多 / 红=开空），空心方块 = 平仓（绿=平多 / 红=平空），鼠标移到标记上可看开仓依据与平仓原因。
            {timeframe === '15m'
              ? ''
              : ' 成交标记对应 15 分钟回测，切回 15分 周期即可看到。'}
          </p>
          <IndicatorBar config={config} onChange={onConfigChange} />
        </section>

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

      <p className="disclaimer">
        回测使用交易所历史 15m K 线逐根回放，撑压线只使用当根之前的数据计算（刷新间隔
        2 小时、放量时立即重算），按收盘价成交、双边手续费 0.05%、单笔风险 0.5%，不含滑点与资金费率。
        S1/S2 用「成交量放大」作为可回溯的确认条件；S3/S4 用 OKX 公开的资金费率历史、持仓量日线与多空账户比日线，全部只用已结算数据。
        爆仓量没有历史数据，因此不参与任何信号。结果仅用于评估规则，不构成任何投资建议。
      </p>
    </div>
  );
}
