import { ChartCandlestick, Moon, Sun } from 'lucide-react';
import type { ColorMode, Theme } from '@/features/market/lib/chartTheme';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import { TIMEFRAME_SPECS } from '@/features/market/lib/timeframes';
import type { Timeframe } from '@/types/market';
import { IndicatorSettings } from './IndicatorSettings';

interface Props {
  timeframe: Timeframe;
  onTimeframeChange: (timeframe: Timeframe) => void;
  config: IndicatorConfig;
  onConfigChange: (config: IndicatorConfig) => void;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  colorMode: ColorMode;
  onColorModeChange: (colorMode: ColorMode) => void;
  barCount: number;
}

export function TimeframeBar({
  timeframe,
  onTimeframeChange,
  config,
  onConfigChange,
  theme,
  onThemeChange,
  colorMode,
  onColorModeChange,
  barCount,
}: Props) {
  return (
    <div className="toolbar">
      <div className="tabs">
        {TIMEFRAME_SPECS.map((item) => (
          <button
            key={item.id}
            className={`tab ${item.id === timeframe ? 'active' : ''}`}
            onClick={() => onTimeframeChange(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <span className="bar-count">
        <ChartCandlestick className="ui-icon" size={12} />
        {barCount} 根
      </span>

      <div className="toolbar-right">
        <div className="switch" role="group" aria-label="主题">
          <button
            className={theme === 'light' ? 'active' : ''}
            onClick={() => onThemeChange('light')}
          >
            <Sun className="ui-icon" size={12} />
            浅色
          </button>
          <button
            className={theme === 'dark' ? 'active' : ''}
            onClick={() => onThemeChange('dark')}
          >
            <Moon className="ui-icon" size={12} />
            深色
          </button>
        </div>

        <div className="switch" role="group" aria-label="涨跌配色">
          <button
            className={colorMode === 'green-up' ? 'active' : ''}
            onClick={() => onColorModeChange('green-up')}
          >
            绿涨红跌
          </button>
          <button
            className={colorMode === 'red-up' ? 'active' : ''}
            onClick={() => onColorModeChange('red-up')}
          >
            红涨绿跌
          </button>
        </div>

        <IndicatorSettings
          config={config}
          onChange={onConfigChange}
          timeframe={timeframe}
        />
      </div>
    </div>
  );
}
