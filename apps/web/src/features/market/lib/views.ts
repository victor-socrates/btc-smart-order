import type { IndicatorConfig } from './indicators';

/** 盘面与策略页的 Tab 定义，localStorage 恢复时也用它做校验 */
export type View = 'chart' | 'sentiment' | 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';

/** 策略实际用到的技术项；indicator 有值时可在策略页一键开启对应指标 */
export interface TechItem {
  label: string;
  indicator?: keyof IndicatorConfig;
}

export interface ViewTab {
  id: View;
  label: string;
  /** hover 时用 tooltip 展示的技术项 */
  tech: TechItem[];
}

/**
 * 技术项取自 apps/api/src/signals/strategies.ts 里各 evaluateX 实际计算的指标：
 * 只有能在底部指标栏开关的（MA / EMA / BOLL / MACD / KDJ / RSI / VOLUME / TD）才挂 indicator，
 * CCI、ADX、BBI、ATR、一目、鳄鱼线、通道类、VPVR 等没有独立开关，只做展示。
 */
export const VIEW_TABS: ViewTab[] = [
  {
    id: 'chart',
    label: '盘面',
    tech: [
      { label: 'K 线主图' },
      { label: 'EMA(5,10,30,60,120)', indicator: 'ema' },
      { label: 'MACD(12,26,9)', indicator: 'macd' },
      { label: '成交量(MA5,MA10)', indicator: 'volume' },
    ],
  },
  {
    id: 'sentiment',
    label: '情绪',
    tech: [
      { label: '智能撑压线（成交密集区 + 摆动高低点）' },
      { label: 'S1 撑压回归 / S2 撑压突破（ADX 市场状态过滤）' },
      { label: 'S3 资金费率极值 + 持仓量变化' },
      { label: 'S4 多空账户比极值' },
    ],
  },
  {
    id: 'A',
    label: '策略 A · 反转共振',
    tech: [
      { label: 'BOLL(20,2)', indicator: 'boll' },
      { label: 'RSI(14)', indicator: 'rsi' },
      { label: 'KDJ(9,3,3)', indicator: 'kdj' },
      { label: 'MACD(12,26,9)', indicator: 'macd' },
      { label: 'CCI(20)' },
      { label: 'ADX(14)' },
      { label: '成交量/MA5', indicator: 'volume' },
    ],
  },
  {
    id: 'B',
    label: '策略 B · 趋势回调',
    tech: [
      { label: 'EMA(20,60)', indicator: 'ema' },
      { label: 'MACD(12,26,9)', indicator: 'macd' },
      { label: 'KDJ(9,3,3)', indicator: 'kdj' },
      { label: '成交量/MA10', indicator: 'volume' },
      { label: 'ADX(14)' },
    ],
  },
  {
    id: 'C',
    label: '策略 C · TD 序列',
    tech: [
      { label: 'TD 结构 9 / 计数 13', indicator: 'td' },
      { label: 'RSI(14)', indicator: 'rsi' },
      { label: 'BOLL(20,2)', indicator: 'boll' },
      { label: 'ATR(14)' },
    ],
  },
  {
    id: 'D',
    label: '策略 D · 趋势分类',
    tech: [
      { label: 'MA(5,20)', indicator: 'ma' },
      { label: 'EMA(12,26)', indicator: 'ema' },
      { label: 'BBI(3,6,12,24)' },
      { label: 'ADX(14)' },
    ],
  },
  {
    id: 'E',
    label: '策略 E · 形态',
    tech: [
      { label: '一目均衡表(9,26,52)' },
      { label: '鳄鱼线(13/8/5)' },
      { label: 'TD 结构 9 / 计数 13', indicator: 'td' },
      { label: 'ATR(14)' },
    ],
  },
  {
    id: 'F',
    label: '策略 F · 通道',
    tech: [
      { label: 'BOLL(20,2)', indicator: 'boll' },
      { label: 'DC 唐奇安(20)' },
      { label: 'KC 肯特纳(EMA20±2ATR)' },
      { label: 'ENE(MA20±2%)' },
      { label: 'SAR(0.02/0.2)' },
    ],
  },
  {
    id: 'G',
    label: '策略 G · 量价',
    tech: [
      { label: 'VPVR 价值区(96根/24桶)' },
      { label: '筹码分布(480根)' },
      { label: '大额成交(3×MA20)', indicator: 'volume' },
      { label: '主力大单(12根放量代理)' },
      { label: '买盘承接占比(12根代理)' },
    ],
  },
];

export const VIEW_IDS: View[] = VIEW_TABS.map((tab) => tab.id);

export const isView = (value: unknown): value is View =>
  typeof value === 'string' && (VIEW_IDS as string[]).includes(value);
