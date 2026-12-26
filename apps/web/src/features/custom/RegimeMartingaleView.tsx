import { useMemo } from 'react';
import { LoaderCircle, ShieldAlert, TriangleAlert } from 'lucide-react';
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
  dayOf,
} from '@/features/backtest/ui';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import type { Candle, Timeframe } from '@/types/market';
import type { Regime4H, RegimeMartingaleResponse } from '@/types/custom';
import { useRegimeMartingale } from './hooks/useRegimeMartingale';
import { MartingaleTradeTable } from './MartingaleTradeTable';

const REGIME_LABEL: Record<Regime4H, string> = {
  UP: '上升趋势 UP',
  DOWN: '下降趋势 DOWN',
  RANGE: '震荡市 RANGE',
  HOLD: '压缩 / 过渡 HOLD',
};

const REGIME_SHORT: Record<Regime4H, string> = {
  UP: 'UP · 只做多',
  DOWN: 'DOWN · 只做空',
  RANGE: 'RANGE · 双开',
  HOLD: 'HOLD · 冻结',
};

const REGIME_ORDER: Regime4H[] = ['UP', 'DOWN', 'RANGE', 'HOLD'];

function fmtPct(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return '--';
  return `${value.toFixed(digits)}%`;
}

function StateCard({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint: string;
  tone?: 'up' | 'down';
}) {
  return (
    <div className="stat-card">
      <span className="stat-card-label">{label}</span>
      <span className={`stat-card-value ${tone ?? ''}`}>{value}</span>
      <span className="stat-card-hint">{hint}</span>
    </div>
  );
}

export function RegimeMartingaleView({
  candles,
  dataVersion,
  timeframe,
  config,
  onConfigChange,
  theme,
  colorMode,
}: {
  candles: Candle[];
  dataVersion: number;
  timeframe: Timeframe;
  config: IndicatorConfig;
  onConfigChange: (config: IndicatorConfig) => void;
  theme: Theme;
  colorMode: ColorMode;
}) {
  const backtest = useRegimeMartingale();
  const data = backtest.data as RegimeMartingaleResponse | undefined;
  const result = data?.result ?? null;
  const stats = result?.stats ?? null;
  const risk = result?.risk ?? null;
  const floating = result?.floating ?? null;
  const trades = result?.trades ?? [];

  const history = useChartHistory({
    candles,
    dataVersion,
    timeframe,
    resetKey: 'custom-RM',
    targetTs: data?.from ?? null,
  });
  const tradeFocus = useTradeFocus(
    history.ensureTimestamp,
    'custom-RM',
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
        marker.reason === 'trail'
          ? '移动止盈'
          : marker.reason === 'timeout'
            ? '时间止损'
            : marker.reason === 'circuit'
              ? '账户硬熔断'
              : marker.reason === 'liquidation'
                ? '爆仓强平'
                : marker.reason === 'tp'
                  ? '深层限价逃生'
                  : undefined,
    }));
  }, [result, data?.barTs]);

  const signalMarkers: ChartSignalMarker[] = useMemo(
    () =>
      (data?.signals ?? []).map((signal, index) => ({
        id: `rm-signal-${index}-${signal.ts}`,
        ts: signal.ts,
        side: signal.side,
        label: signal.label,
        note: signal.note,
      })),
    [data?.signals],
  );

  const state = data?.lastState ?? null;
  const exitSummary = useMemo(() => {
    const counts: Record<string, number> = {
      trail: 0,
      tp: 0,
      timeout: 0,
      circuit: 0,
      liquidation: 0,
    };
    for (const trade of trades) {
      if (trade.reason in counts) counts[trade.reason] += 1;
    }
    return counts;
  }, [trades]);

  return (
    <div className="strategy-page">
      <header className="strategy-head stuck">
        <div className="strategy-title">
          <h2>
            <ShieldAlert className="ui-icon" size={16} />
            九、状态机马丁格尔
          </h2>
          <span className="strategy-tag muted">
            全仓 10x · L0 2,000 U · 1.25x · 5 层 · 动态上限 1 万 / 2 万 U
          </span>
          <span className="strategy-tag muted">
            4H 定方向 · 8h 资金费率门控 · 15m 触发
          </span>
        </div>
        <p className="strategy-desc">
          {data?.summary ??
            '4H 状态机定方向、8h 资金费率做门控、15m 触发开仓 / 补仓 / 出场：全仓 10x、L0 2,000 USDT、1.25x 几何加仓、动态保证金上限 10,000 / 20,000 USDT。'}
        </p>
        {data ? (
          <p className="chart-hint">
            参数：固定本金 {data.params.principal.toLocaleString('en-US')} USDT · 全仓{' '}
            {data.params.leverage}x · L0 保证金 {data.params.l0Margin.toLocaleString('en-US')}{' '}
            USDT（名义 {data.params.l0Notional.toLocaleString('en-US')} USDT）· 加仓倍数{' '}
            {data.params.stepMult}x · 最多 {data.params.maxLayers} 层 · 上限{' '}
            {data.params.capBaseMargin.toLocaleString('en-US')} /{' '}
            {data.params.capBoostMargin.toLocaleString('en-US')} USDT · taker{' '}
            {(data.params.feeRate * 100).toFixed(2)}% · 维持保证金率{' '}
            {(data.params.maintenanceMarginRate * 100).toFixed(1)}% · 资金费 8h 结算
          </p>
        ) : null}
      </header>

      {backtest.isLoading ? (
        <div className="backtest-loading">
          <LoaderCircle className="ui-icon animate-spin" size={14} />
          <span>
            正在拉取 2025-01-01 至今的 15m 已收盘 K 线、4H 预热历史、1h ATR 与 8h
            资金费率，并逐根回放 4H 状态机 / 15m 入场 / 补仓 / 强平 / 熔断，首次约
            30–90 秒；之后每根新 K 线收盘自动重算…
          </span>
        </div>
      ) : null}
      {backtest.error ? (
        <div className="backtest-loading error">
          <TriangleAlert className="ui-icon" size={14} />
          <span>回测失败：{(backtest.error as Error).message}</span>
        </div>
      ) : null}

      {data && result && stats && risk ? (
        <>
          <section className="panel-block">
            <h3>当前 4H 状态机快照</h3>
            <section className="stats-grid">
              <StateCard
                label="4H 状态"
                value={state ? REGIME_SHORT[state.regime] : '--'}
                hint={state ? `原始判定 ${state.raw} · 连续 2 根 4H 确认` : '等待状态机数据'}
                tone={
                  state?.regime === 'UP'
                    ? 'up'
                    : state?.regime === 'DOWN'
                      ? 'down'
                      : undefined
                }
              />
              <StateCard
                label="当前总保证金上限"
                value={
                  state
                    ? `${state.cap.toLocaleString('en-US')} USDT`
                    : '--'
                }
                hint={
                  state
                    ? state.boosted
                      ? '趋势 + 资金费率顺风 → 升档 20,000 USDT'
                      : state.headwind
                        ? '资金费率逆风 → 锁回 10,000 并停补'
                        : '常态上限 10,000 USDT'
                    : '--'
                }
              />
              <StateCard
                label="8h 资金费率 / Z-Score"
                value={
                  state && state.frRate !== null
                    ? `${(state.frRate * 100).toFixed(4)}%`
                    : '--'
                }
                hint={
                  state
                    ? `Z-Score ${state.frZ !== null ? state.frZ.toFixed(2) : '--'}（近 90 期）`
                    : '--'
                }
              />
              <StateCard
                label="ER(14) / ADX(14)"
                value={
                  state
                    ? `${state.er !== null ? state.er.toFixed(2) : '--'} / ${
                        state.adx !== null ? state.adx.toFixed(1) : '--'
                      }`
                    : '--'
                }
                hint="ER ≥0.35 且 ADX ≥25 才允许趋势状态；ER <0.25 为震荡"
              />
              <StateCard
                label="4H BOLL 带宽分位"
                value={state ? fmtPct((state.bbwPct ?? 0) * 100, 0) : '--'}
                hint="90 天（540 根 4H）分位：<15% 压缩 HOLD；≥15% 才允许趋势 / 震荡"
              />
              <StateCard
                label="权益高点回撤"
                value={state ? fmtPct(state.ddPct, 2) : '--'}
                hint="≤ −10% 强制把总保证金上限锁回 10,000"
                tone={state && state.ddPct <= -10 ? 'down' : undefined}
              />
            </section>
            <p className="chart-hint">
              账户：钱包余额 {fixed(result.balance, 2)} USDT · 含浮仓估值{' '}
              {fixed(result.equityValue, 2)} USDT · 峰值合计保证金{' '}
              {fixed(data.counters.maxCombinedMarginUsed, 2)} USDT ·
              硬熔断 {data.counters.hardStops} 次 · 月度停机 {data.counters.monthlyHalts}{' '}
              次 · 移动止盈 {data.counters.trailingExits} 次 · 时间止损{' '}
              {data.counters.timeStops} 次
            </p>
          </section>

          <StatusPanel
            status={result.status}
            modeLabel="状态机马丁格尔 · 全仓 10x"
          />

          <section className="panel-block">
            <h3>策略规则与风控闸门</h3>
            <ul className="rule-list">
              {data.rules.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
              {data.riskNotes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </section>

          <StatsCards
            result={result}
            from={data.from}
            to={data.to}
            hideReversals
            countLabel="完成轮次"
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
            <h3>按日盈亏净值走势 · 状态机马丁格尔（已实现净值）</h3>
            <DailyEquityChart points={result.equity} />
          </section>

          <section className="panel-block">
            <h3>4H 状态分布与分状态拆账</h3>
            <table className="plain-table">
              <thead>
                <tr>
                  <th>4H 状态</th>
                  <th>K 线数（15m）</th>
                  <th>开仓轮数</th>
                  <th>盈利轮数</th>
                  <th>净盈亏（USDT）</th>
                </tr>
              </thead>
              <tbody>
                {REGIME_ORDER.map((regime) => {
                  const bucket = data.regimeTrades[regime];
                  return (
                    <tr key={regime}>
                      <td>{REGIME_LABEL[regime]}</td>
                      <td>{data.regimeBars[regime].toLocaleString('en-US')}</td>
                      <td>{bucket.trades}</td>
                      <td>{bucket.wins}</td>
                      <td className={bucket.pnl >= 0 ? 'up' : 'down'}>
                        {fixedSigned(bucket.pnl, 2)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="chart-hint">
              状态统计按每根 15m 收盘时已知的 4H 确认状态归类；分状态盈亏按开首单时的 4H
              状态归集，未含浮动持仓。当前仍持仓：
              {floating
                ? `${floating.side === 'long' ? '多' : '空'} ${floating.layers} 层，均价 ${fixed(
                    floating.entryPrice,
                    1,
                  )}，浮动 ${fixedSigned(floating.pnl, 2)} USDT`
                : '空仓'}
              。
            </p>
          </section>

          <section className="panel-block">
            <TradeSectionTitle
              label="状态机马丁格尔"
              count={trades.length}
              hint={`初始本金 100,000 USDT，全仓 10x；L0 保证金 2,000 USDT（名义 20,000）、每层 ×1.25、最多 5 层，总保证金上限常态 10,000 / 升档 20,000 USDT；每层按名义 × ${fixed(
                data.params.feeRate * 100,
                2,
              )}% 收手续费，平仓按总数量 × 平仓价 × 同费率，8 小时结算点逐期计资金费（多头付正费率、空头收正费率）。平仓原因区分：浅层移动止盈 / 深层固定限价逃生 / 时间止损 / 账户硬熔断 / 爆仓强平。`}
            />
            <div className="martingale-exit-summary" aria-label="离场汇总">
              <div className="martingale-exit-chip">
                <span>完成轮次</span>
                <b>{trades.length} 轮</b>
                <small>
                  {floating
                    ? `另有浮动持仓（${floating.layers} 层）`
                    : '当前无浮动持仓'}
                </small>
              </div>
              <div className="martingale-exit-chip up">
                <span>浅层移动止盈</span>
                <b>{exitSummary.trail} 轮</b>
                <small>净利 +0.9% 激活，保本锁 +0.5%、回撤 0.3% 平仓</small>
              </div>
              <div className="martingale-exit-chip up">
                <span>深层限价逃生</span>
                <b>{exitSummary.tp} 轮</b>
                <small>L2+ 均价净利 +0.6% 立即全平</small>
              </div>
              <div className="martingale-exit-chip warn">
                <span>时间止损</span>
                <b>{exitSummary.timeout} 轮</b>
                <small>36h 保本微利 / 48h 深套且趋势转强全平</small>
              </div>
              <div className="martingale-exit-chip down">
                <span>熔断 / 强平</span>
                <b>{exitSummary.circuit + exitSummary.liquidation} 轮</b>
                <small>
                  账户硬熔断 {exitSummary.circuit} 轮 · 爆仓强平{' '}
                  {exitSummary.liquidation} 轮
                </small>
              </div>
            </div>
            {trades.length || floating ? (
              <MartingaleTradeTable
                trades={trades}
                floating={floating}
                lastBarTs={result.status?.barTs ?? data.barTs ?? null}
                onTradeClick={tradeFocus.focusTrade}
                selectedTradeId={tradeFocus.selectedTradeId}
              />
            ) : (
              <p className="empty-hint">该策略在全周期没有成交。</p>
            )}
            <p className="chart-hint">
              回测区间 {dayOf(data.from)} → {dayOf(data.to)}（{data.bars} 根 15m，连续单段）；
              平均开仓间隔 {openInterval(data.from, data.to, stats.count).value}；拖动 /
              滚轮查看全部 {trades.length} 轮与未平仓。最大回撤（已实现）{' '}
              {fixed(stats.maxDrawdown, 2)}%，含浮亏最大回撤{' '}
              {fixed(risk.maxMtMDrawdownPct, 2)}%。
            </p>
          </section>

          <ul className="disclaimer disclaimer-list panel-block">
            <li>
              全周期单段回测（2025-01-01 起全部 15m 已收盘数据
              {data.days ? `，共 ${data.days} 天` : ''}连续）：4H 状态机使用 2024
              年起预热的 4H 已收盘 K 线计算，状态连续 2 根确认后才生效；15m 信号当根收盘确认、次根 15m 收盘开首单。
            </li>
            <li>{data.overfitNote}</li>
            <li>{data.funding.note}</li>
          </ul>
        </>
      ) : null}
    </div>
  );
}

export default RegimeMartingaleView;
