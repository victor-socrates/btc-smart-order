/**
 * 通道类指标：DC 唐奇安、KC 肯特纳、ENE 轨道线、SAR 抛物线。
 * 算法与 apps/api/src/signals/channels.ts 保持一致，前端单独一份便于浏览器即时计算。
 */
interface Bar {
  high: number;
  low: number;
  close: number;
}

const nan = (length: number) => new Array<number>(length).fill(Number.NaN);

const toNullable = (values: number[]): (number | null)[] =>
  values.map((value) => (Number.isFinite(value) ? value : null));

function sma(values: number[], period: number): number[] {
  const out = nan(values.length);
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function ema(values: number[], period: number): number[] {
  const out = nan(values.length);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let prev =
    values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i += 1) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function wilder(values: number[], period: number): number[] {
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

function atr(bars: Bar[], period: number): number[] {
  const trueRange = bars.map((bar, i) => {
    if (i === 0) return bar.high - bar.low;
    const prevClose = bars[i - 1].close;
    return Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - prevClose),
      Math.abs(bar.low - prevClose),
    );
  });
  return wilder(trueRange, period);
}

/** ATR 平均真实波幅：TR 的 Wilder 平滑，算法与后端回测同源 */
export function atrSeries(bars: Bar[], period = 14): (number | null)[] {
  return toNullable(atr(bars, period));
}

export interface Channels {
  upper: (number | null)[];
  mid: (number | null)[];
  lower: (number | null)[];
}

export interface DonchianBands {
  upper: (number | null)[];
  lower: (number | null)[];
}

/** 唐奇安：窗口 i−period+1..i（含当根），与后端口径一致 */
export function donchianSeries(bars: Bar[], period = 20): DonchianBands {
  const upper = nan(bars.length);
  const lower = nan(bars.length);
  for (let i = period - 1; i < bars.length; i += 1) {
    let high = Number.NEGATIVE_INFINITY;
    let low = Number.POSITIVE_INFINITY;
    for (let k = i - period + 1; k <= i; k += 1) {
      high = Math.max(high, bars[k].high);
      low = Math.min(low, bars[k].low);
    }
    upper[i] = high;
    lower[i] = low;
  }
  return { upper: toNullable(upper), lower: toNullable(lower) };
}

/** 肯特纳：中轨 EMA(period)，上下轨 ± mult × ATR(atrPeriod) */
export function keltnerSeries(
  bars: Bar[],
  period = 20,
  atrPeriod = 14,
  mult = 2,
): Channels {
  const closes = bars.map((bar) => bar.close);
  const mid = ema(closes, period);
  const range = atr(bars, atrPeriod);
  const upper = nan(bars.length);
  const lower = nan(bars.length);
  for (let i = 0; i < bars.length; i += 1) {
    if (!Number.isFinite(mid[i]) || !Number.isFinite(range[i])) continue;
    upper[i] = mid[i] + range[i] * mult;
    lower[i] = mid[i] - range[i] * mult;
  }
  return {
    upper: toNullable(upper),
    mid: toNullable(mid),
    lower: toNullable(lower),
  };
}

/** 轨道线 ENE：中轨 MA(period)，上下轨按固定百分比外扩 */
export function envelopeSeries(
  bars: Bar[],
  period = 20,
  pct = 2,
): Channels {
  const closes = bars.map((bar) => bar.close);
  const mid = sma(closes, period);
  const ratio = pct / 100;
  return {
    upper: toNullable(mid.map((value) => value * (1 + ratio))),
    mid: toNullable(mid),
    lower: toNullable(mid.map((value) => value * (1 - ratio))),
  };
}

export interface SarSeries {
  sar: (number | null)[];
  /** 1 = 多头，-1 = 空头 */
  trend: number[];
}

/** 抛物线 SAR：加速因子从 step 起步、每次创新高/低累加，上限 max，价格穿越即翻向 */
export function parabolicSarSeries(
  bars: Bar[],
  step = 0.02,
  max = 0.2,
): SarSeries {
  const length = bars.length;
  const sar = nan(length);
  const trend = new Array<number>(length).fill(0);
  if (length < 3) return { sar: toNullable(sar), trend };

  let isLong = bars[1].close >= bars[0].close;
  let af = step;
  let extreme = isLong ? bars[0].high : bars[0].low;
  let value = isLong ? bars[0].low : bars[0].high;

  sar[0] = value;
  trend[0] = isLong ? 1 : -1;

  for (let i = 1; i < length; i += 1) {
    let next = value + af * (extreme - value);

    if (isLong) {
      next = Math.min(next, bars[i - 1].low);
      if (i >= 2) next = Math.min(next, bars[i - 2].low);
      if (bars[i].low < next) {
        isLong = false;
        next = extreme;
        extreme = bars[i].low;
        af = step;
      } else if (bars[i].high > extreme) {
        extreme = bars[i].high;
        af = Math.min(max, af + step);
      }
    } else {
      next = Math.max(next, bars[i - 1].high);
      if (i >= 2) next = Math.max(next, bars[i - 2].high);
      if (bars[i].high > next) {
        isLong = true;
        next = extreme;
        extreme = bars[i].high;
        af = step;
      } else if (bars[i].low < extreme) {
        extreme = bars[i].low;
        af = Math.min(max, af + step);
      }
    }

    value = next;
    sar[i] = next;
    trend[i] = isLong ? 1 : -1;
  }

  return { sar: toNullable(sar), trend };
}
