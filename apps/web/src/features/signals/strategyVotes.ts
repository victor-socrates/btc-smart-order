import type { TechId } from './techInfo';

export interface StrategyAPlaybookRow {
  /** 规则环节：区间识别 / 区间持续 / 入场 / 止损 / 止盈反手 / 失效 */
  step: string;
  /** 规则依据 */
  basis: string;
  /** 涉及指标的文档 id（用于复用时间属性） */
  timingId?: TechId;
  long: string;
  short: string;
}

/**
 * 策略 A · 区间波段（多空双向）的做多 / 做空依据。
 * 与 apps/api/src/signals/strategies.ts 的 evaluateA 及 rangeZone.ts 一一对应：
 * 1) ADX(14) < 25 时，以最近 144 根（36h）最高/最低价为上下沿建立有状态区间；
 * 2) 区间至少持续 16 根（4h）且上下沿都被触碰过才允许交易；
 * 3) 前一根边界受阻收回、当根收盘越过前高/前低确认，不要求当根再次触边；
 * 4) 止盈取 52% 区间高度（略过中轴），反向确认时反手；收盘突破边界 ±0.2×ATR 区间失效。
 */
export const STRATEGY_A_PLAYBOOK: StrategyAPlaybookRow[] = [
  {
    step: '区间识别',
    basis: 'ADX(14) < 25 时，取最近 144 根（36h）最高价 / 最低价作为上沿 / 下沿；高度需在 1～16×ATR(14) 之间',
    timingId: 'adx',
    long: '满足条件才建立新区间；方向无关',
    short: '同左；ADX ≥ 25 不建立区间',
  },
  {
    step: '区间持续',
    basis: '上下沿固定不变；至少持续 16 根（4h）且上下沿都被触碰过，才允许按边界交易',
    timingId: 'kline',
    long: '持续满 16 根后才看边界信号',
    short: '同左',
  },
  {
    step: '入场确认',
    basis: '前一根在边界带受阻收回；当根只需收盘越过前一根高低点，不要求再次触边',
    timingId: 'kline',
    long: '前一根触及下沿 20% 带并收回；当根收盘 > 前高、> 下沿 + 4% 高度且 < 中轴',
    short: '前一根触及上沿 20% 带并回落；当根收盘 < 前低、< 上沿 − 4% 高度且 > 中轴',
  },
  {
    step: '止损',
    basis: '区间边界外 1.2×ATR(14)',
    timingId: 'atr',
    long: '区间下沿 − 1.2×ATR(14)',
    short: '区间上沿 + 1.2×ATR(14)',
  },
  {
    step: '止盈 / 反手',
    basis: '从入场侧边界向对侧量 52% 区间高度（略过中轴）；反向确认时反手',
    long: '目标 = 下沿 + 52% 高度；持多遇到上沿做空确认则平多反手开空',
    short: '目标 = 上沿 − 52% 高度；持空遇到下沿做多确认则平空反手开多',
  },
  {
    step: '区间失效',
    basis: '收盘突破上沿或下沿超过 0.2×ATR(14)',
    long: '旧区间作废、不再开新仓；等新区间持续满 16 根',
    short: '同左',
  },
  {
    step: '持有上限',
    basis: 'ATR 口径 96 根（24 小时）；反手口径不设超时',
    long: 'ATR 口径满 96 根按收盘平仓',
    short: '反手口径由 52% 目标 / 反向确认 / 止损离场',
  },
];
