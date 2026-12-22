import type { PulseMetric } from '@/types/pulse';
import { fixed } from './format';

export interface PulseMetricMeta {
  /** 顶栏与弹窗标题 */
  label: string;
  /** 弹窗标题下方的一句说明 */
  description: string;
  /** 弹窗底部的数据口径说明 */
  dataNote: string;
}

export const PULSE_METRIC_META: Record<PulseMetric, PulseMetricMeta> = {
  'long-short': {
    label: '多空持仓比',
    description:
      'OKX BTC-USDT-SWAP 多空账户比 1H，逐小时统计多头账户数与空头账户数之比。',
    dataNote:
      '数据为 OKX 多空账户比（1H），衡量账户数多空倾向，不等同于持仓量多空比；接口约返回最近 30 天。',
  },
  funding: {
    label: '资金费率',
    description:
      'BTC 永续资金费率历史，每 8 小时结算一次；正值表示多头向空头付费，负值相反。2025-01-01 起由 Binance 补齐早期，近约 3 个月来自 OKX。',
    dataNote:
      '2025-01-01 起由 Binance U 本位 BTCUSDT 永续补齐，近约 3 个月来自 OKX BTC-USDT-SWAP，两段均为 8 小时结算；图中竖虚线为来源切换分界，悬停数据点可查看该点来源。',
  },
  'fear-greed': {
    label: '恐惧指数',
    description:
      'alternative.me 恐惧贪婪指数，按日更新，范围 0–100；数值越低代表市场越恐惧。',
    dataNote:
      '数据来自 alternative.me 恐惧贪婪指数，按日一个点，最多取最近 365 天。',
  },
};

const pad = (value: number) => String(value).padStart(2, '0');

function validDate(ts: number): Date | null {
  const date = new Date(ts);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function hourMinute(ts: number): string {
  const date = validDate(ts);
  if (!date) return '--';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function monthDay(ts: number): string {
  const date = validDate(ts);
  if (!date) return '--';
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function monthDayTime(ts: number): string {
  return `${monthDay(ts)} ${hourMinute(ts)}`;
}

export function fullDate(ts: number): string {
  const date = validDate(ts);
  if (!date) return '--';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function fullDateTime(ts: number): string {
  return `${fullDate(ts)} ${hourMinute(ts)}`;
}

/** 资金费率小数转百分比文案（0.0001 → +0.0100%） */
export function formatFundingRate(
  rate: number | null | undefined,
  digits = 4,
): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '--';
  const percent = rate * 100;
  return `${percent > 0 ? '+' : ''}${percent.toFixed(digits)}%`;
}

/** 三个指标在数值区与坐标上的统一格式 */
export function formatPulseValue(metric: PulseMetric, value: number): string {
  if (!Number.isFinite(value)) return '--';
  if (metric === 'long-short') return value.toFixed(2);
  if (metric === 'funding') return formatFundingRate(value);
  return fixed(value, 0);
}

/** 走势图横轴刻度：小时级带时分，日级只留 月-日 */
export function formatPulseTick(metric: PulseMetric, ts: number): string {
  return metric === 'long-short' ? monthDayTime(ts) : monthDay(ts);
}
