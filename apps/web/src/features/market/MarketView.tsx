import { StrategyPanel } from '@/features/signals/StrategyPanel';
import { usePreferences } from '@/stores/preferences';
import { useEffect } from 'react';
import { ChartPanel } from './components/ChartPanel';
import { IndicatorBar } from './components/IndicatorBar';
import { TimeframeBar } from './components/TimeframeBar';
import { TopBar } from './components/TopBar';
import { useMarket } from './hooks/useMarket';
import { VIEW_TABS } from './lib/views';

export function MarketView() {
  const market = useMarket();
  const theme = usePreferences((state) => state.theme);
  const colorMode = usePreferences((state) => state.colorMode);
  const indicators = usePreferences((state) => state.indicators);
  const view = usePreferences((state) => state.view);
  const setTheme = usePreferences((state) => state.setTheme);
  const setColorMode = usePreferences((state) => state.setColorMode);
  const setIndicators = usePreferences((state) => state.setIndicators);
  const setView = usePreferences((state) => state.setView);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.color = colorMode;
  }, [theme, colorMode]);

  const showLoadingCover = market.loading && market.candles.length === 0;

  return (
    <div className="app">
      <TopBar
        ticker={market.ticker}
        connState={market.connState}
        sourceLabel={market.source?.label ?? '连接中'}
        fallbackNote={market.fallbackNote}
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

      <nav className="view-tabs" role="tablist">
        {VIEW_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={view === tab.id}
            title={tab.tech.map((item) => item.label).join(' · ')}
            className={`view-tab ${view === tab.id ? 'active' : ''}`}
            onClick={() => setView(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      <main className={`chart-area ${view === 'chart' ? '' : 'scroll'}`}>
        {view === 'chart' ? (
          <>
            <div className="chart-stage">
              <ChartPanel
                candles={market.candles}
                config={indicators}
                theme={theme}
                colorMode={colorMode}
                timeframe={market.timeframe}
                dataVersion={market.dataVersion}
              />

              {showLoadingCover ? (
                <div className="cover">正在加载 BTC/USDT 永续 K 线…</div>
              ) : null}

              {market.error ? (
                <div className="cover error">
                  <span>{market.error}</span>
                  <button onClick={market.reload}>重试</button>
                </div>
              ) : null}
            </div>

            <IndicatorBar config={indicators} onChange={setIndicators} />
          </>
        ) : (
          <StrategyPanel
            strategy={view}
            candles={market.candles}
            dataVersion={market.dataVersion}
            timeframe={market.timeframe}
            config={indicators}
            onConfigChange={setIndicators}
            theme={theme}
            colorMode={colorMode}
          />
        )}
      </main>
    </div>
  );
}
