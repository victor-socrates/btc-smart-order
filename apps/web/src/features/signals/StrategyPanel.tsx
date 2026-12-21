import { useCallback, useEffect, useRef, useState } from 'react';
import type { ColorMode, Theme } from '@/features/market/lib/chartTheme';
import { fixed, fixedSigned } from '@/features/market/lib/format';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import { VIEW_TABS, type TechItem } from '@/features/market/lib/views';
import { IndicatorBar } from '@/features/market/components/IndicatorBar';
import { ChartPanel, type ChartMarker } from '@/features/market/components/ChartPanel';
import type { Candle, Timeframe } from '@/types/market';
import type {
  BacktestStrategyResult,
  BacktestTrade,
  PaperStats,
  StrategyId,
} from '@/types/signals';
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

const STRATEGY_TITLE: Record<
  StrategyId,
  { label: string; desc: string; rules: string[]; exits: string[] }
> = {
  A: {
    label: '策略 A · 反转共振',
    desc: '震荡市里做超买超卖回归：多个指标家族同向共振才进场，ADX<25 才允许交易。',
    rules: [
      'ADX(14) < 25 才允许交易',
      'BOLL / RSI / KDJ / MACD / CCI / 量能 六个指标投票，≥3 命中且覆盖 ≥2 家族',
      '只用已收盘的 15m K 线，盘中不触发',
    ],
    exits: [
      '止损：最低价触及 开仓价 − 1.2×ATR(14) 时按止损价平仓',
      '止盈：最高价触及 开仓价 + 1.8×ATR(14) 时按止盈价平仓',
      '超时：持有满 12 根 15m（3 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因指标转弱提前离场，也没有反向信号平仓',
    ],
  },
  B: {
    label: '策略 B · 趋势回调',
    desc: '顺着趋势等回调：EMA20/60 定方向，回踩均线不破 + MACD 零轴上金叉 + 量能放大时进场。',
    rules: [
      'EMA20 > EMA60 且 ADX(14) ≥ 20 才做多（反之为做空）',
      '趋势成立 / 回踩不破 / MACD 金叉 / KDJ 金叉 / 放量 五项投票，≥3 命中',
      '只用已收盘的 15m K 线',
    ],
    exits: [
      '止损：最低价触及 开仓价 − 1.5×ATR(14) 时按止损价平仓',
      '止盈：最高价触及 开仓价 + 3×ATR(14) 时按止盈价平仓',
      '超时：持有满 16 根 15m（4 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因 EMA 死叉或指标转弱提前离场',
    ],
  },
  C: {
    label: '策略 C · 趋势分类 MA/EMA/BBI',
    desc: 'MA(5,20)、EMA(12,26)、BBI(3,6,12,24) 三个趋势系统同向时给行情归类为多头，并在出现上穿的那根顺势做多。',
    rules: [
      'BBI = (MA3 + MA6 + MA12 + MA24) / 4',
      '多头分类：收盘 > BBI，且 MA5 > MA20，且 EMA12 > EMA26',
      '本根出现上穿：收盘突破 BBI / MA5 上穿 MA20 / EMA12 上穿 EMA26 任一',
      'ADX(14) ≥ 18 才允许进场',
    ],
    exits: [
      '止损：最低价触及 开仓价 − 2×ATR(14) 时按止损价平仓',
      '止盈：最高价触及 开仓价 + 4×ATR(14) 时按止盈价平仓',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因均线重新跌破或趋势分类翻转提前离场',
    ],
  },
  D: {
    label: '策略 D · 形态（Ichimoku / Alligator / TD）',
    desc: '三个形态/结构系统一起投票：一目均衡表看多空结构，鳄鱼线看趋势是否张口，TD 序列看是否衰竭，命中两个以上才做多。',
    rules: [
      '一目：收盘站上云层（先行带 A/B），且转换线 > 基准线',
      '鳄鱼线：唇 > 齿 > 颚，且张口宽度 > 0.1×ATR',
      'TD：买入结构 9 或 Countdown 13 完成',
      '三项命中 ≥2 才进场，只做多',
    ],
    exits: [
      '止损：最低价触及 开仓价 − 2×ATR(14) 时按止损价平仓',
      '止盈：最高价触及 开仓价 + 4×ATR(14) 时按止盈价平仓',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因跌回云层或鳄鱼线闭口提前离场',
    ],
  },
  E: {
    label: '策略 E · 通道（BOLL / DC / KC / ENE / SAR）',
    desc: '五个通道系统一起盯突破：BOLL、唐奇安、肯特纳、轨道线上轨加上 SAR 翻多，两个以上成立且本根有新突破时做多。',
    rules: [
      'BOLL(20,2)：收盘突破上轨',
      'DC 唐奇安(20)：收盘突破 20 根最高价',
      'KC 肯特纳：收盘突破 EMA20 + 2×ATR',
      'ENE 轨道：收盘突破 MA20 × 1.02',
      'SAR：本根由空翻多',
      '五项命中 ≥2 且至少一项本根新突破，只做多',
    ],
    exits: [
      '止损：最低价触及 开仓价 − 2×ATR(14) 时按止损价平仓',
      '止盈：最高价触及 开仓价 + 4×ATR(14) 时按止盈价平仓',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因跌回通道内或 SAR 翻空提前离场',
    ],
  },
  F: {
    label: '策略 F · 量价（VPVR / 筹码 / 大单 / 深度）',
    desc: '从成交量结构里找主力痕迹：VPVR 价值区、筹码获利盘、大额成交、主力大单净流入、买盘承接深度五个维度投票，三项以上成立且本根有新变化时做多。',
    rules: [
      'VPVR：滚动 96 根按价格分 24 桶，收盘站上价值区上沿 VAH',
      '筹码：480 根成本分布，获利盘比例 > 50%',
      '大额成交：单根量 ≥ 3× 20 根均量且收在上半区',
      '主力大单：12 根内放量 ≥2× 的大单净额由负转正',
      '全量深度代理：12 根买盘承接占比 > 60% 且走强',
      '五项命中 ≥3 且至少一项本根新发生，只做多',
    ],
    exits: [
      '止损：最低价触及 开仓价 − 2×ATR(14) 时按止损价平仓',
      '止盈：最高价触及 开仓价 + 4×ATR(14) 时按止盈价平仓',
      '超时：持有满 24 根 15m（6 小时）按当根收盘价平仓',
      '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
      '不因跌回价值区或大单净额转负提前离场',
    ],
  },
};

const pad = (value: number) => String(value).padStart(2, '0');

function formatTime(ts: number) {
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '--';
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

const SIDE_LABEL = { long: '多', short: '空' } as const;
const REASON_LABEL = { tp: '止盈', sl: '止损', timeout: '超时' } as const;

function StatsCards({
  stats,
  balance,
}: {
  stats: PaperStats;
  balance: number;
}) {
  const startBalance = 10_000;
  const totalPct = ((balance - startBalance) / startBalance) * 100;
  const tone = stats.netPnl >= 0 ? 'up' : 'down';

  const items = [
    { label: '回测净值', value: fixed(balance, 2), hint: `初始 ${startBalance}` },
    {
      label: '累计盈亏',
      value: fixedSigned(stats.netPnl, 2),
      hint: `${fixedSigned(totalPct, 2)}%`,
      tone,
    },
    { label: '胜率', value: `${fixed(stats.winRate, 1)}%`, hint: `${stats.wins} 胜 / ${stats.losses} 负` },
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

function toMarkers(result: BacktestStrategyResult): ChartMarker[] {
  return result.trades.map((trade) => ({
    id: trade.id,
    side: trade.side,
    entryTs: trade.entryTs,
    entryPrice: trade.entryPrice,
    exitTs: trade.exitTs,
    exitPrice: trade.exitPrice,
    pnl: trade.pnl,
  }));
}

function TradeRows({ trades }: { trades: BacktestTrade[] }) {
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
        </tr>
      </thead>
      <tbody>
        {trades.map((trade) => (
          <tr key={trade.id}>
            <td>{formatTime(trade.entryTs)}</td>
            <td>{formatTime(trade.exitTs)}</td>
            <td>
              <span className={`side-badge ${trade.side}`}>{SIDE_LABEL[trade.side]}</span>
            </td>
            <td>{fixed(trade.entryPrice, 1)}</td>
            <td>{fixed(trade.exitPrice, 1)}</td>
            <td className={trade.pnl >= 0 ? 'up' : 'down'}>
              {fixedSigned(trade.pnl, 2)}
            </td>
            <td>{REASON_LABEL[trade.reason]}</td>
            <td>{trade.barsHeld}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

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
  const title = STRATEGY_TITLE[strategy];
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
  const markers = result && timeframe === '15m' ? toMarkers(result) : undefined;
  const recentTrades = result ? [...result.trades].reverse().slice(0, 20) : [];

  return (
    <div className="strategy-page">
      <header className="strategy-head">
        <div className="strategy-title">
          <h2>{meta?.label ?? title.label}</h2>
          <span className="strategy-tag">15m · 回测 {days} 天</span>
          <span className="strategy-tag">仅做多</span>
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
            const active = config[key].enabled;
            return (
              <button
                type="button"
                key={item.label}
                className={`tech-chip ${active ? 'active' : ''}`}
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
                {(meta?.exits ?? title.exits).map((rule) => (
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
      </header>

      {backtest.isLoading ? (
        <div className="backtest-loading">
          正在拉取 {days} 天 15m 历史并逐根回放，首次约 15–40 秒（结果缓存 30 分钟）…
        </div>
      ) : null}

      {backtest.error ? (
        <div className="backtest-loading error">
          回测失败：{(backtest.error as Error).message}
        </div>
      ) : null}

      {result ? (
        <>
          <StatsCards stats={result.stats} balance={result.balance} />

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
                markerColor={MARKER_COLOR[strategy]}
              />
            </div>
            <p className="chart-hint">
              {timeframe === '15m'
                ? '当前只回放做多信号：三角箭头 = 开多，方块 = 平仓（绿=盈利 / 红=亏损），虚线连接同一笔交易的持有区间。'
                : '成交标记对应 15 分钟回测，切回 15分 周期即可看到开平仓标记。'}
            </p>
            <IndicatorBar config={config} onChange={onConfigChange} />
          </section>

          <section className="panel-block">
            <h3>
              成交明细（最近 {recentTrades.length} 笔 / 共 {result.trades.length} 笔）
            </h3>
            {recentTrades.length ? (
              <TradeRows trades={recentTrades} />
            ) : (
              <p className="empty-hint">该区间没有成交。</p>
            )}
          </section>
        </>
      ) : null}

      <p className="disclaimer">
        回测使用交易所历史 15m K 线逐根回放，按收盘价成交、双边手续费 0.05%、单笔风险 0.5% 计算，
        不包含滑点与资金费率；结果仅用于评估规则，不构成任何投资建议。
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
