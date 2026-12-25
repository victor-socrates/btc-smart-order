/**
 * VPVR 分价成交量分布：滚动窗口按典型价把成交量分到价格桶，
 * 量最大的桶为 POC，再从 POC 向两侧扩张到覆盖 70% 成交量得到 VAH / VAL。
 * 算法与 apps/api/src/signals/volume.ts 的 volumeProfile 保持一致。
 */
interface Bar {
  high: number;
  low: number;
  close: number;
  volume?: number;
}

const nan = (length: number) => new Array<number>(length).fill(Number.NaN);

const toNullable = (values: number[]): (number | null)[] =>
  values.map((value) => (Number.isFinite(value) ? value : null));

export interface VpvrProfile {
  low: number;
  high: number;
  /** 从低价到高价每个桶的累计成交量 */
  volumes: number[];
}

export interface VpvrSeries {
  poc: (number | null)[];
  vah: (number | null)[];
  val: (number | null)[];
  /** 最后一根 K 线对应的完整分桶分布，仅用于图表绘制直方图 */
  latest: VpvrProfile | null;
}

export function volumeProfileSeries(
  bars: Bar[],
  window = 96,
  bins = 24,
  coverage = 0.7,
): VpvrSeries {
  const length = bars.length;
  const poc = nan(length);
  const vah = nan(length);
  const val = nan(length);
  let latest: VpvrProfile | null = null;
  if (length < window) {
    return {
      poc: toNullable(poc),
      vah: toNullable(vah),
      val: toNullable(val),
      latest,
    };
  }

  const volume = new Float64Array(bins);

  for (let i = window - 1; i < length; i += 1) {
    let high = Number.NEGATIVE_INFINITY;
    let low = Number.POSITIVE_INFINITY;
    for (let k = i - window + 1; k <= i; k += 1) {
      high = Math.max(high, bars[k].high);
      low = Math.min(low, bars[k].low);
    }
    const span = high - low;
    if (!(span > 0)) continue;

    volume.fill(0);
    for (let k = i - window + 1; k <= i; k += 1) {
      const bar = bars[k];
      const typical = (bar.high + bar.low + bar.close) / 3;
      let bin = Math.floor(((typical - low) / span) * bins);
      if (bin < 0) bin = 0;
      if (bin >= bins) bin = bins - 1;
      volume[bin] += bar.volume ?? 0;
    }

    let total = 0;
    let maxBin = 0;
    for (let b = 0; b < bins; b += 1) {
      total += volume[b];
      if (volume[b] > volume[maxBin]) maxBin = b;
    }
    if (!(total > 0)) continue;

    const target = total * coverage;
    let covered = volume[maxBin];
    let lower = maxBin;
    let upper = maxBin;
    while (covered < target && (lower > 0 || upper < bins - 1)) {
      const left = lower > 0 ? volume[lower - 1] : -1;
      const right = upper < bins - 1 ? volume[upper + 1] : -1;
      if (right >= left) {
        upper += 1;
        covered += volume[upper];
      } else {
        lower -= 1;
        covered += volume[lower];
      }
    }

    const binSize = span / bins;
    poc[i] = low + (maxBin + 0.5) * binSize;
    val[i] = low + lower * binSize;
    vah[i] = low + (upper + 1) * binSize;

    if (i === length - 1) {
      latest = { low, high, volumes: Array.from(volume) };
    }
  }

  return {
    poc: toNullable(poc),
    vah: toNullable(vah),
    val: toNullable(val),
    latest,
  };
}
