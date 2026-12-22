import {
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

export interface TooltipSection {
  label: ReactNode;
  content: ReactNode;
}

export interface TooltipProps {
  /** 顶部标题行左侧标题 */
  title: ReactNode;
  /** 顶部标题行右侧参数 / 标签 */
  meta?: ReactNode;
  /** 标题下方的一句说明 */
  description?: ReactNode;
  /** 分段内容：标题 + 正文，对应原「技术项」卡片的计算方法 / 本策略用法 / 当前参数 */
  sections?: TooltipSection[];
  /** 不分段时的正文 */
  content?: ReactNode;
  footer?: ReactNode;
  /** 卡片宽度，默认 360 与技术项卡片一致；窄屏自动收敛不出界 */
  width?: number;
  /** 触发元素本身不可聚焦（th / td / div / span）时开启，让键盘 Tab 也能触发 */
  focusable?: boolean;
  className?: string;
  children: ReactNode;
}

interface TipLayout {
  left: number;
  top: number;
  maxHeight: number;
}

const MARGIN = 12;
const GAP = 8;
const HIDE_DELAY = 200;

/**
 * 全站共用 Tooltip：样式对齐站内「技术项」hover 卡片。
 * - 悬停与键盘 focus 都可触发；隐藏有延迟，可把指针移进卡片滚动查看
 * - 优先出现在触发元素下方，下方空间不足翻到上方，左右靠近边缘时对齐翻转，始终留在视口内
 * - 长内容限制最大高度并在卡片内部滚动，不遮挡触发元素所在行
 */
export function Tooltip({
  title,
  meta,
  description,
  sections,
  content,
  footer,
  width = 360,
  focusable = false,
  className,
  children,
}: TooltipProps) {
  const [open, setOpen] = useState(false);
  const [layout, setLayout] = useState<TipLayout | null>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef(0);
  const tooltipId = useId();

  const cancelHide = useCallback(() => {
    if (hideTimer.current) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = 0;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    cancelHide();
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = 0;
      setOpen(false);
    }, HIDE_DELAY);
  }, [cancelHide]);

  const show = useCallback(() => {
    cancelHide();
    setOpen(true);
  }, [cancelHide]);

  useEffect(() => () => cancelHide(), [cancelHide]);

  const reposition = useCallback(() => {
    const anchor = anchorRef.current;
    const card = cardRef.current;
    if (!anchor || !card) return;

    const rect = anchor.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cardWidth = card.offsetWidth;

    // 量自然高度：临时去掉 max-height，避免上次滚动裁剪影响翻转判断
    const previousMaxHeight = card.style.maxHeight;
    card.style.maxHeight = 'none';
    const naturalHeight = card.offsetHeight;
    card.style.maxHeight = previousMaxHeight;

    // 水平：默认左对齐触发元素，右侧放不下就翻成右对齐，最后夹在视口内
    let left = rect.left;
    if (left + cardWidth > vw - MARGIN) left = rect.right - cardWidth;
    left = Math.max(MARGIN, Math.min(left, vw - cardWidth - MARGIN));

    // 垂直：优先下方，下方空间不足且上方更宽裕时翻到上方，避开触发元素所在行
    const belowTop = rect.bottom + GAP;
    const aboveBottom = rect.top - GAP;
    const belowSpace = vh - MARGIN - belowTop;
    const aboveSpace = aboveBottom - MARGIN;
    let placement: 'bottom' | 'top' = 'bottom';
    if (naturalHeight > belowSpace && aboveSpace > belowSpace) placement = 'top';
    const space = placement === 'bottom' ? belowSpace : aboveSpace;
    const maxHeight = Math.max(80, Math.min(naturalHeight, space));
    const height = Math.min(naturalHeight, maxHeight);
    const top =
      placement === 'bottom' ? belowTop : Math.max(MARGIN, aboveBottom - height);

    setLayout((prev) =>
      prev &&
      Math.abs(prev.left - left) < 0.5 &&
      Math.abs(prev.top - top) < 0.5 &&
      Math.abs(prev.maxHeight - maxHeight) < 0.5
        ? prev
        : { left, top, maxHeight },
    );
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setLayout(null);
      return;
    }
    reposition();
  });

  useEffect(() => {
    if (!open) return;
    const onViewportChange = () => reposition();
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [open, reposition]);

  const handleAnchorBlur = (event: ReactFocusEvent<HTMLSpanElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && cardRef.current?.contains(next)) return;
    scheduleHide();
  };

  const handleCardBlur = (event: ReactFocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (
      next &&
      (cardRef.current?.contains(next) || anchorRef.current?.contains(next))
    ) {
      return;
    }
    scheduleHide();
  };

  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== 'Escape') return;
    cancelHide();
    setOpen(false);
  };

  // 给真正接收焦点的子元素补 aria-describedby，屏幕阅读器聚焦按钮/输入框时也能读到卡片
  const trigger =
    open && isValidElement(children)
      ? cloneElement(
          children as ReactElement<{ 'aria-describedby'?: string }>,
          { 'aria-describedby': tooltipId },
        )
      : children;

  const card = open
    ? createPortal(
        <div
          ref={cardRef}
          id={tooltipId}
          role="tooltip"
          className="tooltip-card"
          tabIndex={-1}
          style={{
            left: layout?.left ?? 0,
            top: layout?.top ?? 0,
            width: `min(${width}px, calc(100vw - ${MARGIN * 2}px))`,
            maxHeight: layout?.maxHeight,
            visibility: layout ? 'visible' : 'hidden',
          }}
          onMouseEnter={cancelHide}
          onMouseLeave={scheduleHide}
          onFocus={cancelHide}
          onBlur={handleCardBlur}
          onKeyDown={handleKeyDown}
        >
          <div className="tooltip-head">
            <b>{title}</b>
            {meta !== undefined && meta !== null && meta !== '' ? (
              <span className="tooltip-meta">{meta}</span>
            ) : null}
          </div>
          <div className="tooltip-scroll">
            {description ? <p className="tooltip-desc">{description}</p> : null}
            {sections?.map((section, index) => (
              <div className="tooltip-section" key={index}>
                <span>{section.label}</span>
                <div className="tooltip-section-body">{section.content}</div>
              </div>
            ))}
            {content ? <div className="tooltip-content">{content}</div> : null}
            {footer ? <span className="tooltip-foot">{footer}</span> : null}
          </div>
        </div>,
        document.body,
      )
    : null;

  return (
    <>
      <span
        ref={anchorRef}
        className={`tooltip-anchor${focusable ? ' focusable' : ''}${
          className ? ` ${className}` : ''
        }`}
        tabIndex={focusable ? 0 : undefined}
        aria-describedby={open && focusable ? tooltipId : undefined}
        onMouseEnter={show}
        onMouseLeave={scheduleHide}
        onFocus={show}
        onBlur={handleAnchorBlur}
        onKeyDown={handleKeyDown}
      >
        {trigger}
      </span>
      {card}
    </>
  );
}
