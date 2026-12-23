import { useRef, type ReactNode, type UIEvent } from 'react';

function ColGroup({ widths }: { widths: number[] }) {
  return (
    <colgroup>
      {widths.map((width, index) => (
        <col key={index} style={{ width }} />
      ))}
    </colgroup>
  );
}

/**
 * 统计 / 对比类表格统一吸顶表头：表头与表体各自成表并共用同一组固定列宽，
 * 表头相对 .chart-area 吸顶在顶部页签下方（不透明背景 + 底部分隔线），
 * 表体横向滚动时同步表头位置，保证横向滚动不列错位，窄屏也能左右滑动查看。
 */
export function StickyTable({
  className,
  colWidths,
  head,
  children,
}: {
  className?: string;
  colWidths: number[];
  /** thead 内的行，支持分组多行表头 */
  head: ReactNode;
  /** tbody 内的行 */
  children: ReactNode;
}) {
  const headRef = useRef<HTMLDivElement>(null);
  const minWidth = colWidths.reduce((sum, width) => sum + width, 0);
  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    if (headRef.current) {
      headRef.current.scrollLeft = event.currentTarget.scrollLeft;
    }
  };
  const tableClass = `trades-table sticky-table${className ? ` ${className}` : ''}`;

  return (
    <div className="sticky-table-box">
      <div className="sticky-table-sticky" ref={headRef}>
        <table className={tableClass} style={{ minWidth }}>
          <ColGroup widths={colWidths} />
          <thead>{head}</thead>
        </table>
      </div>
      <div className="sticky-table-wrap" onScroll={handleScroll}>
        <table className={tableClass} style={{ minWidth }}>
          <ColGroup widths={colWidths} />
          <tbody>{children}</tbody>
        </table>
      </div>
    </div>
  );
}
