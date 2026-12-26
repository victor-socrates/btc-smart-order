import {
  Activity,
  BarChart3,
  ChartCandlestick,
  ChartLine,
  Gauge,
  Layers,
  ShieldAlert,
  Shapes,
  Sparkles,
  TrendingUp,
  type LucideIcon,
} from 'lucide-react';
import type { IndicatorConfig } from './indicators';
import type { TechId } from '@/features/signals/techInfo';

/** 盘面与策略页的 Tab 定义，localStorage 恢复时也用它做校验 */
export type View =
  | 'chart'
  | 'A'
  | 'B'
  | 'C'
  | 'D'
  | 'E'
  | 'F'
  | 'sentiment'
  | 'K1'
  | 'K2'
  | 'T1'
  | 'T2'
  | 'T3'
  | 'M1'
  | 'M2'
  | 'M3'
  | 'M3L'
  | 'M4'
  | 'M5'
  | 'M6'
  | 'M7'
  | 'M8'
  | 'M9'
  | 'M10'
  | 'M11'
  | 'M12'
  | 'M13'
  | 'M14'
  | 'M15'
  | 'RM'
  | 'TM1'
  | 'TM2'
  | 'TM3'
  | 'TM4'
  | 'TM5'
  | 'TM6'
  | 'MM1'
  | 'MM2'
  | 'MM3'
  | 'MM4';

/** 策略实际用到的技术项；indicator 有值时可在策略页一键开启对应指标 */
export interface TechItem {
  label: string;
  /** 解释卡片的查表 key，情绪 Tab 的说明项没有卡片，可以留空 */
  id?: TechId;
  indicator?: keyof IndicatorConfig;
}

export interface ViewTab {
  id: View;
  label: string;
  icon: LucideIcon;
  /** 悬停时展示技术项解释卡片 */
  tech: TechItem[];
}

/**
 * 技术项取自 apps/api/src/signals/strategies.ts 里各 evaluateX 实际计算的指标：
 * 能在底部指标栏开关的（MA / EMA / MACD / ADX / 一目均衡表 / 鳄鱼线 / SAR / BOLL / DC / KC / ENE / ATR / KDJ / RSI / CCI / TD / VPVR / VOLUME / MAVOL）才挂 indicator，
 * BBI、筹码、大单、承接占比等没有独立图表开关，只做展示。
 */
export const VIEW_TABS: ViewTab[] = [
  {
    id: 'chart',
    label: '盘面',
    icon: ChartCandlestick,
    tech: [
      { label: 'K 线主图', id: 'kline' },
      { label: 'EMA(5,10,30,60,120)', id: 'ema', indicator: 'ema' },
      { label: 'MACD(12,26,9)', id: 'macd', indicator: 'macd' },
      { label: '成交量(MA5,MA10)', id: 'volume', indicator: 'volume' },
    ],
  },
  {
    id: 'A',
    label: '策略 A · 区间波段',
    icon: Activity,
    tech: [
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
      { label: 'ADX(14) · 区间过滤', id: 'adx', indicator: 'adx' },
      { label: 'ATR(14) · 区间宽度 / 止损缓冲', id: 'atr', indicator: 'atr' },
      { label: '区间上下沿（144 根高低点）' },
    ],
  },
  {
    id: 'B',
    label: '策略 B · 趋势回调',
    icon: TrendingUp,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: 'MACD(12,26,9)', id: 'macd', indicator: 'macd' },
      { label: 'KDJ(9,3,3)', id: 'kdj', indicator: 'kdj' },
      { label: '成交量/MA10', id: 'volume', indicator: 'volume' },
      { label: 'ADX(14)', id: 'adx', indicator: 'adx' },
    ],
  },
  {
    id: 'C',
    label: '策略 C · 均线同向突破',
    icon: ChartLine,
    tech: [
      { label: 'MA(5,20)', id: 'ma', indicator: 'ma' },
      { label: 'EMA(12,26)', id: 'ema', indicator: 'ema' },
      { label: 'BBI(3,6,12,24)', id: 'bbi' },
      { label: 'ADX(14)', id: 'adx', indicator: 'adx' },
    ],
  },
  {
    id: 'D',
    label: '策略 D · 形态',
    icon: Shapes,
    tech: [
      { label: '一目均衡表(9,26,52)', id: 'ichimoku', indicator: 'ichimoku' },
      { label: '鳄鱼线(13/8/5)', id: 'alligator', indicator: 'alligator' },
      { label: 'TD 结构 9 / 计数 13', id: 'td', indicator: 'td' },
      { label: 'ATR(14)', id: 'atr', indicator: 'atr' },
    ],
  },
  {
    id: 'E',
    label: '策略 E · 通道',
    icon: Layers,
    tech: [
      { label: 'BOLL(20,2)', id: 'boll', indicator: 'boll' },
      { label: 'DC 唐奇安(20)', id: 'dc', indicator: 'dc' },
      { label: 'KC 肯特纳(EMA20±2ATR)', id: 'kc', indicator: 'kc' },
      { label: 'ENE(MA20±2%)', id: 'ene', indicator: 'ene' },
      { label: 'SAR(0.02/0.2)', id: 'sar', indicator: 'sar' },
    ],
  },
  {
    id: 'F',
    label: '策略 F · 量价',
    icon: BarChart3,
    tech: [
      { label: 'VPVR 价值区(96根/24桶)', id: 'vpvr', indicator: 'vpvr' },
      { label: '筹码分布(480根)', id: 'chips' },
      { label: '大额成交(3×MA20)', id: 'bigTrade', indicator: 'volume' },
      { label: '主力大单(12根放量代理)', id: 'mainMoney' },
      { label: '买盘承接占比(12根代理)', id: 'depth' },
    ],
  },
  {
    id: 'sentiment',
    label: '情绪',
    icon: Gauge,
    tech: [
      { label: '智能撑压线（成交密集区 + 摆动高低点）' },
      { label: 'S1 撑压回归 / S2 撑压突破（ADX 市场状态过滤）' },
      { label: 'S3 资金费率极值 + 持仓量变化' },
      { label: 'S4 多空账户比极值' },
    ],
  },
  {
    id: 'K1',
    label: 'KDJ 双周期拐点共振',
    icon: Sparkles,
    tech: [
      { label: 'KDJ(9,3,3) · 15m + 1h', id: 'kdj', indicator: 'kdj' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'K2',
    label: '恐惧指数极值确认',
    icon: Gauge,
    tech: [
      { label: '恐惧指数(日线 0–100)', id: 'fearGreed' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'T1',
    label: 'EMA 双均线趋势反手',
    icon: TrendingUp,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'T2',
    label: 'MA 双均线趋势反手',
    icon: TrendingUp,
    tech: [
      { label: 'MA(50,1280) · 15m MA50 × 4H MA80', id: 'ma', indicator: 'ma' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'T3',
    label: '均线滞回带 / 周期对照',
    icon: TrendingUp,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线（对照含 4H EMA100）', id: 'ema', indicator: 'ema' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'M1',
    label: 'M1 · 经典等距马丁 2x',
    icon: ShieldAlert,
    tech: [{ label: 'K 线主图（仅已收盘）', id: 'kline' }],
  },
  {
    id: 'M2',
    label: 'M2 · 软马丁等距 1.5x',
    icon: ShieldAlert,
    tech: [{ label: 'K 线主图（仅已收盘）', id: 'kline' }],
  },
  {
    id: 'M3L',
    label: 'M3L · 固定做多 · ATR(14) 动态间距 2x 摊平 · 硬止损（无趋势过滤）',
    icon: ShieldAlert,
    tech: [
      { label: 'ATR(14)', id: 'atr', indicator: 'atr' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'M3',
    label: 'M3 · 多空双向 · EMA50/80 定向 · ATR(14) 动态间距 2x 摊平 · 硬止损',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: 'ATR(14)', id: 'atr', indicator: 'atr' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'M4',
    label: 'M4 · EMA50/80 趋势过滤 · 1% 等距 2x 摊平 · 无硬止损 · 止盈续单重判方向',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'M5',
    label: 'M5 · M4 基础 + EMA50/80 金叉死叉反手 · 硬止损',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'M6',
    label: 'M6 · M4 基础 + C2 放量突破反向止损（量比≥4×）· 硬止损',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: 'KDJ(9,3,3) · 突破过滤', id: 'kdj', indicator: 'kdj' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'M7',
    label: 'M7 · M4 基础 + C6 强档突破反向止损（量比≥6×）· 硬止损',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: 'KDJ(9,3,3) · 突破过滤', id: 'kdj', indicator: 'kdj' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'M8',
    label: 'M8 · M4 基础 + 趋势市反向止损（四档趋势口径，下一根 15m 按 EMA50/80 重判方向与开仓时机）· 硬止损',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: 'ADX(14) + DI · 趋势强度与方向', id: 'adx', indicator: 'adx' },
      { label: 'RSI(14) · 两段式确认', id: 'rsi', indicator: 'rsi' },
      { label: '成交量 / 量比', id: 'volume', indicator: 'volume' },
      { label: 'ATR(14) · 波动扩张', id: 'atr', indicator: 'atr' },
      { label: 'OBV / 24h VWAP（趋势确认）' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'M9',
    label: 'M9 · M5 基础 + 标准 6 趋势确认（VWAP 1.0%）· 止盈续单重判方向',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: '成交量 / OBV / 24h VWAP（标准 6 放宽至 1.0%）', id: 'volume', indicator: 'volume' },
      { label: 'ATR(14) · 波动扩张', id: 'atr', indicator: 'atr' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'M10',
    label: 'M10 · M5 基础 + BOLL 带宽分位≥60% 切 1.5x 软马丁 / 否则 2x',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: 'BOLL(20,2) · 带宽分位（仅选本轮倍率）', id: 'boll', indicator: 'boll' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'M11',
    label: 'M11 · M9 基础 + BOLL 带宽分位≥60% 切 1.5x 软马丁 / 否则 2x',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: '成交量 / OBV / 24h VWAP（标准 6 放宽至 1.0%）', id: 'volume', indicator: 'volume' },
      { label: 'ATR(14) · 波动扩张', id: 'atr', indicator: 'atr' },
      { label: 'BOLL(20,2) · 带宽分位（仅选本轮倍率）', id: 'boll', indicator: 'boll' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'M12',
    label: 'M12 · M9 基础 + 标准 6 放宽确认（VWAP 0.7%）+ BOLL 分位≥50% 切 1.9x / 2x',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: '成交量 / OBV / 24h VWAP（标准 6 放宽至 0.7%）', id: 'volume', indicator: 'volume' },
      { label: 'ATR(14) · 波动扩张', id: 'atr', indicator: 'atr' },
      { label: 'BOLL(20,2) · 带宽分位（仅选本轮倍率）', id: 'boll', indicator: 'boll' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'M13',
    label: 'M13 · 评分极值防守：标准 6 确认 VWAP 4.5% + 趋势市反手 1.0% + BOLL≥40% 切 1.8x/1.9x 且止盈 ×1.2 · 8 层 · 0.7% 间距 · 止盈 0.6% / 硬止损 5%',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: 'BOLL(20,2) · 带宽分位（倍率切换与反手过滤）', id: 'boll', indicator: 'boll' },
      { label: '成交量 / 24h VWAP / OBV · 标准 6 确认', id: 'volume', indicator: 'volume' },
      { label: 'ATR(14) · 波动扩张', id: 'atr', indicator: 'atr' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'M14',
    label: 'M14 · 均衡旗舰：标准 6 确认 VWAP 4.5% + 趋势市反手 1.5% + BOLL≥80% 切 1.7x/1.9x 且止盈 ×1.2 · 8 层 · 0.6% 间距 · 止盈 0.6% / 硬止损 5%',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: 'BOLL(20,2) · 带宽分位（倍率切换与反手过滤）', id: 'boll', indicator: 'boll' },
      { label: '成交量 / 24h VWAP / OBV · 标准 6 确认', id: 'volume', indicator: 'volume' },
      { label: 'ATR(14) · 波动扩张', id: 'atr', indicator: 'atr' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'M15',
    label: 'M15 · 高收益：标准 6 确认 VWAP 3.5% + 趋势市反手 1.5% + BOLL≥80% 切 1.7x/1.9x · 8 层 · 0.6% 间距 · 止盈 0.6% / 硬止损 5%',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA50 实线 + 4H EMA80 虚线', id: 'ema', indicator: 'ema' },
      { label: 'BOLL(20,2) · 带宽分位（倍率切换与反手过滤）', id: 'boll', indicator: 'boll' },
      { label: '成交量 / 24h VWAP / OBV · 标准 6 确认', id: 'volume', indicator: 'volume' },
      { label: 'ATR(14) · 波动扩张', id: 'atr', indicator: 'atr' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'RM',
    label: '状态机马丁格尔 · 4H 趋势 + 资金费门控',
    icon: ShieldAlert,
    tech: [
      { label: 'EMA(50,200) · 4H 趋势方向', id: 'ema', indicator: 'ema' },
      { label: 'ADX(14) · 4H 趋势强度', id: 'adx', indicator: 'adx' },
      { label: 'BOLL(20,2) · 15m 入场与 4H 带宽分位', id: 'boll', indicator: 'boll' },
      { label: 'ATR(14) · 1h 补仓间距', id: 'atr', indicator: 'atr' },
      { label: '成交量 / 前 32 根高低点 · SFP 与量比', id: 'volume', indicator: 'volume' },
      { label: '资金费率 8h · 升档 / 逆风门控', id: 'kline' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'TM1',
    label: 'TM1 · 图示基础版 1.5x',
    icon: ShieldAlert,
    tech: [
      { label: 'EMA(200) · 4H 收盘定方向', id: 'ema', indicator: 'ema' },
      { label: 'BOLL(20,2) · 15m 实体破轨', id: 'boll', indicator: 'boll' },
      { label: 'RSI(14) · 15m 超买超卖', id: 'rsi', indicator: 'rsi' },
      { label: '1H ATR(14) · 动态加仓间距', id: 'atr', indicator: 'atr' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'TM2',
    label: 'TM2 · 斐波那契 1-1-2-3-5',
    icon: ShieldAlert,
    tech: [
      { label: 'EMA(200) · 4H 收盘定方向', id: 'ema', indicator: 'ema' },
      { label: 'BOLL(20,2) · 15m 实体破轨', id: 'boll', indicator: 'boll' },
      { label: 'RSI(14) · 15m 超买超卖', id: 'rsi', indicator: 'rsi' },
      { label: '1H ATR(14) · 动态加仓间距', id: 'atr', indicator: 'atr' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'TM3',
    label: 'TM3 · 中轨回归 1.4x',
    icon: ShieldAlert,
    tech: [
      { label: 'EMA(200) · 4H 收盘定方向', id: 'ema', indicator: 'ema' },
      { label: 'BOLL(20,2) · 15m 破轨 + 中轨回归离场', id: 'boll', indicator: 'boll' },
      { label: 'RSI(14) · 15m 超买超卖', id: 'rsi', indicator: 'rsi' },
      { label: '1H ATR(14) · 动态加仓间距', id: 'atr', indicator: 'atr' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'TM4',
    label: 'TM4 · 中轨回归 1.3x',
    icon: ShieldAlert,
    tech: [
      { label: 'EMA(200) · 4H 收盘定方向', id: 'ema', indicator: 'ema' },
      { label: 'BOLL(20,2) · 15m 破轨 + 中轨回归离场', id: 'boll', indicator: 'boll' },
      { label: 'RSI(14) · 15m 超买超卖', id: 'rsi', indicator: 'rsi' },
      { label: '1H ATR(14) · 动态加仓间距', id: 'atr', indicator: 'atr' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'TM5',
    label: 'TM5 · EMA50/200 + ADX 共振',
    icon: ShieldAlert,
    tech: [
      { label: 'EMA(50,200) · 4H 趋势方向', id: 'ema', indicator: 'ema' },
      { label: 'ADX(14) · 4H 趋势 / 震荡判定', id: 'adx', indicator: 'adx' },
      { label: 'BOLL(20,2) · 15m 破轨 + 中轨回归离场', id: 'boll', indicator: 'boll' },
      { label: 'RSI(14) · 15m 超买超卖', id: 'rsi', indicator: 'rsi' },
      { label: '1H ATR(14) · 动态加仓间距', id: 'atr', indicator: 'atr' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'TM6',
    label: 'TM6 · 1H 确认中轨回归',
    icon: ShieldAlert,
    tech: [
      { label: 'EMA(50,200) · 4H 趋势方向', id: 'ema', indicator: 'ema' },
      { label: 'ADX(14) · 4H 趋势 / 震荡判定', id: 'adx', indicator: 'adx' },
      { label: 'BOLL(20,2) · 1H 破轨 + 15m 中轨回归离场', id: 'boll', indicator: 'boll' },
      { label: 'RSI(14) · 1H 超买超卖', id: 'rsi', indicator: 'rsi' },
      { label: '1H ATR(14) · 动态加仓间距', id: 'atr', indicator: 'atr' },
      { label: 'K 线主图（仅已收盘）', id: 'kline' },
    ],
  },
  {
    id: 'MM1',
    label: 'MM1 · P3 基准',
    icon: Layers,
    tech: [
      { label: '15m EMA20 × 4H EMA50 · 方向过滤', id: 'ema', indicator: 'ema' },
      { label: '标准 6 确认（VWAP 1.2% + OBV + ATR%）' },
      { label: 'BOLL(20,2) 带宽分位 · 80% 阈值', id: 'boll', indicator: 'boll' },
      { label: '5 层 × 固定 0.9% 间距 × 固定 0.8% 止盈', id: 'atr', indicator: 'atr' },
      { label: '月度已实现盈亏 + 月末市值权益', id: 'kline' },
    ],
  },
  {
    id: 'MM2',
    label: 'MM2 · P3-Elite 收益增强',
    icon: Layers,
    tech: [
      { label: '15m EMA20 × 4H EMA50 · 方向过滤', id: 'ema', indicator: 'ema' },
      { label: '标准 6 确认（VWAP 1.2% + OBV + ATR%）' },
      { label: 'BOLL(20,2) 带宽分位 · 50% 阈值', id: 'boll', indicator: 'boll' },
      { label: '5 层 × 固定 1.1% 间距 × 固定 0.8% 止盈', id: 'atr', indicator: 'atr' },
      { label: '月度已实现盈亏 + 月末市值权益', id: 'kline' },
    ],
  },
  {
    id: 'MM3',
    label: 'MM3 · P3-Plus 高收益',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA20 × 4H EMA50 · 方向过滤', id: 'ema', indicator: 'ema' },
      { label: '标准 6 确认（VWAP 1.2% + OBV + ATR%）' },
      { label: 'BOLL(20,2) 带宽分位 · 60% 阈值', id: 'boll', indicator: 'boll' },
      { label: '5 层 × 固定 0.9% 间距 × 固定 0.8% 止盈', id: 'atr', indicator: 'atr' },
      { label: '月度已实现盈亏 + 月末市值权益', id: 'kline' },
    ],
  },
  {
    id: 'MM4',
    label: 'MM4 · P3-Max 极致收益',
    icon: ShieldAlert,
    tech: [
      { label: '15m EMA20 × 4H EMA50 · 方向过滤', id: 'ema', indicator: 'ema' },
      { label: '标准 6 确认（VWAP 1.2% + OBV + ATR%）' },
      { label: 'BOLL(20,2) 带宽分位 · 60% 阈值', id: 'boll', indicator: 'boll' },
      { label: '4 层 × 固定 0.9% 间距 × 固定 0.8% 止盈', id: 'atr', indicator: 'atr' },
      { label: '月度已实现盈亏 + 月末市值权益', id: 'kline' },
    ],
  },
];

export const VIEW_IDS: View[] = VIEW_TABS.map((tab) => tab.id);

/** M3 及其子策略：二级导航归为一组，三级导航展开固定做多 / 多空双向 */
export const MARTINGALE_M3_FAMILY: View[] = ['M3L', 'M3'];

/** M4 及其子策略：二级导航归为一组，三级导航再展开到具体方案 */
export const MARTINGALE_M4_FAMILY: View[] = [
  'M4',
  'M5',
  'M6',
  'M7',
  'M8',
  'M9',
  'M10',
  'M11',
  'M12',
  'M13',
  'M14',
  'M15',
];

export interface MartingaleNavGroup {
  id: string;
  label: string;
  views: View[];
}

/** 合约马丁格尔二级导航：M1 / M2 独立，M3 与固定做多归入「M3 系列」，M4 与全部变体归入「M4 系列」 */
export const MARTINGALE_NAV_GROUPS: MartingaleNavGroup[] = [
  { id: 'M1', label: 'M1 · 经典等距马丁 2x', views: ['M1'] },
  { id: 'M2', label: 'M2 · 软马丁等距 1.5x', views: ['M2'] },
  {
    id: 'M3-family',
    label: 'M3 系列 · ATR 间距',
    views: MARTINGALE_M3_FAMILY,
  },
  {
    id: 'M4-family',
    label: 'M4 系列 · 趋势过滤及 11 个变体',
    views: MARTINGALE_M4_FAMILY,
  },
];

/** 一级分类：盘面 + 九个分类，第二行展示该分类下的策略页 / 方案页 */
export type ViewGroupId =
  | 'chart'
  | 'trend'
  | 'channel'
  | 'shape'
  | 'volume'
  | 'sentiment'
  | 'kdj'
  | 'fearGreed'
  | 'martingale'
  | 'regimeMartingale'
  | 'trendResonance'
  | 'monthlyMartingale';

export interface ViewGroup {
  id: ViewGroupId;
  label: string;
  /** 该分类下的视图；盘面只有自己，不显示第二行 */
  views: View[];
}

/**
 * 分类归属按策略 meta：趋势分类 = A/B/C、通道 = E、形态 = D、量价 = F，
 * 情绪单独一页，KDJ 双周期拐点共振与恐惧指数极值确认各自单独一档。
 * meta 里没有「分类」字段，A、B 的名称分别是「区间波段」
 * 与「趋势回调」，这里只按归属并入趋势分类，不改策略自身名称。
 */
export const VIEW_GROUPS: ViewGroup[] = [
  { id: 'chart', label: '盘面', views: ['chart'] },
  {
    id: 'trend',
    label: '一、趋势分类',
    views: ['A', 'B', 'C', 'T1', 'T2', 'T3'],
  },
  { id: 'channel', label: '二、通道', views: ['E'] },
  { id: 'shape', label: '三、形态', views: ['D'] },
  { id: 'volume', label: '四、量价', views: ['F'] },
  { id: 'sentiment', label: '五、情绪', views: ['sentiment'] },
  { id: 'kdj', label: '六、KDJ 双周期拐点共振', views: ['K1'] },
  { id: 'fearGreed', label: '七、恐惧指数极值确认', views: ['K2'] },
  {
    id: 'martingale',
    label: '八、合约马丁格尔',
    views: ['M1', 'M2', 'M3L', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9', 'M10', 'M11', 'M12', 'M13', 'M14', 'M15'],
  },
  {
    id: 'regimeMartingale',
    label: '九、状态机马丁格尔',
    views: ['RM'],
  },
  {
    id: 'trendResonance',
    label: '十、多周期趋势共振马丁',
    views: ['TM1', 'TM2', 'TM3', 'TM4', 'TM5', 'TM6'],
  },
  {
    id: 'monthlyMartingale',
    label: '十一、月度马丁',
    views: ['MM1', 'MM2', 'MM3', 'MM4'],
  },
];

/** 某个视图属于哪个分类；未知视图回落到盘面 */
export function groupOfView(view: View): ViewGroup {
  return VIEW_GROUPS.find((group) => group.views.includes(view)) ?? VIEW_GROUPS[0];
}

export const isView = (value: unknown): value is View =>
  typeof value === 'string' && (VIEW_IDS as string[]).includes(value);
