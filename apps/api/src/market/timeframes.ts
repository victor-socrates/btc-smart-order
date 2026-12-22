import type { Candle, Timeframe } from './types';

export type NativeBar =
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
  calendar?: 'year';
}

/** 请求里的周期不在周期栏时使用的周期，与前端保持一致 */
export const DEFAULT_TIMEFRAME: Timeframe = '15m';

export const TIMEFRAME_SPECS: TimeframeSpec[] = [
  { id: '1m', label: '1分', native: '1m', ratio: 1 },
  { id: '5m', label: '5分', native: '5m', ratio: 1 },
  { id: '10m', label: '10分', native: '5m', ratio: 2 },
  { id: '15m', label: '15分', native: '15m', ratio: 1 },
  { id: '30m', label: '30分', native: '30m', ratio: 1 },
  { id: '1h', label: '1小时', native: '1H', ratio: 1 },
  { id: '4h', label: '4小时', native: '4H', ratio: 1 },
  { id: '8h', label: '8小时', native: '4H', ratio: 2 },
  { id: '12h', label: '12小时', native: '12H', ratio: 1 },
  { id: '1d', label: '日线', native: '1D', ratio: 1 },
  { id: '3d', label: '3日', native: '3D', ratio: 1 },
  { id: '1w', label: '周线', native: '1W', ratio: 1 },
  { id: '1M', label: '月线', native: '1M', ratio: 1 },
  { id: '1Y', label: '1年', native: '1M', ratio: 12, calendar: 'year' },
];

const DEFAULT_SPEC = TIMEFRAME_SPECS.find(
  (item) => item.id === DEFAULT_TIMEFRAME,
)!;

export function getTimeframeSpec(timeframe: Timeframe): TimeframeSpec {
  return TIMEFRAME_SPECS.find((item) => item.id === timeframe) ?? DEFAULT_SPEC;
}

/** 单根 K 线的毫秒跨度，月线以上按 30 天近似；历史回补时用来估算目标区间 */
export function timeframeMs(timeframe: Timeframe): number {
  const spec = getTimeframeSpec(timeframe);
  return NATIVE_MS[spec.native] * spec.ratio;
}

/**
 * 只保留已收盘的 K 线：交易所返回的最后一根通常是盘中 K 线，
 * 收盘时间（开盘时间 + 周期跨度）晚于当前时刻的一律剔除，避免盘中数据进入信号与回测。
 */
export function closedCandles(
  candles: Candle[],
  timeframe: Timeframe,
  now = Date.now(),
): Candle[] {
  if (!candles.length) return candles;
  const spec = getTimeframeSpec(timeframe);
  if (spec.calendar || spec.id === '1M') {
    // 自然月 / 年线无法用固定毫秒跨度判断：只保留早于最后一根的历史
    const last = candles[candles.length - 1].timestamp;
    return candles.filter((candle) => candle.timestamp < last);
  }
  const span = NATIVE_MS[spec.native] * spec.ratio;
  return candles.filter((candle) => candle.timestamp + span <= now);
}

/** 把原生周期的 K 线聚合成目标周期 */
export function aggregateCandles(list: Candle[], spec: TimeframeSpec): Candle[] {
  if (spec.ratio === 1 && !spec.calendar) return list;

  const groups = new Map<number, Candle>();

  list.forEach((candle) => {
    let bucket: number;
    if (spec.calendar) {
      const date = new Date(candle.timestamp);
      bucket = date.getFullYear();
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
