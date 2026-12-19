import { create } from 'zustand';
import type { ColorMode, Theme } from '@/features/market/lib/chartTheme';
import {
  DEFAULT_INDICATORS,
  type IndicatorConfig,
} from '@/features/market/lib/indicators';

interface PreferencesState {
  /** 默认深色盘面 + 绿涨红跌，浅色与红涨绿跌为开关 */
  theme: Theme;
  colorMode: ColorMode;
  indicators: IndicatorConfig;
  setTheme: (theme: Theme) => void;
  setColorMode: (colorMode: ColorMode) => void;
  setIndicators: (indicators: IndicatorConfig) => void;
}

export const usePreferences = create<PreferencesState>((set) => ({
  theme: 'dark',
  colorMode: 'green-up',
  indicators: DEFAULT_INDICATORS,
  setTheme: (theme) => set({ theme }),
  setColorMode: (colorMode) => set({ colorMode }),
  setIndicators: (indicators) => set({ indicators }),
}));
