import { useMemo, useState } from 'react';
import { ChartLine } from 'lucide-react';
import { fixed } from '@/features/market/lib/format';

interface Props {
  /** 逐笔盈亏净值序列（初始点 100,000 + 每次平仓一个点，只累计已实现盈亏；末尾浮动另标） */
  points: { ts: number; balance: number }[];
}

const WIDTH = 640;
const HEIGHT = 150;
const PAD = 10;
const START_BALANCE = 100_000;
/** x 轴刻度数量：首尾各一个，中间均分，避免标签挤在一起 */
const TICK_COUNT = 5;

const pad2 = (value: number) => String(value).padStart(2, '0');

function dayLabel(ts: number): string {
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '--';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 本地自然日的零点时间戳 */
function dayStart(ts: number): number {
  const date = new Date(ts);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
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

/**
 * 逐笔盈亏净值按日收盘归并：同一天只保留最后一个点（当天收盘时的盈亏净值），
 * 没有成交的日子沿用前一天数值，形成连续的按日盈亏净值序列；只使用已发生的点。
 */
function toDailyEquity(points: { ts: number; balance: number }[]) {
  if (!points.length) return [];
  const sorted = [...points].sort((a, b) => a.ts - b.ts);
  const byDay = new Map<number, number>();
  sorted.forEach((point) => {
    const key = dayStart(point.ts);
    byDay.set(key, point.balance);
  });
  const days = [...byDay.keys()].sort((a, b) => a - b);
  const result: { ts: number; balance: number }[] = [];
  let current = byDay.get(days[0]) ?? START_BALANCE;
  let cursor = new Date(days[0]);
  const lastDay = days[days.length - 1];
  while (true) {
    const ts = new Date(
      cursor.getFullYear(),
      cursor.getMonth(),
      cursor.getDate(),
    ).getTime();
    if (byDay.has(ts)) current = byDay.get(ts)!;
    result.push({ ts, balance: current });
    if (ts >= lastDay) break;
    cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 1);
  }
  return result;
}

/** 三处策略页共用的按日盈亏净值走势图：横轴按日、5 个刻度带年份、hover 吸附显示日期与盈亏净值 */
export function DailyEquityChart({ points }: Props) {
  const daily = useMemo(() => toDailyEquity(points), [points]);
  const [hover, setHover] = useState<{ index: number; x: number } | null>(null);

  if (daily.length < 2) {
    return <p className="empty-hint">没有成交，盈亏净值保持初始 100000。</p>;
  }

  const values = daily.map((point) => point.balance);
  const min = Math.min(...values, START_BALANCE);
  const max = Math.max(...values, START_BALANCE);
  const span = max - min || 1;
  const stepX = (WIDTH - PAD * 2) / (daily.length - 1);
  const toX = (index: number) => PAD + index * stepX;
  const toY = (value: number) =>
    HEIGHT - PAD - ((value - min) / span) * (HEIGHT - PAD * 2);

  const line = daily
    .map(
      (point, index) =>
        `${index === 0 ? 'M' : 'L'}${toX(index).toFixed(1)},${toY(point.balance).toFixed(1)}`,
    )
    .join(' ');
  const area = `${line} L${toX(daily.length - 1).toFixed(1)},${HEIGHT - PAD} L${PAD},${HEIGHT - PAD} Z`;

  const last = daily[daily.length - 1].balance;
  const rising = last >= START_BALANCE;
  const color = rising ? '#26a380' : '#cf3e3e';
  const baseline = toY(START_BALANCE);

  const ticks = Array.from({ length: TICK_COUNT }, (_, position) =>
    Math.round((position * (daily.length - 1)) / (TICK_COUNT - 1)),
  ).filter((index, position, list) => list.indexOf(index) === position);

  const hovered = hover ? daily[hover.index] : null;
  const hoveredY = hovered ? toY(hovered.balance) : 0;
  const hoveredX = hover ? toX(hover.index) : 0;
  // 点位靠上时把卡片放到点下方，避免压住曲线
  const tipAbove = hoveredY > 54;

  return (
    <div className="equity-chart">
      <div className="equity-meta">
        <span>
          <ChartLine className="ui-icon" size={11} />
          盈亏净值 <b style={{ color }}>{fixed(last, 2)}</b> USDT
        </span>
        <span>初始 {START_BALANCE}</span>
        <span>
          盈亏净值区间 {fixed(min, 0)} – {fixed(max, 0)}
        </span>
        <span>
          {dayLabel(daily[0].ts)} → {dayLabel(daily[daily.length - 1].ts)}（按日收盘）
        </span>
      </div>

      <div
        className="equity-plot"
        onMouseMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (!rect.width) return;
          // 鼠标位置换算到 SVG 坐标，再吸附到最近的按日盈亏净值点
          const svgX = ((event.clientX - rect.left) / rect.width) * WIDTH;
          const raw = (svgX - PAD) / stepX;
          const index = Math.max(0, Math.min(daily.length - 1, Math.round(raw)));
          setHover({ index, x: event.clientX - rect.left });
        }}
        onMouseLeave={() => setHover(null)}
      >
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="none"
          role="img"
          aria-label="按日盈亏净值走势"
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
              <span>
                {dayLabel(hovered.ts)} · 盈亏净值
              </span>
              <b style={{ color }}>{fixed(hovered.balance, 2)} USDT</b>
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
            {tickLabel(daily[index].ts, index === 0 ? null : daily[ticks[position - 1]].ts)}
          </span>
        ))}
      </div>
    </div>
  );
}
