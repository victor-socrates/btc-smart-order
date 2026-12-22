import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { LoaderCircle, RotateCcw, X } from 'lucide-react';
import { usePulseHistory } from '@/features/market/hooks/usePulse';
import {
  PULSE_METRIC_META,
  formatFundingRate,
  formatPulseTick,
  formatPulseValue,
  fullDate,
  fullDateTime,
  hourMinute,
  monthDayTime,
} from '@/features/market/lib/pulseMetrics';
import type {
  MarketPulse,
  PulseHistoryPoint,
  PulseHistorySegment,
  PulseMetric,
} from '@/types/pulse';

interface Props {
  metric: PulseMetric;
  pulse: MarketPulse | null;
  onClose: () => void;
}

const WIDTH = 680;
const HEIGHT = 210;
const PAD_X = 8;
const PAD_Y = 12;
const TICK_COUNT = 5;

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/** 三个指标的中性参考线：多空比 1、资金费率 0、恐惧贪婪 50 */
const REFERENCE: Record<PulseMetric, number> = {
  'long-short': 1,
  funding: 0,
  'fear-greed': 50,
};

/** 当前读数摘要：来自顶栏同一份实时快照 */
function currentReading(
  metric: PulseMetric,
  pulse: MarketPulse | null,
): { value: string; note: string } {
  if (!pulse) return { value: '--', note: '暂无数据' };

  if (metric === 'long-short') {
    const snapshot = pulse.longShort;
    if (!snapshot) return { value: '--', note: 'OKX 多空账户比暂不可用' };
    return {
      value: snapshot.ratio.toFixed(2),
      note: `多 ${snapshot.longPct.toFixed(1)}% / 空 ${snapshot.shortPct.toFixed(
        1,
      )}% · ${hourMinute(snapshot.ts)}${snapshot.stale ? ' · 缓存' : ''}`,
    };
  }

  if (metric === 'funding') {
    const snapshot = pulse.funding;
    if (!snapshot) return { value: '--', note: 'OKX 资金费率暂不可用' };
    return {
      value: formatFundingRate(snapshot.rate),
      note: `结算时间 ${monthDayTime(snapshot.ts)}${snapshot.stale ? ' · 缓存' : ''}`,
    };
  }

  const snapshot = pulse.fearGreed;
  if (!snapshot) return { value: '--', note: '恐惧贪婪指数暂不可用' };
  return {
    value: String(snapshot.value),
    note: `${snapshot.label} · ${snapshot.date}${snapshot.stale ? ' · 缓存' : ''}`,
  };
}

function segmentClass(source: string): string {
  return source.toLowerCase() === 'binance' ? 'segment-binance' : 'segment-okx';
}

/** 弹窗内的指标走势线：SVG 折线 + 悬停吸附显示时点读数；多数据源时分段着色并标出切换分界 */
function PulseLineChart({
  metric,
  points,
  segments,
}: {
  metric: PulseMetric;
  points: PulseHistoryPoint[];
  segments?: PulseHistorySegment[];
}) {
  const [hover, setHover] = useState<number | null>(null);

  const values = points.map((point) => point.value);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const rawSpan = rawMax - rawMin;
  // 横线数据拉平加一点上下留白，避免曲线贴在边线上
  const padding = rawSpan > 0 ? rawSpan * 0.12 : Math.max(Math.abs(rawMax) * 0.05, 1);
  const min = rawMin - padding;
  const max = rawMax + padding;
  const span = max - min || 1;
  const stepX = (WIDTH - PAD_X * 2) / Math.max(points.length - 1, 1);
  const toX = (index: number) => PAD_X + index * stepX;
  const toY = (value: number) =>
    HEIGHT - PAD_Y - ((value - min) / span) * (HEIGHT - PAD_Y * 2);

  const buildLine = (startIndex: number, endIndex: number) =>
    points
      .slice(startIndex, endIndex + 1)
      .map((point, offset) => {
        const index = startIndex + offset;
        return `${offset === 0 ? 'M' : 'L'}${toX(index).toFixed(1)},${toY(point.value).toFixed(1)}`;
      })
      .join(' ');
  const buildArea = (startIndex: number, endIndex: number) =>
    `${buildLine(startIndex, endIndex)} L${toX(endIndex).toFixed(1)},${HEIGHT - PAD_Y} L${toX(startIndex).toFixed(1)},${HEIGHT - PAD_Y} Z`;

  const segmentSlices = useMemo(() => {
    if (!segments?.length) return null;
    return segments
      .map((segment, segmentIndex) => {
        const start = points.findIndex((point) => point.ts >= segment.from);
        let end = -1;
        for (let index = points.length - 1; index >= 0; index -= 1) {
          if (points[index].ts <= segment.to) {
            end = index;
            break;
          }
        }
        if (start < 0 || end < start) return null;
        return {
          segment,
          start,
          end,
          // 后一段从前一段最后一点接上，折线不中断
          pathStart: segmentIndex > 0 && start > 0 ? start - 1 : start,
        };
      })
      .filter((slice): slice is NonNullable<typeof slice> => slice !== null);
  }, [points, segments]);

  const reference = REFERENCE[metric];
  const showReference = reference >= min && reference <= max;
  const referenceY = toY(reference);

  const ticks = Array.from({ length: TICK_COUNT }, (_, position) =>
    Math.round((position * (points.length - 1)) / (TICK_COUNT - 1)),
  ).filter((index, position, list) => list.indexOf(index) === position);

  const hovered = hover === null ? null : points[hover];
  const hoveredX = hover === null ? 0 : toX(hover);
  const hoveredY = hovered ? toY(hovered.value) : 0;
  const tipAbove = hoveredY > 62;
  const hoveredSegment =
    hovered && segments
      ? segments.find(
          (segment) =>
            hovered.ts >= segment.from && hovered.ts <= segment.to,
        ) ?? null
      : null;

  const switchSlice =
    segmentSlices && segmentSlices.length > 1 ? segmentSlices[1] : null;
  const switchIndex = switchSlice ? switchSlice.start : null;
  const switchX = switchIndex === null ? 0 : toX(switchIndex);
  const switchLeft = (switchX / WIDTH) * 100;

  return (
    <div className="pulse-chart">
      {segments?.length ? (
        <div className="pulse-chart-legend">
          {segments.map((segment) => (
            <span
              key={`${segment.source}-${segment.from}`}
              className="pulse-legend-item"
            >
              <i
                className={`pulse-legend-swatch ${segmentClass(segment.source)}`}
              />
              {segment.source} · {fullDateTime(segment.from)} →{' '}
              {fullDateTime(segment.to)}
              <em>{segment.points} 点</em>
            </span>
          ))}
        </div>
      ) : null}
      <div className="pulse-chart-plot">
        <span className="pulse-yaxis" aria-hidden>
          <span>{formatPulseValue(metric, rawMax)}</span>
          <span>{formatPulseValue(metric, (rawMax + rawMin) / 2)}</span>
          <span>{formatPulseValue(metric, rawMin)}</span>
        </span>
        <div
          className="pulse-plot"
          onMouseMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            if (!rect.width) return;
            const svgX = ((event.clientX - rect.left) / rect.width) * WIDTH;
            const raw = (svgX - PAD_X) / stepX;
            setHover(
              Math.max(0, Math.min(points.length - 1, Math.round(raw))),
            );
          }}
          onMouseLeave={() => setHover(null)}
        >
          <svg
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={`${PULSE_METRIC_META[metric].label}历史走势`}
          >
            {[rawMax, (rawMax + rawMin) / 2, rawMin].map((value) => (
              <line
                key={value}
                x1={PAD_X}
                x2={WIDTH - PAD_X}
                y1={toY(value)}
                y2={toY(value)}
                className="pulse-grid-line"
              />
            ))}
            {showReference ? (
              <line
                x1={PAD_X}
                x2={WIDTH - PAD_X}
                y1={referenceY}
                y2={referenceY}
                className="pulse-ref-line"
              />
            ) : null}
            {segmentSlices ? (
              segmentSlices.map(({ segment, start, end, pathStart }) => (
                <g key={`${segment.source}-${segment.from}`}>
                  <path
                    d={buildArea(start, end)}
                    className={`pulse-area ${segmentClass(segment.source)}`}
                  />
                  <path
                    d={buildLine(pathStart, end)}
                    className={`pulse-line ${segmentClass(segment.source)}`}
                  />
                </g>
              ))
            ) : (
              <>
                <path
                  d={buildArea(0, points.length - 1)}
                  className="pulse-area"
                />
                <path
                  d={buildLine(0, points.length - 1)}
                  className="pulse-line"
                />
              </>
            )}
            {switchIndex !== null ? (
              <line
                x1={switchX}
                x2={switchX}
                y1={PAD_Y}
                y2={HEIGHT - PAD_Y}
                className="pulse-switch-line"
              />
            ) : null}
          </svg>

          {switchSlice && segmentSlices ? (
            <span
              className="pulse-switch-label"
              style={{
                left: `${switchLeft}%`,
                transform:
                  switchLeft > 60 ? 'translateX(-100%)' : 'translateX(0)',
              }}
            >
              {segmentSlices[0].segment.source} → {switchSlice.segment.source}{' '}
              · {fullDateTime(switchSlice.segment.from)}
            </span>
          ) : null}

          {hovered ? (
            <>
              <span
                className="pulse-guide"
                style={{ left: `${(hoveredX / WIDTH) * 100}%` }}
              />
              <span
                className="pulse-dot"
                style={{
                  left: `${(hoveredX / WIDTH) * 100}%`,
                  top: `${(hoveredY / HEIGHT) * 100}%`,
                }}
              />
              <div
                className="pulse-tip"
                style={{
                  left: `clamp(88px, ${(hoveredX / WIDTH) * 100}%, calc(100% - 88px))`,
                  top: tipAbove ? hoveredY - 10 : hoveredY + 12,
                  transform: tipAbove
                    ? 'translate(-50%, -100%)'
                    : 'translate(-50%, 0)',
                }}
              >
                <span>
                  {metric === 'fear-greed'
                    ? fullDate(hovered.ts)
                    : fullDateTime(hovered.ts)}
                </span>
                <b>
                  {formatPulseValue(metric, hovered.value)}
                  {metric === 'fear-greed' && hovered.label
                    ? ` · ${hovered.label}`
                    : ''}
                </b>
                {hoveredSegment ? (
                  <span className="pulse-tip-source">
                    来源 {hoveredSegment.source}
                  </span>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
      </div>

      <div className="pulse-xticks" aria-hidden>
        {ticks.map((index, position) => (
          <span
            key={index}
            className="pulse-xtick"
            style={{
              left: `${(toX(index) / WIDTH) * 100}%`,
              transform:
                position === 0
                  ? 'translateX(0)'
                  : position === ticks.length - 1
                    ? 'translateX(-100%)'
                    : 'translateX(-50%)',
            }}
          >
            {formatPulseTick(metric, points[index].ts)}
          </span>
        ))}
      </div>
    </div>
  );
}

/** 点击顶栏指标后弹窗展示该指标的历史走势 */
export function PulseHistoryDialog({ metric, pulse, onClose }: Props) {
  const meta = PULSE_METRIC_META[metric];
  const query = usePulseHistory(metric);
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const points = useMemo(() => query.data?.points ?? [], [query.data]);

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

  const handlePanelKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
  ) => {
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

  const current = currentReading(metric, pulse);
  const latest = points.length ? points[points.length - 1] : null;
  const mean = points.length
    ? points.reduce((sum, point) => sum + point.value, 0) / points.length
    : null;
  const high = points.length
    ? Math.max(...points.map((point) => point.value))
    : null;
  const low = points.length
    ? Math.min(...points.map((point) => point.value))
    : null;

  return createPortal(
    <div className="guide-backdrop" onClick={handleBackdropClick}>
      <div
        ref={panelRef}
        className="guide-panel pulse-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={handlePanelKeyDown}
      >
        <header className="guide-head">
          <div className="guide-head-text">
            <h2 id={titleId}>{meta.label} · 历史走势</h2>
            <p className="guide-summary">{meta.description}</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="guide-close"
            onClick={onClose}
            aria-label={`关闭${meta.label}走势`}
          >
            <X className="ui-icon" size={13} />
            关闭
          </button>
        </header>

        <div className="guide-body pulse-dialog-body">
          <div className="pulse-summary">
            <div className="pulse-summary-cell">
              <span>当前读数</span>
              <b>{current.value}</b>
              <small>{current.note}</small>
            </div>
            <div className="pulse-summary-cell">
              <span>区间均值</span>
              <b>{mean === null ? '--' : formatPulseValue(metric, mean)}</b>
              <small>共 {points.length} 个数据点</small>
            </div>
            <div className="pulse-summary-cell">
              <span>区间最高 / 最低</span>
              <b>
                {high === null || low === null
                  ? '--'
                  : `${formatPulseValue(metric, high)} / ${formatPulseValue(metric, low)}`}
              </b>
              <small>
                {points.length
                  ? `${formatPulseTick(metric, points[0].ts)} → ${formatPulseTick(
                      metric,
                      latest?.ts ?? points[0].ts,
                    )}`
                  : '暂无区间'}
              </small>
            </div>
          </div>

          {query.isLoading ? (
            <div className="pulse-chart-state">
              <LoaderCircle className="ui-icon animate-spin" size={15} />
              正在加载{meta.label}历史数据…
            </div>
          ) : query.error ? (
            <div className="pulse-chart-state error">
              <span>历史数据加载失败：{(query.error as Error).message}</span>
              <button
                type="button"
                className="pulse-retry-btn"
                onClick={() => query.refetch()}
              >
                <RotateCcw className="ui-icon" size={12} />
                重试
              </button>
            </div>
          ) : points.length < 2 ? (
            <div className="pulse-chart-state">
              历史数据不足，暂时无法绘制{meta.label}走势。
            </div>
          ) : (
            <PulseLineChart
              metric={metric}
              points={points}
              segments={query.data?.segments}
            />
          )}

          <div className="pulse-source-notes">
            <p className="pulse-source-note">{meta.dataNote}</p>
            {query.data ? (
              <p className="pulse-source-note">
                {query.data.segments?.length
                  ? `数据来源：${query.data.segments
                      .map(
                        (segment) =>
                          `${segment.label}（${fullDateTime(segment.from)} → ${fullDateTime(
                            segment.to,
                          )}，${segment.points} 点）`,
                      )
                      .join('；')} · 周期 ${query.data.interval}`
                  : `数据源 ${query.data.source} · 周期 ${query.data.interval}`}
                {query.data.stale ? ' · 本次刷新失败，显示缓存' : ''}
              </p>
            ) : null}
          </div>
        </div>

        <footer className="guide-foot">
          数据仅供观察情绪与资金面 · Esc 或点击遮罩关闭
        </footer>
      </div>
    </div>,
    document.body,
  );
}
