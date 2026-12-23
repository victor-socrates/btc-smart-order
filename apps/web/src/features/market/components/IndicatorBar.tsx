import { Activity, BarChart3, SlidersHorizontal, TrendingUp } from 'lucide-react';
import { Tooltip } from '@/components/Tooltip';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import { TECH_DOCS, type TechId } from '@/features/signals/techInfo';

interface Props {
  config: IndicatorConfig;
  onChange: (config: IndicatorConfig) => void;
}

type ItemKey = keyof IndicatorConfig;

interface BarItem {
  key: ItemKey;
  label: string;
  /** 主图叠加还是副图（只用于提示文案） */
  kind: 'main' | 'sub';
}

interface BarGroup {
  /** 省略标题时该组只展示指标按钮 */
  title?: string;
  icon?: typeof TrendingUp;
  items: BarItem[];
}

/** 按类别分组，同一指标只出现在一个组里 */
const GROUPS: BarGroup[] = [
  {
    title: '趋势',
    icon: TrendingUp,
    items: [
      { key: 'ma', label: 'MA', kind: 'main' },
      { key: 'ema', label: 'EMA', kind: 'main' },
      { key: 'boll', label: 'BOLL', kind: 'main' },
      { key: 'adx', label: 'ADX', kind: 'sub' },
    ],
  },
  {
    title: '动量/震荡',
    icon: Activity,
    items: [
      { key: 'macd', label: 'MACD', kind: 'sub' },
      { key: 'kdj', label: 'KDJ', kind: 'sub' },
      { key: 'rsi', label: 'RSI', kind: 'sub' },
    ],
  },
  {
    title: '量能',
    icon: BarChart3,
    items: [
      { key: 'volume', label: 'VOLUME', kind: 'sub' },
      { key: 'mavol', label: 'MAVOL', kind: 'sub' },
    ],
  },
  {
    items: [{ key: 'td', label: 'TD', kind: 'sub' }],
  },
];

/** 指标栏里能对应到技术项文档的 key，用于复用同一份计算方法与当前参数说明 */
const DOC_ID: Partial<Record<ItemKey, TechId>> = {
  ma: 'ma',
  ema: 'ema',
  boll: 'boll',
  macd: 'macd',
  kdj: 'kdj',
  rsi: 'rsi',
  adx: 'adx',
  volume: 'volume',
  td: 'td',
};

/**
 * 盘面底部的指标栏：按类别分组，点一下即开/关对应指标。
 * 主图（MA / EMA / BOLL）可以同时叠多个，副图（MACD / KDJ / RSI / ADX / VOLUME / MAVOL / TD）
 * 各占一块独立副图，两组的选中状态互不影响。
 */
export function IndicatorBar({ config, onChange }: Props) {
  const toggle = (key: keyof IndicatorConfig) => {
    onChange({
      ...config,
      [key]: { ...config[key], enabled: !config[key].enabled },
    });
  };

  return (
    <div className="indicator-bar" role="toolbar" aria-label="指标">
      <span className="indicator-bar-label">
        <SlidersHorizontal className="ui-icon" size={12} />
        指标
      </span>
      {GROUPS.map((group) => {
        const GroupIcon = group.icon;
        return (
          <div
            className="indicator-group"
            key={group.title ?? group.items[0].key}
          >
            {group.title && GroupIcon && (
              <span className="indicator-group-title">
                <GroupIcon className="ui-icon" size={11} />
                {group.title}
              </span>
            )}
          {group.items.map((item) => {
            const kindLabel = item.kind === 'main' ? '主图叠加' : '副图';
            const key = item.key;
            const active = config[key].enabled;
            const docId = DOC_ID[item.key];
            const doc = docId ? TECH_DOCS[docId] : null;
            const tip = doc
              ? {
                  title: doc.name,
                  meta: kindLabel,
                  description: doc.role,
                  width: doc.detail ? 420 : undefined,
                  sections: [
                    { label: '计算方法', content: doc.formula },
                    ...(doc.detail ?? []),
                    { label: '当前参数', content: doc.params(config) },
                  ],
                  footer: active ? '点击关闭该指标' : '点击开启该指标',
                }
              : {
                  title: 'MAVOL · 成交量均线',
                  meta: kindLabel,
                  description: '成交量均线，叠加在成交量副图上。',
                  sections: [
                    {
                      label: '当前参数',
                      content: `MAVOL(${config.mavol.periods.join(', ')})`,
                    },
                  ],
                  footer: active ? '点击关闭该指标' : '点击开启该指标',
                };
            return (
              <Tooltip key={item.key} {...tip}>
                <button
                  type="button"
                  className={`indicator-chip ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  onClick={() => toggle(key)}
                >
                  {item.label}
                </button>
              </Tooltip>
            );
          })}
          </div>
        );
      })}
    </div>
  );
}
