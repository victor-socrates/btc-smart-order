import { useEffect } from 'react';
import { usePreferences } from '@/stores/preferences';
import { ChartPanel } from './components/ChartPanel';
import { TimeframeBar } from './components/TimeframeBar';
import { TopBar } from './components/TopBar';
import { useMarket } from './hooks/useMarket';

export function MarketView() {
  const market = useMarket();
  const theme = usePreferences((state) => state.theme);
  const colorMode = usePreferences((state) => state.colorMode);
  const indicators = usePreferences((state) => state.indicators);
  const setTheme = usePreferences((state) => state.setTheme);
  const setColorMode = usePreferences((state) => state.setColorMode);
  const setIndicators = usePreferences((state) => state.setIndicators);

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

      <main className="chart-area">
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
      </main>
    </div>
  );
}
