import type { Candle, Timeframe } from './types';

export type NativeBar =
  | '1s'
  | '1m'
  | '5m'
  | '15m'
  | '30m'
  | '1H'
  | '2H'
  | '4H'
  | '12H'
  | '1D'
  | '2D'
  | '3D'
  | '1W'
  | '1M';

export const NATIVE_MS: Record<NativeBar, number> = {
  '1s': 1_000,
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1H': 3_600_000,
  '2H': 7_200_000,
  '4H': 14_400_000,
  '12H': 43_200_000,
  '1D': 86_400_000,
  '2D': 172_800_000,
  '3D': 259_200_000,
  '1W': 604_800_000,
  '1M': 2_592_000_000,
};

export interface TimeframeSpec {
  id: Timeframe;
  label: string;
  /** 交易所原生周期 */
  native: NativeBar;
  /** 多少根原生 K 线聚合成一根 */
  ratio: number;
  /** 月线以上按自然月聚合 */
  calendar?: 'quarter' | 'year';
}

export const TIMEFRAME_SPECS: TimeframeSpec[] = [
  { id: '1s', label: '1秒', native: '1s', ratio: 1 },
  { id: '30s', label: '30秒', native: '1s', ratio: 30 },
  { id: '1m', label: '1分', native: '1m', ratio: 1 },
  { id: '5m', label: '5分', native: '5m', ratio: 1 },
  { id: '10m', label: '10分', native: '5m', ratio: 2 },
  { id: '15m', label: '15分', native: '15m', ratio: 1 },
  { id: '30m', label: '30分', native: '30m', ratio: 1 },
  { id: '45m', label: '45分', native: '15m', ratio: 3 },
  { id: '1h', label: '1小时', native: '1H', ratio: 1 },
  { id: '2h', label: '2小时', native: '2H', ratio: 1 },
  { id: '3h', label: '3小时', native: '1H', ratio: 3 },
  { id: '4h', label: '4小时', native: '4H', ratio: 1 },
  { id: '8h', label: '8小时', native: '4H', ratio: 2 },
  { id: '12h', label: '12小时', native: '12H', ratio: 1 },
  { id: '1d', label: '日线', native: '1D', ratio: 1 },
  { id: '2d', label: '2日', native: '2D', ratio: 1 },
  { id: '3d', label: '3日', native: '3D', ratio: 1 },
  { id: '1w', label: '周线', native: '1W', ratio: 1 },
  { id: '15d', label: '15日', native: '1D', ratio: 15 },
  { id: '1M', label: '月线', native: '1M', ratio: 1 },
  { id: '1Q', label: '1季', native: '1M', ratio: 3, calendar: 'quarter' },
  { id: '1Y', label: '1年', native: '1M', ratio: 12, calendar: 'year' },
];

export function getTimeframeSpec(timeframe: Timeframe): TimeframeSpec {
  return (
    TIMEFRAME_SPECS.find((item) => item.id === timeframe) ?? TIMEFRAME_SPECS[8]
  );
}

/** 单根 K 线的毫秒跨度，月线以上按 30 天近似；历史回补时用来估算目标区间 */
export function timeframeMs(timeframe: Timeframe): number {
  const spec = getTimeframeSpec(timeframe);
  return NATIVE_MS[spec.native] * spec.ratio;
}

/** 把原生周期的 K 线聚合成目标周期 */
export function aggregateCandles(list: Candle[], spec: TimeframeSpec): Candle[] {
  if (spec.ratio === 1 && !spec.calendar) return list;

  const groups = new Map<number, Candle>();

  list.forEach((candle) => {
    let bucket: number;
    if (spec.calendar) {
      const date = new Date(candle.timestamp);
      const key =
        spec.calendar === 'year'
          ? date.getFullYear()
          : date.getFullYear() * 10 + Math.floor(date.getMonth() / 3);
      bucket = key;
    } else {
      const size = NATIVE_MS[spec.native] * spec.ratio;
      bucket = Math.floor(candle.timestamp / size) * size;
    }

    const current = groups.get(bucket);
    if (!current) {
      groups.set(bucket, {
        ...candle,
        timestamp: spec.calendar ? candle.timestamp : bucket,
      });
      return;
    }
    groups.set(bucket, {
      ...current,
      high: Math.max(current.high, candle.high),
      low: Math.min(current.low, candle.low),
      close: candle.close,
      volume: current.volume + candle.volume,
    });
  });

  return [...groups.values()].sort((a, b) => a.timestamp - b.timestamp);
}
