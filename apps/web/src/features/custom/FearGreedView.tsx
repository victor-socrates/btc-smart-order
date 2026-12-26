import { useState } from 'react';
import { usePreferences } from '@/stores/preferences';
import {
  ArrowUpDown,
  ChevronDown,
  Clock,
  Database,
  Gauge,
  Info,
  Layers,
  LoaderCircle,
  LogIn,
  LogOut,
  Sparkles,
  TriangleAlert,
} from 'lucide-react';
import { StickyTable } from '@/components/StickyTable';
import { Tooltip } from '@/components/Tooltip';
import { IndicatorBar } from '@/features/market/components/IndicatorBar';
import { ChartPanel, type ChartMarker } from '@/features/market/components/ChartPanel';
import { useChartHistory } from '@/features/market/hooks/useChartHistory';
import { useTradeFocus } from '@/features/market/hooks/useTradeFocus';
import { DailyEquityChart } from '@/features/backtest/DailyEquityChart';
import { buildChartMarkers } from '@/features/backtest/markers';
import type { ColorMode, Theme } from '@/features/market/lib/chartTheme';
import { fixed, fixedSigned, openInterval } from '@/features/market/lib/format';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import { VIEW_TABS, type TechItem } from '@/features/market/lib/views';
import { TECH_DOCS, techTimingSection, techUsage } from '@/features/signals/techInfo';
import { TechChipContent } from '@/features/signals/TechChipContent';
import {
  ExitModeControl,
  PAYOFF_RATIO_TIP,
  PNL_YEARS,
  REGIME_LABEL,
  StatsCards,
  StatusPanel,
  TradeSectionTitle,
  TradeTable,
  WIN_RATE_TIP,
  computeYearlyPnl,
  dayOf,
  formatYearAnnualized,
  formatYearPnl,
  yearAnnualizedMethodTipProps,
  yearPnlMethodTipProps,
} from '@/features/backtest/ui';
import type { Candle, Timeframe } from '@/types/market';
import type { ExitMode } from '@/types/backtest';
import type { FearGreedCandidate } from '@/types/custom';
import { useFearGreedStrategy } from './hooks/useFearGreedStrategy';

interface Props {
  candles: Candle[];
  dataVersion: number;
  timeframe: Timeframe;
  config: IndicatorConfig;
  onConfigChange: (config: IndicatorConfig) => void;
  theme: Theme;
  colorMode: ColorMode;
}

const MARKER_COLOR = '#a06bff';

/** 与后端 rules/exits/exitsReverse 对应的兜底文案，请求未回来时也能看到规则 */
const FALLBACK_RULES = [
  '数据：alternative.me 恐惧贪婪指数（0–100，按日更新，UTC 00:00 生效，回测使用 2025-01-01 起的全部指数点） + 15m 已收盘 K 线（仅用于按收盘价成交与回测逐根回放），不使用未来数据',
  '开仓只按恐惧指数阈值判定：不加任何 K 线确认条件；极度恐惧（≤ 阈值下限）只找做多机会；极度贪婪（≥ 阈值上限）只找做空机会',
  '六档阈值候选：恐惧≤10 / 贪婪≥90、恐惧≤15 / 贪婪≥85、恐惧≤20 / 贪婪≥80、恐惧≤25 / 贪婪≥75、恐惧≤30 / 贪婪≥70、恐惧≤35 / 贪婪≥65',
  '每根已收盘 15m K 线都检查当天生效的指数，处于极端区间且空仓就按该根收盘价开仓；不设每日限流、冷却期或其他过滤条件',
  '候选共 6 档阈值，全部在同一段历史上连续单段回测；优先在达到 30 笔的候选中按胜率最高选择，否则按样本量最大兜底并标注样本不足',
  '不限市况：不额外加震荡 / 趋势市况闸门，成交明细的「市场」列只作复盘标注',
];

const FALLBACK_SIZING_EXITS = [
  '每笔开仓名义固定 10,000 USDT，BTC 数量 = 10,000 USDT ÷ 开仓价',
  '本金与杠杆：固定本金 100,000 USDT，每笔开仓名义固定 10,000 USDT，1 倍杠杆（不加杠杆倍数）；不按盈亏复利，仓位不随账户盈亏放大或缩小',
  '手续费：开仓、平仓各按 10,000 USDT 名义 × 0.05% = 5 USDT 收取，单笔往返合计 10 USDT；反手时平旧仓与开新仓分别计费',
  '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费 10 USDT；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另计浮动',
];

const FALLBACK_ATR_EXITS = [
  '止损：多头 开仓价 − 1.5×ATR(14)，空头 开仓价 + 1.5×ATR(14)',
  '止盈：多头 开仓价 + 3×ATR(14)，空头 开仓价 − 3×ATR(14)',
  '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
  '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
  ...FALLBACK_SIZING_EXITS,
];

const FALLBACK_REVERSE_EXITS = [
  '只在出现反向信号时平仓，成交价 = 该根 15m 收盘价',
  '平仓与反向开仓同一时点完成，按「平 + 开」两笔成本各收一次手续费',
  '资金费：仅反手模式按 OKX 8 小时结算点逐期扣减（多头付正费率、空头收正费率），每期 = 10,000 USDT 名义 × 当期费率；覆盖不到的结算点按 0 未计并标注',
  ...FALLBACK_SIZING_EXITS,
  '数据末尾未平仓位记为浮动持仓，按最后收盘价计浮动，不计入已平仓统计',
  '不因恐惧指数回到中性区或持仓时间过长而离场',
];

export function FearGreedView({
  candles,
  dataVersion,
  timeframe,
  config,
  onConfigChange,
  theme,
  colorMode,
}: Props) {
  const backtest = useFearGreedStrategy();
  const data = backtest.data ?? null;
  const days = data?.days ?? null;

  const [manual, setManual] = useState<Record<ExitMode, string | null>>({
    atr: null,
    reverse: null,
  });
  const mode = usePreferences((state) => state.exitMode);
  const setMode = usePreferences((state) => state.setExitMode);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const tech = VIEW_TABS.find((tab) => tab.id === 'K2')?.tech ?? [];

  /** 技术项卡片内容：与策略页共用同一个 Tooltip 组件 */
  const techTip = (item: TechItem) => {
    const id = item.id;
    if (!id) return null;
    const doc = TECH_DOCS[id];
    const key = item.indicator;
    return {
      title: doc.name,
      meta: item.label,
      description: doc.role,
      sections: [
        { label: '计算方法', content: doc.formula },
        techTimingSection(id),
        { label: '本策略用法', content: techUsage(id, 'K2') },
        { label: '当前参数', content: doc.params(config) },
      ],
      footer: key
        ? config[key].enabled
          ? '图表已开启该指标'
          : '点击芯片可在图表开启该指标'
        : '该指标没有独立图表开关',
    };
  };

  const candidates = data?.candidates ?? [];
  const bestId = data?.best[mode] ?? null;
  const activeId = manual[mode] ?? bestId ?? candidates[0]?.id ?? null;
  const active =
    candidates.find((candidate) => candidate.id === activeId) ??
    candidates[0] ??
    null;
  const activeMode = active?.modes[mode] ?? null;

  const history = useChartHistory({
    candles,
    dataVersion,
    timeframe,
    resetKey: 'custom-K2',
    targetTs: data?.from ?? null,
  });
  const tradeFocus = useTradeFocus(
    history.ensureTimestamp,
    `custom-K2-${mode}-${activeId ?? ''}`,
  );

  const markers: ChartMarker[] | undefined = activeMode
    ? buildChartMarkers(
        activeMode.trades,
        activeMode.floating,
        activeMode.status?.barTs ?? data?.barTs ?? null,
      )
    : undefined;

  const trades = activeMode ? activeMode.trades : [];
  const select = (candidate: FearGreedCandidate) =>
    setManual((prev) => ({ ...prev, [mode]: candidate.id }));

  return (
    <div className="strategy-page">
      <header className={`strategy-head${detailsOpen ? '' : ' stuck'}`}>
        <div className="strategy-title">
          <h2>
            <Sparkles className="ui-icon" size={16} />
            恐惧指数极值确认
          </h2>
          <div className="strategy-actions">
            <ExitModeControl
              value={mode}
              onChange={setMode}
              modes={
                data?.modes ?? {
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
              15m 交易 · 日线恐惧指数
            </span>
            <span className="strategy-tag">
              <Database className="ui-icon" size={11} />
              全周期单段两年{days ? `（${days} 天）` : '（2025-01-01 起）'}
            </span>
            <span className="strategy-tag">
              <ArrowUpDown className="ui-icon" size={11} />
              多空双向
            </span>
            <span className="strategy-tag regime-both">
              <Gauge className="ui-icon" size={11} />
              适用市况：{REGIME_LABEL.both}
            </span>
            {data ? (
              <>
                <span className="strategy-tag muted">
                  <Database className="ui-icon" size={11} />
                  恐惧指数 {data.fearGreed.points} 个日度点 ·{' '}
                  {dayOf(data.fearGreed.from)} → {dayOf(data.fearGreed.to)} ·{' '}
                  {data.fearGreed.source}
                </span>
                <span className="strategy-tag muted">
                  <Database className="ui-icon" size={11} />
                  {data.bars} 根 15m · {dayOf(data.from)} → {dayOf(data.to)} ·{' '}
                  {data.source}
                </span>
              </>
            ) : null}
          </div>
        ) : null}
        {detailsOpen ? (
          <>
            <p className="strategy-desc">
              以 alternative.me 每日恐惧贪婪指数（0–100）的阈值作为唯一开仓依据：极度恐惧只做多、
              极度贪婪只做空，不加任何 K 线确认条件；每根已收盘 15m K 线都按当天指数检查一次阈值，极端区间内空仓即可开仓，
              不设每日限流、冷却期或其他过滤条件。六档阈值（10/90、15/85、20/80、25/75、30/70、35/65）共 6 组候选，
              全部在 2025-01-01 起的同一段历史上连续单段回测；每个离场口径优先在达到 30 笔的候选中按胜率最高自动落到下方，
              没有候选达标时按样本量最大兜底并标出样本不足。该选择是样本内横向比较，存在过拟合风险。
            </p>
            <div className="strategy-tech">
              <span className="strategy-tech-title">
                <Layers className="ui-icon" size={11} />
                技术项
              </span>
              {tech.map((item) => {
                const key = item.indicator;
                const tip = techTip(item);
                if (!key) {
                  return (
                    <Tooltip key={item.label} focusable {...(tip ?? { title: item.label })}>
                      <span className="tech-chip static">
                        <TechChipContent label={item.label} id={item.id} />
                      </span>
                    </Tooltip>
                  );
                }
                const activeChip = config[key].enabled;
                return (
                  <Tooltip key={item.label} {...(tip ?? { title: item.label })}>
                    <button
                      type="button"
                      className={`tech-chip ${activeChip ? 'active' : ''}`}
                      onClick={() =>
                        onConfigChange({ ...config, [key]: { ...config[key], enabled: true } })
                      }
                    >
                      <TechChipContent label={item.label} id={item.id} />
                    </button>
                  </Tooltip>
                );
              })}
            </div>
            <div className="strategy-foot">
              <div className="rule-groups">
                <section className="rule-group">
                  <span className="rule-group-title">
                    <LogIn className="ui-icon" size={11} />
                    开仓依据
                  </span>
                  <ul className="rule-list">
                    {(data?.rules ?? FALLBACK_RULES).map((rule) => (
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
                    {(mode === 'atr'
                      ? data?.exits ?? FALLBACK_ATR_EXITS
                      : data?.exitsReverse ?? FALLBACK_REVERSE_EXITS
                    ).map((rule) => (
                      <li key={rule}>{rule}</li>
                    ))}
                  </ul>
                </section>
              </div>
            </div>
            {data ? (
              <p className="chart-hint">
                参数：恐惧指数阈值 10/90、15/85、20/80、25/75、30/70、35/65 · 纯阈值开单，无 K 线确认 · 不设每日限流 ·
                固定本金 {data.params.principal} USDT · 每笔开仓名义固定{' '}
                {data.params.notionalPerTrade} USDT（{data.params.leverage}x 杠杆）· ATR 口径 止损{' '}
                {data.params.atrStop} ATR / 止盈 {data.params.atrTake} ATR / 超时{' '}
                {data.params.atrMaxBars} 根 · 手续费开平各按 10,000 名义 ×{' '}
                {(data.params.feeRate * 100).toFixed(2)}% = 5 USDT（反手 = 平 + 开 两笔）· 全周期单段统计，少于{' '}
                {data.params.minTrades} 笔标注样本不足。
              </p>
            ) : null}
          </>
        ) : null}
      </header>

      {backtest.isLoading ? (
        <div className="backtest-loading">
          <LoaderCircle className="ui-icon animate-spin" size={14} />
          <span>
            正在拉取 2025-01-01 至今的两年 15m 已收盘历史、恐惧指数全量日线与资金费率历史，逐档回放 6
            档阈值候选 × 两种离场口径，首次约 20–60 秒；之后每根新 K 线收盘自动重算…
          </span>
        </div>
      ) : null}

      {backtest.error ? (
        <div className="backtest-loading error">
          <TriangleAlert className="ui-icon" size={14} />
          <span>回测失败：{(backtest.error as Error).message}</span>
        </div>
      ) : null}

      {data ? (
        <>
          <section className="panel-block">
            <h3>
              候选对比 · 共 {data.candidates.length} 组（当前离场口径：
              {data.modes[mode].label}，点击行切换下方统计卡 / 图表 / 成交明细）
            </h3>
            <p className={`chart-hint ${data.selectionEnough[mode] ? '' : 'down'}`}>
              {data.selectionNote[mode]}
            </p>
            <StickyTable
              className="fear-greed-compare-table"
              colWidths={[130, 52, 64, 78, 106, 106, 96, 122, 122, 88, 74, 74, 74, 108, 128]}
              head={
                <tr>
                  <th>恐惧指数阈值</th>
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
                  <th className="num-head">净盈亏</th>
                  {PNL_YEARS.map((year) => (
                    <th className="num-head" key={year}>
                      <span className="th-tip-label">
                        {year} 年化收益率
                        <Tooltip
                          {...yearAnnualizedMethodTipProps(
                            year,
                            data.from,
                            data.to,
                          )}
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
                  <th className="num-head">累计资金费</th>
                  <th className="num-head">最大回撤</th>
                  <th className="num-head">反手次数</th>
                  <th className="num-head">浮动持仓</th>
                  <th>样本量</th>
                  <th>备注</th>
                </tr>
              }
            >
              {data.candidates.map((candidate) => {
                const result = candidate.modes[mode];
                const enough = result.stats.count >= data.params.minTrades;
                const isBest = candidate.id === bestId;
                const yearlyPnl = computeYearlyPnl(result, data.from, data.to);
                const flag =
                  result.stats.count === 0
                    ? '无成交'
                    : result.stats.netPnl <= 0
                      ? '全周期亏损'
                      : '';
                return (
                  <tr
                    key={candidate.id}
                    className={`combo-row ${active?.id === candidate.id ? 'selected' : ''}`}
                    onClick={() => select(candidate)}
                  >
                    <td title={candidate.note}>
                      {isBest ? '★ ' : ''}
                      {candidate.label}
                    </td>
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
                    <td className="num-cell">
                      {mode === 'reverse' ? `${result.reversals} 次` : '—'}
                    </td>
                    <td
                      className={`num-cell ${
                        result.floating ? (result.floating.pnl >= 0 ? 'up' : 'down') : ''
                      }`}
                    >
                      {result.floating ? fixedSigned(result.floating.pnl, 2) : '无'}
                    </td>
                    <td className={enough ? '' : 'down'}>
                      {enough
                        ? `足够（≥${data.params.minTrades} 笔）`
                        : `不足（<${data.params.minTrades} 笔）`}
                    </td>
                    <td className={flag ? 'down' : ''}>
                      {flag || (isBest ? '当前口径胜率最高' : '—')}
                    </td>
                  </tr>
                );
              })}
            </StickyTable>
            <p className="chart-hint muted">{data.overfitNote}。</p>
            <p className="chart-hint">
              点击行切换下方统计卡 / 图表标记 / 成交明细；回测区间 {dayOf(data.from)} →{' '}
              {dayOf(data.to)}（{data.bars} 根 15m，连续单段）。平均开仓间隔{' '}
              {activeMode
                ? openInterval(data.from, data.to, activeMode.stats.count).value
                : '--'}
              。
            </p>
            <p className="chart-hint muted">
              恐惧指数数据：{data.fearGreed.note}；成交明细「市场」列按通用市况口径标注，本策略不设市况闸门。
            </p>
          </section>

          {activeMode ? (
            <>
              <StatusPanel
                status={activeMode.status}
                refreshing={backtest.isFetching}
                modeLabel={active?.label}
              />

              <StatsCards result={activeMode} from={data.from} to={data.to} />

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
                    markerColor={MARKER_COLOR}
                    equity={activeMode.equity}
                    onLoadOlder={history.loadOlder}
                    loadingOlder={history.loadingOlder}
                    hasOlder={history.hasOlder}
                    focusRequest={tradeFocus.focusRequest}
                  />
                </div>
                <IndicatorBar
                  config={config}
                  onChange={onConfigChange}
                  timeframe={timeframe}
                />
              </section>

              <section className="panel-block">
                <h3>按日盈亏净值走势 · {activeMode.label}</h3>
                <DailyEquityChart points={activeMode.equity} />
              </section>

              <section className="panel-block">
                <TradeSectionTitle
                  label={active?.label ?? ''}
                  count={trades.length}
                  note={data.regimeNote}
                />
                {trades.length || activeMode.floating ? (
                  <TradeTable
                    trades={trades}
                    floating={activeMode.floating}
                    lastBarTs={activeMode.status?.barTs ?? data.barTs ?? null}
                    fundingApplied={activeMode.funding?.applied ?? false}
                    onTradeClick={tradeFocus.focusTrade}
                    selectedTradeId={tradeFocus.selectedTradeId}
                  />
                ) : (
                  <p className="empty-hint">该候选在全周期没有成交。</p>
                )}
              </section>
            </>
          ) : null}
        </>
      ) : null}

      <ul className="disclaimer disclaimer-list">
        <li>
          全周期单段回测（两年：2025-01-01 起{days ? `，共 ${days} 天` : ''}连续，不做训练/验证切分）：交易所历史 15m 已收盘 K 线逐根回放，按收盘价成交
        </li>
        <li>
          恐惧指数来自 alternative.me 每日恐惧贪婪指数（0–100，按日更新，UTC 00:00 生效）；回测纳入 2025-01-01 起的全部日度指数点，每个指数点只在其发布时刻之后使用，不使用未来数据
        </li>
        <li>
          开仓只按恐惧指数阈值判定：每根已收盘 15m K 线都按当天生效的指数检查一次，处于极端区间且空仓就按该根收盘价开仓，不设每日限流、冷却期或其他过滤条件；策略不叠加任何 K 线确认条件。同一档极端情绪持续多日时，多笔成交会共用或相邻同一个每日指数值，独立样本量小于成交笔数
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
          每笔只用当时及之前已收盘的数据；数据末尾未平的仓位按最后收盘价计浮动，不计入已平仓笔数与胜率
        </li>
        {data ? <li>{data.overfitNote}。</li> : null}
        <li>结果仅用于评估规则，不构成任何投资建议。</li>
      </ul>
    </div>
  );
}
