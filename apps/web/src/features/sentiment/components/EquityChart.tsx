import { useState } from 'react';
import { fixed } from '@/features/market/lib/format';
import type { SentimentEquityPoint } from '@/types/sentiment';

interface Props {
  points: SentimentEquityPoint[];
}

const WIDTH = 640;
const HEIGHT = 150;
const PAD = 10;
const START_BALANCE = 10_000;
/** x 轴刻度数量：首尾各一个，中间均分，避免标签挤在一起 */
const TICK_COUNT = 5;

const pad2 = (value: number) => String(value).padStart(2, '0');

function dayLabel(ts: number): string {
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '--';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function momentLabel(ts: number): string {
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '--';
  return `${dayLabel(ts)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * 刻度文案：第一次出现以及跨年时带上年份（2027-01-03），
 * 同一年内只写 月-日，既保证年份可辨又不会挤。
 */
function tickLabel(ts: number, prevTs: number | null): string {
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '--';
  const monthDay = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  if (prevTs === null) return `${date.getFullYear()}-${monthDay}`;
  const prev = new Date(prevTs);
  if (!Number.isFinite(prev.getTime())) return monthDay;
  return prev.getFullYear() === date.getFullYear()
    ? monthDay
    : `${date.getFullYear()}-${monthDay}`;
}

export function EquityChart({ points }: Props) {
  const [hover, setHover] = useState<{ index: number; x: number } | null>(null);

  if (points.length < 2) {
    return <p className="empty-hint">没有成交，净值曲线保持初始 10000。</p>;
  }

  const values = points.map((point) => point.balance);
  const min = Math.min(...values, START_BALANCE);
  const max = Math.max(...values, START_BALANCE);
  const span = max - min || 1;
  const stepX = (WIDTH - PAD * 2) / (points.length - 1);
  const toX = (index: number) => PAD + index * stepX;
  const toY = (value: number) =>
    HEIGHT - PAD - ((value - min) / span) * (HEIGHT - PAD * 2);

  const line = points
    .map(
      (point, index) =>
        `${index === 0 ? 'M' : 'L'}${toX(index).toFixed(1)},${toY(point.balance).toFixed(1)}`,
    )
    .join(' ');
  const area = `${line} L${toX(points.length - 1).toFixed(1)},${HEIGHT - PAD} L${PAD},${HEIGHT - PAD} Z`;

  const last = points[points.length - 1].balance;
  const rising = last >= START_BALANCE;
  const color = rising ? '#26a380' : '#cf3e3e';
  const baseline = toY(START_BALANCE);

  const ticks = Array.from({ length: TICK_COUNT }, (_, position) =>
    Math.round((position * (points.length - 1)) / (TICK_COUNT - 1)),
  ).filter((index, position, list) => list.indexOf(index) === position);

  const hovered = hover ? points[hover.index] : null;
  const hoveredY = hovered ? toY(hovered.balance) : 0;
  const hoveredX = hover ? toX(hover.index) : 0;
  // 点位靠上时把卡片放到点下方，避免压住曲线
  const tipAbove = hoveredY > 54;

  return (
    <div className="equity-chart">
      <div className="equity-meta">
        <span>
          净值 <b style={{ color }}>{fixed(last, 2)}</b> USDT
        </span>
        <span>初始 {START_BALANCE}</span>
        <span>
          区间 {fixed(min, 0)} – {fixed(max, 0)}
        </span>
        <span>
          {dayLabel(points[0].ts)} → {dayLabel(points[points.length - 1].ts)}
        </span>
      </div>

      <div
        className="equity-plot"
        onMouseMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (!rect.width) return;
          // 鼠标位置换算到 SVG 坐标，再吸附到最近的净值点
          const svgX = ((event.clientX - rect.left) / rect.width) * WIDTH;
          const raw = (svgX - PAD) / stepX;
          const index = Math.max(
            0,
            Math.min(points.length - 1, Math.round(raw)),
          );
          setHover({ index, x: event.clientX - rect.left });
        }}
        onMouseLeave={() => setHover(null)}
      >
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="none"
          role="img"
          aria-label="回测净值曲线"
        >
          <line
            x1={PAD}
            x2={WIDTH - PAD}
            y1={baseline}
            y2={baseline}
            className="equity-baseline"
          />
          <path d={area} fill={color} opacity={0.12} />
          <path d={line} fill="none" stroke={color} strokeWidth={1.6} />
        </svg>

        {hovered ? (
          <>
            <span
              className="equity-guide"
              style={{ left: `${(hoveredX / WIDTH) * 100}%` }}
            />
            <span
              className="equity-dot"
              style={{
                left: `${(hoveredX / WIDTH) * 100}%`,
                top: `${(hoveredY / HEIGHT) * 100}%`,
                borderColor: color,
              }}
            />
            <div
              className="equity-tip"
              style={{
                left: `clamp(78px, ${(hoveredX / WIDTH) * 100}%, calc(100% - 78px))`,
                top: tipAbove ? hoveredY - 10 : hoveredY + 12,
                transform: tipAbove ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
              }}
            >
              <span>{momentLabel(hovered.ts)}</span>
              <b style={{ color }}>
                {fixed(hovered.balance, 2)} USDT
              </b>
            </div>
          </>
        ) : null}
      </div>

      <div className="equity-ticks" aria-hidden>
        {ticks.map((index, position) => (
          <span
            className="equity-tick"
            key={index}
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
            {tickLabel(points[index].ts, index === 0 ? null : points[ticks[position - 1]].ts)}
          </span>
        ))}
      </div>
    </div>
  );
}
