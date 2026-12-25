import type { MartingaleResult } from '@/types/custom';

export interface MartingaleScorePart {
  label: string;
  score: number;
  max: number;
  detail: string;
}

export interface MartingaleScoreResult {
  /** 未封顶前的加权总分 */
  rawTotal: number;
  /** 封顶后的最终总分（四舍五入取整） */
  total: number;
  grade: 'S' | 'A' | 'B' | 'C' | 'D';
  gradeLabel: string;
  parts: MartingaleScorePart[];
  caps: string[];
}

export interface MartingaleScoreInput {
  /** 分年年化收益率的算术平均（仅用于评分参考，页面按自然年分别展示年化） */
  annualizedPct: number | null;
  yearlyPnl: { year: number; pnl: number | null }[];
  result: MartingaleResult;
  /** 累计手续费：不传时按已平仓轮 fee + 未平仓层手续费自动求和 */
  fees?: number;
  principal: number;
  marginBudget: number;
}

export const MARTINGALE_SCORE_TIP =
  '综合评分（100 分制绝对评分，仅适用于合约马丁格尔方案）：收益能力 30 分（分年年化收益率均值 18 分 + 2025 / 2026 两年各盈利 6 分）、回撤控制 25 分（已实现最大回撤 15 分 + 含浮亏最大回撤 10 分）、收益质量 20 分（盈亏比 8 分 + 每笔期望 8 分 + 胜率 4 分）、尾部风险 15 分（爆仓 7 分 + 最大连亏 4 分 + 单轮最大亏损 2 分 + 最小强平缓冲 2 分）、成本与样本 10 分（手续费 + 资金费占本金 6 分 + 完成轮次样本充足度 4 分）。封顶规则：分年年化均值 ≤0 或净盈亏 ≤0 最高 55 分；两年均亏损最高 50 分；出现爆仓且单轮最大亏损 >10% 本金最高 60 分；爆仓 ≥10 次最高 65 分；完成轮次 <30 最高 70 分。阈值均为经验性分段，仅供参考。';

function clampScore(value: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(max, value));
}

/** 分段线性插值：points 按 x 升序，超出两端取端点值 */
function interpolate(value: number, points: [number, number][]): number {
  if (!Number.isFinite(value)) return points[0][1];
  if (value <= points[0][0]) return points[0][1];
  const last = points[points.length - 1];
  if (value >= last[0]) return last[1];
  for (let index = 1; index < points.length; index += 1) {
    const [x1, y1] = points[index];
    const [x0, y0] = points[index - 1];
    if (value <= x1) {
      return y0 + ((value - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return last[1];
}

const fmt1 = (value: number) => value.toFixed(1);

/**
 * 合约马丁格尔候选方案综合评分（100 分制绝对评分）：
 * 收益能力 30 + 回撤控制 25 + 收益质量 20 + 尾部风险 15 + 成本与样本 10。
 * 另对负收益、两年双亏、爆仓 + 单轮重亏、样本不足、高频爆仓设置总分封顶。
 */
export function scoreMartingaleScheme(
  input: MartingaleScoreInput,
): MartingaleScoreResult {
  const { annualizedPct, yearlyPnl, result, principal, marginBudget } = input;
  const stats = result.stats;
  const risk = result.risk;
  const annualized = annualizedPct ?? 0;
  const fees =
    input.fees ??
    result.trades.reduce((sum, trade) => sum + trade.fee, 0) +
      (result.floating?.layerDetails.reduce((sum, layer) => sum + layer.fee, 0) ??
        0);

  // 1. 收益能力 30 = 分年年化均值 18 + 两年稳定性 12
  const annualScore = clampScore(
    interpolate(annualized, [
      [0, 0],
      [10, 6],
      [20, 12],
      [30, 16],
      [50, 18],
    ]),
    18,
  );
  const coveredYears = yearlyPnl.filter((item) => item.pnl !== null);
  const yearScore = coveredYears.reduce(
    (sum, item) => sum + ((item.pnl ?? 0) > 0 ? 6 : 0),
    0,
  );
  const yearsDetail = yearlyPnl
    .map((item) => {
      if (item.pnl === null) return `${item.year} 无数据`;
      return `${item.year} ${item.pnl > 0 ? '盈利 +6' : '亏损 +0'}`;
    })
    .join(' · ');
  const returnScore = annualScore + yearScore;

  // 2. 回撤控制 25 = 已实现最大回撤 15 + 含浮亏最大回撤 10
  const realizedDdScore = clampScore(
    interpolate(stats.maxDrawdown, [
      [5, 15],
      [10, 12],
      [15, 9],
      [20, 6],
      [30, 3],
      [40, 0],
    ]),
    15,
  );
  const mtmDdScore = clampScore(
    interpolate(risk.maxMtMDrawdownPct, [
      [10, 10],
      [20, 7],
      [30, 4],
      [50, 0],
    ]),
    10,
  );
  const drawdownScore = realizedDdScore + mtmDdScore;

  // 3. 收益质量 20 = 盈亏比 8 + 每笔期望 8 + 胜率 4
  const payoffScore = clampScore(
    interpolate(stats.profitFactor, [
      [0.5, 0],
      [0.8, 3],
      [1, 5],
      [1.2, 6.5],
      [1.5, 8],
    ]),
    8,
  );
  const expectancyPct =
    marginBudget > 0 ? (stats.expectancy / marginBudget) * 100 : 0;
  const expectancyScore = clampScore(
    interpolate(expectancyPct, [
      [0, 0],
      [0.5, 5],
      [1, 8],
    ]),
    8,
  );
  const winRateScore = clampScore(
    interpolate(stats.winRate, [
      [35, 0],
      [45, 2],
      [60, 3],
      [80, 4],
    ]),
    4,
  );
  const qualityScore = payoffScore + expectancyScore + winRateScore;

  // 4. 尾部风险 15 = 爆仓 7 + 最大连亏 4 + 单轮最大亏损 2 + 最小强平缓冲 2
  const liquidationScore =
    risk.liquidations === 0
      ? 7
      : risk.liquidations <= 3
        ? 5
        : risk.liquidations <= 10
          ? 2
          : 0;
  const lossStreakScore = clampScore(
    interpolate(stats.maxConsecutiveLosses, [
      [5, 4],
      [10, 3],
      [20, 1],
      [30, 0],
    ]),
    4,
  );
  const worstLossPct = Math.abs(risk.worstCycleLossPct);
  const worstLossScore =
    worstLossPct <= 2 ? 2 : worstLossPct <= 5 ? 1.5 : worstLossPct <= 10 ? 0.5 : 0;
  const liqBufferScore = clampScore(
    interpolate(risk.minLiquidationBufferPct, [
      [2, 0],
      [5, 1],
      [10, 2],
    ]),
    2,
  );
  const tailScore =
    liquidationScore + lossStreakScore + worstLossScore + liqBufferScore;

  // 5. 成本与样本 10 = 手续费+资金费占本金 6 + 样本充足度 4
  const costAmount = fees + Math.max(0, result.funding.totalCost);
  const costPct = principal > 0 ? (costAmount / principal) * 100 : 0;
  const costScore = clampScore(
    interpolate(costPct, [
      [10, 6],
      [20, 4],
      [40, 2],
      [60, 0],
    ]),
    6,
  );
  const rounds = stats.count;
  const sampleScore =
    rounds >= 200 ? 4 : rounds >= 100 ? 3 : rounds >= 50 ? 2 : rounds >= 20 ? 1 : 0;
  const costAndSampleScore = costScore + sampleScore;

  const parts: MartingaleScorePart[] = [
    {
      label: '收益能力',
      score: returnScore,
      max: 30,
      detail: `分年年化均值 ${annualized >= 0 ? '+' : ''}${fmt1(annualized)}%（${fmt1(annualScore)}/18）· ${yearsDetail}`,
    },
    {
      label: '回撤控制',
      score: drawdownScore,
      max: 25,
      detail: `已实现最大回撤 ${fmt1(stats.maxDrawdown)}%（${fmt1(realizedDdScore)}/15）· 含浮亏最大回撤 ${fmt1(risk.maxMtMDrawdownPct)}%（${fmt1(mtmDdScore)}/10）`,
    },
    {
      label: '收益质量',
      score: qualityScore,
      max: 20,
      detail: `盈亏比 ${fmt1(stats.profitFactor)}（${fmt1(payoffScore)}/8）· 每笔期望 ${stats.expectancy >= 0 ? '+' : ''}${fmt1(stats.expectancy)} USDT（${fmt1(expectancyScore)}/8）· 胜率 ${fmt1(stats.winRate)}%（${fmt1(winRateScore)}/4）`,
    },
    {
      label: '尾部风险',
      score: tailScore,
      max: 15,
      detail: `爆仓 ${risk.liquidations} 次（${fmt1(liquidationScore)}/7）· 最大连亏 ${stats.maxConsecutiveLosses} 轮（${fmt1(lossStreakScore)}/4）· 单轮最大亏损 ${fmt1(worstLossPct)}% 本金（${fmt1(worstLossScore)}/2）· 最小强平缓冲 ${fmt1(risk.minLiquidationBufferPct)}%（${fmt1(liqBufferScore)}/2）`,
    },
    {
      label: '成本与样本',
      score: costAndSampleScore,
      max: 10,
      detail: `手续费+资金费 ${fmt1(costPct)}% 本金（${fmt1(costScore)}/6）· 完成 ${rounds} 轮（${fmt1(sampleScore)}/4）`,
    },
  ];

  const rawTotal = parts.reduce((sum, part) => sum + part.score, 0);
  let cap = 100;
  const caps: string[] = [];
  const applyCap = (value: number, reason: string) => {
    if (value < cap) cap = value;
    caps.push(reason);
  };
  if (annualized <= 0 || stats.netPnl <= 0) {
    applyCap(55, '分年年化均值 ≤ 0 或净盈亏 ≤ 0：总分封顶 55');
  }
  if (coveredYears.length > 0 && coveredYears.every((item) => (item.pnl ?? 0) < 0)) {
    applyCap(50, '2025 与 2026 两年均亏损：总分封顶 50');
  }
  if (risk.liquidations > 0 && worstLossPct > 10) {
    applyCap(60, '出现爆仓且单轮最大亏损超过本金 10%：总分封顶 60');
  }
  if (risk.liquidations >= 10) {
    applyCap(65, '爆仓 / 强平次数 ≥ 10（尾部风险高）：总分封顶 65');
  }
  if (rounds < 30) {
    applyCap(70, '完成轮次不足 30（样本不足）：总分封顶 70');
  }

  const total = Math.round(Math.min(rawTotal, cap));
  const grade: MartingaleScoreResult['grade'] =
    total >= 85 ? 'S' : total >= 70 ? 'A' : total >= 55 ? 'B' : total >= 40 ? 'C' : 'D';
  const gradeLabel =
    grade === 'S'
      ? '优秀'
      : grade === 'A'
        ? '良好'
        : grade === 'B'
          ? '合格'
          : grade === 'C'
            ? '偏弱'
            : '不建议';

  return { rawTotal, total, grade, gradeLabel, parts, caps };
}
