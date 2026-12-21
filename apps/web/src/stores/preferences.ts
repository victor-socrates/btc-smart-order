import { create } from 'zustand';
import type { ColorMode, Theme } from '@/features/market/lib/chartTheme';
import {
  DEFAULT_INDICATORS,
  normalizeIndicators,
  type IndicatorConfig,
} from '@/features/market/lib/indicators';
import { isView, type View } from '@/features/market/lib/views';

/** 视图 Tab 的记忆位置：刷新后回到上次停留的页面 */
const VIEW_STORAGE_KEY = 'btc-smart-order:view';
/** 视图编号版本：删掉策略 C 并重排编号后升到 2，旧记忆按映射迁移 */
const VIEW_SCHEMA_KEY = 'btc-smart-order:view-schema';
const VIEW_SCHEMA = '2';
/** 旧编号 → 新编号：原 D/E/F/G 依次前移一位；原 C 已下线，落到盘面 */
const LEGACY_VIEWS: Record<string, View> = { D: 'C', E: 'D', F: 'E', G: 'F' };
/** 指标（主图叠加 + 副图开关）的记忆位置 */
const INDICATORS_STORAGE_KEY = 'btc-smart-order:indicators';

function loadView(): View {
  try {
    const saved = window.localStorage.getItem(VIEW_STORAGE_KEY);
    const legacy = window.localStorage.getItem(VIEW_SCHEMA_KEY) !== VIEW_SCHEMA;
    const migrated =
      legacy && saved ? (LEGACY_VIEWS[saved] ?? saved) : saved;

    window.localStorage.setItem(VIEW_SCHEMA_KEY, VIEW_SCHEMA);

    if (isView(migrated)) {
      if (migrated !== saved) {
        window.localStorage.setItem(VIEW_STORAGE_KEY, migrated);
      }
      return migrated;
    }

    // 已下线的视图（例如已删除的策略 C）回落到盘面，并把残留值覆盖掉
    if (saved) window.localStorage.setItem(VIEW_STORAGE_KEY, 'chart');
    return 'chart';
  } catch {
    return 'chart';
  }
}

function saveView(view: View): void {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    // 隐私模式下写不进去，只保留内存里的状态
  }
}

function loadIndicators(): IndicatorConfig {
  try {
    const raw = window.localStorage.getItem(INDICATORS_STORAGE_KEY);
    return raw ? normalizeIndicators(JSON.parse(raw)) : DEFAULT_INDICATORS;
  } catch {
    return DEFAULT_INDICATORS;
  }
}

function saveIndicators(indicators: IndicatorConfig): void {
  try {
    window.localStorage.setItem(
      INDICATORS_STORAGE_KEY,
      JSON.stringify(indicators),
    );
  } catch {
    // 同上
  }
}

interface PreferencesState {
  /** 默认深色盘面 + 绿涨红跌，浅色与红涨绿跌为开关 */
  theme: Theme;
  colorMode: ColorMode;
  indicators: IndicatorConfig;
  /** 顶部视图 Tab：盘面或某个策略页 */
  view: View;
  setTheme: (theme: Theme) => void;
  setColorMode: (colorMode: ColorMode) => void;
  setIndicators: (indicators: IndicatorConfig) => void;
  setView: (view: View) => void;
}

export const usePreferences = create<PreferencesState>((set) => ({
  theme: 'dark',
  colorMode: 'green-up',
  indicators: loadIndicators(),
  view: loadView(),
  setTheme: (theme) => set({ theme }),
  setColorMode: (colorMode) => set({ colorMode }),
  setIndicators: (indicators) => {
    saveIndicators(indicators);
    set({ indicators });
  },
  setView: (view) => {
    saveView(view);
    set({ view });
  },
}));
