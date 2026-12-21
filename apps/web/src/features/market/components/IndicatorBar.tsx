import type { IndicatorConfig } from '@/features/market/lib/indicators';

interface Props {
  config: IndicatorConfig;
  onChange: (config: IndicatorConfig) => void;
}

type ItemKey = keyof IndicatorConfig | 'mainForce';

interface BarItem {
  key: ItemKey;
  label: string;
  /** 主图叠加还是副图（只用于提示文案） */
  kind: 'main' | 'sub';
  /** 缺数据源时置灰，并说明需要接什么 */
  unavailable?: string;
}

interface BarGroup {
  title: string;
  items: BarItem[];
}

/** 按类别分组，同一指标只出现在一个组里 */
const GROUPS: BarGroup[] = [
  {
    title: '趋势',
    items: [
      { key: 'ma', label: 'MA', kind: 'main' },
      { key: 'ema', label: 'EMA', kind: 'main' },
      { key: 'boll', label: 'BOLL', kind: 'main' },
    ],
  },
  {
    title: '动量/震荡',
    items: [
      { key: 'macd', label: 'MACD', kind: 'sub' },
      { key: 'kdj', label: 'KDJ', kind: 'sub' },
      { key: 'rsi', label: 'RSI', kind: 'sub' },
    ],
  },
  {
    title: '量能',
    items: [
      { key: 'volume', label: 'VOLUME', kind: 'sub' },
      { key: 'mavol', label: 'MAVOL', kind: 'sub' },
    ],
  },
  {
    title: '其他',
    items: [
      { key: 'td', label: 'TD', kind: 'sub' },
      {
        key: 'mainForce',
        label: '主力',
        kind: 'sub',
        unavailable: '缺少大单/主力资金数据源，暂未接入（不拿 K 线量能做代理）',
      },
    ],
  },
];

/**
 * 盘面底部的指标栏：按类别分组，点一下即开/关对应指标。
 * 主图（MA / EMA / BOLL）可以同时叠多个，副图（MACD / KDJ / RSI / VOLUME / MAVOL / TD）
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
      <span className="indicator-bar-label">指标</span>
      {GROUPS.map((group) => (
        <div className="indicator-group" key={group.title}>
          <span className="indicator-group-title">{group.title}</span>
          {group.items.map((item) => {
            if (item.unavailable) {
              return (
                <button
                  key={item.key}
                  type="button"
                  className="indicator-chip disabled"
                  disabled
                  title={item.unavailable}
                >
                  {item.label}
                </button>
              );
            }

            const key = item.key as keyof IndicatorConfig;
            const active = config[key].enabled;
            return (
              <button
                key={item.key}
                type="button"
                className={`indicator-chip ${active ? 'active' : ''}`}
                aria-pressed={active}
                title={
                  item.kind === 'main'
                    ? `${item.label} · 主图叠加`
                    : `${item.label} · 副图`
                }
                onClick={() => toggle(key)}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
