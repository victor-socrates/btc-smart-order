import { useMemo, useState } from 'react';
import {
  ArrowUpDown,
  ChevronDown,
  Clock,
  Database,
  Info,
  Layers,
  LoaderCircle,
  LogIn,
  ShieldAlert,
  TriangleAlert,
} from 'lucide-react';
import { Tooltip } from '@/components/Tooltip';
import { IndicatorBar } from '@/features/market/components/IndicatorBar';
import {
  ChartPanel,
  type ChartMarker,
  type ChartOrderLevel,
} from '@/features/market/components/ChartPanel';
import { useChartHistory } from '@/features/market/hooks/useChartHistory';
import { DailyEquityChart } from '@/features/backtest/DailyEquityChart';
import { buildChartMarkers } from '@/features/backtest/markers';
import type { ColorMode, Theme } from '@/features/market/lib/chartTheme';
import { fixed, fixedSigned, openInterval } from '@/features/market/lib/format';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import { VIEW_TABS, type TechItem } from '@/features/market/lib/views';
import { TECH_DOCS, techUsage } from '@/features/signals/techInfo';
import {
  SIDE_LABEL,
  StatsCards,
  StatusPanel,
  TradeSectionTitle,
  dayOf,
} from '@/features/backtest/ui';
import type { Candle, Timeframe } from '@/types/market';
import type {
  MartingaleMarginMode,
  MartingaleResponse,
  MartingaleResult,
  MartingaleScheme,
  MartingaleSchemeId,
} from '@/types/custom';
import type { MartingaleTakeProfitTier } from '@/api/custom';
import { useMartingale } from './hooks/useMartingale';
import { MartingaleTradeTable } from './MartingaleTradeTable';

const TP_OPTIONS: MartingaleTakeProfitTier[] = [0.8, 1, 2, 3];
const TP_STORAGE_KEY = 'btc-smart-order:martingale-tp';

function readStoredTakeProfit(): MartingaleTakeProfitTier {
  try {
    const raw = window.localStorage.getItem(TP_STORAGE_KEY);
    const value = Number(raw);
    if ((TP_OPTIONS as number[]).includes(value)) {
      return value as MartingaleTakeProfitTier;
    }
  } catch {
    // 隐私模式或禁用 localStorage 时退回默认档位
  }
  return 0.8;
}

interface Props {
  candles: Candle[];
  dataVersion: number;
  timeframe: Timeframe;
  config: IndicatorConfig;
  onConfigChange: (config: IndicatorConfig) => void;
  theme: Theme;
  colorMode: ColorMode;
  schemeId: MartingaleSchemeId;
  onSchemeChange: (id: MartingaleSchemeId) => void;
}

const MARKER_COLOR: Record<MartingaleSchemeId, string> = {
  M1: '#f0a020',
  M2: '#26a380',
  M3: '#4a9eff',
  M4: '#a06bff',
  M4R: '#5cc8ff',
  M5: '#ff6b9d',
};

const WATERMARK = '合约马丁格尔';

/**
 * 展示层订单阶梯（按图示）：初始订单 + 加仓单 #1–#7 共 8 层，
 * 第 k 张加仓单 = 首单价 × (1 ∓ 0.5% × k)。逆势向下 / 空头向上，
 * 反马丁（pyramiding）沿盈利方向镜像。
 * 算法仍按各方案自身的固定 1% / ATR / 反马丁 2% 间距与层数回测，这里只做图表示意。
 */
const DISPLAY_GRID_PCT = 0.005;
const DISPLAY_GRID_LAYERS = 8;

function buildOrderLadder(
  firstEntryPrice: number,
  side: 'long' | 'short',
  pyramiding: boolean,
): ChartOrderLevel[] {
  const long = side === 'long';
  const direction = pyramiding ? (long ? 1 : -1) : long ? -1 : 1;

  return Array.from({ length: DISPLAY_GRID_LAYERS }, (_, index) => {
    if (index === 0) {
      return { label: '初始订单', price: firstEntryPrice, filled: true };
    }
    return {
      label: `加仓单 #${index}`,
      price: firstEntryPrice * (1 + direction * DISPLAY_GRID_PCT * index),
      filled: true,
    };
  });
}

/** 候选对比用：总开仓次数（首单 + 加仓单，含未平仓）与累计手续费（未平仓只计已发生的开仓 / 加仓费） */
function summarizeOrdersAndFees(
  result: MartingaleResult,
  feeRate: number,
): { orders: number; rounds: number; fees: number; floatingCloseFee: number } {
  let orders = 0;
  let fees = 0;
  for (const trade of result.trades) {
    orders += trade.layers;
    fees += trade.fee;
  }
  const floating = result.floating;
  let floatingCloseFee = 0;
  if (floating) {
    orders += floating.layers;
    fees += floating.layerDetails.reduce((sum, layer) => sum + layer.fee, 0);
    floatingCloseFee = floating.qty * floating.lastPrice * feeRate;
  }
  return {
    orders,
    rounds: result.trades.length + (floating ? 1 : 0),
    fees,
    floatingCloseFee,
  };
}

function paramLine(scheme: MartingaleScheme): string {
  const p = scheme.params;
  const spacing = p.spacingType === 'grid'
    ? `图示网格 ${fixed((p.spacingPct ?? 0) * 100, 2)}% × k（初始订单 + ${p.maxLayers - 1} 张加仓单）`
    : p.spacingType === 'fixed'
      ? `固定 ${fixed((p.spacingPct ?? 0) * 100, 2)}%`
      : `${fixed(p.atrMultiple ?? 0, 2)}×ATR(14)`;
  return [
    `${p.leverage}x ${p.marginMode === 'cross' ? '全仓' : '逐仓'}`,
    `每轮保证金预算 ${fixed(p.marginBudget, 0)} USDT`,
    `初始订单名义 ${fixed(p.baseNotional, 2)} USDT`,
    `${p.pyramiding ? '盈利方向加仓' : '不利方向加仓'} ${p.multiplier}x`,
    `共 ${p.maxLayers} 层`,
    spacing,
    `止盈 ${fixed(p.takeProfitPct * 100, 2)}%`,
    p.stopLossPct !== null
      ? `硬止损 ${fixed(p.stopLossPct * 100, 2)}%`
      : '无硬止损（强平兜底）',
    p.trendFilter
      ? p.reversalOnTrend
        ? 'EMA20/60 趋势过滤 + 交叉立即反手'
        : 'EMA20/60 趋势过滤'
      : '固定做多',
  ].join(' · ');
}

function RiskCard({
  label,
  value,
  hint,
  tip,
  tone,
}: {
  label: string;
  value: string;
  hint: string;
  tip: string;
  tone?: 'up' | 'down';
}) {
  return (
    <div className="stat-card">
      <span className="stat-card-label">
        {label}
        <Tooltip title={label} meta="口径" content={tip} focusable>
          <Info
            className="ui-icon stat-card-tip"
            size={12}
            aria-label={`${label}说明`}
          />
        </Tooltip>
      </span>
      <span className={`stat-card-value ${tone ?? ''}`}>{value}</span>
      <span className="stat-card-hint">{hint}</span>
    </div>
  );
}

export function MartingaleView({
  candles,
  dataVersion,
  timeframe,
  config,
  onConfigChange,
  theme,
  colorMode,
  schemeId,
  onSchemeChange,
}: Props) {
  const [marginMode, setMarginMode] = useState<MartingaleMarginMode>('isolated');
  const [layers, setLayers] = useState<5 | 8 | 10>(5);
  const [takeProfitTier, setTakeProfitTier] =
    useState<MartingaleTakeProfitTier>(readStoredTakeProfit);
  const backtest = useMartingale(marginMode, layers, takeProfitTier);
  const updateTakeProfitTier = (next: MartingaleTakeProfitTier) => {
    setTakeProfitTier(next);
    try {
      window.localStorage.setItem(TP_STORAGE_KEY, String(next));
    } catch {
      // 忽略存储不可用
    }
  };
  const data: MartingaleResponse | null = backtest.data ?? null;
  const days = data?.days ?? null;
  const [detailsOpen, setDetailsOpen] = useState(true);
  const isCross = marginMode === 'cross';
  const marginLabel = isCross ? '全仓' : '逐仓';
  const marginModeLabel = isCross ? '全仓模式' : '逐仓模式';

  const tech = VIEW_TABS.find((tab) => tab.id === schemeId)?.tech ?? [];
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
        { label: '本方案用法', content: techUsage(id, schemeId) },
        { label: '当前参数', content: doc.params(config) },
      ],
      footer: key
        ? config[key].enabled
          ? '图表已开启该指标'
          : '点击芯片可在图表开启该指标'
        : '该指标没有独立图表开关',
    };
  };

  const schemes = data?.schemes ?? [];
  const active =
    schemes.find((scheme) => scheme.id === schemeId) ?? schemes[0] ?? null;
  const activeId = active?.id ?? schemeId;
  const activeResult = active?.result ?? null;
  const risk = activeResult?.risk ?? null;

  const history = useChartHistory({
    candles,
    dataVersion,
    timeframe,
    resetKey: `custom-${schemeId}`,
    targetTs: data?.from ?? null,
  });

  const markers: ChartMarker[] | undefined = useMemo(() => {
    if (!activeResult) return undefined;
    const base = buildChartMarkers(
      activeResult.trades,
      activeResult.floating,
      activeResult.status?.barTs ?? data?.barTs ?? null,
    );
    const pyramiding = Boolean(active?.params.pyramiding);
    const tradeById = new Map(
      activeResult.trades.map((trade) => [trade.id, trade]),
    );
    const open = activeResult.floating;
    const openId = open ? `open-${open.side}-${open.entryTs}` : null;

    return base.map((marker) => {
      const trade = tradeById.get(marker.id);
      const isOpen = marker.id === openId;
      const firstEntryPrice =
        trade?.firstEntryPrice ??
        (isOpen ? open?.firstEntryPrice : undefined);
      if (typeof firstEntryPrice !== 'number') return marker;
      return {
        ...marker,
        orderLadder: buildOrderLadder(
          firstEntryPrice,
          marker.side,
          pyramiding,
        ),
      };
    });
  }, [activeResult, active?.params, data?.barTs]);

  const trades = activeResult ? activeResult.trades : [];
  const floating = activeResult?.floating ?? null;
  const stats = activeResult?.stats ?? null;

  const selectScheme = (scheme: MartingaleScheme) => {
    if (scheme.id !== activeId) onSchemeChange(scheme.id);
  };

  return (
    <div className="strategy-page">
      <header className="strategy-head">
        <div className="strategy-title">
          <h2>
            <ShieldAlert className="ui-icon" size={16} />
            {WATERMARK}
            {active ? ` · ${active.shortLabel}` : ''}
          </h2>
          <div className="strategy-actions">
            <span className="strategy-tag muted margin-mode-tag">
              <ShieldAlert className="ui-icon" size={11} />
              <select
                className="margin-mode-select"
                aria-label="保证金模式"
                value={marginMode}
                onChange={(event) =>
                  setMarginMode(event.target.value as MartingaleMarginMode)
                }
              >
                <option value="isolated">逐仓</option>
                <option value="cross">全仓模式</option>
              </select>
              <ChevronDown
                className="ui-icon margin-mode-caret"
                size={10}
                aria-hidden="true"
              />
              {data?.params.leverage ?? 10}x · 每轮保证金{' '}
              {fixed(data?.params.marginBudget ?? 10_000, 0)} USDT · 层数{' '}
              <select
                className="margin-mode-select"
                aria-label="最大层数"
                value={layers}
                onChange={(event) =>
                  setLayers(Number(event.target.value) as 5 | 8 | 10)
                }
              >
                <option value={5}>5</option>
                <option value={8}>8</option>
                <option value={10}>10</option>
              </select>
              <ChevronDown
                className="ui-icon margin-mode-caret"
                size={10}
                aria-hidden="true"
              />
              · 止盈{' '}
              <select
                className="margin-mode-select"
                aria-label="固定止盈比例"
                value={takeProfitTier}
                onChange={(event) =>
                  updateTakeProfitTier(
                    Number(event.target.value) as MartingaleTakeProfitTier,
                  )
                }
              >
                {TP_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}%
                  </option>
                ))}
              </select>
              <ChevronDown
                className="ui-icon margin-mode-caret"
                size={10}
                aria-hidden="true"
              />
            </span>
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
              15m 交易 · 逐根回放
            </span>
            <span className="strategy-tag">
              <Database className="ui-icon" size={11} />
              全周期单段两年{days ? `（${days} 天）` : '（2025-01-01 起全部）'}
            </span>
            <span className="strategy-tag">
              <ArrowUpDown className="ui-icon" size={11} />
              {active?.params.trendFilter
                ? active.params.reversalOnTrend
                  ? '多空双向（EMA20/60 交叉反手）'
                  : '多空双向（EMA20/60）'
                : '固定做多'}
            </span>
            <span className="strategy-tag">
              <Layers className="ui-icon" size={11} />
              图表示意：初始订单 + 加仓单 #1–#7 · 0.5% 线性网格
            </span>
            <span className="strategy-tag regime-both">
              <ShieldAlert className="ui-icon" size={11} />
              风险建模：保证金占用 / 强平价 / 最大浮亏 / 爆仓
            </span>
            {data ? (
              <span className="strategy-tag muted">
                <Database className="ui-icon" size={11} />
                {data.bars} 根 15m · {dayOf(data.from)} → {dayOf(data.to)} ·{' '}
                {data.source}
              </span>
            ) : null}
          </div>
        ) : null}
        {detailsOpen ? (
          <>
            <p className="strategy-desc">
              {data?.research.summary ??
                `合约马丁格尔 5 套方案在同一口径下回测对比：M1 经典等距 2x、M2 温和 1.5x、M3 ATR 动态间距、M4 趋势过滤 2x、M5 反马丁盈利加仓，各方案按自身间距与层数回测；图表 hover 到开仓点的 8 层 0.5% 阶梯仅作展示示意。本金 100,000 USDT、${marginLabel} ${data?.params.leverage ?? 10}x、每轮保证金预算 10,000 USDT、双边 taker 0.05%、按 8 小时结算点逐期计资金费；数据取 2025-01-01 之后全部 15m 已收盘 K 线。`}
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
            {active ? (
              <div className="strategy-foot">
                <div className="rule-groups">
                  <section className="rule-group">
                    <span className="rule-group-title">
                      <LogIn className="ui-icon" size={11} />
                      当前方案规则 · {active.label}
                    </span>
                    <ul className="rule-list">
                      {active.rules.map((rule) => (
                        <li key={rule}>{rule}</li>
                      ))}
                      {active.riskNotes.map((note) => (
                        <li key={note}>{note}</li>
                      ))}
                    </ul>
                  </section>
                </div>
              </div>
            ) : null}
            {data ? (
              <p className="chart-hint">
                参数：固定本金 {data.params.principal} USDT ·{' '}
                {isCross ? '全仓模式（账户权益共同担保）杠杆' : '逐仓杠杆'}{' '}
                {data.params.leverage}x · 每轮保证金预算 {data.params.marginBudget} USDT ·
                最大层数 {data.params.layers} 层 · 固定止盈{' '}
                {Number((data.params.takeProfitPct * 100).toFixed(2))}% · 维持保证金率{' '}
                {(data.params.maintenanceMarginRate * 100).toFixed(1)}% ·
                taker 手续费 {(data.params.feeRate * 100).toFixed(2)}% ·
                ATR({data.params.atrPeriod}) · EMA({data.params.emaFast},{' '}
                {data.params.emaSlow}) · 前 {data.params.warmupBars} 根仅预热 · 资金费{' '}
                {data.params.fundingInterval} 结算
              </p>
            ) : null}
          </>
        ) : null}
      </header>

      {backtest.isLoading ? (
        <div className="backtest-loading">
          <LoaderCircle className="ui-icon animate-spin" size={14} />
          <span>
            正在按「{marginModeLabel} · 最多 {layers} 层 · 止盈 {takeProfitTier}%」拉取
            2025-01-01 至今的全部 15m 已收盘历史与资金费率，并逐根回放 6
            套合约马丁方案（含 M4 反手变体 M4R、逐层加仓、强平、保证金占用与最大浮亏统计），首次约 30–90
            秒；之后每根新 K 线收盘自动重算…
          </span>
        </div>
      ) : null}

      {backtest.error ? (
        <div className="backtest-loading error">
          <TriangleAlert className="ui-icon" size={14} />
          <span>回测失败：{(backtest.error as Error).message}</span>
        </div>
      ) : null}

      {data && activeResult && risk && stats && active ? (
        <>
          <section className="panel-block">
            <h3>
              候选方案对比 · 共 {schemes.length} 套（点击行切换下方方案说明 / 风险指标 / 图表 /
              成交明细）
            </h3>
            <div className="martingale-table-wrap">
              <table className="trades-table martingale-compare-table">
                <thead>
                  <tr>
                    <th>方案</th>
                    <th>类型</th>
                    <th>倍数 / 层数</th>
                    <th>总开仓次数</th>
                    <th>峰值保证金</th>
                    <th>爆仓</th>
                    <th>最大浮亏</th>
                    <th>净盈亏</th>
                    <th>盈亏净值</th>
                    <th>胜率</th>
                    <th>盈亏比</th>
                    <th>最大回撤</th>
                    <th>累计资金费</th>
                    <th>手续费</th>
                    <th>风险结论</th>
                  </tr>
                </thead>
                <tbody>
                  {schemes.map((scheme) => {
                    const r = scheme.result;
                    const st = r.stats;
                    const k = r.risk;
                    const orderStat = summarizeOrdersAndFees(r, data.params.feeRate);
                    const isActive = scheme.id === activeId;
                    const risky = k.liquidations > 0 || st.netPnl <= 0;
                    const verdictParts = [
                      k.liquidations > 0
                        ? `爆仓 ${k.liquidations} 次`
                        : '无爆仓',
                      st.netPnl <= 0 ? '全周期亏损' : '全周期盈利',
                      k.stopLosses > 0 ? `止损 ${k.stopLosses} 次` : null,
                      k.reversals > 0 ? `反手 ${k.reversals} 次` : null,
                    ].filter(Boolean);
                    return (
                      <tr
                        key={scheme.id}
                        className={`combo-row ${isActive ? 'selected' : ''}`}
                        onClick={() => selectScheme(scheme)}
                      >
                        <td title={scheme.summary}>
                          {isActive ? '★ ' : ''}
                          {scheme.label}
                        </td>
                        <td>{scheme.category}</td>
                        <td>
                          {scheme.params.multiplier}x · {scheme.params.maxLayers} 层
                        </td>
                        <td
                          title={`首单 + 加仓单合计 ${orderStat.orders} 笔（含未平仓），对应 ${orderStat.rounds} 轮`}
                        >
                          {orderStat.orders}
                          <span className="martingale-cell-sub">
                            {' '}
                            · {orderStat.rounds} 轮
                          </span>
                        </td>
                        <td>
                          {fixed(k.peakMarginUsed, 0)}
                          <span className="martingale-cell-sub">
                            {' '}
                            / {fixed(k.peakMarginRatioPct, 1)}%
                          </span>
                        </td>
                        <td className={k.liquidations > 0 ? 'down' : ''}>
                          {k.liquidations} 次
                          <span className="martingale-cell-sub">
                            {' '}
                            · {fixed(k.liquidationRatePct, 2)}%
                          </span>
                        </td>
                        <td className={k.maxFloatingLoss > 0 ? 'down' : ''}>
                          −{fixed(k.maxFloatingLoss, 0)}
                          <span className="martingale-cell-sub">
                            {' '}
                            · {fixed(k.maxFloatingLossPct, 1)}%本金
                          </span>
                        </td>
                        <td className={st.netPnl >= 0 ? 'up' : 'down'}>
                          {fixedSigned(st.netPnl, 2)}
                        </td>
                        <td className={r.balance >= data.params.principal ? 'up' : 'down'}>
                          {fixed(r.balance, 2)}
                        </td>
                        <td>{fixed(st.winRate, 1)}%</td>
                        <td>{fixed(st.profitFactor, 2)}</td>
                        <td>
                          {fixed(st.maxDrawdown, 1)}%
                          <span className="martingale-cell-sub">
                            {' '}
                            / 含浮亏 {fixed(k.maxMtMDrawdownPct, 1)}%
                          </span>
                        </td>
                        <td
                          className={
                            r.funding.totalCost > 0
                              ? 'down'
                              : r.funding.totalCost < 0
                                ? 'up'
                                : ''
                          }
                        >
                          {fixedSigned(r.funding.totalCost, 2)}
                        </td>
                        <td
                          title={`累计手续费 ${fixed(orderStat.fees, 2)} USDT；未平仓轮只计已发生的开仓 / 加仓费，当前未平仓预估平仓费 ${fixed(orderStat.floatingCloseFee, 2)} USDT`}
                        >
                          {fixed(orderStat.fees, 2)}
                          <span className="martingale-cell-sub">
                            {' '}
                            · {fixed(
                              (orderStat.fees / data.params.principal) * 100,
                              2,
                            )}
                            %本金
                          </span>
                        </td>
                        <td className={risky ? 'down' : 'up'}>
                          {verdictParts.join(' · ')}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="chart-hint">
              「总开仓次数」= 各轮首单 + 加仓单合计（含未平仓轮），并列出对应轮次；「手续费」=
              已平仓轮开仓 / 加仓 / 平仓手续费合计，未平仓轮只计已发生的开仓 / 加仓手续费（不含预估平仓费），百分比相对
              100,000 本金。
            </p>
            <p className="chart-hint">
              「峰值保证金」= 单轮最高保证金占用 USDT / 占当轮权益%；「最大浮亏」= 单轮持仓期间相对
              本轮起始权益的最大浮亏（含费用与资金费），百分比相对 100,000 本金；「最大回撤」先列已实现
              回撤，再列按 15m 收盘估值的含浮亏回撤。
            </p>
            <p className="chart-hint muted">{data.overfitNote}</p>
          </section>

          <section className="panel-block">
            <h3>每套方案说明与参数 · 点击卡片切换当前方案</h3>
            <div className="martingale-scheme-grid">
              {schemes.map((scheme) => {
                const isActive = scheme.id === activeId;
                return (
                  <article
                    key={scheme.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isActive}
                    className={`summary-card martingale-scheme-card ${
                      isActive ? 'active' : ''
                    }`}
                    onClick={() => selectScheme(scheme)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        selectScheme(scheme);
                      }
                    }}
                  >
                    <div className="martingale-scheme-head">
                      <h4>{scheme.label}</h4>
                      <span className="strategy-tag muted">{scheme.category}</span>
                    </div>
                    <p className="summary-card-desc">{scheme.summary}</p>
                    <p className="martingale-scheme-params">{paramLine(scheme)}</p>
                    <ul className="rule-list">
                      {scheme.rules.map((rule) => (
                        <li key={rule}>{rule}</li>
                      ))}
                    </ul>
                    <p className="chart-hint down">
                      风险提示：{scheme.riskNotes.join('；')}
                    </p>
                    <span className="martingale-scheme-cta">
                      {isActive ? '当前查看中' : '点击切换到该方案'}
                    </span>
                  </article>
                );
              })}
            </div>
          </section>

          <section className="panel-block">
            <h3>{data.research.title}</h3>
            <ul className="rule-list">
              {data.research.variants.map((variant) => (
                <li key={variant}>{variant}</li>
              ))}
            </ul>
            <p className="chart-hint">
              本页实现 6 套方案（5 套代表性方案 + M4 的趋势反转反手变体 M4R），全部使用 2025-01-01 起的全部 15m 数据连续单段回测（
              {dayOf(data.from)} → {dayOf(data.to)}，{data.bars} 根，{days} 天），
              数据源 {data.source}；同一份资金费率历史（{data.funding.points} 个 8 小时结算点）。
            </p>
          </section>

          <section className="panel-block risk-model-panel">
            <h3>
              <ShieldAlert className="ui-icon" size={13} />
              {data.riskModel.title}
            </h3>
            <ul className="rule-list">
              {data.riskModel.assumptions.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <p className="chart-hint">
              多单：{data.riskModel.liquidationFormula.long}；空单：
              {data.riskModel.liquidationFormula.short}。
            </p>
            <p className="chart-hint down">{data.riskModel.disclaimer}</p>
            <p className="chart-hint muted">{data.funding.note}</p>
          </section>

          <section className="panel-block">
            <h3>
              风险指标（优先展示）· {active.label} ·{' '}
              <span className="martingale-risk-flag down">
                本轮参数：{active.params.multiplier}x / {active.params.maxLayers} 层 /{' '}
                {active.params.leverage}x {active.params.marginMode === 'cross' ? '全仓' : '逐仓'}
              </span>
            </h3>
            <section className="stats-grid">
              <RiskCard
                label="最大浮亏"
                value={`−${fixed(risk.maxFloatingLoss, 2)}`}
                hint={`占本金 ${fixed(risk.maxFloatingLossPct, 2)}% · 单轮占权益 ${fixed(
                  risk.maxFloatingLossCyclePct,
                  2,
                )}%`}
                tip="全周期所有轮次中，单轮持仓期间相对本轮起始权益的最大浮亏（含已付开仓 / 加仓手续费与已计资金费），按 15m 最高 / 最低价最不利极值统计；不是已实现亏损，是持仓过程中真实承受过的浮亏峰值。"
                tone={risk.maxFloatingLoss > 0 ? 'down' : undefined}
              />
              <RiskCard
                label="峰值保证金占用"
                value={fixed(risk.peakMarginUsed, 2)}
                hint={`USDT · 占权益 ${fixed(risk.peakMarginRatioPct, 2)}% · 预算 ${fixed(
                  risk.marginBudget,
                  0,
                )}`}
                tip={
                  isCross
                    ? '单轮持仓期间按各层名义 ÷ 杠杆累计的初始保证金峰值（USDT）；全仓模式下整个账户权益共同担保，强平不以该保证金为上限；占比 = 峰值保证金 ÷ 当时账户权益（含浮盈浮亏）。'
                    : '单轮持仓期间按各层名义 ÷ 杠杆累计的逐仓保证金峰值（USDT）；占比 = 峰值保证金 ÷ 当时账户权益（含浮盈浮亏），权益缩水时占用比例会上升。'
                }
                tone={risk.peakMarginRatioPct > 50 ? 'down' : undefined}
              />
              <RiskCard
                label="峰值账户敞口"
                value={`${fixed(risk.peakAccountExposurePct, 1)}%`}
                hint={`峰值名义 ${fixed(risk.peakNotional, 0)} USDT`}
                tip="峰值持仓名义 ÷ 当时账户权益：100% 表示名义敞口等于账户权益（约 1 倍全仓杠杆），超过 100% 说明在浮亏时敞口已高于账户权益。"
                tone={risk.peakAccountExposurePct > 100 ? 'down' : undefined}
              />
              <RiskCard
                label="爆仓次数"
                value={`${risk.liquidations}`}
                hint={`爆仓率 ${fixed(risk.liquidationRatePct, 2)}% · 爆仓亏损 ${fixedSigned(
                  risk.liquidationLoss,
                  2,
                )}`}
                tip={
                  isCross
                    ? '价格触及按全仓账户权益推导的强平价即整轮爆仓：账户权益（钱包余额 + 未实现盈亏 − 已计资金费）跌到持仓维持保证金时触发，亏损由整个账户承担，可能远超单轮保证金预算。'
                    : '价格触及按逐仓维持保证金率推导的强平价即整轮爆仓，本轮保证金基本归零（手续费与资金费照计，亏损可能略高于保证金预算）。'
                }
                tone={risk.liquidations > 0 ? 'down' : undefined}
              />
              <RiskCard
                label="最小强平缓冲"
                value={`${fixed(risk.minLiquidationBufferPct, 2)}%`}
                hint={
                  risk.liquidations > 0
                    ? '有爆仓则归 0 · 持仓期间距强平最近'
                    : '持仓期间价格距强平价最近的距离'
                }
                tip="对每一轮持仓的每根 15m 计算价格距强平价的距离百分比，取全周期最小值；有爆仓时记 0%，数值越小说明离强平越近。"
                tone={risk.minLiquidationBufferPct <= 1 ? 'down' : undefined}
              />
              <RiskCard
                label="单轮最大亏损"
                value={fixedSigned(risk.worstCycleLoss, 2)}
                hint={`USDT · 占本金 ${fixed(risk.worstCycleLossPct, 2)}%`}
                tip="全周期所有已平仓轮次中亏损最大的一轮净盈亏（含手续费与资金费）。"
                tone={risk.worstCycleLoss < 0 ? 'down' : undefined}
              />
              <RiskCard
                label="含浮亏最大回撤"
                value={`${fixed(risk.maxMtMDrawdownPct, 2)}%`}
                hint={`已实现回撤 ${fixed(stats.maxDrawdown, 2)}%`}
                tip="按 15m 收盘价把未平仓浮盈亏（扣预估平仓手续费与已计资金费）计入权益后的峰值回撤；对比已实现回撤可以看持仓期间浮亏是否远大于平仓后回撤。"
                tone={risk.maxMtMDrawdownPct > 0 ? 'down' : undefined}
              />
              <RiskCard
                label="平均持仓层数"
                value={fixed(risk.avgLayers, 2)}
                hint={`最高 ${risk.maxLayersReached} 层 / 上限 ${risk.maxLayers} 层`}
                tip="每轮实际用到的持仓层数平均值（含首单）；最高层数越接近上限说明加仓越频繁。"
              />
              {active.params.stopLossPct !== null ? (
                <RiskCard
                  label="硬止损次数"
                  value={`${risk.stopLosses}`}
                  hint={`止损 ${fixed(active.params.stopLossPct * 100, 2)}% · 占轮次 ${fixed(
                    stats.count ? (risk.stopLosses / stats.count) * 100 : 0,
                    1,
                  )}%`}
                  tip="价格触及均价反向固定比例的硬止损次数；反马丁方案用它替代无限抗单。"
                  tone={risk.stopLosses > 0 ? 'down' : undefined}
                />
              ) : (
                <RiskCard
                  label="保证金不足跳过加仓"
                  value={`${risk.skippedAdds}`}
                  hint="可用保证金不足时放弃的加仓次数"
                  tip="加仓时若该层所需保证金大于「钱包余额 + 浮动盈亏 − 已占用保证金」，则跳过本次加仓并计数；用于观察是否出现保证金压力。"
                />
              )}
              {active.params.reversalOnTrend ? (
                <RiskCard
                  label="趋势反转反手次数"
                  value={`${risk.reversals}`}
                  hint={`占总轮次 ${fixed(
                    stats.count ? (risk.reversals / stats.count) * 100 : 0,
                    1,
                  )}% · 平旧仓 + 同价反向开新仓`}
                  tip="持仓期间 EMA20 与 EMA60 在当根 15m 收盘确认金叉 / 死叉后，立即按收盘价平掉当前轮并按新趋势方向在同一收盘价开新一轮的次数；每次反手都同时产生平仓与开仓手续费，亏损轮也会被主动截断。交叉前当根已止盈 / 强平的不计为反手。"
                  tone={risk.reversals > 0 ? 'down' : undefined}
                />
              ) : null}
            </section>
            <p className="chart-hint muted">
              风险指标全部按同一份 15m 逐根回放与{marginLabel}模型计算，未做任何美化；请结合
              胜率 / 盈亏比 / 强平价一起看，不要只看已实现盈利与胜率。
            </p>
          </section>

          <StatusPanel
            status={activeResult.status}
            refreshing={backtest.isFetching}
            modeLabel={active.label}
          />

          <section className="panel-block">
            <h3>
              当前持仓风险 ·{' '}
              {floating
                ? `${SIDE_LABEL[floating.side]} ${floating.layers} 层`
                : '空仓'}
            </h3>
            {floating ? (
              <section className="stats-grid">
                <RiskCard
                  label="持仓均价 / 首单价"
                  value={fixed(floating.entryPrice, 1)}
                  hint={`首单 ${fixed(floating.firstEntryPrice, 1)} · ${floating.layers} 层 / 加仓 ${floating.addCount} 次`}
                  tip="当前各层持仓的加权均价；首单价为第一层成交价。"
                />
                <RiskCard
                  label="当前强平价"
                  value={fixed(floating.liquidationPrice, 1)}
                  hint={`距强平 ${fixed(floating.liquidationBufferPct, 2)}%`}
                  tip={
                    isCross
                      ? '按当前持仓数量、账户钱包余额与已计资金费、全仓权益及维持保证金率 0.5% 推导；距强平 = 现价到强平价的距离占现价百分比。'
                      : '按当前持仓均价、10x 逐仓与维持保证金率 0.5% 推导；距强平 = 现价到强平价的距离占现价百分比。'
                  }
                  tone={floating.liquidationBufferPct <= 2 ? 'down' : undefined}
                />
                <RiskCard
                  label="当前保证金占用"
                  value={fixed(floating.marginUsed, 2)}
                  hint={`USDT · 峰值占本轮权益 ${fixed(floating.peakMarginRatioPct, 2)}%`}
                  tip={
                    isCross
                      ? '当前按各层名义 ÷ 杠杆计算的初始保证金峰值（全仓由整个账户权益担保，不代表最大可亏）；括号内为占本轮起始权益比例。'
                      : '当前逐仓保证金峰值；括号内为峰值保证金占本轮起始权益比例。'
                  }
                />
                <RiskCard
                  label="当前浮动盈亏"
                  value={fixedSigned(floating.pnl, 2)}
                  hint={`占本金 ${fixed((floating.pnl / data.params.principal) * 100, 2)}%`}
                  tip="按最新已收盘 15m 收盘价估值，已扣预估平仓手续费与已计资金费（开仓 / 加仓手续费已在发生时扣除）。"
                  tone={floating.pnl >= 0 ? 'up' : 'down'}
                />
                <RiskCard
                  label="本轮最大浮亏"
                  value={`−${fixed(floating.maxFloatingLoss, 2)}`}
                  hint={`占本轮权益 ${fixed(floating.maxFloatingLossPct, 2)}%`}
                  tip="本轮从首单到最新已收盘 K 线期间，相对本轮起始权益出现过的最大浮亏。"
                  tone={floating.maxFloatingLoss > 0 ? 'down' : undefined}
                />
                <RiskCard
                  label="止盈 / 止损价"
                  value={fixed(floating.takeProfitPrice, 1)}
                  hint={
                    floating.stopLossPrice !== null
                      ? `止损 ${fixed(floating.stopLossPrice, 1)}`
                      : '无硬止损，强平兜底'
                  }
                  tip="多头：均价 + 止盈比例 / − 止损比例；空头镜像。"
                />
              </section>
            ) : (
              <p className="chart-hint">当前空仓，等待下一根 15m 收盘重新开首单。</p>
            )}
          </section>

          <StatsCards
            result={activeResult}
            from={data.from}
            to={data.to}
            hideReversals={!active.params.reversalOnTrend}
            countLabel="完成轮次"
          />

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
                markerColor={MARKER_COLOR[active.id] ?? '#f0a020'}
                equity={activeResult.equity}
                onLoadOlder={history.loadOlder}
                loadingOlder={history.loadingOlder}
                hasOlder={history.hasOlder}
              />
            </div>
            <IndicatorBar config={config} onChange={onConfigChange} />
          </section>

          <section className="panel-block">
            <h3>按日盈亏净值走势 · {active.label}（已实现净值）</h3>
            <DailyEquityChart points={activeResult.equity} />
          </section>

          <section className="panel-block">
            <TradeSectionTitle
              label={active.label}
              count={trades.length}
              note={data.regimeNote}
              hint={`初始本金 100,000 USDT，${marginLabel} ${data.params.leverage}x、每轮保证金预算 ${data.params.marginBudget} USDT（满层名义 100,000 USDT）；每层开仓 / 加仓按该层名义 × ${fixed(data.params.feeRate * 100, 2)}% 收手续费，平仓按总数量 × 平仓价 × 同费率${active.params.reversalOnTrend ? '（趋势反转反手时平旧仓 + 同价开新仓分别收费）' : ''}；所有方案按 8 小时结算点逐期计资金费（多头付正费率、空头收正费率），缺口按 0 未计并标注。爆仓轮按强平价成交，${isCross ? '全仓下亏损由整个账户权益承担' : '损失约等于本轮保证金（另加手续费与资金费）'}。`}
            />
            {trades.length || floating ? (
              <MartingaleTradeTable
                trades={trades}
                floating={floating}
                lastBarTs={activeResult.status?.barTs ?? data.barTs ?? null}
              />
            ) : (
              <p className="empty-hint">该方案在全周期没有成交。</p>
            )}
            <p className="chart-hint">
              回测区间 {dayOf(data.from)} → {dayOf(data.to)}（{data.bars} 根 15m，连续单段）；平均开仓间隔{' '}
              {openInterval(data.from, data.to, stats.count).value}；拖动 / 滚轮查看全部{' '}
              {trades.length} 轮与未平仓。
            </p>
          </section>
        </>
      ) : null}

      <ul className="disclaimer disclaimer-list">
        <li>
          全周期单段回测（2025-01-01 起全部数据
          {days ? `，共 ${days} 天` : ''}连续，不做训练 / 验证切分）：交易所历史 15m 已收盘 K 线逐根回放，按当根收盘价开首单，用最高 / 最低价处理加仓、强平与止盈 / 止损。
        </li>
        <li>
          算法加仓口径按各方案自身规则执行：M1 / M2 / M4 / M4R 相对持仓均价每 1% 固定间距加仓（最多 5
          层），M3 按上一根 15m 的 1×ATR(14) 动态间距（最多 5 层），M5 盈利方向每 2% 顺势加仓（最多 4
          层）；M4R 在 EMA20/60 金叉 / 死叉的当根 15m 收盘立即按收盘价平旧仓并同价反向开新仓，反手与亏损截断按原价计费、不计滑点；图表上 hover 到开仓点展开的初始订单 + 加仓单 #1–#7（0.5% × k 线性 8 层）仅为展示层示意，不改变回测算法。
        </li>
        <li>
          固定本金 100,000 USDT，{marginLabel} 10x，每轮保证金预算 10,000 USDT（满层名义上限 100,000
          USDT）；{isCross ? '全仓模式下账户全部权益共同担保，下单规模仍按上述预算分配；' : ''}加仓倍数（2x / 1.5x）、方向过滤、止盈 / 止损按各方案参数执行；一轮结束才开下一轮，前 60 根 15m 仅预热。
        </li>
        <li>
          保证金占用、强平价、最大浮亏、爆仓风险均按{marginLabel}模型逐根建模并如实展示；强平价按维持保证金率
          0.5% 简化推导，{isCross ? '全仓强平价按账户整体权益实时重算，' : ''}未模拟滑点、插针、维持保证金阶梯、强平手续费、ADL
          与保险基金，真实强平可能更早、成交价更差。
        </li>
        <li>
          每层开仓 / 加仓按该层名义 × 0.05% 收手续费，平仓按总数量 × 平仓价 × 0.05%；所有方案按
          8 小时结算点对当前持仓逐期计资金费（多头付正费率、空头收正费率），费率历史从 2025-01-01
          起（OKX 近期 + Binance 补齐早期），仍覆盖不到的结算点不编造费率、按 0 未计并逐笔标注。
        </li>
        <li>
          风险指标是历史路径统计，不代表未来最大损失：高胜率与高盈亏比可能来自少数样本，马丁格尔类策略存在尾部爆仓与连续止损风险。
        </li>
        {data ? <li>{data.overfitNote}</li> : null}
        <li>结果仅用于评估规则与风险口径，不构成任何投资建议。</li>
      </ul>
    </div>
  );
}
