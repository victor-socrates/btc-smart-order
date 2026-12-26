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
import type {
  MartingaleStopLossTier,
  MartingaleTakeProfitTier,
} from '@/api/custom';
import type { MartingaleTrendRule } from '@/types/custom';
import type { ExitMode } from '@/types/backtest';
import type {
  EmaTrendLeverage,
  EmaTrendMarginMode,
  KdjLeverage,
  KdjMarginMode,
  KdjRiskSchemeId,
  MartingaleAtrMultiple,
  MartingaleMarginBudget,
  MartingaleMarginMode,
  TrendResonanceLayerOption,
  TrendResonanceLeverage,
  TrendResonanceMarginBudget,
  TrendResonanceStopLossTier,
  TrendResonanceTakeProfitTier,
} from '@/types/custom';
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
/** KDJ 杠杆的记忆位置：1x / 3x / 5x / 8x / 10x，默认 5x */
const KDJ_LEVERAGE_STORAGE_KEY = 'btc-smart-order:kdj-leverage';
const KDJ_LEVERAGE_OPTIONS: KdjLeverage[] = [1, 3, 5, 8, 10];
const DEFAULT_KDJ_LEVERAGE: KdjLeverage = 5;
/** KDJ 保证金模式的记忆位置：逐仓 / 全仓，默认逐仓；策略页与汇总页共用 */
const KDJ_MARGIN_STORAGE_KEY = 'btc-smart-order:kdj-margin';
const DEFAULT_KDJ_MARGIN: KdjMarginMode = 'isolated';
/** KDJ 风控方案的记忆位置：默认现状 baseline；策略页与汇总页共用 */
const KDJ_RISK_STORAGE_KEY = 'btc-smart-order:kdj-risk';
const KDJ_RISK_OPTIONS: KdjRiskSchemeId[] = [
  'baseline',
  'atr20',
  'atr25',
  'pct5',
  'trend',
  'trend_atr25',
];
const DEFAULT_KDJ_RISK: KdjRiskSchemeId = 'baseline';
/** EMA 双均线趋势反手的杠杆记忆位置：1x / 3x / 5x / 8x / 10x，默认 5x */
const EMA_TREND_LEVERAGE_STORAGE_KEY = 'btc-smart-order:ema-trend-leverage';
const EMA_TREND_LEVERAGE_OPTIONS: EmaTrendLeverage[] = [1, 3, 5, 8, 10];
const DEFAULT_EMA_TREND_LEVERAGE: EmaTrendLeverage = 5;
/** EMA 双均线趋势反手的保证金模式记忆位置：逐仓 / 全仓，默认逐仓 */
const EMA_TREND_MARGIN_STORAGE_KEY = 'btc-smart-order:ema-trend-margin';
const DEFAULT_EMA_TREND_MARGIN: EmaTrendMarginMode = 'isolated';
/** 合约马丁格尔参数的记忆位置：策略页与汇总页共用，保证两处是同一份回测输出 */
const MARTINGALE_MARGIN_STORAGE_KEY = 'btc-smart-order:martingale-margin';
const MARTINGALE_LAYERS_STORAGE_KEY = 'btc-smart-order:martingale-layers';
const MARTINGALE_TP_STORAGE_KEY = 'btc-smart-order:martingale-tp';
const MARTINGALE_STOP_LOSS_STORAGE_KEY = 'btc-smart-order:martingale-stop-loss';
const MARTINGALE_M8_RULE_STORAGE_KEY = 'btc-smart-order:martingale-m8-rule';
const MARTINGALE_ATR_STORAGE_KEY = 'btc-smart-order:martingale-atr';
const MARTINGALE_MARGIN_BUDGET_STORAGE_KEY = 'btc-smart-order:martingale-budget';
const MARTINGALE_LAYER_OPTIONS: (5 | 8 | 10)[] = [5, 8, 10];
const MARTINGALE_MARGIN_BUDGET_OPTIONS: MartingaleMarginBudget[] = [
  10_000, 20_000,
];
const MARTINGALE_TP_OPTIONS: MartingaleTakeProfitTier[] = [0.8, 1, 2, 3];
const MARTINGALE_STOP_LOSS_OPTIONS: MartingaleStopLossTier[] = [0, 3, 5, 8];
const MARTINGALE_ATR_OPTIONS: MartingaleAtrMultiple[] = [2, 3, 4, 6, 8, 10];
const MARTINGALE_M8_RULE_OPTIONS: MartingaleTrendRule[] = [
  'early',
  'accurate',
  'two_stage',
  'steady',
];
const DEFAULT_MARTINGALE_MARGIN: MartingaleMarginMode = 'isolated';
const DEFAULT_MARTINGALE_LAYERS: 5 | 8 | 10 = 5;
const DEFAULT_MARTINGALE_TP: MartingaleTakeProfitTier = 0.8;
const DEFAULT_MARTINGALE_STOP_LOSS: MartingaleStopLossTier = 0;
const DEFAULT_MARTINGALE_ATR: MartingaleAtrMultiple = 2;
const DEFAULT_MARTINGALE_MARGIN_BUDGET: MartingaleMarginBudget = 10_000;
const DEFAULT_MARTINGALE_M8_RULE: MartingaleTrendRule = 'early';
/** 十、多周期趋势共振马丁参数记忆：策略页与汇总页共用 */
const TREND_RESONANCE_MARGIN_KEY = 'btc-smart-order:trend-resonance-margin';
const TREND_RESONANCE_LEVERAGE_KEY = 'btc-smart-order:trend-resonance-leverage';
const TREND_RESONANCE_LAYERS_KEY = 'btc-smart-order:trend-resonance-layers';
const TREND_RESONANCE_TP_KEY = 'btc-smart-order:trend-resonance-tp';
const TREND_RESONANCE_SL_KEY = 'btc-smart-order:trend-resonance-stop-loss';
const TREND_RESONANCE_BUDGET_KEY = 'btc-smart-order:trend-resonance-budget';
const TREND_RESONANCE_LEVERAGE_OPTIONS: TrendResonanceLeverage[] = [3, 5, 8, 10];
const TREND_RESONANCE_LAYER_OPTIONS: TrendResonanceLayerOption[] = [5, 8, 10];
const TREND_RESONANCE_TP_OPTIONS: TrendResonanceTakeProfitTier[] = [
  1, 1.2, 1.5, 2, 3,
];
const TREND_RESONANCE_SL_OPTIONS: TrendResonanceStopLossTier[] = [
  0, 5, 8, 10, 12, 15,
];
const TREND_RESONANCE_BUDGET_OPTIONS: TrendResonanceMarginBudget[] = [
  10_000, 20_000,
];
const DEFAULT_TREND_RESONANCE_MARGIN: MartingaleMarginMode = 'cross';
const DEFAULT_TREND_RESONANCE_LEVERAGE: TrendResonanceLeverage = 10;
const DEFAULT_TREND_RESONANCE_LAYERS: TrendResonanceLayerOption = 5;
const DEFAULT_TREND_RESONANCE_TP: TrendResonanceTakeProfitTier = 1.2;
const DEFAULT_TREND_RESONANCE_SL: TrendResonanceStopLossTier = 0;
const DEFAULT_TREND_RESONANCE_BUDGET: TrendResonanceMarginBudget = 10_000;

function loadTrendResonanceMargin(): MartingaleMarginMode {
  try {
    const saved = window.localStorage.getItem(TREND_RESONANCE_MARGIN_KEY);
    if (saved === 'isolated' || saved === 'cross') return saved;
  } catch {
    // 隐私模式退回默认全仓
  }
  return DEFAULT_TREND_RESONANCE_MARGIN;
}

function saveTrendResonanceMargin(mode: MartingaleMarginMode): void {
  try {
    window.localStorage.setItem(TREND_RESONANCE_MARGIN_KEY, mode);
  } catch {
    // 忽略写入失败
  }
}

function loadTrendResonanceLeverage(): TrendResonanceLeverage {
  try {
    const saved = Number(window.localStorage.getItem(TREND_RESONANCE_LEVERAGE_KEY));
    if (TREND_RESONANCE_LEVERAGE_OPTIONS.includes(saved as TrendResonanceLeverage)) {
      return saved as TrendResonanceLeverage;
    }
  } catch {
    // 隐私模式退回默认杠杆
  }
  return DEFAULT_TREND_RESONANCE_LEVERAGE;
}

function saveTrendResonanceLeverage(leverage: TrendResonanceLeverage): void {
  try {
    window.localStorage.setItem(TREND_RESONANCE_LEVERAGE_KEY, String(leverage));
  } catch {
    // 忽略写入失败
  }
}

function loadTrendResonanceLayers(): TrendResonanceLayerOption {
  try {
    const saved = Number(window.localStorage.getItem(TREND_RESONANCE_LAYERS_KEY));
    if (TREND_RESONANCE_LAYER_OPTIONS.includes(saved as TrendResonanceLayerOption)) {
      return saved as TrendResonanceLayerOption;
    }
  } catch {
    // 隐私模式退回默认层数
  }
  return DEFAULT_TREND_RESONANCE_LAYERS;
}

function saveTrendResonanceLayers(layers: TrendResonanceLayerOption): void {
  try {
    window.localStorage.setItem(TREND_RESONANCE_LAYERS_KEY, String(layers));
  } catch {
    // 忽略写入失败
  }
}

function loadTrendResonanceTakeProfit(): TrendResonanceTakeProfitTier {
  try {
    const saved = Number(window.localStorage.getItem(TREND_RESONANCE_TP_KEY));
    if (TREND_RESONANCE_TP_OPTIONS.includes(saved as TrendResonanceTakeProfitTier)) {
      return saved as TrendResonanceTakeProfitTier;
    }
  } catch {
    // 隐私模式退回默认止盈档位
  }
  return DEFAULT_TREND_RESONANCE_TP;
}

function saveTrendResonanceTakeProfit(tier: TrendResonanceTakeProfitTier): void {
  try {
    window.localStorage.setItem(TREND_RESONANCE_TP_KEY, String(tier));
  } catch {
    // 忽略写入失败
  }
}

function loadTrendResonanceStopLoss(): TrendResonanceStopLossTier {
  try {
    const saved = Number(window.localStorage.getItem(TREND_RESONANCE_SL_KEY));
    if (TREND_RESONANCE_SL_OPTIONS.includes(saved as TrendResonanceStopLossTier)) {
      return saved as TrendResonanceStopLossTier;
    }
  } catch {
    // 隐私模式退回默认不设硬止损
  }
  return DEFAULT_TREND_RESONANCE_SL;
}

function saveTrendResonanceStopLoss(tier: TrendResonanceStopLossTier): void {
  try {
    window.localStorage.setItem(TREND_RESONANCE_SL_KEY, String(tier));
  } catch {
    // 忽略写入失败
  }
}

function loadTrendResonanceBudget(): TrendResonanceMarginBudget {
  try {
    const saved = Number(window.localStorage.getItem(TREND_RESONANCE_BUDGET_KEY));
    if (
      TREND_RESONANCE_BUDGET_OPTIONS.includes(saved as TrendResonanceMarginBudget)
    ) {
      return saved as TrendResonanceMarginBudget;
    }
  } catch {
    // 隐私模式退回默认保证金预算
  }
  return DEFAULT_TREND_RESONANCE_BUDGET;
}

function saveTrendResonanceBudget(budget: TrendResonanceMarginBudget): void {
  try {
    window.localStorage.setItem(TREND_RESONANCE_BUDGET_KEY, String(budget));
  } catch {
    // 忽略写入失败
  }
}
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

function loadKdjLeverage(): KdjLeverage {
  try {
    const saved = Number(window.localStorage.getItem(KDJ_LEVERAGE_STORAGE_KEY));
    if (KDJ_LEVERAGE_OPTIONS.includes(saved as KdjLeverage)) {
      return saved as KdjLeverage;
    }
    const fallback = DEFAULT_KDJ_LEVERAGE;
    window.localStorage.setItem(KDJ_LEVERAGE_STORAGE_KEY, String(fallback));
    return fallback;
  } catch {
    return DEFAULT_KDJ_LEVERAGE;
  }
}

function saveKdjLeverage(leverage: KdjLeverage): void {
  try {
    window.localStorage.setItem(KDJ_LEVERAGE_STORAGE_KEY, String(leverage));
  } catch {
    // 同上
  }
}

function loadKdjMarginMode(): KdjMarginMode {
  try {
    const saved = window.localStorage.getItem(KDJ_MARGIN_STORAGE_KEY);
    if (saved === 'isolated' || saved === 'cross') return saved;
  } catch {
    // 隐私模式或禁用 localStorage 时退回默认逐仓
  }
  return DEFAULT_KDJ_MARGIN;
}

function saveKdjMarginMode(mode: KdjMarginMode): void {
  try {
    window.localStorage.setItem(KDJ_MARGIN_STORAGE_KEY, mode);
  } catch {
    // 同上
  }
}

function loadKdjRiskScheme(): KdjRiskSchemeId {
  try {
    const saved = window.localStorage.getItem(KDJ_RISK_STORAGE_KEY);
    if (KDJ_RISK_OPTIONS.includes(saved as KdjRiskSchemeId)) {
      return saved as KdjRiskSchemeId;
    }
  } catch {
    // 隐私模式或禁用 localStorage 时退回默认风控方案
  }
  return DEFAULT_KDJ_RISK;
}

function saveKdjRiskScheme(scheme: KdjRiskSchemeId): void {
  try {
    window.localStorage.setItem(KDJ_RISK_STORAGE_KEY, scheme);
  } catch {
    // 同上
  }
}

function loadEmaTrendLeverage(): EmaTrendLeverage {
  try {
    const saved = Number(window.localStorage.getItem(EMA_TREND_LEVERAGE_STORAGE_KEY));
    if (EMA_TREND_LEVERAGE_OPTIONS.includes(saved as EmaTrendLeverage)) {
      return saved as EmaTrendLeverage;
    }
    window.localStorage.setItem(
      EMA_TREND_LEVERAGE_STORAGE_KEY,
      String(DEFAULT_EMA_TREND_LEVERAGE),
    );
  } catch {
    // 隐私模式下退回默认杠杆
  }
  return DEFAULT_EMA_TREND_LEVERAGE;
}

function saveEmaTrendLeverage(leverage: EmaTrendLeverage): void {
  try {
    window.localStorage.setItem(EMA_TREND_LEVERAGE_STORAGE_KEY, String(leverage));
  } catch {
    // 同上
  }
}

function loadEmaTrendMarginMode(): EmaTrendMarginMode {
  try {
    const saved = window.localStorage.getItem(EMA_TREND_MARGIN_STORAGE_KEY);
    if (saved === 'isolated' || saved === 'cross') return saved;
  } catch {
    // 隐私模式或禁用 localStorage 时退回默认逐仓
  }
  return DEFAULT_EMA_TREND_MARGIN;
}

function saveEmaTrendMarginMode(mode: EmaTrendMarginMode): void {
  try {
    window.localStorage.setItem(EMA_TREND_MARGIN_STORAGE_KEY, mode);
  } catch {
    // 同上
  }
}

function loadMartingaleMarginMode(): MartingaleMarginMode {
  try {
    const saved = window.localStorage.getItem(MARTINGALE_MARGIN_STORAGE_KEY);
    if (saved === 'isolated' || saved === 'cross') return saved;
  } catch {
    // 隐私模式或禁用 localStorage 时退回默认模式
  }
  return DEFAULT_MARTINGALE_MARGIN;
}

function saveMartingaleMarginMode(mode: MartingaleMarginMode): void {
  try {
    window.localStorage.setItem(MARTINGALE_MARGIN_STORAGE_KEY, mode);
  } catch {
    // 同上
  }
}

function loadMartingaleLayers(): 5 | 8 | 10 {
  try {
    const saved = Number(window.localStorage.getItem(MARTINGALE_LAYERS_STORAGE_KEY));
    if (MARTINGALE_LAYER_OPTIONS.includes(saved as 5 | 8 | 10)) {
      return saved as 5 | 8 | 10;
    }
  } catch {
    // 隐私模式或禁用 localStorage 时退回默认层数
  }
  return DEFAULT_MARTINGALE_LAYERS;
}

function saveMartingaleLayers(layers: 5 | 8 | 10): void {
  try {
    window.localStorage.setItem(MARTINGALE_LAYERS_STORAGE_KEY, String(layers));
  } catch {
    // 同上
  }
}

function loadMartingaleTakeProfit(): MartingaleTakeProfitTier {
  try {
    const saved = Number(window.localStorage.getItem(MARTINGALE_TP_STORAGE_KEY));
    if (MARTINGALE_TP_OPTIONS.includes(saved as MartingaleTakeProfitTier)) {
      return saved as MartingaleTakeProfitTier;
    }
  } catch {
    // 隐私模式或禁用 localStorage 时退回默认止盈档位
  }
  return DEFAULT_MARTINGALE_TP;
}

function saveMartingaleTakeProfit(tier: MartingaleTakeProfitTier): void {
  try {
    window.localStorage.setItem(MARTINGALE_TP_STORAGE_KEY, String(tier));
  } catch {
    // 同上
  }
}

function loadMartingaleStopLossTier(): MartingaleStopLossTier {
  try {
    const saved = Number(
      window.localStorage.getItem(MARTINGALE_STOP_LOSS_STORAGE_KEY),
    );
    if (
      MARTINGALE_STOP_LOSS_OPTIONS.includes(saved as MartingaleStopLossTier)
    ) {
      return saved as MartingaleStopLossTier;
    }
  } catch {
    // 隐私模式或禁用 localStorage 时退回方案默认硬止损档位
  }
  return DEFAULT_MARTINGALE_STOP_LOSS;
}

function saveMartingaleStopLossTier(tier: MartingaleStopLossTier): void {
  try {
    window.localStorage.setItem(MARTINGALE_STOP_LOSS_STORAGE_KEY, String(tier));
  } catch {
    // 同上
  }
}

function loadMartingaleAtrMultiple(): MartingaleAtrMultiple {
  try {
    const saved = Number(window.localStorage.getItem(MARTINGALE_ATR_STORAGE_KEY));
    if (MARTINGALE_ATR_OPTIONS.includes(saved as MartingaleAtrMultiple)) {
      return saved as MartingaleAtrMultiple;
    }
  } catch {
    // 隐私模式或禁用 localStorage 时退回默认 ATR 间距倍数
  }
  return DEFAULT_MARTINGALE_ATR;
}

function saveMartingaleAtrMultiple(multiple: MartingaleAtrMultiple): void {
  try {
    window.localStorage.setItem(MARTINGALE_ATR_STORAGE_KEY, String(multiple));
  } catch {
    // 同上
  }
}

function loadMartingaleMarginBudget(): MartingaleMarginBudget {
  try {
    const saved = Number(
      window.localStorage.getItem(MARTINGALE_MARGIN_BUDGET_STORAGE_KEY),
    );
    if (
      MARTINGALE_MARGIN_BUDGET_OPTIONS.includes(
        saved as MartingaleMarginBudget,
      )
    ) {
      return saved as MartingaleMarginBudget;
    }
  } catch {
    // 隐私模式或禁用 localStorage 时退回默认每轮保证金预算
  }
  return DEFAULT_MARTINGALE_MARGIN_BUDGET;
}

function saveMartingaleMarginBudget(budget: MartingaleMarginBudget): void {
  try {
    window.localStorage.setItem(
      MARTINGALE_MARGIN_BUDGET_STORAGE_KEY,
      String(budget),
    );
  } catch {
    // 同上
  }
}

function loadMartingaleM8Rule(): MartingaleTrendRule {
  try {
    const saved = window.localStorage.getItem(MARTINGALE_M8_RULE_STORAGE_KEY);
    if (MARTINGALE_M8_RULE_OPTIONS.includes(saved as MartingaleTrendRule)) {
      return saved as MartingaleTrendRule;
    }
  } catch {
    // 隐私模式或禁用 localStorage 时退回默认早识别口径
  }
  return DEFAULT_MARTINGALE_M8_RULE;
}

function saveMartingaleM8Rule(rule: MartingaleTrendRule): void {
  try {
    window.localStorage.setItem(MARTINGALE_M8_RULE_STORAGE_KEY, rule);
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
  /** KDJ 双周期拐点共振的杠杆：默认 5x，刷新后恢复上次选择 */
  kdjLeverage: KdjLeverage;
  /** KDJ 双周期拐点共振的保证金模式：逐仓 / 全仓，默认逐仓，刷新后恢复上次选择 */
  kdjMarginMode: KdjMarginMode;
  /** KDJ 双周期拐点共振的风控方案：默认现状 baseline，刷新后恢复上次选择 */
  kdjRiskScheme: KdjRiskSchemeId;
  /** EMA 双均线趋势反手的杠杆：默认 5x，刷新后恢复上次选择 */
  emaTrendLeverage: EmaTrendLeverage;
  /** EMA 双均线趋势反手的保证金模式：逐仓 / 全仓，默认逐仓，刷新后恢复上次选择 */
  emaTrendMarginMode: EmaTrendMarginMode;
  /** 合约马丁格尔参数：策略页与汇总页共用，保证两处展示同一份引擎输出 */
  martingaleMarginMode: MartingaleMarginMode;
  martingaleLayers: 5 | 8 | 10;
  martingaleTakeProfit: MartingaleTakeProfitTier;
  /** M5 / M6 / M7 / M9 / M10 / M11 硬止损档位：0 = 方案默认，3 / 5 / 8 = 覆盖对应百分比 */
  martingaleStopLossTier: MartingaleStopLossTier;
  /** M3 / M3L 的 ATR 动态间距倍数：2 / 3 / 4 / 6 / 8 / 10×，默认 2× */
  martingaleAtrMultiple: MartingaleAtrMultiple;
  /** 所有马丁合约统一的每轮保证金预算：1 万 U（默认）/ 2 万 U */
  martingaleMarginBudget: MartingaleMarginBudget;
  martingaleM8Rule: MartingaleTrendRule;
  /** 十、多周期趋势共振马丁：默认全仓 10x、每轮最大保证金 1 万 U（可选 2 万）、止盈 1.2%、硬止损不设 */
  trendResonanceMarginMode: MartingaleMarginMode;
  trendResonanceLeverage: TrendResonanceLeverage;
  trendResonanceLayers: TrendResonanceLayerOption;
  trendResonanceTakeProfit: TrendResonanceTakeProfitTier;
  trendResonanceStopLossTier: TrendResonanceStopLossTier;
  trendResonanceMarginBudget: TrendResonanceMarginBudget;
  setTheme: (theme: Theme) => void;
  setColorMode: (colorMode: ColorMode) => void;
  setIndicators: (indicators: IndicatorConfig) => void;
  setTimeframe: (timeframe: Timeframe) => void;
  setView: (view: View) => void;
  setExitMode: (mode: ExitMode) => void;
  setKdjLeverage: (leverage: KdjLeverage) => void;
  setKdjMarginMode: (mode: KdjMarginMode) => void;
  setKdjRiskScheme: (scheme: KdjRiskSchemeId) => void;
  setEmaTrendLeverage: (leverage: EmaTrendLeverage) => void;
  setEmaTrendMarginMode: (mode: EmaTrendMarginMode) => void;
  setMartingaleMarginMode: (mode: MartingaleMarginMode) => void;
  setMartingaleLayers: (layers: 5 | 8 | 10) => void;
  setMartingaleTakeProfit: (tier: MartingaleTakeProfitTier) => void;
  setMartingaleStopLossTier: (tier: MartingaleStopLossTier) => void;
  setMartingaleAtrMultiple: (multiple: MartingaleAtrMultiple) => void;
  setMartingaleMarginBudget: (budget: MartingaleMarginBudget) => void;
  setMartingaleM8Rule: (rule: MartingaleTrendRule) => void;
  setTrendResonanceMarginMode: (mode: MartingaleMarginMode) => void;
  setTrendResonanceLeverage: (leverage: TrendResonanceLeverage) => void;
  setTrendResonanceLayers: (layers: TrendResonanceLayerOption) => void;
  setTrendResonanceTakeProfit: (tier: TrendResonanceTakeProfitTier) => void;
  setTrendResonanceStopLossTier: (tier: TrendResonanceStopLossTier) => void;
  setTrendResonanceMarginBudget: (budget: TrendResonanceMarginBudget) => void;
}

export const usePreferences = create<PreferencesState>((set) => ({
  theme: 'dark',
  colorMode: 'green-up',
  indicators: loadIndicators(),
  timeframe: loadTimeframe(),
  view: loadView(),
  exitMode: loadExitMode(),
  kdjLeverage: loadKdjLeverage(),
  kdjMarginMode: loadKdjMarginMode(),
  kdjRiskScheme: loadKdjRiskScheme(),
  emaTrendLeverage: loadEmaTrendLeverage(),
  emaTrendMarginMode: loadEmaTrendMarginMode(),
  martingaleMarginMode: loadMartingaleMarginMode(),
  martingaleLayers: loadMartingaleLayers(),
  martingaleTakeProfit: loadMartingaleTakeProfit(),
  martingaleStopLossTier: loadMartingaleStopLossTier(),
  martingaleAtrMultiple: loadMartingaleAtrMultiple(),
  martingaleMarginBudget: loadMartingaleMarginBudget(),
  martingaleM8Rule: loadMartingaleM8Rule(),
  trendResonanceMarginMode: loadTrendResonanceMargin(),
  trendResonanceLeverage: loadTrendResonanceLeverage(),
  trendResonanceLayers: loadTrendResonanceLayers(),
  trendResonanceTakeProfit: loadTrendResonanceTakeProfit(),
  trendResonanceStopLossTier: loadTrendResonanceStopLoss(),
  trendResonanceMarginBudget: loadTrendResonanceBudget(),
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
  setKdjLeverage: (leverage) => {
    saveKdjLeverage(leverage);
    set({ kdjLeverage: leverage });
  },
  setKdjMarginMode: (mode) => {
    saveKdjMarginMode(mode);
    set({ kdjMarginMode: mode });
  },
  setKdjRiskScheme: (scheme) => {
    saveKdjRiskScheme(scheme);
    set({ kdjRiskScheme: scheme });
  },
  setEmaTrendLeverage: (leverage) => {
    saveEmaTrendLeverage(leverage);
    set({ emaTrendLeverage: leverage });
  },
  setEmaTrendMarginMode: (mode) => {
    saveEmaTrendMarginMode(mode);
    set({ emaTrendMarginMode: mode });
  },
  setMartingaleMarginMode: (mode) => {
    saveMartingaleMarginMode(mode);
    set({ martingaleMarginMode: mode });
  },
  setMartingaleLayers: (layers) => {
    saveMartingaleLayers(layers);
    set({ martingaleLayers: layers });
  },
  setMartingaleTakeProfit: (tier) => {
    saveMartingaleTakeProfit(tier);
    set({ martingaleTakeProfit: tier });
  },
  setMartingaleStopLossTier: (tier) => {
    saveMartingaleStopLossTier(tier);
    set({ martingaleStopLossTier: tier });
  },
  setMartingaleAtrMultiple: (multiple) => {
    saveMartingaleAtrMultiple(multiple);
    set({ martingaleAtrMultiple: multiple });
  },
  setMartingaleMarginBudget: (budget) => {
    saveMartingaleMarginBudget(budget);
    set({ martingaleMarginBudget: budget });
  },
  setMartingaleM8Rule: (rule) => {
    saveMartingaleM8Rule(rule);
    set({ martingaleM8Rule: rule });
  },
  setTrendResonanceMarginMode: (mode) => {
    saveTrendResonanceMargin(mode);
    set({ trendResonanceMarginMode: mode });
  },
  setTrendResonanceLeverage: (leverage) => {
    saveTrendResonanceLeverage(leverage);
    set({ trendResonanceLeverage: leverage });
  },
  setTrendResonanceLayers: (layers) => {
    saveTrendResonanceLayers(layers);
    set({ trendResonanceLayers: layers });
  },
  setTrendResonanceTakeProfit: (tier) => {
    saveTrendResonanceTakeProfit(tier);
    set({ trendResonanceTakeProfit: tier });
  },
  setTrendResonanceStopLossTier: (tier) => {
    saveTrendResonanceStopLoss(tier);
    set({ trendResonanceStopLossTier: tier });
  },
  setTrendResonanceMarginBudget: (budget) => {
    saveTrendResonanceBudget(budget);
    set({ trendResonanceMarginBudget: budget });
  },
}));
