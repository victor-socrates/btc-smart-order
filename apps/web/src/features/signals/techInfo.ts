import type { StrategyId } from '@/types/signals';
import type { IndicatorConfig } from '@/features/market/lib/indicators';

/** 技术项用法查表：A–F 之外的策略页（如 KDJ 双周期拐点共振 K1 / 恐惧指数极值确认 K2）也在这里登记 */
export type TechUsageKey = StrategyId | 'K1' | 'K2';

/** 技术项的唯一标识，供 hover 解释卡片查表 */
export type TechId =
  | 'kline'
  | 'ma'
  | 'ema'
  | 'boll'
  | 'macd'
  | 'kdj'
  | 'rsi'
  | 'volume'
  | 'td'
  | 'cci'
  | 'adx'
  | 'bbi'
  | 'atr'
  | 'ichimoku'
  | 'alligator'
  | 'dc'
  | 'kc'
  | 'ene'
  | 'sar'
  | 'vpvr'
  | 'chips'
  | 'bigTrade'
  | 'mainMoney'
  | 'depth'
  | 'fearGreed';

export interface TechDoc {
  /** 指标全称 */
  name: string;
  /** 一句话说明它衡量什么 */
  role: string;
  /** 计算方式与参数含义 */
  formula: string;
  /** 当前实际参数值 */
  params: (config: IndicatorConfig) => string;
  /** 在该策略的开仓判断里承担什么角色 */
  usage: Partial<Record<TechUsageKey, string>>;
}

/**
 * 技术项解释文档。文案逐条对齐 apps/api/src/signals/strategies.ts 里各
 * evaluateX 的真实判断与 buildSeries 的真实周期；没有单独建模的一律写明，
 * 不补不存在的算法。
 */
export const TECH_DOCS: Record<TechId, TechDoc> = {
  kline: {
    name: 'K 线主图',
    role: '展示开高低收与成交量，是所有策略判断的原始输入。',
    formula: '每根 15 分钟 K 线包含开盘、最高、最低、收盘与成交量；策略只用已收盘的那一根。',
    params: () => '15m · 1000 根',
    usage: {
      K1: '拐点只在已收盘的 15m K 线上判定；1h 确认同样只用收盘时间不晚于开仓那根 15m 的 1h，盘中数据一律不参与。',
      K2: '策略只用恐惧指数阈值判断方向与是否开仓，不再叠加任何 K 线确认条件；每根已收盘 15m K 线都按当天生效的指数检查，处于极端区间且空仓就按该根收盘价入场，不设每日限流、冷却期或其他过滤条件。',
    },
  },
  ma: {
    name: 'MA · 简单移动平均线',
    role: '衡量 N 根收盘价的平均水平，判断价格站在均线上方还是下方。',
    formula:
      'MA(N) = 最近 N 根收盘价之和 ÷ N。周期越大越平滑、滞后越明显；BBI 里还会用到 MA3 / MA6 / MA12 / MA24。',
    params: (config) =>
      `MA(${config.ma.periods.join(', ')})${config.ma.enabled ? '' : ' · 图表当前未开启'}`,
    usage: {
      C: '与 BBI、EMA 一起做趋势分类：要求 MA5 > MA20；本根 MA5 上穿 MA20 是三组「新穿越」之一（另两组是收盘破 BBI、EMA12 穿 EMA26），任一发生即可满足本根穿越条件。',
    },
  },
  ema: {
    name: 'EMA · 指数移动平均线',
    role: '给近期价格更高权重，比同周期 MA 更快反映趋势转向。',
    formula: 'EMA(N) 按 α = 2 ÷ (N + 1) 递推：EMA = 收盘 × α + 前值 × (1 − α)。',
    params: (config) =>
      `EMA(${config.ema.periods.join(', ')})${config.ema.enabled ? '' : ' · 图表当前未开启'}`,
    usage: {
      B: 'EMA20 > EMA60 定多头方向；价格回踩 EMA20 不破（最低 ≤ EMA20 + 0.2×ATR 且收盘仍在 EMA20 上方）记一票。',
      C: '要求 EMA12 > EMA26；本根 EMA12 上穿 EMA26 是三组「新穿越」之一，与 MA5 穿 MA20、收盘破 BBI 任一发生即可满足本根穿越条件。',
    },
  },
  boll: {
    name: 'BOLL · 布林带',
    role: '用均线加减标准差画出波动通道，判断价格是否贴边或突破。',
    formula:
      '中轨 = MA(period)；上/下轨 = 中轨 ± mult × period 根收盘价的总体标准差（本仓库用 20 与 2）。',
    params: (config) => `BOLL(${config.boll.period}, ${config.boll.mult})`,
    usage: {
      A: '收盘 ≤ 下轨 × 1.001 记「触及下轨」票（做多），≥ 上轨 × 0.999 记「触及上轨」票（做空），是六项投票之一。',
      E: '收盘突破上轨算一次通道突破，且上一根仍在上轨下方时才计为「本根新突破」。',
    },
  },
  macd: {
    name: 'MACD · 指数平滑异同移动平均',
    role: '用两条 EMA 的差衡量趋势动能，柱体变化反映动能增强或衰减。',
    formula:
      'DIF = EMA(fast) − EMA(slow)；DEA = DIF 的 signal 期 EMA；柱 = DIF − DEA。参数 (12, 26, 9) 分别是快线、慢线、信号线周期。',
    params: (config) =>
      `MACD(${config.macd.fast}, ${config.macd.slow}, ${config.macd.signal})`,
    usage: {
      A: '只看柱：做多要求柱由负转强（本根 > 上一根且上一根 < 0），做空相反，不看金叉死叉。',
      B: '要求 DIF > 0（零轴上方）且柱由负转正，才算「MACD 零轴上金叉」一票。',
    },
  },
  kdj: {
    name: 'KDJ · 随机指标',
    role: '衡量收盘价在最近 N 根价格区间里的相对位置，判断短期超买超卖与拐头。',
    formula:
      'RSV = (收盘 − N 根最低) ÷ (N 根最高 − N 根最低) × 100；K 为 RSV 的 k 期平滑，D 为 K 的 d 期平滑，J = 3K − 2D。',
    params: (config) => `KDJ(${config.kdj.n}, ${config.kdj.k}, ${config.kdj.d})`,
    usage: {
      A: 'K < 25 且 K 上穿 D 记低位金叉票；K > 75 且 K 下穿 D 记高位死叉票。',
      B: 'K < 55 且 K 上穿 D 记「回调到位」一票。',
      K1: '双周期用法：15m K 上穿 / 下穿 D 定义拐点与方向（交易周期），1h KDJ 只做同向确认——三档口径均单向放宽：A 严格同小时要求 15m 拐点收盘时间与 1h 拐点相同，B 放宽一根允许 15m 收盘比 1h 晚 0~1 根 15m，C 放宽两根允许晚 0~2 根 15m；1h 拐点收盘晚于 15m 拐点一律不匹配（避免未来数据），且只用已收盘的 1h。J 拐头同向是硬性条件：15m 的 J 要由降转升才做多、由升转降才做空。策略为反手模式：没有止损止盈超时，出现反向共振就在同一根 15m 收盘价平旧仓并开反向仓。',
    },
  },
  rsi: {
    name: 'RSI · 相对强弱指标',
    role: '衡量一段时间内涨跌力量对比，用来判断超买超卖。',
    formula:
      'RSI = 100 − 100 ÷ (1 + 平均涨幅 ÷ 平均跌幅)；周期 14 表示取最近 14 根的涨跌均值做 Wilder 平滑。',
    params: (config) =>
      `RSI(${config.rsi.periods.join(', ')})${config.rsi.enabled ? '' : ' · 图表当前未开启'}`,
    usage: {
      A: 'RSI < 32 记超卖票，> 68 记超买票，属于动量家族的一票。',
    },
  },
  volume: {
    name: 'VOL · 成交量与均量',
    role: '成交量反映参与度，配合均量判断当根是否放量。',
    formula: '均量 = 成交量序列的 MA(N)；放量倍数 = 当根成交量 ÷ 当根均量。',
    params: (config) =>
      `量能均线 MA(${config.volume.maPeriods.join(', ')})${
        config.volume.enabled ? '' : ' · 图表当前未开启'
      }`,
    usage: {
      A: '当根量 > 1.5 × MA5 记「成交量放大 1.5×」一票。',
      B: '当根量 > 1.2 × MA10 记放量一票。',
      F: '作为量价代理的放量基准：大额成交要求当根量 ≥ 3 × MA20，主力大单只累加成交量 ≥ 2 × MA20 的 K 线。',
    },
  },
  td: {
    name: 'TD · DeMark Sequential',
    role: '用连续条件计数识别趋势衰竭，计数到位常被视为反转窗口。',
    formula:
      '买入结构：连续 9 根收盘价低于各自前第 4 根收盘价；Countdown 在结构成立后按「收盘 ≤ 前 2 根最低价」继续计数到 13。',
    params: () => '结构 9 / Countdown 13（固定口径）',
    usage: {
      D: '结构 9 刚完成、或 Countdown ≥ 13 记一项形态证据；与一目、鳄鱼线合计 ≥ 2 项才进场。',
    },
  },
  cci: {
    name: 'CCI · 顺势指标',
    role: '衡量典型价偏离其均值的程度，识别超买超卖与趋势启动。',
    formula:
      'CCI = (典型价 − 典型价的 MA20) ÷ (0.015 × 平均绝对偏差)，典型价 = (最高 + 最低 + 收盘) ÷ 3。',
    params: () => 'CCI(20)',
    usage: {
      A: 'CCI < −100 记超卖票，> 100 记超买票，是六项投票里的动量项。',
    },
  },
  adx: {
    name: 'ADX · 平均趋向指数',
    role: '只衡量趋势强弱、不指方向，用来区分震荡与趋势行情。',
    formula:
      '先由 +DM / −DM 平滑得到 +DI、−DI，DX = |+DI − −DI| ÷ (+DI + −DI)，ADX 是 DX 的 14 期平滑。14 是平滑窗口，不是价格周期。',
    params: () => 'ADX(14)',
    usage: {
      A: 'ADX ≥ 25 直接不做，是「只在震荡里交易」的硬闸门。',
      B: 'ADX ≥ 20 才承认有趋势，方向由 EMA20 / EMA60 决定。',
      C: 'ADX ≥ 18 才允许进场。',
    },
  },
  bbi: {
    name: 'BBI · 多空指标',
    role: '把四条不同周期均线合成一条多空分界线。',
    formula: 'BBI = (MA3 + MA6 + MA12 + MA24) ÷ 4。',
    params: () => 'BBI(3, 6, 12, 24)',
    usage: {
      C: '收盘 > BBI 属于多头分类；本根刚从下方突破 BBI 记一次上穿证据。',
    },
  },
  atr: {
    name: 'ATR · 平均真实波幅',
    role: '衡量平均波动幅度，把止损止盈换算成与波动匹配的价格距离。',
    formula:
      'TR = max(最高 − 最低, |最高 − 昨收|, |最低 − 昨收|)；ATR 是 TR 的 14 期 Wilder 平滑。',
    params: () => 'ATR(14)',
    usage: {
      D: '鳄鱼线张口宽度要与 0.1×ATR 比较；该策略止损 2×ATR、止盈 4×ATR 也按它换算。',
    },
  },
  ichimoku: {
    name: '一目均衡表（Ichimoku）',
    role: '用区间中值线判断多空结构，云层代表中期均衡区、也当支撑压力。',
    formula:
      '转换线 = (9 根最高 + 9 根最低) ÷ 2；基准线 = 26 根区间中值；先行带 A = (转换 + 基准) ÷ 2、先行带 B = 52 根区间中值。',
    params: () => '一目(9, 26, 52)',
    usage: {
      D: '收盘站上云层且转换线 > 基准线记一项结构证据；本根刚上穿云层或刚金叉也视为「新发生」。',
    },
  },
  alligator: {
    name: '鳄鱼线（Alligator）',
    role: '三条错位平滑线，判断趋势是否「张口」以及方向。',
    formula:
      '颚 = 13 根平滑（前移 8）、齿 = 8 根平滑（前移 5）、唇 = 5 根平滑（前移 3）；张口宽度取唇与颚之差。',
    params: () => '鳄鱼线(13 / 8 / 5)',
    usage: {
      D: '要求唇 > 齿 > 颚且张口宽度 > 0.1×ATR 记一项；本根唇刚上穿齿视为「新发生」。',
    },
  },
  dc: {
    name: 'DC · 唐奇安通道',
    role: '以最近 N 根的最高/最低价画通道，突破上轨代表创出阶段新高。',
    formula:
      '上轨 = 最近 20 根最高价的最大值、下轨 = 最近 20 根最低价的最小值；当前代码窗口 i−19..i 包含当根 K 线。',
    params: () => '唐奇安(20)',
    usage: {
      E: '按设计收盘突破上轨 / 跌破下轨算一次通道突破；但当前实现窗口包含当根，上轨 ≥ 当根最高 ≥ 收盘，这一票实际永远不会命中。',
    },
  },
  kc: {
    name: 'KC · 肯特纳通道',
    role: '用均线 ± ATR 画出随波动自适应的通道，突破上轨代表强势。',
    formula: '中轨 = EMA20，上/下轨 = 中轨 ± 2 × ATR(14)。',
    params: () => '肯特纳(EMA20 ± 2×ATR)',
    usage: {
      E: '收盘突破上轨算一次通道突破，同样要求上一根在上轨下方才算「新突破」。',
    },
  },
  ene: {
    name: 'ENE · 轨道线',
    role: '用均线按固定百分比外扩成轨道，突破上轨视为强势突破。',
    formula: '上轨 = MA20 × 1.02，下轨 = MA20 × 0.98。',
    params: () => 'ENE(MA20 ± 2%)',
    usage: {
      E: '收盘突破上轨算一次通道突破，要求上一根在上轨下方。',
    },
  },
  sar: {
    name: 'SAR · 抛物线转向',
    role: '用点位翻转提示趋势方向改变，翻多翻空都是趋势信号。',
    formula:
      '加速因子从 0.02 起步、每次创新高/低加 0.02、上限 0.2，价格穿越 SAR 即翻向。',
    params: () => 'SAR(0.02, 0.2)',
    usage: {
      E: '本根由空翻多算一次命中，并直接视为「新突破」，是五项里唯一自带 freshness 的一项。',
    },
  },
  vpvr: {
    name: 'VPVR · 分价成交量分布',
    role: '按价格统计成交量，找出成交最密集的价位与价值区，作为支撑压力参考。',
    formula:
      '滚动 96 根 K 线，用典型价把成交量分到 24 个价格桶；量最大的桶是 POC，价值区从 POC 向两侧累计到 70% 成交量得到 VAH / VAL。',
    params: () => 'VPVR(96 根 / 24 桶 / 70%)',
    usage: {
      F: '收盘站上价值区上沿 VAH 记一项，且上一根还在 VAH 下方才算「本根新发生」。',
    },
  },
  chips: {
    name: '筹码分布（成本分布）',
    role: '估算持仓成本分布，用获利盘比例判断上方抛压与下方承接。',
    formula:
      '取最近 480 根 K 线，把每根成交量按典型价分到 40 个价格桶，统计当前收盘价以下（按桶边界插值）的筹码占比。',
    params: () => '筹码分布(480 根 / 40 桶)',
    usage: {
      F: '获利盘比例从 ≤ 50% 转为 > 50% 记一项，是五项量价投票之一。',
    },
  },
  bigTrade: {
    name: '大额成交',
    role: '用「单根放量 + 收在高位」近似大额主动买入。',
    formula: '当根成交量 ≥ 3 × MA20，且收盘价高于当根 (最高 + 最低) ÷ 2。',
    params: () => '3 × 20 根均量',
    usage: {
      F: '满足条件即记一项；只有本根才满足时才算「新发生」。',
    },
  },
  mainMoney: {
    name: '主力大单（放量代理）',
    role: '历史回测没有逐笔大单，用放量 K 线的方向净额作为主力资金代理。',
    formula:
      '单根净额 = (2 × (收盘 − 最低) ÷ (最高 − 最低) − 1) × 成交量；只累加最近 12 根里成交量 ≥ 2 × MA20 的那几根。',
    params: () => '12 根窗口 · 放量 ≥ 2 × MA20',
    usage: {
      F: '12 根内的大单净额由负转正记一项，作为资金流入的代理证据。',
    },
  },
  depth: {
    name: '买盘承接占比（盘口代理）',
    role: '没有盘口快照，用收盘价在 K 线区间中的位置与成交量加权，代理买盘承接力度。',
    formula:
      '承接占比 = Σ(成交量 × (收盘 − 最低) ÷ (最高 − 最低)) ÷ Σ成交量，窗口 12 根，取值 0–1。',
    params: () => '12 根窗口',
    usage: {
      F: '承接占比 > 60% 且高于上一根记一项，代表买盘吃单转强。',
    },
  },
  fearGreed: {
    name: '恐惧贪婪指数（FNG）',
    role: '衡量市场参与者情绪，0–100；数值越低越恐惧、越高越贪婪，用来定义极端情绪区间。',
    formula:
      '来自 alternative.me 的每日恐惧贪婪指数（按日更新，UTC 00:00 生效）。策略按逆向使用：指数 ≤ 阈值下限视为极度恐惧只找做多，指数 ≥ 阈值上限视为极度贪婪只找做空；六档阈值组合为 10/90、15/85、20/80、25/75、30/70、35/65，不加 K 线确认。',
    params: () => 'alternative.me 日线 0–100',
    usage: {
      K2: '唯一开仓依据：指数 ≤ 阈值下限做多、≥ 阈值上限做空，不叠加任何 K 线确认；每根已收盘 15m K 线都检查一次阈值，极端区间内空仓即按该根收盘价开仓，不设每日限流。',
    },
  },
};

/** 查表：该技术项在这个策略里的用法，未建模时给出统一说明 */
export function techUsage(id: TechId, strategy: TechUsageKey): string {
  return (
    TECH_DOCS[id].usage[strategy] ??
    '该策略仅把它作为辅助参考，未单独建模，也没有独立的进出场条件。'
  );
}
