import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, ChevronDown, Info, X } from 'lucide-react';
import {
  REGIME_BADGE,
  type GuideStage,
  type StrategyGuide,
} from './guideDocs';

interface Props {
  guide: StrategyGuide;
  onClose: () => void;
}

const STAGE_CLASS: Record<GuideStage, string> = {
  过滤: 'filter',
  开仓: 'open',
  平仓: 'close',
  图表: 'chart',
};

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * 指标说明弹窗：
 * - 手风琴单展开：默认展开第一项，再次点击已展开项收起，点击其他项切换
 * - 点遮罩或按 Esc 关闭，Tab 焦点锁在弹窗内，关闭后焦点回到触发按钮
 * - 弹窗主体内部滚动，深色 / 浅色都走主题变量
 */
export function IndicatorGuideDialog({ guide, onClose }: Props) {
  const titleId = useId();
  const baseId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [expandedId, setExpandedId] = useState<string | null>(
    guide.entries[0]?.id ?? null,
  );

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => {
      if (previous && typeof previous.focus === 'function') {
        previous.focus();
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const panel = panelRef.current;
    if (!panel) return;
    const focusable = Array.from(
      panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    ).filter((node) => node.offsetParent !== null);
    if (!focusable.length) {
      event.preventDefault();
      panel.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !panel.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !panel.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  const handleBackdropClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onClose();
  };

  const toggle = (id: string) => {
    setExpandedId((current) => (current === id ? null : id));
  };

  return createPortal(
    <div className="guide-backdrop" onClick={handleBackdropClick}>
      <div
        ref={panelRef}
        className="guide-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={handlePanelKeyDown}
      >
        <header className="guide-head">
          <div className="guide-head-text">
            <h2 id={titleId}>
              <BookOpen className="ui-icon" size={16} />
              指标说明 · {guide.title}
            </h2>
            <p className="guide-summary">{guide.summary}</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="guide-close"
            onClick={onClose}
            aria-label="关闭指标说明"
          >
            <X className="ui-icon" size={13} />
            关闭
          </button>
        </header>

        <div className="guide-body">
          {guide.entries.map((item, index) => {
            const open = expandedId === item.id;
            const triggerId = `${baseId}-trigger-${item.id}`;
            const regionId = `${baseId}-panel-${item.id}`;
            return (
              <section
                key={item.id}
                className={`guide-item ${open ? 'open' : ''}`}
              >
                <h3 className="guide-item-heading">
                  <button
                    type="button"
                    id={triggerId}
                    className="guide-trigger"
                    aria-expanded={open}
                    aria-controls={regionId}
                    onClick={() => toggle(item.id)}
                  >
                    <span className="guide-index">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span className="guide-name">{item.name}</span>
                    <span className={`guide-regime ${item.regime}`}>
                      {REGIME_BADGE[item.regime]}
                    </span>
                    <span
                      className={`guide-chevron ${open ? 'open' : ''}`}
                      aria-hidden="true"
                    >
                      <ChevronDown className="ui-icon" size={14} />
                    </span>
                  </button>
                </h3>
                {open ? (
                  <div
                    id={regionId}
                    role="region"
                    aria-labelledby={triggerId}
                    className="guide-item-body"
                  >
                    <p className="guide-regime-note">
                      <Info className="ui-icon" size={13} />
                      <span>适用市况：{item.regimeNote}</span>
                    </p>
                    <dl className="guide-sections">
                      <div className="guide-section">
                        <dt>是什么</dt>
                        <dd>{item.what}</dd>
                      </div>
                      <div className="guide-section">
                        <dt>怎么算</dt>
                        <dd>{item.formula}</dd>
                      </div>
                      <div className="guide-section">
                        <dt>怎么读</dt>
                        <dd>{item.read}</dd>
                      </div>
                      <div className="guide-section">
                        <dt>在本策略里用在哪一步</dt>
                        <dd>
                          <ul className="guide-steps">
                            {item.steps.map((step, stepIndex) => (
                              <li key={stepIndex}>
                                <span
                                  className={`guide-step-tag stage-${STAGE_CLASS[step.stage]}`}
                                >
                                  {step.stage}
                                </span>
                                <span className="guide-step-text">
                                  {step.text}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </dd>
                      </div>
                      <div className="guide-section">
                        <dt>当前参数</dt>
                        <dd className="guide-params">{item.params}</dd>
                      </div>
                      <div className="guide-section">
                        <dt>容易踩的坑</dt>
                        <dd>
                          <ul className="guide-pitfalls">
                            {item.pitfalls.map((pitfall, pitfallIndex) => (
                              <li key={pitfallIndex}>{pitfall}</li>
                            ))}
                          </ul>
                        </dd>
                      </div>
                    </dl>
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>

        <footer className="guide-foot">
          共 {guide.entries.length} 项指标 · 点击标题展开 / 收起 · Esc 或点击遮罩关闭
        </footer>
      </div>
    </div>,
    document.body,
  );
}
