import { Injectable, Logger } from '@nestjs/common';
import { MarketService } from '../market/market.service';
import { atr } from '../signals/indicators';
import { STRATEGY_START_TS, windowDays } from '../backtest/window';
import { OkxMetricsService } from '../sentiment/okx-metrics.service';
import {
  MARTINGALE_START_BALANCE,
  type MartingaleCandle,
  type MartingaleResult,
} from './martingale-engine';
import {
  REGIME_MARTINGALE_DEFAULT_CONFIG,
  build4HRegimeSeries,
  buildEntrySignalContext,
  runRegimeMartingale,
  type FourHourRegimePoint,
  type Regime4H,
  type RegimeMartingaleSignal,
  type RegimeMartingaleStateSnapshot,
} from './regime-martingale-engine';

const CACHE_TTL = 30 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const BAR_MS = 15 * 60_000;
const HOUR_MS = 60 * 60_000;
/** 4H 指标预热：EMA200 / ADX14 / ER14 / BOLL 带宽 90 天分位需要历史 4H 数据 */
const PRELOAD_4H_DAYS = 180;
/** 1h ATR(14) 预热：多取 7 天 */
const PRELOAD_1H_DAYS = 7;
/** 15m 预热根数（BOLL20 + 32 根扫高低 + 量能 MA20） */
const WARMUP_BARS = 60;
const FUNDING_Z_LOOKBACK = 90;

export interface RegimeMartingaleResponse {
  days: number;
  timeframe: '15m';
  source: string;
  bars: number;
  from: number;
  to: number;
  barTs: number;
  generatedAt: number;
  label: string;
  summary: string;
  rules: string[];
  riskNotes: string[];
  overfitNote: string;
  params: {
    principal: number;
    leverage: number;
    marginMode: 'cross';
    l0Margin: number;
    l0Notional: number;
    stepMult: number;
    maxLayers: number;
    capBaseMargin: number;
    capBoostMargin: number;
    feeRate: number;
    maintenanceMarginRate: number;
    shallowTakeProfitPct: number;
    trailingLockPct: number;
    trailingDrawdownPct: number;
    deepTakeProfitPct: number;
    timeStopHours: number;
    timeStopHours2: number;
    minFirstSpacingPct: number;
    atr1hMult: number;
    spacingGrow: number;
    addCooldownHours: number;
    sfpVolumeMult: number;
    sweepLookback: number;
    hardStopPct: number;
    ddLockPct: number;
    monthlyStopPct: number;
    monthlyStopHours: number;
    regimeConfirmBars: number;
    fundingInterval: string;
  };
  funding: {
    points: number;
    from: number | null;
    to: number | null;
    note: string;
  };
  regimeBars: Record<Regime4H, number>;
  regimeTrades: Record<
    Regime4H,
    { trades: number; wins: number; pnl: number }
  >;
  regimeTimeline: { ts: number; regime: Regime4H; cap: number }[];
  lastState: RegimeMartingaleStateSnapshot | null;
  signals: RegimeMartingaleSignal[];
  counters: {
    hardStops: number;
    monthlyHalts: number;
    trailingExits: number;
    timeStops: number;
    maxCombinedMarginUsed: number;
  };
  result: MartingaleResult;
}

const SUMMARY =
  '把 4H 大趋势、8h 资金费率与 15m 入场/补仓/出场拆成单一引擎的状态机马丁：每根 4H 收盘用「收盘相对 EMA200 + EMA50 斜率 + ADX(14) ≥ 25 + ER(14) ≥ 0.35」判定上升/下降趋势，用「ER < 0.25 且 BOLL 带宽 90 天分位 ≥ 0.15」判定震荡双开，带宽压缩或 ER 处于 0.25–0.35 过渡区则冻结新开 L0；状态需连续 2 根 4H 一致才切换。账户固定本金 100,000 USDT、全仓 10x，L0 保证金 2,000 USDT（名义 20,000），按 1.25x 几何加仓、最多 5 层（L0–L4）；总保证金上限常态 10,000 USDT，做空遇「DOWN + 资金费率 > 0 + Z-Score ≥ 1.0」或做多遇「UP + 资金费率 < 0 + Z-Score ≤ −1.0」且带宽分位 ≥ 0.15 时升档 20,000 USDT，逆风（做空 Z ≤ −1.5 / 做多 Z ≥ 1.5）立刻锁回 10,000 并停补。首层补仓间距 max(2.0%, 1.5×ATR_1h%)，后续每层按 1.30x 递宽，两次补仓之间至少间隔 1 根 4H；浅层 L0–L1 净利 +0.9% 激活移动止盈（保本锁 +0.5%、回撤 0.3% 平仓），深层 L2+ 均价净利 +0.6% 固定限价逃生，超过 36h 降为保本微利逃生、超过 48h 仍深套且 4H 趋势走强则全平；账户浮亏达本金 −15% 硬熔断平掉全部持仓，相对权益高点回撤 −10% 强制锁回 10,000 上限，单月亏损 −18% 停机 72 小时。';

const RULES = [
  '4H 状态机（连续 2 根 4H 确认才切换）：UP = close > EMA200 且 EMA50 斜率向上且 ADX(14) ≥ 25 且 ER(14) ≥ 0.35，只顺势做多；DOWN 镜像只顺势做空；RANGE = ER(14) < 0.25 且 BOLL(20,2) 带宽 90 天分位 ≥ 0.15，上下轨两侧可按需双开、共用总保证金上限；HOLD = 带宽分位 < 0.15 或 0.25 ≤ ER < 0.35，冻结新开 L0，仅保留止盈 / 时间止损。',
  'ER(14) = |Close[t] − Close[t−14]| ÷ Σ|Close[i] − Close[i−1]|（14 项）；资金费率 Z-Score =（FR_t − 近 90 个 8h 周期均值）÷ 近 90 个 8h 周期标准差，数据不足 90 期时不做升档。',
  '仓位阶梯：L0 保证金 2,000 USDT（名义 20,000）、L1 2,500、L2 3,125、L3 3,906.25、L4 4,882.81；累计保证金 2,000 / 4,500 / 7,625 / 11,531.25 / 16,414.06 USDT。单层放行条件：已用总保证金 + 本层保证金 ≤ 当前上限（常态 10,000 / 升档 20,000），L3 / L4 只有升档后才能触发。',
  '补仓间距：首层距上一层成交价 max(2.0%, 1.5 × ATR_1h%)（ATR(14) 取 1h 已收盘），后续每层按 1.30x 递宽；任意两次补仓（含 L0→L1）之间至少间隔 1 根 4H（4 小时冷却）。',
  '15m 开首单均需信号当根收盘确认、次根 15m 收盘执行：UP 做多 = 15m 低点触及 BOLL 中轨 / 中下轨，或 SFP 扫低收回（low < 前 32 根低点 且 close > 前 32 根低点 且成交量 ≥ 1.8×MA20）；DOWN 做空镜像（触及中轨 / 中上轨，或 SFP 扫高收回）；RANGE 两侧独立触发（下轨 / 上轨或 SFP 扫低 / 扫高），但两侧合计保证金不得超过上限，且一侧已到 L2+（≥3 层）时暂停另一侧新开 L0。',
  '动态升档 / 降档：做空在 DOWN + 资金费率 > 0 + Z ≥ 1.0 + 带宽分位 ≥ 0.15 时升档 20,000；做多在 UP + 资金费率 < 0 + Z ≤ −1.0 + 带宽分位 ≥ 0.15 时升档 20,000；升档后当 Z 仍 ≥ 0.3（空）/ ≤ −0.3（多）时维持 20,000；做空 Z ≤ −1.5 或做多 Z ≥ 1.5 立刻锁回 10,000 并停补。',
  '非对称出场：L0–L1 浅层净利达到 +0.9%（净利 =（毛利 − 开仓/加仓手续费 − 预估平仓手续费 − 已计资金费）÷ 本轮名义）激活移动止盈，保本锁 +0.5%、自峰值回撤 0.3% 平仓；L2+ 深层改用固定限价逃生，均价净利达到 +0.6% 立刻全平。',
  '时间止损：持仓超过 36h（144 根 15m）降为保本微利逃生（净利 ≥ +0.1% 即按收盘平仓）；超过 48h（192 根 15m）仍深套（净利 < −2%）且 4H 趋势转强不利（多头遇 DOWN / EMA50 下行，空头遇 UP / EMA50 上行）按当根收盘全平。',
  '换向接管：4H 趋势换向时旧方向停止补仓，只保留止盈 / 时间止损退出，不强行市价割肉；旧仓未平前不反向开新首单。',
  '账户硬熔断：账户含浮亏权益相对初始本金 100,000 USDT 达 −15%（≤ 85,000）按当根 15m 收盘平掉全部持仓并停止后续开仓 / 补仓；相对权益高点回撤 ≤ −10% 强制把总保证金上限锁回 10,000；单月权益回撤达 −18% 停机 72 小时。',
];

const RISK_NOTES = [
  '本回测按 4H 指标与 15m 信号逐根回放：4H 状态只用已收盘 4H K 线、在 4H 收盘后生效并延迟到下一根 15m 可执行；15m 入场信号在当根收盘确认、次根收盘成交；补仓 / 强平 / 止盈按当根 15m 最高最低价触发，同一根先沿不利方向检查强平与补仓，再检查有利方向止盈。',
  '未模拟 Maker / Taker 差异与滑点：首单统一按次根 15m 收盘价成交、taker 0.05% 双边收费，未模拟 Post-Only 挂单成交率、盘口深度、插针、交易所阶梯维持保证金、强平手续费与 ADL。',
  '全仓强平价按维持保证金率 0.5% 简化推导，只计入当前持仓本身的数量、账户余额与已计资金费；RANGE 两侧同时持仓时未做跨仓保证金对冲的精算，实际强平价可能更早或更晚触发。',
  '所有阈值（ER / ADX / 带宽分位 / 资金费率 Z-Score / 0.9% 与 0.6% 净利 / 36h 与 48h 时间止损）都是按给定规则直接落地，尚未在本仓库历史数据上完成样本内外对照与参数敏感性检验；不构成投资建议。',
];

const OVERFIT_NOTE =
  '策略参数来自本轮给定的状态机规则，尚未做样本内 / 样本外切分验证；2025-01 至 2026-12 的 BTC 行情包含长期单边下跌与宽幅震荡，4H 趋势过滤、动态保证金上限与 -15% / -18% / -10% 熔断的触发频率高度依赖这段行情；请在本地 15m 数据上按「2025 调参 / 2026 盲测」以及「固定 10k vs 10k/20k 动态上限」「1.25x vs 1.35x」做对照后再决定是否使用。';

function computeFundingZSeries(
  points: { ts: number; rate: number }[],
): { ts: number; rate: number; z: number | null }[] {
  const sorted = [...points]
    .filter((point) => Number.isFinite(point.ts) && Number.isFinite(point.rate))
    .sort((a, b) => a.ts - b.ts);
  return sorted.map((point, index) => {
    if (index + 1 < FUNDING_Z_LOOKBACK) return { ...point, z: null };
    const window = sorted.slice(index - FUNDING_Z_LOOKBACK + 1, index + 1);
    const mean =
      window.reduce((sum, item) => sum + item.rate, 0) / window.length;
    const variance =
      window.reduce((sum, item) => sum + (item.rate - mean) ** 2, 0) /
      window.length;
    const std = Math.sqrt(variance);
    const z = std > 0 ? (point.rate - mean) / std : 0;
    return { ...point, z };
  });
}

@Injectable()
export class RegimeMartingaleService {
  private readonly logger = new Logger(RegimeMartingaleService.name);
  private cache: {
    at: number;
    barTs: number;
    result: RegimeMartingaleResponse;
  } | null = null;
  private pending: Promise<RegimeMartingaleResponse> | null = null;

  constructor(
    private readonly marketService: MarketService,
    private readonly metricsService: OkxMetricsService,
  ) {}

  async run(): Promise<RegimeMartingaleResponse> {
    const cached = this.cache;
    let latestBarTs = 0;
    try {
      const { candle } = await this.marketService.getLatestClosedCandle('15m');
      latestBarTs = candle?.timestamp ?? 0;
    } catch (error) {
      if (cached) {
        this.logger.warn(
          `最新 15m K 线获取失败，先返回缓存结果：${(error as Error).message}`,
        );
        return cached.result;
      }
      throw error;
    }
    if (cached && cached.barTs === latestBarTs && Date.now() - cached.at < CACHE_TTL) {
      return cached.result;
    }
    if (this.pending) {
      return this.pending.catch(() => {
        if (this.cache) return this.cache.result;
        throw new Error('状态机马丁格尔回测失败');
      });
    }
    const task = this.compute(latestBarTs)
      .catch((error) => {
        if (this.cache) {
          this.logger.warn(
            `状态机马丁格尔回测刷新失败，先返回缓存结果：${(error as Error).message}`,
          );
          return this.cache.result;
        }
        throw error;
      })
      .finally(() => {
        this.pending = null;
      });
    this.pending = task;
    return task;
  }

  private async compute(latestBarTs: number): Promise<RegimeMartingaleResponse> {
    const started = Date.now();
    const start = STRATEGY_START_TS;
    const fourHourStart = start - PRELOAD_4H_DAYS * DAY_MS;
    const oneHourStart = start - PRELOAD_1H_DAYS * DAY_MS;
    const [fifteen, fourHour, oneHour, fundingHistory] = await Promise.all([
      this.marketService.getHistorySince('15m', start),
      this.marketService.getHistorySince('4h', fourHourStart),
      this.marketService.getHistorySince('1h', oneHourStart),
      this.metricsService.getFundingHistory().catch((error) => {
        this.logger.warn(
          `资金费率历史抓取失败，状态机马丁资金费将按缺口标注：${(error as Error).message}`,
        );
        return null;
      }),
    ]);
    const candles = fifteen.candles as MartingaleCandle[];
    if (candles.length < 400) {
      throw new Error(`15m 历史 K 线不足，只拿到 ${candles.length} 根`);
    }
    const config = REGIME_MARTINGALE_DEFAULT_CONFIG;

    // 4H 状态机：每根 4H 收盘计算、连续 2 根确认
    const fourHourPoints = build4HRegimeSeries(
      fourHour.candles as MartingaleCandle[],
      config,
    );
    // 对齐到每根 15m：bar 收盘时间 = bar.timestamp + 15m
    const regimeByBar: (FourHourRegimePoint | null)[] = new Array(candles.length).fill(null);
    let fp = -1;
    for (let i = 0; i < candles.length; i += 1) {
      const barCloseTs = candles[i].timestamp + BAR_MS;
      while (
        fp + 1 < fourHourPoints.length &&
        fourHourPoints[fp + 1].closeTs <= barCloseTs
      ) {
        fp += 1;
      }
      regimeByBar[i] = fp >= 0 ? fourHourPoints[fp] : null;
    }

    // 1h ATR(14) 占价格比例对齐到每根 15m
    const oneHourCandles = oneHour.candles as MartingaleCandle[];
    const atr1h = atr(oneHourCandles, 14);
    const atr1hByClose = new Map<number, number>();
    oneHourCandles.forEach((candle, index) => {
      const value = atr1h[index];
      if (Number.isFinite(value) && value > 0 && candle.close > 0) {
        atr1hByClose.set(candle.timestamp + HOUR_MS, value / candle.close);
      }
    });
    const atr1hPctByBar: (number | null)[] = new Array(candles.length).fill(null);
    let hp = -1;
    const hourKeys: number[] = [];
    // 直接逐根查找（1h 收盘时间有序），用游标避免回溯
    let lastAtrPct: number | null = null;
    for (let i = 0; i < candles.length; i += 1) {
      const barCloseTs = candles[i].timestamp + BAR_MS;
      if (i === 0) {
        hourKeys.push(...Array.from(atr1hByClose.keys()).sort((a, b) => a - b));
      }
      while (hp + 1 < hourKeys.length && hourKeys[hp + 1] <= barCloseTs) {
        hp += 1;
        lastAtrPct = atr1hByClose.get(hourKeys[hp]) ?? lastAtrPct;
      }
      atr1hPctByBar[i] = lastAtrPct;
    }

    // 资金费率 + 90 期 Z-Score 对齐到每根 15m
    const fundingPoints = computeFundingZSeries(fundingHistory?.points ?? []);
    const fundingRateByBar: (number | null)[] = new Array(candles.length).fill(null);
    const fundingZByBar: (number | null)[] = new Array(candles.length).fill(null);
    let fundPtr = -1;
    for (let i = 0; i < candles.length; i += 1) {
      const barCloseTs = candles[i].timestamp + BAR_MS;
      while (
        fundPtr + 1 < fundingPoints.length &&
        fundingPoints[fundPtr + 1].ts <= barCloseTs
      ) {
        fundPtr += 1;
      }
      if (fundPtr >= 0) {
        fundingRateByBar[i] = fundingPoints[fundPtr].rate;
        fundingZByBar[i] = fundingPoints[fundPtr].z;
      }
    }

    const entryContext = buildEntrySignalContext(candles, config);
    const run = runRegimeMartingale({
      idPrefix: 'rm',
      candles,
      funding: fundingHistory?.points ?? [],
      regimeByBar,
      fundingRateByBar,
      fundingZByBar,
      atr1hPctByBar,
      entryContext,
      config,
      warmupBars: WARMUP_BARS,
    });

    const windowFrom = candles[0].timestamp;
    const windowTo = candles[candles.length - 1].timestamp;
    const response: RegimeMartingaleResponse = {
      days: windowDays(start, windowTo),
      timeframe: '15m',
      source: fifteen.source.label,
      bars: candles.length,
      from: windowFrom,
      to: windowTo,
      barTs: latestBarTs || windowTo,
      generatedAt: Date.now(),
      label: '九、状态机马丁格尔',
      summary: SUMMARY,
      rules: RULES,
      riskNotes: RISK_NOTES,
      overfitNote: OVERFIT_NOTE,
      params: {
        principal: MARTINGALE_START_BALANCE,
        leverage: config.leverage,
        marginMode: 'cross',
        l0Margin: config.baseL0Margin,
        l0Notional: config.baseL0Margin * config.leverage,
        stepMult: config.stepMult,
        maxLayers: config.maxLayers,
        capBaseMargin: config.capBaseMargin,
        capBoostMargin: config.capBoostMargin,
        feeRate: config.feeRate,
        maintenanceMarginRate: config.maintenanceMarginRate,
        shallowTakeProfitPct: config.shallowTakeProfitPct,
        trailingLockPct: config.trailingLockPct,
        trailingDrawdownPct: config.trailingDrawdownPct,
        deepTakeProfitPct: config.deepTakeProfitPct,
        timeStopHours: config.timeStopHours1,
        timeStopHours2: config.timeStopHours2,
        minFirstSpacingPct: config.minFirstSpacingPct,
        atr1hMult: config.atr1hMult,
        spacingGrow: config.spacingGrow,
        addCooldownHours: config.addCooldownHours,
        sfpVolumeMult: config.sfpVolumeMult,
        sweepLookback: config.sweepLookback,
        hardStopPct: config.hardStopPct,
        ddLockPct: config.ddLockPct,
        monthlyStopPct: config.monthlyStopPct,
        monthlyStopHours: config.monthlyStopHours,
        regimeConfirmBars: 2,
        fundingInterval: '8h',
      },
      funding: {
        points: fundingHistory?.points.length ?? 0,
        from: fundingHistory?.points[0]?.ts ?? null,
        to:
          fundingHistory?.points[fundingHistory.points.length - 1]?.ts ?? null,
        note: run.result.funding.note,
      },
      regimeBars: run.regimeBars,
      regimeTrades: run.regimeTrades,
      regimeTimeline: run.regimeTimeline,
      lastState: run.lastState,
      signals: run.signals,
      counters: {
        hardStops: run.hardStops,
        monthlyHalts: run.monthlyHalts,
        trailingExits: run.trailingExits,
        timeStops: run.timeStops,
        maxCombinedMarginUsed: Number(run.maxCombinedMarginUsed.toFixed(2)),
      },
      result: run.result,
    };

    this.cache = { at: Date.now(), barTs: latestBarTs, result: response };
    this.logger.log(
      `状态机马丁格尔回测（状态机 4H + 资金费 8h + 15m 触发 · ${candles.length} 根 15m · ${run.result.stats.count} 轮）完成，耗时 ${
        Date.now() - started
      } ms：净盈亏 ${run.result.stats.netPnl} · 强平 ${run.result.risk.liquidations} 次 · 硬熔断 ${run.hardStops} 次 · 峰值合计保证金 ${run.maxCombinedMarginUsed.toFixed(
        0,
      )} USDT`,
    );
    return response;
  }
}

