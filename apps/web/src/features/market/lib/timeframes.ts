import type { Timeframe } from '@/types/market';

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

const NATIVE_MS: Record<NativeBar, number> = {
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
  native: NativeBar;
  ratio: number;
}

/** 页面首次打开、以及本地记忆里的周期已下线时使用的周期 */
export const DEFAULT_TIMEFRAME: Timeframe = '15m';

/** 顶部周期栏的 14 个档位，默认 15 分 */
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
  { id: '1Y', label: '1年', native: '1M', ratio: 12 },
];

const DEFAULT_SPEC = TIMEFRAME_SPECS.find(
  (item) => item.id === DEFAULT_TIMEFRAME,
)!;

/** 校验本地记忆里的周期是否还存在于周期栏 */
export function isTimeframe(value: string): value is Timeframe {
  return TIMEFRAME_SPECS.some((item) => item.id === value);
}

export function getTimeframeSpec(timeframe: Timeframe): TimeframeSpec {
  return TIMEFRAME_SPECS.find((item) => item.id === timeframe) ?? DEFAULT_SPEC;
}

/** 单根 K 线的时间跨度（月线以上为近似值，用于收盘倒计时） */
export function timeframeMs(timeframe: Timeframe): number {
  const spec = getTimeframeSpec(timeframe);
  return NATIVE_MS[spec.native] * spec.ratio;
}
