import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpDown,
  BarChart3,
  ChevronDown,
  CircleAlert,
  Clock,
  Database,
  Info,
  Layers,
  LoaderCircle,
  LogIn,
  ShieldAlert,
  TriangleAlert,
} from 'lucide-react';
import { StickyTable } from '@/components/StickyTable';
import { Tooltip } from '@/components/Tooltip';
import { IndicatorBar } from '@/features/market/components/IndicatorBar';
import {
  ChartPanel,
  type ChartMarker,
  type ChartOrderLevel,
  type ChartSignalMarker,
} from '@/features/market/components/ChartPanel';
import { useChartHistory } from '@/features/market/hooks/useChartHistory';
import { useTradeFocus } from '@/features/market/hooks/useTradeFocus';
import { DailyEquityChart } from '@/features/backtest/DailyEquityChart';
import { buildChartMarkers } from '@/features/backtest/markers';
import type { ColorMode, Theme } from '@/features/market/lib/chartTheme';
import { atrSeries } from '@/features/market/lib/channels';
import { fixed, fixedSigned, openInterval } from '@/features/market/lib/format';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import { VIEW_GROUPS, VIEW_TABS, type TechItem } from '@/features/market/lib/views';
import { TECH_DOCS, techTimingSection, techUsage } from '@/features/signals/techInfo';
import { TechChipContent } from '@/features/signals/TechChipContent';
import {
  PAYOFF_RATIO_TIP,
  PNL_YEARS,
  SIDE_LABEL,
  StatsCards,
  StatusPanel,
  StopLossTradeList,
  TradeSectionTitle,
  computeAverageYearAnnualized,
  computeYearlyPnl,
  dayOf,
  formatYearAnnualized,
  formatYearPnl,
  yearAnnualizedMethodTipProps,
  yearPnlMethodTipProps,
} from '@/features/backtest/ui';
import type { Candle, Timeframe } from '@/types/market';
import { MARTINGALE_MARGIN_BUDGET_OPTIONS } from '@/types/custom';
import type {
  MartingaleAtrMultiple,
  MartingaleLayer,
  MartingaleMarginBudget,
  MartingaleMarginMode,
  MartingaleResponse,
  MartingaleResult,
  MartingaleScheme,
  MartingaleSchemeId,
  MartingaleTrendRule,
} from '@/types/custom';
import type {
  MartingaleStopLossTier,
  MartingaleTakeProfitTier,
} from '@/api/custom';
import type { ReactNode } from 'react';
import { usePreferences } from '@/stores/preferences';
import { useMartingale } from './hooks/useMartingale';
import { MartingaleTradeTable } from './MartingaleTradeTable';
import { MartingaleScoreBadge } from './MartingaleScoreBadge';
import { MartingaleScanModal } from './MartingaleScanModal';
import {
  MARTINGALE_SCORE_TIP,
  scoreMartingaleScheme,
} from './martingaleScore';
import {
  StrategyDescriptionDialog,
  type StrategyDescriptionSection,
} from './StrategyDescriptionDialog';

const TP_OPTIONS: MartingaleTakeProfitTier[] = [0.8, 1, 2, 3];
const STOP_LOSS_OPTIONS: {
  value: MartingaleStopLossTier;
  label: string;
}[] = [
  { value: 0, label: '方案默认' },
  { value: 3, label: '3%' },
  { value: 5, label: '5%' },
  { value: 8, label: '8%' },
];
const ATR_OPTIONS: MartingaleAtrMultiple[] = [2, 3, 4, 6, 8, 10];
const M8_RULE_OPTIONS: { value: MartingaleTrendRule; label: string }[] = [
  { value: 'early', label: '早识别 8b（均衡）' },
  { value: 'accurate', label: '最高正确率 6（偏晚）' },
  { value: 'two_stage', label: '两段式 8b+6/7d（保守）' },
  { value: 'steady', label: '稳健 7d（高召回低风险）' },
];
const EMPTY_SCHEMES: MartingaleScheme[] = [];
const LAYER_OPTIONS: (5 | 8 | 10)[] = [5, 8, 10];
const M8_RULE_DOC_LABELS: Record<MartingaleTrendRule, string> = {
  early: '早识别标准 8b（量比≥2× + 实体≥40% + 突破前一根高低 + 前2根无反向放量 + ADX≥25 且 DI 同向）',
  accurate: '最高正确率标准 6（24h VWAP 偏离≥1.5% + OBV 20 新高/低 + ATR% 扩张 + 排除 V 反）',
  two_stage: '两段式标准 8b+6/7d',
  steady: '稳健 7d（OBV 20 新高/低 + RSI≥60/≤40 + ADX≥20）',
};
/**
 * 候选对比表「方案」列按语义拆成最多两行，每行保持完整不折行；
 * 每行拼接后与对应顶部 tab 名称逐字一致（末尾空格用于保留原名称中的分隔空格）。
 */
const SCHEME_TABLE_LINES: Record<MartingaleSchemeId, [string, string?]> = {
  M1: ['M1 · 经典等距马丁 ', '2x'],
  M2: ['M2 · 软马丁等距 ', '1.5x'],
  M3L: ['M3L · ATR 动态间距', '马丁 2x（固定做多）'],
  M3: ['M3 · ATR 动态间距', '马丁 2x（多空双向）'],
  M4: ['M4 · EMA ', '无止损马丁 2x'],
  M5: ['M5 · EMA ', '交叉反手马丁'],
  M6: ['M6 · M4 ', '突破止损 C2'],
  M7: ['M7 · M4 ', '突破止损 C6'],
  M8: ['M8 · M4 ', '趋势市反手'],
  M9: ['M9 · EMA ', '交叉反手趋势加速 2x'],
  M10: ['M10 · M5 ', '趋势市软马丁切换'],
  M11: ['M11 · M9 ', '趋势市软马丁切换'],
  M12: ['M12 · M9 ', '趋势确认软马丁'],
  M13: ['M13 · 趋势确认', '精选马丁 2x'],
  M14: ['M14 · 高收益均衡', '趋势马丁 2x'],
  M15: ['M15 · 超高胜率', '趋势确认马丁 2x'],
};
/** 类型列按空格 / · / + / 逗号等逻辑分隔拆成不可再拆的词块，仅允许在词块之间换行（最多两行） */
function categoryTokens(category: string): string[] {
  const parts = category
    .split(/\s*([·+，,])\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  const tokens: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (part === '·' || part === '+' || part === '，' || part === ',') {
      if (tokens.length > 0) tokens[tokens.length - 1] += ` ${part}`;
      else tokens.push(part);
    } else {
      tokens.push(part);
    }
  }
  return tokens;
}

const EMPTY_DIFF_SECTION: StrategyDescriptionSection = {
  title: '当前策略与 M1 经典的差异（重点）',
  items: [],
};

/** 当前策略说明中专门列出与 M1 经典基础策略的差异，差异项用主题色强调 */
function buildM1DiffSection(
  scheme: MartingaleScheme,
): StrategyDescriptionSection {
  const p = scheme.params;
  const pct = (value: number) => `${fixed(value * 100, 2)}%`;
  if (scheme.id === 'M1') {
    return {
      title: '当前策略与 M1 经典的差异（重点）',
      items: [
        {
          text: '**M1 · 经典等距马丁 2x 就是基础策略本身**，与自身没有差异；其余所有大策略（M2 / M3 / M4）、M3 的固定做多子策略（M3L）与 M4 系列子策略（M5 / M6 / M7 / M8 / M9 / M10 / M11 / M12 / M13 / M14 / M15）全部是基于 M1 的变体。',
        },
        {
          text: `**M1 基础规则：**固定做多（无趋势过滤）、固定 1% 间距、2x 加仓、最多 ${p.maxLayers} 层、固定止盈 ${pct(p.takeProfitPct)}、相对持仓均价反向 ${p.stopLossPct != null ? pct(p.stopLossPct) : '—'} 硬止损、无止盈滚动续单。`,
        },
      ],
    };
  }

  if (scheme.id === 'M13' || scheme.id === 'M14' || scheme.id === 'M15') {
    const hybridInfo = {
      M13: {
        title: 'M13 趋势确认精选马丁 2x',
        confirm: '3.5%',
        spacing: '1%',
        stop: '8%',
        tp: '1%',
        hold: '8',
        band: '30%',
        threshold: '60%',
        recheck: '续单按 EMA20/60 重判方向',
      },
      M14: {
        title: 'M14 高收益均衡趋势马丁 2x',
        confirm: '3.0%',
        spacing: '0.8%',
        stop: '8%',
        tp: '1%',
        hold: '8',
        band: '30%',
        threshold: '70%',
        recheck: '续单按 EMA20/60 重判方向',
      },
      M15: {
        title: 'M15 超高胜率趋势确认马丁 2x',
        confirm: '3.5%',
        spacing: '1%',
        stop: '6%',
        tp: '0.6%',
        hold: '32',
        band: '40%',
        threshold: '60%',
        recheck: '续单延续上一轮方向',
      },
    }[scheme.id];
    return {
      title: '当前策略与 M1 经典的差异（重点）',
      items: [
        {
          text: `**本策略（${scheme.label}）是 M1 经典的变体（M4 → M9 → 精选混合）：吸收 M9 的 EMA 交叉反手 + 标准 6 确认 + 滚动续单、M8 的标准 6 趋势市反向反手与 M12 的 BOLL 分位倍率切换，并收紧开仓确认与反手条件。**`,
        },
        {
          text: `**方向与开仓：**EMA20/60 定方向；普通开首单与反手后开仓要求标准 6 趋势确认（VWAP 偏离 ≥${hybridInfo.confirm} + OBV 20 新高/低 + ATR% 扩张 + 排除 V 反），未确认保持空仓；止盈续单免确认（${hybridInfo.recheck}）。`,
        },
        {
          text: `**反手与离场：**EMA 交叉反手需持仓满 ${hybridInfo.hold} 根 15m 且 15m BOLL 带宽分位 ≥${hybridInfo.band}；另叠加标准 6（VWAP 1.5%）趋势市反向反手；固定止盈 ${hybridInfo.tp}、硬止损 ${hybridInfo.stop}、固定 ${hybridInfo.spacing} 间距、2x 加仓、最多 7 层；每轮按 15m BOLL 带宽分位 ≥${hybridInfo.threshold} 切换 1.9x / 2x 倍率。**`,
        },
      ],
    };
  }

  const items: string[] = [];
  if (scheme.id === 'M4') {
    items.push(
      '**本策略（M4）是 M1 经典的核心变体，同时也是 M4 系列子策略（M5 / M6 / M7 / M8 / M9 / M10 / M11 / M12 / M13 / M14 / M15）的基准；以下只列与 M1 不同的规则，未列出的开仓 / 加仓 / 止盈 / 层数口径与 M1 相同。**',
    );
  } else if (scheme.id === 'M3L') {
    items.push(
      '**本策略（M3L）是 M3 的固定做多子策略，也是 M1 经典的变体：方向参考 M1 固定做多、不做趋势过滤（与多空双向的 M3 不同）；以下只列与 M1 不同的规则，未列出的开仓 / 加仓 / 止盈 / 层数口径与 M1 相同。**',
    );
  } else if (['M5', 'M6', 'M7', 'M8', 'M9', 'M10', 'M11', 'M12', 'M13', 'M14', 'M15'].includes(scheme.id)) {
    items.push(
      `**本策略（${scheme.label}）是 M1 经典的变体（通过 ${
        scheme.id === 'M10'
          ? 'M4 → M5'
          : scheme.id === 'M11' || scheme.id === 'M12'
            ? 'M4 → M9'
            : 'M4'
      } 派生）；以下只列与 M1 不同的规则，未列出的开仓 / 加仓 / 止盈 / 层数口径与 M1 相同。**`,
    );
  } else {
    items.push(
      `**本策略（${scheme.label}）是 M1 经典的变体；以下只列与 M1 不同的规则，未列出的开仓 / 加仓 / 止盈 / 层数口径与 M1 相同。**`,
    );
  }

  if (p.trendFilter) {
    items.push(
      '**方向：M1 固定做多 → 本策略改为多空双向：EMA20 ≥ EMA60 做多，EMA20 < EMA60 做空。**',
    );
  }
  if (Math.abs(p.multiplier - 2) > 1e-9) {
    items.push(`**加仓倍数：M1 2x → 本策略 ${p.multiplier}x。**`);
  }
  if (p.spacingType === 'atr') {
    items.push(
      `**加仓间距：M1 固定 1% → 本策略 ${p.atrMultiple ?? '—'}×ATR(14) 动态间距（ATR 只取上一根已收盘 15m）。**`,
    );
  } else if (
    p.spacingType === 'fixed' &&
    p.spacingPct != null &&
    Math.abs(p.spacingPct - 0.01) > 1e-9
  ) {
    items.push(
      `**加仓间距：M1 固定 1% → 本策略固定 ${pct(p.spacingPct)}（逆势加仓）。**`,
    );
  }
  if (p.regimeMultiplier) {
    const regimeBaseName =
      scheme.id === 'M10' ? 'M5' : scheme.id === 'M11' || scheme.id === 'M12' ? 'M9' : 'M4';
    const stopText =
      p.stopLossPct != null
        ? `${pct(p.stopLossPct)}（页面可选 3% / 5% / 8%）`
        : '不设';
    const baseDetail =
      scheme.id === 'M10'
        ? `EMA20/60 定方向与金叉 / 死叉当根收盘反手、1% 固定间距、${p.maxLayers} 层、止盈 ${pct(p.takeProfitPct)}、硬止损 ${stopText}、止盈续单延续方向`
        : `EMA20/60 定方向与金叉 / 死叉当根收盘反手、趋势确认（${
            scheme.id === 'M12'
              ? 'M9 进一步放宽：VWAP 偏离 ≥0.7%，止盈续单免确认'
              : scheme.id === 'M11'
                ? 'M9 放宽：VWAP 偏离 ≥1.0%，止盈续单免确认'
                : '最高正确率标准 6，开首单 / 续单 / 反手后开仓均需确认'
          }）、1% 固定间距、${p.maxLayers} 层、止盈 ${pct(p.takeProfitPct)}、硬止损 ${stopText}、止盈续单重判方向`;
    items.push(
      `**加仓倍数切换（只影响本轮倍率，不改变方向 / 确认 / 交叉反手 / 止损、不过滤开仓）：主策略与 ${regimeBaseName} 完全一致（${baseDetail}）→ 每轮开首单（含止盈续单与反手后重新开仓）按 BOLL 带宽近 96 根分位选择本轮倍率——分位 ≥${p.regimeThresholdPct ?? (scheme.id === 'M12' ? 50 : 60)}% 用 ${p.regimeMultiplier.trend}x 软马丁，<${p.regimeThresholdPct ?? (scheme.id === 'M12' ? 50 : 60)}% 沿用 ${regimeBaseName} 原来的 ${p.regimeMultiplier.range}x 二叉马丁；一轮内固定。**`,
    );
  }
  if (p.regimeMultiplier) {
    const regimeBaseName =
      scheme.id === 'M10' ? 'M5' : scheme.id === 'M11' || scheme.id === 'M12' ? 'M9' : 'M4';
    items.push(
      p.stopLossPct != null && Math.abs(p.stopLossPct - 0.05) > 1e-9
        ? `**硬止损：M1 设 5% → 本策略（与 ${regimeBaseName} 同款）按页面选择 ${pct(p.stopLossPct)}（默认 5%，页面可选 3% / 5% / 8%）。**`
        : `**硬止损：与 ${regimeBaseName} / M1 相同默认相对持仓均价反向 5%（页面可选 3% / 5% / 8%，跳空按开盘价）。**`,
    );
  } else if (p.stopLossPct == null) {
    items.push(
      '**硬止损：M1 设 5% 硬止损 → 本策略取消硬止损（由逐仓强平或对应反手规则兜底）。**',
    );
  } else if (Math.abs(p.stopLossPct - 0.05) > 1e-9) {
    items.push(
      `**硬止损：M1 5% → 本策略 ${pct(p.stopLossPct)}。**`,
    );
  }
  if (p.rolloverOnTakeProfit) {
    items.push(
      p.recheckTrendOnRollover
        ? '**止盈续单：M1 止盈后等下一根 15m → 本策略新增止盈滚动续单：触发止盈后立即按止盈价续开下一轮；每次续单按当时 EMA20/60 重新判定新一轮方向，同向沿用滚动续单（多层只平掉超出下一轮首单名义的部分、保留底仓，单层全平后同价重开首单），反向则整轮全平后同价按新方向开首单。**'
        : '**止盈续单：M1 止盈后等下一根 15m → 本策略新增止盈滚动续单：触发止盈后立即按止盈价续开下一轮，多层只平掉超出下一轮首单名义的部分、保留底仓，单层全平后同价重开首单。**',
    );
  }
  if (
    scheme.id === 'M5' ||
    scheme.id === 'M9' ||
    scheme.id === 'M10' ||
    scheme.id === 'M11'
  ) {
    items.push(
      scheme.id === 'M10'
        ? '**新增离场：趋势反转反手（M5 同款）——EMA20 / EMA60 金叉 / 死叉时当根 15m 收盘立即平旧轮并按新趋势方向同价开新一轮（M1 无）；反手后的新一轮按当时 BOLL 带宽分位重新选择 1.5x / 2x。**'
          : scheme.id === 'M11'
            ? '**新增离场：趋势反转反手（M9 同款）——EMA20 / EMA60 金叉 / 死叉时当根 15m 收盘立即平旧轮并尝试按新方向同价开新一轮，新方向须通过标准 6 放宽确认（VWAP 偏离 ≥1.0%），未确认先空仓；反手后确认通过时新一轮按当时 BOLL 带宽分位重新选择 1.5x / 2x。**'
            : scheme.id === 'M9'
              ? '**新增离场：趋势反转反手——EMA20 / EMA60 金叉 / 死叉时当根 15m 收盘立即平旧轮并尝试反向开新一轮（M1 无）；并新增标准 6 趋势确认但放宽到 VWAP 偏离 ≥1.0%，且止盈滚动续单不再重复确认，以提升净盈亏。**'
              : '**新增离场：趋势反转反手——EMA20 / EMA60 金叉 / 死叉时当根 15m 收盘立即平旧轮并反向开新一轮（M1 无）。**',
    );
  }
  if (scheme.id === 'M12') {
    items.push(
      '**新增离场：趋势反转反手（M9 同款）——EMA20 / EMA60 金叉 / 死叉时当根 15m 收盘立即平旧轮并尝试按新方向同价开新一轮，新方向须通过 M9 放宽版标准 6 确认（VWAP 0.7%），未确认先空仓；反手后确认通过时新一轮按当时 BOLL 带宽分位重新选择 1.9x / 2x。**',
    );
  }
  if (scheme.id === 'M6' || scheme.id === 'M7') {
    items.push(
      `**新增离场：${p.breakoutMode === 'C6' ? 'C6 强档（量比≥6×）' : 'C2 主组合（量比≥4× + ATR% 扩张）'} 双向放量突破止损——向上突破时持空反向才收盘止损（持多不操作），向下突破时持多反向才收盘止损（持空不操作）；平仓后下一轮按 M4 的 EMA20/60 重判（M1 无）。**`,
    );
  }
  if (scheme.id === 'M8') {
    items.push(
      `**新增离场：趋势市止损反手——持仓期间按当前趋势口径「${M8_RULE_DOC_LABELS[p.trendRule ?? 'early']}」判断，同向不动、方向相反时当根 15m 收盘价平旧轮并立即同价反手开新一轮（M1 无）。**`,
    );
  }

  const same: string[] = [];
  if (!p.trendFilter) same.push('固定做多方向');
  if (Math.abs(p.multiplier - 2) <= 1e-9) same.push('2x 加仓倍数');
  if (
    p.spacingType === 'fixed' &&
    p.spacingPct != null &&
    Math.abs(p.spacingPct - 0.01) <= 1e-9
  ) {
    same.push('固定 1% 加仓间距');
  }
  if (p.stopLossPct != null && Math.abs(p.stopLossPct - 0.05) <= 1e-9) {
    same.push('反向 5% 硬止损');
  }
  if (!p.rolloverOnTakeProfit) same.push('无止盈滚动续单');
  same.push(`固定止盈 ${pct(p.takeProfitPct)}`, `最多 ${p.maxLayers} 层（按页面选择）`);

  return {
    title: '当前策略与 M1 经典的差异（重点）',
    items: [
      ...items.map((text) => ({ text })),
      { text: `与 M1 相同：${same.join('、')}。` },
    ],
  };
}

/** 从差异说明中提取纯文本差异项，供页面「当前方案规则」内联重点展示 */
function buildM1DiffHighlights(scheme: MartingaleScheme): {
  diffs: string[];
  note: string | null;
} {
  const texts = buildM1DiffSection(scheme).items.map((item) =>
    item.text.replaceAll('**', ''),
  );
  if (scheme.id === 'M1') return { diffs: [texts[0]], note: null };
  return { diffs: texts.slice(1, -1), note: texts[texts.length - 1] ?? null };
}

interface Props {
  candles: Candle[];
  dataVersion: number;
  timeframe: Timeframe;
  config: IndicatorConfig;
  onConfigChange: (config: IndicatorConfig) => void;
  theme: Theme;
  colorMode: ColorMode;
  schemeId: MartingaleSchemeId;
  onSchemeChange: (id: MartingaleSchemeId) => void;
  /** 把策略详细介绍上报给外层导航，做成标题右侧的「策略说明」图标对话框 */
  onDescriptionChange?: (sections: StrategyDescriptionSection[] | null) => void;
}

const MARKER_COLOR: Record<MartingaleSchemeId, string> = {
  M1: '#f0a020',
  M2: '#26a380',
  M3: '#4a9eff',
  M3L: '#22d3ee',
  M4: '#a06bff',
  M5: '#5cc8ff',
  M6: '#f43f5e',
  M7: '#84cc16',
  M8: '#f59e0b',
  M9: '#e879f9',
  M10: '#38bdf8',
  M11: '#a3e635',
  M12: '#f472b6',
  M13: '#22d3ee',
  M14: '#fb923c',
  M15: '#4ade80',
};

const WATERMARK = '合约马丁格尔';

interface OrderLadderOptions {
  entryTs: number;
  /** 当前页面选择的最大层数（初始订单 + maxLayers - 1 张加仓单） */
  maxLayers: number;
  spacingType: 'fixed' | 'atr' | 'grid';
  spacingPct: number | null;
  atrMultiple: number | null;
  multiplier: number;
  baseNotional: number;
  /** 该轮回测实际成交的各层（初始订单 + 已触发的加仓单） */
  layerDetails?: MartingaleLayer[];
  /** 15m ATR(14) 按 K 线时间戳索引，仅 ATR 间距方案在不足两层时用于推算后续规划层 */
  atrByTs?: Map<number, number> | null;
}

/**
 * 订单阶梯（K 线 hover 开仓点展示）：层数取当前页面选择的最大层数。
 * - 已成交层：直接使用该轮回测的实际成交价（layerDetails）
 * - 未触发层：按该方案真实加仓规则推算规划点位——fixed 沿当前持仓均价偏移固定百分比，
 *   grid 锚定首单价线性等距，atr 沿持仓均价偏移 15m ATR(14) × 所选倍数
 */
function buildOrderLadder(
  firstEntryPrice: number,
  side: 'long' | 'short',
  options: OrderLadderOptions,
): ChartOrderLevel[] {
  const totalLayers = Math.max(1, Math.floor(options.maxLayers));
  const long = side === 'long';
  const direction = long ? -1 : 1;
  const details = options.layerDetails ?? [];
  const levels: ChartOrderLevel[] = details
    .slice(0, totalLayers)
    .map((layer, index) => ({
      label: index === 0 ? '初始订单' : `加仓单 #${index}`,
      price: layer.price,
      filled: true,
    }));
  if (levels.length >= totalLayers) return levels;

  let costBasis = details.reduce((sum, layer) => sum + layer.notional, 0);
  let qty = details.reduce((sum, layer) => sum + layer.qty, 0);
  if (!(costBasis > 0) || !(qty > 0)) {
    return levels.length
      ? levels
      : [{ label: '初始订单', price: firstEntryPrice, filled: true }];
  }

  const baseNotional = details[0]?.notional ?? options.baseNotional;
  const multiplier = options.multiplier > 0 ? options.multiplier : 1;
  const spacingPct = options.spacingPct;

  // ATR 间距：优先用最近一次成交那根 15m 的 ATR(14) × 所选倍数（与引擎下一根加仓口径一致）；
  // 缺少该根 ATR 时退回用最近一次实际加仓相对加仓前均价的偏移估算
  let atrDistance: number | null = null;
  if (options.spacingType === 'atr') {
    if (options.atrByTs && options.atrMultiple) {
      const last = details[details.length - 1];
      const anchorTs = last?.ts ?? options.entryTs;
      const atrValue = options.atrByTs.get(anchorTs);
      if (atrValue && atrValue > 0) {
        atrDistance = atrValue * options.atrMultiple;
      }
    }
    if (atrDistance === null && details.length >= 2) {
      let prevCost = 0;
      let prevQty = 0;
      for (let i = 0; i < details.length - 1; i += 1) {
        prevCost += details[i].notional;
        prevQty += details[i].qty;
      }
      const prevAvg = prevQty > 0 ? prevCost / prevQty : 0;
      const last = details[details.length - 1];
      if (prevAvg > 0) {
        const distance = Math.abs(last.price - prevAvg);
        if (distance > 0) atrDistance = distance;
      }
    }
  }

  for (let k = levels.length; k < totalLayers; k += 1) {
    let price: number;
    if (options.spacingType === 'grid') {
      if (!(spacingPct && spacingPct > 0)) break;
      price = firstEntryPrice * (1 + direction * spacingPct * k);
    } else {
      const average = costBasis / qty;
      if (options.spacingType === 'atr') {
        if (atrDistance === null) break;
        price = long ? average - atrDistance : average + atrDistance;
      } else {
        if (!(spacingPct && spacingPct > 0)) break;
        price = long
          ? average * (1 - spacingPct)
          : average * (1 + spacingPct);
      }
    }
    if (!Number.isFinite(price) || !(price > 0)) break;
    levels.push({ label: `加仓单 #${k}`, price, filled: false });
    const layerNotional = baseNotional * multiplier ** k;
    if (!(layerNotional > 0)) break;
    costBasis += layerNotional;
    qty += layerNotional / price;
  }

  return levels;
}

/** 候选对比用：总开仓次数（首单 + 加仓单，含未平仓）与累计手续费（未平仓只计已发生的开仓 / 加仓费） */
function summarizeOrdersAndFees(
  result: MartingaleResult,
  feeRate: number,
): { orders: number; rounds: number; fees: number; floatingCloseFee: number } {
  let orders = 0;
  let fees = 0;
  for (const trade of result.trades) {
    orders += trade.layers;
    fees += trade.fee;
  }
  const floating = result.floating;
  let floatingCloseFee = 0;
  if (floating) {
    orders += floating.layers;
    fees += floating.layerDetails.reduce((sum, layer) => sum + layer.fee, 0);
    floatingCloseFee = floating.qty * floating.lastPrice * feeRate;
  }
  return {
    orders,
    rounds: result.trades.length + (floating ? 1 : 0),
    fees,
    floatingCloseFee,
  };
}

function RiskCard({
  label,
  value,
  hint,
  tip,
  tipMeta = '口径',
  tipWidth,
  tone,
}: {
  label: string;
  value: string;
  hint: string;
  tip: ReactNode;
  tipMeta?: ReactNode;
  tipWidth?: number;
  tone?: 'up' | 'down';
}) {
  return (
    <div className="stat-card">
      <span className="stat-card-label">
        {label}
        <Tooltip
          title={label}
          meta={tipMeta}
          content={tip}
          width={tipWidth}
          focusable
        >
          <Info
            className="ui-icon stat-card-tip"
            size={12}
            aria-label={`${label}说明`}
          />
        </Tooltip>
      </span>
      <span className={`stat-card-value ${tone ?? ''}`}>{value}</span>
      <span className="stat-card-hint">{hint}</span>
    </div>
  );
}

export function MartingaleView({
  candles,
  dataVersion,
  timeframe,
  config,
  onConfigChange,
  theme,
  colorMode,
  schemeId,
  onSchemeChange,
  onDescriptionChange,
}: Props) {
  const marginMode = usePreferences((state) => state.martingaleMarginMode);
  const layers = usePreferences((state) => state.martingaleLayers);
  const takeProfitTier = usePreferences((state) => state.martingaleTakeProfit);
  const stopLossTier = usePreferences((state) => state.martingaleStopLossTier);
  const atrMultiple = usePreferences((state) => state.martingaleAtrMultiple);
  const marginBudget = usePreferences((state) => state.martingaleMarginBudget);
  const m8Rule = usePreferences((state) => state.martingaleM8Rule);
  const updateMarginMode = usePreferences(
    (state) => state.setMartingaleMarginMode,
  );
  const updateLayers = usePreferences((state) => state.setMartingaleLayers);
  const updateTakeProfitTier = usePreferences(
    (state) => state.setMartingaleTakeProfit,
  );
  const updateStopLossTier = usePreferences(
    (state) => state.setMartingaleStopLossTier,
  );
  const updateAtrMultiple = usePreferences(
    (state) => state.setMartingaleAtrMultiple,
  );
  const updateMarginBudget = usePreferences(
    (state) => state.setMartingaleMarginBudget,
  );
  const updateM8Rule = usePreferences((state) => state.setMartingaleM8Rule);
  const backtest = useMartingale(
    marginMode,
    layers,
    takeProfitTier,
    m8Rule,
    atrMultiple,
    stopLossTier,
    marginBudget,
  );
  const data: MartingaleResponse | null = backtest.data ?? null;
  const days = data?.days ?? null;
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [compareNotesOpen, setCompareNotesOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const isCross = marginMode === 'cross';
  const marginLabel = isCross ? '全仓' : '逐仓';
  const marginModeLabel = isCross ? '全仓模式' : '逐仓模式';

  const tech = VIEW_TABS.find((tab) => tab.id === schemeId)?.tech ?? [];
  const techTip = (item: TechItem) => {
    const id = item.id;
    if (!id) return null;
    const doc = TECH_DOCS[id];
    const key = item.indicator;
    return {
      title: doc.name,
      meta: item.label,
      description: doc.role,
      sections: [
        { label: '计算方法', content: doc.formula },
        techTimingSection(id),
        { label: '本方案用法', content: techUsage(id, schemeId) },
        { label: '当前参数', content: doc.params(config) },
      ],
      footer: key
        ? config[key].enabled
          ? '图表已开启该指标'
          : '点击芯片可在图表开启该指标'
        : '该指标没有独立图表开关',
    };
  };

  const schemes = data?.schemes ?? EMPTY_SCHEMES;
  const researchSummary = useMemo(
    () =>
      data?.research.summary ??
      `合约马丁格尔 12 套子策略在同一口径下回测对比：M1 经典等距马丁 2x、M2 软马丁等距 1.5x、M3 ATR 动态间距马丁 2x（多空双向）、M3L ATR 动态间距马丁 2x（固定做多）、M4 EMA 无止损马丁 2x、M5 EMA 交叉反手马丁、M6 M4 突破止损 C2、M7 M4 突破止损 C6、M8 M4 趋势市反手、M9 EMA 交叉反手趋势加速 2x、M10 M5 趋势市软马丁切换、M11 M9 趋势市软马丁切换，各方案按自身间距与层数回测。图表 hover 到开仓点的订单阶梯按当前所选层数与该方案实际间距动态生成。本金 100,000 USDT、${marginLabel} ${data?.params.leverage ?? 10}x、每轮保证金预算 ${data?.params.marginBudget ?? marginBudget} USDT（页面可选 1 万 / 2 万 U）、双边 taker 0.05%、按 8 小时结算点逐期计资金费；数据取 2025-01-01 之后全部 15m 已收盘 K 线。`,
    [data?.research.summary, data?.params.leverage, data?.params.marginBudget, marginLabel, marginBudget],
  );
  const strategySections = useMemo<StrategyDescriptionSection[]>(
    () => [
      (() => {
        const current =
          schemes.find((scheme) => scheme.id === schemeId) ??
          schemes[0] ??
          null;
        return current ? buildM1DiffSection(current) : EMPTY_DIFF_SECTION;
      })(),
      {
        title: '研究口径与思路',
        items: researchSummary
          .split('。')
          .map((sentence) => sentence.trim())
          .filter(Boolean)
          .map((sentence) => ({ text: `${sentence}。` })),
      },
      ...(data
        ? [
            {
              title: data.research.title,
              items: [
                ...data.research.variants.map((text) => ({ text })),
                {
                  text: `本页实现 16 套方案（M1–M12 及 M4 系列精选混合方案 M13 / M14 / M15），全部使用 2025-01-01 起的全部 15m 数据连续单段回测（${dayOf(
                    data.from,
                  )} → ${dayOf(data.to)}，${data.bars} 根，${data.days} 天），数据源 ${data.source}；同一份资金费率历史（${data.funding.points} 个 8 小时结算点）。`,
                },
              ],
            },
            {
              title: data.riskModel.title,
              items: [
                ...data.riskModel.assumptions.map((text) => ({ text })),
                {
                  text: `多单：${data.riskModel.liquidationFormula.long}；空单：${data.riskModel.liquidationFormula.short}。`,
                },
                { text: data.riskModel.disclaimer },
                { text: data.funding.note },
              ],
            },
          ]
        : []),
      ...(schemes.length
        ? [
            {
              title: '各方案简介',
              items: schemes.map((scheme) => ({
                label: `${scheme.label}（${scheme.category}）`,
                text: scheme.summary,
              })),
            },
          ]
        : []),
    ],
    [data, researchSummary, schemeId, schemes],
  );

  // 详细介绍不再占页面行，统一交给顶部导航里「八、合约马丁格尔」右侧的策略说明对话框
  useEffect(() => {
    onDescriptionChange?.(strategySections);
    return () => onDescriptionChange?.(null);
  }, [strategySections, onDescriptionChange]);
  // 候选对比表严格按顶部 tab 导航的顺序与名称渲染，保证两处完全一致
  const martingaleTabIds = useMemo(() => {
    const group = VIEW_GROUPS.find((item) => item.id === 'martingale');
    return group ? group.views : [];
  }, []);
  const orderedSchemes = useMemo(() => {
    const indexOf = new Map(martingaleTabIds.map((id, index) => [id, index]));
    return [...schemes].sort(
      (a, b) =>
        (indexOf.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
        (indexOf.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    );
  }, [schemes, martingaleTabIds]);
  const active =
    schemes.find((scheme) => scheme.id === schemeId) ?? schemes[0] ?? null;
  const activeM1Diff = active ? buildM1DiffHighlights(active) : null;
  const activeId = active?.id ?? schemeId;
  const isHybridScheme =
    activeId === 'M13' || activeId === 'M14' || activeId === 'M15';
  const activeResult = active?.result ?? null;
  const risk = activeResult?.risk ?? null;
  const stopTrades = activeResult
    ? activeResult.trades.filter((trade) => trade.reason === 'stop')
    : [];
  const ladderLayers = active?.params.maxLayers ?? layers;
  const ladderSpacingText = (() => {
    const params = active?.params;
    if (!params) return '';
    if (params.spacingType === 'atr') {
      return ` · ${params.atrMultiple ?? atrMultiple}×ATR(14) 动态间距`;
    }
    if (params.spacingPct === null) return '';
    return params.spacingType === 'grid'
      ? ` · 首单价 ${fixed(params.spacingPct * 100, 2)}% 线性网格`
      : ` · 固定 ${fixed(params.spacingPct * 100, 2)}% 间距`;
  })();

  const history = useChartHistory({
    candles,
    dataVersion,
    timeframe,
    resetKey: `custom-${schemeId}`,
    targetTs: data?.from ?? null,
  });
  const tradeFocus = useTradeFocus(
    history.ensureTimestamp,
    `custom-${schemeId}-${marginMode}-${layers}-${takeProfitTier}-${stopLossTier}-${atrMultiple}-${m8Rule}-${marginBudget}`,
  );

  // ATR 间距方案（M3 / M3L）推算未触发规划层需要 15m ATR(14)；其他间距方案不计算
  const atrByTs = useMemo(() => {
    if (
      active?.params.spacingType !== 'atr' ||
      timeframe !== '15m' ||
      !history.candles.length
    ) {
      return null;
    }
    const values = atrSeries(history.candles, 14);
    const map = new Map<number, number>();
    history.candles.forEach((candle, index) => {
      const value = values[index];
      if (value !== null && Number.isFinite(value)) {
        map.set(candle.timestamp, value);
      }
    });
    return map;
  }, [active?.params.spacingType, timeframe, history.candles]);

  const markers: ChartMarker[] | undefined = useMemo(() => {
    if (!activeResult) return undefined;
    const params = active?.params;
    const base = buildChartMarkers(
      activeResult.trades,
      activeResult.floating,
      activeResult.status?.barTs ?? data?.barTs ?? null,
    );
    const tradeById = new Map(
      activeResult.trades.map((trade) => [trade.id, trade]),
    );
    const open = activeResult.floating;
    const openId = open ? `open-${open.side}-${open.entryTs}` : null;

    return base.map((marker) => {
      const trade = tradeById.get(marker.id);
      const isOpen = marker.id === openId;
      const firstEntryPrice =
        trade?.firstEntryPrice ??
        (isOpen ? open?.firstEntryPrice : undefined);
      if (typeof firstEntryPrice !== 'number') return marker;
      const reverseLabel = trade?.reverseKind
        ? trade.reverseKind === 'trendRegime'
          ? '趋势市反手'
          : trade.reverseKind === 'emaCross'
            ? '趋势反转反手'
            : `突破止损${active?.params.breakoutMode ? ` ${active.params.breakoutMode}` : ''}`
        : active?.params.trendRegimeReversal
          ? '趋势市反手'
          : active?.params.breakoutReversal
            ? `突破止损${active.params.breakoutMode ? ` ${active.params.breakoutMode}` : ''}`
            : active?.params.reversalOnTrend
              ? '趋势反转反手'
              : undefined;
      return {
        ...marker,
        // 无趋势过滤的方案（M1 / M2 等）不展示与策略无关的趋势市判断
        market: active?.params.trendFilter ? marker.market : null,
        layers: trade?.layers ?? (isOpen ? open?.layers : undefined),
        maxLayers: params?.maxLayers,
        addCount: trade?.addCount ?? (isOpen ? open?.addCount : undefined),
        entryHardStop: !marker.open && marker.reason === 'stop',
        reasonLabel:
          marker.reason === 'reverse'
            ? reverseLabel
            : marker.reason === 'liquidation'
              ? '爆仓强平'
              : marker.reason === 'stop'
                ? '硬止损'
                : undefined,
        orderLadder: params
          ? buildOrderLadder(firstEntryPrice, marker.side, {
              entryTs: trade?.entryTs ?? open?.entryTs ?? marker.entryTs,
              maxLayers: params.maxLayers,
              spacingType: params.spacingType,
              spacingPct: params.spacingPct,
              atrMultiple: params.atrMultiple,
              multiplier:
                trade?.multiplier ??
                (isOpen ? open?.multiplier : undefined) ??
                params.multiplier,
              baseNotional: params.baseNotional,
              layerDetails:
                trade?.layerDetails ??
                (isOpen ? open?.layerDetails : undefined),
              atrByTs,
            })
          : undefined,
      };
    });
  }, [activeResult, active?.params, data?.barTs, atrByTs]);

  const signalMarkers: ChartSignalMarker[] = useMemo(
    () =>
      (active?.signals ?? []).map((signal, index) => ({
        id: `${active?.id ?? 'scheme'}-signal-${index}-${signal.ts}`,
        ts: signal.ts,
        side: signal.side,
        label: signal.label,
        note: signal.note,
      })),
    [active?.id, active?.signals],
  );

  const trades = activeResult ? activeResult.trades : [];
  const floating = activeResult?.floating ?? null;
  const stats = activeResult?.stats ?? null;
  const reversalLabel = active?.params.trendRegimeReversal
    ? '趋势市反手'
    : active?.params.breakoutReversal
      ? `突破止损${active.params.breakoutMode ? ` ${active.params.breakoutMode}` : ''}`
      : active?.params.reversalOnTrend
        ? '趋势反转反手'
        : null;
  const exitStats = useMemo(() => {
    const list = activeResult?.trades ?? [];
    let tp = 0;
    let stop = 0;
    let liquidation = 0;
    let reverse = 0;
    let reversePnl = 0;
    let reverseWins = 0;
    for (const trade of list) {
      if (trade.reason === 'tp') tp += 1;
      else if (trade.reason === 'stop') stop += 1;
      else if (trade.reason === 'liquidation') liquidation += 1;
      else if (trade.reason === 'reverse') {
        reverse += 1;
        reversePnl += trade.pnl;
        if (trade.pnl > 0) reverseWins += 1;
      }
    }
    return { tp, stop, liquidation, reverse, reversePnl, reverseWins };
  }, [activeResult]);

  const selectScheme = (scheme: MartingaleScheme) => {
    if (scheme.id !== activeId) onSchemeChange(scheme.id);
  };

  return (
    <div className="strategy-page">
      <header className={`strategy-head${detailsOpen ? '' : ' stuck'}`}>
        <div className="strategy-title">
          <h2>
            <ShieldAlert className="ui-icon" size={16} />
            {WATERMARK}
            {active ? ` · ${active.shortLabel}` : ''}
          </h2>
          <button
            type="button"
            className="strategy-scan-btn"
            onClick={() => setScanOpen(true)}
          >
            <BarChart3 size={13} />
            参数扫描对比
          </button>
          <div className="strategy-actions">
            <span className="strategy-tag muted margin-mode-tag">
              <ShieldAlert className="ui-icon" size={11} />
              <select
                className="margin-mode-select"
                aria-label="保证金模式"
                value={marginMode}
                onChange={(event) =>
                  updateMarginMode(
                    event.target.value as MartingaleMarginMode,
                  )
                }
              >
                <option value="isolated">逐仓</option>
                <option value="cross">全仓模式</option>
              </select>
              <ChevronDown
                className="ui-icon margin-mode-caret"
                size={10}
                aria-hidden="true"
              />
              {data?.params.leverage ?? 10}x · 每轮保证金{' '}
              <select
                className="margin-mode-select"
                aria-label="每轮保证金预算"
                value={marginBudget}
                onChange={(event) =>
                  updateMarginBudget(
                    Number(event.target.value) as MartingaleMarginBudget,
                  )
                }
              >
                {MARTINGALE_MARGIN_BUDGET_OPTIONS.map((option) => (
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
              {isHybridScheme ? (
                <>
                  {' '}
                  · 层数 {active?.params.maxLayers ?? 7} · 固定止盈{' '}
                  {Number(
                    ((active?.params.takeProfitPct ?? 0.01) * 100).toFixed(2),
                  )}
                  % · 硬止损{' '}
                  {Number(
                    ((active?.params.stopLossPct ?? 0.08) * 100).toFixed(2),
                  )}
                  % · 固定间距{' '}
                  {Number(
                    ((active?.params.spacingPct ?? 0.01) * 100).toFixed(2),
                  )}
                  %
                </>
              ) : (
                <>
                  · 层数{' '}
                  <select
                    className="margin-mode-select"
                    aria-label="最大层数"
                    value={layers}
                    onChange={(event) =>
                      updateLayers(Number(event.target.value) as 5 | 8 | 10)
                    }
                  >
                    {LAYER_OPTIONS.map((option) => (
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
                      updateTakeProfitTier(
                        Number(event.target.value) as MartingaleTakeProfitTier,
                      )
                    }
                  >
                    {TP_OPTIONS.map((option) => (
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
                  {activeId === 'M5' ||
                  activeId === 'M6' ||
                  activeId === 'M7' ||
                  activeId === 'M9' ||
                  activeId === 'M10' ||
                  activeId === 'M11' ||
                  activeId === 'M12' ? (
                    <>
                      {' '}
                      · 硬止损{' '}
                      <select
                        className="margin-mode-select"
                        aria-label="硬止损档位"
                        value={stopLossTier}
                        onChange={(event) =>
                          updateStopLossTier(
                            Number(event.target.value) as MartingaleStopLossTier,
                          )
                        }
                      >
                        {STOP_LOSS_OPTIONS.map((option) => (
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
                    </>
                  ) : null}
                </>
              )}
              {activeId === 'M3' || activeId === 'M3L' ? (
                <>
                  {' '}
                  · ATR 间距{' '}
                  <select
                    className="margin-mode-select"
                    aria-label="ATR 动态间距倍数"
                    value={atrMultiple}
                    onChange={(event) =>
                      updateAtrMultiple(
                        Number(event.target.value) as MartingaleAtrMultiple,
                      )
                    }
                  >
                    {ATR_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option}×ATR
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="ui-icon margin-mode-caret"
                    size={10}
                    aria-hidden="true"
                  />
                </>
              ) : null}
              {activeId === 'M8' ? (
                <>
                  {' '}
                  · 趋势口径{' '}
                  <select
                    className="margin-mode-select"
                    aria-label="M8 趋势市判定口径"
                    value={m8Rule}
                    onChange={(event) =>
                      updateM8Rule(
                        event.target.value as MartingaleTrendRule,
                      )
                    }
                  >
                    {M8_RULE_OPTIONS.map((option) => (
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
                </>
              ) : null}
            </span>
            <button
              type="button"
              className={`strategy-collapse-btn ${detailsOpen ? '' : 'collapsed'}`}
              aria-label={detailsOpen ? '收起策略详情' : '展开策略详情'}
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              <ChevronDown className="ui-icon" size={14} />
            </button>
          </div>
        </div>
        {detailsOpen ? (
          <div className="strategy-tags">
            <span className="strategy-tag">
              <Clock className="ui-icon" size={11} />
              15m 交易 · 逐根回放
            </span>
            <span className="strategy-tag">
              <Database className="ui-icon" size={11} />
              全周期单段两年{days ? `（${days} 天）` : '（2025-01-01 起全部）'}
            </span>
            <span className="strategy-tag direction-tag">
              <ArrowUpDown className="ui-icon" size={11} />
              {active?.params.trendFilter
                ? active.params.trendRegimeReversal
                  ? '多空双向（EMA20/60 + 趋势市止损反手）'
                  : active.params.breakoutReversal
                    ? `多空双向（EMA20/60 + 突破止损 ${active.params.breakoutMode ?? ''}）`
                    : active.params.reversalOnTrend
                      ? '多空双向（EMA20/60 交叉反手）'
                      : '多空双向（EMA20/60）'
                : '固定做多'}
            </span>
            <span className="strategy-tag">
              <Layers className="ui-icon" size={11} />
              {`K 线订单阶梯：${ladderLayers} 层（初始订单 + 加仓单 #1–#${
                ladderLayers - 1
              }${ladderSpacingText}）`}
            </span>
            <span className="strategy-tag regime-both">
              <ShieldAlert className="ui-icon" size={11} />
              风险建模：保证金占用 / 强平价 / 最大浮亏 / 爆仓
            </span>
            {data ? (
              <span className="strategy-tag muted">
                <Database className="ui-icon" size={11} />
                {data.bars} 根 15m · {dayOf(data.from)} → {dayOf(data.to)} ·{' '}
                {data.source}
              </span>
            ) : null}
          </div>
        ) : null}
        {detailsOpen ? (
          <>
            <div className="strategy-tech">
              <span className="strategy-tech-title">
                <Layers className="ui-icon" size={11} />
                技术项
              </span>
              {tech.map((item) => {
                const key = item.indicator;
                const tip = techTip(item);
                if (!key) {
                  return (
                    <Tooltip key={item.label} focusable {...(tip ?? { title: item.label })}>
                      <span className="tech-chip static">
                        <TechChipContent label={item.label} id={item.id} />
                      </span>
                    </Tooltip>
                  );
                }
                const activeChip = config[key].enabled;
                return (
                  <Tooltip key={item.label} {...(tip ?? { title: item.label })}>
                    <button
                      type="button"
                      className={`tech-chip ${activeChip ? 'active' : ''}`}
                      onClick={() =>
                        onConfigChange({
                          ...config,
                          [key]: { ...config[key], enabled: true },
                        })
                      }
                    >
                      <TechChipContent label={item.label} id={item.id} />
                    </button>
                  </Tooltip>
                );
              })}
            </div>
            {active ? (
              <div className="strategy-foot">
                <div className="rule-groups">
                  <section className="rule-group">
                    <span className="rule-group-title">
                      <LogIn className="ui-icon" size={11} />
                      当前方案规则 · {active.label}
                    </span>
                    {activeM1Diff ? (
                      <div className="rule-m1-diff-box">
                        <span className="rule-m1-diff-title">
                          与 M1 经典的差异（重点）
                        </span>
                        <ul className="rule-m1-diff-list">
                          {activeM1Diff.diffs.map((diff) => (
                            <li key={diff}>{diff}</li>
                          ))}
                        </ul>
                        {activeM1Diff.note ? (
                          <span className="rule-m1-diff-note">
                            {activeM1Diff.note}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                    <ul className="rule-list">
                      {active.rules.map((rule) => (
                        <li key={rule}>{rule}</li>
                      ))}
                      {active.riskNotes.map((note) => (
                        <li key={note}>{note}</li>
                      ))}
                    </ul>
                  </section>
                </div>
              </div>
            ) : null}
            {data ? (
              <p className="chart-hint">
                参数：固定本金 {data.params.principal} USDT ·{' '}
                {isCross ? '全仓模式（账户权益共同担保）杠杆' : '逐仓杠杆'}{' '}
                {data.params.leverage}x · 每轮保证金预算 {data.params.marginBudget} USDT ·
                最大层数 {active?.params.maxLayers ?? data.params.layers} 层 · 固定止盈{' '}
                {Number(
                  ((active?.params.takeProfitPct ?? data.params.takeProfitPct) *
                    100
                  ).toFixed(2),
                )}
                % · ATR 间距{' '}
                {data.params.atrMultiple}×{activeId === 'M3' || activeId === 'M3L' ? '' : '（仅 M3 / M3L 生效）'} · 维持保证金率{' '}
                {(data.params.maintenanceMarginRate * 100).toFixed(1)}% ·
                taker 手续费 {(data.params.feeRate * 100).toFixed(2)}% ·
                ATR({data.params.atrPeriod}) · EMA({data.params.emaFast},{' '}
                {data.params.emaSlow}) · 前 {data.params.warmupBars} 根仅预热 · 资金费{' '}
                {data.params.fundingInterval} 结算
              </p>
            ) : null}
          </>
        ) : null}
      </header>

      {backtest.isLoading ? (
        <div className="backtest-loading">
          <LoaderCircle className="ui-icon animate-spin" size={14} />
          <span>
            正在按「{marginModeLabel} · 每轮保证金 {data?.params.marginBudget ?? marginBudget} USDT · 最多 {layers} 层 · 止盈 {takeProfitTier}%
            {activeId === 'M3' || activeId === 'M3L'
              ? ` · ATR 间距 ${atrMultiple}×ATR`
              : ''}
            {activeId === 'M8'
              ? ` · M8 趋势口径 ${
                  M8_RULE_OPTIONS.find((option) => option.value === m8Rule)
                    ?.label ?? m8Rule
                }`
              : ''}
            」拉取 2025-01-01 至今的全部 15m 已收盘历史与资金费率，并逐根回放 12
            套合约马丁方案（含 M3 固定做多子策略 M3L、M4 反手变体 M5、突破止损子策略 M6 / M7、趋势市反手 M8、趋势加速 M9、M5 / M9 趋势市软马丁切换 M10 / M11、逐层加仓、强平、保证金占用与最大浮亏统计），首次约 30–90
            秒；之后每根新 K 线收盘自动重算…
          </span>
        </div>
      ) : null}

      {backtest.error ? (
        <div className="backtest-loading error">
          <TriangleAlert className="ui-icon" size={14} />
          <span>回测失败：{(backtest.error as Error).message}</span>
        </div>
      ) : null}

      {data && activeResult && risk && stats && active ? (
        <>
          <section className="panel-block">
            <h3 className="martingale-compare-title">
              <span>
                候选方案对比 · 共 {schemes.length} 套子策略（名称与顺序和顶部 tab
                完全一致，点击行切换下方方案说明 / 风险指标 / 图表 / 成交明细）
              </span>
              <button
                type="button"
                className="martingale-compare-help"
                aria-label="查看候选方案对比指标口径与风险提示"
                title="查看指标口径与风险提示"
                onClick={() => setCompareNotesOpen(true)}
              >
                <CircleAlert className="ui-icon" size={15} />
              </button>
            </h3>
            <StickyTable
              className="martingale-compare-table"
              colWidths={[140, 156, 128, 120, 101, 145, 70, 89, 89, 84, 114, 114, 168, 45, 114, 135, 131, 56, 217, 125, 78, 97, 137, 92, 56, 82, 213, 110, 235]}
              head={
                <>
                  <tr className="martingale-group-row">
                    <th colSpan={3}>方案</th>
                    <th colSpan={1}>综合评估</th>
                    <th colSpan={3}>成交与成本</th>
                    <th colSpan={10}>收益与回撤</th>
                    <th colSpan={8}>风险与仓位</th>
                    <th colSpan={3}>反手 / 突破与结论</th>
                  </tr>
                  <tr>
                    <th>方案</th>
                    <th>类型</th>
                    <th>倍数 / 层数</th>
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
                    <th>总开仓次数</th>
                    <th>手续费</th>
                    <th>累计资金费</th>
                    <th>
                      <span className="th-tip-label">
                        2025 年盈亏
                        <Tooltip {...yearPnlMethodTipProps(2025)} focusable>
                          <Info
                            className="ui-icon th-tip-icon"
                            size={11}
                            aria-label="2025 年盈亏说明"
                          />
                        </Tooltip>
                      </span>
                    </th>
                    <th>
                      <span className="th-tip-label">
                        2026 年盈亏
                        <Tooltip {...yearPnlMethodTipProps(2026)} focusable>
                          <Info
                            className="ui-icon th-tip-icon"
                            size={11}
                            aria-label="2026 年盈亏说明"
                          />
                        </Tooltip>
                      </span>
                    </th>
                    <th>净盈亏</th>
                    {PNL_YEARS.map((year) => (
                      <th key={year}>
                        <span className="th-tip-label">
                          {year} 年化收益率
                          <Tooltip
                            {...yearAnnualizedMethodTipProps(
                              year,
                              data?.from,
                              data?.to,
                            )}
                            focusable
                          >
                            <Info
                              className="ui-icon th-tip-icon"
                              size={11}
                              aria-label={`${year} 年化收益率说明`}
                            />
                          </Tooltip>
                        </span>
                      </th>
                    ))}
                    <th>胜率</th>
                    <th>
                      <span className="th-tip-label">
                        盈亏比
                        <Tooltip title="盈亏比" content={PAYOFF_RATIO_TIP} focusable>
                          <Info
                            className="ui-icon th-tip-icon"
                            size={11}
                            aria-label="盈亏比说明"
                          />
                        </Tooltip>
                      </span>
                    </th>
                    <th>期望收益</th>
                    <th>最大回撤</th>
                    <th>单轮最大亏损</th>
                    <th>最大连亏</th>
                    <th>爆仓</th>
                    <th>最大浮亏</th>
                    <th>最小强平缓冲</th>
                    <th>峰值保证金</th>
                    <th>最大敞口</th>
                    <th>平均层数</th>
                    <th>跳过加仓</th>
                    <th>平均持仓</th>
                    <th>反手离场</th>
                    <th>突破信号</th>
                    <th>风险结论</th>
                  </tr>
                </>
              }
            >
              {orderedSchemes.map((scheme) => {
                    const r = scheme.result;
                    const st = r.stats;
                    const k = r.risk;
                    const yearlyPnl = computeYearlyPnl(r, data.from, data.to);
                    const annualizedPct = computeAverageYearAnnualized(yearlyPnl);
                    const orderStat = summarizeOrdersAndFees(r, data.params.feeRate);
                    const score = scoreMartingaleScheme({
                      annualizedPct,
                      yearlyPnl,
                      result: r,
                      fees: orderStat.fees,
                      principal: data.params.principal,
                      marginBudget: data.params.marginBudget,
                    });
                    const reverseTrades = k.reversals
                      ? r.trades.filter((trade) => trade.reason === 'reverse')
                      : [];
                    const reversePnl = reverseTrades.reduce(
                      (sum, trade) => sum + trade.pnl,
                      0,
                    );
                    const reverseWins = reverseTrades.filter(
                      (trade) => trade.pnl > 0,
                    ).length;
                    const reverseLabelOfScheme =
                      scheme.params.trendRegimeReversal
                        ? '趋势市反手'
                        : scheme.params.breakoutReversal
                          ? `突破止损${scheme.params.breakoutMode ? ` ${scheme.params.breakoutMode}` : ''}`
                          : scheme.params.reversalOnTrend
                            ? '趋势反转反手'
                            : '反手';
                    const isActive = scheme.id === activeId;
                    const risky = k.liquidations > 0 || st.netPnl <= 0;
                    const verdictParts = [
                      k.liquidations > 0
                        ? `爆仓 ${k.liquidations} 次`
                        : '无爆仓',
                      st.netPnl <= 0 ? '全周期亏损' : '全周期盈利',
                      k.stopLosses > 0 ? `止损 ${k.stopLosses} 次` : null,
                      k.reversals > 0
                        ? `${reverseLabelOfScheme} ${k.reversals} 次`
                        : null,
                    ].filter(Boolean);
                    return (
                      <tr
                        key={scheme.id}
                        className={`combo-row ${isActive ? 'selected' : ''}`}
                        onClick={() => selectScheme(scheme)}
                      >
                        <td title={scheme.summary}>
                          <span className="martingale-compare-name">
                            {SCHEME_TABLE_LINES[scheme.id].map(
                              (line, index) => (
                                <span
                                  className="martingale-name-line"
                                  key={index}
                                >
                                  {index === 0 && isActive ? '★ ' : ''}
                                  {line}
                                </span>
                              ),
                            )}
                          </span>
                        </td>
                        <td>
                          <span className="martingale-type-tokens">
                            {categoryTokens(scheme.category).map((token) => (
                              <span
                                className="martingale-type-token"
                                key={token}
                              >
                                {token}
                              </span>
                            ))}
                          </span>
                        </td>
                        <td>
                          <span className="martingale-cell-main martingale-nowrap">
                            {scheme.params.regimeMultiplier
                              ? `${scheme.params.regimeMultiplier.trend}x / ${scheme.params.regimeMultiplier.range}x`
                              : `${scheme.params.multiplier}x`}
                            {' · '}
                            {scheme.params.maxLayers} 层
                          </span>
                        </td>
                        <td className="martingale-score-cell">
                          <MartingaleScoreBadge score={score} />
                        </td>
                        <td
                          title={`首单 + 加仓单合计 ${orderStat.orders} 笔（含未平仓），对应 ${orderStat.rounds} 轮`}
                        >
                          <span className="martingale-cell-main">
                            {orderStat.orders}
                          </span>
                          <span className="martingale-cell-sub">
                            {' '}
                            · {orderStat.rounds} 轮
                          </span>
                        </td>
                        <td
                          title={`累计手续费 ${fixed(orderStat.fees, 2)} USDT；未平仓轮只计已发生的开仓 / 加仓费，当前未平仓预估平仓费 ${fixed(orderStat.floatingCloseFee, 2)} USDT`}
                        >
                          <span className="martingale-cell-main">
                            {fixed(orderStat.fees, 2)}
                          </span>
                          <span className="martingale-cell-sub">
                            {' '}
                            · {fixed(
                              (orderStat.fees / data.params.principal) * 100,
                              2,
                            )}
                            %本金
                          </span>
                        </td>
                        <td
                          className={
                            r.funding.totalCost > 0
                              ? 'down'
                              : r.funding.totalCost < 0
                                ? 'up'
                                : ''
                          }
                        >
                          <span className="martingale-cell-main">
                            {fixedSigned(r.funding.totalCost, 2)}
                          </span>
                        </td>
                        {yearlyPnl.map((item) => (
                          <td
                            key={item.year}
                            className={
                              item.pnl === null
                                ? ''
                                : item.pnl >= 0
                                  ? 'up'
                                  : 'down'
                            }
                          >
                            <span className="martingale-cell-main">
                              {formatYearPnl(item)}
                            </span>
                          </td>
                        ))}
                        <td className={st.netPnl >= 0 ? 'up' : 'down'}>
                          <span className="martingale-cell-main">
                            {fixedSigned(st.netPnl, 2)}
                          </span>
                        </td>
                        {yearlyPnl.map((item) => (
                          <td
                            key={item.year}
                            className={
                              item.annualizedPct === null
                                ? ''
                                : item.annualizedPct >= 0
                                  ? 'up'
                                  : 'down'
                            }
                          >
                            <span className="martingale-cell-main">
                              {formatYearAnnualized(item)}
                            </span>
                          </td>
                        ))}
                        <td>
                          <span className="martingale-cell-main">
                            {fixed(st.winRate, 1)}%
                          </span>
                          <span className="martingale-cell-sub">
                            {' '}
                            · {st.wins} 胜 / {st.losses} 负
                          </span>
                        </td>
                        <td>
                          <span className="martingale-cell-main">
                            {fixed(st.profitFactor, 2)}
                          </span>
                        </td>
                        <td>
                          <span className="martingale-cell-main">
                            {fixedSigned(st.expectancy, 2)}
                          </span>
                          <span className="martingale-cell-sub">
                            {' '}
                            USDT / 轮
                          </span>
                        </td>
                        <td>
                          <span className="martingale-cell-main">
                            {fixed(st.maxDrawdown, 1)}%
                          </span>
                          <span className="martingale-cell-sub">
                            {' '}
                            / 含浮亏 {fixed(k.maxMtMDrawdownPct, 1)}%
                          </span>
                        </td>
                        <td className={k.worstCycleLoss < 0 ? 'down' : ''}>
                          <span className="martingale-cell-main">
                            {fixedSigned(k.worstCycleLoss, 0)}
                          </span>
                          <span className="martingale-cell-sub">
                            {' '}
                            · {fixed(k.worstCycleLossPct, 1)}%本金
                          </span>
                        </td>
                        <td className={st.maxConsecutiveLosses >= 5 ? 'down' : ''}>
                          <span className="martingale-cell-main">
                            {st.maxConsecutiveLosses} 轮
                          </span>
                        </td>
                        <td className={k.liquidations > 0 ? 'down' : ''}>
                          <span className="martingale-cell-main">
                            {k.liquidations} 次
                          </span>
                          <span className="martingale-cell-sub">
                            {' '}
                            · {fixed(k.liquidationRatePct, 2)}%
                            {k.liquidations > 0
                              ? ` · 亏损 ${fixed(k.liquidationLoss, 0)} USDT`
                              : null}
                          </span>
                        </td>
                        <td className={k.maxFloatingLoss > 0 ? 'down' : ''}>
                          <span className="martingale-cell-main">
                            −{fixed(k.maxFloatingLoss, 0)}
                          </span>
                          <span className="martingale-cell-sub">
                            {' '}
                            · {fixed(k.maxFloatingLossPct, 1)}%本金
                          </span>
                        </td>
                        <td
                          className={
                            k.minLiquidationBufferPct <= 1 ? 'down' : ''
                          }
                        >
                          <span className="martingale-cell-main">
                            {fixed(k.minLiquidationBufferPct, 2)}%
                          </span>
                        </td>
                        <td>
                          <span className="martingale-cell-main">
                            {fixed(k.peakMarginUsed, 0)}
                          </span>
                          <span className="martingale-cell-sub">
                            {' '}
                            / {fixed(k.peakMarginRatioPct, 1)}%
                          </span>
                        </td>
                        <td
                          title={`峰值持仓名义 ${fixed(k.peakNotional, 0)} USDT，占当轮权益 ${fixed(k.peakExposurePct, 1)}%`}
                        >
                          <span className="martingale-cell-main">
                            {fixed(k.peakNotional, 0)}
                          </span>
                          <span className="martingale-cell-sub">
                            {' '}
                            / {fixed(k.peakExposurePct, 1)}% 权益
                          </span>
                        </td>
                        <td>
                          <span className="martingale-cell-main">
                            {fixed(k.avgLayers, 2)}
                          </span>
                          <span className="martingale-cell-sub">
                            {' '}
                            / 最高 {k.maxLayersReached}
                          </span>
                        </td>
                        <td
                          className={k.skippedAdds > 0 ? 'down' : ''}
                          title="可用保证金不足而放弃的加仓次数合计"
                        >
                          <span className="martingale-cell-main">
                            {k.skippedAdds} 次
                          </span>
                        </td>
                        <td>
                          <span className="martingale-cell-main">
                            {fixed(k.avgHoldingBars, 1)}
                          </span>
                          <span className="martingale-cell-sub"> 根 15m</span>
                        </td>
                        <td
                          title={
                            k.reversals > 0
                              ? `${reverseLabelOfScheme} ${k.reversals} 次（占总轮次 ${fixed(
                                  st.count
                                    ? (k.reversals / st.count) * 100
                                    : 0,
                                  1,
                                )}%），反手 / 止损平仓轮合计盈亏 ${fixedSigned(
                                  reversePnl,
                                  2,
                                )} USDT，其中 ${reverseWins} 轮平仓时盈利`
                              : '该方案没有主动反手离场'
                          }
                        >
                          <span className="martingale-cell-main">
                            {k.reversals > 0 ? `${k.reversals} 次` : '—'}
                          </span>
                          <span className="martingale-cell-sub">
                            {k.reversals > 0
                              ? ` · ${reverseLabelOfScheme} · 净 ${fixedSigned(
                                  reversePnl,
                                  0,
                                )}`
                              : null}
                          </span>
                        </td>
                        <td>
                          <span className="martingale-cell-main">
                            {scheme.breakout
                              ? `${scheme.breakout.signals} 根`
                              : '—'}
                          </span>
                          <span className="martingale-cell-sub">
                            {scheme.breakout
                              ? ` · ${scheme.breakout.mode} 口径`
                              : null}
                          </span>
                        </td>
                        <td className={risky ? 'down' : 'up'}>
                          {verdictParts.map((part, index) => (
                            <span key={part}>
                              {index > 0 ? ' · ' : ''}
                              <span className="martingale-cell-main">{part}</span>
                            </span>
                          ))}
                        </td>
                      </tr>
                    );
                  })}
            </StickyTable>
            {compareNotesOpen ? (
              <StrategyDescriptionDialog
                title="候选方案对比 · 指标口径与风险提示"
                sections={[
                  {
                    title: '表格指标口径',
                    items: [
                      {
                        text: '「总开仓次数」= 各轮首单 + 加仓单合计（含未平仓轮），并列出对应轮次；「手续费」= 已平仓轮开仓 / 加仓 / 平仓手续费合计，未平仓轮只计已发生的开仓 / 加仓手续费（不含预估平仓费），百分比相对 100,000 本金。「期望收益」= 净盈亏 ÷ 完成轮次；「连续亏损」= 最多连续亏损轮数；「单轮最大亏损」= 全周期亏损最大的一轮（含费用与资金费）；「胜率」附胜负轮数明细。',
                      },
                      {
                        text: '「峰值保证金」= 单轮最高保证金占用 USDT / 占当轮权益%；「最大敞口」= 单轮峰值持仓名义 USDT / 占当轮权益%；「爆仓」附爆仓轮亏损合计；「最大浮亏」= 单轮持仓期间相对本轮起始权益的最大浮亏（含费用与资金费），百分比相对 100,000 本金；「最大回撤」先列已实现回撤，再列按 15m 收盘估值的含浮亏回撤；「平均层数」= 每轮平均用到的持仓层数 / 全周期最高层数；「跳过加仓」= 可用保证金不足而放弃的加仓次数；「最小强平缓冲」= 全周期持仓期间价格距强平价的最小百分比，越小说明曾越接近强平。',
                      },
                      {
                        text: '「反手离场」拆开显示趋势反转反手（M5 / M9：EMA20/60 金叉死叉，收盘平旧仓并反向开新仓；M9 还要求标准 6 趋势确认并放宽 VWAP 阈值且续单免重复确认；M10 沿用 M5、M11 沿用 M9 的反手与确认规则，并按 BOLL 趋势市切换本轮倍率）、趋势市反手（M8：按所选趋势市口径判定方向，与持仓相反时当根收盘价平旧轮并立即同价反手开新一轮；同向不动、空仓不追）与突破止损（M6 / M7：双向放量突破，持空遇向上突破 / 持多遇向下突破时方向相反才收盘止损；不在同一收盘价强制开仓，下一根 15m 按 M4 的 EMA20/60 重新判断开仓方向；持同向仓不操作），并附反手 / 止损平仓轮合计净盈亏；「突破信号」= 回测区间内满足突破共振条件的 15m K 线数（仅 M6 / M7 有）。',
                      },
                      { text: MARTINGALE_SCORE_TIP },
                    ],
                  },
                  {
                    title: '样本内对比与过拟合风险',
                    items: [{ text: data.overfitNote }],
                  },
                ]}
                onClose={() => setCompareNotesOpen(false)}
              />
            ) : null}
          </section>

          <section className="panel-block">
            <h3>
              风险指标（优先展示）· {active.label} ·{' '}
              <span className="martingale-risk-flag down">
                本轮参数：
                {active.params.regimeMultiplier
                  ? `${active.params.regimeMultiplier.trend}x 趋势 / ${active.params.regimeMultiplier.range}x 震荡`
                  : `${active.params.multiplier}x`}{' '}
                / {active.params.maxLayers} 层 /{' '}
                {active.params.leverage}x {active.params.marginMode === 'cross' ? '全仓' : '逐仓'}
              </span>
            </h3>
            <section className="stats-grid">
              <RiskCard
                label="最大浮亏"
                value={`−${fixed(risk.maxFloatingLoss, 2)}`}
                hint={`占本金 ${fixed(risk.maxFloatingLossPct, 2)}% · 单轮占权益 ${fixed(
                  risk.maxFloatingLossCyclePct,
                  2,
                )}%`}
                tip="全周期所有轮次中，单轮持仓期间相对本轮起始权益的最大浮亏（含已付开仓 / 加仓手续费与已计资金费），按 15m 最高 / 最低价最不利极值统计；不是已实现亏损，是持仓过程中真实承受过的浮亏峰值。"
                tone={risk.maxFloatingLoss > 0 ? 'down' : undefined}
              />
              <RiskCard
                label="峰值保证金占用"
                value={fixed(risk.peakMarginUsed, 2)}
                hint={`USDT · 占权益 ${fixed(risk.peakMarginRatioPct, 2)}% · 预算 ${fixed(
                  risk.marginBudget,
                  0,
                )}`}
                tip={
                  isCross
                    ? '单轮持仓期间按各层名义 ÷ 杠杆累计的初始保证金峰值（USDT）；全仓模式下整个账户权益共同担保，强平不以该保证金为上限；占比 = 峰值保证金 ÷ 当时账户权益（含浮盈浮亏）。'
                    : '单轮持仓期间按各层名义 ÷ 杠杆累计的逐仓保证金峰值（USDT）；占比 = 峰值保证金 ÷ 当时账户权益（含浮盈浮亏），权益缩水时占用比例会上升。'
                }
                tone={risk.peakMarginRatioPct > 50 ? 'down' : undefined}
              />
              <RiskCard
                label="峰值账户敞口"
                value={`${fixed(risk.peakAccountExposurePct, 1)}%`}
                hint={`峰值名义 ${fixed(risk.peakNotional, 0)} USDT`}
                tip="峰值持仓名义 ÷ 当时账户权益：100% 表示名义敞口等于账户权益（约 1 倍全仓杠杆），超过 100% 说明在浮亏时敞口已高于账户权益。"
                tone={risk.peakAccountExposurePct > 100 ? 'down' : undefined}
              />
              <RiskCard
                label="爆仓次数"
                value={`${risk.liquidations}`}
                hint={`爆仓率 ${fixed(risk.liquidationRatePct, 2)}% · 爆仓亏损 ${fixedSigned(
                  risk.liquidationLoss,
                  2,
                )}`}
                tip={
                  isCross
                    ? '价格触及按全仓账户权益推导的强平价即整轮爆仓：账户权益（钱包余额 + 未实现盈亏 − 已计资金费）跌到持仓维持保证金时触发，亏损由整个账户承担，可能远超单轮保证金预算。'
                    : '价格触及按逐仓维持保证金率推导的强平价即整轮爆仓，本轮保证金基本归零（手续费与资金费照计，亏损可能略高于保证金预算）。'
                }
                tone={risk.liquidations > 0 ? 'down' : undefined}
              />
              <RiskCard
                label="最小强平缓冲"
                value={`${fixed(risk.minLiquidationBufferPct, 2)}%`}
                hint={
                  risk.liquidations > 0
                    ? '有爆仓则归 0 · 持仓期间距强平最近'
                    : '持仓期间价格距强平价最近的距离'
                }
                tip="对每一轮持仓的每根 15m 计算价格距强平价的距离百分比，取全周期最小值；有爆仓时记 0%，数值越小说明离强平越近。"
                tone={risk.minLiquidationBufferPct <= 1 ? 'down' : undefined}
              />
              <RiskCard
                label="单轮最大亏损"
                value={fixedSigned(risk.worstCycleLoss, 2)}
                hint={`USDT · 占本金 ${fixed(risk.worstCycleLossPct, 2)}%`}
                tip="全周期所有已平仓轮次中亏损最大的一轮净盈亏（含手续费与资金费）。"
                tone={risk.worstCycleLoss < 0 ? 'down' : undefined}
              />
              <RiskCard
                label="含浮亏最大回撤"
                value={`${fixed(risk.maxMtMDrawdownPct, 2)}%`}
                hint={`已实现回撤 ${fixed(stats.maxDrawdown, 2)}%`}
                tip="按 15m 收盘价把未平仓浮盈亏（扣预估平仓手续费与已计资金费）计入权益后的峰值回撤；对比已实现回撤可以看持仓期间浮亏是否远大于平仓后回撤。"
                tone={risk.maxMtMDrawdownPct > 0 ? 'down' : undefined}
              />
              <RiskCard
                label="平均持仓层数"
                value={fixed(risk.avgLayers, 2)}
                hint={`最高 ${risk.maxLayersReached} 层 / 上限 ${risk.maxLayers} 层`}
                tip="每轮实际用到的持仓层数平均值（含首单）；最高层数越接近上限说明加仓越频繁。"
              />
              {active.params.stopLossPct !== null ? (
                <RiskCard
                  label="硬止损次数"
                  value={`${risk.stopLosses}`}
                  hint={`止损 ${fixed(active.params.stopLossPct * 100, 2)}% · 占轮次 ${fixed(
                    stats.count ? (risk.stopLosses / stats.count) * 100 : 0,
                    1,
                  )}%`}
                  tip={
                    <>
                      <p className="stop-loss-tip-note">
                        持仓期间价格相对均价反向触及硬止损线、触发整轮平仓止损的轮次；点击任一时间可在 K 线图上居中定位。
                      </p>
                      <StopLossTradeList
                        trades={stopTrades}
                        onLocateTrade={tradeFocus.focusTrade}
                        selectedTradeId={tradeFocus.selectedTradeId}
                      />
                    </>
                  }
                  tipMeta={
                    stopTrades.length
                      ? `${stopTrades.length} 次 · 点击时间定位 K 线`
                      : '口径'
                  }
                  tipWidth={430}
                  tone={risk.stopLosses > 0 ? 'down' : undefined}
                />
              ) : (
                <RiskCard
                  label="保证金不足跳过加仓"
                  value={`${risk.skippedAdds}`}
                  hint="可用保证金不足时放弃的加仓次数"
                  tip="加仓时若该层所需保证金大于「钱包余额 + 浮动盈亏 − 已占用保证金」，则跳过本次加仓并计数；用于观察是否出现保证金压力。"
                />
              )}
              {active.params.reversalOnTrend ? (
                <RiskCard
                  label="趋势反转反手次数"
                  value={`${risk.reversals}`}
                  hint={`占总轮次 ${fixed(
                    stats.count ? (risk.reversals / stats.count) * 100 : 0,
                    1,
                  )}% · 反手轮盈亏 ${fixedSigned(exitStats.reversePnl, 2)} · 胜率 ${fixed(
                    exitStats.reverse
                      ? (exitStats.reverseWins / exitStats.reverse) * 100
                      : 0,
                    1,
                  )}%`}
                  tip="持仓期间 EMA20 与 EMA60 在当根 15m 收盘确认金叉 / 死叉后，立即按收盘价平掉当前轮并按新趋势方向在同一收盘价开新一轮的次数；这是主动止损 / 反手而非止盈，亏损轮也会被截断，每次反手都同时产生平仓与开仓手续费。交叉前当根已止盈 / 强平的不计为反手。"
                  tone={risk.reversals > 0 ? 'down' : undefined}
                />
              ) : null}
              {active.params.breakoutReversal ? (
                <RiskCard
                  label="突破止损次数"
                  value={`${risk.reversals}`}
                  hint={`突破信号 ${active.breakout?.signals ?? 0} 根 · 止损占总轮次 ${fixed(
                    stats.count ? (risk.reversals / stats.count) * 100 : 0,
                    1,
                  )}% · 止损轮盈亏 ${fixedSigned(exitStats.reversePnl, 2)}`}
                  tip={`双向放量突破当根 15m 收盘确认时：向上突破（${active.params.breakoutMode === 'C6' ? 'C6 强档：量比 ≥6× + KDJ K<80 + 突破前 20/50 根高点' : 'C2 主组合：量比 ≥4× + KDJ K<80 + 突破前 20/50 根高点 + ATR% 扩张'}）仅持空仓（方向相反）立即按收盘价平空止损；向下突破（${active.params.breakoutMode === 'C6' ? 'C6 强档：量比 ≥6× + KDJ K>20 + 跌破前 20/50 根低点' : 'C2 主组合：量比 ≥4× + KDJ K>20 + 跌破前 20/50 根低点 + ATR% 扩张'}）仅持多仓（方向相反）立即按收盘价平多止损。不在同一收盘价强制开仓，下一根 15m 收盘严格按 M4 的 EMA20/60 趋势过滤重新判断开仓方向与时机。持同向仓（多遇向上 / 空遇向下）不平仓、不操作。突破当根已止盈 / 强平的不计为止损。`}
                  tone={risk.reversals > 0 ? 'down' : undefined}
                />
              ) : null}
            </section>
            <p className="chart-hint muted">
              风险指标全部按同一份 15m 逐根回放与{marginLabel}模型计算，未做任何美化；请结合
              胜率 / 盈亏比 / 强平价一起看，不要只看已实现盈利与胜率。
            </p>
          </section>

          {active.breakout ? (
            <section className="panel-block">
              <h3>
                突破止损统计 ·{' '}
                {active.breakout.mode === 'C6' ? 'C6 强档口径' : 'C2 主组合口径'}
              </h3>
              <section className="stats-grid">
                <RiskCard
                  label="突破信号 K 线数"
                  value={`${active.breakout.signals}`}
                  hint={`向上 ${active.breakout.upSignals} 根 · 向下 ${active.breakout.downSignals} 根 · ${
                    active.breakout.mode === 'C6'
                      ? '量比 ≥6× + KDJ 80/20 + 突破 DC20/50'
                      : '量比 ≥4× + KDJ 80/20 + 突破 DC20/50 + ATR% 扩张'
                  }`}
                  tip="当根已收盘 15m 同时满足全部突破条件的 K 线数量（向上 + 向下）；向上突破要求收阳 + 收盘突破前 20/50 根高点 + KDJ K<80，向下突破要求收阴 + 收盘跌破前 20/50 根低点 + KDJ K>20，C2 另要求 ATR% 扩张。信号在当根收盘判定（零根延迟），仅在持反向仓时触发收盘止损，持同向仓 / 空仓时不产生动作。"
                />
                <RiskCard
                  label="突破止损次数"
                  value={`${active.breakout.reversals}`}
                  hint={`占突破信号 ${fixed(
                    active.breakout.signals
                      ? (active.breakout.reversals / active.breakout.signals) * 100
                      : 0,
                    1,
                  )}% · 占总轮次 ${fixed(
                    stats.count ? (active.breakout.reversals / stats.count) * 100 : 0,
                    1,
                  )}%`}
                  tip="持空仓遇到向上突破、或持多仓遇到向下突破时被立即收盘止损的轮数；信号出现但当时持同向仓 / 空仓、或当根已先触发止盈 / 强平的都不计。止损后不在同一收盘价强制开仓，下一根按 M4 的 EMA20/60 重新判断开仓方向。"
                  tone={active.breakout.reversals > 0 ? 'down' : undefined}
                />
                <RiskCard
                  label="止损轮合计盈亏"
                  value={fixedSigned(active.breakout.reversalPnl, 2)}
                  hint={`平均 ${fixedSigned(active.breakout.reversalAvgPnl, 2)} USDT / 轮`}
                  tip="所有突破止损平仓轮的净盈亏合计（含手续费与资金费）。止损轮多是被截断的浮亏持仓（空遇向上 / 多遇向下），合计盈亏为负是预期行为；后续盈亏由下一根按 M4 的 EMA20/60 重新判断方向后正常开仓的轮次承担。"
                  tone={active.breakout.reversalPnl < 0 ? 'down' : undefined}
                />
                <RiskCard
                  label="止损轮盈利占比"
                  value={`${fixed(
                    active.breakout.reversals
                      ? (active.breakout.reversalWins / active.breakout.reversals) * 100
                      : 0,
                    1,
                  )}%`}
                  hint={`${active.breakout.reversalWins} / ${active.breakout.reversals} 轮平仓时仍盈利`}
                  tip="突破止损平仓时尚未亏损的轮数占比；占比越低说明止损截断的浮亏越多——这正是「突破止损」的本意，但要结合下一根按 M4 的 EMA20/60 重新开仓后的止盈表现一起看。"
                />
                <RiskCard
                  label="历史向上突破口径命中"
                  value={
                    active.breakout.mode === 'C6' ? '56.8%' : '54.5%'
                  }
                  hint={`n=${
                    active.breakout.mode === 'C6' ? 111 : 165
                  } · 8 根内 MFE ≥0.5% · 胜率 ${
                    active.breakout.mode === 'C6' ? '63.1%' : '57.0%'
                  }`}
                  tip="2025-01-01 以来同类 15m 放量「向上」突破的独立回测口径（突破收盘入场、观察 8 根）：C6 命中 56.8%（CI 47.5–65.6）、+8 根胜率 63.1%、平均 MFE 0.83%、平均 Ret8 +0.19%；C2 命中 54.5%（CI 46.9–62.0）、胜率 57.0%、平均 MFE 0.81%。向下突破按同一套条件镜像、未单独做历史样本复盘；该口径与本页马丁持仓路径不同，仅作信号质量参考。"
                />
              </section>
              <p className="chart-hint muted">
                向上突破只对持空仓触发突破止损（持多同向不操作），向下突破只对持多仓触发突破止损（持空同向不操作），其他情况继续按 M4 规则执行。止损只平当前反向仓，不在同一收盘价强制开仓，下一根 15m 收盘严格按 M4 的 EMA20/60 重新判断开仓方向（EMA 未转向时可能继续原方向开仓）。
              </p>
            </section>
          ) : null}

          <StatusPanel
            status={activeResult.status}
            refreshing={backtest.isFetching}
            modeLabel={active.label}
            reverseReasonLabel={reversalLabel ?? undefined}
          />

          <section className="panel-block">
            <h3>
              当前持仓风险 ·{' '}
              {floating
                ? `${SIDE_LABEL[floating.side]} ${floating.layers} 层`
                : '空仓'}
            </h3>
            {floating ? (
              <section className="stats-grid">
                <RiskCard
                  label="持仓均价 / 首单价"
                  value={fixed(floating.entryPrice, 1)}
                  hint={`首单 ${fixed(floating.firstEntryPrice, 1)} · ${floating.layers} 层 / 加仓 ${floating.addCount} 次`}
                  tip="当前各层持仓的加权均价；首单价为第一层成交价。"
                />
                <RiskCard
                  label="当前强平价"
                  value={fixed(floating.liquidationPrice, 1)}
                  hint={`距强平 ${fixed(floating.liquidationBufferPct, 2)}%`}
                  tip={
                    isCross
                      ? '按当前持仓数量、账户钱包余额与已计资金费、全仓权益及维持保证金率 0.5% 推导；距强平 = 现价到强平价的距离占现价百分比。'
                      : '按当前持仓均价、10x 逐仓与维持保证金率 0.5% 推导；距强平 = 现价到强平价的距离占现价百分比。'
                  }
                  tone={floating.liquidationBufferPct <= 2 ? 'down' : undefined}
                />
                <RiskCard
                  label="当前保证金占用"
                  value={fixed(floating.marginUsed, 2)}
                  hint={`USDT · 峰值占本轮权益 ${fixed(floating.peakMarginRatioPct, 2)}%`}
                  tip={
                    isCross
                      ? '当前按各层名义 ÷ 杠杆计算的初始保证金峰值（全仓由整个账户权益担保，不代表最大可亏）；括号内为占本轮起始权益比例。'
                      : '当前逐仓保证金峰值；括号内为峰值保证金占本轮起始权益比例。'
                  }
                />
                <RiskCard
                  label="当前浮动盈亏"
                  value={fixedSigned(floating.pnl, 2)}
                  hint={`占本金 ${fixed((floating.pnl / data.params.principal) * 100, 2)}%`}
                  tip="按最新已收盘 15m 收盘价估值，已扣预估平仓手续费与已计资金费（开仓 / 加仓手续费已在发生时扣除）。"
                  tone={floating.pnl >= 0 ? 'up' : 'down'}
                />
                <RiskCard
                  label="本轮最大浮亏"
                  value={`−${fixed(floating.maxFloatingLoss, 2)}`}
                  hint={`占本轮权益 ${fixed(floating.maxFloatingLossPct, 2)}%`}
                  tip="本轮从首单到最新已收盘 K 线期间，相对本轮起始权益出现过的最大浮亏。"
                  tone={floating.maxFloatingLoss > 0 ? 'down' : undefined}
                />
                <RiskCard
                  label="止盈 / 止损价"
                  value={fixed(floating.takeProfitPrice, 1)}
                  hint={
                    floating.stopLossPrice !== null
                      ? `止损 ${fixed(floating.stopLossPrice, 1)}`
                      : '无硬止损，强平兜底'
                  }
                  tip="多头：均价 + 止盈比例 / − 止损比例；空头镜像。"
                />
              </section>
            ) : (
              <p className="chart-hint">当前空仓，等待下一根 15m 收盘重新开首单。</p>
            )}
          </section>

          <StatsCards
            result={activeResult}
            from={data.from}
            to={data.to}
            hideReversals
            countLabel="完成轮次"
            stopLossCount={
              active?.params.stopLossPct !== null
                ? risk.stopLosses
                : undefined
            }
            stopLossPct={active?.params.stopLossPct ?? null}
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
                markerColor={MARKER_COLOR[active.id] ?? '#f0a020'}
                equity={activeResult.equity}
                onLoadOlder={history.loadOlder}
                loadingOlder={history.loadingOlder}
                hasOlder={history.hasOlder}
                focusRequest={tradeFocus.focusRequest}
              />
            </div>
            <IndicatorBar config={config} onChange={onConfigChange} />
          </section>

          <section className="panel-block">
            <h3>按日盈亏净值走势 · {active.label}（已实现净值）</h3>
            <DailyEquityChart points={activeResult.equity} />
          </section>

          <section className="panel-block">
            <TradeSectionTitle
              label={active.label}
              count={trades.length}
              note={data.regimeNote}
              hint={`初始本金 100,000 USDT，${marginLabel} ${data.params.leverage}x、每轮保证金预算 ${data.params.marginBudget} USDT（满层名义 ${fixed(data.params.marginBudget * data.params.leverage, 0)} USDT）；每层开仓 / 加仓按该层名义 × ${fixed(data.params.feeRate * 100, 2)}% 收手续费，平仓按总数量 × 平仓价 × 同费率${active.params.reversalOnTrend ? '（趋势反转反手时平旧仓 + 同价开新仓分别收费）' : active.params.breakoutReversal ? '（突破止损时只收平空仓手续费，下一根按 M4 重新开仓时另收开仓费；持多同向不操作）' : ''}；所有方案按 8 小时结算点逐期计资金费（多头付正费率、空头收正费率），缺口按 0 未计并标注。平仓原因明确区分：止盈 / 硬止损 / 爆仓强平 / 趋势反转反手（EMA20/60 金叉死叉，M5 / M9 / M10 / M11）/ 突破止损（持空遇向上 / 持多遇向下突破，M6 C2 / M7 C6）；爆仓轮按强平价成交，${isCross ? '全仓下亏损由整个账户权益承担' : '损失约等于本轮保证金（另加手续费与资金费）'}。`}
            />
            <div className="martingale-exit-summary" aria-label="离场与反手汇总">
              <div className="martingale-exit-chip">
                <span>完成轮次</span>
                <b>{trades.length} 轮</b>
                <small>
                  {floating ? `另有 1 轮浮动持仓（${floating.layers} 层）` : '当前无浮动持仓'}
                </small>
              </div>
              <div className="martingale-exit-chip up">
                <span>止盈离场</span>
                <b>{exitStats.tp} 轮</b>
                <small>
                  占完成轮次{' '}
                  {fixed(
                    trades.length ? (exitStats.tp / trades.length) * 100 : 0,
                    1,
                  )}
                  %
                </small>
              </div>
              {exitStats.stop > 0 ? (
                <div className="martingale-exit-chip warn">
                  <span>硬止损</span>
                  <b>{exitStats.stop} 轮</b>
                  <small>
                    占完成轮次{' '}
                    {fixed(
                      (exitStats.stop / Math.max(1, trades.length)) * 100,
                      1,
                    )}
                    %
                  </small>
                </div>
              ) : null}
              <div
                className={`martingale-exit-chip ${exitStats.liquidation > 0 ? 'down' : ''}`}
              >
                <span>爆仓强平</span>
                <b>{exitStats.liquidation} 轮</b>
                <small>
                  占完成轮次{' '}
                  {fixed(
                    trades.length
                      ? (exitStats.liquidation / trades.length) * 100
                      : 0,
                    1,
                  )}
                  %
                </small>
              </div>
              {reversalLabel ? (
                <div className="martingale-exit-chip warn">
                  <span>{reversalLabel}</span>
                  <b>{exitStats.reverse} 次</b>
                  <small>
                    占总轮次{' '}
                    {fixed(
                      stats.count
                        ? (exitStats.reverse / stats.count) * 100
                        : 0,
                      1,
                    )}
                    % · {active.params.breakoutReversal ? '止损轮' : '反手轮'}合计盈亏{' '}
                    {fixedSigned(exitStats.reversePnl, 2)} USDT ·
                    盈利占比{' '}
                    {fixed(
                      exitStats.reverse
                        ? (exitStats.reverseWins / exitStats.reverse) * 100
                        : 0,
                      1,
                    )}
                    %
                  </small>
                </div>
              ) : null}
              {active.breakout ? (
                <div className="martingale-exit-chip">
                  <span>突破信号</span>
                  <b>{active.breakout.signals} 根</b>
                  <small>
                    {active.breakout.mode} 口径 · 向上 {active.breakout.upSignals} 根 / 向下 {active.breakout.downSignals} 根 · 仅反向持仓收盘止损，下一根按 M4 重判方向
                  </small>
                </div>
              ) : null}
            </div>
            {trades.length || floating ? (
              <MartingaleTradeTable
                trades={trades}
                floating={floating}
                lastBarTs={activeResult.status?.barTs ?? data.barTs ?? null}
                onTradeClick={tradeFocus.focusTrade}
                selectedTradeId={tradeFocus.selectedTradeId}
                reversalKind={
                  active.params.trendRegimeReversal
                    ? 'trendRegime'
                    : active.params.breakoutReversal
                      ? 'breakout'
                      : active.params.reversalOnTrend
                        ? 'trend'
                        : null
                }
                breakoutMode={active.params.breakoutMode ?? null}
              />
            ) : (
              <p className="empty-hint">该方案在全周期没有成交。</p>
            )}
            <p className="chart-hint">
              回测区间 {dayOf(data.from)} → {dayOf(data.to)}（{data.bars} 根 15m，连续单段）；平均开仓间隔{' '}
              {openInterval(data.from, data.to, stats.count).value}；拖动 / 滚轮查看全部{' '}
              {trades.length} 轮与未平仓。
            </p>
          </section>
        </>
      ) : null}

      <ul className="disclaimer disclaimer-list panel-block">
        <li>
          全周期单段回测（2025-01-01 起全部数据
          {days ? `，共 ${days} 天` : ''}连续，不做训练 / 验证切分）：交易所历史 15m 已收盘 K 线逐根回放，按当根收盘价开首单（M3 按 EMA20/60 判多空方向，M3L 与 M1 相同固定做多），用最高 / 最低价处理加仓、强平与止盈 / 止损。
        </li>
        <li>
          算法加仓口径按各方案自身规则执行：M1 / M2 / M4 / M5 / M6 / M7 / M8 / M9 / M10 / M11 / M12 / M13 / M14 / M15 相对持仓均价固定间距加仓（最多{' '}
          {layers} 层），M3 / M3L 按上一根 15m 的{' '}
          {data?.params.atrMultiple ?? atrMultiple}×ATR(14) 动态间距（页面可选 2 / 3 / 4 / 6 / 8 / 10×，最多{' '}
          {layers} 层；M3 多空双向、M3L 固定做多）；M5 在 EMA20/60 金叉 / 死叉的当根 15m 收盘立即按收盘价平旧仓并同价反向开新仓；M9 / M11 在 EMA 交叉反手基础上叠加标准 6 趋势确认（24h VWAP 偏离 ≥1.5% + OBV 20 新高/低 + ATR% 扩张 + 排除 V 反插针），未确认保持空仓；M9 / M11 将 VWAP 阈值放宽到 1.0%，M11 止盈续单不再重复趋势确认；M10 / M11 分别以 M5 / M9 为主策略，仅在每轮开首单（含止盈续单与反手后重新开仓）时按 BOLL 带宽分位选择本轮倍率（趋势市 1.5x 软马丁 / 震荡市沿用 2x 二叉马丁），BOLL 不参与方向判断；M6 / M7 在双向放量突破（向上突破：收阳 + 突破前 20/50 根高点 + KDJ K&lt;80；向下突破：收阴 + 跌破前 20/50 根低点 + KDJ K&gt;20；C2 另需量比 ≥4× + ATR% 扩张，C6 需量比 ≥6×）的当根 15m 收盘确认时，向上突破只对持空仓、向下突破只对持多仓立即按收盘价平旧仓止损（只收平仓费），不在同一收盘价强制开仓，下一根 15m 收盘严格按 M4 的 EMA20/60 重新判断开仓方向与时机；持同向仓继续原策略；M8 持仓期间按所选三档趋势市口径（早识别标准 8b / 最高正确率标准 6 / 两段式 8b+6/7d）判断方向，同向不操作、方向相反时当根 15m 收盘立即按收盘价平旧轮并立即同价按趋势方向反手开新一轮（平仓与开仓分别收手续费），空仓不追信号；止损与亏损截断按原价计费、不计滑点；图表上 hover 到开仓点展开的订单阶梯按当前所选层数（{layers}{' '}
          层）与该方案实际间距动态生成：已成交层为回测实际成交价，未触发层为按当前持仓均价 / 首单价 / ATR 推算的规划点位。
        </li>
        <li>
          固定本金 100,000 USDT，{marginLabel} {data?.params.leverage ?? 10}x，每轮保证金预算{' '}
          {data?.params.marginBudget ?? marginBudget} USDT（页面可选 1 万 / 2 万 U，满层名义上限{' '}
          {fixed((data?.params.marginBudget ?? marginBudget) * (data?.params.leverage ?? 10), 0)}{' '}
          USDT）；{isCross ? '全仓模式下账户全部权益共同担保，下单规模仍按上述预算分配；' : ''}加仓倍数（2x / 1.5x）、方向过滤、止盈 / 止损按各方案参数执行；一轮结束才开下一轮，前 60 根 15m 仅预热。
        </li>
        <li>
          保证金占用、强平价、最大浮亏、爆仓风险均按{marginLabel}模型逐根建模并如实展示；强平价按维持保证金率
          0.5% 简化推导，{isCross ? '全仓强平价按账户整体权益实时重算，' : ''}未模拟滑点、插针、维持保证金阶梯、强平手续费、ADL
          与保险基金，真实强平可能更早、成交价更差。
        </li>
        <li>
          每层开仓 / 加仓按该层名义 × 0.05% 收手续费，平仓按总数量 × 平仓价 × 0.05%；所有方案按
          8 小时结算点对当前持仓逐期计资金费（多头付正费率、空头收正费率），费率历史从 2025-01-01
          起（OKX 近期 + Binance 补齐早期），仍覆盖不到的结算点不编造费率、按 0 未计并逐笔标注。
        </li>
        <li>
          风险指标是历史路径统计，不代表未来最大损失：高胜率与高盈亏比可能来自少数样本，马丁格尔类策略存在尾部爆仓与连续止损风险。
        </li>
        {data ? <li>{data.overfitNote}</li> : null}
        <li>结果仅用于评估规则与风险口径，不构成任何投资建议。</li>
      </ul>
      {scanOpen ? (
        <MartingaleScanModal
          schemeId={schemeId}
          schemeLabel={active?.label ?? schemeId}
          marginMode={marginMode}
          m8Rule={m8Rule}
          atrMultiple={atrMultiple}
          marginBudget={marginBudget}
          onClose={() => setScanOpen(false)}
        />
      ) : null}
    </div>
  );
}
