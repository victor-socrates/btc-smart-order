import { useMemo } from 'react';
import {
  ChevronDown,
  Info,
  LoaderCircle,
  ShieldAlert,
  TriangleAlert,
} from 'lucide-react';
import { Tooltip } from '@/components/Tooltip';
import { IndicatorBar } from '@/features/market/components/IndicatorBar';
import {
  ChartPanel,
  type ChartMarker,
  type ChartSignalMarker,
} from '@/features/market/components/ChartPanel';
import { useChartHistory } from '@/features/market/hooks/useChartHistory';
import { useTradeFocus } from '@/features/market/hooks/useTradeFocus';
import { DailyEquityChart } from '@/features/backtest/DailyEquityChart';
import { buildChartMarkers } from '@/features/backtest/markers';
import type { ColorMode, Theme } from '@/features/market/lib/chartTheme';
import { fixed, fixedSigned, openInterval } from '@/features/market/lib/format';
import {
  StatsCards,
  StatusPanel,
  TradeSectionTitle,
  computeAverageYearAnnualized,
  computeYearlyPnl,
  dayOf,
} from '@/features/backtest/ui';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import type { Candle, Timeframe } from '@/types/market';
import type {
  MartingaleMarginMode,
  TrendResonanceLayerOption,
  TrendResonanceLeverage,
  TrendResonanceMarginBudget,
  TrendResonanceScheme,
  TrendResonanceSchemeId,
  TrendResonanceStopLossTier,
  TrendResonanceTakeProfitTier,
} from '@/types/custom';
import {
  TREND_RESONANCE_BUDGET_OPTIONS,
  TREND_RESONANCE_LAYER_OPTIONS,
  TREND_RESONANCE_LEVERAGE_OPTIONS,
  TREND_RESONANCE_SL_OPTIONS,
  TREND_RESONANCE_TP_OPTIONS,
} from '@/api/custom';
import { usePreferences } from '@/stores/preferences';
import { useTrendResonance } from './hooks/useTrendResonance';
import { MartingaleTradeTable } from './MartingaleTradeTable';
import { MartingaleScoreBadge } from './MartingaleScoreBadge';
import {
  MARTINGALE_SCORE_TIP,
  scoreMartingaleScheme,
  type MartingaleScoreResult,
} from './martingaleScore';

const SCHEME_ORDER: TrendResonanceSchemeId[] = [
  'TM1',
  'TM2',
  'TM3',
  'TM4',
  'TM5',
  'TM6',
];

function totalOf(scheme: {
  result: { stats: { netPnl: number }; floating: { pnl: number } | null };
}): number {
  return scheme.result.stats.netPnl + (scheme.result.floating?.pnl ?? 0);
}

export function TrendResonanceView({
  candles,
  dataVersion,
  timeframe,
  config,
  onConfigChange,
  theme,
  colorMode,
  schemeId,
  onSchemeChange,
}: {
  candles: Candle[];
  dataVersion: number;
  timeframe: Timeframe;
  config: IndicatorConfig;
  onConfigChange: (config: IndicatorConfig) => void;
  theme: Theme;
  colorMode: ColorMode;
  schemeId: TrendResonanceSchemeId;
  onSchemeChange: (schemeId: TrendResonanceSchemeId) => void;
}) {
  const marginMode = usePreferences((state) => state.trendResonanceMarginMode);
  const leverage = usePreferences((state) => state.trendResonanceLeverage);
  const layers = usePreferences((state) => state.trendResonanceLayers);
  const takeProfitTier = usePreferences(
    (state) => state.trendResonanceTakeProfit,
  );
  const stopLossTier = usePreferences(
    (state) => state.trendResonanceStopLossTier,
  );
  const marginBudget = usePreferences(
    (state) => state.trendResonanceMarginBudget,
  );
  const setMarginMode = usePreferences(
    (state) => state.setTrendResonanceMarginMode,
  );
  const setLeverage = usePreferences(
    (state) => state.setTrendResonanceLeverage,
  );
  const setLayers = usePreferences((state) => state.setTrendResonanceLayers);
  const setTakeProfitTier = usePreferences(
    (state) => state.setTrendResonanceTakeProfit,
  );
  const setStopLossTier = usePreferences(
    (state) => state.setTrendResonanceStopLossTier,
  );
  const setMarginBudget = usePreferences(
    (state) => state.setTrendResonanceMarginBudget,
  );

  const backtest = useTrendResonance(
    marginMode,
    leverage,
    layers,
    takeProfitTier,
    stopLossTier,
    marginBudget,
  );
  const data = backtest.data;
  const scheme = data?.schemes.find((item) => item.id === schemeId) ?? null;
  const result = scheme?.result ?? null;
  const stats = result?.stats ?? null;
  const risk = result?.risk ?? null;
  const floating = result?.floating ?? null;
  const trades = result?.trades ?? [];
  const isCross = marginMode === 'cross';
  const marginModeLabel = isCross ? '全仓模式' : '逐仓模式';
  const stopLossPct = stopLossTier > 0 ? stopLossTier / 100 : null;

  const history = useChartHistory({
    candles,
    dataVersion,
    timeframe,
    resetKey: `custom-${schemeId}`,
    targetTs: data?.from ?? null,
  });
  const tradeFocus = useTradeFocus(
    history.ensureTimestamp,
    `custom-${schemeId}`,
  );

  const markers: ChartMarker[] | undefined = useMemo(() => {
    if (!result) return undefined;
    return buildChartMarkers(
      result.trades,
      result.floating,
      result.status?.barTs ?? data?.barTs ?? null,
    ).map((marker) => ({
      ...marker,
      reasonLabel:
        marker.reason === 'tp'
          ? marker.notes?.some((note) => note.includes('中轨回归'))
            ? '中轨回归止盈'
            : '固定止盈'
          : marker.reason === 'stop'
            ? '硬止损'
            : marker.reason === 'liquidation'
              ? '爆仓强平'
              : undefined,
    }));
  }, [result, data?.barTs]);

  const signalMarkers: ChartSignalMarker[] = useMemo(
    () =>
      (scheme?.signals ?? []).map((signal, index) => ({
        id: `tr-signal-${index}-${signal.ts}`,
        ts: signal.ts,
        side: signal.side,
        label: signal.label,
        note: signal.note,
      })),
    [scheme?.signals],
  );

  const exitSummary = useMemo(() => {
    const summary = { tp: 0, midBand: 0, fixedTp: 0, stop: 0, liquidation: 0 };
    if (scheme) {
      summary.tp = scheme.exitSummary.tp;
      summary.midBand = scheme.exitSummary.midBand;
      summary.fixedTp = Math.max(0, scheme.exitSummary.tp - scheme.exitSummary.midBand);
      summary.stop = scheme.exitSummary.stop;
      summary.liquidation = scheme.exitSummary.liquidation;
    }
    return summary;
  }, [scheme]);

  /** 综合评分：沿用合约马丁格尔（八）同一套 100 分制绝对评分，保证两个大方向横向可比 */
  const scoreById = useMemo(() => {
    const map = new Map<TrendResonanceSchemeId, MartingaleScoreResult>();
    if (!data) return map;
    data.schemes.forEach((item: TrendResonanceScheme) => {
      const yearlyPnl = computeYearlyPnl(item.result, data.from, data.to);
      const annualizedPct = computeAverageYearAnnualized(yearlyPnl);
      map.set(
        item.id,
        scoreMartingaleScheme({
          annualizedPct,
          yearlyPnl,
          result: item.result,
          fees: item.fees,
          principal: data.params.principal,
          marginBudget: item.params.marginBudget,
        }),
      );
    });
    return map;
  }, [data]);
  const activeScore = scoreById.get(schemeId) ?? null;

  return (
    <div className="strategy-page">
      <header className="strategy-head stuck">
        <div className="strategy-title">
          <h2>
            <ShieldAlert className="ui-icon" size={16} />
            十、多周期趋势共振马丁
            {scheme ? ` · ${scheme.shortLabel}` : ''}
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
                <option value="cross">全仓模式</option>
                <option value="isolated">逐仓</option>
              </select>
              <ChevronDown
                className="ui-icon margin-mode-caret"
                size={10}
                aria-hidden="true"
              />
              · 杠杆{' '}
              <select
                className="margin-mode-select"
                aria-label="杠杆倍数"
                value={leverage}
                onChange={(event) =>
                  setLeverage(Number(event.target.value) as TrendResonanceLeverage)
                }
              >
                {TREND_RESONANCE_LEVERAGE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}x
                  </option>
                ))}
              </select>
              <ChevronDown
                className="ui-icon margin-mode-caret"
                size={10}
                aria-hidden="true"
              />
              · 每轮最大保证金{' '}
              <select
                className="margin-mode-select"
                aria-label="每轮最大保证金"
                value={marginBudget}
                onChange={(event) =>
                  setMarginBudget(
                    Number(event.target.value) as TrendResonanceMarginBudget,
                  )
                }
              >
                {TREND_RESONANCE_BUDGET_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option / 10_000} 万 U
                  </option>
                ))}
              </select>
              <ChevronDown
                className="ui-icon margin-mode-caret"
                size={10}
                aria-hidden="true"
              />
              · 层数{' '}
              <select
                className="margin-mode-select"
                aria-label="最大层数"
                value={layers}
                onChange={(event) =>
                  setLayers(Number(event.target.value) as TrendResonanceLayerOption)
                }
              >
                {TREND_RESONANCE_LAYER_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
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
                  setTakeProfitTier(
                    Number(event.target.value) as TrendResonanceTakeProfitTier,
                  )
                }
              >
                {TREND_RESONANCE_TP_OPTIONS.map((option) => (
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
              · 硬止损{' '}
              <select
                className="margin-mode-select"
                aria-label="硬止损档位"
                value={stopLossTier}
                onChange={(event) =>
                  setStopLossTier(
                    Number(event.target.value) as TrendResonanceStopLossTier,
                  )
                }
              >
                {TREND_RESONANCE_SL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="ui-icon margin-mode-caret"
                size={10}
                aria-hidden="true"
              />
            </span>
          </div>
        </div>
        <p className="strategy-desc">
          {data?.summary ??
            '4H 用 EMA50 / EMA200 + ADX(14) 定方向，15m / 1H 用布林带实体破轨 + RSI(14) 极值 + 下一根 K 线反向确认开首单；1H ATR(14) × 2 动态间距加仓，1.3x–1.5x 温和倍率或斐波那契 1-1-2-3-5；自选止盈 + 可选中轨回归离场 + 自选硬止损，本金 100,000 USDT 全仓 10x。'}
        </p>
        {scheme ? <p className="chart-hint">{scheme.summary}</p> : null}
        {data ? (
          <p className="chart-hint">
            参数：本金 {data.params.principal.toLocaleString('en-US')} USDT ·{' '}
            {marginModeLabel} {data.params.leverage}x · 每轮最大保证金{' '}
            {data.params.marginBudget.toLocaleString('en-US')} USDT · 最多{' '}
            {data.params.maxLayers} 层 · 止盈{' '}
            {Number((data.params.takeProfitPct * 100).toFixed(2))}% ·{' '}
            {data.params.stopLossPct
              ? `硬止损 ${Number((data.params.stopLossPct * 100).toFixed(2))}%`
              : '不设硬止损'}{' '}
            · taker {(data.params.feeRate * 100).toFixed(2)}% · 维持保证金率{' '}
            {(data.params.maintenanceMarginRate * 100).toFixed(1)}% · 资金费 8h
          </p>
        ) : null}
      </header>

      {backtest.isLoading ? (
        <div className="backtest-loading">
          <LoaderCircle className="ui-icon animate-spin" size={14} />
          <span>
            正在拉取 2025-01-01 至今的 15m 已收盘 K 线、1H / 4H 预热历史与 8h
            资金费率，并回放 6 套子策略（4H 方向 + 15m/1H 布林 RSI 确认 + 1H
            ATR 间距 + 强平 / 资金费），首次约 10–30 秒…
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
        <section className="panel-block">
          <h3>六套子策略对照（同一组页面参数下回测）</h3>
          <table className="plain-table">
            <thead>
              <tr>
                <th>方案</th>
                <th>4H 方向过滤</th>
                <th>确认周期</th>
                <th>间距 / 倍率</th>
                <th>离场</th>
                <th>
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
                <th>轮次</th>
                <th>胜率</th>
                <th>净盈亏（含浮亏）</th>
                <th>2025 / 2026</th>
                <th>含浮亏回撤</th>
                <th>最大浮亏</th>
                <th>爆仓 / 止损</th>
              </tr>
            </thead>
            <tbody>
              {SCHEME_ORDER.map((id) => {
                const item = data.schemes.find((entry) => entry.id === id);
                if (!item) return null;
                const s = item.result.stats;
                const r = item.result.risk;
                const total = totalOf(item);
                const active = item.id === schemeId;
                const score = scoreById.get(item.id) ?? null;
                return (
                  <tr
                    key={item.id}
                    className={active ? 'selected' : ''}
                    onClick={() => onSchemeChange(item.id)}
                    style={{ cursor: 'pointer' }}
                  >
                    <td>
                      {active ? '● ' : ''}
                      {item.label}
                    </td>
                    <td>{item.params.directionLabel}</td>
                    <td>{item.params.entryTimeframe === '1h' ? '1H' : '15m'}</td>
                    <td>
                      {item.params.atr1hMultiple}×ATR_1h ·{' '}
                      {item.params.fibSequence
                        ? `斐波那契 ${item.params.layerWeights.join('-')}`
                        : `${item.params.multiplier}x`}
                    </td>
                    <td>
                      止盈 {Number((item.params.takeProfitPct * 100).toFixed(2))}%
                      {item.params.midBandExit ? ' / 中轨回归' : ''}
                      {item.params.stopLossPct
                        ? ` / 止损 ${Number(
                            (item.params.stopLossPct * 100).toFixed(2),
                          )}%`
                        : ' / 无止损'}
                    </td>
                    <td className="martingale-score-cell">
                      {score ? <MartingaleScoreBadge score={score} /> : '--'}
                    </td>
                    <td>{s.count}</td>
                    <td>{fixed(s.winRate, 1)}%</td>
                    <td className={total >= 0 ? 'up' : 'down'}>
                      {fixedSigned(total, 2)}
                    </td>
                    <td>
                      {fixedSigned(item.yearly[0]?.pnl ?? 0, 0)} /{' '}
                      {fixedSigned(item.yearly[1]?.pnl ?? 0, 0)}
                    </td>
                    <td>{fixed(r.maxMtMDrawdownPct, 2)}%</td>
                    <td>{`−${fixed(r.maxFloatingLoss, 2)}`}</td>
                    <td>
                      {r.liquidations} / {item.exitSummary.stop}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="chart-hint">
            点击任意一行切换到该子策略详情。净盈亏（含浮亏）= 已实现净盈亏 +
            期末未平仓位浮动盈亏；含浮亏回撤按逐根 15m 收盘估值计算；最大浮亏为本金
            100,000 USDT 口径。所有子策略共用页面上的保证金模式 / 杠杆 / 保证金上限 /
            层数 / 止盈 / 硬止损参数。
            <br />
            综合评分沿用合约马丁格尔（八）同一套 100 分制绝对评分：{MARTINGALE_SCORE_TIP}
            悬停评分徽标可查看收益能力 / 回撤控制 / 收益质量 / 尾部风险 / 成本与样本五个维度的逐项得分与封顶原因。
          </p>
        </section>
      ) : null}

      {data && scheme && result && stats && risk ? (
        <>
          <section className="panel-block">
            <h3>当前方案规则 · {scheme.label}</h3>
            {activeScore ? (
              <div className="trend-resonance-score-block">
                <div className="trend-resonance-score-head">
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
                  <MartingaleScoreBadge score={activeScore} />
                  <span className="chart-hint">
                    当前原始加权 {fixed(activeScore.rawTotal, 1)} / 100 分 · 100
                    分制绝对评分，与合约马丁格尔（八）各方案共用同一口径
                  </span>
                </div>
                <div className="score-breakdown">
                  {activeScore.parts.map((part) => (
                    <div className="score-part" key={part.label}>
                      <div className="score-part-head">
                        <b>{part.label}</b>
                        <span>
                          {fixed(part.score, 1)} / {part.max}
                        </span>
                      </div>
                      <span className="score-part-detail">{part.detail}</span>
                    </div>
                  ))}
                  {activeScore.caps.length ? (
                    <div className="score-cap-note">
                      封顶规则：{activeScore.caps.join('；')}
                    </div>
                  ) : null}
                  <p className="score-note">
                    收益能力 30（分年年化均值 18 + 2025 / 2026 两年各盈利 6）·
                    回撤控制 25（已实现最大回撤 15 + 含浮亏最大回撤 10）· 收益质量
                    20（盈亏比 8 + 每轮期望 8 + 胜率 4）· 尾部风险 15（爆仓 7 +
                    最大连亏 4 + 单轮最大亏损 2 + 最小强平缓冲 2）· 成本与样本 10（手续费
                    + 资金费 6 + 完成轮次 4）。本策略的「期间最大浮亏」在对照表与风险指标中单独列出，评分里通过含浮亏最大回撤与尾部风险维度体现，仍需与最大浮亏一起看。
                  </p>
                </div>
              </div>
            ) : null}
            <ul className="rule-list">
              {scheme.rules.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
            <p className="chart-hint">
              本轮仓位名义：首单{' '}
              {fixed(scheme.params.layerNotionals[0] ?? 0, 2)} USDT · 各层{' '}
              {scheme.params.layerNotionals.map((value) => fixed(value, 2)).join(' / ')}{' '}
              USDT（合计上限 {scheme.params.totalNotional.toLocaleString('en-US')}{' '}
              USDT，对应保证金上限{' '}
              {scheme.params.marginBudget.toLocaleString('en-US')} USDT ×{' '}
              {scheme.params.leverage}x）
            </p>
          </section>

          <StatusPanel
            status={result.status}
            modeLabel={`多周期趋势共振马丁 · ${marginModeLabel} ${leverage}x`}
          />

          <StatsCards
            result={result}
            from={data.from}
            to={data.to}
            hideReversals
            countLabel="完成轮次"
            stopLossCount={stopLossPct ? exitSummary.stop : undefined}
            stopLossPct={stopLossPct}
            onLocateTrade={tradeFocus.focusTrade}
            selectedTradeId={tradeFocus.selectedTradeId}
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
                signalMarkers={signalMarkers}
                markerColor="#f0a020"
                equity={result.equity}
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
            <h3>按日盈亏净值走势 · 多周期趋势共振马丁（已实现净值）</h3>
            <DailyEquityChart points={result.equity} />
            <p className="chart-hint">
              已实现净盈亏 {fixedSigned(result.stats.netPnl, 2)} USDT
              {floating
                ? ` · 期末浮动 ${
                    floating.side === 'long' ? '多' : '空'
                  } ${floating.layers} 层 ${fixedSigned(floating.pnl, 2)} USDT`
                : ' · 期末无浮动持仓'}{' '}
              · 含浮亏合计 {fixedSigned(totalOf(scheme), 2)} USDT · 手续费合计{' '}
              {fixed(scheme.fees, 2)} USDT · 资金费{' '}
              {fixedSigned(result.funding.totalCost, 2)} USDT · 空仓时间占比{' '}
              {fixed(scheme.flatRatioPct, 1)}%
            </p>
          </section>

          <section className="panel-block">
            <h3>年度拆账与离场汇总</h3>
            <table className="plain-table">
              <thead>
                <tr>
                  <th>年份</th>
                  <th>完成轮次</th>
                  <th>已实现净盈亏（USDT）</th>
                </tr>
              </thead>
              <tbody>
                {scheme.yearly.map((row) => (
                  <tr key={row.year}>
                    <td>{row.year}</td>
                    <td>{row.trades}</td>
                    <td className={row.pnl >= 0 ? 'up' : 'down'}>
                      {fixedSigned(row.pnl, 2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="martingale-exit-summary" aria-label="离场汇总">
              <div className="martingale-exit-chip up">
                <span>固定止盈 / 中轨回归</span>
                <b>
                  {exitSummary.fixedTp} / {exitSummary.midBand} 轮
                </b>
                <small>
                  止盈档位 {Number((scheme.params.takeProfitPct * 100).toFixed(2))}
                  % 整轮全平
                  {scheme.params.midBandExit
                    ? '；回归上一根 15m 布林中轨且盈利时先平'
                    : '；本方案不启用中轨回归'}
                </small>
              </div>
              <div className="martingale-exit-chip warn">
                <span>硬止损</span>
                <b>{exitSummary.stop} 轮</b>
                <small>
                  {scheme.params.stopLossPct
                    ? `相对持仓均价反向 ${Number(
                        (scheme.params.stopLossPct * 100).toFixed(2),
                      )}%`
                    : '当前不设硬止损，由全仓强平兜底'}
                </small>
              </div>
              <div className="martingale-exit-chip down">
                <span>爆仓强平</span>
                <b>{exitSummary.liquidation} 轮</b>
                <small>
                  全仓 10x / 维持保证金率{' '}
                  {(data.params.maintenanceMarginRate * 100).toFixed(1)}% 逐根重算
                </small>
              </div>
              <div className="martingale-exit-chip">
                <span>最小强平缓冲 / 峰值保证金</span>
                <b>
                  {fixed(risk.minLiquidationBufferPct, 2)}% /{' '}
                  {fixed(risk.peakMarginUsed, 0)} U
                </b>
                <small>
                  最大账户敞口 {fixed(risk.peakExposurePct, 1)}% · 平均持仓层数{' '}
                  {fixed(risk.avgLayers, 2)} · 最高 {risk.maxLayersReached} 层
                </small>
              </div>
            </div>
          </section>

          <section className="panel-block">
            <TradeSectionTitle
              label="多周期趋势共振马丁"
              count={trades.length}
              hint={`初始本金 100,000 USDT，${marginModeLabel} ${leverage}x；每轮最大保证金 ${scheme.params.marginBudget.toLocaleString(
                'en-US',
              )} USDT（满层名义 ${scheme.params.totalNotional.toLocaleString(
                'en-US',
              )} USDT），最多 ${scheme.params.maxLayers} 层，加仓间距 = 上一根已收盘 1H ATR(14) × ${scheme.params.atr1hMultiple}；固定止盈按均价 ${Number(
                (scheme.params.takeProfitPct * 100).toFixed(2),
              )}%${
                scheme.params.midBandExit ? ' 或回归 15m 布林中轨' : ''
              }；${
                scheme.params.stopLossPct
                  ? `相对均价反向 ${Number(
                      (scheme.params.stopLossPct * 100).toFixed(2),
                    )}% 硬止损`
                  : '不设硬止损'
              }。每层按名义 × ${fixed(data.params.feeRate * 100, 2)}% 收手续费，8 小时结算点逐期计资金费。`}
            />
            {trades.length || floating ? (
              <MartingaleTradeTable
                trades={trades}
                floating={floating}
                lastBarTs={result.status?.barTs ?? data.barTs ?? null}
                onTradeClick={tradeFocus.focusTrade}
                selectedTradeId={tradeFocus.selectedTradeId}
              />
            ) : (
              <p className="empty-hint">该子策略在全周期没有成交。</p>
            )}
            <p className="chart-hint">
              回测区间 {dayOf(data.from)} → {dayOf(data.to)}（{data.bars} 根
              15m，连续单段）；平均开仓间隔{' '}
              {openInterval(data.from, data.to, stats.count).value}；拖动 /
              滚轮查看全部 {trades.length} 轮与未平仓。已实现最大回撤{' '}
              {fixed(stats.maxDrawdown, 2)}%，含浮亏最大回撤{' '}
              {fixed(risk.maxMtMDrawdownPct, 2)}%，单轮最差{' '}
              {fixedSigned(risk.worstCycleLoss, 2)} USDT。
            </p>
          </section>

          <ul className="disclaimer disclaimer-list panel-block">
            <li>
              全周期单段回测（2025-01-01 起全部 15m 已收盘数据
              {data.days ? `，共 ${data.days} 天` : ''}连续）：4H 方向使用 180
              天预热的 4H 已收盘 K 线（EMA50 / EMA200 / ADX14），1H ATR(14) 取本根
              15m 开盘前已收盘的 1H K 线；首单在 15m / 1H 确认根收盘成交。
            </li>
            {data.riskNotes.map((note) => (
              <li key={note}>{note}</li>
            ))}
            <li>{data.overfitNote}</li>
            <li>{data.funding.note}</li>
          </ul>
        </>
      ) : null}
    </div>
  );
}

export default TrendResonanceView;
