import { useState } from 'react';
import { usePreferences } from '@/stores/preferences';
import {
  ArrowUpDown,
  ChevronDown,
  Clock,
  Database,
  Gauge,
  Layers,
  LoaderCircle,
  LogIn,
  LogOut,
  TriangleAlert,
} from 'lucide-react';
import type { ColorMode, Theme } from '@/features/market/lib/chartTheme';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import { VIEW_TABS, type TechItem } from '@/features/market/lib/views';
import { Tooltip } from '@/components/Tooltip';
import { IndicatorBar } from '@/features/market/components/IndicatorBar';
import { ChartPanel } from '@/features/market/components/ChartPanel';
import { useChartHistory } from '@/features/market/hooks/useChartHistory';
import { useTradeFocus } from '@/features/market/hooks/useTradeFocus';
import { DailyEquityChart } from '@/features/backtest/DailyEquityChart';
import { buildChartMarkers } from '@/features/backtest/markers';
import {
  ExitModeControl,
  REGIME_LABEL,
  StatsCards,
  StatusPanel,
  TradeSectionTitle,
  TradeTable,
} from '@/features/backtest/ui';
import type { Candle, Timeframe } from '@/types/market';
import type { StrategyId } from '@/types/signals';
import { useBacktest } from './hooks/useBacktest';
import { useSignals } from './hooks/useSignals';
import { TECH_DOCS, techUsage } from './techInfo';

interface Props {
  strategy: StrategyId;
  candles: Candle[];
  dataVersion: number;
  timeframe: Timeframe;
  config: IndicatorConfig;
  onConfigChange: (config: IndicatorConfig) => void;
  theme: Theme;
  colorMode: ColorMode;
}

const MARKER_COLOR: Record<StrategyId, string> = {
  A: '#f0a020',
  B: '#28afe3',
  C: '#2abb93',
  D: '#e848b9',
  E: '#f7c948',
  F: '#5fd3a6',
};

/**
 * 请求未返回时的兜底文案，与后端 strategies.ts 的 rules / exits / exitsReverse 保持一致。
 * 正式文案以接口返回为准，避免前后端漂移。
 */
const FALLBACK: Record<
  StrategyId,
  { label: string; desc: string; rules: string[]; exits: string[]; exitsReverse: string[] }
> = {
  A: {
    label: '策略 A · 反转共振（多空双向）',
    desc: '震荡市里做超买超卖回归：多个指标家族同向共振才进场，ADX<25 才允许交易；超卖侧共振做多、超买侧共振做空。',
    rules: [
      'ADX(14) < 25 视为震荡，否则多空都不做',
      '做多：BOLL / RSI / KDJ / MACD / CCI / 量能 六项里 ≥3 命中且覆盖 ≥2 个家族',
      '做空：超买侧同样 ≥3 命中且覆盖 ≥2 个家族',
      '多空同时成立时只取命中更多的一侧，命中数相同视为冲突、不开仓',
      '市况闸门：只在震荡市开仓（ADX + 布林带宽 + 均线偏离三项投票判定）',
    ],
    exits: [
      '止损：多头 开仓价 − 1.2×ATR(14)，空头 开仓价 + 1.2×ATR(14)',
      '止盈：多头 开仓价 + 1.8×ATR(14)，空头 开仓价 − 1.8×ATR(14)',
      '超时：持有满 12 根 15m（3 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
    ],
    exitsReverse: [
      '没有止损、没有止盈、没有超时',
      '反向信号即当根收盘价平旧仓并立刻反向开仓',
      '手续费按「平 + 开」两笔各收一次',
      '资金费：仅反手模式按 OKX 8 小时结算点逐期扣减（多头付正费率、空头收正费率），每期 = 10,000 USDT 名义 × 当期费率；覆盖不到的结算点按 0 未计并标注',
      '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费 10 USDT − 资金费；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另计浮动',
    ],
  },
  B: {
    label: '策略 B · 趋势回调（多空双向）',
    desc: '顺着趋势等回调：EMA20/60 定方向，回踩均线不破 + MACD 零轴上二次金叉 + 量能放大时进场；空头排列做空镜像条件。',
    rules: [
      '做多前提：EMA20 > EMA60 且 ADX(14) ≥ 20',
      '做空前提：EMA20 < EMA60 且 ADX(14) ≥ 20',
      '做多/做空各四项投票，≥3 项才开仓',
      '市况闸门：只在趋势市开仓（ADX + 布林带宽 + 均线偏离三项投票判定）',
    ],
    exits: [
      '止损：多头 开仓价 − 1.5×ATR(14)，空头 开仓价 + 1.5×ATR(14)',
      '止盈：多头 开仓价 + 3×ATR(14)，空头 开仓价 − 3×ATR(14)',
      '超时：持有满 16 根 15m（4 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
    ],
    exitsReverse: [
      '没有止损、没有止盈、没有超时',
      '反向信号即当根收盘价平旧仓并立刻反向开仓',
      '手续费按「平 + 开」两笔各收一次',
      '资金费：仅反手模式按 OKX 8 小时结算点逐期扣减（多头付正费率、空头收正费率），每期 = 10,000 USDT 名义 × 当期费率；覆盖不到的结算点按 0 未计并标注',
      '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费 10 USDT − 资金费；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另计浮动',
    ],
  },
  C: {
    label: '策略 C · 均线同向突破 MA/EMA/BBI（多空双向）',
    desc: 'MA(5,20)、EMA(12,26)、BBI 三个趋势系统同向多头且出现上穿做多；同向空头且出现下穿做空。',
    rules: [
      '做多：收盘 > BBI、MA5 > MA20、EMA12 > EMA26，且本根出现上穿',
      '做空：收盘 < BBI、MA5 < MA20、EMA12 < EMA26，且本根出现下穿',
      'ADX(14) ≥ 18 才允许进场',
      '市况闸门：只在趋势市开仓（ADX + 布林带宽 + 均线偏离三项投票判定）',
    ],
    exits: [
      '止损：多头 开仓价 − 2×ATR(14)，空头 开仓价 + 2×ATR(14)',
      '止盈：多头 开仓价 + 4×ATR(14)，空头 开仓价 − 4×ATR(14)',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
    ],
    exitsReverse: [
      '没有止损、没有止盈、没有超时',
      '反向信号即当根收盘价平旧仓并立刻反向开仓',
      '手续费按「平 + 开」两笔各收一次',
      '资金费：仅反手模式按 OKX 8 小时结算点逐期扣减（多头付正费率、空头收正费率），每期 = 10,000 USDT 名义 × 当期费率；覆盖不到的结算点按 0 未计并标注',
      '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费 10 USDT − 资金费；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另计浮动',
    ],
  },
  D: {
    label: '策略 D · 形态（Ichimoku / Alligator / TD，多空双向）',
    desc: '一目均衡表、鳄鱼线、TD 序列三项投票，同向命中 ≥2 且本根有新变化才进场。',
    rules: [
      '一目 / 鳄鱼线 / TD 三项各给多空方向',
      '同方向命中 ≥2 且至少一项本根新发生才进场',
      '市况闸门：只在趋势市开仓（ADX + 布林带宽 + 均线偏离三项投票判定）',
    ],
    exits: [
      '止损：多头 开仓价 − 2×ATR(14)，空头 开仓价 + 2×ATR(14)',
      '止盈：多头 开仓价 + 4×ATR(14)，空头 开仓价 − 4×ATR(14)',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
    ],
    exitsReverse: [
      '没有止损、没有止盈、没有超时',
      '反向信号即当根收盘价平旧仓并立刻反向开仓',
      '手续费按「平 + 开」两笔各收一次',
      '资金费：仅反手模式按 OKX 8 小时结算点逐期扣减（多头付正费率、空头收正费率），每期 = 10,000 USDT 名义 × 当期费率；覆盖不到的结算点按 0 未计并标注',
      '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费 10 USDT − 资金费；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另计浮动',
    ],
  },
  E: {
    label: '策略 E · 通道（BOLL / DC / KC / ENE / SAR，多空双向）',
    desc: '做多看四个上轨与 SAR 翻多，做空看四个下轨与 SAR 翻空，≥2 项成立且本根有新突破才进场。',
    rules: [
      '做多：BOLL/DC/KC/ENE 上轨 ≥2 个被收盘突破，或 SAR 翻多参与凑数',
      '做空：BOLL/DC/KC/ENE 下轨 ≥2 个被收盘跌破，或 SAR 翻空参与凑数',
      '至少一项本根新突破才进场',
      '市况闸门：只在趋势市开仓（ADX + 布林带宽 + 均线偏离三项投票判定）',
    ],
    exits: [
      '止损：多头 开仓价 − 2×ATR(14)，空头 开仓价 + 2×ATR(14)',
      '止盈：多头 开仓价 + 4×ATR(14)，空头 开仓价 − 4×ATR(14)',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
    ],
    exitsReverse: [
      '没有止损、没有止盈、没有超时',
      '反向信号即当根收盘价平旧仓并立刻反向开仓',
      '手续费按「平 + 开」两笔各收一次',
      '资金费：仅反手模式按 OKX 8 小时结算点逐期扣减（多头付正费率、空头收正费率），每期 = 10,000 USDT 名义 × 当期费率；覆盖不到的结算点按 0 未计并标注',
      '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费 10 USDT − 资金费；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另计浮动',
    ],
  },
  F: {
    label: '策略 F · 量价（VPVR / 筹码 / 大单 / 深度，多空双向）',
    desc: 'VPVR、筹码、大额成交、主力大单、承接深度五项投票，做多看多侧、做空看空侧，≥3 项且有新变化才进场。',
    rules: [
      '做多：站上 VAH / 获利盘 >50% / 放量收上半区 / 大单转正 / 承接走强，≥3 项',
      '做空：跌破 VAL / 获利盘 <50% / 放量收下半区 / 大单转负 / 承接走弱，≥3 项',
      '市况闸门：不限市况，震荡市与趋势市都可以开仓（量价类信号两边都适用）',
    ],
    exits: [
      '止损：多头 开仓价 − 2×ATR(14)，空头 开仓价 + 2×ATR(14)',
      '止盈：多头 开仓价 + 4×ATR(14)，空头 开仓价 − 4×ATR(14)',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
    ],
    exitsReverse: [
      '没有止损、没有止盈、没有超时',
      '反向信号即当根收盘价平旧仓并立刻反向开仓',
      '手续费按「平 + 开」两笔各收一次',
      '资金费：仅反手模式按 OKX 8 小时结算点逐期扣减（多头付正费率、空头收正费率），每期 = 10,000 USDT 名义 × 当期费率；覆盖不到的结算点按 0 未计并标注',
      '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费 10 USDT − 资金费；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另计浮动',
    ],
  },
};

export function StrategyPanel({
  strategy,
  candles,
  dataVersion,
  timeframe,
  config,
  onConfigChange,
  theme,
  colorMode,
}: Props) {
  const backtest = useBacktest();
  const days = backtest.data?.days ?? null;
  // 规则说明复用实时总览里的元数据，避免前后端文案漂移
  const overview = useSignals();
  const meta = overview.data?.strategies.find((item) => item.id === strategy);
  const title = FALLBACK[strategy];
  const mode = usePreferences((state) => state.exitMode);
  const setMode = usePreferences((state) => state.setExitMode);
  const [detailsOpen, setDetailsOpen] = useState(false);
  // 技术项来自 views.ts，与后端 strategies.ts 实际计算的指标一一对应
  const tabMeta = VIEW_TABS.find((tab) => tab.id === strategy);
  const tech = tabMeta?.tech ?? [];
  const StrategyIcon = tabMeta?.icon;

  /** 技术项卡片内容：与 KDJ / 恐惧指数策略页共用同一个 Tooltip 组件 */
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
        { label: '本策略用法', content: techUsage(id, strategy) },
        { label: '当前参数', content: doc.params(config) },
      ],
      footer: key
        ? config[key].enabled
          ? '图表已开启该指标'
          : '点击芯片可在图表开启该指标'
        : '该指标没有独立图表开关',
    };
  };

  const result = backtest.data?.strategies[strategy];
  // Tab 切换只换数据源：统计卡、盈亏净值副图、成交明细、K 线标记一起跟着换，不会残留旧口径
  const active = result?.modes[mode];
  const history = useChartHistory({
    candles,
    dataVersion,
    timeframe,
    resetKey: `signals-${strategy}`,
    targetTs: backtest.data?.from ?? null,
  });
  const tradeFocus = useTradeFocus(
    history.ensureTimestamp,
    `signals-${strategy}-${mode}`,
  );
  const markers = active
    ? buildChartMarkers(
        active.trades,
        active.floating,
        active.status?.barTs ?? backtest.data?.barTs ?? null,
      )
    : undefined;
  // 成交明细按时间正序展示（最新一行在最后），与当前状态、K 线最新标记对齐
  const trades = active ? active.trades : [];
  const regime = meta?.regime ?? 'both';

  return (
    <div className="strategy-page">
      <header className={`strategy-head${detailsOpen ? '' : ' stuck'}`}>
        <div className="strategy-title">
          <h2>
            {StrategyIcon ? <StrategyIcon className="ui-icon" size={16} /> : null}
            {meta?.label ?? title.label}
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
            </span>
            {backtest.data ? (
              <span className="strategy-tag muted">
                <Database className="ui-icon" size={11} />
                {backtest.data.bars} 根 · {new Date(backtest.data.from).toISOString().slice(0, 10)} →{' '}
                {new Date(backtest.data.to).toISOString().slice(0, 10)}
              </span>
            ) : null}
          </div>
        ) : null}
        {detailsOpen ? (
          <>
            <p className="strategy-desc">{meta?.description ?? title.desc}</p>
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
                      <span className="tech-chip static">{item.label}</span>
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
                        onConfigChange({
                          ...config,
                          [key]: { ...config[key], enabled: true },
                        })
                      }
                    >
                      {item.label}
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
                    {(meta?.rules ?? title.rules).map((rule) => (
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
                      ? meta?.exits ?? title.exits
                      : meta?.exitsReverse ?? title.exitsReverse
                    ).map((rule) => (
                      <li key={rule}>{rule}</li>
                    ))}
                  </ul>
                </section>
              </div>
              <div className="switch" role="group" aria-label="回测区间">
                <button type="button" className="active">
                  2025-01-01 起
                </button>
              </div>
            </div>
          </>
        ) : null}
      </header>

      {backtest.isLoading ? (
        <div className="backtest-loading">
          <LoaderCircle className="ui-icon animate-spin" size={14} />
          <span>
            正在拉取 2025-01-01 至今的 15m 已收盘历史并逐根回放，首次约 15–40 秒；之后每根新 K
            线收盘自动重算…
          </span>
        </div>
      ) : null}

      {backtest.error ? (
        <div className="backtest-loading error">
          <TriangleAlert className="ui-icon" size={14} />
          <span>回测失败：{(backtest.error as Error).message}</span>
        </div>
      ) : null}

      {active ? (
        <>
          <StatusPanel
            status={active.status}
            refreshing={backtest.isFetching}
            modeLabel={active.label}
          />

          <StatsCards result={active} from={backtest.data?.from ?? null} to={backtest.data?.to ?? null} />
        </>
      ) : null}

      {/* K 线首屏不依赖回测：行情第一批到达就渲染，回测结果回来后再补标记与净值副图 */}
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
            markerColor={MARKER_COLOR[strategy]}
            equity={active?.equity}
            onLoadOlder={history.loadOlder}
            loadingOlder={history.loadingOlder}
            hasOlder={history.hasOlder}
            focusRequest={tradeFocus.focusRequest}
          />
        </div>
        <IndicatorBar config={config} onChange={onConfigChange} />
      </section>

      {active ? (
        <>
          <section className="panel-block">
            <h3>按日盈亏净值走势 · {active.label}</h3>
            <DailyEquityChart points={active.equity} />
          </section>

          <section className="panel-block">
            <TradeSectionTitle
              label={active.label}
              count={trades.length}
              note={backtest.data?.regimeNote}
            />
            {trades.length || active.floating ? (
              <TradeTable
                trades={trades}
                floating={active.floating}
                lastBarTs={active.status?.barTs ?? backtest.data?.barTs ?? null}
                fundingApplied={active.funding?.applied ?? false}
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
          回测使用交易所历史 15m 已收盘 K 线逐根回放，按收盘价成交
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
        {backtest.data ? <li>{backtest.data.regimeOverfitNote}。</li> : null}
        <li>结果仅用于评估规则，不构成任何投资建议。</li>
      </ul>
    </div>
  );
}
