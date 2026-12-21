import type { Candle } from '../market/types';

export type LevelKind = 'support' | 'resistance';
export type LevelSource = 'volume' | 'swing' | 'value-area';

export interface PriceLevel {
  price: number;
  kind: LevelKind;
  /** 0–100 的综合强度：成交密集度 + 触碰次数 + 时效性 + 摆动点确认 */
  strength: number;
  /** 该价位在窗口成交量里的占比（0–1） */
  volumeShare: number;
  /** 窗口内有多少根 K 线的价格区间覆盖该价位 */
  touches: number;
  lastTouchTs: number | null;
  sources: LevelSource[];
  /** 相对最新收盘价的偏离（%） */
  distancePct: number;
}

export interface LevelAnalysis {
  referencePrice: number;
  referenceTs: number;
  windowFrom: number;
  windowTo: number;
  bars: number;
  lookback: number;
  pointOfControl: number;
  valueAreaHigh: number;
  valueAreaLow: number;
  levels: PriceLevel[];
}

export interface LevelOptions {
  /** 回看多少根 K 线，默认 480（15m 约 5 天） */
  lookback?: number;
  /** 价格分桶数，默认 72 */
  bins?: number;
  /** 摆动高低点左右确认窗口，默认 5 */
  swing?: number;
  /** 合并相近价位的容差（比例），默认 0.25% */
  tolerance?: number;
  maxLevels?: number;
  minStrength?: number;
}

interface Candidate {
  price: number;
  volumeShare: number;
  touches: number;
  lastTouchTs: number | null;
  sources: Set<LevelSource>;
  weight: number;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

/**
 * 用「分价位成交量分布（VPVR）+ 摆动高低点」算支撑/压力线。
 * 只使用 endIndex 及之前的数据，保证回测里逐根调用不会偷看未来。
 */
export function analyzeLevels(
  candles: Candle[],
  endIndex = candles.length - 1,
  options: LevelOptions = {},
): LevelAnalysis | null {
  const lookback = options.lookback ?? 480;
  const binCount = options.bins ?? 72;
  const swing = options.swing ?? 5;
  const tolerance = options.tolerance ?? 0.0025;
  const maxLevels = options.maxLevels ?? 24;
  const minStrength = options.minStrength ?? 35;

  const end = clamp(endIndex, 0, candles.length - 1);
  const start = Math.max(0, end - lookback + 1);
  const slice = candles.slice(start, end + 1);
  if (slice.length < 40) return null;

  const reference = slice[slice.length - 1];
  const referencePrice = reference.close;
  if (!(referencePrice > 0)) return null;

  let minLow = Number.POSITIVE_INFINITY;
  let maxHigh = Number.NEGATIVE_INFINITY;
  let totalVolume = 0;
  for (const candle of slice) {
    if (candle.low < minLow) minLow = candle.low;
    if (candle.high > maxHigh) maxHigh = candle.high;
    totalVolume += candle.volume > 0 ? candle.volume : 0;
  }
  const priceSpan = maxHigh - minLow;
  if (!(priceSpan > 0) || !(totalVolume > 0)) return null;

  const step = priceSpan / binCount;
  const raw = new Array<number>(binCount).fill(0);

  // 每根 K 线把成交量均匀摊到它覆盖的价格桶，得到分价位成交量分布
  for (const candle of slice) {
    const from = clamp(Math.floor((candle.low - minLow) / step), 0, binCount - 1);
    const to = clamp(Math.floor((candle.high - minLow) / step), 0, binCount - 1);
    const span = to - from + 1;
    const each = (candle.volume > 0 ? candle.volume : 0) / span;
    for (let bin = from; bin <= to; bin += 1) raw[bin] += each;
  }

  const smooth = raw.map((value, index) => {
    const prev = raw[index - 1] ?? value;
    const next = raw[index + 1] ?? value;
    return prev * 0.25 + value * 0.5 + next * 0.25;
  });
  const smoothTotal = smooth.reduce((sum, value) => sum + value, 0);
  if (!(smoothTotal > 0)) return null;

  let pocIndex = 0;
  smooth.forEach((value, index) => {
    if (value > smooth[pocIndex]) pocIndex = index;
  });

  // 价值区：从成交量最大的桶向两侧扩展，直到覆盖 70% 成交量
  const ranked = smooth
    .map((value, index) => ({ value, index }))
    .sort((a, b) => b.value - a.value);
  const included = new Set<number>();
  let covered = 0;
  for (const item of ranked) {
    included.add(item.index);
    covered += item.value;
    if (covered >= smoothTotal * 0.7) break;
  }
  let vaLowIndex = binCount - 1;
  let vaHighIndex = 0;
  included.forEach((index) => {
    if (index < vaLowIndex) vaLowIndex = index;
    if (index > vaHighIndex) vaHighIndex = index;
  });

  const binPrice = (index: number) => minLow + (index + 0.5) * step;
  const shareOf = (index: number) => smooth[index] / smoothTotal;

  const candidates: Candidate[] = [];
  const push = (
    price: number,
    volumeShare: number,
    sources: LevelSource[],
    touches = 0,
    lastTouchTs: number | null = null,
  ) => {
    if (!(price > 0)) return;
    candidates.push({
      price,
      volumeShare: Math.max(0, volumeShare),
      touches,
      lastTouchTs,
      sources: new Set(sources),
      weight: Math.max(volumeShare * 1_000_000, 1) + touches * 1_000,
    });
  };

  // 成交密集峰（HVN）：高于 55 分位的局部极大值
  const sortedVolumes = [...smooth].sort((a, b) => a - b);
  const hvnFloor = sortedVolumes[Math.floor(sortedVolumes.length * 0.55)] ?? 0;
  const hvn = smooth
    .map((value, index) => ({ value, index }))
    .filter(
      ({ value, index }) =>
        value >= hvnFloor &&
        value >= (smooth[index - 1] ?? 0) &&
        value >= (smooth[index + 1] ?? 0),
    )
    .sort((a, b) => b.value - a.value)
    .slice(0, 10);
  hvn.forEach(({ index }) => push(binPrice(index), shareOf(index), ['volume']));

  push(binPrice(pocIndex), shareOf(pocIndex), ['volume']);
  push(minLow + (vaLowIndex + 0.5) * step, shareOf(vaLowIndex), ['value-area']);
  push(minLow + (vaHighIndex + 0.5) * step, shareOf(vaHighIndex), ['value-area']);

  // 摆动高低点：左右各 swing 根都更低/更高才算，右侧窗口必须已走完
  const pivotHighs: { price: number; ts: number }[] = [];
  const pivotLows: { price: number; ts: number }[] = [];
  for (let i = swing; i < slice.length - swing; i += 1) {
    const bar = slice[i];
    let isHigh = true;
    let isLow = true;
    for (let j = i - swing; j <= i + swing; j += 1) {
      if (j === i) continue;
      if (slice[j].high >= bar.high) isHigh = false;
      if (slice[j].low <= bar.low) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) pivotHighs.push({ price: bar.high, ts: bar.timestamp });
    if (isLow) pivotLows.push({ price: bar.low, ts: bar.timestamp });
  }

  const clusterPivots = (points: { price: number; ts: number }[]) => {
    const sorted = [...points].sort((a, b) => a.price - b.price);
    const clusters: { price: number; count: number; lastTs: number }[] = [];
    sorted.forEach((point) => {
      const last = clusters[clusters.length - 1];
      if (last && Math.abs(point.price - last.price) / last.price <= 0.0015) {
        last.price = (last.price * last.count + point.price) / (last.count + 1);
        last.count += 1;
        last.lastTs = Math.max(last.lastTs, point.ts);
      } else {
        clusters.push({ price: point.price, count: 1, lastTs: point.ts });
      }
    });
    return clusters;
  };

  [...clusterPivots(pivotHighs), ...clusterPivots(pivotLows)].forEach(
    (cluster) => {
      const index = clamp(
        Math.floor((cluster.price - minLow) / step),
        0,
        binCount - 1,
      );
      push(
        cluster.price,
        shareOf(index),
        ['swing'],
        cluster.count,
        cluster.lastTs,
      );
    },
  );

  // 相近价位合并，避免输出一堆几乎重合的线
  const sortedCandidates = candidates
    .filter((item) => item.price >= minLow && item.price <= maxHigh)
    .sort((a, b) => a.price - b.price);
  const merged: Candidate[] = [];
  for (const candidate of sortedCandidates) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(candidate.price - last.price) / last.price <= tolerance) {
      const weight = last.weight + candidate.weight;
      last.price =
        (last.price * last.weight + candidate.price * candidate.weight) /
        Math.max(weight, 1e-9);
      last.volumeShare = Math.max(last.volumeShare, candidate.volumeShare);
      last.touches += candidate.touches;
      last.lastTouchTs =
        Math.max(last.lastTouchTs ?? 0, candidate.lastTouchTs ?? 0) || null;
      candidate.sources.forEach((source) => last.sources.add(source));
      last.weight = weight;
    } else {
      merged.push({ ...candidate, sources: new Set(candidate.sources) });
    }
  }

  // 触碰次数：窗口内价格区间覆盖该价位的 K 线根数（比只看摆动点更稳定）
  merged.forEach((candidate) => {
    let touches = 0;
    let lastTouchTs: number | null = null;
    for (const bar of slice) {
      if (bar.low <= candidate.price && bar.high >= candidate.price) {
        touches += 1;
        lastTouchTs = bar.timestamp;
      }
    }
    candidate.touches = touches;
    candidate.lastTouchTs = lastTouchTs;
  });

  const maxShare = merged.reduce(
    (max, item) => Math.max(max, item.volumeShare),
    0,
  );
  const spanMs = reference.timestamp - slice[0].timestamp;
  const barMs = slice.length > 1 ? spanMs / (slice.length - 1) : 900_000;

  const levels: PriceLevel[] = merged
    .map((candidate) => {
      const shareScore = maxShare > 0 ? candidate.volumeShare / maxShare : 0;
      const touchScore = Math.min(1, candidate.touches / 8);
      const barsAgo = candidate.lastTouchTs
        ? (reference.timestamp - candidate.lastTouchTs) / barMs
        : Number.POSITIVE_INFINITY;
      const recency = Number.isFinite(barsAgo) ? Math.exp(-barsAgo / 160) : 0;
      // 55 分成交密集 + 25 分触碰频率 + 20 分时效，摆动点确认再加 3 分
      let strength = 55 * shareScore + 25 * touchScore + 20 * recency;
      if (candidate.sources.has('swing') && candidate.sources.size > 1) {
        strength += 3;
      }
      return {
        price: Number(candidate.price.toFixed(1)),
        kind:
          candidate.price <= referencePrice
            ? ('support' as LevelKind)
            : ('resistance' as LevelKind),
        strength: Math.round(clamp(strength, 0, 100)),
        volumeShare: Number((candidate.volumeShare * 100).toFixed(2)),
        touches: candidate.touches,
        lastTouchTs: candidate.lastTouchTs,
        sources: [...candidate.sources],
        distancePct: Number(
          (((candidate.price - referencePrice) / referencePrice) * 100).toFixed(2),
        ),
      };
    })
    .filter((level) => level.strength >= minStrength)
    .sort((a, b) => b.strength - a.strength)
    .slice(0, maxLevels);

  return {
    referencePrice,
    referenceTs: reference.timestamp,
    windowFrom: slice[0].timestamp,
    windowTo: reference.timestamp,
    bars: slice.length,
    lookback,
    pointOfControl: Number(binPrice(pocIndex).toFixed(1)),
    valueAreaHigh: Number((minLow + (vaHighIndex + 1) * step).toFixed(1)),
    valueAreaLow: Number((minLow + vaLowIndex * step).toFixed(1)),
    levels,
  };
}

/** 从撑压线里挑出离参考价最近的一侧，回测用来判断「触及」 */
export function nearestLevel(
  levels: PriceLevel[],
  kind: LevelKind,
  minStrength = 0,
): PriceLevel | null {
  const side = levels.filter(
    (level) => level.kind === kind && level.strength >= minStrength,
  );
  if (!side.length) return null;
  return side.reduce((best, level) =>
    Math.abs(level.distancePct) < Math.abs(best.distancePct) ? level : best,
  );
}
