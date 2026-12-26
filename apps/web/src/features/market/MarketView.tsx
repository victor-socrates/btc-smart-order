import {
  BookOpen,
  LayoutGrid,
  LoaderCircle,
  RotateCcw,
  TriangleAlert,
} from 'lucide-react';
import { StrategyPanel } from '@/features/signals/StrategyPanel';
import { KdjResonanceView } from '@/features/custom/KdjResonanceView';
import { EmaTrendView } from '@/features/custom/EmaTrendView';
import { FearGreedView } from '@/features/custom/FearGreedView';
import { MartingaleView } from '@/features/custom/MartingaleView';
import { RegimeMartingaleView } from '@/features/custom/RegimeMartingaleView';
import { TrendResonanceView } from '@/features/custom/TrendResonanceView';
import type { TrendResonanceSchemeId } from '@/types/custom';
import {
  StrategyDescriptionDialog,
  type StrategyDescriptionSection,
} from '@/features/custom/StrategyDescriptionDialog';
import type { MartingaleSchemeId } from '@/types/custom';
import { SentimentView } from '@/features/sentiment/SentimentView';
import { IndicatorGuideDialog } from '@/features/strategy-guide/IndicatorGuideDialog';
import { StrategySummaryPage } from '@/features/strategy-summary/StrategySummaryPage';
import { buildStrategyGuide } from '@/features/strategy-guide/strategyGuides';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Tooltip } from '@/components/Tooltip';
import { usePreferences } from '@/stores/preferences';
import { useEffect, useState } from 'react';
import type { SentimentStrategyTab } from '@/types/sentiment';
import type { IndicatorConfig } from './lib/indicators';
import { strategyIndicators } from './lib/strategyIndicators';
import { ChartPanel } from './components/ChartPanel';
import { IndicatorBar } from './components/IndicatorBar';
import { TimeframeBar } from './components/TimeframeBar';
import { TopBar } from './components/TopBar';
import { useMarket } from './hooks/useMarket';
import { usePulse } from './hooks/usePulse';
import {
  MARTINGALE_NAV_GROUPS,
  VIEW_GROUPS,
  VIEW_TABS,
  groupOfView,
  type View,
} from './lib/views';

export function MarketView() {
  const market = useMarket();
  const pulse = usePulse();
  const theme = usePreferences((state) => state.theme);
  const colorMode = usePreferences((state) => state.colorMode);
  const indicators = usePreferences((state) => state.indicators);
  const view = usePreferences((state) => state.view);
  const setTheme = usePreferences((state) => state.setTheme);
  const setColorMode = usePreferences((state) => state.setColorMode);
  const setIndicators = usePreferences((state) => state.setIndicators);
  const setView = usePreferences((state) => state.setView);

  /** 策略页里手动开关指标只影响当前这次浏览，离开就丢弃，不写回首页偏好 */
  const [strategyOverlay, setStrategyOverlay] = useState<{
    view: Exclude<View, 'chart' | 'sentiment'>;
    config: IndicatorConfig;
  } | null>(null);
  /** 情绪页当前子策略：提到这里，顶部「指标说明」才能跟随 S1–S4 / 综合切换 */
  const [sentimentStrategy, setSentimentStrategy] =
    useState<SentimentStrategyTab>('S1');
  const [guideOpen, setGuideOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  /** 合约马丁格尔页面较长策略说明，收进子策略栏右侧「策略说明」对话框 */
  const [martingaleHelp, setMartingaleHelp] = useState<
    StrategyDescriptionSection[] | null
  >(null);
  const [martingaleHelpOpen, setMartingaleHelpOpen] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.color = colorMode;
  }, [theme, colorMode]);

  const showLoadingCover = market.loading && market.candles.length === 0;
  /** 当前视图所属的一级分类：一级选中态与二级行的显隐都由它决定 */
  const activeGroup = groupOfView(view);

  useEffect(() => {
    if (activeGroup.id !== 'martingale' || summaryOpen) {
      setMartingaleHelpOpen(false);
    }
  }, [activeGroup.id, summaryOpen]);

  // 盘面与情绪页用用户自己的选择；策略页用该策略实际计算的指标组合
  const displayConfig =
    view === 'chart' || view === 'sentiment'
      ? indicators
      : strategyOverlay?.view === view
        ? strategyOverlay.config
        : strategyIndicators(view);

  const handleConfigChange = (next: IndicatorConfig) => {
    if (view === 'chart' || view === 'sentiment') {
      setIndicators(next);
      return;
    }
    setStrategyOverlay({ view, config: next });
  };

  const guide = guideOpen
    ? buildStrategyGuide({
        view,
        sentimentStrategy,
        config: displayConfig,
      })
    : null;

  const makeTabButton = (id: View) => {
    const tab = VIEW_TABS.find((item) => item.id === id);
    if (!tab) return null;
    const TabIcon = tab.icon;
    return (
      <Tooltip
        key={tab.id}
        title={tab.label}
        meta={`${tab.tech.length} 项技术项`}
        sections={[
          {
            label: '包含技术项',
            content: (
              <ul className="tooltip-list">
                {tab.tech.map((item) => (
                  <li key={item.label}>{item.label}</li>
                ))}
              </ul>
            ),
          },
        ]}
      >
        <button
          type="button"
          role="tab"
          aria-selected={!summaryOpen && view === tab.id}
          className={`view-tab ${!summaryOpen && view === tab.id ? 'active' : ''}`}
          onClick={() => {
            // 重新进入任何视图都按该策略的预设重建，不让上一次的手动调整带过去
            setSummaryOpen(false);
            setStrategyOverlay(null);
            setView(tab.id);
          }}
        >
          {activeGroup.id === 'martingale' ? null : (
            <TabIcon className="ui-icon" size={13} />
          )}
          {tab.label}
        </button>
      </Tooltip>
    );
  };
  const subTabButtons = activeGroup.views.map((id) => makeTabButton(id));
  const activeMartingaleFamily = MARTINGALE_NAV_GROUPS.find(
    (group) => group.views.length > 1 && group.views.includes(view),
  );
  const familyTabButtons = (activeMartingaleFamily?.views ?? []).map((id) =>
    makeTabButton(id),
  );
  const martingaleGroupButtons = MARTINGALE_NAV_GROUPS.map((group) => {
    const active = !summaryOpen && group.views.includes(view);
    return (
      <button
        key={group.id}
        type="button"
        role="tab"
        aria-selected={active}
        className={`view-tab ${active ? 'active' : ''}`}
        onClick={() => {
          setSummaryOpen(false);
          setStrategyOverlay(null);
          if (group.views.includes(view)) return;
          setView(group.views[0]);
        }}
      >
        {group.label}
      </button>
    );
  });
  return (
    <div className="app">
      <TopBar
        ticker={market.ticker}
        connState={market.connState}
        sourceLabel={market.source?.label ?? '连接中'}
        fallbackNote={market.fallbackNote}
        pulse={pulse.data ?? null}
      />

      <TimeframeBar
        timeframe={market.timeframe}
        onTimeframeChange={market.setTimeframe}
        config={indicators}
        onConfigChange={setIndicators}
        theme={theme}
        onThemeChange={setTheme}
        colorMode={colorMode}
        onColorModeChange={setColorMode}
        barCount={market.candles.length}
      />

      <nav className="view-tabs" role="tablist" aria-label="视图分类">
        {VIEW_GROUPS.map((group) => {
          const active = !summaryOpen && group.id === activeGroup.id;
          return (
            <span key={group.id} className="view-group-wrap">
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className={`view-group ${active ? 'active' : ''}`}
                onClick={() => {
                  // 汇总页里点分类先退出汇总；切分类时进入该分类的第一个视图
                  if (summaryOpen) {
                    setSummaryOpen(false);
                    if (group.id === activeGroup.id) return;
                  } else if (active) {
                    return;
                  }
                  setStrategyOverlay(null);
                  setView(group.views[0]);
                }}
              >
                {group.label}
              </button>
            </span>
          );
        })}
        <button
          type="button"
          className="guide-btn"
          aria-haspopup="dialog"
          onClick={() => setGuideOpen(true)}
        >
          <BookOpen className="ui-icon" size={13} />
          指标说明
        </button>
        <button
          type="button"
          className={`guide-btn summary-btn ${summaryOpen ? 'active' : ''}`}
          aria-pressed={summaryOpen}
          onClick={() => {
            setGuideOpen(false);
            setSummaryOpen(true);
          }}
        >
          <LayoutGrid className="ui-icon" size={13} />
          策略汇总
        </button>
      </nav>

      {/* 只有一项的分类（通道/形态/量价/情绪/六/七）直接进那一页，不占第二行 */}
      {activeGroup.views.length > 1 ? (
        activeGroup.id === 'martingale' ? (
          <>
            <nav
              className="view-subtabs martingale-subtabs"
              aria-label="合约马丁格尔方案"
            >
              <div
                className="segmented-control"
                role="tablist"
                aria-label="合约马丁格尔方案"
              >
                {martingaleGroupButtons}
              </div>
            </nav>
            {activeMartingaleFamily && !summaryOpen ? (
              <nav
                className="view-subtabs martingale-subtabs martingale-m4-subtabs"
                aria-label={`${activeMartingaleFamily.label}方案切换`}
              >
                <div
                  className="segmented-control"
                  role="tablist"
                  aria-label={`${activeMartingaleFamily.label}方案切换`}
                >
                  {familyTabButtons}
                </div>
                {martingaleHelp ? (
                  <button
                    type="button"
                    className="martingale-doc-btn"
                    aria-haspopup="dialog"
                    onClick={() => setMartingaleHelpOpen(true)}
                  >
                    <BookOpen className="ui-icon" size={13} />
                    策略说明
                  </button>
                ) : null}
              </nav>
            ) : null}
          </>
        ) : (
          <nav
            className="view-subtabs"
            role="tablist"
            aria-label="当前分类下的策略"
          >
            {subTabButtons}
          </nav>
        )
      ) : null}

      <main
        className={`chart-area ${!summaryOpen && view === 'chart' ? 'fit' : 'scroll'}`}
      >
        {summaryOpen ? (
          <ErrorBoundary resetKey="summary" title="策略汇总页渲染失败">
            <StrategySummaryPage />
          </ErrorBoundary>
        ) : view === 'chart' ? (
          <ErrorBoundary
            resetKey={`chart-${market.timeframe}`}
            title="K 线视图渲染失败"
          >
            <>
              <div className="chart-stage">
                <ChartPanel
                  candles={market.candles}
                  config={displayConfig}
                  theme={theme}
                  colorMode={colorMode}
                  timeframe={market.timeframe}
                  dataVersion={market.dataVersion}
                  fitHeight
                />

                {showLoadingCover ? (
                  <div className="cover">
                    <LoaderCircle className="ui-icon animate-spin" size={16} />
                    正在加载 BTC/USDT 永续 K 线…
                  </div>
                ) : null}

                {market.error ? (
                  <div className="cover error">
                    <TriangleAlert className="ui-icon" size={16} />
                    <span>{market.error}</span>
                    <button onClick={market.reload}>
                      <RotateCcw className="ui-icon" size={13} />
                      重试
                    </button>
                  </div>
                ) : null}
              </div>

              <IndicatorBar
                config={displayConfig}
                onChange={handleConfigChange}
                timeframe={market.timeframe}
              />
            </>
          </ErrorBoundary>
        ) : view === 'sentiment' ? (
          <ErrorBoundary resetKey="sentiment" title="情绪视图渲染失败">
            <SentimentView
              candles={market.candles}
              dataVersion={market.dataVersion}
              timeframe={market.timeframe}
              config={displayConfig}
              onConfigChange={handleConfigChange}
              theme={theme}
              colorMode={colorMode}
              strategy={sentimentStrategy}
              onStrategyChange={setSentimentStrategy}
            />
          </ErrorBoundary>
        ) : view === 'K1' ? (
          <ErrorBoundary resetKey="K1" title="KDJ 双周期拐点共振视图渲染失败">
            <KdjResonanceView
              candles={market.candles}
              dataVersion={market.dataVersion}
              timeframe={market.timeframe}
              config={displayConfig}
              onConfigChange={handleConfigChange}
              theme={theme}
              colorMode={colorMode}
            />
          </ErrorBoundary>
        ) : view === 'K2' ? (
          <ErrorBoundary resetKey="K2" title="恐惧指数极值确认视图渲染失败">
            <FearGreedView
              candles={market.candles}
              dataVersion={market.dataVersion}
              timeframe={market.timeframe}
              config={displayConfig}
              onConfigChange={handleConfigChange}
              theme={theme}
              colorMode={colorMode}
            />
          </ErrorBoundary>
        ) : view === 'T1' || view === 'T2' || view === 'T3' ? (
          <ErrorBoundary
            resetKey={view}
            title={`${
              view === 'T3'
                ? '均线滞回带 / 周期对照'
                : view === 'T2'
                  ? 'MA'
                  : 'EMA'
            } 视图渲染失败`}
          >
            <EmaTrendView
              candles={market.candles}
              dataVersion={market.dataVersion}
              timeframe={market.timeframe}
              config={displayConfig}
              onConfigChange={handleConfigChange}
              theme={theme}
              colorMode={colorMode}
              method={view === 'T2' ? 'ma' : 'ema'}
              viewId={view}
            />
          </ErrorBoundary>
        ) : view === 'TM1' ||
          view === 'TM2' ||
          view === 'TM3' ||
          view === 'TM4' ||
          view === 'TM5' ||
          view === 'TM6' ? (
          <ErrorBoundary resetKey={view} title="多周期趋势共振马丁视图渲染失败">
            <TrendResonanceView
              candles={market.candles}
              dataVersion={market.dataVersion}
              timeframe={market.timeframe}
              config={displayConfig}
              onConfigChange={handleConfigChange}
              theme={theme}
              colorMode={colorMode}
              schemeId={view as TrendResonanceSchemeId}
              onSchemeChange={setView}
            />
          </ErrorBoundary>
        ) : view === 'RM' ? (
          <ErrorBoundary resetKey="RM" title="状态机马丁格尔视图渲染失败">
            <RegimeMartingaleView
              candles={market.candles}
              dataVersion={market.dataVersion}
              timeframe={market.timeframe}
              config={displayConfig}
              onConfigChange={handleConfigChange}
              theme={theme}
              colorMode={colorMode}
            />
          </ErrorBoundary>
        ) : view === 'M1' ||
          view === 'M2' ||
          view === 'M3' ||
          view === 'M3L' ||
          view === 'M4' ||
          view === 'M5' ||
          view === 'M6' ||
          view === 'M7' ||
          view === 'M8' ||
          view === 'M9' ||
          view === 'M10' ||
          view === 'M11' ||
          view === 'M12' ||
          view === 'M13' ||
          view === 'M14' ||
          view === 'M15' ? (
          <ErrorBoundary resetKey={view} title="合约马丁格尔视图渲染失败">
            <MartingaleView
              candles={market.candles}
              dataVersion={market.dataVersion}
              timeframe={market.timeframe}
              config={displayConfig}
              onConfigChange={handleConfigChange}
              theme={theme}
              colorMode={colorMode}
              schemeId={view as MartingaleSchemeId}
              onSchemeChange={setView}
              onDescriptionChange={setMartingaleHelp}
            />
          </ErrorBoundary>
        ) : (
          <ErrorBoundary resetKey={view} title="策略视图渲染失败">
            <StrategyPanel
              strategy={view}
              candles={market.candles}
              dataVersion={market.dataVersion}
              timeframe={market.timeframe}
              config={displayConfig}
              onConfigChange={handleConfigChange}
              theme={theme}
              colorMode={colorMode}
            />
          </ErrorBoundary>
        )}
      </main>

      {guide ? (
        <IndicatorGuideDialog
          key={guide.key}
          guide={guide}
          onClose={() => setGuideOpen(false)}
        />
      ) : null}

      {martingaleHelpOpen && martingaleHelp && activeGroup.id === 'martingale' ? (
        <StrategyDescriptionDialog
          title="八、合约马丁格尔"
          sections={martingaleHelp}
          onClose={() => setMartingaleHelpOpen(false)}
        />
      ) : null}
    </div>
  );
}
