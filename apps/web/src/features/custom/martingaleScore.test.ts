import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MartingaleResult } from '@/types/custom';
import {
  MARTINGALE_SCORE_TIP,
  scoreMartingaleScheme,
  type MartingaleScoreInput,
} from './martingaleScore.ts';

interface FixtureOverrides {
  annualizedPct?: number | null;
  yearlyPnl?: { year: number; pnl: number | null }[];
  stats?: Partial<{
    count: number;
    winRate: number;
    profitFactor: number;
    expectancy: number;
    maxDrawdown: number;
    maxConsecutiveLosses: number;
    netPnl: number;
  }>;
  risk?: Partial<{
    maxMtMDrawdownPct: number;
    liquidations: number;
    worstCycleLoss: number;
    worstCycleLossPct: number;
    minLiquidationBufferPct: number;
  }>;
  funding?: { totalCost: number };
  trades?: { fee: number }[];
  floating?: { layerDetails: { fee: number }[] } | null;
  fees?: number;
  principal?: number;
  marginBudget?: number;
}

/** 默认构造一份各维度都满分（100 分）的马丁方案评分输入，按测试需要覆盖各字段 */
function makeInput(overrides: FixtureOverrides = {}): MartingaleScoreInput {
  const stats = {
    count: 220,
    wins: 200,
    losses: 20,
    winRate: 90,
    profitFactor: 2,
    expectancy: 100,
    maxDrawdown: 2,
    maxConsecutiveLosses: 1,
    netPnl: 22_000,
    ...overrides.stats,
  };
  const risk = {
    maxMtMDrawdownPct: 5,
    liquidations: 0,
    worstCycleLoss: -100,
    worstCycleLossPct: -0.1,
    minLiquidationBufferPct: 20,
    ...overrides.risk,
  };
  const result = {
    stats,
    risk,
    funding: { totalCost: 0, ...overrides.funding },
    trades: overrides.trades ?? [],
    floating: overrides.floating ?? null,
  } as unknown as MartingaleResult;

  return {
    annualizedPct:
      overrides.annualizedPct === undefined ? 50 : overrides.annualizedPct,
    yearlyPnl: overrides.yearlyPnl ?? [
      { year: 2025, pnl: 10_000 },
      { year: 2026, pnl: 10_000 },
    ],
    result,
    fees: overrides.fees,
    principal: overrides.principal ?? 100_000,
    marginBudget: overrides.marginBudget ?? 10_000,
  };
}

function partScore(input: MartingaleScoreInput, label: string): number {
  const score = scoreMartingaleScheme(input);
  const part = score.parts.find((item) => item.label === label);
  assert.ok(part, `缺少评分维度：${label}`);
  return part.score;
}

test('满分画像：五个维度全部拿满，总分 100 分 S 级', () => {
  const score = scoreMartingaleScheme(makeInput());
  assert.equal(score.total, 100);
  assert.equal(score.rawTotal, 100);
  assert.equal(score.grade, 'S');
  assert.equal(score.gradeLabel, '优秀');
  assert.deepEqual(score.caps, []);
  assert.deepEqual(
    score.parts.map((part) => [part.label, part.score, part.max]),
    [
      ['收益能力', 30, 30],
      ['回撤控制', 25, 25],
      ['收益质量', 20, 20],
      ['尾部风险', 15, 15],
      ['成本与样本', 10, 10],
    ],
  );
});

test('分段线性计分：中间值按阈值插值并正确四舍五入', () => {
  const score = scoreMartingaleScheme(
    makeInput({
      annualizedPct: 25,
      fees: 30_000,
      stats: {
        count: 120,
        maxDrawdown: 12.5,
        profitFactor: 1.1,
        expectancy: 25,
        winRate: 70,
        maxConsecutiveLosses: 15,
      },
      risk: {
        maxMtMDrawdownPct: 25,
        liquidations: 2,
        worstCycleLossPct: -7,
        minLiquidationBufferPct: 6,
      },
    }),
  );
  const scores = Object.fromEntries(
    score.parts.map((part) => [part.label, part.score]),
  );
  // 收益：年化 25% 插值 14 + 两年盈利 12
  assert.equal(scores['收益能力'], 26);
  // 回撤：已实现 12.5% 插值 10.5 + 含浮亏 25% 插值 5.5
  assert.equal(scores['回撤控制'], 16);
  // 收益质量：盈亏比 1.1 插值 5.75 + 期望 0.25% 插值 2.5 + 胜率 70% 插值 3.5
  assert.equal(scores['收益质量'], 11.75);
  // 尾部风险：爆仓 2 次 5 + 连亏 15 轮 2 + 单轮亏 7% 0.5 + 缓冲 6% 1.2
  assert.equal(scores['尾部风险'], 8.7);
  // 成本：手续费 30% 本金 3 + 120 轮样本 3
  assert.equal(scores['成本与样本'], 6);
  assert.ok(Math.abs(score.rawTotal - 68.45) < 1e-9);
  assert.equal(score.total, 68);
  assert.equal(score.grade, 'B');
  assert.equal(score.gradeLabel, '合格');
  assert.deepEqual(score.caps, []);
});

test('单轮最大亏损按本金占比分档：2% / 5% / 10% 阈值', () => {
  const cases: [number, number][] = [
    [-2, 15],
    [-2.1, 14.5],
    [-5, 14.5],
    [-5.1, 13.5],
    [-10, 13.5],
    [-10.1, 13],
  ];
  for (const [worstLossPct, expectedTail] of cases) {
    const score = partScore(
      makeInput({ risk: { worstCycleLossPct: worstLossPct } }),
      '尾部风险',
    );
    assert.equal(score, expectedTail, `单轮最大亏损 ${worstLossPct}% 时尾部风险分`);
  }
});

test('成本与样本：未传手续费时自动汇总已平仓与未平仓层手续费，负资金费不冲减成本', () => {
  const score = scoreMartingaleScheme(
    makeInput({
      fees: undefined,
      trades: [{ fee: 10_000 }],
      floating: { layerDetails: [{ fee: 10_000 }] },
      funding: { totalCost: -5_000 },
    }),
  );
  const part = score.parts.find((item) => item.label === '成本与样本');
  assert.ok(part);
  assert.equal(part.score, 8);
  assert.match(part.detail, /手续费\+资金费 20\.0% 本金（4\.0\/6）/);

  const positiveFunding = partScore(
    makeInput({ fees: 5_000, funding: { totalCost: 5_000 } }),
    '成本与样本',
  );
  // 5,000 手续费 + 5,000 净资金费 = 本金 10% → 成本 6 分 + 样本 4 分
  assert.equal(positiveFunding, 10);
});

test('封顶规则：负收益、两年双亏、爆仓重亏、高频爆仓、样本不足逐一触发', () => {
  const negative = scoreMartingaleScheme(
    makeInput({ annualizedPct: -5, stats: { netPnl: -1 } }),
  );
  assert.equal(negative.total, 55);
  assert.ok(
    negative.caps.some((cap) => cap.includes('分年年化均值 ≤ 0 或净盈亏 ≤ 0')),
  );

  const bothYearsLosing = scoreMartingaleScheme(
    makeInput({
      annualizedPct: 10,
      yearlyPnl: [
        { year: 2025, pnl: -1 },
        { year: 2026, pnl: -2 },
      ],
      stats: { netPnl: 100 },
    }),
  );
  assert.equal(bothYearsLosing.total, 50);
  assert.ok(bothYearsLosing.caps.some((cap) => cap.includes('两年均亏损')));

  const liquidationHeavyLoss = scoreMartingaleScheme(
    makeInput({ risk: { liquidations: 1, worstCycleLossPct: -11 } }),
  );
  assert.equal(liquidationHeavyLoss.total, 60);
  assert.ok(
    liquidationHeavyLoss.caps.some((cap) => cap.includes('单轮最大亏损超过本金 10%')),
  );

  const frequentLiquidation = scoreMartingaleScheme(
    makeInput({ risk: { liquidations: 10, worstCycleLossPct: -0.1 } }),
  );
  assert.equal(frequentLiquidation.total, 65);
  assert.ok(
    frequentLiquidation.caps.some((cap) => cap.includes('爆仓 / 强平次数 ≥ 10')),
  );

  const lowSample = scoreMartingaleScheme(
    makeInput({ stats: { count: 29 } }),
  );
  assert.equal(lowSample.total, 70);
  assert.ok(lowSample.caps.some((cap) => cap.includes('完成轮次不足 30')));

  const annualizedNull = scoreMartingaleScheme(
    makeInput({ annualizedPct: null, stats: { netPnl: 1000 } }),
  );
  assert.equal(annualizedNull.total, 55);
  assert.ok(
    annualizedNull.parts.find((part) => part.label === '收益能力')?.detail.includes('+0.0%'),
  );
});

test('多个封顶同时触发时取最严格上限', () => {
  const score = scoreMartingaleScheme(
    makeInput({
      annualizedPct: -1,
      yearlyPnl: [
        { year: 2025, pnl: -5 },
        { year: 2026, pnl: -5 },
      ],
      stats: { netPnl: -1, count: 10 },
      risk: { liquidations: 10, worstCycleLossPct: -15 },
    }),
  );
  assert.equal(score.caps.length, 5);
  assert.equal(score.total, 50);
  assert.equal(score.grade, 'C');
});

test('等级边界：S / A / B / C / D 五档均可命中', () => {
  const s = scoreMartingaleScheme(makeInput());
  assert.equal(s.grade, 'S');

  const a = scoreMartingaleScheme(
    makeInput({
      annualizedPct: 30,
      fees: 20_000,
      stats: {
        count: 200,
        maxDrawdown: 15,
        profitFactor: 1.2,
        expectancy: 50,
        winRate: 80,
        maxConsecutiveLosses: 5,
      },
      risk: {
        maxMtMDrawdownPct: 20,
        worstCycleLossPct: -5,
        minLiquidationBufferPct: 10,
      },
    }),
  );
  assert.equal(a.total, 82);
  assert.equal(a.grade, 'A');
  assert.equal(a.gradeLabel, '良好');

  const b = scoreMartingaleScheme(
    makeInput({
      annualizedPct: 25,
      fees: 30_000,
      stats: {
        count: 120,
        maxDrawdown: 12.5,
        profitFactor: 1.1,
        expectancy: 25,
        winRate: 70,
        maxConsecutiveLosses: 15,
      },
      risk: {
        maxMtMDrawdownPct: 25,
        liquidations: 2,
        worstCycleLossPct: -7,
        minLiquidationBufferPct: 6,
      },
    }),
  );
  assert.equal(b.grade, 'B');

  const c = scoreMartingaleScheme(
    makeInput({
      annualizedPct: 10,
      fees: 45_000,
      stats: {
        count: 100,
        maxDrawdown: 25,
        profitFactor: 0.9,
        expectancy: 25,
        winRate: 50,
        maxConsecutiveLosses: 10,
      },
      risk: {
        maxMtMDrawdownPct: 35,
        liquidations: 4,
        worstCycleLossPct: -9,
        minLiquidationBufferPct: 3,
      },
    }),
  );
  assert.equal(c.total, 45);
  assert.equal(c.grade, 'C');
  assert.equal(c.gradeLabel, '偏弱');

  const d = scoreMartingaleScheme(
    makeInput({
      annualizedPct: 5,
      fees: 60_000,
      stats: {
        count: 20,
        maxDrawdown: 40,
        profitFactor: 0.5,
        expectancy: 0,
        winRate: 35,
        maxConsecutiveLosses: 30,
      },
      risk: {
        maxMtMDrawdownPct: 50,
        worstCycleLossPct: -12,
        minLiquidationBufferPct: 2,
      },
    }),
  );
  assert.equal(d.total, 23);
  assert.equal(d.grade, 'D');
  assert.equal(d.gradeLabel, '不建议');
});

test('口径说明包含权重与封顶提示', () => {
  assert.match(MARTINGALE_SCORE_TIP, /收益能力 30/);
  assert.match(MARTINGALE_SCORE_TIP, /回撤控制 25/);
  assert.match(MARTINGALE_SCORE_TIP, /收益质量 20/);
  assert.match(MARTINGALE_SCORE_TIP, /尾部风险 15/);
  assert.match(MARTINGALE_SCORE_TIP, /成本与样本 10/);
  assert.match(MARTINGALE_SCORE_TIP, /封顶规则/);
});
