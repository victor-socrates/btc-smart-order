/**
 * 形态类指标：Ichimoku 一目均衡表 与 Alligator 鳄鱼线。
 * 算法与 apps/api/src/signals/shape.ts 保持一致，前端单独一份便于浏览器即时计算。
 */
interface Bar {
  high: number;
  low: number;
  close: number;
}

const nan = (length: number) => new Array<number>(length).fill(Number.NaN);

const toNullable = (values: number[]): (number | null)[] =>
  values.map((value) => (Number.isFinite(value) ? value : null));

/** 最近 period 根（含当根）的区间中值：(最高价最大值 + 最低价最小值) / 2 */
function rangeMid(bars: Bar[], index: number, period: number): number {
  let high = Number.NEGATIVE_INFINITY;
  let low = Number.POSITIVE_INFINITY;
  for (let i = index - period + 1; i <= index; i += 1) {
    high = Math.max(high, bars[i].high);
    low = Math.min(low, bars[i].low);
  }
  return (high + low) / 2;
}

export interface IchimokuSeries {
  tenkan: (number | null)[];
  kijun: (number | null)[];
  /** 先行带 A，已按 shift 根向前平移，可直接与当前收盘比较 */
  senkouA: (number | null)[];
  /** 先行带 B，同样已平移 */
  senkouB: (number | null)[];
}

/** 一目均衡表：默认 9 / 26 / 52，先行带前移 26 根 */
export function ichimokuSeries(
  bars: Bar[],
  tenkanPeriod = 9,
  kijunPeriod = 26,
  spanPeriod = 52,
  shift = 26,
): IchimokuSeries {
  const length = bars.length;
  const tenkanRaw = nan(length);
  const kijunRaw = nan(length);

  for (let i = 0; i < length; i += 1) {
    if (i >= tenkanPeriod - 1) {
      tenkanRaw[i] = rangeMid(bars, i, tenkanPeriod);
    }
    if (i >= kijunPeriod - 1) {
      kijunRaw[i] = rangeMid(bars, i, kijunPeriod);
    }
  }

  const senkouARaw = nan(length);
  const senkouBRaw = nan(length);
  for (let i = 0; i < length; i += 1) {
    if (
      Number.isFinite(tenkanRaw[i]) &&
      Number.isFinite(kijunRaw[i])
    ) {
      senkouARaw[i] = (tenkanRaw[i] + kijunRaw[i]) / 2;
    }
    if (i >= spanPeriod - 1) {
      senkouBRaw[i] = rangeMid(bars, i, spanPeriod);
    }
  }

  // 在 i 处展示的是 i − shift 时算出的先行带值
  const senkouA = nan(length);
  const senkouB = nan(length);
  for (let i = shift; i < length; i += 1) {
    const source = i - shift;
    senkouA[i] = senkouARaw[source];
    senkouB[i] = senkouBRaw[source];
  }

  return {
    tenkan: toNullable(tenkanRaw),
    kijun: toNullable(kijunRaw),
    senkouA: toNullable(senkouA),
    senkouB: toNullable(senkouB),
  };
}

/** 平滑均线（SMMA），用于鳄鱼线 */
function smma(values: number[], period: number): number[] {
  const out = nan(values.length);
  if (values.length < period) return out;
  let prev =
    values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i += 1) {
    prev = (prev * (period - 1) + values[i]) / period;
    out[i] = prev;
  }
  return out;
}

export interface AlligatorSeries {
  /** 颚（默认 13，前移 8） */
  jaw: (number | null)[];
  /** 齿（默认 8，前移 5） */
  teeth: (number | null)[];
  /** 唇（默认 5，前移 3） */
  lips: (number | null)[];
}

/** 鳄鱼线：中位价 (H+L)/2 的 SMMA，并分别向前平移（i 处取 i−shift 的值） */
export function alligatorSeries(
  bars: Bar[],
  jawPeriod = 13,
  teethPeriod = 8,
  lipsPeriod = 5,
  jawShift = 8,
  teethShift = 5,
  lipsShift = 3,
): AlligatorSeries {
  const length = bars.length;
  const median = bars.map((bar) => (bar.high + bar.low) / 2);

  const jawRaw = smma(median, jawPeriod);
  const teethRaw = smma(median, teethPeriod);
  const lipsRaw = smma(median, lipsPeriod);

  const jaw = nan(length);
  const teeth = nan(length);
  const lips = nan(length);

  for (let i = 0; i < length; i += 1) {
    if (i >= jawShift) jaw[i] = jawRaw[i - jawShift];
    if (i >= teethShift) teeth[i] = teethRaw[i - teethShift];
    if (i >= lipsShift) lips[i] = lipsRaw[i - lipsShift];
  }

  return {
    jaw: toNullable(jaw),
    teeth: toNullable(teeth),
    lips: toNullable(lips),
  };
}
