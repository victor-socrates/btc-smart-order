import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  BarChart3,
  BookOpen,
  Check,
  Layers,
  MoreHorizontal,
  SlidersHorizontal,
  TrendingUp,
} from 'lucide-react';
import { Tooltip } from '@/components/Tooltip';
import type { IndicatorConfig } from '@/features/market/lib/indicators';
import {
  getDocKeyForTechId,
  type IndicatorDocKey,
} from '@/features/market/lib/indicatorDocs';
import { TECH_DOCS, TECH_TIMINGS, techTimingSection, type TechId } from '@/features/signals/techInfo';
import { IndicatorDocDialog } from './IndicatorDocDialog';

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

/**
 * 按类别分组，同一指标只出现在一个组里。
 * 分组标题、归属与先后顺序和「指标文档」侧栏（docs/技术指标）保持一致。
 */
const GROUPS: BarGroup[] = [
  {
    title: '趋势类',
    icon: TrendingUp,
    items: [
      { key: 'ma', label: 'MA', kind: 'main' },
      { key: 'ema', label: 'EMA', kind: 'main' },
      { key: 'macd', label: 'MACD', kind: 'sub' },
      { key: 'adx', label: 'ADX', kind: 'sub' },
      { key: 'ichimoku', label: '一目均衡表', kind: 'main' },
      { key: 'alligator', label: '鳄鱼线', kind: 'main' },
      { key: 'sar', label: 'SAR', kind: 'main' },
    ],
  },
  {
    title: '通道 / 波动',
    icon: Layers,
    items: [
      { key: 'boll', label: 'BOLL', kind: 'main' },
      { key: 'dc', label: 'DC', kind: 'main' },
      { key: 'kc', label: 'KC', kind: 'main' },
      { key: 'ene', label: 'ENE', kind: 'main' },
      { key: 'atr', label: 'ATR', kind: 'sub' },
    ],
  },
  {
    title: '摆动 / 动量',
    icon: Activity,
    items: [
      { key: 'kdj', label: 'KDJ', kind: 'sub' },
      { key: 'rsi', label: 'RSI', kind: 'sub' },
      { key: 'cci', label: 'CCI', kind: 'sub' },
      { key: 'td', label: 'TD', kind: 'sub' },
    ],
  },
  {
    title: '量能类',
    icon: BarChart3,
    items: [
      { key: 'vpvr', label: 'VPVR', kind: 'main' },
      { key: 'volume', label: 'VOLUME', kind: 'sub' },
      { key: 'mavol', label: 'MAVOL', kind: 'sub' },
    ],
  },
];

/** 趋势类里这三项收进「⋯」更多菜单，避免工具栏过长 */
const MORE_KEYS: ItemKey[] = ['ichimoku', 'alligator', 'sar'];
const MORE_ITEMS = GROUPS.flatMap((group) => group.items).filter((item) =>
  MORE_KEYS.includes(item.key),
);

interface MoreMenuPosition {
  left: number;
  top?: number;
  bottom?: number;
}

/** 指标栏里能对应到技术项文档的 key，用于复用同一份计算方法与当前参数说明 */
const DOC_ID: Partial<Record<ItemKey, TechId>> = {
  ma: 'ma',
  ema: 'ema',
  boll: 'boll',
  dc: 'dc',
  kc: 'kc',
  ene: 'ene',
  sar: 'sar',
  ichimoku: 'ichimoku',
  alligator: 'alligator',
  macd: 'macd',
  kdj: 'kdj',
  rsi: 'rsi',
  cci: 'cci',
  adx: 'adx',
  atr: 'atr',
  vpvr: 'vpvr',
  volume: 'volume',
  mavol: 'mavol',
  td: 'td',
};

/**
 * 盘面底部的指标栏：按类别分组，点一下即开/关对应指标。
 * 分类口径与「指标文档」侧栏一致：趋势类、通道 / 波动、摆动 / 动量、量能类；
 * 趋势类里的一目均衡表 / 鳄鱼线 / SAR 收进「⋯」更多菜单，点击后浮窗勾选开关；
 * 主图（MA / EMA / 一目均衡表 / 鳄鱼线 / SAR / BOLL / DC / KC / ENE / VPVR）可以同时叠多个，
 * 副图（MACD / ADX / ATR / KDJ / RSI / CCI / TD / VOLUME / MAVOL）各占一块独立副图，
 * 每个指标标签下方附带时间属性（偏领先 / 居中 / 滞后 / 最滞后 / 实时）。
 */
export function IndicatorBar({ config, onChange }: Props) {
  const [docKey, setDocKey] = useState<IndicatorDocKey | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [morePos, setMorePos] = useState<MoreMenuPosition | null>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  const toggle = (key: keyof IndicatorConfig) => {
    onChange({
      ...config,
      [key]: { ...config[key], enabled: !config[key].enabled },
    });
  };

  /** 工具栏「指标文档」入口：默认从第一篇（MA / EMA）开始浏览全部图文文档 */
  const openDocLibrary = () => setDocKey('ma-ema');

  const openMoreMenu = () => {
    const button = moreButtonRef.current;
    if (!button) return;
    if (moreOpen) {
      setMoreOpen(false);
      return;
    }
    const rect = button.getBoundingClientRect();
    const menuWidth = 212;
    const left = Math.min(
      Math.max(12, rect.right - menuWidth),
      Math.max(12, window.innerWidth - menuWidth - 12),
    );
    // 工具栏贴在底部，优先向上弹出；上方空间不足时改为向下
    const showAbove = rect.top > 190;
    setMorePos(
      showAbove
        ? { left, bottom: window.innerHeight - rect.top + 8 }
        : { left, top: rect.bottom + 8 },
    );
    setMoreOpen(true);
  };

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (moreButtonRef.current?.contains(target)) return;
      if (moreMenuRef.current?.contains(target)) return;
      setMoreOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreOpen(false);
    };
    const onViewportChange = () => setMoreOpen(false);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [moreOpen]);

  const anyMoreActive = MORE_ITEMS.some((item) => config[item.key].enabled);

  return (
    <>
      <div className="indicator-bar" role="toolbar" aria-label="指标">
      <span className="indicator-bar-label">
        <SlidersHorizontal className="ui-icon" size={12} />
        指标
      </span>
      <button
        type="button"
        className="indicator-doc-library"
        aria-label="打开全部指标图文文档"
        onClick={openDocLibrary}
      >
        <BookOpen className="ui-icon" size={11} />
        指标文档
      </button>
      {GROUPS.map((group) => {
        const GroupIcon = group.icon;
        const visibleItems = group.items.filter(
          (item) => !MORE_KEYS.includes(item.key),
        );
        const hasMore = group.items.some((item) => MORE_KEYS.includes(item.key));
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
          {visibleItems.map((item) => {
            const kindLabel = item.kind === 'main' ? '主图叠加' : '副图';
            const key = item.key;
            const active = config[key].enabled;
            const docId = DOC_ID[item.key];
            const doc = docId ? TECH_DOCS[docId] : null;
            const timing = docId ? TECH_TIMINGS[docId] : undefined;
            const fullDocKey = docId ? getDocKeyForTechId(docId) : null;
            const tipFooter = (
              <span className="indicator-tip-foot">
                <span>{active ? '点击关闭该指标' : '点击开启该指标'}</span>
                {fullDocKey ? (
                  <button
                    type="button"
                    className="indicator-doc-link"
                    onClick={() => setDocKey(fullDocKey)}
                  >
                    <BookOpen className="ui-icon" size={11} />
                    图文文档
                  </button>
                ) : null}
              </span>
            );
            const tip = doc
              ? {
                  title: doc.name,
                  meta: kindLabel,
                  description: doc.role,
                  width: doc.detail ? 420 : undefined,
                  sections: [
                    { label: '计算方法', content: doc.formula },
                    ...(docId ? [techTimingSection(docId)] : []),
                    ...(doc.detail ?? []),
                    { label: '当前参数', content: doc.params(config) },
                  ],
                  footer: tipFooter,
                }
              : {
                  title: item.label,
                  meta: kindLabel,
                  footer: tipFooter,
                };
            return (
              <Tooltip key={item.key} {...tip}>
                <button
                  type="button"
                  className={`indicator-chip ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  onClick={() => toggle(key)}
                >
                  <span className="indicator-chip-label">{item.label}</span>
                  {timing ? (
                    <span className={`indicator-timing timing-${timing.tone}`}>
                      {timing.label}
                    </span>
                  ) : null}
                </button>
              </Tooltip>
            );
          })}
          {hasMore ? (
            <button
              ref={moreButtonRef}
              type="button"
              className={`indicator-more-btn${anyMoreActive ? ' active' : ''}${
                moreOpen ? ' open' : ''
              }`}
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              aria-label="更多趋势类指标：一目均衡表、鳄鱼线、SAR"
              title="更多趋势类指标"
              onClick={openMoreMenu}
            >
              <MoreHorizontal className="ui-icon" size={15} />
            </button>
          ) : null}
          </div>
        );
      })}
      </div>
      {moreOpen && morePos
        ? createPortal(
            <div
              ref={moreMenuRef}
              className="indicator-more-menu"
              role="menu"
              aria-label="更多趋势类指标"
              style={{
                left: morePos.left,
                top: morePos.top,
                bottom: morePos.bottom,
              }}
            >
              <div className="indicator-more-title">趋势类 · 更多指标</div>
              {MORE_ITEMS.map((item) => {
                const active = config[item.key].enabled;
                const docId = DOC_ID[item.key];
                const timing = docId ? TECH_TIMINGS[docId] : undefined;
                const fullDocKey = docId ? getDocKeyForTechId(docId) : null;
                return (
                  <div
                    key={item.key}
                    className={`indicator-more-row${active ? ' active' : ''}`}
                  >
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={active}
                      className="indicator-more-item"
                      onClick={() => toggle(item.key)}
                    >
                      <span className="indicator-more-check">
                        {active ? <Check className="ui-icon" size={12} /> : null}
                      </span>
                      <span className="indicator-more-label">
                        {item.label}
                      </span>
                      {timing ? (
                        <span
                          className={`indicator-timing timing-${timing.tone}`}
                        >
                          {timing.label}
                        </span>
                      ) : null}
                    </button>
                    {fullDocKey ? (
                      <button
                        type="button"
                        className="indicator-more-doc"
                        aria-label={`查看${item.label}图文文档`}
                        title="图文文档"
                        onClick={() => {
                          setMoreOpen(false);
                          setDocKey(fullDocKey);
                        }}
                      >
                        <BookOpen className="ui-icon" size={12} />
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>,
            document.body,
          )
        : null}
      {docKey ? (
        <IndicatorDocDialog
          docKey={docKey}
          onChange={setDocKey}
          onClose={() => setDocKey(null)}
        />
      ) : null}
    </>
  );
}
