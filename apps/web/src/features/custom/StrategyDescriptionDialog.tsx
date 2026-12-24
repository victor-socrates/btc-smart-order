import { useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Info, X } from 'lucide-react';

export interface StrategyDescriptionItem {
  label?: string;
  text: string;
}

export interface StrategyDescriptionSection {
  title: string;
  items: StrategyDescriptionItem[];
}

interface Props {
  title: string;
  sections: StrategyDescriptionSection[];
  onClose: () => void;
}

/** 文档中的 **重点** 用主题色加粗，提示口径 / 参数变化点 */
function renderGuideEmphasis(text: string) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, index) =>
    part.startsWith('**') && part.endsWith('**') ? (
      <strong key={index} className="guide-emphasis">
        {part.slice(2, -2)}
      </strong>
    ) : (
      part
    ),
  );
}

/** 策略说明对话框：与指标说明共用遮罩、面板与关闭交互（点遮罩 / Esc / 关闭按钮），正文按列表分节展示 */
export function StrategyDescriptionDialog({ title, sections, onClose }: Props) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => {
      if (previous && typeof previous.focus === 'function') previous.focus();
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

  const handleBackdropClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onClose();
  };

  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const close = closeRef.current;
    if (!close) return;
    // 对话框内只有一个关闭按钮，Tab / Shift+Tab 都留在关闭按钮上
    event.preventDefault();
    close.focus();
  };

  return createPortal(
    <div className="guide-backdrop" onClick={handleBackdropClick}>
      <div
        ref={panelRef}
        className="guide-panel strategy-desc-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={handlePanelKeyDown}
      >
        <header className="guide-head">
          <div className="guide-head-text">
            <h2 id={titleId}>
              <Info className="ui-icon" size={16} />
              策略说明 · {title}
            </h2>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="guide-close"
            onClick={onClose}
            aria-label="关闭策略说明"
          >
            <X className="ui-icon" size={13} />
            关闭
          </button>
        </header>
        <div className="guide-body strategy-desc-dialog-body">
          {sections.map((section) => (
            <section key={section.title} className="strategy-desc-section">
              <h3>{section.title}</h3>
              <ul className="strategy-desc-list">
                {section.items.map((item, index) => (
                  <li key={`${section.title}-${index}`}>
                    {item.label ? (
                      <strong className="strategy-desc-label">{item.label}</strong>
                    ) : null}
                    <span>{renderGuideEmphasis(item.text)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <footer className="guide-foot">Esc 或点击遮罩关闭</footer>
      </div>
    </div>,
    document.body,
  );
}
