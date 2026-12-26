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
  ShieldAlert,
  TrendingUp,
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
  PNL_YEARS,
  REGIME_LABEL,
  StatsCards,
  StatusPanel,
  TradeSectionTitle,
  TradeTable,
  computeYearlyPnl,
  dayOf,
  formatYearAnnualized,
  formatYearPnl,
  yearAnnualizedMethodTipProps,
  yearPnlMethodTipProps,
} from '@/features/backtest/ui';
import type { Candle, Timeframe } from '@/types/market';
import type {
  EmaTrendLeverage,
  EmaTrendMarginMode,
  KdjRiskSummary,
  TrendMethod,
} from '@/types/custom';
import { useEmaTrend } from './hooks/useEmaTrend';
import { useTrendCompare } from './hooks/useTrendCompare';

interface Props {
  candles: Candle[];
  dataVersion: number;
  timeframe: Timeframe;
  config: IndicatorConfig;
  onConfigChange: (config: IndicatorConfig) => void;
  theme: Theme;
  colorMode: ColorMode;
  /** 均线口径：ema（T1）或 ma（T2）；T3 固定用 EMA 候选 */
  method: TrendMethod;
  /** 视图标识：T1 / T2 / T3，用于技术项查表与图表历史重置 */
  viewId: 'T1' | 'T2' | 'T3';
}

const METHOD_LABEL: Record<TrendMethod, string> = {
  ema: 'EMA',
  ma: 'MA',
};

const LEVERAGE_OPTIONS: EmaTrendLeverage[] = [1, 3, 5, 8, 10];

function fmtMoney(value: number): string {
  return Number.isInteger(value)
    ? value.toLocaleString('en-US')
    : value.toFixed(2);
}

function fallbackRisk(
  leverage: EmaTrendLeverage,
  marginMode: EmaTrendMarginMode,
): KdjRiskSummary {
  const mmr = 0.005;
  const isCross = marginMode === 'cross';
  const notional = 10_000 * leverage;
  const longFactor = isCross
    ? Math.max(0, (notional - 100_000) / (notional * (1 - mmr)))
    : (1 - 1 / leverage) / (1 - mmr);
  const shortFactor = isCross
    ? (100_000 + notional) / (notional * (1 + mmr))
    : (1 + 1 / leverage) / (1 + mmr);
  return {
    marginMode,
    leverage,
    marginPerTrade: 10_000,
    notionalPerTrade: notional,
    maintenanceMarginRate: mmr,
    feePerSide: Number((notional * 0.0005).toFixed(2)),
    roundTripFee: Number((notional * 0.0005 * 2).toFixed(2)),
    longLiquidationFactor: Number(longFactor.toFixed(6)),
    shortLiquidationFactor: Number(shortFactor.toFixed(6)),
    longLiquidationMovePct: Number(((longFactor - 1) * 100).toFixed(2)),
    shortLiquidationMovePct: Number(((shortFactor - 1) * 100).toFixed(2)),
  };
}

/** 与后端 rules/exitsReverse 对应的兜底文案，请求未回来时也能看到规则 */
function fallbackRules(
  leverage: EmaTrendLeverage,
  risk: KdjRiskSummary,
  label: string,
  fast = 50,
  slow = 80,
  bandPct = 0,
): string[] {
  const isCross = risk.marginMode === 'cross';
  const marginLabel = isCross ? '全仓' : '逐仓';
  return [
    '全周期单段回测：不做训练/验证切分，每笔开仓只用当时及之前已收盘的 15m K 线',
    bandPct > 0
      ? `方向判定（滞回带 ${(bandPct * 100).toFixed(2)}%）：每根已收盘 15m 用收盘价计算 15m ${label}${fast}，慢线取最近已收盘 4H K 线计算的 4H ${label}${slow}（盘中不变）；快线 > 慢线 × (1 + ${(bandPct * 100).toFixed(2)}%) 做多，快线 < 慢线 × (1 − ${(bandPct * 100).toFixed(2)}%) 做空，带内维持原方向`
      : `方向判定：每根已收盘 15m 用收盘价计算 15m ${label}${fast}，慢线取最近已收盘 4H K 线计算的 4H ${label}${slow}（盘中不变）；15m ${label}${fast} ≥ 4H ${label}${slow} 目标方向为做多，< 目标方向为做空`,
    `始终在场：4H ${label}${slow} 预热完成（约 80 根 4H K 线 ≈ 13.3 天）后的第一根已收盘 15m 按收盘价开仓；此后每根 15m 按目标方向对齐仓位——同向继续持有，方向翻转时立刻反手，不留空仓`,
    '反手模式：方向由多转空时当根 15m 收盘价平多并立刻开空，由空转多时当根 15m 收盘价平空并立刻开多；不设止损、不设止盈、不设超时',
    `杠杆与保证金：${LEVERAGE_OPTIONS.join('x / ')}x 可选（当前 ${leverage}x）；保证金模式可选逐仓 / 全仓（当前${marginLabel}）；每笔保证金口径固定 ${fmtMoney(
      risk.marginPerTrade,
    )} USDT，开仓名义 = 保证金 × 杠杆 = ${fmtMoney(
      risk.notionalPerTrade,
    )} USDT，BTC 数量 = 开仓名义 ÷ 开仓价；不按盈亏复利`,
    isCross
      ? `全仓强平：维持保证金率 ${(risk.maintenanceMarginRate * 100).toFixed(
          1,
        )}%，账户固定本金 100,000 USDT 共同担保（单笔亏损不限于 ${fmtMoney(
          risk.marginPerTrade,
        )} USDT）；多头强平价 = (数量 × 开仓价 − 当前净值 + 已计资金费) ÷ [数量 × (1 − 维持保证金率)]，空头强平价 = (当前净值 + 数量 × 开仓价 − 已计资金费) ÷ [数量 × (1 + 维持保证金率)]；每根 15m 按净值与已计资金费动态重算，最低/最高价触及时按强平价强平（开盘跳空越过按开盘价）`
      : `逐仓强平：维持保证金率 ${(risk.maintenanceMarginRate * 100).toFixed(
          1,
        )}%，多头强平价 = 开仓价 × ${risk.longLiquidationFactor.toFixed(
          4,
        )}（约 ${risk.longLiquidationMovePct.toFixed(
          2,
        )}%），空头强平价 = 开仓价 × ${risk.shortLiquidationFactor.toFixed(
          4,
        )}（约 +${risk.shortLiquidationMovePct.toFixed(
          2,
        )}%）；15m 最低/最高价触及时按强平价强平，强平价随杠杆变化，杠杆越高越容易触发`,
    `不设市况过滤：${label} 趋势策略在震荡市与趋势市都照常开仓与反手（成交明细「市场」列仅按通用口径标注供复盘）`,
  ];
}

function fallbackReverseExits(
  leverage: EmaTrendLeverage,
  risk: KdjRiskSummary,
  label: string,
  fast = 50,
  slow = 80,
  bandPct = 0,
): string[] {
  const isCross = risk.marginMode === 'cross';
  const marginLabel = isCross ? '全仓' : '逐仓';
  return [
    `没有止损、没有止盈、没有超时，任何情况下都不主动离场（${marginLabel}强平除外）`,
    bandPct > 0
      ? `持多期间 15m ${label}${fast} 跌破 4H ${label}${slow} × (1 − ${(bandPct * 100).toFixed(2)}%)（目标方向变为做空）→ 当根 15m 收盘价平多并立刻开空，反之同理（反手）`
      : `持多期间 15m ${label}${fast} 下穿 4H ${label}${slow}（目标方向变为做空）→ 当根 15m 收盘价平多并立刻开空，反之同理（反手）`,
    '平仓与反向开仓在同一时点完成，手续费按「平 + 开」两笔各收一次',
    isCross
      ? `全仓强平：按账户整体权益动态重算多头强平价 = (数量 × 开仓价 − 当前净值 + 已计资金费) ÷ [数量 × (1 − 维持保证金率)]、空头强平价 = (当前净值 + 数量 × 开仓价 − 已计资金费) ÷ [数量 × (1 + 维持保证金率)]；15m 最低/最高价触及时按强平价强平（开盘跳空越过按开盘价），亏损由整个账户权益承担`
      : `逐仓强平：多头强平价 = 开仓价 × ${risk.longLiquidationFactor.toFixed(
          4,
        )}（约 ${risk.longLiquidationMovePct.toFixed(
          2,
        )}%），空头强平价 = 开仓价 × ${risk.shortLiquidationFactor.toFixed(
          4,
        )}（约 +${risk.shortLiquidationMovePct.toFixed(
          2,
        )}%）；15m 最低/最高价触及时按强平价强平`,
    `仓位与保证金：每笔保证金口径固定 ${fmtMoney(
      risk.marginPerTrade,
    )} USDT${
      isCross ? '（全仓下由账户 100,000 USDT 权益共同担保，非亏损上限）' : ''
    }，开仓名义 = 保证金 × ${leverage}x = ${fmtMoney(
      risk.notionalPerTrade,
    )} USDT，BTC 数量 = 开仓名义 ÷ 开仓价；同一时刻只持一个方向、不加仓`,
    `资金费：反手模式按 OKX 8 小时结算点逐期扣减（多头付正费率、空头收正费率），每期 = ${fmtMoney(
      risk.notionalPerTrade,
    )} USDT 名义 × 当期费率；覆盖不到的结算点按 0 未计并标注`,
    `单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × ${fmtMoney(
      risk.notionalPerTrade,
    )} USDT − 手续费（开、平各 ${fmtMoney(
      risk.feePerSide,
    )} USDT）− 资金费；盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另计浮动`,
    '数据末尾未平仓位按最后收盘价计浮动，不计入已平仓笔数与胜率',
    `不因浮亏扩大或持有时间过长而离场（${marginLabel}强平除外）`,
  ];
}

export function EmaTrendView({
  candles,
  dataVersion,
  timeframe,
  config,
  onConfigChange,
  theme,
  colorMode,
  method,
  viewId,
}: Props) {
  const label = METHOD_LABEL[method];
  const isCompare = viewId === 'T3';
  const leverage = usePreferences((state) => state.emaTrendLeverage);
  const setLeverage = usePreferences((state) => state.setEmaTrendLeverage);
  const marginMode = usePreferences((state) => state.emaTrendMarginMode);
  const setMarginMode = usePreferences((state) => state.setEmaTrendMarginMode);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [activeVariantId, setActiveVariantId] = useState('ema-20-60-band0');
  const backtest = useEmaTrend(leverage, marginMode, method, {
    enabled: !isCompare,
  });
  const compare = useTrendCompare(leverage, marginMode, { enabled: isCompare });
  const compareData = compare.data ?? null;
  const compareVariants = compareData?.variants ?? [];
  const activeVariant =
    compareVariants.find((variant) => variant.id === activeVariantId) ??
    compareVariants[0] ??
    null;
  const data = isCompare ? (activeVariant?.result ?? null) : (backtest.data ?? null);
  const days = data?.days ?? null;
  const isCross = marginMode === 'cross';
  const marginLabel = isCross ? '全仓' : '逐仓';
  const loading = isCompare ? compare.isLoading : backtest.isLoading;
  const error = isCompare ? compare.error : backtest.error;
  const fetching = isCompare ? compare.isFetching : backtest.isFetching;

  const tech = VIEW_TABS.find((tab) => tab.id === viewId)?.tech ?? [];
  const usageKey = viewId === 'T3' ? 'T1' : viewId;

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
        { label: '本策略用法', content: techUsage(id, usageKey) },
        { label: '当前参数', content: doc.params(config) },
      ],
      footer: key
        ? config[key].enabled
          ? '图表已开启该指标'
          : '点击芯片可在图表开启该指标'
        : '该指标没有独立图表开关',
    };
  };

  const risk = data?.risk ?? fallbackRisk(leverage, marginMode);
  const activeResult = data?.result ?? null;
  const configLabel = data
    ? `${label}(${data.params.ma.fast},${data.params.ma.slow})${
        data.params.ma.bandPct > 0
          ? ` · 滞回 ${(data.params.ma.bandPct * 100).toFixed(2)}%`
          : ''
      }`
    : `${label}(20,60)`;
  const history = useChartHistory({
    candles,
    dataVersion,
    timeframe,
    resetKey: `custom-${viewId}`,
    targetTs: data?.from ?? null,
  });
  const tradeFocus = useTradeFocus(
    history.ensureTimestamp,
    `custom-${viewId}${isCompare ? `-${activeVariant?.id ?? ''}` : ''}-${marginMode}-${leverage}`,
  );

  const markers: ChartMarker[] | undefined = activeResult
    ? buildChartMarkers(
        activeResult.trades,
        activeResult.floating,
        activeResult.status?.barTs ?? data?.barTs ?? null,
      )
    : undefined;

  const trades = activeResult ? activeResult.trades : [];
  const floatingLiquidation = activeResult?.floating?.liquidationPrice ?? null;

  return (
    <div className="strategy-page">
      <header className={`strategy-head${detailsOpen ? '' : ' stuck'}`}>
        <div className="strategy-title">
          <h2>
            <TrendingUp className="ui-icon" size={16} />
            {isCompare ? '均线滞回带 / 周期对照' : `${label} 双均线趋势反手`}
          </h2>
          <div className="strategy-actions">
            <span className="strategy-tag muted margin-mode-tag">
              <ShieldAlert className="ui-icon" size={11} />
              <select
                className="margin-mode-select"
                aria-label="保证金模式"
                value={marginMode}
                onChange={(event) =>
                  setMarginMode(event.target.value as EmaTrendMarginMode)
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
            </span>
            <div className="strategy-leverage" role="group" aria-label="杠杆倍数">
              <span className="strategy-leverage-label">杠杆</span>
              <div className="switch">
                {LEVERAGE_OPTIONS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={leverage === option ? 'active' : ''}
                    aria-pressed={leverage === option}
                    onClick={() => setLeverage(option)}
                  >
                    {option}x
                  </button>
                ))}
              </div>
            </div>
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
              15m 交易 · 每根收盘对齐方向
            </span>
            <span className="strategy-tag">
              <Database className="ui-icon" size={11} />
              全周期单段两年{days ? `（${days} 天）` : '（2025-01-01 起）'}
            </span>
            <span className="strategy-tag">
              <ArrowUpDown className="ui-icon" size={11} />
              {isCompare
                ? '6 组固定候选 · 同区间横向对比 · 仅反手模式'
                : '多空双向 · 始终在场 · 仅反手模式'}
            </span>
            {isCompare && activeVariant ? (
              <span className="strategy-tag">
                <Gauge className="ui-icon" size={11} />
                当前选中：{activeVariant.label}
              </span>
            ) : null}
            <span className="strategy-tag">
              <ShieldAlert className="ui-icon" size={11} />
              {marginLabel} {leverage}x · 保证金 {fmtMoney(risk.marginPerTrade)} USDT ·
              名义 {fmtMoney(risk.notionalPerTrade)} USDT
            </span>
            <span className="strategy-tag regime-both">
              <Gauge className="ui-icon" size={11} />
              适用市况：{REGIME_LABEL.both}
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
              {isCompare
                ? `对 T1/T2 的收益问题做两组尝试：① 滞回带（快线要超过慢线 ±0.25% / 0.5% / 0.8% 才反手，带内维持原方向，减少均线黏合时的来回反手）；② 改变周期（15m EMA50 × 4H EMA100 叠加 0.75% 滞回、15m EMA25 × 4H EMA100 无滞回）。同一段历史横向对比笔数、扣费前毛利、手续费、资金费、净盈亏与最大回撤；当前 ${leverage}x ${marginLabel}下每笔保证金口径 ${fmtMoney(risk.marginPerTrade)} USDT、开仓名义 ${fmtMoney(risk.notionalPerTrade)} USDT，仍按反手模式逐根检查${marginLabel}强平。`
                : `每根已收盘 15m 用收盘价计算 15m ${label}50，慢线取最近已收盘 4H K 线计算的 4H ${label}80（盘中不变）：15m ${label}50 ≥ 4H ${label}80 目标方向做多，< 目标方向做空，始终在场。方向翻转时当根收盘价平旧仓并立刻反向开新仓，不设止损、止盈与超时。不设市况过滤，震荡市与趋势市都照常开仓 / 反手。`}
              {!isCompare ? (
                <>
                  当前 {leverage}x {marginLabel}下每笔保证金口径占用{' '}
                  {fmtMoney(risk.marginPerTrade)} USDT、开仓名义{' '}
                  {fmtMoney(risk.notionalPerTrade)} USDT，
                  {isCross
                    ? '账户本金 100,000 USDT 共同担保，强平价按账户净值与已计资金费逐根重算并检查强平。'
                    : '按公式逐笔计算固定强平价并检查强平。'}
                </>
              ) : null}
              整段两年（2025-01-01 起{days ? `，共 ${days} 天` : ''}）连续回测、
              不做训练/验证切分，每笔开仓只用当时及之前已收盘的 15m K 线，不使用未来数据。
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
                    {(data?.rules ??
                      fallbackRules(
                        leverage,
                        risk,
                        label,
                        data?.params.ma.fast,
                        data?.params.ma.slow,
                        data?.params.ma.bandPct,
                      )).map((rule) => (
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
                    {(data?.exitsReverse ??
                      fallbackReverseExits(
                        leverage,
                        risk,
                        label,
                        data?.params.ma.fast,
                        data?.params.ma.slow,
                        data?.params.ma.bandPct,
                      )).map(
                      (rule) => (
                        <li key={rule}>{rule}</li>
                      ),
                    )}
                  </ul>
                </section>
              </div>
            </div>
            <p className="chart-hint">
              参数：{configLabel}
              {data?.params.ma.bandPct
                ? `（滞回带 ±${(data.params.ma.bandPct * 100).toFixed(2)}%）`
                : ''}{' '}
              · 固定本金{' '}
              {fmtMoney(data?.params.principal ?? 100_000)} USDT · {marginLabel} · 每笔保证金口径{' '}
              {fmtMoney(risk.marginPerTrade)} USDT · 杠杆 {leverage}x → 开仓名义{' '}
              {fmtMoney(risk.notionalPerTrade)} USDT · 维持保证金率{' '}
              {(risk.maintenanceMarginRate * 100).toFixed(1)}% ·{' '}
              {isCross
                ? `全仓强平价按账户净值与已计资金费逐根重算（初始净值参考：多头因子 ${risk.longLiquidationFactor.toFixed(
                    4,
                  )} / 空头因子 ${risk.shortLiquidationFactor.toFixed(4)}）`
                : `多头强平价 = 开仓价 × ${risk.longLiquidationFactor.toFixed(
                    4,
                  )}（${risk.longLiquidationMovePct.toFixed(
                    2,
                  )}%）· 空头强平价 = 开仓价 × ${risk.shortLiquidationFactor.toFixed(
                    4,
                  )}（+${risk.shortLiquidationMovePct.toFixed(2)}%）`}{' '}
              · 手续费开/平各 {fmtMoney(risk.feePerSide)} USDT（往返{' '}
              {fmtMoney(risk.roundTripFee)} USDT）· 全周期单段统计，少于{' '}
              {data?.params.minTrades ?? 30} 笔标注样本不足。
            </p>
          </>
        ) : null}
      </header>

      {loading ? (
        <div className="backtest-loading">
          <LoaderCircle className="ui-icon animate-spin" size={14} />
          <span>
            {isCompare
              ? `正在拉取 2025-01-01 至今的 15m 已收盘历史，并按 ${leverage}x ${marginLabel} 逐根回放 6 组滞回带 / 长周期候选（含${marginLabel}强平检查），首次约 20–60 秒；之后每根新 K 线收盘自动重算…`
              : `正在拉取 2025-01-01 至今的 15m 已收盘历史，并按 ${leverage}x ${marginLabel} 逐根回放（含${marginLabel}强平检查），首次约 20–60 秒；之后每根新 K 线收盘自动重算…`}
          </span>
        </div>
      ) : null}

      {error ? (
        <div className="backtest-loading error">
          <TriangleAlert className="ui-icon" size={14} />
          <span>回测失败：{(error as Error).message}</span>
        </div>
      ) : null}

      {data && activeResult ? (
        <>
          {isCompare && compareData ? (
            <section className="panel-block">
              <h3>
                滞回带 / 长周期候选对照 · {marginLabel} {compareData.risk.leverage}x · 仅反手模式（点击行切换下方明细）
              </h3>
              <StickyTable
                className="kdj-compare-table"
                colWidths={[156, 112, 46, 64, 64, 96, 96, 104, 88, 88, 100, 72, 64, 64, 84, 90]}
                head={
                  <tr>
                    <th>方案</th>
                    <th>周期 / 滞回带</th>
                    <th className="num-head">笔数</th>
                    <th className="num-head">胜率</th>
                    <th className="num-head">盈亏比</th>
                    <th className="num-head">2025 年盈亏</th>
                    <th className="num-head">2026 年盈亏</th>
                    <th className="num-head">扣费前毛利</th>
                    <th className="num-head">手续费</th>
                    <th className="num-head">累计资金费</th>
                    <th className="num-head">净盈亏</th>
                    <th className="num-head">最大回撤</th>
                    <th className="num-head">强平</th>
                    <th className="num-head">反手</th>
                    <th>样本量</th>
                    <th>备注</th>
                  </tr>
                }
              >
                {compareData.variants.map((variant) => {
                  const res = variant.result;
                  const yearlyPnl = computeYearlyPnl(
                    res.result,
                    compareData.from,
                    compareData.to,
                  );
                  const enough = res.enough;
                  return (
                    <tr
                      key={variant.id}
                      className={`combo-row ${
                        activeVariant?.id === variant.id ? 'selected' : ''
                      }`}
                      onClick={() => setActiveVariantId(variant.id)}
                    >
                      <td>{variant.label}</td>
                      <td>
                        15m EMA{variant.config.fast} × 4H EMA{variant.config.slow} ·{' '}
                        {variant.config.bandPct > 0
                          ? `±${(variant.config.bandPct * 100).toFixed(2)}%`
                          : '无滞回'}
                      </td>
                      <td className="num-cell">{res.result.stats.count}</td>
                      <td className="num-cell">
                        {fixed(res.result.stats.winRate, 1)}%
                      </td>
                      <td className="num-cell">
                        {fixed(res.result.stats.profitFactor, 2)}
                      </td>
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
                      <td
                        className={`num-cell ${
                          res.grossPnl >= 0 ? 'up' : 'down'
                        }`}
                      >
                        {fixedSigned(res.grossPnl, 2)}
                      </td>
                      <td className="num-cell down">
                        {fixed(res.totalFee, 2)}
                      </td>
                      <td
                        className={`num-cell ${
                          res.result.funding?.applied
                            ? res.result.funding.totalCost > 0
                              ? 'down'
                              : res.result.funding.totalCost < 0
                                ? 'up'
                                : ''
                            : ''
                        }`}
                      >
                        {res.result.funding?.applied
                          ? fixedSigned(res.result.funding.totalCost, 2)
                          : '—'}
                      </td>
                      <td
                        className={`num-cell ${
                          res.result.stats.netPnl >= 0 ? 'up' : 'down'
                        }`}
                      >
                        {fixedSigned(res.result.stats.netPnl, 2)}
                      </td>
                      <td className="num-cell">
                        {fixed(res.result.stats.maxDrawdown, 2)}%
                      </td>
                      <td
                        className={`num-cell ${
                          res.liquidationCount > 0 ? 'down' : ''
                        }`}
                      >
                        {res.liquidationCount} 次
                      </td>
                      <td className="num-cell">{res.result.reversals} 次</td>
                      <td className={enough ? '' : 'down'}>
                        {enough ? '足够' : '不足'}
                      </td>
                      <td>{variant.note}</td>
                    </tr>
                  );
                })}
              </StickyTable>
              <p className="chart-hint muted">{compareData.overfitNote}。</p>
              <p className="chart-hint muted">
                扣费前毛利 = 已平仓成交按价格变动计算的方向盈亏（未扣手续费与资金费）；手续费 = 平仓笔数 × 每笔双边手续费；净盈亏 = 扣费前毛利 − 手续费 − 资金费。资金费正数为净支付、负数为净收取。
              </p>
              {activeVariant ? (
                <p className="chart-hint">
                  当前选中：<b>{activeVariant.label}</b> —— {activeVariant.note}。点击上方任意行可切换下方统计卡、净值曲线、K 线标记与成交明细。
                </p>
              ) : null}
            </section>
          ) : null}

          <section className="panel-block">
            <h3>
              全周期单段回测 · {marginLabel} {data.risk.leverage}x ·{' '}
              {configLabel} · 仅反手模式
            </h3>
            <StickyTable
              className="kdj-compare-table"
              colWidths={[108, 46, 64, 79, 119, 119, 96, 118, 118, 88, 75, 75, 75, 81, 100, 56]}
              head={
                <tr>
                  <th>策略口径</th>
                  <th className="num-head">笔数</th>
                  <th className="num-head">
                    <span className="th-tip-label">
                      胜率
                      <Tooltip
                        title="胜率"
                        content="胜率 ＝ 盈利笔数 ÷ 总平仓笔数。末尾未平仓位不计入总平仓笔数，也不计入胜率。"
                        focusable
                      >
                        <Info className="ui-icon th-tip-icon" size={11} aria-label="胜率说明" />
                      </Tooltip>
                    </span>
                  </th>
                  <th className="num-head">
                    <span className="th-tip-label">
                      盈亏比
                      <Tooltip
                        title="盈亏比"
                        content="盈亏比 ＝ 平均每笔盈利 ÷ 平均每笔亏损（总盈利 ÷ 总亏损）。"
                        focusable
                      >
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
                  <th className="num-head">强平次数</th>
                  <th className="num-head">最大回撤</th>
                  <th className="num-head">反手次数</th>
                  <th className="num-head">浮动持仓</th>
                  <th>样本量</th>
                  <th>备注</th>
                </tr>
              }
            >
              {(() => {
                const result = activeResult;
                const yearlyPnl = computeYearlyPnl(result, data.from, data.to);
                const flag = result.stats.netPnl <= 0 ? '全周期亏损' : '';
                return (
                  <tr className="combo-row selected">
                    <td>{configLabel} · 始终在场</td>
                    <td className="num-cell">{result.stats.count}</td>
                    <td className="num-cell">{fixed(result.stats.winRate, 1)}%</td>
                    <td className="num-cell">{fixed(result.stats.profitFactor, 2)}</td>
                    {yearlyPnl.map((item) => (
                      <td
                        key={item.year}
                        className={`num-cell ${
                          item.pnl === null ? '' : item.pnl >= 0 ? 'up' : 'down'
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
                    <td className={`num-cell ${data.liquidationCount > 0 ? 'down' : ''}`}>
                      {data.liquidationCount} 次
                    </td>
                    <td className="num-cell">{fixed(result.stats.maxDrawdown, 2)}%</td>
                    <td className="num-cell">{result.reversals} 次</td>
                    <td
                      className={`num-cell ${
                        result.floating ? (result.floating.pnl >= 0 ? 'up' : 'down') : ''
                      }`}
                    >
                      {result.floating ? fixedSigned(result.floating.pnl, 2) : '无'}
                    </td>
                    <td className={data.enough ? '' : 'down'}>
                      {data.enough
                        ? `足够（≥${data.params.minTrades} 笔）`
                        : `不足（<${data.params.minTrades} 笔）`}
                    </td>
                    <td className={flag ? 'down' : ''}>{flag || '—'}</td>
                  </tr>
                );
              })()}
            </StickyTable>
            <p className={`chart-hint ${data.result.stats.netPnl >= 0 ? '' : 'down'}`}>
              {data.verdict}
            </p>
            <p className="chart-hint">
              回测区间 {dayOf(data.from)} → {dayOf(data.to)}（{data.bars} 根 15m，连续单段）。平均开仓间隔{' '}
              {openInterval(data.from, data.to, activeResult.stats.count).value}。
            </p>
          </section>

          <section className="panel-block">
            <h3>
              杠杆与强平 · {data.risk.leverage}x {marginLabel}
            </h3>
            <div className="stats-grid">
              <div className="stat-card">
                <span className="stat-card-label">当前杠杆</span>
                <span className="stat-card-value">{data.risk.leverage}x</span>
                <span className="stat-card-hint">
                  1x / 3x / 5x / 8x / 10x · {marginLabel} · 选择已记住
                </span>
              </div>
              <div className="stat-card">
                <span className="stat-card-label">每笔保证金占用</span>
                <span className="stat-card-value">
                  {fmtMoney(data.risk.marginPerTrade)} USDT
                </span>
                <span className="stat-card-hint">
                  {isCross
                    ? '初始保证金口径；全仓由账户 100,000 USDT 共同担保'
                    : '固定，不随杠杆变化'}
                </span>
              </div>
              <div className="stat-card">
                <span className="stat-card-label">开仓名义</span>
                <span className="stat-card-value">
                  {fmtMoney(data.risk.notionalPerTrade)} USDT
                </span>
                <span className="stat-card-hint">= 保证金 × {data.risk.leverage}</span>
              </div>
              <div className="stat-card">
                <span className="stat-card-label">
                  {isCross ? '多头强平价（初始参考）' : '多头强平价'}
                </span>
                <span className="stat-card-value">
                  {isCross && data.risk.longLiquidationFactor <= 0
                    ? '价格归零也不触发'
                    : `开仓价 × ${data.risk.longLiquidationFactor.toFixed(4)}`}
                </span>
                <span className="stat-card-hint">
                  {isCross
                    ? '初始净值 100,000 USDT 参考 · 实际按净值与已计资金费逐根重算'
                    : `约 ${data.risk.longLiquidationMovePct.toFixed(
                        2,
                      )}% · 维持保证金率 ${(
                        data.risk.maintenanceMarginRate * 100
                      ).toFixed(1)}%`}
                </span>
              </div>
              <div className="stat-card">
                <span className="stat-card-label">
                  {isCross ? '空头强平价（初始参考）' : '空头强平价'}
                </span>
                <span className="stat-card-value">
                  开仓价 × {data.risk.shortLiquidationFactor.toFixed(4)}
                </span>
                <span className="stat-card-hint">
                  {isCross
                    ? '初始净值 100,000 USDT 参考 · 实际按净值与已计资金费逐根重算'
                    : `约 +${data.risk.shortLiquidationMovePct.toFixed(2)}%`}
                </span>
              </div>
              <div className="stat-card">
                <span className="stat-card-label">双边手续费</span>
                <span className="stat-card-value">
                  {fmtMoney(data.risk.roundTripFee)} USDT
                </span>
                <span className="stat-card-hint">
                  开 / 平各 {fmtMoney(data.risk.feePerSide)} USDT
                </span>
              </div>
              <div className="stat-card">
                <span className="stat-card-label">本口径强平次数</span>
                <span
                  className={`stat-card-value ${
                    data.liquidationCount > 0 ? 'down' : ''
                  }`}
                >
                  {data.liquidationCount} 次
                </span>
                <span className="stat-card-hint">占已平仓 {data.liquidationRatePct}%</span>
              </div>
              <div className="stat-card">
                <span className="stat-card-label">当前持仓强平价</span>
                <span className="stat-card-value">
                  {activeResult.floating
                    ? floatingLiquidation && floatingLiquidation > 0
                      ? fixed(floatingLiquidation, 1)
                      : '价格归零也不触发'
                    : '空仓'}
                </span>
                <span className="stat-card-hint">
                  {activeResult.floating
                    ? `${
                        activeResult.floating.side === 'long' ? '多' : '空'
                      }头 · 开仓 ${fixed(activeResult.floating.entryPrice, 1)}`
                    : '当前没有未平仓位'}
                </span>
              </div>
              <div className="stat-card">
                <span className="stat-card-label">剔除前5大盈利后净盈亏</span>
                <span
                  className={`stat-card-value ${
                    data.netExTop5 >= 0 ? 'up' : 'down'
                  }`}
                >
                  {fixedSigned(data.netExTop5, 2)} USDT
                </span>
                <span className="stat-card-hint">
                  前5大盈利占净盈亏 {data.top5NetSharePct}% · 占全部盈利{' '}
                  {data.top5ProfitSharePct}%
                </span>
              </div>
              <div className="stat-card">
                <span className="stat-card-label">最大单笔亏损</span>
                <span className="stat-card-value down">
                  {fixedSigned(data.maxSingleLoss, 2)} USDT
                </span>
                <span className="stat-card-hint">本口径最差单笔盈亏</span>
              </div>
              <div className="stat-card">
                <span className="stat-card-label">扣费前毛利</span>
                <span
                  className={`stat-card-value ${
                    data.grossPnl >= 0 ? 'up' : 'down'
                  }`}
                >
                  {fixedSigned(data.grossPnl, 2)} USDT
                </span>
                <span className="stat-card-hint">
                  已平仓方向盈亏，未扣手续费与资金费
                </span>
              </div>
              <div className="stat-card">
                <span className="stat-card-label">手续费合计</span>
                <span className="stat-card-value down">
                  {fixed(data.totalFee, 2)} USDT
                </span>
                <span className="stat-card-hint">
                  {trades.length} 笔 × 双边 {fmtMoney(data.risk.roundTripFee)} USDT
                </span>
              </div>
            </div>
            <p className="chart-hint muted">
              {isCross
                ? '全仓强平价按账户整体权益（已实现净值 + 未实现盈亏 − 已计资金费）推导：多头 = (数量 × 开仓价 − 当前净值 + 已计资金费) ÷ [数量 × (1 − 维持保证金率)]，空头 = (当前净值 + 数量 × 开仓价 − 已计资金费) ÷ [数量 × (1 + 维持保证金率)]，每根 15m 重算；价格触及时按强平价成交（开盘跳空越过按开盘价），未计滑点与强平费，亏损由整个账户权益承担。'
                : '逐仓强平价按「(1 ± 1/杠杆) ÷ (1 ± 维持保证金率)」推导：杠杆越高强平价越接近开仓价，越容易触发强平；强平按强平价成交、未计滑点与强平费，亏损基本等于该笔保证金。'}
            </p>
          </section>

          <StatusPanel
            status={activeResult.status}
            refreshing={fetching}
            modeLabel={`${configLabel} · 反手模式`}
          />

          <StatsCards result={activeResult} from={data.from} to={data.to} />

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
                markerColor={method === 'ma' ? '#26a380' : '#f0a020'}
                equity={activeResult.equity}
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
            <h3>按日盈亏净值走势 · {configLabel} · 反手模式</h3>
            <DailyEquityChart points={activeResult.equity} />
          </section>

          <section className="panel-block">
            <TradeSectionTitle
              label={`${configLabel} · ${isCompare && activeVariant ? activeVariant.label : '反手模式'}`}
              count={trades.length}
              note={data.regimeNote}
              hint={`杠杆 ${data.risk.leverage}x ${marginLabel}：每笔保证金口径 ${fmtMoney(
                data.risk.marginPerTrade,
              )} USDT，开仓名义 ${fmtMoney(
                data.risk.notionalPerTrade,
              )} USDT；${
                isCross
                  ? `全仓强平价按账户净值与已计资金费逐根重算（初始净值参考：多头因子 ${data.risk.longLiquidationFactor.toFixed(
                      4,
                    )}、空头因子 ${data.risk.shortLiquidationFactor.toFixed(4)}）`
                  : `多头强平价 = 开仓价 × ${data.risk.longLiquidationFactor.toFixed(
                      4,
                    )}，空头强平价 = 开仓价 × ${data.risk.shortLiquidationFactor.toFixed(
                      4,
                    )}`
              }；${marginLabel}强平按强平价成交，成交明细的原因列显示为「强平」。`}
            />
            {trades.length || activeResult.floating ? (
              <TradeTable
                trades={trades}
                floating={activeResult.floating}
                lastBarTs={activeResult.status?.barTs ?? data.barTs ?? null}
                fundingApplied={activeResult.funding?.applied ?? false}
                onTradeClick={tradeFocus.focusTrade}
                selectedTradeId={tradeFocus.selectedTradeId}
              />
            ) : (
              <p className="empty-hint">该策略在全周期没有成交。</p>
            )}
          </section>
        </>
      ) : null}

      <ul className="disclaimer disclaimer-list">
        <li>
          全周期单段回测（两年：2025-01-01 起{days ? `，共 ${days} 天` : ''}连续，不做训练/验证切分）：交易所历史 15m 已收盘 K 线逐根回放，按收盘价成交；唯一离场口径为反手模式（无止损、无止盈、无超时，{configLabel} 目标方向翻转即平旧仓并立刻反手），另按所选杠杆逐根检查{marginLabel}强平
        </li>
        <li>
          固定本金 100,000 USDT，每笔保证金口径固定 10,000 USDT（不按盈亏复利）；开仓名义 = 10,000 USDT × 当前杠杆（{leverage}x → {fmtMoney(risk.notionalPerTrade)} USDT），BTC 数量 = 名义 ÷ 开仓价，单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 开仓名义 − 手续费 − 资金费；{marginLabel}模式下
          {isCross ? '账户 100,000 USDT 共同担保，单笔亏损不限于 10,000 USDT' : '单笔亏损以该笔保证金为限'}
        </li>
        <li>
          {isCross
            ? `全仓强平：维持保证金率 ${(risk.maintenanceMarginRate * 100).toFixed(
                1,
              )}%，账户固定本金 100,000 USDT 全部作为持仓共同担保；多头强平价 = (数量 × 开仓价 − 当前净值 + 已计资金费) ÷ [数量 × (1 − 维持保证金率)]，空头强平价 = (当前净值 + 数量 × 开仓价 − 已计资金费) ÷ [数量 × (1 + 维持保证金率)]；每根 15m 按已实现净值与已计资金费动态重算，最低 / 最高价触及时按强平价强平（开盘跳空越过按开盘价），未计滑点、强平费与阶梯维持保证金`
            : `逐仓强平：维持保证金率 ${(risk.maintenanceMarginRate * 100).toFixed(
                1,
              )}%，多头强平价 = 开仓价 × (1 − 1/杠杆) ÷ (1 − 维持保证金率)，空头强平价 = 开仓价 × (1 + 1/杠杆) ÷ (1 + 维持保证金率)；15m 最低 / 最高价触及时按强平价强平，未计滑点、强平费与阶梯维持保证金；杠杆越高强平价越近、越容易触发强平`}
        </li>
        <li>
          开仓、平仓各按开仓名义 × 0.05% 收取，{leverage}x 下开 / 平各 {fmtMoney(risk.feePerSide)} USDT（双边共 {fmtMoney(risk.roundTripFee)} USDT，反手按平仓 + 开仓两笔分别计费）
        </li>
        <li>
          盈亏净值 = 100,000 + 累计已实现盈亏，末尾未平仓位另标浮动，不含滑点；反手模式按 8 小时结算点逐期扣资金费（多头付正费率、空头收正费率），每期 = 当前开仓名义 × 当期费率；费率历史从 2025-01-01 起（OKX 近期 + Binance U 本位 BTCUSDT 永续补齐早期），仍覆盖不到的结算点没有编造费率、按 0 未计并逐笔标注
        </li>
        <li>
          每笔只用当时及之前已收盘的数据；数据末尾未平的仓位按最后收盘价计浮动，不计入已平仓笔数与胜率
        </li>
        <li>{label} 是滞后指标，方向翻转时价格通常已经走出一段；震荡行情里可能频繁反手并累积手续费与资金费。</li>
        {isCompare && compareData ? <li>{compareData.overfitNote}。</li> : null}
        <li>结果仅用于评估规则，不构成任何投资建议。</li>
      </ul>
    </div>
  );
}
