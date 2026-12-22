import { useCallback, useEffect, useRef, useState } from 'react';
import type { ColorMode, Theme } from '@/features/market/lib/chartTheme';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import { VIEW_TABS, type TechItem } from '@/features/market/lib/views';
import { IndicatorBar } from '@/features/market/components/IndicatorBar';
import { ChartPanel } from '@/features/market/components/ChartPanel';
import { useChartHistory } from '@/features/market/hooks/useChartHistory';
import { DailyEquityChart } from '@/features/backtest/DailyEquityChart';
import { buildChartMarkers } from '@/features/backtest/markers';
import {
  ExitModeTabs,
  REGIME_LABEL,
  StatsCards,
  StatusPanel,
  TradeCount,
  TradeTable,
} from '@/features/backtest/ui';
import type { Candle, Timeframe } from '@/types/market';
import type { ExitMode } from '@/types/backtest';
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
  const days = 365;
  const backtest = useBacktest(days);
  // 规则说明复用实时总览里的元数据，避免前后端文案漂移
  const overview = useSignals();
  const meta = overview.data?.strategies.find((item) => item.id === strategy);
  const title = FALLBACK[strategy];
  const [mode, setMode] = useState<ExitMode>('atr');
  // 技术项来自 views.ts，与后端 strategies.ts 实际计算的指标一一对应
  const tech = VIEW_TABS.find((tab) => tab.id === strategy)?.tech ?? [];

  /** 技术项解释卡片：与成交标记卡片同一套交互（稳定停留、可移入、延迟隐藏） */
  const [techTip, setTechTip] = useState<{
    item: TechItem;
    x: number;
    y: number;
  } | null>(null);
  const techTimer = useRef(0);

  const cancelTechHide = useCallback(() => {
    if (techTimer.current) {
      window.clearTimeout(techTimer.current);
      techTimer.current = 0;
    }
  }, []);

  const scheduleTechHide = useCallback(() => {
    cancelTechHide();
    techTimer.current = window.setTimeout(() => {
      techTimer.current = 0;
      setTechTip(null);
    }, 200);
  }, [cancelTechHide]);

  const openTechTip = useCallback(
    (item: TechItem, target: HTMLElement) => {
      if (!item.id) return;
      cancelTechHide();
      const rect = target.getBoundingClientRect();
      const width = 360;
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      const top = Math.min(rect.bottom + 8, window.innerHeight - 240);
      setTechTip({ item, x: left, y: Math.max(12, top) });
    },
    [cancelTechHide],
  );

  // 切换策略时收起旧卡片，避免文字与新策略不匹配
  useEffect(() => {
    setTechTip(null);
  }, [strategy]);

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
  const markers =
    active && timeframe === '15m'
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
      <header className="strategy-head">
        <div className="strategy-title">
          <h2>{meta?.label ?? title.label}</h2>
          <span className="strategy-tag">15m · 回测 {days} 天</span>
          <span className="strategy-tag">多空双向</span>
          <span className={`strategy-tag regime-${regime}`}>
            适用市况：{REGIME_LABEL[regime]}
          </span>
          {backtest.data ? (
            <span className="strategy-tag muted">
              {backtest.data.bars} 根 · {new Date(backtest.data.from).toISOString().slice(0, 10)} →{' '}
              {new Date(backtest.data.to).toISOString().slice(0, 10)}
            </span>
          ) : null}
        </div>
        <p className="strategy-desc">{meta?.description ?? title.desc}</p>
        <div className="strategy-tech">
          <span className="strategy-tech-title">技术项</span>
          {tech.map((item) => {
            const key = item.indicator;
            if (!key) {
              return (
                <span
                  className="tech-chip static"
                  key={item.label}
                  onMouseEnter={(event) => openTechTip(item, event.currentTarget)}
                  onMouseLeave={scheduleTechHide}
                >
                  {item.label}
                </span>
              );
            }
            const activeChip = config[key].enabled;
            return (
              <button
                type="button"
                key={item.label}
                className={`tech-chip ${activeChip ? 'active' : ''}`}
                onMouseEnter={(event) => openTechTip(item, event.currentTarget)}
                onMouseLeave={scheduleTechHide}
                onClick={() =>
                  onConfigChange({
                    ...config,
                    [key]: { ...config[key], enabled: true },
                  })
                }
              >
                {item.label}
              </button>
            );
          })}
        </div>
        <div className="strategy-foot">
          <div className="rule-groups">
            <section className="rule-group">
              <span className="rule-group-title">开仓依据</span>
              <ul className="rule-list">
                {(meta?.rules ?? title.rules).map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
              </ul>
            </section>
            <section className="rule-group">
              <span className="rule-group-title exit">平仓依据</span>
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
              1 年
            </button>
          </div>
        </div>

        <div className="strategy-foot">
          <ExitModeTabs
            value={mode}
            onChange={setMode}
            modes={
              backtest.data?.modes ?? {
                atr: { label: 'ATR 止损止盈', note: 'ATR 止损 + ATR 止盈 + 超时' },
                reverse: { label: '反手模式', note: '无止损止盈，反向信号即反手' },
              }
            }
          />
          <span className="strategy-tag muted">
            {backtest.data?.modes[mode].note ?? '切换口径后，统计卡 / 盈亏净值副图 / 成交明细 / K 线标记一起切换'}
          </span>
        </div>
      </header>

      {backtest.isLoading ? (
        <div className="backtest-loading">
          正在拉取 {days} 天 15m 已收盘历史并逐根回放，首次约 15–40 秒；之后每根新 K
          线收盘自动重算…
        </div>
      ) : null}

      {backtest.error ? (
        <div className="backtest-loading error">
          回测失败：{(backtest.error as Error).message}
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
                markerColor={MARKER_COLOR[strategy]}
                equity={active.equity}
                onLoadOlder={history.loadOlder}
                loadingOlder={history.loadingOlder}
                hasOlder={history.hasOlder}
              />
            </div>
            <p className="chart-hint">
              {timeframe === '15m'
                ? '多空双向：实心三角 = 开仓（绿=开多 / 红=开空），空心方块 = 平仓，虚线连接同一笔的持有区间；悬停标记可看开仓依据与平仓原因。'
                : '成交标记对应 15 分钟回测，切回 15分 周期即可看到开平仓标记。'}
            </p>
            <IndicatorBar config={config} onChange={onConfigChange} />
          </section>

          <section className="panel-block">
            <h3>按日盈亏净值走势 · {active.label}</h3>
            <DailyEquityChart points={active.equity} />
          </section>

          <section className="panel-block">
            <h3>
              成交明细 · {active.label}（<TradeCount count={trades.length} />）
            </h3>
            {backtest.data ? (
              <p className="chart-hint muted">{backtest.data.regimeNote}</p>
            ) : null}
            {trades.length || active.floating ? (
              <TradeTable trades={trades} floating={active.floating} />
            ) : (
              <p className="empty-hint">该区间没有成交。</p>
            )}
          </section>
        </>
      ) : null}

      <p className="disclaimer">
        回测使用交易所历史 15m 已收盘 K 线逐根回放，按收盘价成交：固定本金 100,000 USDT，每笔开仓名义固定
        10,000 USDT（1 倍杠杆，不加杠杆倍数，不按盈亏复利），单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷
        开仓价 × 10,000 − 手续费；开仓、平仓各按 10,000 USDT 名义 × 0.05% = 5 USDT 收取（双边共 10
        USDT，反手按平仓 + 开仓两笔分别计费）；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另标浮动，
        不包含滑点与资金费率；结果仅用于评估规则，不构成任何投资建议。
        {backtest.data ? ` ${backtest.data.regimeOverfitNote}。` : ''}
      </p>

      {techTip && techTip.item.id ? (
        <div
          className="tech-tip"
          style={{ left: techTip.x, top: techTip.y }}
          onMouseEnter={cancelTechHide}
          onMouseLeave={scheduleTechHide}
        >
          <div className="tech-tip-head">
            <b>{TECH_DOCS[techTip.item.id].name}</b>
            <span className="tech-tip-label">{techTip.item.label}</span>
          </div>
          <p className="tech-tip-role">{TECH_DOCS[techTip.item.id].role}</p>
          <div className="tech-tip-section">
            <span>计算方法</span>
            <p>{TECH_DOCS[techTip.item.id].formula}</p>
          </div>
          <div className="tech-tip-section">
            <span>本策略用法</span>
            <p>{techUsage(techTip.item.id, strategy)}</p>
          </div>
          <div className="tech-tip-section">
            <span>当前参数</span>
            <p>{TECH_DOCS[techTip.item.id].params(config)}</p>
          </div>
          <span className="tech-tip-foot">
            {techTip.item.indicator
              ? config[techTip.item.indicator].enabled
                ? '图表已开启该指标'
                : '点击芯片可在图表开启该指标'
              : '该指标没有独立图表开关'}
          </span>
        </div>
      ) : null}
    </div>
  );
}
