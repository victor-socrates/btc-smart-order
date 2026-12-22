import { useState } from 'react';
import {
  ArrowUpDown,
  ChartLine,
  Clock,
  Database,
  Gauge,
  Layers,
  ListTree,
  LoaderCircle,
  LogIn,
  LogOut,
  Sparkles,
  TriangleAlert,
} from 'lucide-react';
import { Tooltip } from '@/components/Tooltip';
import { IndicatorBar } from '@/features/market/components/IndicatorBar';
import { ChartPanel, type ChartMarker } from '@/features/market/components/ChartPanel';
import { useChartHistory } from '@/features/market/hooks/useChartHistory';
import { DailyEquityChart } from '@/features/backtest/DailyEquityChart';
import { buildChartMarkers } from '@/features/backtest/markers';
import type { ColorMode, Theme } from '@/features/market/lib/chartTheme';
import { fixed, fixedSigned, openInterval } from '@/features/market/lib/format';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import { VIEW_TABS, type TechItem } from '@/features/market/lib/views';
import { TECH_DOCS, techUsage } from '@/features/signals/techInfo';
import {
  ExitModeTabs,
  REGIME_LABEL,
  StatsCards,
  StatusPanel,
  TradeCount,
  TradeTable,
  dayOf,
} from '@/features/backtest/ui';
import type { Candle, Timeframe } from '@/types/market';
import type { ExitMode } from '@/types/backtest';
import type { KdjAlignment, KdjVariant } from '@/types/custom';
import { useKdjResonance } from './hooks/useKdjResonance';

interface Props {
  candles: Candle[];
  dataVersion: number;
  timeframe: Timeframe;
  config: IndicatorConfig;
  onConfigChange: (config: IndicatorConfig) => void;
  theme: Theme;
  colorMode: ColorMode;
}

const BACKTEST_DAYS = 365;

const VARIANT_COLOR: Record<string, string> = {
  strict: '#f0a020',
  loose: '#26a380',
  wide: '#4a9eff',
};

/** 与后端 rules/exits/exitsReverse 对应的兜底文案，请求未回来时也能看到规则 */
const FALLBACK_RULES = [
  '全周期单段回测：不做训练/验证切分，每笔开仓只用当时及之前已收盘的数据',
  '15m KDJ(9,3,3)：K 上穿 D 为金叉（做多），K 下穿 D 为死叉（做空）',
  '1h KDJ(9,3,3)：同向拐点才算共振，只用已收盘的 1h K 线',
  '口径 A 严格同小时：15m 拐点与 1h 拐点落在同一小时，等该 1h 收盘后动手',
  '口径 B 放宽一根：两端拐点收盘时间相差 ≤ 1 根 15m（15 分钟）',
  '口径 C 放宽两根：两端拐点收盘时间相差 ≤ 2 根 15m（30 分钟）',
  '口径 A / B / C 是同一段历史里比较挑出来的口径，存在过拟合风险；C 样本量是否足够按 30 笔门槛标注',
  'J 同向拐头（硬性条件）：15m 的 J 由降转升配多、由升转降配空',
  '市况闸门：KDJ 属反转指标，只在震荡市开仓与反手；趋势市里该次共振直接作废（反手模式只拦开仓/反手，不强制平仓，仍保持始终在场）',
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
  '只在出现反向共振信号时平仓，成交价 = 该根 15m 收盘价',
  '平仓与反向开仓同一时点完成，按「平 + 开」两笔成本各收一次手续费',
  ...FALLBACK_SIZING_EXITS,
  '数据末尾未平仓位记为浮动持仓，按最后收盘价计浮动，不计入已平仓统计',
  '不因 KDJ 反向拐头、浮亏扩大或持有时间过长而离场',
];

export function KdjResonanceView({
  candles,
  dataVersion,
  timeframe,
  config,
  onConfigChange,
  theme,
  colorMode,
}: Props) {
  const days = BACKTEST_DAYS;
  const backtest = useKdjResonance(days);
  const data = backtest.data ?? null;

  const [alignment, setAlignment] = useState<KdjAlignment>('strict');
  const [mode, setMode] = useState<ExitMode>('atr');

  const tech = VIEW_TABS.find((tab) => tab.id === 'K1')?.tech ?? [];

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
        { label: '本策略用法', content: techUsage(id, 'K1') },
        { label: '当前参数', content: doc.params(config) },
      ],
      footer: key
        ? config[key].enabled
          ? '图表已开启该指标'
          : '点击芯片可在图表开启该指标'
        : '该指标没有独立图表开关',
    };
  };

  const variants = data?.variants ?? [];
  const active =
    variants.find((variant) => variant.alignment === alignment && variant.mode === mode) ??
    variants[0] ??
    null;
  const activeMode = active?.result ?? null;
  const sameAlignment = variants.filter((variant) => variant.mode === mode);
  const wideVariant = sameAlignment.find((variant) => variant.alignment === 'wide') ?? null;
  const history = useChartHistory({
    candles,
    dataVersion,
    timeframe,
    resetKey: 'custom-K1',
    targetTs: data?.from ?? null,
  });

  const markers: ChartMarker[] | undefined =
    activeMode && timeframe === '15m'
      ? buildChartMarkers(
          activeMode.trades,
          activeMode.floating,
          activeMode.status?.barTs ?? data?.barTs ?? null,
        )
      : undefined;

  // 成交明细按时间正序展示（最新一行在最后），与当前状态、K 线最新标记对齐
  const trades = activeMode ? activeMode.trades : [];
  const select = (variant: KdjVariant) => setAlignment(variant.alignment);

  return (
    <div className="strategy-page">
      <header className="strategy-head">
        <div className="strategy-title">
          <h2>
            <Sparkles className="ui-icon" size={16} />
            自定义 1 · KDJ 双周期拐点共振
          </h2>
          <span className="strategy-tag">
            <Clock className="ui-icon" size={11} />
            15m 交易 · 1h 确认
          </span>
          <span className="strategy-tag">
            <Database className="ui-icon" size={11} />
            全周期单段 {days} 天
          </span>
          <span className="strategy-tag">
            <ArrowUpDown className="ui-icon" size={11} />
            多空双向
          </span>
          <span className="strategy-tag regime-range">
            <Gauge className="ui-icon" size={11} />
            适用市况：{REGIME_LABEL.range}
          </span>
          {data ? (
            <span className="strategy-tag muted">
              <Database className="ui-icon" size={11} />
              {data.bars} 根 15m / {data.h1Bars} 根 1h · {dayOf(data.from)} →{' '}
              {dayOf(data.to)} · {data.source}
            </span>
          ) : null}
        </div>
        <p className="strategy-desc">
          15 分钟 KDJ 拐点定方向，1 小时 KDJ 拐点做同向确认：只有两边同时出现金叉 / 死叉才动手。
          市况闸门只拦开仓与反手：判定为趋势市时该次共振作废，反手模式保持原仓位不动，因此仍然是
          「始终在场、不主动平仓」的语义。整段 {days} 天连续回测、不做训练/验证切分，每笔开仓只用
          当时及之前已收盘的 15m 与 1h K 线，不使用未来数据。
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
                    onConfigChange({ ...config, [key]: { ...config[key], enabled: true } })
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
          <div className="switch" role="group" aria-label="共振口径">
            <button
              type="button"
              className={alignment === 'strict' ? 'active' : ''}
              onClick={() => setAlignment('strict')}
            >
              A 严格同小时
            </button>
            <button
              type="button"
              className={alignment === 'loose' ? 'active' : ''}
              onClick={() => setAlignment('loose')}
            >
              B 放宽一根
            </button>
            <button
              type="button"
              className={alignment === 'wide' ? 'active' : ''}
              onClick={() => setAlignment('wide')}
            >
              C 放宽两根
            </button>
          </div>
        </div>
        <div className="strategy-foot">
          <ExitModeTabs
            value={mode}
            onChange={setMode}
            modes={
              data?.modes ?? {
                atr: { label: 'ATR 止损止盈', note: 'ATR 止损 + ATR 止盈 + 超时' },
                reverse: { label: '反手模式', note: '无止损止盈，反向信号即反手' },
              }
            }
          />
          <span className="strategy-tag muted">
            {data?.modes[mode].note ?? '切换口径后统计卡 / 盈亏净值副图 / 成交明细 / K 线标记一起切换'}
          </span>
        </div>
        {data ? (
          <p className="chart-hint">
            参数：KDJ({data.params.kdj.n}, {data.params.kdj.k}, {data.params.kdj.d}) · 固定本金{' '}
            {data.params.principal} USDT · 每笔开仓名义固定 {data.params.notionalPerTrade} USDT（
            {data.params.leverage}x 杠杆）· ATR 口径 止损 {data.params.atrStop} ATR / 止盈{' '}
            {data.params.atrTake} ATR / 超时 {data.params.atrMaxBars} 根 · 手续费开平各按 10,000
            名义 × {(data.params.feeRate * 100).toFixed(2)}% = 5 USDT（反手 = 平 + 开 两笔）· 全周期
            单段统计，少于 {data.params.minTrades} 笔标注样本不足。
          </p>
        ) : null}
      </header>

      {backtest.isLoading ? (
        <div className="backtest-loading">
          <LoaderCircle className="ui-icon animate-spin" size={14} />
          <span>
            正在拉取 {days} 天 15m 与 1h 已收盘历史并逐根回放，首次约 20–60 秒；之后每根新
            K 线收盘自动重算…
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
          <p className={`chart-hint ${data.profitable.length ? '' : 'down'}`}>
            结论（当前口径：{mode === 'atr' ? 'ATR 止损止盈' : '反手模式'}）：{data.verdict[mode]}
          </p>

          <section className="panel-block">
            <h3>三档共振口径对照 · 当前离场口径：{data.modes[mode].label}</h3>
            <table className="trades-table">
              <thead>
                <tr>
                  <th>共振口径</th>
                  <th>笔数</th>
                  <th>胜率</th>
                  <th>盈亏比</th>
                  <th>净盈亏</th>
                  <th>盈亏净值</th>
                  <th>最大回撤</th>
                  <th>反手次数</th>
                  <th>浮动持仓</th>
                  <th>样本量</th>
                  <th>备注</th>
                </tr>
              </thead>
              <tbody>
                {sameAlignment.map((variant) => {
                  const result = variant.result;
                  const flag = result.stats.netPnl <= 0 ? '全周期亏损' : '';
                  return (
                    <tr
                      key={variant.id}
                      className={`combo-row ${active?.id === variant.id ? 'selected' : ''}`}
                      onClick={() => select(variant)}
                    >
                      <td>{variant.alignmentLabel}</td>
                      <td>{result.stats.count}</td>
                      <td>{fixed(result.stats.winRate, 1)}%</td>
                      <td>{fixed(result.stats.profitFactor, 2)}</td>
                      <td className={result.stats.netPnl >= 0 ? 'up' : 'down'}>
                        {fixedSigned(result.stats.netPnl, 2)}
                      </td>
                      <td className={result.balance >= 100_000 ? 'up' : 'down'}>
                        {fixed(result.balance, 2)}
                      </td>
                      <td>{fixed(result.stats.maxDrawdown, 2)}%</td>
                      <td>{mode === 'reverse' ? `${result.reversals} 次` : '—'}</td>
                      <td
                        className={
                          result.floating ? (result.floating.pnl >= 0 ? 'up' : 'down') : ''
                        }
                      >
                        {result.floating ? fixedSigned(result.floating.pnl, 2) : '无'}
                      </td>
                      <td className={variant.enough ? '' : 'down'}>
                        {variant.enough
                          ? `足够（≥${data.params.minTrades} 笔）`
                          : `不足（<${data.params.minTrades} 笔）`}
                      </td>
                      <td className={flag ? 'down' : ''}>{flag || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {wideVariant ? (
              <p className={`chart-hint ${wideVariant.enough ? '' : 'down'}`}>
                C 放宽两根（当前{mode === 'atr' ? 'ATR 止损止盈' : '反手模式'}）：共{' '}
                {wideVariant.result.stats.count} 笔，
                {wideVariant.enough
                  ? `达到 ${data.params.minTrades} 笔统计门槛，样本量足够`
                  : `不足 ${data.params.minTrades} 笔，样本量不足，结论仅作参考`}
                。
              </p>
            ) : null}
            <p className="chart-hint muted">{data.alignmentOverfitNote}。</p>
            <p className="chart-hint">
              点击行切换下方统计卡 / 图表标记 / 成交明细；回测区间 {dayOf(data.from)} →{' '}
              {dayOf(data.to)}（{data.bars} 根 15m，连续单段）。平均开仓间隔{' '}
              {activeMode
                ? openInterval(data.from, data.to, activeMode.stats.count).value
                : '--'}
              。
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

              <section className="strategy-chart-wrap">
                <div className="strategy-chart">
                  <ChartPanel
                    candles={history.candles}
                    config={config}
                    theme={theme}
                    colorMode={colorMode}
                    timeframe={timeframe}
                    dataVersion={history.dataVersion}
                    markers={markers}
                    markerColor={VARIANT_COLOR[active?.alignment ?? 'strict'] ?? '#4a9eff'}
                    equity={activeMode.equity}
                    onLoadOlder={history.loadOlder}
                    loadingOlder={history.loadingOlder}
                    hasOlder={history.hasOlder}
                  />
                </div>
                <p className="chart-hint">
                  {timeframe === '15m'
                    ? '实心三角 = 开仓（绿=开多 / 红=开空），空心方块 = 平仓（绿=平多 / 红=平空）；反手那一根 K 线上会同时出现平仓方块与反向开仓三角，虚线连接同一笔的持有区间。'
                    : '成交标记对应 15 分钟回测，切回 15分 周期即可看到开平仓标记。'}
                </p>
                <IndicatorBar config={config} onChange={onConfigChange} />
              </section>

              <section className="panel-block">
                <h3>
                  <ChartLine className="ui-icon" size={14} />
                  按日盈亏净值走势 · {activeMode.label}
                </h3>
                <DailyEquityChart points={activeMode.equity} />
              </section>

              <section className="panel-block">
                <h3>
                  <ListTree className="ui-icon" size={14} />
                  成交明细 · {active?.label}（<TradeCount count={trades.length} />）
                </h3>
                <p className="chart-hint muted">{data.regimeNote}</p>
                {trades.length || activeMode.floating ? (
                  <TradeTable trades={trades} floating={activeMode.floating} />
                ) : (
                  <p className="empty-hint">该变体在全周期没有成交。</p>
                )}
              </section>
            </>
          ) : null}
        </>
      ) : null}

      <p className="disclaimer">
        全周期单段回测（{days} 天连续，不做训练/验证切分）：交易所历史 15m 与 1h 已收盘 K 线逐根回放，
        按收盘价成交：固定本金 100,000 USDT，每笔开仓名义固定 10,000 USDT（1 倍杠杆，不加杠杆倍数，
        不按盈亏复利），单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费；开仓、平仓各按
        10,000 USDT 名义 × 0.05% = 5 USDT 收取（双边共 10 USDT，反手按平仓 + 开仓两笔分别计费）；
        盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另标浮动，不包含滑点与资金费率。每笔只用
        当时及之前已收盘的数据；数据末尾未平的仓位按最后收盘价计浮动，不计入已平仓笔数与胜率。
        结果仅用于评估规则，不构成任何投资建议。
        {data ? ` ${data.regimeOverfitNote}。` : ''}
      </p>
    </div>
  );
}
