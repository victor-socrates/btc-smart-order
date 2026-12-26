import type { GuideRegime } from '@/features/strategy-guide/guideDocs';
import type { ExitMode } from '@/types/backtest';
import type {
  KdjRiskSummary,
  MartingaleScheme,
  RegimeMartingaleResponse,
  TrendResonanceResponse,
  TrendResonanceScheme,
  MonthlyMartingaleResponse,
  MonthlyMartingaleScheme,
} from '@/types/custom';

/** 策略总流程的阶段：数据 → 过滤 → 开仓 → 平仓 → 执行口径 */
export type FlowStage = '数据' | '过滤' | '开仓' | '平仓' | '执行';

export interface FlowStep {
  stage: FlowStage;
  items: string[];
}

export interface StrategyBase {
  key: string;
  label: string;
  regime: GuideRegime;
  description: string;
  /** 数据输入：15m 已收盘 K 线之外还要用到的数据 */
  data: string[];
}

export const SUMMARY_GROUPS: { id: string; label: string; keys: string[] }[] = [
  { id: 'trend', label: '一、趋势分类', keys: ['A', 'B', 'C', 'T1', 'T2', 'T3'] },
  { id: 'channel', label: '二、通道', keys: ['E'] },
  { id: 'shape', label: '三、形态', keys: ['D'] },
  { id: 'volume', label: '四、量价', keys: ['F'] },
  { id: 'sentiment', label: '五、情绪', keys: ['S1', 'S2', 'S3', 'S4', 'COMBO'] },
  { id: 'kdj', label: '六、KDJ 双周期拐点共振', keys: ['K1'] },
  { id: 'fearGreed', label: '七、恐惧指数极值确认', keys: ['K2'] },
  {
    id: 'martingale',
    label: '八、合约马丁格尔',
    keys: ['M1', 'M2', 'M3L', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9', 'M10', 'M11', 'M12', 'M13', 'M14', 'M15'],
  },
  {
    id: 'regimeMartingale',
    label: '九、状态机马丁格尔',
    keys: ['RM'],
  },
  {
    id: 'trendResonance',
    label: '十、多周期趋势共振马丁',
    keys: ['TM1', 'TM2', 'TM3', 'TM4', 'TM5', 'TM6'],
  },
  {
    id: 'monthlyMartingale',
    label: '十一、月度马丁',
    keys: ['MM1', 'MM2', 'MM3', 'MM4'],
  },
];

const KLINE_DATA = '15m 已收盘 K 线（OHLCV），只用已收盘数据、盘中不触发';

/**
 * 各策略的基础信息与数据来源，规则 / 离场 / 回测结果以接口返回为准；
 * 文案对齐 apps/api/src/signals/strategies.ts、sentiment-backtest.service.ts、
 * kdj-resonance.service.ts，接口未返回时也能先看到流程骨架。
 */
export const STRATEGY_BASES: Record<string, StrategyBase> = {
  A: {
    key: 'A',
    label: '策略 A · 区间波段',
    regime: 'range',
    description:
      '把行情切成有边界、有持续时间的震荡区间：ADX(14)<25 时以最近 144 根（36h）高低点为上下沿，至少持续 16 根且上下沿都被触碰过才交易；前一根边界受阻收回、当根收盘越过前高/前低时入场，止盈取 52% 区间高度（略过中轴），反向确认时反手，收盘突破边界 ±0.2×ATR 区间失效。',
    data: [KLINE_DATA],
  },
  B: {
    key: 'B',
    label: '策略 B · 趋势回调',
    regime: 'trend',
    description:
      '顺着趋势等回调：15m EMA50 × 4H EMA80 定方向，回踩 15m EMA50 不破 + MACD 零轴上二次金叉 + 量能放大时顺势进场；空头排列做空镜像条件。',
    data: [KLINE_DATA],
  },
  C: {
    key: 'C',
    label: '策略 C · 均线同向突破',
    regime: 'trend',
    description:
      'MA(5,20)、EMA(12,26)、BBI(3,6,12,24) 三个趋势系统同向多头且出现上穿做多；同向空头且出现下穿做空；ADX ≥ 18 且趋势市才进场。',
    data: [KLINE_DATA],
  },
  D: {
    key: 'D',
    label: '策略 D · 形态',
    regime: 'trend',
    description:
      '一目均衡表、鳄鱼线、TD 序列三项投票，同向命中 ≥2 且本根有新变化才进场。',
    data: [KLINE_DATA],
  },
  E: {
    key: 'E',
    label: '策略 E · 通道',
    regime: 'trend',
    description:
      'BOLL / 唐奇安 / 肯特纳 / ENE / SAR 五个通道系统一起盯突破，≥2 项成立且本根有新突破才顺势进场。',
    data: [KLINE_DATA],
  },
  F: {
    key: 'F',
    label: '策略 F · 量价',
    regime: 'both',
    description:
      'VPVR、筹码、大额成交、主力大单、承接深度五项投票，做多看多侧、做空看空侧，≥3 项且有新变化才进场。',
    data: [KLINE_DATA],
  },
  S1: {
    key: 'S1',
    label: 'S1 · 撑压回归',
    regime: 'range',
    description:
      '价格下探到强支撑并收回、或上冲强压力后回落，同时成交量放大到 20 根均量 1.5 倍时反向进场，博取区间内的回归。',
    data: [
      '15m 已收盘 K 线',
      '智能撑压线：回看 480 根 / 72 桶，只用当根之前的数据，最多 8 根或放量时重算',
    ],
  },
  S2: {
    key: 'S2',
    label: 'S2 · 撑压突破',
    regime: 'trend',
    description:
      '收盘放量突破强压力（或跌破强支撑）且成交量达到 20 根均量 1.8 倍时顺势进场，跟随突破方向。',
    data: [
      '15m 已收盘 K 线',
      '智能撑压线：回看 480 根 / 72 桶，只用当根之前的数据，最多 8 根或放量时重算',
    ],
  },
  S3: {
    key: 'S3',
    label: 'S3 · 资金费率极值',
    regime: 'range',
    description:
      '资金费率进入近 30 天极高分位说明多头付费拥挤，且持仓量仍在上升时反向做空；极低分位且持仓量下降时反向做多。',
    data: [
      '15m 已收盘 K 线',
      '资金费率历史（8 小时结算，2025-01-01 起：Binance 补齐早期 + OKX 近期） + 日线持仓量（约 180 天）',
    ],
  },
  S4: {
    key: 'S4',
    label: 'S4 · 多空账户比极值',
    regime: 'range',
    description:
      '多空账户比冲到近 30 日极值说明散户账户一边倒，次日反向进场，博取情绪修复。',
    data: ['15m 已收盘 K 线', 'OKX 多空账户比日线（接口约 180 天）'],
  },
  COMBO: {
    key: 'COMBO',
    label: '情绪 · 综合（S1–S4 投票）',
    regime: 'both',
    description:
      '把 S1–S4 在同一根 15m K 线上各压成 −1 / 0 / +1 三态投票，按 17 种候选规则组合，全周期单段回测后按净盈亏排名；综合本身不再额外加市况闸门。',
    data: ['15m 已收盘 K 线', 'S1–S4 逐根方向票（S3 有效 32 根 / S4 有效 96 根）'],
  },
  K1: {
    key: 'K1',
    label: 'KDJ 双周期拐点共振',
    regime: 'both',
    description:
      '15 分钟 KDJ 拐点定方向，1 小时 KDJ 拐点做同向确认，再叠加 J 同向拐头；不设市况过滤，震荡市与趋势市都照常开仓与反手，按 A / B / C 三档单向共振口径（15m 收盘比 1h 晚 0 / 0~1 / 0~2 根）回测。仅保留反手模式（默认无止损止盈超时，反向共振即反手），支持 1x / 3x / 5x / 8x / 10x 杠杆（默认 5x）并可选逐仓 / 全仓保证金模式（默认逐仓，选择本地记忆）：每笔保证金固定 10,000 USDT，开仓名义 = 10,000 × 杠杆；逐仓按开仓价与维持保证金率 0.5% 计算固定强平价，全仓以账户 100,000 USDT 权益共同担保并按净值与已计资金费逐根重算强平价。另提供 6 套可切换风控方案（现状 / ATR 2×、2.5× 固定止损 / 固定 5% 止损 / 1h EMA200 趋势过滤 / 趋势过滤+ATR 2.5× 止损），并展示剔除前 5 大盈利后的净盈亏与前 5 大盈利占比。',
    data: [
      '15m 已收盘 K 线（交易） + 1h 已收盘 K 线（确认）',
      'KDJ(9,3,3)：两端只用收盘时间不晚于开仓时刻的 K 线',
      '杠杆 1x / 3x / 5x / 8x / 10x（默认 5x，选择保存在浏览器本地）',
      '保证金模式 逐仓 / 全仓（默认逐仓，选择保存在浏览器本地）',
      '风控方案 6 套（默认现状，选择保存在浏览器本地）',
    ],
  },
  T1: {
    key: 'T1',
    label: 'EMA 双均线趋势反手',
    regime: 'both',
    description:
      '每根已收盘 15m 用收盘价计算 15m EMA50，慢线取最近已收盘 4H K 线计算的 4H EMA80（盘中不变）：15m EMA50 ≥ 4H EMA80 目标方向做多，< 目标方向做空，始终在场。方向翻转时当根 15m 收盘价平旧仓并立刻反向开新仓（反手模式），不设止损、止盈与超时；不设市况过滤。支持 1x / 3x / 5x / 8x / 10x 杠杆（默认 5x）与逐仓 / 全仓保证金模式（默认逐仓，选择本地记忆）：每笔保证金固定 10,000 USDT，开仓名义 = 10,000 × 杠杆；逐仓按开仓价与维持保证金率 0.5% 计算固定强平价，全仓以账户 100,000 USDT 权益共同担保并按净值与已计资金费逐根重算强平价。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（按收盘价成交与逐根回放）',
      '15m EMA50 / 4H EMA80：每根已收盘 15m 对比最近已收盘 4H K 线，只用当时及之前已收盘数据',
      '杠杆 1x / 3x / 5x / 8x / 10x（默认 5x，选择保存在浏览器本地）',
      '保证金模式 逐仓 / 全仓（默认逐仓，选择保存在浏览器本地）',
    ],
  },
  T2: {
    key: 'T2',
    label: 'MA 双均线趋势反手',
    regime: 'both',
    description:
      'T1（EMA 双均线趋势反手）的子策略变种：唯一区别是把方向均线从 15m EMA50 × 4H EMA80 换成 15m MA50 × 4H MA80（简单移动平均）。每根已收盘 15m 用收盘价计算 15m MA50，慢线取最近已收盘 4H K 线计算的 4H MA80（盘中不变）：15m MA50 ≥ 4H MA80 目标方向做多，< 目标方向做空，始终在场；方向翻转时当根 15m 收盘价平旧仓并立刻反向开新仓（反手模式），不设止损、止盈与超时；不设市况过滤。支持 1x / 3x / 5x / 8x / 10x 杠杆（默认 5x）与逐仓 / 全仓保证金模式（默认逐仓，与 T1 共用本地记忆）：每笔保证金固定 10,000 USDT，开仓名义 = 10,000 × 杠杆；逐仓按开仓价与维持保证金率 0.5% 计算固定强平价，全仓以账户 100,000 USDT 权益共同担保并按净值与已计资金费逐根重算强平价。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（按收盘价成交与逐根回放）',
      '15m MA50 / 4H MA80：每根已收盘 15m 对比最近已收盘 4H K 线，只用当时及之前已收盘数据',
      '杠杆 1x / 3x / 5x / 8x / 10x（默认 5x，与 T1 共用浏览器本地记忆）',
      '保证金模式 逐仓 / 全仓（默认逐仓，与 T1 共用浏览器本地记忆）',
    ],
  },
  T3: {
    key: 'T3',
    label: '均线滞回带 / 周期对照',
    regime: 'both',
    description:
      'T1/T2 的改进对照：用滞回带或改变均线周期来降低换手与手续费。固定 6 组候选在同一段历史横向比较：15m EMA50 × 4H EMA80 无滞回（基线）、同组合滞回 0.25% / 0.5% / 0.8%、15m EMA50 × 4H EMA100 滞回 0.75%、15m EMA25 × 4H EMA100 快线加速无滞回。滞回带规则：快线 > 慢线 × (1 + 带宽) 才做多、快线 < 慢线 × (1 − 带宽) 才做空，带内维持上一根方向；仍始终在场、方向翻转即反手、无止损止盈超时、不设市况过滤。对照页同时展示笔数、扣费前毛利、手续费、资金费、净盈亏与最大回撤，并明确标注参数敏感性 / 样本内过拟合风险。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（按收盘价成交与逐根回放）',
      '15m EMA50 × 4H EMA80/100、15m EMA25 × 4H EMA100 与 0% / 0.25% / 0.5% / 0.8% 滞回带，全部只用当时及之前已收盘数据',
      '扣费前毛利 = 已平仓方向盈亏（未扣手续费与资金费）；手续费 = 笔数 × 双边手续费',
      '杠杆 1x / 3x / 5x / 8x / 10x；逐仓 / 全仓（与 T1 / T2 共用浏览器本地记忆）',
    ],
  },
  K2: {
    key: 'K2',
    label: '恐惧指数极值确认',
    regime: 'both',
    description:
      '纯粹按 alternative.me 每日恐惧贪婪指数的阈值开单（极度恐惧只做多、极度贪婪只做空），不加任何 K 线确认、冷却期或其他过滤条件；每根已收盘 15m K 线都按当天指数检查，极端区间内空仓即按收盘价成交，不设每日限流。六档阈值（10/90、15/85、20/80、25/75、30/70、35/65）在同一段历史上回测对比，按胜率最高（优先 30 笔以上）落地，并标注样本量与过拟合风险。',
    data: ['15m 已收盘 K 线（按收盘价成交与逐根回放）', 'alternative.me 每日恐惧贪婪指数（0–100，UTC 00:00 生效，2025-01-01 起全部日度点）'],
  },
  M1: {
    key: 'M1',
    label: 'M1 · 经典等距 2x 马丁',
    regime: 'both',
    description:
      '固定做多：价格相对持仓均价每下跌 1% 按上一层 2 倍名义加仓，最多 5 层，均价 + 0.8% 固定止盈；无硬止损，靠 10x 逐仓强平兜底。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根仅预热）',
      '固定 1% 间距：相对当前持仓均价下跌 1% 触发下一层加仓',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  M2: {
    key: 'M2',
    label: 'M2 · 温和 1.5x 等距马丁',
    regime: 'both',
    description:
      '软马丁：同样相对持仓均价每下跌 1% 加仓、最多 5 层，加仓倍数降为 1.5x，+0.8% 止盈、无硬止损；同样保证金预算下首单名义更大、摊低均价更少。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根仅预热）',
      '固定 1% 间距：相对当前持仓均价下跌 1% 触发下一层加仓',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  M3: {
    key: 'M3',
    label: 'M3 · ATR 动态间距 2x 马丁（多空双向）',
    regime: 'both',
    description:
      '间距按上一根已收盘 15m 的 ATR(14) 动态调整，方向按 15m EMA50 × 4H EMA80 趋势过滤（多空双向）：价格相对持仓均价不利变动所选倍数×ATR（页面可选 2 / 3 / 4 / 6 / 8 / 10×，默认 2×ATR）才按 2x 名义加仓，最多 5 层，多头均价 + 0.8% / 空头均价 − 0.8% 固定止盈，并设相对持仓均价反向 5% 硬止损。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根仅预热）',
      '15m EMA50 × 4H EMA80：只在开首单那根收盘判定多空方向（4H EMA80 取最近一根已收盘 4H K 线）',
      'ATR(14)：只取上一根已收盘 15m 的值，页面可选 2 / 3 / 4 / 6 / 8 / 10× 作为动态加仓间距（默认 2×）',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  M3L: {
    key: 'M3L',
    label: 'M3L · ATR 动态间距 2x 马丁（固定做多）',
    regime: 'both',
    description:
      'M3 的固定做多子策略、M1 经典马丁的变体：方向参考 M1 固定做多、不做趋势过滤；保留 M3 的动态间距（页面可选 2 / 3 / 4 / 6 / 8 / 10×ATR(14)，默认 2×）、2x 加仓、最多 5 层、多头均价 + 0.8% 固定止盈与相对持仓均价反向 5% 硬止损。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根仅预热）',
      '固定做多：不做 EMA 趋势过滤，空仓时按下一根已收盘 15m 收盘价开首单',
      'ATR(14)：只取上一根已收盘 15m 的值，页面可选 2 / 3 / 4 / 6 / 8 / 10× 作为动态加仓间距（默认 2×）',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  M4: {
    key: 'M4',
    label: 'M4 · EMA 无止损马丁 2x',
    regime: 'both',
    description:
      '在经典 2x 等距马丁上加 15m EMA50 × 4H EMA80 趋势过滤：15m EMA50 ≥ 4H EMA80 只做多、否则只做空；多头相对均价每跌 1%、空头每涨 1% 按 2x 加仓，最多 5 层，止盈 ±0.8%，无硬止损。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根仅预热）',
      '15m EMA50 / 4H EMA80：只在开首单那根收盘判定方向',
      '固定 1% 间距：多头相对均价下跌 1%、空头上涨 1% 触发加仓',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  M5: {
    key: 'M5',
    label: 'M5 · 15m EMA50 × 4H EMA80 交叉反手马丁 2x',
    regime: 'both',
    description:
      'M4 的子策略变体：同样按 15m EMA50 × 4H EMA80 过滤方向、1% 固定间距按 2x 加仓、最多 5 层（页面可选 5 / 8 / 10）、均价 ±固定止盈，并设相对持仓均价反向 5% 默认硬止损（页面可切换 3% / 5% / 8%）；区别是持仓期间 15m EMA50 与 4H EMA80 出现金叉 / 死叉时，当根 15m 收盘立即平掉当前轮并按新趋势方向反向开新一轮马丁。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根仅预热）',
      '15m EMA50 / 4H EMA80：开首单判方向 + 持仓期间每根收盘检测金叉 / 死叉反手',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  M6: {
    key: 'M6',
    label: 'M6 · M4 突破止损 C2',
    regime: 'both',
    description:
      'M4 子策略变体：基础策略与 M4 完全一致（15m EMA50 × 4H EMA80 趋势过滤开首单、1% 固定间距、2x、最多 5 层、固定止盈，并设相对持仓均价反向 8% 默认硬止损，页面可切换 3% / 5% / 8%），只额外叠加 C2 双向放量突破止损（向上：量比 ≥4× + KDJ K<80 + 突破前 20/50 根高点 + ATR% 扩张；向下：量比 ≥4× + KDJ K>20 + 跌破前 20/50 根低点 + ATR% 扩张）。持同向仓不动作，持反向仓（空遇向上 / 多遇向下）当根 15m 收盘立即按收盘价止损；不在同一收盘价强制开仓，下一根 15m 收盘严格按 M4 的 15m EMA50 × 4H EMA80 重新判断开仓方向与时机。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根仅预热）',
      '15m EMA50 / 4H EMA80：开首单判方向；持仓期间每根收盘判定是否触发突破止损',
      'KDJ(9,3,3)、量比、唐奇安 20/50、ATR%：全部只用当根及之前已收盘 15m 数据',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  M7: {
    key: 'M7',
    label: 'M7 · M4 突破止损 C6',
    regime: 'both',
    description:
      'M4 子策略变体：基础策略与 M4 完全一致，并设相对持仓均价反向 5% 默认硬止损（页面可切换 3% / 5% / 8%），突破信号换成 C6 强档口径（量比 ≥6× + KDJ 过滤 + 向上突破前 20/50 根高点 / 向下跌破前 20/50 根低点，无 ATR% 条件）。同样只在方向相反时止损：向上突破只平空仓、向下突破只平多仓，信号当根 15m 收盘止损；下一根 15m 收盘严格按 M4 的 15m EMA50 × 4H EMA80 重新判断开仓方向与时机。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根仅预热）',
      '15m EMA50 / 4H EMA80：开首单判方向；持仓期间每根收盘判定是否触发突破止损',
      'KDJ(9,3,3)、量比、唐奇安 20/50：全部只用当根及之前已收盘 15m 数据',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  M8: {
    key: 'M8',
    label: 'M8 · M4 趋势市反向止损',
    regime: 'both',
    description:
      'M4 子策略变体：基础策略与 M4 完全一致（15m EMA50 × 4H EMA80 开首单、1% 固定间距、2x、最多 5/8/10 层、固定止盈），并设相对持仓均价反向 5% 默认硬止损（页面可选 3% / 5% / 8%）；持仓期间按四档可选趋势市口径（早识别标准 8b / 最高正确率标准 6 / 两段式 8b+6/7d / 稳健 7d）判定方向；同向不操作，方向相反时当根 15m 收盘立即平旧轮反向止损（只收平仓手续费），不在同一收盘价强制开仓；下一根 15m 收盘按 15m EMA50 × 4H EMA80 重新判断方向与开仓时机，空仓不追信号。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 100 根含趋势指标预热）；资金费率历史（8 小时结算点）',
      '15m EMA50 / 4H EMA80：开首单判方向，反向止损后下一根 15m 收盘按它重新判断方向与开仓时机；M8 四档趋势市口径：量比/实体/前高或前低/ADX+DI/RSI/OBV/24h VWAP/ATR%',
      '页面可选 M8 趋势口径：早识别 8b（均衡）/ 最高正确率 6（偏晚）/ 两段式 8b+6/7d（保守）/ 稳健 7d（高召回低风险）',
    ],
  },
  M9: {
    key: 'M9',
    label: 'M9 · 15m EMA50 × 4H EMA80 交叉反手趋势加速 2x',
    regime: 'both',
    description:
      'M5 的趋势加速版：保留 15m EMA50 × 4H EMA80 交叉反手、1% 固定间距、2x 加仓、最多 5 层、固定止盈、止盈滚动续单方向重判与相对持仓均价反向 5% 默认硬止损（页面可切换 3% / 5% / 8%）；叠加标准 6 趋势确认并将 24h VWAP 偏离阈值放宽到 1.0%（OBV 20 新高/低 + ATR% 扩张 + 排除 V 反插针仍保留），且让止盈滚动续单不再重复趋势确认（仅普通空仓开首单与反手后重新开仓需要确认），以提高交易轮次和净盈亏。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 100 根含趋势确认预热）',
      '15m EMA50 / 4H EMA80：开首单判方向 + 持仓期间每根收盘检测金叉 / 死叉反手 + 止盈续单方向重判',
      '标准 6 趋势确认：24h VWAP 偏离阈值 1.0%、OBV 20 新高/低、ATR% 扩张、V 反插针上下文；普通开首单与反手后开仓确认，止盈续单免确认',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  M10: {
    key: 'M10',
    label: 'M10 · M5 趋势市软马丁切换',
    regime: 'both',
    description:
      'M5 的子策略变体：主策略与 M5 完全一致（15m EMA50 × 4H EMA80 定方向、多空双向、持仓期间金叉 / 死叉当根 15m 收盘平旧轮并同价反手开新一轮、1% 固定间距、最多 5 层、固定止盈与硬止损按页面档位动态配置——止盈默认 0.8% 可选 0.8% / 1% / 2% / 3%，硬止损默认 5% 可选 3% / 5% / 8%、止盈滚动续单延续方向）；唯一区别是每轮开首单（含止盈续单与反手后重新开仓）按 BOLL(20,2) 带宽近 96 根分位选择本轮加仓倍率——≥60% 趋势市改用 1.5x 软马丁（首单名义约 7,582.94 USDT），<60% 震荡市沿用 M5 原来的 2x 二叉马丁（首单名义约 3,225.81 USDT）；本轮内倍率固定。BOLL 只用于选择倍率，不参与方向判断、不过滤开仓。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根仅预热）',
      '15m EMA50 / 4H EMA80：开首单判方向，持仓期间每根收盘检测金叉 / 死叉并立即反手',
      'BOLL(20,2)：带宽 =（上轨−下轨）÷中轨，过去 96 根（不含当根）分位 ≥60% 判趋势市，否则震荡市；至少 48 个样本',
      '止盈 / 硬止损：按页面档位动态配置（止盈默认 0.8%，硬止损默认 5%，可选 3% / 5% / 8%）',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  M11: {
    key: 'M11',
    label: 'M11 · M9 趋势市软马丁切换',
    regime: 'both',
    description:
      'M9 的子策略变体：主策略与 M9 完全一致（15m EMA50 × 4H EMA80 定方向与金叉 / 死叉反手、标准 6 趋势确认放宽到 VWAP 偏离 1.0%、止盈续单免重复确认、1% 固定间距、最多 5 层、止盈与硬止损按页面档位动态配置——止盈默认 0.8%，硬止损默认 5% 可选 3% / 5% / 8%、止盈滚动续单并重判方向）；唯一区别是每轮开首单（含止盈续单与反手后重新开仓）按 BOLL(20,2) 带宽近 96 根分位选择本轮加仓倍率——≥60% 趋势市改用 1.5x 软马丁（首单名义约 7,582.94 USDT），<60% 震荡市沿用 M9 原来的 2x 二叉马丁（首单名义约 3,225.81 USDT）；本轮内倍率固定。BOLL 只用于选择倍率，不参与方向判断、不过滤开仓。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 100 根含趋势确认预热）',
      '15m EMA50 / 4H EMA80：开首单判方向，持仓期间每根收盘检测金叉 / 死叉并立即反手，止盈续单重判方向',
      '最高正确率标准 6 趋势确认（M9 放宽版）：24h VWAP 偏离阈值 1.0%、OBV 20 新高/低、ATR% 扩张与 V 反插针上下文；止盈续单免重复确认',
      'BOLL(20,2)：带宽 =（上轨−下轨）÷中轨，过去 96 根（不含当根）分位 ≥60% 判趋势市，否则震荡市；至少 48 个样本',
      '止盈 / 硬止损：按页面档位动态配置（止盈默认 0.8%，硬止损默认 5%，可选 3% / 5% / 8%）',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  M12: {
    key: 'M12',
    label: 'M12 · M9 趋势确认软马丁',
    regime: 'both',
    description:
      'M9 的趋势确认放宽版：保留 15m EMA50 × 4H EMA80 方向过滤与金叉 / 死叉反手、标准 6 趋势确认（24h VWAP 偏离阈值从 1.0% 放宽到 0.7% + OBV 20 新高/低 + ATR% 扩张 + 排除 V 反插针）、止盈续单免重复确认、1% 固定间距、最多 5 层、5% 默认硬止损与止盈滚动续单方向重判；新增 BOLL 带宽分位（过去 96 根不含当根）切换：≥50% 宽幅行情本轮用 1.9x 软马丁（首单约 3,787.72 USDT），<50% 沿用 2x 二叉马丁（首单约 3,225.81 USDT），本轮内倍率固定；BOLL 只选倍率、不参与方向判断。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 100 根含趋势确认预热）',
      '15m EMA50 / 4H EMA80：开首单判方向，持仓期间每根收盘检测金叉 / 死叉并立即反手，止盈续单重判方向',
      '标准 6 放宽确认：24h VWAP 偏离阈值 0.7%、OBV 20 新高/低、ATR% 扩张、V 反插针上下文；普通开首单与反手后开仓确认，止盈续单免确认',
      'BOLL(20,2)：带宽近 96 根分位 ≥50% 宽幅 → 1.9x 软马丁；<50% → 2x 二叉马丁；至少 48 个样本',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  M13: {
    key: 'M13',
    label: 'M13 · 评分极值防守马丁',
    regime: 'both',
    description:
      'M4 → M9 的评分极值混合变体：保留 15m EMA50 × 4H EMA80 方向、止盈滚动续单与续单重判方向，开仓标准 6 收紧到 VWAP 4.5%，叠加标准 6（VWAP 1.0%）趋势市反向反手（即时同价反手）；15m EMA50 × 4H EMA80 交叉反手要求持仓满 32 根 15m 且 BOLL 带宽分位 ≥40%；每轮按 BOLL 带宽分位 ≥40% 用 1.8x、否则 1.9x 且趋势市轮止盈 ×1.2（0.72%）；固定 0.7% 间距、8 层、止盈 0.6%、硬止损 5%。推荐全仓 10x、每轮保证金 20,000 U；20,000 U 全仓样本内评分约 99、净盈亏约 +161,128 USDT、胜率约 97.3%、盈亏比约 83.05、已实现回撤约 0.6% / 含浮亏 3.9%。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根预热）',
      '15m EMA50 / 4H EMA80：开首单方向与交叉反手',
      '标准 6 趋势确认：开仓 VWAP 4.5%、趋势市反手 VWAP 1.0% + OBV 20 新高/低 + ATR% 扩张 + 排除 V 反；止盈续单免确认',
      'BOLL(20,2)：15m 带宽近 96 根分位用于每轮 1.8x/1.9x 与交叉反手 ≥40% 过滤、趋势市轮止盈 ×1.2',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  M14: {
    key: 'M14',
    label: 'M14 · 均衡旗舰趋势马丁',
    regime: 'both',
    description:
      '评分与收益双高的混合变体：开仓标准 6 收紧到 VWAP 4.5%，叠加标准 6（VWAP 1.5%）趋势市反向反手（即时同价反手）；15m EMA50 × 4H EMA80 交叉反手要求持仓满 32 根 15m 且 BOLL 带宽分位 ≥40%；每轮按 BOLL 带宽分位 ≥80% 用 1.7x、否则 1.9x 且高带宽轮止盈 ×1.2（0.72%）；固定 0.6% 间距、8 层、止盈 0.6%、硬止损 5%。推荐全仓 10x、每轮保证金 20,000 U；20,000 U 全仓样本内评分约 98、净盈亏约 +204,279 USDT、胜率约 98.0%、盈亏比约 65.74、已实现回撤约 0.7% / 含浮亏 5.3%。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根预热）',
      '15m EMA50 / 4H EMA80：开首单方向与交叉反手',
      '标准 6 趋势确认：24h VWAP 偏离 4.5% + OBV 20 新高/低 + ATR% 扩张 + 排除 V 反；趋势市反手用 VWAP 1.5%；止盈续单免确认',
      'BOLL(20,2)：15m 带宽近 96 根分位用于每轮 1.7x/1.9x 与交叉反手 ≥40% 过滤、高带宽轮止盈 ×1.2',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  M15: {
    key: 'M15',
    label: 'M15 · 高收益趋势马丁',
    regime: 'both',
    description:
      '高收益混合变体：开仓标准 6 收紧到 VWAP 3.5%，叠加标准 6（VWAP 1.5%）趋势市反向反手（即时同价反手）；15m EMA50 × 4H EMA80 交叉反手要求持仓满 32 根 15m 且 BOLL 带宽分位 ≥40%；每轮按 BOLL 带宽分位 ≥80% 用 1.7x、否则 1.9x；固定 0.6% 间距、8 层、止盈 0.6%、硬止损 5%。推荐全仓 10x、每轮保证金 20,000 U；20,000 U 全仓样本内评分约 95、净盈亏约 +271,574 USDT、胜率约 98.0%、盈亏比约 15.84、已实现回撤约 1.8% / 含浮亏 5.4%。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根预热）',
      '15m EMA50 / 4H EMA80：开首单方向与交叉反手',
      '标准 6 趋势确认：24h VWAP 偏离 3.5% + OBV 20 新高/低 + ATR% 扩张 + 排除 V 反；趋势市反手用 VWAP 1.5%；止盈续单免确认',
      'BOLL(20,2)：15m 带宽近 96 根分位用于每轮 1.7x/1.9x 与交叉反手 ≥40% 过滤',
      '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
    ],
  },
  RM: {
    key: 'RM',
    label: '状态机马丁格尔 · 4H 趋势 + 8h 资金费门控 + 15m 触发',
    regime: 'both',
    description:
      '4H 状态机用 EMA50 / EMA200 斜率 + ADX(14) ≥ 25 + ER(14) ≥ 0.35 判定 UP / DOWN，用 ER < 0.25 且 BOLL 带宽 90 天分位 ≥ 0.15 判定 RANGE 双开，压缩或过渡区 HOLD 冻结新开 L0，连续 2 根 4H 确认才切换；账户 100,000 USDT、全仓 10x，L0 保证金 2,000 USDT（名义 20,000）、1.25x 几何加仓、最多 5 层，总保证金上限常态 10,000 USDT，趋势 + 8h 资金费率顺风时升档 20,000、逆风锁回 10,000 并停补；15m 用 BOLL 中轨 / 上下轨或 SFP 扫低 / 扫高放量收回触发，次根确认开首单；首层补仓间距 max(2%, 1.5×ATR_1h%)、后续每层 ×1.30、补仓间隔至少 4H；浅层移动止盈 +0.9% 激活（保本锁 +0.5%、回撤 0.3%），深层 L2+ 净利 +0.6% 固定限价逃生，36h / 48h 时间止损与 -15% / -10% / -18% 账户熔断。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根预热）',
      '4H 已收盘 K 线（向前预热 180 天）：EMA50 / EMA200、ADX(14)、ER(14)、BOLL(20,2) 带宽 90 天分位，连续 2 根确认状态',
      '1h 已收盘 K 线：ATR(14) ÷ 收盘价，用于首层补仓间距',
      '8h 资金费率（OKX 近期 + Binance 补齐）：近 90 期均值 / 标准差计算 Z-Score，做动态升档与逆风锁档',
    ],
  },
  TM1: {
    key: 'TM1',
    label: 'TM1 · 图示基础版 1.5x',
    regime: 'both',
    description:
      '图示「多周期趋势共振 + 震荡反转马丁」原味版：4H 收盘 > EMA200 只做多、< EMA200 只做空；15m 收盘实体跌破布林下轨且 RSI(14) < 30、下一根 15m 收阳确认做多（做空镜像）；上一根已收盘 1H ATR(14) × 2 为加仓间距，1.5x 温和倍率、默认 5 层，均价达到自选止盈档位全平，硬止损默认不设。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根预热）',
      '4H 已收盘 K 线（向前预热 180 天）：EMA200 定方向',
      '1H 已收盘 K 线：ATR(14) 作为绝对价格间距',
      '8h 资金费率（OKX 近期 + Binance 补齐）',
    ],
  },
  TM2: {
    key: 'TM2',
    label: 'TM2 · 斐波那契 1-1-2-3-5',
    regime: 'both',
    description:
      '方向过滤、15m 布林 + RSI 确认与 1H ATR(14) × 2 间距同 TM1，把 1.5x 等比加仓换成斐波那契 1-1-2-3-5（延长到 8 / 10 层为 8 / 13 / 21 / 34 / 55）名义权重；默认 5 层、自选止盈、硬止损默认不设。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根预热）',
      '4H 已收盘 K 线（向前预热 180 天）：EMA200',
      '1H 已收盘 K 线：ATR(14)',
      '8h 资金费率历史',
    ],
  },
  TM3: {
    key: 'TM3',
    label: 'TM3 · 中轨回归 1.4x',
    regime: 'both',
    description:
      '4H EMA200 单向 + 15m 布林 / RSI 极值确认 + 1H ATR(14) × 2 + 1.4x；离场为自选固定止盈或价格回归上一根 15m 布林带中轨（且中轨位于盈利方向）先到先平，缩短持仓、压低浮亏与回撤。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根预热）',
      '4H 已收盘 K 线（向前预热 180 天）：EMA200',
      '15m BOLL(20,2) 中轨用于回归离场',
      '1H 已收盘 K 线：ATR(14)',
      '8h 资金费率历史',
    ],
  },
  TM4: {
    key: 'TM4',
    label: 'TM4 · 中轨回归 1.3x',
    regime: 'both',
    description:
      '与 TM3 相同的 EMA200 + 15m 布林 / RSI + 1H ATR(14) × 2 + 中轨回归离场，加仓倍率降到 1.3x（首单名义更大、加仓更平缓）；默认 5 层、自选止盈、硬止损默认不设。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根预热）',
      '4H 已收盘 K 线（向前预热 180 天）：EMA200',
      '15m BOLL(20,2) 中轨用于回归离场',
      '1H 已收盘 K 线：ATR(14)',
      '8h 资金费率历史',
    ],
  },
  TM5: {
    key: 'TM5',
    label: 'TM5 · EMA50/200 + ADX 共振',
    regime: 'both',
    description:
      '完整图示 4H 指标组合：ADX(14) ≥ 25 时用 EMA50 / EMA200 与收盘位置只顺势开首单，ADX(14) < 25 视为宽幅震荡允许上下轨两侧双向；15m 布林实体破轨 + RSI(14) 极值 + 下一根反向确认，1H ATR(14) × 2 间距、1.4x、默认 5 层，固定止盈 + 中轨回归离场。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根预热）',
      '4H 已收盘 K 线（向前预热 180 天）：EMA50 / EMA200 / ADX(14)',
      '15m BOLL(20,2) 与 RSI(14) 入场与中轨回归',
      '1H 已收盘 K 线：ATR(14)',
      '8h 资金费率历史',
    ],
  },
  TM6: {
    key: 'TM6',
    label: 'TM6 · 1H 确认中轨回归',
    regime: 'both',
    description:
      '4H EMA50 / EMA200 + ADX(14) 定方向（ADX < 25 宽幅震荡双向），入场确认提升到 1H：1H 收盘实体跌破布林下轨 + RSI(14) < 30、下一根 1H 收阳确认（做空镜像）；1H ATR(14) × 2 间距、1.3x、默认 5 层，固定止盈 + 15m 中轨回归先到先平。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根预热）',
      '4H 已收盘 K 线（向前预热 180 天）：EMA50 / EMA200 / ADX(14)',
      '1H 已收盘 K 线：BOLL(20,2) + RSI(14) 入场确认与 ATR(14) 间距',
      '15m BOLL(20,2) 中轨用于回归离场',
      '8h 资金费率历史',
    ],
  },
  MM1: {
    key: 'MM1',
    label: 'MM1 · P3 基准（月度马丁）',
    regime: 'both',
    description:
      '月度马丁基准版本（P3）：15m EMA20 × 4H EMA50 定方向，普通开首单与止盈续单都需标准 6 确认（VWAP 1.2% + OBV + ATR% + 排除 V 反）；每轮按 BOLL(20,2) 带宽分位 ≥80% 用 1.2x、否则 2.2x，5 层、固定 0.9% 间距、固定 0.8% 止盈，触发止盈滚动续单；不设硬止损、不做反手。2025-01 至 2026-12 共 24 个自然月已实现净盈亏全部为正。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根预热）',
      '15m EMA20 + 4H EMA50（4H 仅用已收盘柱）',
      'BOLL(20,2) 带宽 96 根分位 + 标准 6 确认（24h VWAP / OBV / ATR% / RSI）',
      '8h 资金费率历史',
    ],
  },
  MM2: {
    key: 'MM2',
    label: 'MM2 · P3-Elite 收益增强（月度马丁）',
    regime: 'both',
    description:
      'P3 收益增强版（P3-Elite）：方向、标准 6 确认（VWAP 1.2%）、止盈续单与不设硬止损不变；BOLL 带宽分位阈值降到 50%，≥50% 用 1.1x、否则 2.2x；5 层、固定 1.1% 间距、固定 0.8% 止盈。24 个月全部已实现正收益，单轮最大浮亏 27.13% 略低于 P3 基准。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根预热）',
      '15m EMA20 + 4H EMA50（4H 仅用已收盘柱）',
      'BOLL(20,2) 带宽 96 根分位 + 标准 6 确认（24h VWAP / OBV / ATR% / RSI）',
      '8h 资金费率历史',
    ],
  },
  MM3: {
    key: 'MM3',
    label: 'MM3 · P3-Plus 高收益（月度马丁）',
    regime: 'both',
    description:
      'P3 高收益版（P3-Plus）：方向、标准 6 确认（VWAP 1.2%）不变；BOLL 带宽分位阈值 60%，≥60% 用 1.1x、否则 2.2x；5 层、固定 0.9% 间距、固定 0.8% 止盈，止盈续单开启且续单需标准 6 确认；不设硬止损、不做反手。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根预热）',
      '15m EMA20 + 4H EMA50（4H 仅用已收盘柱）',
      'BOLL(20,2) 带宽 96 根分位 + 标准 6 确认（24h VWAP / OBV / ATR% / RSI）',
      '8h 资金费率历史',
    ],
  },
  MM4: {
    key: 'MM4',
    label: 'MM4 · P3-Max 极致收益（月度马丁）',
    regime: 'both',
    description:
      'P3 极致收益版（P3-Max）：方向、标准 6 确认（VWAP 1.2%）不变；BOLL 带宽分位阈值 60%，≥60% 用 1.1x、否则 1.9x；4 层、固定 0.9% 间距、固定 0.8% 止盈，止盈续单开启且续单需标准 6 确认；不设硬止损、不做反手，单轮最大浮亏 33.47%、含浮亏回撤 24.45%。',
    data: [
      '2025-01-01 起全部 15m 已收盘 K 线（前 60 根预热）',
      '15m EMA20 + 4H EMA50（4H 仅用已收盘柱）',
      'BOLL(20,2) 带宽 96 根分位 + 标准 6 确认（24h VWAP / OBV / ATR% / RSI）',
      '8h 资金费率历史',
    ],
  },
};

export const EXECUTION_ITEMS = [
  '固定本金 100,000 USDT，每笔开仓名义固定 10,000 USDT（1 倍杠杆，不按盈亏复利）',
  '开仓、平仓各按 10,000 名义 × 0.05% = 5 USDT 收取，往返共 10 USDT；反手按平 + 开两笔计费',
  '单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 10,000 − 手续费；盈亏净值 = 100,000 + 累计已实现盈亏',
  '15m 已收盘 K 线逐根回放，按收盘价成交；末尾未平仓位单列浮动',
];

/** 归入「过滤」阶段的规则关键字（策略内阈值 + 市况闸门 + 市场状态口径） */
const FILTER_RULE = /市况闸门|市场状态口径|ADX\(14\)|加过滤后|前提/;
/** 归入「数据」阶段的规则前缀 */
const DATA_RULE = /^(数据：|只用已收盘|只用已结算|全周期单段回测)/;
/** 仓位 / 手续费 / 盈亏口径等通用执行规则，统一放进「执行」阶段 */
const NOISE_EXIT =
  /^(每笔开仓名义固定|本金与杠杆|手续费：|单笔盈亏 =|反手口径仓位与 ATR 口径相同|数据末尾未平仓位)/;

function splitRules(rules: string[]) {
  const dataRules: string[] = [];
  const filter: string[] = [];
  const open: string[] = [];
  for (const rule of rules) {
    if (DATA_RULE.test(rule)) dataRules.push(rule);
    else if (FILTER_RULE.test(rule)) filter.push(rule);
    else open.push(rule);
  }
  return { dataRules, filter, open };
}

/** A–F 与 S1–S4：直接按接口返回的 rules / exits 分阶段，避免前后端文案漂移 */
export function buildSteps(input: {
  data: string[];
  rules: string[];
  exits: string[];
  loading?: boolean;
}): FlowStep[] {
  const { data, rules, exits, loading } = input;
  const { dataRules, filter, open } = splitRules(rules);
  const close = exits.filter((rule) => !NOISE_EXIT.test(rule));
  const placeholder = loading ? '正在加载规则…' : '暂无规则说明';

  const dataItems = [...new Set([...data, ...dataRules])];

  return [
    {
      stage: '数据',
      items: dataItems.length ? dataItems : [placeholder],
    },
    {
      stage: '过滤',
      items: filter.length ? filter : rules.length ? ['按适用市况闸门过滤'] : [placeholder],
    },
    {
      stage: '开仓',
      items: open.length ? open : [placeholder],
    },
    {
      stage: '平仓',
      items: close.length ? close : [placeholder],
    },
    {
      stage: '执行',
      items: EXECUTION_ITEMS,
    },
  ];
}

/** 情绪综合：把 17 种候选规则与当前口径排名第一的候选写进流程 */
export function buildComboSteps(input: {
  mode: ExitMode;
  voteShare?: Record<'s1' | 's2' | 's3' | 's4', number>;
  bestLabel?: string | null;
  bestRule?: string | null;
  minTrades: number;
  params?: { stopAtr: number; takeAtr: number; maxBars: number };
  loading?: boolean;
}): FlowStep[] {
  const { mode, voteShare, bestLabel, bestRule, minTrades, params, loading } = input;
  const stopAtr = params?.stopAtr ?? 1.5;
  const takeAtr = params?.takeAtr ?? 3;
  const maxBars = params?.maxBars ?? 24;
  const placeholder = loading ? '正在加载候选规则…' : '暂无规则说明';

  return [
    {
      stage: '数据',
      items: [
        ...STRATEGY_BASES.COMBO.data,
        voteShare
          ? `子信号发声占比：S1 ${(voteShare.s1 * 100).toFixed(1)}% · S2 ${(
              voteShare.s2 * 100
            ).toFixed(1)}% · S3 ${(voteShare.s3 * 100).toFixed(1)}% · S4 ${(
              voteShare.s4 * 100
            ).toFixed(1)}%`
          : loading
            ? '正在加载投票数据…'
            : '子信号发声占比：--',
      ],
    },
    {
      stage: '过滤',
      items: [
        '综合本身不再额外加市况闸门：S1 / S3 / S4 只在震荡市发声，S2 只在趋势市发声',
        '市场状态（所有策略统一，仅 BOLL）：布林带宽近 96 根分位 ≥ 60% 为趋势市，< 60% 为震荡市；至少 48 个样本',
      ],
    },
    {
      stage: '开仓',
      items: [
        '17 种候选规则：2/3/4-of-4 多数票、带权 S1×2 / S3&S4×2、6 组 AND、6 组 OR',
        bestLabel
          ? `当前口径排名第一：${bestLabel}${bestRule ? ` — ${bestRule}` : ''}`
          : loading
            ? '正在加载候选规则…'
            : `当前口径没有达到 ${minTrades} 笔的合格候选`,
      ],
    },
    {
      stage: '平仓',
      items:
        mode === 'atr'
          ? [
              `止损：入场收盘价 ∓ ${stopAtr}×ATR(14)`,
              `止盈：入场收盘价 ± ${takeAtr}×ATR(14)`,
              `超时：持有满 ${maxBars} 根 15m（${(maxBars / 4).toFixed(0)} 小时）按当根收盘价平仓`,
              '同一根 K 线同时触发止损与止盈时，按最坏情况先结算止损',
            ]
          : [
              '没有止损、没有止盈、没有超时',
              '反向信号即当根收盘价平旧仓并立刻反向开仓，手续费按「平 + 开」两笔计费',
            ],
    },
    {
      stage: '执行',
      items: EXECUTION_ITEMS,
    },
  ];
}

/** KDJ 双周期拐点共振：开仓流程固定为 15m 方向 + 1h 确认 + J 拐头；唯一离场口径为反手，另计逐仓强平 */
export function buildKdjSteps(input: {
  exitsReverse: string[];
  risk?: KdjRiskSummary;
  loading?: boolean;
}): FlowStep[] {
  const { exitsReverse, risk, loading } = input;
  const close = exitsReverse.filter(
    (rule) => !NOISE_EXIT.test(rule) && !DATA_RULE.test(rule),
  );
  const placeholder = loading ? '正在加载规则…' : '暂无规则说明';
  const leverage = risk?.leverage;
  const isCross = risk?.marginMode === 'cross';
  const hasStop = exitsReverse.some((rule) => rule.includes('设固定止损'));
  const marginLabel = isCross ? '全仓' : '逐仓';
  const money = (value: number) =>
    Number.isInteger(value) ? value.toLocaleString('en-US') : value.toFixed(2);
  const execution = risk
    ? [
        `固定本金 100,000 USDT，每笔保证金口径固定 ${money(
          risk.marginPerTrade,
        )} USDT；当前 ${marginLabel} ${risk.leverage}x 下开仓名义 ${money(
          risk.notionalPerTrade,
        )} USDT（= 保证金 × 杠杆），不按盈亏复利；${
          isCross ? '账户 100,000 USDT 共同担保' : '单笔亏损以该笔保证金为限'
        }`,
        `开仓、平仓各按开仓名义 × 0.05% 收取（当前开 / 平各 ${money(
          risk.feePerSide,
        )} USDT，往返 ${money(risk.roundTripFee)} USDT）；反手按平 + 开两笔计费`,
        isCross
          ? `全仓强平：维持保证金率 ${(risk.maintenanceMarginRate * 100).toFixed(
              1,
            )}%，多头强平价 = (数量 × 开仓价 − 当前净值 + 已计资金费) ÷ [数量 × (1 − 维持保证金率)]，空头强平价 = (当前净值 + 数量 × 开仓价 − 已计资金费) ÷ [数量 × (1 + 维持保证金率)]；每根 15m 按净值与已计资金费逐根重算，最低 / 最高价触及即按强平价强平（开盘跳空越过按开盘价）`
          : `逐仓强平：维持保证金率 ${(risk.maintenanceMarginRate * 100).toFixed(
              1,
            )}%，多头强平价 = 开仓价 × ${risk.longLiquidationFactor.toFixed(
              4,
            )}（约 ${risk.longLiquidationMovePct.toFixed(
              2,
            )}%）；空头强平价 = 开仓价 × ${risk.shortLiquidationFactor.toFixed(
              4,
            )}（约 +${risk.shortLiquidationMovePct.toFixed(
              2,
            )}%）；15m 最低 / 最高价触及即按强平价强平，杠杆越高越容易触发`,
        `单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 当前开仓名义 − 手续费 − 资金费；盈亏净值 = 100,000 + 累计已实现盈亏`,
        `唯一离场口径为反手模式：${
          hasStop
            ? '当前方案设固定 ATR / 百分比止损（触及止损价或跳空开盘价成交，止损后当根不再开新仓），没有止盈、没有超时'
            : '当前方案无止损、无止盈、无超时'
        }（${marginLabel}强平除外）`,
        '可选风控方案：ATR 2× / 2.5× 固定止损、固定 5% 止损、1h EMA200 趋势过滤、趋势过滤 + ATR 2.5× 止损；方案对比表同时展示剔除前 5 大盈利后净盈亏与前 5 大盈利占比',
        '15m 已收盘 K 线逐根回放，按收盘价成交；末尾未平仓位单列浮动',
      ]
    : EXECUTION_ITEMS;

  return [
    {
      stage: '数据',
      items: STRATEGY_BASES.K1.data,
    },
    {
      stage: '过滤',
      items: [
        '不设市况过滤：震荡市与趋势市都照常开仓 / 反手，成交明细「市场」列仅按通用口径标注供复盘',
      ],
    },
    {
      stage: '开仓',
      items: [
        '15m KDJ 金叉 / 死叉定方向，1h KDJ 同方向拐点确认',
        'J 同向拐头（硬性）：15m 的 J 由降转升配多、由升转降配空',
        '共振口径（单向）：A 差 0 根 · B 15m 收盘晚 0~1 根（≤15 分钟）· C 晚 0~2 根（≤30 分钟）；1h 拐点收盘晚于 15m 拐点不匹配',
        '同一时刻只持一个方向，不加仓也不减仓',
        leverage
          ? `${marginLabel} ${leverage}x：每笔保证金口径 ${money(
              risk.marginPerTrade,
            )} USDT，开仓名义 ${money(
              risk.notionalPerTrade,
            )} USDT；${
              isCross
                ? `账户 100,000 USDT 共同担保，强平价按净值与已计资金费逐根重算（初始净值参考：多头因子 ${risk.longLiquidationFactor.toFixed(
                    4,
                  )}、空头因子 ${risk.shortLiquidationFactor.toFixed(4)}）`
                : `多头强平价 = 开仓价 × ${risk.longLiquidationFactor.toFixed(
                    4,
                  )}，空头强平价 = 开仓价 × ${risk.shortLiquidationFactor.toFixed(4)}`
            }`
          : '杠杆可选 1x / 3x / 5x / 8x / 10x（默认 5x）；保证金模式可选逐仓 / 全仓（默认逐仓，选择本地记忆）',
      ],
    },
    {
      stage: '平仓',
      items: close.length ? close : [placeholder],
    },
    {
      stage: '执行',
      items: execution,
    },
  ];
}

/** 双均线趋势反手：15m EMA50 × 4H EMA80 或 15m MA50 × 4H MA80 始终在场 + 方向翻转即反手，另计逐仓 / 全仓强平 */
export function buildEmaTrendSteps(input: {
  exitsReverse: string[];
  risk?: KdjRiskSummary;
  method: 'ema' | 'ma';
  loading?: boolean;
}): FlowStep[] {
  const { exitsReverse, risk, method, loading } = input;
  const label = method === 'ma' ? 'MA' : 'EMA';
  const base = STRATEGY_BASES[method === 'ma' ? 'T2' : 'T1'];
  const close = exitsReverse.filter(
    (rule) => !NOISE_EXIT.test(rule) && !DATA_RULE.test(rule),
  );
  const placeholder = loading ? '正在加载规则…' : '暂无规则说明';
  const leverage = risk?.leverage;
  const isCross = risk?.marginMode === 'cross';
  const marginLabel = isCross ? '全仓' : '逐仓';
  const money = (value: number) =>
    Number.isInteger(value) ? value.toLocaleString('en-US') : value.toFixed(2);
  const execution = risk
    ? [
        `固定本金 100,000 USDT，每笔保证金口径固定 ${money(
          risk.marginPerTrade,
        )} USDT；当前 ${marginLabel} ${risk.leverage}x 下开仓名义 ${money(
          risk.notionalPerTrade,
        )} USDT（= 保证金 × 杠杆），不按盈亏复利；${
          isCross ? '账户 100,000 USDT 共同担保' : '单笔亏损以该笔保证金为限'
        }`,
        `开仓、平仓各按开仓名义 × 0.05% 收取（当前开 / 平各 ${money(
          risk.feePerSide,
        )} USDT，往返 ${money(risk.roundTripFee)} USDT）；反手按平 + 开两笔计费`,
        isCross
          ? `全仓强平：维持保证金率 ${(risk.maintenanceMarginRate * 100).toFixed(
              1,
            )}%，多头强平价 = (数量 × 开仓价 − 当前净值 + 已计资金费) ÷ [数量 × (1 − 维持保证金率)]，空头强平价 = (当前净值 + 数量 × 开仓价 − 已计资金费) ÷ [数量 × (1 + 维持保证金率)]；每根 15m 按净值与已计资金费逐根重算，最低 / 最高价触及即按强平价强平（开盘跳空越过按开盘价），强平后当根收盘按目标方向重新开仓`
          : `逐仓强平：维持保证金率 ${(risk.maintenanceMarginRate * 100).toFixed(
              1,
            )}%，多头强平价 = 开仓价 × ${risk.longLiquidationFactor.toFixed(
              4,
            )}（约 ${risk.longLiquidationMovePct.toFixed(
              2,
            )}%）；空头强平价 = 开仓价 × ${risk.shortLiquidationFactor.toFixed(
              4,
            )}（约 +${risk.shortLiquidationMovePct.toFixed(
              2,
            )}%）；15m 最低 / 最高价触及即按强平价强平，杠杆越高越容易触发，强平后当根收盘按目标方向重新开仓`,
        `单笔盈亏 = 方向 × (平仓价 − 开仓价) ÷ 开仓价 × 当前开仓名义 − 手续费 − 资金费；盈亏净值 = 100,000 + 累计已实现盈亏`,
        `唯一离场口径为反手模式：没有止损、没有止盈、没有超时，方向翻转时当根收盘价平旧仓并立刻反手（${marginLabel}强平除外）`,
        '15m 已收盘 K 线逐根回放，按收盘价成交；末尾未平仓位单列浮动',
      ]
    : EXECUTION_ITEMS;

  return [
    {
      stage: '数据',
      items: base.data,
    },
    {
      stage: '过滤',
      items: [
        '不设市况过滤：震荡市与趋势市都照常开仓 / 反手，成交明细「市场」列仅按通用口径标注供复盘',
        `${label}20 / ${label}60 只用当根及之前已收盘 15m 计算，前 60 根仅预热`,
      ],
    },
    {
      stage: '开仓',
      items: [
        `每根已收盘 15m 比较 ${label}20 与 ${label}60：${label}20 ≥ ${label}60 目标方向做多，${label}20 < ${label}60 目标方向做空`,
        `始终在场：${label} 预热完成的第一根已收盘 15m 按收盘价开仓，此后同向持有、方向翻转时立刻反手，不留空仓`,
        '同一时刻只持一个方向，不加仓也不减仓',
        leverage
          ? `${marginLabel} ${leverage}x：每笔保证金口径 ${money(
              risk.marginPerTrade,
            )} USDT，开仓名义 ${money(
              risk.notionalPerTrade,
            )} USDT；${
              isCross
                ? `账户 100,000 USDT 共同担保，强平价按净值与已计资金费逐根重算（初始净值参考：多头因子 ${risk.longLiquidationFactor.toFixed(
                    4,
                  )}、空头因子 ${risk.shortLiquidationFactor.toFixed(4)}）`
                : `多头强平价 = 开仓价 × ${risk.longLiquidationFactor.toFixed(
                    4,
                  )}，空头强平价 = 开仓价 × ${risk.shortLiquidationFactor.toFixed(4)}`
            }`
          : '杠杆可选 1x / 3x / 5x / 8x / 10x（默认 5x）；保证金模式可选逐仓 / 全仓（默认逐仓，选择本地记忆）',
      ],
    },
    {
      stage: '平仓',
      items: close.length ? close : [placeholder],
    },
    {
      stage: '执行',
      items: execution,
    },
  ];
}

/** 合约马丁格尔：按方案规则 / 参数生成五阶段流程，风险口径单独列在说明里 */
export function buildMartingaleSteps(input: {
  scheme: MartingaleScheme | null;
  loading?: boolean;
}): FlowStep[] {
  const { scheme, loading } = input;
  const placeholder = loading ? '正在加载方案说明…' : '暂无方案说明';
  if (!scheme) {
    return [
      { stage: '数据', items: [placeholder] },
      { stage: '过滤', items: [placeholder] },
      { stage: '开仓', items: [placeholder] },
      { stage: '平仓', items: [placeholder] },
      { stage: '执行', items: [placeholder] },
    ];
  }
  const p = scheme.params;
  const isCrossMargin = p.marginMode === 'cross';
  const marginLabel = isCrossMargin ? '全仓' : '逐仓';
  /** 按当前每轮保证金预算换算各倍率对应的首单名义 */
  const baseNotionalFor = (multiplier: number) => {
    let sum = 0;
    for (let i = 0; i < p.maxLayers; i += 1) sum += multiplier ** i;
    return (p.marginBudget * p.leverage) / sum;
  };
  const fmtBase = (value: number) =>
    value.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  const regimeThresholdPct =
    p.regimeThresholdPct ?? (scheme.id === 'M12' ? 50 : 60);
  const regimeTrendBase = p.regimeMultiplier
    ? baseNotionalFor(p.regimeMultiplier.trend)
    : p.baseNotional;
  const regimeRangeBase = p.regimeMultiplier
    ? baseNotionalFor(p.regimeMultiplier.range)
    : p.baseNotional;
  const trendRuleLabel =
    p.trendRule === 'accurate'
      ? '最高正确率标准 6（VWAP 偏离 + OBV 20 新高/低 + ATR% 扩张 + 排除 V 反）'
      : p.trendRule === 'two_stage'
        ? '两段式确认（标准 8b 且满足标准 6 或标准 7d）'
        : p.trendRule === 'steady'
          ? '稳健 7d（OBV 创 20 根新高/低 + RSI≥60/≤40 + ADX≥20）'
          : '早识别标准 8b（量比≥2 + 实体≥40% + 突破前一根高/低 + 前2根无反向放量 + ADX≥25 且 DI 同向）';
  const spacing =
    p.spacingType === 'grid'
      ? `首单价线性 ${(p.spacingPct ?? 0) * 100}% × k 固定网格（初始订单 + ${p.maxLayers - 1} 张加仓单）`
      : p.spacingType === 'fixed'
        ? `固定 ${(p.spacingPct ?? 0) * 100}%`
        : `${p.atrMultiple ?? 0}×ATR(14)`;
  const dataItems = [
    '2025-01-01 起全部 15m 已收盘 K 线（前 60 根仅预热）',
    ...(p.regimeMultiplier
      ? [`BOLL(20,2) 带宽近 96 根分位（仅选本轮倍率，不参与方向判断）：≥${regimeThresholdPct}% → 本轮 ${p.regimeMultiplier?.trend ?? 1.5}x 软马丁；<${regimeThresholdPct}% → 沿用 ${p.regimeMultiplier?.range ?? 2}x 二叉马丁`]
      : []),
    ...(p.trendFilter
      ? [
          p.trendRegimeReversal
            ? p.trendRegimeStopOnly
              ? `15m EMA50 / 4H EMA80：开首单判方向；持仓期间每根收盘按「${trendRuleLabel}」判断趋势市方向，反向当根收盘平旧轮反向止损，下一根 15m 收盘按 15m EMA50 × 4H EMA80 重新判断方向与开仓时机`
              : `15m EMA50 / 4H EMA80：开首单判方向；持仓期间每根收盘按「${trendRuleLabel}」判断趋势市方向，反向当根收盘平旧轮并同价反手`
            : p.reversalOnTrend
              ? '15m EMA50 / 4H EMA80：开首单判方向，持仓期间每根收盘检测金叉 / 死叉并立即反手'
              : p.breakoutReversal
                ? '15m EMA50 / 4H EMA80：开首单判方向；持仓期间每根收盘检查双向放量突破信号（持同向仓不操作，持反向仓才收盘止损，下一根按 15m EMA50 × 4H EMA80 重判方向）'
                : '15m EMA50 × 4H EMA80：只在开首单那根收盘判定方向（4H EMA80 取最近一根已收盘 4H K 线）',
        ]
      : []),
    ...(p.spacingType === 'atr'
      ? ['ATR(14)：只取上一根已收盘 15m 的值，作为动态加仓间距']
      : []),
    ...(p.entryConfirmTrend
      ? [
          scheme.id === 'M9' || scheme.id === 'M11'
            ? `最高正确率标准 6 趋势确认（${scheme.id === 'M11' ? 'M11' : 'M9'} 放宽版）：24h VWAP 偏离阈值 1.0%、OBV 20 新高/低、ATR% 扩张与 V 反插针上下文；止盈续单免重复确认`
            : '最高正确率标准 6 趋势确认：24h VWAP 偏离 ≥1.5% / ≤−1.5%、OBV 20 新高/低、ATR% 扩张与 V 反插针上下文，固定使用 accurate 口径',
        ]
      : []),
    '资金费率历史（8 小时结算点，OKX 近期 + Binance 补齐）',
  ];
  return [
    { stage: '数据', items: dataItems },
    {
      stage: '过滤',
      items: [
        p.trendFilter
          ? p.trendRegimeReversal
            ? p.trendRegimeStopOnly
              ? `基础策略与 M4 相同：15m EMA50 ≥ 4H EMA80 做多、15m EMA50 < 4H EMA80 做空，1% 固定间距、2x、最多 ${p.maxLayers} 层与固定止盈；持仓期间按「${trendRuleLabel}」判断趋势市方向——同向不操作，方向相反时当根收盘价平旧轮反向止损（只收平仓手续费，不在同一收盘价强制开仓），下一根 15m 收盘按 15m EMA50 × 4H EMA80 重新判断方向与开仓时机，空仓不追信号`
              : `基础策略与 M4 相同：15m EMA50 ≥ 4H EMA80 做多、15m EMA50 < 4H EMA80 做空，1% 固定间距、2x、最多 ${p.maxLayers} 层与固定止盈；持仓期间按「${trendRuleLabel}」判断趋势市方向——同向不操作，方向相反时当根收盘价平旧轮并立即同价反手开新一轮，空仓不追信号`
            : p.reversalOnTrend
              ? p.regimeMultiplier
                ? scheme.id === 'M10'
                  ? '主策略与 M5 相同：15m EMA50 ≥ 4H EMA80 做多、15m EMA50 < 4H EMA80 做空（多空双向）；持仓期间 15m EMA50 × 4H EMA80 出现金叉 / 死叉时当根 15m 收盘立即平旧轮并按新方向同价开新一轮；BOLL 不参与方向判断、不过滤开仓'
                  : '主策略与 M9 相同：15m EMA50 ≥ 4H EMA80 做多、15m EMA50 < 4H EMA80 做空（多空双向）；持仓期间 15m EMA50 × 4H EMA80 出现金叉 / 死叉时当根 15m 收盘立即平旧轮并尝试按新方向同价开新一轮（新方向须通过趋势确认，未确认先空仓）；BOLL 不参与方向判断、不过滤开仓'
                : '趋势过滤 + 交叉反手：15m EMA50 ≥ 4H EMA80 只做多、15m EMA50 < 4H EMA80 只做空；持仓期间出现金叉 / 死叉时当根收盘立即平掉当前轮并反向开新一轮'
              : p.breakoutReversal
                ? `基础策略与 M4 相同：15m EMA50 ≥ 4H EMA80 做多、15m EMA50 < 4H EMA80 做空，1% 固定间距、2x、最多 ${p.maxLayers} 层与固定止盈；只叠加 ${p.breakoutMode ?? ''} 双向放量突破止损。持同向仓不操作，持反向仓（空遇向上突破 / 多遇向下突破）才在信号当根收盘止损；不在同一收盘价强制开仓，下一根按 M4 的 15m EMA50 × 4H EMA80 重新判断开仓方向`
                : p.regimeMultiplier
                  ? '主策略与 M4 相同：15m EMA50 ≥ 4H EMA80 做多、15m EMA50 < 4H EMA80 做空（多空双向），一轮中途 趋势均线翻转不改变方向；BOLL 不参与方向判断、不过滤开仓'
                  : '趋势过滤：15m EMA50 ≥ 4H EMA80 只做多、15m EMA50 < 4H EMA80 只做空；一轮中途不因 15m EMA50 / 4H EMA80 翻转改变方向（M4 续单时重判）'
          : '无趋势过滤：固定做多',
        ...(p.regimeMultiplier
          ? [
              scheme.id === 'M12'
                ? `倍率选择（每轮开首单含止盈续单判定，一轮内固定）：带宽分位 ≥${regimeThresholdPct}% → ${p.regimeMultiplier.trend}x 软马丁（首单约 ${fmtBase(regimeTrendBase)} USDT）；<${regimeThresholdPct}% → 沿用 ${p.regimeMultiplier.range}x 二叉马丁（首单约 ${fmtBase(regimeRangeBase)} USDT）`
                : `倍率选择（每轮开首单含止盈续单判定，一轮内固定）：带宽分位 ≥${regimeThresholdPct}% → ${p.regimeMultiplier.trend}x 软马丁；<${regimeThresholdPct}% → 沿用 ${p.regimeMultiplier.range}x 二叉马丁`,
            ]
          : []),
        ...(p.entryConfirmTrend
          ? [
              scheme.id === 'M12'
                ? '开仓趋势闸门（M12 进一步放宽）：普通空仓开首单与反手后重新开仓要求 15m EMA50 × 4H EMA80 方向与标准 6 趋势信号同向（做多：24h VWAP 偏离 ≥0.7% + OBV 创 20 根新高 + ATR% 扩张 + 非 V 反；做空镜像），未确认保持空仓、下一根 15m 再判；止盈滚动续单不再重复确认'
                : scheme.id === 'M9' || scheme.id === 'M11'
                ? `开仓趋势闸门（${scheme.id === 'M11' ? 'M11' : 'M9'} 放宽）：普通空仓开首单与反手后重新开仓要求 15m EMA50 × 4H EMA80 方向与标准 6 趋势信号同向（做多：24h VWAP 偏离 ≥1.0% + OBV 创 20 根新高 + ATR% 扩张 + 非 V 反；做空镜像），未确认保持空仓、下一根 15m 再判；止盈滚动续单不再重复确认`
                : '开仓趋势闸门：开首单、止盈续单与反手后开仓都要求 15m EMA50 × 4H EMA80 方向与标准 6 趋势信号同向（做多：24h VWAP 偏离 ≥1.5% + OBV 创 20 根新高 + ATR% 扩张 + 非 V 反；做空镜像），未确认保持空仓、下一根 15m 再判',
            ]
          : []),
        ...scheme.riskNotes,
      ],
    },
    {
      stage: '开仓',
      items: [
        p.regimeMultiplier
          ? `初始订单：杠杆 ${p.leverage}x ${marginLabel}，每轮保证金预算 ${p.marginBudget} USDT；方向仍按 15m EMA50 × 4H EMA80 判定，仅倍率按 BOLL 带宽分位选择——趋势市 ${p.regimeMultiplier?.trend}x 首单名义约 ${fmtBase(regimeTrendBase)} USDT、震荡市 ${p.regimeMultiplier?.range}x 首单名义约 ${fmtBase(regimeRangeBase)} USDT`
          : `初始订单：杠杆 ${p.leverage}x ${marginLabel}，每轮保证金预算 ${p.marginBudget} USDT，初始订单名义 ${p.baseNotional.toFixed(2)} USDT`,
        p.regimeMultiplier
          ? `${spacing}；不利方向每层按本轮固定倍数 ${p.regimeMultiplier.trend}x / ${p.regimeMultiplier.range}x 加仓，共 ${p.maxLayers} 层`
          : `${spacing}；不利方向每层按 ${p.multiplier}x 名义加仓，共 ${p.maxLayers} 层`,
      ],
    },
    {
      stage: '平仓',
      items: [
        `固定止盈：相对持仓均价 ±${p.takeProfitPct * 100}%`,
        p.stopLossPct !== null
          ? `硬止损：相对持仓均价反向 ${p.stopLossPct * 100}%`
          : isCrossMargin
            ? '不设硬止损：价格触及全仓强平价即爆仓，亏损由整个账户权益承担'
            : '不设硬止损：价格触及逐仓强平价即爆仓，本轮保证金基本归零',
        ...(p.trendRegimeReversal
          ? p.trendRegimeStopOnly
            ? [
                `趋势市反向止损：持仓期间按「${trendRuleLabel}」判断方向，与当前持仓同向不操作；方向相反时在信号确认的当根 15m 收盘立即按收盘价平掉当前轮（只收平仓手续费），不在同一收盘价强制开仓`,
                '下一根 15m 收盘按 15m EMA50 × 4H EMA80 趋势过滤重新判断方向与开仓时机（15m EMA50 ≥ 4H EMA80 才开多、15m EMA50 < 4H EMA80 才开空），入场时机、1% 间距、2x、层数与固定止盈沿用 M4 规则；空仓时出现趋势信号不额外开仓，若当根已触发止盈 / 强平则原有离场优先、不再反向止损',
              ]
            : [
                `趋势市止损反手：持仓期间按「${trendRuleLabel}」判断方向，与当前持仓同向不操作；方向相反时在信号确认的当根 15m 收盘立即按收盘价平掉当前轮，并立刻以同一收盘价按趋势信号方向开新一轮；平仓与开仓分别收手续费`,
                '空仓时出现趋势信号不额外开仓，仍按下一根 M4 的 15m EMA50 × 4H EMA80 开首单；若当根已触发止盈 / 强平则原有离场优先、不再反手；反手后新一轮沿用 M4 的 1% 间距、2x、层数与固定止盈',
              ]
          : p.reversalOnTrend
          ? [
              p.entryConfirmTrend
                ? '趋势反转反手：持仓期间 15m EMA50 × 4H EMA80 出现金叉 / 死叉时，当根 15m 收盘立即以收盘价平掉当前轮，并尝试按新趋势方向在同一收盘价开新一轮；平仓与开仓分别收手续费，若新方向未通过标准 6 趋势确认则先空仓等待'
                : '趋势反转反手：持仓期间 15m EMA50 × 4H EMA80 出现金叉 / 死叉时，当根 15m 收盘立即以收盘价平掉当前轮，并按新趋势方向在同一收盘价反向开新一轮；平仓与开仓分别收手续费',
              ...(p.regimeMultiplier
                ? [
                    '反手后的新一轮按当时 BOLL 带宽分位重新选择本轮倍率（趋势市 / 宽幅按当前倍率软马丁 / 其余 2x 二叉马丁），方向由新 EMA 趋势决定',
                  ]
                : []),
              '若交叉发生前当根已触发止盈 / 强平，则按原有离场结束，不再反手',
            ]
          : p.breakoutReversal
            ? [
                '突破止损：持仓期间当根 15m 收盘确认放量向上突破信号时，持多仓同向不动作、继续按 M4 执行，持空仓反向立即按收盘价平空止损（只收平仓费）；确认放量向下突破信号时，持空仓同向不动作，持多仓反向立即按收盘价平多止损（只收平仓费）',
                '止损后不在同一收盘价强制开仓，下一根 15m 收盘严格按 M4 的 15m EMA50 × 4H EMA80 趋势过滤重新判断开仓方向与时机（EMA 未转向时可能继续原方向开仓）；空仓时出现突破不额外开仓；若突破当根已先触发止盈 / 强平，则按原有离场结束，不再止损',
              ]
            : []),
        ...(p.rolloverOnTakeProfit
          ? [
              p.recheckTrendOnRollover
                ? `止盈滚动续单：触发止盈时不等下一根 15m，按当时 15m EMA50 × 4H EMA80 重新判定新一轮方向——同向则多层持仓只平掉超出首单名义 ${p.baseNotional.toFixed(2)} USDT 的部分锁定利润，剩余等值首单的底仓按止盈价立即无缝续开下一轮，仅 1 层持仓时全平并在同一止盈价立即重开首单；反向则整轮全平后在同一止盈价按新方向开首单${p.entryConfirmTrend ? (scheme.id === 'M9' ? '；M9 止盈续单按 15m EMA50 × 4H EMA80 重判方向后直接续开，不再重复标准 6 趋势确认（普通开首单与反手后重新开仓仍需确认）' : '；续单后的新一轮开仓同样受标准 6 趋势确认约束，未确认则先空仓等待') : ''}${p.regimeMultiplier ? `；下一轮首单名义与倍率按当时 BOLL 带宽分位重新选择（趋势市 ${p.regimeMultiplier.trend}x 首单 ${fmtBase(regimeTrendBase)} USDT / 震荡市 ${p.regimeMultiplier.range}x 首单 ${fmtBase(regimeRangeBase)} USDT）` : ''}`
                : p.regimeMultiplier
                  ? `止盈滚动续单（M5 同款，方向延续上一轮）：触发止盈时不等下一根 15m——多层持仓只平掉超出下一轮首单名义的部分锁定利润，剩余等值首单的底仓按止盈价立即无缝续开下一轮；仅 1 层持仓时全平并在同一止盈价立即重开首单；下一轮首单名义与倍率按当时 BOLL 带宽分位重新选择（趋势市 ${p.regimeMultiplier.trend}x 首单 ${fmtBase(regimeTrendBase)} USDT / 震荡市 ${p.regimeMultiplier.range}x 首单 ${fmtBase(regimeRangeBase)} USDT）`
                  : `止盈滚动续单：触发止盈时不等下一根 15m——多层持仓只平掉超出首单名义 ${p.baseNotional.toFixed(2)} USDT 的部分锁定利润，剩余等值首单的底仓按止盈价立即无缝续开下一轮；仅 1 层持仓时全平并在同一止盈价立即重开首单（方向延续上一轮）`,
            ]
          : []),
        p.rolloverOnTakeProfit
          ? '反手 / 止损 / 强平 / 爆仓后下一根 15m 收盘重新开初始订单（止盈滚动续单除外）；同一根 K 线先沿不利方向处理加仓与强平，再检查止盈 / 止损，止盈当根不再二次反手'
          : '平仓 / 爆仓后下一根 15m 收盘重新开初始订单；同一根 K 线先沿不利方向处理加仓与强平，再检查止盈 / 止损',
      ],
    },
    {
      stage: '执行',
      items: [
        `固定本金 100,000 USDT，${marginLabel}保证金，一轮结束才开下一轮`,
        `维持保证金率 ${(p.maintenanceMarginRate * 100).toFixed(1)}% 简化推导强平价；taker 手续费 ${(p.feeRate * 100).toFixed(2)}%，按 8 小时结算点逐期计资金费`,
        '风险建模：保证金占用、强平价、最大浮亏、爆仓次数、最小强平缓冲、含浮亏最大回撤；未模拟滑点 / 插针 / 阶梯维持保证金 / 强平手续费 / ADL',
      ],
    },
  ];
}

/** 状态机马丁格尔：按接口返回的规则 / 状态拆账生成五阶段流程 */
export function buildRegimeMartingaleSteps(input: {
  data: RegimeMartingaleResponse | null;
  loading?: boolean;
}): FlowStep[] {
  const { data, loading } = input;
  const placeholder = loading ? '正在加载状态机马丁格尔回测…' : '暂无回测数据';
  if (!data) {
    return [
      { stage: '数据', items: [placeholder] },
      { stage: '过滤', items: [placeholder] },
      { stage: '开仓', items: [placeholder] },
      { stage: '平仓', items: [placeholder] },
      { stage: '执行', items: [placeholder] },
    ];
  }
  const p = data.params;
  const rules = data.rules;
  return [
    {
      stage: '数据',
      items: STRATEGY_BASES.RM.data,
    },
    {
      stage: '过滤',
      items: rules.filter((rule) =>
        /4H 状态机|ER\(14\)|动态升档|换向接管/.test(rule),
      ),
    },
    {
      stage: '开仓',
      items: [
        ...rules.filter((rule) => /仓位阶梯|补仓间距|15m 开首单/.test(rule)),
        `L0 保证金 ${p.l0Margin.toLocaleString('en-US')} USDT（名义 ${p.l0Notional.toLocaleString(
          'en-US',
        )} USDT），加仓 ${p.stepMult}x、最多 ${p.maxLayers} 层；总上限 ${p.capBaseMargin.toLocaleString(
          'en-US',
        )} / ${p.capBoostMargin.toLocaleString('en-US')} USDT`,
      ],
    },
    {
      stage: '平仓',
      items: rules.filter((rule) =>
        /非对称出场|时间止损|账户硬熔断/.test(rule),
      ),
    },
    {
      stage: '执行',
      items: [
        `固定本金 ${p.principal.toLocaleString('en-US')} USDT，全仓 ${p.leverage}x，一轮结束才开下一轮；维持保证金率 ${(
          p.maintenanceMarginRate * 100
        ).toFixed(1)}%，taker 手续费 ${(p.feeRate * 100).toFixed(2)}%，按 8 小时结算点逐期计资金费`,
        `回测区间 ${data.bars} 根 15m（${data.days} 天），4H 状态使用预热历史计算；信号当根收盘确认、次根 15m 收盘执行；未模拟滑点 / Post-Only 成交率 / 阶梯维持保证金 / ADL`,
        ...data.riskNotes,
      ],
    },
  ];
}

/** 十、多周期趋势共振马丁：按当前子策略的接口规则 / 参数生成五阶段流程 */
export function buildTrendResonanceSteps(input: {
  scheme: TrendResonanceScheme | null;
  data: TrendResonanceResponse | null;
  loading?: boolean;
}): FlowStep[] {
  const { scheme, data, loading } = input;
  const placeholder = loading
    ? '正在加载多周期趋势共振马丁回测…'
    : '暂无回测数据';
  if (!scheme || !data) {
    return [
      { stage: '数据', items: [placeholder] },
      { stage: '过滤', items: [placeholder] },
      { stage: '开仓', items: [placeholder] },
      { stage: '平仓', items: [placeholder] },
      { stage: '执行', items: [placeholder] },
    ];
  }
  const p = scheme.params;
  const tpPct = Number((p.takeProfitPct * 100).toFixed(2));
  const stopText = p.stopLossPct
    ? `硬止损 ${Number((p.stopLossPct * 100).toFixed(2))}%`
    : '不设硬止损（全仓强平兜底）';
  return [
    {
      stage: '数据',
      items: STRATEGY_BASES[scheme.id].data,
    },
    {
      stage: '过滤',
      items: [
        `4H 方向过滤（${p.directionLabel}）：EMA50 / EMA200 + ADX(14) 阈值 ${p.adxRangeMax}；强趋势只顺势，ADX < ${p.adxRangeMax} 宽幅震荡允许双向。`,
        `首单极值确认：RSI(14) < ${p.rsiBuyMax} 抢反弹做多 / RSI(14) > ${p.rsiSellMin} 追顶做空，只在 ${
          p.entryTimeframe === '1h' ? '1H' : '15m'
        } 收盘判定，下一根同周期 K 线反向收盘确认。`,
      ],
    },
    {
      stage: '开仓',
      items: [
        `4H 方向闸门 + ${
          p.entryTimeframe === '1h' ? '1H' : '15m'
        } 布林带实体破轨 / 突破 + RSI 极值，下一根 ${
          p.entryTimeframe === '1h' ? '1H' : '15m'
        } 收阳（做多）/ 收阴（做空）时按确认根收盘价开首单。`,
        `加仓：上一根已收盘 1H ATR(14) × ${p.atr1hMultiple} 为价格间距，沿不利方向触发；每层名义按 ${
          p.fibSequence
            ? `斐波那契 ${p.layerWeights.join('-')}`
            : `${p.multiplier}x 等比`
        }，最多 ${p.maxLayers} 层，各层名义 ${p.layerNotionals
          .map((value) => value.toFixed(2))
          .join(' / ')} USDT（合计上限 ${p.totalNotional.toLocaleString('en-US')} USDT）。`,
      ],
    },
    {
      stage: '平仓',
      items: [
        `固定止盈：相对持仓均价 + ${tpPct}% 整轮全平。`,
        p.midBandExit
          ? '中轨回归止盈：价格先回归上一根已收盘 15m 布林带中轨、且中轨位于盈利方向（多头中轨 > 均价 / 空头中轨 < 均价）时按中轨价先平仓。'
          : '本方案不启用中轨回归止盈，只按固定止盈 / 硬止损 / 强平离场。',
        `硬止损：${stopText}；全仓强平价按维持保证金率 ${(
          data.params.maintenanceMarginRate * 100
        ).toFixed(1)}% 逐根重算，触及即整轮强平。`,
      ],
    },
    {
      stage: '执行',
      items: [
        `固定本金 ${data.params.principal.toLocaleString('en-US')} USDT，${
          p.marginMode === 'cross' ? '全仓' : '逐仓'
        } ${p.leverage}x，每轮最大保证金 ${p.marginBudget.toLocaleString(
          'en-US',
        )} USDT，一轮结束才开下一轮；taker 手续费 ${(
          data.params.feeRate * 100
        ).toFixed(2)}%，按 8 小时结算点逐期计资金费。`,
        `回测区间 ${data.bars} 根 15m（${data.days} 天），4H / 1H 预热历史计算方向与 ATR；逐根 15m 先沿不利方向处理止损 / 加仓 / 强平，再检查止盈与中轨回归；未模拟滑点 / 盘口深度 / 阶梯维持保证金 / ADL。`,
        ...data.riskNotes,
      ],
    },
  ];
}

/** 恐惧指数极值确认：开仓为纯极端情绪阈值，离场取接口文案 */
export function buildFearGreedSteps(input: {
  mode: ExitMode;
  exits: string[];
  exitsReverse: string[];
  bestLabel?: string | null;
  selectionNote?: string | null;
  loading?: boolean;
}): FlowStep[] {
  const { mode, exits, exitsReverse, bestLabel, selectionNote, loading } = input;
  const close = (mode === 'atr' ? exits : exitsReverse).filter(
    (rule) => !NOISE_EXIT.test(rule) && !DATA_RULE.test(rule),
  );
  const placeholder = loading ? '正在加载规则…' : '暂无规则说明';

  return [
    {
      stage: '数据',
      items: STRATEGY_BASES.K2.data,
    },
    {
      stage: '过滤',
      items: [
        '极度恐惧（指数 ≤ 阈值下限）只找做多，极度贪婪（指数 ≥ 阈值上限）只找做空；六档阈值 10/90、15/85、20/80、25/75、30/70、35/65',
        '开仓只按恐惧指数阈值判定，不加任何 K 线确认、冷却期或其他过滤条件，也不设每日限流',
        'K2 不限市况，不设震荡 / 趋势市况闸门',
      ],
    },
    {
      stage: '开仓',
      items: [
        bestLabel
          ? `当前口径胜率最高候选：${bestLabel}${selectionNote ? ` — ${selectionNote}` : ''}`
          : loading
            ? '正在加载 6 档阈值候选…'
            : '暂无可用候选',
      ],
    },
    {
      stage: '平仓',
      items: close.length ? close : [placeholder],
    },
    {
      stage: '执行',
      items: EXECUTION_ITEMS,
    },
  ];
}

/** 十一、月度马丁：按当前子策略的接口规则 / 参数生成五阶段流程 */
export function buildMonthlyMartingaleSteps(input: {
  scheme: MonthlyMartingaleScheme | null;
  data: MonthlyMartingaleResponse | null;
  loading?: boolean;
}): FlowStep[] {
  const { scheme, data, loading } = input;
  const placeholder = loading ? '正在加载月度马丁回测…' : '暂无回测数据';
  if (!scheme || !data) {
    return [
      { stage: '数据', items: [placeholder] },
      { stage: '过滤', items: [placeholder] },
      { stage: '开仓', items: [placeholder] },
      { stage: '平仓', items: [placeholder] },
      { stage: '执行', items: [placeholder] },
    ];
  }
  const p = scheme.params;
  const summary = scheme.monthlySummary;
  return [
    {
      stage: '数据',
      items: STRATEGY_BASES[scheme.id].data,
    },
    {
      stage: '过滤',
      items: [
        `方向（${p.directionLabel}）：15m EMA20 ≥ 4H EMA50 做多、否则做空，多空双向；一轮中途不变。`,
        `标准 6 确认（VWAP ≥ ${p.confirmVwapPct}% + OBV 20 根新高/低 + ATR%(14) 扩张 + 排除 V 反）：普通开首单与止盈续单都要求与方向一致，未确认保持空仓。`,
      ],
    },
    {
      stage: '开仓',
      items: [
        `BOLL(20,2) 带宽分位阈值 ${p.regimeThresholdPct}%：≥ 阈值用 ${p.trendMultiplier}x 软马丁、否则 ${p.rangeMultiplier}x，一轮内倍率固定。`,
        `最多 ${p.maxLayers} 层，固定间距 ${Number((p.spacingPct * 100).toFixed(2))}%；满层名义 ${p.totalNotional.toLocaleString('en-US')} USDT（每轮保证金 ${p.marginBudget.toLocaleString('en-US')} USDT × ${p.leverage}x）。`,
      ],
    },
    {
      stage: '平仓',
      items: [
        `固定止盈 ${Number((p.takeProfitPct * 100).toFixed(2))}%（相对持仓均价）；触发止盈后立即按止盈价滚动续单，续单仍需标准 6 确认。`,
        '不设硬止损，不做趋势市反手 / EMA 交叉反手 / 突破止损；全仓权益推导强平价兜底。',
      ],
    },
    {
      stage: '执行',
      items: [
        `固定本金 ${data.params.principal.toLocaleString('en-US')} USDT，全仓 ${p.leverage}x；维持保证金率 ${(data.params.maintenanceMarginRate * 100).toFixed(1)}%，taker 手续费 ${(data.params.feeRate * 100).toFixed(2)}%，按 8 小时结算点逐期计资金费。`,
        `月度统计：${summary.totalMonths} 个自然月已实现正收益 ${summary.positiveMonths}/${summary.totalMonths}（最差 ${summary.minMonth?.month ?? '--'} ${(summary.minMonth?.pnl ?? 0).toFixed(2)} USDT）；月末含浮亏正收益 ${summary.mtmPositiveMonths}/${summary.totalMonths}（最差 ${summary.minMtmMonth?.month ?? '--'} ${(summary.minMtmMonth?.pnl ?? 0).toFixed(2)} USDT）。`,
        ...scheme.riskNotes.slice(0, 3),
      ],
    },
  ];
}
