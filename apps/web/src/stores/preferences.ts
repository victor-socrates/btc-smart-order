import { create } from 'zustand';
import type { ColorMode, Theme } from '@/features/market/lib/chartTheme';
import {
  DEFAULT_INDICATORS,
  normalizeIndicators,
  type IndicatorConfig,
} from '@/features/market/lib/indicators';
import {
  DEFAULT_TIMEFRAME,
  isTimeframe,
} from '@/features/market/lib/timeframes';
import { isView, type View } from '@/features/market/lib/views';
import type { ExitMode } from '@/types/backtest';
import type { Timeframe } from '@/types/market';

/** 视图 Tab 的记忆位置：刷新后回到上次停留的页面 */
const VIEW_STORAGE_KEY = 'btc-smart-order:view';
/** 视图编号版本：删掉策略 C 并重排编号后升到 2，旧记忆按映射迁移 */
const VIEW_SCHEMA_KEY = 'btc-smart-order:view-schema';
const VIEW_SCHEMA = '2';
/** 旧编号 → 新编号：原 D/E/F/G 依次前移一位；原 C 已下线，落到盘面 */
const LEGACY_VIEWS: Record<string, View> = { D: 'C', E: 'D', F: 'E', G: 'F' };
/** 指标（主图叠加 + 副图开关）的记忆位置 */
const INDICATORS_STORAGE_KEY = 'btc-smart-order:indicators';
/** 周期栏的记忆位置：刷新后回到上次选的周期 */
const TIMEFRAME_STORAGE_KEY = 'btc-smart-order:timeframe';
/** 离场口径的记忆位置：策略页与汇总页共用，刷新或切换页面后保持上次选择 */
const EXIT_MODE_STORAGE_KEY = 'btc-smart-order:exit-mode';
const DEFAULT_EXIT_MODE: ExitMode = 'atr';
/** 已下线的周期 → 仍然存在的近似周期；旧记忆按这张表回落，别让请求被服务端拒绝 */
const LEGACY_TIMEFRAMES: Record<string, Timeframe> = {
  '1s': '1m',
  '30s': '1m',
  '45m': '30m',
  '2h': '1h',
  '3h': '4h',
  '2d': '1d',
  '15d': '1w',
  '1Q': '1M',
};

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

function loadTimeframe(): Timeframe {
  try {
    const saved = window.localStorage.getItem(TIMEFRAME_STORAGE_KEY);
    if (!saved) return DEFAULT_TIMEFRAME;

    // 已下线的周期按近似周期回落，完全无法识别的残留值回到默认周期
    const next: Timeframe = LEGACY_TIMEFRAMES[saved]
      ? LEGACY_TIMEFRAMES[saved]
      : isTimeframe(saved)
        ? saved
        : DEFAULT_TIMEFRAME;

    if (next !== saved) window.localStorage.setItem(TIMEFRAME_STORAGE_KEY, next);
    return next;
  } catch {
    return DEFAULT_TIMEFRAME;
  }
}

function saveTimeframe(timeframe: Timeframe): void {
  try {
    window.localStorage.setItem(TIMEFRAME_STORAGE_KEY, timeframe);
  } catch {
    // 同上
  }
}

const isExitMode = (value: unknown): value is ExitMode =>
  value === 'atr' || value === 'reverse';

function loadExitMode(): ExitMode {
  try {
    const saved = window.localStorage.getItem(EXIT_MODE_STORAGE_KEY);
    if (!saved) return DEFAULT_EXIT_MODE;

    // 无法识别的残留值回到默认口径，并把脏值覆盖掉
    const next = isExitMode(saved) ? saved : DEFAULT_EXIT_MODE;
    if (next !== saved) window.localStorage.setItem(EXIT_MODE_STORAGE_KEY, next);
    return next;
  } catch {
    return DEFAULT_EXIT_MODE;
  }
}

function saveExitMode(mode: ExitMode): void {
  try {
    window.localStorage.setItem(EXIT_MODE_STORAGE_KEY, mode);
  } catch {
    // 同上
  }
}

interface PreferencesState {
  /** 默认深色盘面 + 绿涨红跌，浅色与红涨绿跌为开关 */
  theme: Theme;
  colorMode: ColorMode;
  indicators: IndicatorConfig;
  /** 周期栏：默认 15 分，刷新后恢复上次选择 */
  timeframe: Timeframe;
  /** 顶部视图 Tab：盘面或某个策略页 */
  view: View;
  /** 离场口径：默认 ATR 止盈止损，策略页与汇总页共用 */
  exitMode: ExitMode;
  setTheme: (theme: Theme) => void;
  setColorMode: (colorMode: ColorMode) => void;
  setIndicators: (indicators: IndicatorConfig) => void;
  setTimeframe: (timeframe: Timeframe) => void;
  setView: (view: View) => void;
  setExitMode: (mode: ExitMode) => void;
}

export const usePreferences = create<PreferencesState>((set) => ({
  theme: 'dark',
  colorMode: 'green-up',
  indicators: loadIndicators(),
  timeframe: loadTimeframe(),
  view: loadView(),
  exitMode: loadExitMode(),
  setTheme: (theme) => set({ theme }),
  setColorMode: (colorMode) => set({ colorMode }),
  setIndicators: (indicators) => {
    saveIndicators(indicators);
    set({ indicators });
  },
  setTimeframe: (timeframe) => {
    saveTimeframe(timeframe);
    set({ timeframe });
  },
  setView: (view) => {
    saveView(view);
    set({ view });
  },
  setExitMode: (mode) => {
    saveExitMode(mode);
    set({ exitMode: mode });
  },
}));
