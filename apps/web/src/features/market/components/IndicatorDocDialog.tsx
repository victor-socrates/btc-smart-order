import {
  useEffect,
  useId,
  useMemo,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, X } from 'lucide-react';
import {
  INDICATOR_DOC_GROUPS,
  getIndicatorDoc,
  getIndicatorDocImage,
  listIndicatorDocs,
  resolveDocReference,
  type IndicatorDocKey,
} from '@/features/market/lib/indicatorDocs';
import { TECH_TIMINGS } from '@/features/signals/techInfo';

interface Props {
  docKey: IndicatorDocKey;
  onChange: (key: IndicatorDocKey) => void;
  onClose: () => void;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const INLINE_PATTERN = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;

type Navigate = (key: IndicatorDocKey) => void;

function renderInline(text: string, onNavigate: Navigate): ReactNode[] {
  return text.split(INLINE_PATTERN).map((part, index) => {
    if (!part) return null;
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={index}>{part.slice(1, -1)}</code>;
    }
    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link) {
      const [, label, target] = link;
      if (target.endsWith('.md')) {
        const key = resolveDocReference(target);
        if (key) {
          return (
            <button
              key={index}
              type="button"
              className="indicator-doc-inline-link"
              onClick={() => onNavigate(key)}
            >
              {label}
            </button>
          );
        }
        return <span key={index}>{label}</span>;
      }
      return (
        <a key={index} href={target} target="_blank" rel="noreferrer">
          {label}
        </a>
      );
    }
    return <span key={index}>{part}</span>;
  });
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

/** 仅覆盖 docs/技术指标 用到的 Markdown 语法：标题 / 引用 / 列表 / 表格 / 代码块 / 图片 / 内链 */
function renderMarkdown(markdown: string, onNavigate: Navigate): ReactNode[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const nodes: ReactNode[] = [];
  let index = 0;
  let key = 0;
  let skippedTitle = false;

  const isBlockStart = (lineIndex: number): boolean => {
    const raw = lines[lineIndex];
    if (!raw || !raw.trim()) return true;
    const text = raw.trim();
    return (
      /^(#{1,3} |```|>|---$|!\[|\s*[-*] |\s*\d+\. )/.test(text) ||
      (text.startsWith('|') && Boolean(lines[lineIndex + 1]?.trim().startsWith('|'))) ||
      /^\*[^*].*\*$/.test(text)
    );
  };

  while (index < lines.length) {
    const raw = lines[index];
    const text = raw.trim();

    if (!text) {
      index += 1;
      continue;
    }

    if (text.startsWith('```')) {
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith('```')) {
        code.push(lines[index]);
        index += 1;
      }
      index += 1;
      nodes.push(
        <pre className="indicator-doc-code" key={key++}>
          <code>{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    if (text.startsWith('### ')) {
      nodes.push(<h3 key={key++}>{renderInline(text.slice(4), onNavigate)}</h3>);
      index += 1;
      continue;
    }

    if (text.startsWith('## ')) {
      nodes.push(<h2 key={key++}>{renderInline(text.slice(3), onNavigate)}</h2>);
      index += 1;
      continue;
    }

    if (text.startsWith('# ')) {
      // 一级标题与弹窗标题重复，跳过第一篇
      if (!skippedTitle) {
        skippedTitle = true;
      } else {
        nodes.push(<h1 key={key++}>{renderInline(text.slice(2), onNavigate)}</h1>);
      }
      index += 1;
      continue;
    }

    if (text === '---') {
      nodes.push(<hr key={key++} />);
      index += 1;
      continue;
    }

    if (text.startsWith('>')) {
      const quote: string[] = [];
      while (index < lines.length && lines[index].trim().startsWith('>')) {
        quote.push(lines[index].trim().replace(/^>\s?/, ''));
        index += 1;
      }
      nodes.push(
        <blockquote className="indicator-doc-quote" key={key++}>
          {quote.map((line, quoteIndex) =>
            line ? (
              <p key={quoteIndex}>{renderInline(line, onNavigate)}</p>
            ) : null,
          )}
        </blockquote>,
      );
      continue;
    }

    if (
      text.startsWith('|') &&
      index + 1 < lines.length &&
      /^\|[\s:|-]+\|$/.test(lines[index + 1].trim())
    ) {
      const header = parseTableRow(lines[index]);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index].trim().startsWith('|')) {
        rows.push(parseTableRow(lines[index]));
        index += 1;
      }
      nodes.push(
        <div className="indicator-doc-table-wrap" key={key++}>
          <table className="indicator-doc-table">
            <thead>
              <tr>
                {header.map((cell, cellIndex) => (
                  <th key={cellIndex}>{renderInline(cell, onNavigate)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex}>{renderInline(cell, onNavigate)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const imageMatch = text.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imageMatch) {
      const [, alt, source] = imageMatch;
      const url = getIndicatorDocImage(source);
      nodes.push(
        <figure className="indicator-doc-figure" key={key++}>
          {url ? (
            <img src={url} alt={alt || '指标配图'} loading="lazy" />
          ) : (
            <div className="indicator-doc-image-missing">{alt || source}</div>
          )}
        </figure>,
      );
      index += 1;
      continue;
    }

    if (/^[-*]\s+/.test(text)) {
      const items: string[] = [];
      while (index < lines.length && /^[-*]\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^[-*]\s+/, ''));
        index += 1;
      }
      nodes.push(
        <ul className="indicator-doc-list" key={key++}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item, onNavigate)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(text)) {
      const items: string[] = [];
      while (index < lines.length && /^\d+\.\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^\d+\.\s+/, ''));
        index += 1;
      }
      nodes.push(
        <ol className="indicator-doc-list" key={key++}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item, onNavigate)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    if (/^\*[^*].*\*$/.test(text)) {
      nodes.push(
        <p className="indicator-doc-caption" key={key++}>
          {renderInline(text.slice(1, -1), onNavigate)}
        </p>,
      );
      index += 1;
      continue;
    }

    const paragraph: string[] = [text];
    index += 1;
    while (index < lines.length && !isBlockStart(index)) {
      paragraph.push(lines[index].trim());
      index += 1;
    }
    nodes.push(
      <p className="indicator-doc-p" key={key++}>
        {paragraph.map((line, lineIndex) => (
          <span key={lineIndex}>{renderInline(line, onNavigate)}</span>
        ))}
      </p>,
    );
  }

  return nodes;
}

/**
 * 指标图文文档弹窗：从 K 线工具栏的指标芯片或「指标文档」按钮打开，
 * 左侧目录按类别列出全部文档，右侧渲染 docs/技术指标 的 Markdown 正文与 SVG 配图。
 */
export function IndicatorDocDialog({ docKey, onChange, onClose }: Props) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const docs = useMemo(() => listIndicatorDocs(), []);
  const doc = getIndicatorDoc(docKey) ?? docs[0];

  const grouped = useMemo(
    () =>
      INDICATOR_DOC_GROUPS.map((group) => ({
        group,
        docs: docs.filter((item) => item.group === group),
      })).filter((item) => item.docs.length > 0),
    [docs],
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

  useEffect(() => {
    articleRef.current?.scrollTo({ top: 0 });
  }, [doc.key]);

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

  if (!doc) return null;

  return createPortal(
    <div className="guide-backdrop" onClick={handleBackdropClick}>
      <div
        ref={panelRef}
        className="guide-panel indicator-doc-panel"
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
              {doc.title}
            </h2>
            <p className="guide-summary">
              K 线工具栏 · 技术指标图文文档 · 本文共 {doc.imageCount} 张配图
            </p>
            <select
              className="indicator-doc-select"
              value={doc.key}
              onChange={(event) =>
                onChange(event.target.value as IndicatorDocKey)
              }
              aria-label="切换指标文档"
            >
              {grouped.map(({ group, docs: items }) => (
                <optgroup label={group} key={group}>
                  {items.map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.title}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="guide-close"
            onClick={onClose}
            aria-label="关闭指标文档"
          >
            <X className="ui-icon" size={13} />
            关闭
          </button>
        </header>

        <div className="indicator-doc-layout">
          <nav className="indicator-doc-nav" aria-label="指标文档列表">
            {grouped.map(({ group, docs: items }) => (
              <div className="indicator-doc-nav-group" key={group}>
                <div className="indicator-doc-nav-title">{group}</div>
                {items.map((item) => {
                  const timing = TECH_TIMINGS[item.techIds[0]];
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className={`indicator-doc-nav-item${
                        item.key === doc.key ? ' active' : ''
                      }`}
                      aria-current={item.key === doc.key ? 'page' : undefined}
                      onClick={() => onChange(item.key)}
                    >
                      <span className="indicator-doc-nav-name">
                        {item.title}
                      </span>
                      {timing ? (
                        <span
                          className={`indicator-doc-timing timing-${timing.tone}`}
                        >
                          {timing.label}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          <article ref={articleRef} className="indicator-doc-article">
            {renderMarkdown(doc.markdown, onChange)}
          </article>
        </div>

        <footer className="guide-foot">
          共 {docs.length} 篇指标文档 · 点击左侧目录或文中链接切换 · Esc 或点击遮罩关闭
        </footer>
      </div>
    </div>,
    document.body,
  );
}
