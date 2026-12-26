import type { TechId } from '@/features/signals/techInfo';

/**
 * 技术指标图文文档：直接读取仓库 docs/技术指标 下的 Markdown 与配图（SVG）。
 * - 正文用 ?raw 作为字符串引入，由 IndicatorDocDialog 渲染为图文说明；
 * - 配图用 ?url 交给 Vite 托管，文档里的 images/xxx.svg 按文件名映射成 URL；
 * - 同一份文档可对应多个技术项（如 MA / EMA 共用一篇）。
 */
export const INDICATOR_DOC_GROUPS = [
  '趋势类',
  '通道 / 波动',
  '摆动 / 动量',
  '量能类',
] as const;

export type IndicatorDocGroup = (typeof INDICATOR_DOC_GROUPS)[number];

export type IndicatorDocKey =
  | 'ma-ema'
  | 'macd'
  | 'adx'
  | 'ichimoku'
  | 'alligator'
  | 'sar'
  | 'boll'
  | 'dc'
  | 'kc'
  | 'ene'
  | 'atr'
  | 'kdj'
  | 'rsi'
  | 'cci'
  | 'td'
  | 'vpvr'
  | 'mavol'
  | 'vwap'
  | 'obv';

interface DocDefinition {
  key: IndicatorDocKey;
  /** docs/技术指标 下的文件名 */
  file: string;
  /** 弹窗与工具栏里展示的标题（含中文指标名） */
  title: string;
  group: IndicatorDocGroup;
  /** 对应 techInfo 里的技术项，用于时间属性与工具栏芯片映射 */
  techIds: TechId[];
}

const DOC_DEFINITIONS: DocDefinition[] = [
  {
    key: 'ma-ema',
    file: 'MA-EMA-趋势-价格-趋势方向与均线位置-滞后-高.md',
    title: 'MA / EMA · 移动平均线',
    group: '趋势类',
    techIds: ['ma', 'ema'],
  },
  {
    key: 'macd',
    file: 'MACD-趋势-价格-趋势动能的加速度-滞后-高.md',
    title: 'MACD · 指数平滑异同移动平均',
    group: '趋势类',
    techIds: ['macd'],
  },
  {
    key: 'adx',
    file: 'ADX-趋势-动量-趋势强度-滞后-高.md',
    title: 'ADX · 平均趋向指数',
    group: '趋势类',
    techIds: ['adx'],
  },
  {
    key: 'ichimoku',
    file: 'Ichimoku一目均衡表-趋势-中位价-多空结构与云层支撑压力-滞后-高.md',
    title: 'Ichimoku · 一目均衡表',
    group: '趋势类',
    techIds: ['ichimoku'],
  },
  {
    key: 'alligator',
    file: 'Alligator鳄鱼线-趋势-中位价-趋势张口与方向-滞后-中.md',
    title: 'Alligator · 鳄鱼线',
    group: '趋势类',
    techIds: ['alligator'],
  },
  {
    key: 'sar',
    file: 'SAR-趋势-价格-趋势方向与移动止损-居中.md',
    title: 'SAR · 抛物线转向',
    group: '趋势类',
    techIds: ['sar'],
  },
  {
    key: 'boll',
    file: 'BOLL-波动-价格-价格通道位置-滞后-中.md',
    title: 'BOLL · 布林带',
    group: '通道 / 波动',
    techIds: ['boll'],
  },
  {
    key: 'dc',
    file: 'DC-波动-价格-阶段新高新低与通道位置-实时.md',
    title: 'DC · 唐奇安通道',
    group: '通道 / 波动',
    techIds: ['dc'],
  },
  {
    key: 'kc',
    file: 'KC-波动-价格-波动通道位置-滞后-中.md',
    title: 'KC · 肯特纳通道',
    group: '通道 / 波动',
    techIds: ['kc'],
  },
  {
    key: 'ene',
    file: 'ENE-波动-价格-固定百分比通道位置-滞后-中.md',
    title: 'ENE · 轨道线',
    group: '通道 / 波动',
    techIds: ['ene'],
  },
  {
    key: 'atr',
    file: 'ATR-波动-波幅-波动幅度-实时.md',
    title: 'ATR · 平均真实波幅',
    group: '通道 / 波动',
    techIds: ['atr'],
  },
  {
    key: 'kdj',
    file: 'KDJ-摆动-价格-超买超卖与拐点-实时.md',
    title: 'KDJ · 随机指标',
    group: '摆动 / 动量',
    techIds: ['kdj'],
  },
  {
    key: 'rsi',
    file: 'RSI-摆动-涨跌幅-多空力量对比-实时.md',
    title: 'RSI · 相对强弱指标',
    group: '摆动 / 动量',
    techIds: ['rsi'],
  },
  {
    key: 'cci',
    file: 'CCI-摆动-典型价-偏离度与超买超卖-滞后-中.md',
    title: 'CCI · 顺势指标',
    group: '摆动 / 动量',
    techIds: ['cci'],
  },
  {
    key: 'td',
    file: 'TD德马克序列-摆动-收盘价-衰竭计数与反转窗口-滞后-中.md',
    title: 'TD · 德马克序列',
    group: '摆动 / 动量',
    techIds: ['td'],
  },
  {
    key: 'vpvr',
    file: 'VPVR分价成交量分布-量能-成交量-成交密集区与价值区支撑压力-滞后-高.md',
    title: 'VPVR · 分价成交量分布',
    group: '量能类',
    techIds: ['vpvr'],
  },
  {
    key: 'mavol',
    file: 'MAVOL-量能-成交量-均量与放量基准-滞后-低.md',
    title: 'MAVOL · 成交量均线',
    group: '量能类',
    techIds: ['mavol'],
  },
  {
    key: 'vwap',
    file: 'VWAP-量能-典型价与成交量-滚动均价与价格偏离-滞后-高.md',
    title: 'VWAP · 成交量加权平均价',
    group: '量能类',
    techIds: [],
  },
  {
    key: 'obv',
    file: 'OBV-量能-成交量与收盘价-累积量能与量价方向-实时.md',
    title: 'OBV · 能量潮',
    group: '量能类',
    techIds: ['obv'],
  },
];

const markdownModules = import.meta.glob<string>(
  '../../../../../../docs/技术指标/*.md',
  { eager: true, query: '?raw', import: 'default' },
);
const imageModules = import.meta.glob<string>(
  '../../../../../../docs/技术指标/images/*.svg',
  { eager: true, query: '?url', import: 'default' },
);

const basename = (path: string) => path.split('/').pop() ?? path;

const markdownByFile: Record<string, string> = {};
Object.entries(markdownModules).forEach(([path, raw]) => {
  markdownByFile[basename(path)] = raw;
});

const imageByFile: Record<string, string> = {};
Object.entries(imageModules).forEach(([path, url]) => {
  imageByFile[basename(path)] = url;
});

export interface IndicatorDoc extends DocDefinition {
  markdown: string;
  /** 文档内出现的配图数量（按 ![...] 统计） */
  imageCount: number;
}

const DOCS: Record<string, IndicatorDoc> = {};
const TECH_TO_DOC: Partial<Record<TechId, IndicatorDocKey>> = {};
const FILE_TO_DOC: Record<string, IndicatorDocKey> = {};

DOC_DEFINITIONS.forEach((definition) => {
  const markdown = markdownByFile[definition.file] ?? '';
  DOCS[definition.key] = {
    ...definition,
    markdown,
    imageCount: (markdown.match(/!\[[^\]]*\]\([^)]+\)/g) ?? []).length,
  };
  definition.techIds.forEach((techId) => {
    TECH_TO_DOC[techId] = definition.key;
  });
  FILE_TO_DOC[definition.file] = definition.key;
});

/** 按文档分组顺序返回全部指标文档 */
export function listIndicatorDocs(): IndicatorDoc[] {
  const ordered = INDICATOR_DOC_GROUPS.flatMap((group) =>
    DOC_DEFINITIONS.filter((definition) => definition.group === group).map(
      (definition) => definition.key,
    ),
  );
  return ordered.map((key) => DOCS[key]).filter(Boolean);
}

export function getIndicatorDoc(
  key: string | null | undefined,
): IndicatorDoc | null {
  if (!key) return null;
  return DOCS[key] ?? null;
}

/** 工具栏芯片（TechId）→ 完整图文文档 */
export function getDocKeyForTechId(
  techId: TechId | undefined,
): IndicatorDocKey | null {
  if (!techId) return null;
  return TECH_TO_DOC[techId] ?? null;
}

/** 文档内链（如 DC-波动-....md）→ 文档 key，用于在弹窗内跳转 */
export function resolveDocReference(target: string): IndicatorDocKey | null {
  let decoded = target;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    // 非法转义时按原串匹配
  }
  const file = basename(decoded.split('#')[0].split('?')[0]);
  return FILE_TO_DOC[file] ?? null;
}

/** 文档里的相对图片路径（images/xxx.svg）→ 打包后的资源 URL */
export function getIndicatorDocImage(source: string): string | undefined {
  let decoded = source;
  try {
    decoded = decodeURIComponent(source);
  } catch {
    // 非法转义时按原串匹配
  }
  return imageByFile[basename(decoded)];
}
