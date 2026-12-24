import type { IndicatorConfig } from '@/features/market/lib/indicators';
import type { View } from '@/features/market/lib/views';
import type { SentimentStrategyId } from '@/types/sentiment';
import {
  BASE_DOCS,
  type DocId,
  type GuideEntry,
  type GuideStage,
  type StrategyGuide,
} from './guideDocs';

function entry(
  docId: DocId,
  options: {
    params: string;
    steps: { stage: GuideStage; text: string }[];
    pitfalls?: string[];
  },
): GuideEntry {
  const doc = BASE_DOCS[docId];
  return {
    id: docId,
    name: doc.name,
    regime: doc.regime,
    regimeNote: doc.regimeNote,
    what: doc.what,
    formula: doc.formula,
    read: doc.read,
    steps: options.steps,
    params: options.params,
    pitfalls: [...doc.generalPitfalls, ...(options.pitfalls ?? [])],
  };
}

const REGIME_PARAMS =
  'ADX(14)≥25 / 布林带宽分位≥60% / 偏离分位≥60% · 近 96 根（不含当根）· 至少 48 样本 · ≥2 票趋势';

const regimeEntry = (options: Parameters<typeof entry>[1]) => entry('regime', options);

/* ---------------- 策略 A · 反转共振 ---------------- */

function guideA(config: IndicatorConfig): StrategyGuide {
  const volumeMa = config.volume.maPeriods.join(', ');
  return {
    key: 'A',
    title: '策略 A · 反转共振（多空双向）',
    summary:
      '震荡市里做超买超卖回归：BOLL / RSI / KDJ / MACD / CCI / 量能六项各投一票，同方向 ≥3 票且覆盖 ≥2 个指标家族，同时通过 ADX<25 与震荡市闸门才进场；超卖侧做多、超买侧做空。',
    entries: [
      entry('boll', {
        params: `BOLL(${config.boll.period}, ${config.boll.mult}) · 触轨容差 0.1%`,
        steps: [
          {
            stage: '开仓',
            text: '做多：收盘 ≤ 下轨 × 1.001 记「触及布林下轨」1 票；做空：收盘 ≥ 上轨 × 0.999 记「触及布林上轨」1 票（波动家族）。',
          },
        ],
        pitfalls: [
          '触轨判断用收盘价，盘中插针不算；0.1% 容差是为了避免差一点点就漏票。单边市里价格可能连续多根贴轨，所以还需要 ADX<25 的过滤。',
        ],
      }),
      entry('rsi', {
        params: `RSI(${config.rsi.periods.join(', ')}) · 超卖 <32 / 超买 >68`,
        steps: [
          {
            stage: '开仓',
            text: '做多：RSI < 32 记「RSI 超卖」1 票；做空：RSI > 68 记「RSI 超买」1 票（动量家族）。',
          },
        ],
        pitfalls: [
          '策略阈值 32 / 68 比常见的 30 / 70 略宽，是为了在 15m 上多一些候选；RSI 与 KDJ、CCI 同属动量家族，就算三项全中，没有另一个家族配合仍然不够。',
        ],
      }),
      entry('kdj', {
        params: `KDJ(${config.kdj.n}, ${config.kdj.k}, ${config.kdj.d}) · 做多 K<25 金叉 / 做空 K>75 死叉`,
        steps: [
          {
            stage: '开仓',
            text: '做多：K < 25，且本根 K 上穿 D（当前 K>D 且上一根 K≤D）才记「KDJ 低位金叉」1 票；做空：K > 75，且本根 K 下穿 D（当前 K<D 且上一根 K≥D）才记「KDJ 高位死叉」1 票。',
          },
        ],
        pitfalls: [
          '必须位置和交叉同时满足：只在低位金叉 / 高位死叉给票，单纯 K<25 或 K>75 不算。',
        ],
      }),
      entry('macd', {
        params: `MACD(${config.macd.fast}, ${config.macd.slow}, ${config.macd.signal}) · 只看柱体 hist`,
        steps: [
          {
            stage: '开仓',
            text: '做多：hist > 上一根 hist 且上一根 hist < 0（柱体由负转强）记「MACD 柱转强」1 票；做空：hist < 上一根 hist 且上一根 hist > 0（柱体由正转弱）记 1 票（趋势家族）。',
          },
        ],
        pitfalls: [
          '策略 A 不看 DIF / DEA 金叉死叉，也不要求 DIF 在零轴哪一侧，只看柱体相对上一根的增减方向；零轴下方的一次小反弹也可能给票。',
        ],
      }),
      entry('cci', {
        params: 'CCI(20) · 超卖 <−100 / 超买 >100',
        steps: [
          {
            stage: '开仓',
            text: '做多：CCI < −100 记 1 票；做空：CCI > 100 记 1 票（动量家族）。',
          },
        ],
        pitfalls: [
          'CCI 与 RSI、KDJ 同属动量家族，三个同时命中只算 1 个家族，仍需要另一家族的一票才能满足「≥3 票且 ≥2 家族」。',
        ],
      }),
      entry('adx', {
        params: 'ADX(14) · 策略闸门 < 25',
        steps: [
          {
            stage: '过滤',
            text: 'ADX(14) ≥ 25 时整根直接返回，多空都不做；只有 ADX < 25 的 K 线才进入六项投票。',
          },
        ],
        pitfalls: [
          'ADX<25 只是策略内闸门，外层还有市况必须为震荡市的闸门（见最后一项）；两层都通过才可能开仓，所以会看到 ADX<25 却没单的情况。',
        ],
      }),
      entry('volume', {
        params: `当根成交量 > 1.5 × MA(${volumeMa}, 成交量)`,
        steps: [
          {
            stage: '开仓',
            text: '做多和做空共用：当根成交量 > 1.5 × MA5 记「成交量放大 1.5×」1 票（量能家族）；它不区分方向。',
          },
        ],
        pitfalls: [
          '放量票多空都会给；如果其他五项多空各中 2 票，放量会让两边都到 3 票，此时命中数相同按冲突处理、不开仓。',
        ],
      }),
      entry('atr', {
        params: 'ATR(14) · 止损 1.2×ATR / 止盈 1.8×ATR / 超时 12 根 15m',
        steps: [
          {
            stage: '开仓',
            text: 'ATR 不参与投票，但每根 K 线都会取 ATR(14)，作为后续止损止盈的尺度。',
          },
          {
            stage: '平仓',
            text: 'ATR 口径：多头止损 = 开仓价 − 1.2×ATR(14)，止盈 = 开仓价 + 1.8×ATR(14)；空头镜像。持有满 12 根 15m（3 小时）按当根收盘价超时平仓；同一根同时触及止损与止盈按先止损处理。反手口径不用 ATR 离场。',
          },
        ],
        pitfalls: [
          '止损 / 止盈在开仓时用当根 ATR 算好固定价位，之后不随 ATR 更新；最低 / 最高价触及即按该价成交。',
        ],
      }),
      regimeEntry({
        params: REGIME_PARAMS,
        steps: [
          {
            stage: '过滤',
            text: '策略 A 只在震荡市开仓：三项投票有 ≥2 票判为趋势市时，当根六项投票即使满足也直接作废。',
          },
        ],
        pitfalls: [
          'ADX<25 与市况震荡市是两道独立闸门，都作用在同一根 K 线上；市况看的是近 96 根分位，不是简单看 ADX 绝对值。',
        ],
      }),
    ],
  };
}

/* ---------------- 策略 B · 趋势回调 ---------------- */

function guideB(config: IndicatorConfig): StrategyGuide {
  const volumeMa = config.volume.maPeriods.join(', ');
  return {
    key: 'B',
    title: '策略 B · 趋势回调（多空双向）',
    summary:
      '顺着趋势等回调：EMA20 / EMA60 定方向，ADX ≥ 20 确认有趋势；趋势排列本身记 1 票，回踩 EMA20 不破、MACD 零轴上方金叉、KDJ 低位金叉、量能放大 1.2× 四项里再中 2 项（合计 ≥3 票）才进场；空头排列做空镜像条件。',
    entries: [
      entry('ema', {
        params: `EMA(${config.ema.periods.join(', ')}) · 回踩容差 0.2×ATR(14)`,
        steps: [
          {
            stage: '过滤',
            text: '方向前提：EMA20 > EMA60 只允许做多，EMA20 < EMA60 只允许做空；相等时不做。',
          },
          {
            stage: '开仓',
            text: '代码先把趋势排列本身记作第 1 票；做多回踩：最低 ≤ EMA20 + 0.2×ATR 且收盘 > EMA20 记「回踩 EMA20 不破」1 票；做空镜像：最高 ≥ EMA20 − 0.2×ATR 且收盘 < EMA20 记「反抽 EMA20 受阻」1 票。',
          },
        ],
        pitfalls: [
          '因为趋势排列已经占 1 票，实际只需要「回踩 / MACD / KDJ / 量能」四项里再中 2 项就达到 ≥3 票，而不是再中 3 项。回踩只要求最低价进入容差带且收盘守住，不要求收盘跌破 EMA20。',
        ],
      }),
      entry('macd', {
        params: `MACD(${config.macd.fast}, ${config.macd.slow}, ${config.macd.signal})`,
        steps: [
          {
            stage: '开仓',
            text: '做多：DIF > 0 且 hist > 0 且上一根 hist ≤ 0（零轴上方柱体由负转正）记「MACD 零轴上金叉」1 票；做空：DIF < 0 且 hist < 0 且上一根 hist ≥ 0（零轴下方死叉）记 1 票。',
          },
        ],
        pitfalls: [
          '要求 DIF 与柱体在零轴同侧，是「零轴上方再次金叉」；没有满足 DIF 条件的单纯柱体翻转不给票。',
        ],
      }),
      entry('kdj', {
        params: `KDJ(${config.kdj.n}, ${config.kdj.k}, ${config.kdj.d}) · 做多 K<55 / 做空 K>45`,
        steps: [
          {
            stage: '开仓',
            text: '做多：K < 55 且本根 K 上穿 D 记「KDJ 低位金叉」1 票；做空：K > 45 且本根 K 下穿 D 记「KDJ 高位死叉」1 票。',
          },
        ],
        pitfalls: [
          '55 / 45 的阈值比策略 A 宽得多，因为 B 是趋势回调而不是抄底；KDJ 在回调途中很容易给票，方向仍由 EMA20/EMA60 与 ADX 决定。',
        ],
      }),
      entry('volume', {
        params: `当根成交量 > 1.2 × MA(${volumeMa}, 成交量)`,
        steps: [
          {
            stage: '开仓',
            text: '做多与做空共用：当根成交量 > 1.2 × MA10 记「量能放大 1.2×」1 票。',
          },
        ],
        pitfalls: [
          '1.2 倍门槛不高，15m 上放量票出现频率高；放量不区分方向，只算一票。',
        ],
      }),
      entry('adx', {
        params: 'ADX(14) · 门槛 ≥ 20',
        steps: [
          {
            stage: '过滤',
            text: 'ADX(14) < 20 直接不开仓（多空都不做）；≥20 才承认有趋势，方向由 EMA20 / EMA60 决定。',
          },
        ],
        pitfalls: [
          'ADX ≥ 20 只是策略内门槛，外层还要求市况必须为趋势市；两者都满足才会开仓。',
        ],
      }),
      entry('atr', {
        params: 'ATR(14) · 止损 1.5×ATR / 止盈 3×ATR / 超时 16 根 15m',
        steps: [
          {
            stage: '开仓',
            text: 'ATR 不投票，用于回踩容差（0.2×ATR）与止损止盈换算。',
          },
          {
            stage: '平仓',
            text: '多头止损 = 开仓价 − 1.5×ATR(14)、止盈 = 开仓价 + 3×ATR(14)；空头止损 = 开仓价 + 1.5×ATR(14)、止盈 = 开仓价 − 3×ATR(14)。持有满 16 根 15m（4 小时）按当根收盘价超时平仓；同根同时触发按先止损。',
          },
        ],
        pitfalls: [
          '止损 / 止盈价格在开仓时固定，不随后续 ATR 变化；反手口径没有止损止盈。',
        ],
      }),
      regimeEntry({
        params: REGIME_PARAMS,
        steps: [
          {
            stage: '过滤',
            text: '只在趋势市开仓：市况三项投票判为震荡市时，当根信号直接作废。',
          },
        ],
        pitfalls: [
          'ADX ≥ 20 与市况趋势判定不是同一个条件：可能 ADX 在 20–24.9 满足 B 的门槛，但市况只拿到 1 票被判震荡，依然不开仓。',
        ],
      }),
    ],
  };
}

/* ---------------- 策略 C · 均线同向突破 ---------------- */

function guideC(config: IndicatorConfig): StrategyGuide {
  return {
    key: 'C',
    title: '策略 C · 均线同向突破 MA/EMA/BBI（多空双向）',
    summary:
      '用 MA(5,20)、EMA(12,26)、BBI(3,6,12,24) 三个趋势系统给行情分类：三者同向多头且本根出现任一上穿做多，同向空头且出现任一下穿做空；ADX ≥ 18 且市况为趋势市才允许进场。',
    entries: [
      entry('ma', {
        params: `MA(${config.ma.periods.join(', ')}) · 需同向且出现本根穿越`,
        steps: [
          {
            stage: '过滤',
            text: '做多要求 MA5 > MA20，做空要求 MA5 < MA20；与 BBI、EMA 两个系统必须同向，缺一项不进场。',
          },
          {
            stage: '开仓',
            text: '本根 MA5 上穿 MA20（当前 > 且上一根 ≤）记一次上穿，做空为下穿；三组穿越（收盘破 BBI / MA5 穿 MA20 / EMA12 穿 EMA26）至少出现一个才允许开仓。',
          },
        ],
        pitfalls: [
          '只有同向排列、没有本根新的穿越不进场；穿越判断是严格跨过（上一根 ≤、当前 >），相等不算。',
        ],
      }),
      entry('ema', {
        params: `EMA(${config.ema.periods.join(', ')})`,
        steps: [
          {
            stage: '过滤',
            text: '做多要求 EMA12 > EMA26，做空要求 EMA12 < EMA26；必须与 MA、BBI 同向。',
          },
          {
            stage: '开仓',
            text: '本根 EMA12 上穿 EMA26（当前 > 且上一根 ≤）记一次上穿，做空为下穿，可作为三组穿越之一直接满足「本根出现穿越」。',
          },
        ],
        pitfalls: [
          'EMA 比 MA 反应快，三者同向时往往 EMA 最先穿越；但仍要求另外两组同向，不能单凭 EMA 穿越开仓。',
        ],
      }),
      entry('bbi', {
        params: 'BBI(3, 6, 12, 24)',
        steps: [
          {
            stage: '过滤',
            text: '做多要求收盘 > BBI，做空要求收盘 < BBI；与 MA、EMA 同向是硬前提。',
          },
          {
            stage: '开仓',
            text: '本根收盘从下方站上 BBI（当前收盘 > 当前 BBI 且上一根收盘 ≤ 上一根 BBI）记一次上穿；从上方跌破记下穿，可直接满足「本根出现穿越」。',
          },
        ],
        pitfalls: [
          'BBI 穿越用收盘价与 BBI 比较，并同时比较当前与上一根；BBI 由四条均线合成，比单条均线更平滑、更滞后。',
        ],
      }),
      entry('adx', {
        params: 'ADX(14) · 门槛 ≥ 18',
        steps: [
          {
            stage: '过滤',
            text: 'ADX(14) < 18 直接不开仓；≥18 视为有趋势，才允许进入三系统同向 + 新穿越的判断。',
          },
        ],
        pitfalls: [
          '18 是三档趋势策略里最低的 ADX 门槛；仍然需要通过市况趋势市闸门。',
        ],
      }),
      entry('atr', {
        params: 'ATR(14) · 止损 2×ATR / 止盈 4×ATR / 超时 24 根 15m',
        steps: [
          {
            stage: '平仓',
            text: '多头止损 = 开仓价 − 2×ATR(14)、止盈 = 开仓价 + 4×ATR(14)；空头镜像。持有满 24 根 15m（6 小时）按当根收盘价超时平仓；同根同时触发按先止损。反手口径不用 ATR 离场。',
          },
        ],
        pitfalls: [
          '策略 C 的开仓判断不使用 ATR，ATR 只负责平仓距离；止损止盈在开仓时固定。',
        ],
      }),
      regimeEntry({
        params: REGIME_PARAMS,
        steps: [
          {
            stage: '过滤',
            text: '只在趋势市开仓：市况三项投票判为震荡市时，当根信号直接作废。',
          },
        ],
        pitfalls: [
          '一波趋势里三个系统往往先后穿越，C 只认「本根至少一组穿越」，所以同一个趋势段可能在相邻几根反复触发信号（ATR 口径有持仓时忽略新信号，反手口径同向信号不重复开仓）。',
        ],
      }),
    ],
  };
}

/* ---------------- 策略 D · 形态 ---------------- */

function guideD(): StrategyGuide {
  return {
    key: 'D',
    title: '策略 D · 形态（Ichimoku / Alligator / TD，多空双向）',
    summary:
      '一目均衡表、鳄鱼线、TD 序列三项各给多空方向：同方向命中 ≥2 且至少一项本根新发生才进场；市况必须为趋势市。',
    entries: [
      entry('ichimoku', {
        params: '一目(9, 26, 52) · 先行带平移 26 根 · 云层上沿 = max(先行带A, 先行带B)',
        steps: [
          {
            stage: '开仓',
            text: '做多 1 票：收盘 > 云层上沿 且 转换线 > 基准线；做空 1 票：收盘 < 云层下沿 且 转换线 < 基准线。',
          },
          {
            stage: '过滤',
            text: '本根新发生：收盘刚上穿 / 下穿云层上沿或下沿，或转换线刚金叉 / 死叉基准线；至少一项新发生配合「同向 ≥2 票」才进场。',
          },
        ],
        pitfalls: [
          '云层用的是 26 根前算出的先行带值（已平移），转换线 / 基准线是当根值；一目只占 1 票，还需鳄鱼线或 TD 同向再给 1 票。',
        ],
      }),
      entry('alligator', {
        params: '鳄鱼线(13 / 8 / 5，错位 8 / 5 / 3) · 张口 > 0.1×ATR(14)',
        steps: [
          {
            stage: '开仓',
            text: '做多 1 票：唇 > 齿 > 颚 且 (唇 − 颚) > 0.1×ATR(14)；做空 1 票：唇 < 齿 < 颚 且 (颚 − 唇) > 0.1×ATR(14)。',
          },
          {
            stage: '过滤',
            text: '本根新发生：唇刚上穿齿（做多）或唇刚下穿齿（做空）；配合「同向 ≥2 票」才进场。',
          },
        ],
        pitfalls: [
          '张口宽度用的是唇−颚，不是唇−齿；0.1×ATR 用来过滤三线粘合的假张口，但张口成立不等于方向一定延续。',
        ],
      }),
      entry('td', {
        params: 'TD Setup 9 / Countdown 13（固定口径）',
        steps: [
          {
            stage: '开仓',
            text: '做多 1 票：买入 Setup 刚数到 9（当前 =9 且上一根 =8）或买入 Countdown 达到 13；做空 1 票：卖出 Setup 刚数到 9 或卖出 Countdown 达到 13。',
          },
          {
            stage: '过滤',
            text: 'TD 命中当根直接把「本根新发生」置为真；同向命中 ≥2 票时即可进场。',
          },
        ],
        pitfalls: [
          'Setup 只要收盘 < 前第 4 根收盘连续 9 根就成立，急跌中很常见；Countdown 达标后内部计数清零，13 只在完成那根出现一次。TD 属于衰竭信号，方向常与一目 / 鳄鱼线相反，三者要求 ≥2 同向才进场。',
        ],
      }),
      entry('atr', {
        params: 'ATR(14) · 鳄鱼张口参照 0.1×ATR / 止损 2×ATR / 止盈 4×ATR / 超时 24 根 15m',
        steps: [
          {
            stage: '过滤',
            text: '鳄鱼线张口宽度必须 > 0.1×ATR(14)，用于过滤三线缠绕的假张口。',
          },
          {
            stage: '平仓',
            text: '多头止损 = 开仓价 − 2×ATR(14)、止盈 = 开仓价 + 4×ATR(14)；空头镜像。持有满 24 根 15m（6 小时）按当根收盘价超时平仓；同根同时触发按先止损。反手口径不用 ATR 离场。',
          },
        ],
        pitfalls: [
          'ATR 在策略 D 里有两个用途：过滤鳄鱼张口 + 平仓距离；开仓时的止损止盈按当根 ATR 固定。',
        ],
      }),
      regimeEntry({
        params: REGIME_PARAMS,
        steps: [
          {
            stage: '过滤',
            text: '只在趋势市开仓：市况三项投票判为震荡市时，当根形态信号直接作废。',
          },
        ],
        pitfalls: [
          'D 的形态信号（尤其 TD）常带反转含义，但策略要求它在趋势市且与趋势方向一致才生效。',
        ],
      }),
    ],
  };
}

/* ---------------- 策略 E · 通道 ---------------- */

function guideE(config: IndicatorConfig): StrategyGuide {
  return {
    key: 'E',
    title: '策略 E · 通道（BOLL / DC / KC / ENE / SAR，多空双向）',
    summary:
      '五个通道系统一起盯突破：做多看 BOLL / 唐奇安 / 肯特纳 / ENE 上轨与 SAR 翻多，做空看下轨与 SAR 翻空；同方向 ≥2 项成立且至少一项本根新突破才进场，市况必须为趋势市。',
    entries: [
      entry('boll', {
        params: `BOLL(${config.boll.period}, ${config.boll.mult})`,
        steps: [
          {
            stage: '开仓',
            text: '做多 1 票：收盘 > BOLL 上轨；做空 1 票：收盘 < BOLL 下轨。',
          },
          {
            stage: '过滤',
            text: '本根新突破：上一根收盘 ≤ 上一根上轨、当根收盘 > 当根上轨（做空镜像），至少一项新突破才允许进场。',
          },
        ],
        pitfalls: [
          '策略 E 的 BOLL 只做突破，不做触轨回归；必须收盘价越过轨道，盘中刺穿不算。',
        ],
      }),
      entry('dc', {
        params: '唐奇安(20) · 窗口 i−19..i（含当根）',
        steps: [
          {
            stage: '开仓',
            text: '设计意图：做多收盘 > 20 根最高价、做空收盘 < 20 根最低价，上一根未突破时视为本根新突破。',
          },
        ],
        pitfalls: [
          '当前仓库实现把当根 K 线也算进 20 根窗口：上轨 ≥ 当根最高 ≥ 收盘，下轨 ≤ 当根最低 ≤ 收盘，所以「收盘 > 上轨」和「收盘 < 下轨」在当前版本永远不成立，DC 这一票实际永远不会命中。看回测时不要以为 DC 提供了确认；修正方向是排除当根或使用上一根的通道值。',
        ],
      }),
      entry('kc', {
        params: 'KC(EMA20 ± 2×ATR(14))',
        steps: [
          {
            stage: '开仓',
            text: '做多 1 票：收盘 > EMA20 + 2×ATR(14)；做空 1 票：收盘 < EMA20 − 2×ATR(14)。',
          },
          {
            stage: '过滤',
            text: '本根新突破：上一根收盘还在轨道内侧，当根收盘突破（上轨做多 / 下轨做空）。',
          },
        ],
        pitfalls: [
          'KC 用 ATR 而不是标准差，ATR 含当根真实波幅，当根剧烈波动时轨道会同步变宽，突破难度比看起来高。',
        ],
      }),
      entry('ene', {
        params: 'ENE(MA20 × 1.02 / 0.98)',
        steps: [
          {
            stage: '开仓',
            text: '做多 1 票：收盘 > MA20 × 1.02；做空 1 票：收盘 < MA20 × 0.98。',
          },
          {
            stage: '过滤',
            text: '本根新突破：上一根收盘还在轨道内侧，当根收盘突破上轨 / 跌破下轨。',
          },
        ],
        pitfalls: [
          '固定 2% 轨道不随波动变化，行情放大时容易被连续突破；策略要求 ≥2 项同向突破，正是为了减少单通道误报。',
        ],
      }),
      entry('sar', {
        params: 'SAR(0.02, 0.2)',
        steps: [
          {
            stage: '开仓',
            text: '做多 1 票：sarTrend 由 −1 变 +1（SAR 翻多）；做空 1 票：sarTrend 由 +1 变 −1（SAR 翻空）。',
          },
          {
            stage: '过滤',
            text: 'SAR 翻转当根直接把「本根新突破」置为真，可与任一道通道突破凑够 ≥2 项后直接进场。',
          },
        ],
        pitfalls: [
          'SAR 翻向比较的是相邻两根的趋势状态；震荡市翻转频繁，容易与另一个上轨突破同时凑够 2 票并被市况闸门拦下或放行。',
        ],
      }),
      entry('atr', {
        params: 'ATR(14) · 止损 2×ATR / 止盈 4×ATR / 超时 24 根 15m',
        steps: [
          {
            stage: '开仓',
            text: 'ATR(14) 同时是肯特纳通道的带宽来源（EMA20 ± 2×ATR）。',
          },
          {
            stage: '平仓',
            text: '多头止损 = 开仓价 − 2×ATR(14)、止盈 = 开仓价 + 4×ATR(14)；空头镜像。持有满 24 根 15m（6 小时）按当根收盘价超时平仓；同根同时触发按先止损。反手口径不用 ATR 离场。',
          },
        ],
        pitfalls: [
          '策略 E 的 ATR 只参与 KC 通道与平仓，不直接投票；止损止盈在开仓时固定。',
        ],
      }),
      regimeEntry({
        params: REGIME_PARAMS,
        steps: [
          {
            stage: '过滤',
            text: '只在趋势市开仓：市况三项投票判为震荡市时，当根通道突破信号直接作废。',
          },
        ],
        pitfalls: [
          '多空同时成立时取命中更多的一侧，命中数相同判为冲突不开仓；由于 DC 当前永不命中，实际能投票的是 BOLL / KC / ENE / SAR 四项，需要至少两项同向。',
        ],
      }),
    ],
  };
}

/* ---------------- 策略 F · 量价 ---------------- */

function guideF(config: IndicatorConfig): StrategyGuide {
  const volumeMa = config.volume.maPeriods.join(', ');
  return {
    key: 'F',
    title: '策略 F · 量价（VPVR / 筹码 / 大单 / 深度，多空双向）',
    summary:
      '从成交量结构里找主力痕迹：VPVR 价值区、筹码获利盘、大额成交、主力大单净额、买盘承接深度五个维度投票，做多看多侧、做空看空侧，同方向 ≥3 项且至少一项本根新发生才进场；不限市况。',
    entries: [
      entry('vpvr', {
        params: 'VPVR(96 根 / 24 桶 / 70% 价值区)',
        steps: [
          {
            stage: '开仓',
            text: '做多 1 票：收盘 > VAH（价值区上沿）；做空 1 票：收盘 < VAL（价值区下沿）。',
          },
          {
            stage: '过滤',
            text: '本根新发生：上一根收盘 ≤ 上一根 VAH、当根站上（做空镜像：上一根 ≥ 上一根 VAL、当根跌破）。',
          },
        ],
        pitfalls: [
          '窗口是滚动 96 根（约 1 天 15m），不是全历史；VAH / VAL 随窗口滚动，比较新发生时要拿上一根自己的 VAH / VAL。',
        ],
      }),
      entry('chips', {
        params: '筹码分布(480 根 / 40 桶) · 阈值 50%',
        steps: [
          {
            stage: '开仓',
            text: '做多 1 票：获利盘比例 > 50%；做空 1 票：获利盘比例 < 50%。',
          },
          {
            stage: '过滤',
            text: '本根新发生：上一根 ≤50% 而本根 >50%（做多方向），或上一根 ≥50% 而本根 <50%（做空方向）。',
          },
        ],
        pitfalls: [
          '策略用 50% 作为多空分水岭，而不是 80% / 20% 的极端值；持续单边 >50% 只累计票、不提供新发生。',
        ],
      }),
      entry('bigTrade', {
        params: '成交量 ≥ 3 × MA20(成交量) · 收在 (最高+最低)÷2 同侧',
        steps: [
          {
            stage: '开仓',
            text: '做多 1 票：当根成交量 ≥ 3×MA20 且收盘 > (最高 + 最低) ÷ 2；做空 1 票：当根成交量 ≥ 3×MA20 且收盘 < (最高 + 最低) ÷ 2。',
          },
          {
            stage: '过滤',
            text: '命中当根直接视为「本根新发生」。',
          },
        ],
        pitfalls: [
          '最高 = 最低时中点等于收盘，严格大于 / 小于都不成立；3 倍均量门槛很高，单独出现频率低。',
        ],
      }),
      entry('mainMoney', {
        params: '12 根窗口 · 只累计成交量 ≥ 2×MA20 的 K 线',
        steps: [
          {
            stage: '开仓',
            text: '做多 1 票：mainDelta 由 ≤0 转为 >0（净流入转正）；做空 1 票：由 ≥0 转为 <0（净流出转负）。',
          },
          {
            stage: '过滤',
            text: '符号翻转当根直接视为「本根新发生」。',
          },
        ],
        pitfalls: [
          '12 根窗口内没有一根放量 ≥2×MA20 时 mainDelta = 0，不会产生翻转票；delta 来自收盘在当根区间中的位置，不是真实逐笔大单。',
        ],
      }),
      entry('depth', {
        params: '12 根窗口 · 阈值 60% / 40%',
        steps: [
          {
            stage: '开仓',
            text: '做多 1 票：buyRatio > 0.60 且高于上一根（买盘承接走强）；做空 1 票：buyRatio < 0.40 且低于上一根（承接走弱）。',
          },
        ],
        pitfalls: [
          '它没有单独的「新发生」判定；只有另外四项之一出现新变化时，深度票才能帮得上凑够 3 票。',
        ],
      }),
      entry('volume', {
        params: `MA(${volumeMa}, 成交量) · 大额成交要求 3×MA20，主力大单只统计 ≥2×MA20`,
        steps: [
          {
            stage: '过滤',
            text: '作为三个量价代理的放量基准：大额成交要求当根成交量 ≥ 3×MA20；主力大单只累加成交量 ≥ 2×MA20 的 K 线；买盘承接不设量能门槛但分母仍是 12 根成交量之和。',
          },
        ],
        pitfalls: [
          '这里的均量周期是 MA20（20 根 15m），不是 A / B 的 MA5 / MA10；图表上成交量默认显示用户自己的均量周期，不要和策略阈值混淆。',
        ],
      }),
      entry('atr', {
        params: 'ATR(14) · 止损 2×ATR / 止盈 4×ATR / 超时 24 根 15m',
        steps: [
          {
            stage: '平仓',
            text: '多头止损 = 开仓价 − 2×ATR(14)、止盈 = 开仓价 + 4×ATR(14)；空头镜像。持有满 24 根 15m（6 小时）按当根收盘价超时平仓；同根同时触发按先止损。反手口径不用 ATR 离场。',
          },
        ],
        pitfalls: [
          '策略 F 的开仓五项投票不使用 ATR，ATR 只在平仓与市况判定中使用。',
        ],
      }),
      regimeEntry({
        params: REGIME_PARAMS,
        steps: [
          {
            stage: '过滤',
            text: '策略 F 的适用市况是「不限」：市场状态不拦截开仓，趋势市与震荡市都可以开仓；成交明细的「市场」列仍会显示判定结果，仅供复盘观察。',
          },
        ],
        pitfalls: [
          '不要以为 F 也会被市况闸门过滤：回测只在策略适用市况不是 both 时才按市况丢弃信号，F 在任何市况都放行。',
        ],
      }),
    ],
  };
}

/* ---------------- 六、KDJ 双周期拐点共振 ---------------- */

function guideK1(config: IndicatorConfig): StrategyGuide {
  return {
    key: 'K1',
    title: 'KDJ 双周期拐点共振',
    summary:
      '15 分钟 KDJ 拐点定方向，1 小时 KDJ 拐点做同向确认，J 同向拐头是硬性条件；共振口径单向放宽：A 差 0 根 15m / B 15m 收盘晚 0~1 根 / C 晚 0~2 根（1h 拐点收盘不晚于 15m 拐点）；只在震荡市开仓与反手。默认保留反手模式（无止损止盈超时，反向共振即反手），支持 3x / 5x / 8x / 10x 杠杆（默认 5x）与逐仓 / 全仓保证金模式（默认逐仓），并可选 7 套风控方案：现状、ATR 2× / 2.5× 固定止损、固定 5% 止损、1h EMA200 趋势过滤、趋势过滤 + ATR 2.5× 止损、严格震荡（0 票趋势才开仓）。每笔保证金固定 10,000 USDT，开仓名义 = 10,000 × 杠杆；逐仓按开仓价与维持保证金率 0.5% 逐笔计算固定强平价，全仓以账户 100,000 USDT 权益共同担保并按净值与已计资金费逐根重算强平价。',
    entries: [
      entry('kdj', {
        params: `KDJ(${config.kdj.n}, ${config.kdj.k}, ${config.kdj.d}) · 15m 交易周期 + 1h 确认周期 · 只用已收盘 K 线`,
        steps: [
          {
            stage: '开仓',
            text: '15m：K 上穿 D 为金叉（多头方向），下穿 D 为死叉（空头方向）；1h：同一方向也必须出现 K 上穿 / 下穿 D 的拐点，且只用已收盘的 1h。J 硬条件：产生 15m 拐点那根的 J 必须同向拐头（做多要求 J 由降转升：J 当前 > 上一根且上一根 ≤ 前一根；做空要求由升转降）。',
          },
          {
            stage: '过滤',
            text: '共振口径（单向放宽，差 = 15m 拐点收盘时间 − 1h 拐点收盘时间）：A 严格同小时要求差为 0；B 放宽一根要求 0~1 根 15m（≤15 分钟）；C 放宽两根要求 0~2 根 15m（≤30 分钟）。差为负（1h 拐点收盘晚于 15m 拐点）一律不匹配，避免未来数据。另需市况闸门判为震荡市。',
          },
        ],
        pitfalls: [
          '每个 1h 拐点只用一次、每根 15m 拐点只用一次；找 15m 拐点时回看当根及前 4 根（共 5 根、75 分钟内）里最近的一根同向拐点。等确认的 1h 收盘后才在对应的 15m 收盘入场，所以入场价不是最初那个 15m 拐点的价格。',
          'J 拐头比较的是连续三根的 J：当前 > 上一根且上一根 ≤ 前一根才算由降转升，走平不算。',
        ],
      }),
      entry('leverage', {
        params: '3x / 5x / 8x / 10x（默认 5x）· 逐仓 / 全仓（默认逐仓，选择本地记忆）· 每笔保证金 10,000 USDT · 维持保证金率 0.5%',
        steps: [
          {
            stage: '开仓',
            text: '每笔保证金固定 10,000 USDT，开仓名义 = 10,000 × 杠杆。逐仓强平价：多头 = 开仓价 × (1 − 1/杠杆) ÷ (1 − 0.5%)，空头 = 开仓价 × (1 + 1/杠杆) ÷ (1 + 0.5%)；全仓以账户 100,000 USDT 权益共同担保，每根 15m 按「已实现净值 + 未实现盈亏 − 已计资金费 = 持仓名义 × 0.5%」动态重算：多头强平价 = (数量 × 开仓价 − 当前净值 + 已计资金费) ÷ [数量 × (1 − 0.5%)]，空头强平价 = (当前净值 + 数量 × 开仓价 − 已计资金费) ÷ [数量 × (1 + 0.5%)]；15m 最低 / 最高价触及时按强平价强平（全仓开盘跳空越过按开盘价）。',
          },
          {
            stage: '平仓',
            text: '默认唯一离场口径为反手模式：没有止损、没有止盈、没有超时，持多期间出现做空共振就按当根 15m 收盘价平多并立刻开空，反之同理；趋势市闸门只拦开仓 / 反手，不强制平掉已有仓位。选择 ATR / 固定百分比止损方案时，触及固定止损价则先按止损价（跳空按开盘价）平仓，记录原因「止损」，当根不再开新仓，等待下一次共振信号。',
          },
          {
            stage: '过滤',
            text: '可选风控方案：1h EMA200 趋势过滤要求做多时开仓价高于最新已收盘 1h EMA200、做空时低于 EMA200；严格震荡方案要求市况三项投票 0 票趋势才开仓；其余方案沿用震荡市（votes ≤ 1）闸门。方案对比表同时给出剔除前 5 大盈利后净盈亏与前 5 大盈利占比，用于判断收益是否依赖少数极端行情。',
          },
        ],
        pitfalls: [
          '逐仓下杠杆 3x 多头强平价约 −33.0%、5x 约 −19.6%、8x 约 −12.1%、10x 约 −9.5%；保证金占用固定 10,000 USDT，但开仓名义、手续费、资金费、盈亏金额与强平概率都随杠杆放大。',
          '全仓下亏损由整个账户 100,000 USDT 权益承担，单笔亏损可能超过 10,000 USDT 保证金；强平价随账户净值与已计资金费逐根变化（初始净值下多头开仓名义 ≤ 100,000 USDT 时强平价接近 0），不是固定倍数。',
          '强平按强平价成交，未计滑点、强平费与阶梯维持保证金；固定止损同样未计滑点，开盘跳空越过止损按开盘价成交；保证金模式、杠杆与风控方案选择保存在浏览器本地，刷新或切页后保留。',
        ],
      }),
      regimeEntry({
        params: REGIME_PARAMS,
        steps: [
          {
            stage: '过滤',
            text: 'KDJ 属于反转指标，只在震荡市允许开仓与反手；市况判定为趋势市时该次共振信号作废。',
          },
        ],
        pitfalls: [
          '与 A / S1 等震荡策略共用同一套三项投票；反手模式下若同一根 15m 出现反向共振但市况为趋势市，该信号被丢弃、旧仓保持不变。',
        ],
      }),
    ],
  };
}

/* ---------------- 七、恐惧指数极值确认 ---------------- */

function guideK2(): StrategyGuide {
  return {
    key: 'K2',
    title: '恐惧指数极值确认',
    summary:
      '纯粹按 alternative.me 每日恐惧贪婪指数的阈值开单：极度恐惧只做多、极度贪婪只做空，不叠加任何 K 线确认、冷却期或其他过滤条件；每根已收盘 15m K 线都按当天指数检查，极端区间内空仓即按收盘价成交，不设每日限流。六档阈值（10/90、15/85、20/80、25/75、30/70、35/65）在同一段历史上回测对比，按胜率最高（优先 30 笔以上）落地，并标注样本量与过拟合风险。',
    entries: [
      entry('fearGreed', {
        params: 'alternative.me 日线 0–100 · 阈值 10/90、15/85、20/80、25/75、30/70、35/65 · 纯阈值开单 · UTC 日生效',
        steps: [
          {
            stage: '过滤',
            text: '每个 UTC 自然日取当天 00:00 UTC 发布的恐惧贪婪指数：指数 ≤ 阈值下限判为极度恐惧，只允许做多；指数 ≥ 阈值上限判为极度贪婪，只允许做空；中间区间空仓等待。六档阈值组合为 10/90、15/85、20/80、25/75、30/70、35/65（25 / 75 为官方分界，后两档为放宽档位）。策略不加任何 K 线确认条件。',
          },
          {
            stage: '开仓',
            text: '每根已收盘 15m K 线都按当天生效的指数检查一次：处于极端区间且当前空仓，就按该根收盘价开仓；不设每日限流，也不设冷却期或其他过滤条件；持仓期间同向信号不加仓。',
          },
        ],
        pitfalls: [
          '指数按 UTC 日对齐，时间戳为 UTC 00:00（北京时间 08:00），指数发布前的 15m K 线不使用当天值，避免未来数据。',
          '2025-01-01 以来极度贪婪（≥75）只有 18 天、≥80 仅 1 天、≥85 / ≥90 为 0 天，因此高阈值候选基本只有做多成交；30/70 与 35/65 放宽后会纳入更多做空与做多信号。',
          '反手模式只在出现反向信号时平仓、持仓期间同向信号不加仓，可平仓笔数天然很少；极端情绪区间切换次数有限，仓位可能长期持有。',
          '六档阈值是在同一段历史上按胜率最高横向挑出来的，存在过拟合风险；胜率最高不等于未来有效。',
        ],
      }),
      entry('atr', {
        params: 'ATR(14) · 止损 1.5×ATR / 止盈 3×ATR / 超时 24 根 15m',
        steps: [
          {
            stage: '平仓',
            text: 'ATR 口径：多头止损 = 开仓价 − 1.5×ATR(14)、止盈 = 开仓价 + 3×ATR(14)，空头镜像；持有满 24 根 15m（6 小时）按当根收盘价超时平仓；同根同时触发按先止损。反手模式：无止损、无止盈、无超时，出现反向信号时按当根 15m 收盘价平旧仓并立刻反手开新仓。',
          },
        ],
        pitfalls: [
          '反手模式只认相反方向信号（做多信号只会在持空时触发反手），同向信号忽略；数据末尾未平仓位按最后收盘价计浮动，不计入已平仓统计。',
        ],
      }),
      regimeEntry({
        params: REGIME_PARAMS,
        steps: [
          {
            stage: '过滤',
            text: 'K2 不限市况：不按震荡市 / 趋势市过滤开仓信号，成交明细的「市场」列只按通用口径标注供复盘。',
          },
        ],
        pitfalls: [
          '不要以为极端情绪信号会被市况闸门挡掉：它和策略 F 一样不受市况限制。',
        ],
      }),
    ],
  };
}

/* ---------------- 情绪 S1–S4 与综合 ---------------- */

function guideS1(): StrategyGuide {
  return {
    key: 'sentiment-S1',
    title: '情绪 · S1 撑压回归',
    summary:
      '价格下探到强度 ≥65 的强支撑并收回、或上冲强压力后回落，同时成交量 ≥1.5×MA20 时反向进场；所有口径都要求市况为震荡市，「加过滤后」再额外要求 ADX(14)<25。',
    entries: [
      entry('levels', {
        params: '回看 480 根 15m / 72 桶 / 摆动 5 / 每侧前 3 条 · 强度 ≥ 65',
        steps: [
          {
            stage: '开仓',
            text: '只取每侧强度最高的 3 条线。做多：当根最低 ≤ 支撑价、收盘 > 支撑价 × 1.0005（高出至少 0.05%）、且当根收阳（收盘 > 开盘）；做空：当根最高 ≥ 压力价、收盘 < 压力价 × 0.9995、且当根收阴。同时满足多空时取强度更高的那条线的方向。',
          },
        ],
        pitfalls: [
          '「触及」看当根最低 / 最高价，「收回 / 压回」看收盘价，二者必须同时成立；回测里撑压线用上一根及之前数据算，每 8 根或当根放量 ≥1.3×MA20 时重算，不会用当根定义自己的线。',
        ],
      }),
      entry('volume', {
        params: '当根成交量 ≥ 1.5 × MA20(成交量)',
        steps: [
          {
            stage: '开仓',
            text: 'S1 硬性前提：当根成交量必须 ≥ 1.5×MA20，否则连候选都不会生成（多空都要求放量）。',
          },
        ],
        pitfalls: [
          '这里的均量周期是 MA20（20 根 15m），不是 A / B 的 MA5 / MA10；量能不够时即使完美触及强支撑也不会给信号。',
        ],
      }),
      entry('adx', {
        params: 'ADX(14) · 「加过滤后」口径 < 25',
        steps: [
          {
            stage: '过滤',
            text: '「加过滤前」口径不再单独检查 ADX；「加过滤后」口径要求 ADX(14) < 25（震荡），ADX ≥ 25 直接过滤掉。',
          },
        ],
        pitfalls: [
          '代码里「加过滤前」仍受外层震荡市闸门约束，只是不额外检查 ADX<25；两个口径的真实差别就是这一层 ADX 阈值，不是「完全不过滤」。',
        ],
      }),
      regimeEntry({
        params: REGIME_PARAMS,
        steps: [
          {
            stage: '过滤',
            text: '所有 S1 口径都要求当根市场状态为震荡市（三项投票不足 2 票趋势）；趋势市当根信号直接作废。',
          },
        ],
        pitfalls: [
          '所以 S1 与「加过滤前 / 后」的关系是：震荡市闸门常驻，ADX 过滤是可选第二层。',
        ],
      }),
      entry('atr', {
        params: 'ATR(14) · 止损 0.8×ATR / 止盈 2.2×ATR / 超时 24 根 15m',
        steps: [
          {
            stage: '平仓',
            text: '多头止损 = min(当根最低, 支撑价) − 0.8×ATR(14)；空头止损 = max(当根最高, 压力价) + 0.8×ATR(14)；多头止盈 = 入场收盘价 + 2.2×ATR(14)，空头镜像；持有满 24 根 15m（6 小时）按收盘价超时。反手口径无止损止盈，反向信号即反手。',
          },
        ],
        pitfalls: [
          '止损不是固定在开仓价上下，而是贴着「当根极值 / 撑压线」再外扩 0.8 ATR；若算出的止损已越过反方向，该候选会被丢弃。',
        ],
      }),
    ],
  };
}

function guideS2(): StrategyGuide {
  return {
    key: 'sentiment-S2',
    title: '情绪 · S2 撑压突破',
    summary:
      '收盘放量突破强度 ≥60 的强压力、或跌破强支撑，成交量 ≥1.8×MA20 且当根收阳 / 收阴时顺势进场；所有口径都要求市况为趋势市，「加过滤后」再额外要求 ADX(14)≥25。',
    entries: [
      entry('levels', {
        params: '回看 480 根 15m / 72 桶 / 摆动 5 / 每侧前 3 条 · 强度 ≥ 60',
        steps: [
          {
            stage: '开仓',
            text: '做多：上一根收盘 ≤ 压力价、当根收盘 > 压力价 × 1.0005 且当根收阳；做空：上一根收盘 ≥ 支撑价、当根收盘 < 支撑价 × 0.9995 且当根收阴。只取强度 ≥60 的被突破线里强度最高的一条。',
          },
        ],
        pitfalls: [
          '突破要求上一根还在线的另一侧（prev.close 与线比较），这才是「新突破」；若上一根已经站上，再涨不算。回测中撑压线用上一根及之前数据算，当根 K 线不参与定义自己的线。',
        ],
      }),
      entry('volume', {
        params: '当根成交量 ≥ 1.8 × MA20(成交量)',
        steps: [
          {
            stage: '开仓',
            text: '硬性前提：当根成交量 ≥ 1.8×MA20，低于这个倍数直接返回，不生成突破候选。',
          },
        ],
        pitfalls: [
          '1.8 倍比 S1 的 1.5 倍更严；同样使用 MA20 均量（20 根 15m）。',
        ],
      }),
      entry('adx', {
        params: 'ADX(14) · 「加过滤后」口径 ≥ 25',
        steps: [
          {
            stage: '过滤',
            text: '「加过滤后」口径要求 ADX(14) ≥ 25（趋势）；「加过滤前」不检查 ADX。',
          },
        ],
        pitfalls: [
          '「加过滤前」仍受外层趋势市闸门约束；两个口径的真实差别只是 ADX 阈值这一层。',
        ],
      }),
      regimeEntry({
        params: REGIME_PARAMS,
        steps: [
          {
            stage: '过滤',
            text: '所有 S2 口径都要求当根市场状态为趋势市；震荡市当根信号直接作废。',
          },
        ],
        pitfalls: [
          'S2 与「加过滤前 / 后」的关系是：趋势市闸门常驻，ADX 过滤是可选第二层。',
        ],
      }),
      entry('atr', {
        params: 'ATR(14) · 止损 0.8×突破位 / 1.2×开仓价 取更宽 · 止盈 3×ATR / 超时 24 根 15m',
        steps: [
          {
            stage: '平仓',
            text: '做多止损 = min(压力价 − 0.8×ATR(14), 入场收盘价 − 1.2×ATR(14))；做空止损 = max(支撑价 + 0.8×ATR(14), 入场收盘价 + 1.2×ATR(14))；做多止盈 = 入场收盘价 + 3×ATR(14)，做空 − 3×ATR(14)；持有满 24 根 15m（6 小时）按收盘价超时。',
          },
        ],
        pitfalls: [
          '止损取两个价位里更宽的那个（多头 min 取更低、空头 max 取更高），目的是避免刚突破就被突破位附近的正常回踩扫掉。',
        ],
      }),
    ],
  };
}

function guideS3(): StrategyGuide {
  return {
    key: 'sentiment-S3',
    title: '情绪 · S3 资金费率极值 + 持仓量变化（反向）',
    summary:
      '资金费率进入近 30 天极高分位说明多头拥挤，且持仓量仍在上升时反向做空；极低分位且持仓量下降时反向做多；只在震荡市开仓。',
    entries: [
      entry('funding', {
        params: '资金费率(8h 结算 · 2025-01-01 起 OKX + Binance 补齐) · 前 90 个点(约 30 天) · 至少 60 样本 · ≥90 分位做空 / ≤10 分位做多',
        steps: [
          {
            stage: '开仓',
            text: '分位 ≥90 → 判定多头拥挤，反向做空；分位 ≤10 → 空头拥挤，反向做多。触发时点是结算时间落在区间内的那根 15m K 线，按该根收盘价入场，只用已结算数据。',
          },
          {
            stage: '过滤',
            text: '必须同时通过持仓量变化确认与震荡市闸门，任一不满足则该次极值作废。',
          },
        ],
        pitfalls: [
          '分位是「严格小于当前值的样本占比」，并列值不计入；前 60 个结算点只用于建立分位样本、不发信号。极端费率可以连续多个结算周期触发。',
        ],
      }),
      entry('oi', {
        params: 'OKX 日线持仓量(USD) · 对比前一日 · 确认阈值 ±1.5%',
        steps: [
          {
            stage: '开仓',
            text: '资金费率 ≥90 分位时，持仓量 24h 变化必须 ≥ +1.5% 才确认做空；费率 ≤10 分位时，持仓量变化必须 ≤ −1.5% 才确认做多；否则该次极值作废。',
          },
        ],
        pitfalls: [
          '持仓量取「不晚于结算时刻的最近一根日线」与前一天比较，粒度是日级；只有 0 或 1 天数据时无法确认。本仓库不把爆仓量纳入判断（无历史数据）。',
        ],
      }),
      regimeEntry({
        params: REGIME_PARAMS,
        steps: [
          {
            stage: '过滤',
            text: 'S3 只在震荡市开仓：市况判为趋势市时，即使资金费率极值满足条件也不生成信号。',
          },
        ],
        pitfalls: [
          'S3 是四个情绪策略里的震荡策略之一；趋势市中的高资金费率可能只是单边行情拥挤，不反向开仓。',
        ],
      }),
      entry('atr', {
        params: 'ATR(14) · 止损 1.5×ATR / 止盈 3×ATR / 超时 96 根 15m（24 小时）',
        steps: [
          {
            stage: '平仓',
            text: '入场价 ∓1.5×ATR(14) 止损、±3×ATR(14) 止盈（盈亏比 2:1）；持有满 96 根 15m（24 小时）按收盘价超时；同根同时触发按先止损。反手口径无止损止盈，反向信号即反手。',
          },
        ],
        pitfalls: [
          'S3 的事件入场在 ATR 口径下持仓上限是 96 根 15m（24 小时），比 A–F 的 12–24 根长得多。',
        ],
      }),
    ],
  };
}

function guideS4(): StrategyGuide {
  return {
    key: 'sentiment-S4',
    title: '情绪 · S4 多空账户比极值（回归）',
    summary:
      '多空账户比冲到近 30 日极值说明散户账户一边倒，次日反向进场，博取情绪修复；只在震荡市开仓。',
    entries: [
      entry('longShort', {
        params: 'OKX 多空账户比日线 · 前 30 个交易日 · 至少 20 样本 · ≥90 分位做空 / ≤10 分位做多 · 次日开盘后第一根 15m 入场',
        steps: [
          {
            stage: '开仓',
            text: '分位 ≥90 判定多头账户过度拥挤 → 反向做空；分位 ≤10 判定空头账户过度拥挤 → 反向做多。事件时间 = 该日线时间 + 24 小时，在之后第一根 15m K 线收盘入场，避免用到未来数据。',
          },
          {
            stage: '过滤',
            text: '前 20 个交易日只用于建立分位样本，不发信号；信号还需通过震荡市闸门。',
          },
        ],
        pitfalls: [
          '日线信号到次日才生效；多空账户比是账户数之比，不是持仓量多空比，反映散户情绪而非资金规模。OKX 只返回最近约 180 天。',
        ],
      }),
      regimeEntry({
        params: REGIME_PARAMS,
        steps: [
          {
            stage: '过滤',
            text: 'S4 只在震荡市开仓：趋势市里即使多空比达到极值也不生成信号。',
          },
        ],
        pitfalls: [
          '与 S3 一样属于事件驱动的震荡策略；市况闸门由三项投票计算，不是简单看多空比本身。',
        ],
      }),
      entry('atr', {
        params: 'ATR(14) · 止损 1.5×ATR / 止盈 3×ATR / 超时 96 根 15m（24 小时）',
        steps: [
          {
            stage: '平仓',
            text: '入场价 ∓1.5×ATR(14) 止损、±3×ATR(14) 止盈（盈亏比 2:1）；持有满 96 根 15m（24 小时）按收盘价超时；同根同时触发按先止损。反手口径无止损止盈，反向信号即反手。',
          },
        ],
        pitfalls: [
          'ATR 口径持仓上限 96 根 15m，覆盖一整个日线情绪周期的长度。',
        ],
      }),
    ],
  };
}

function guideCombo(): StrategyGuide {
  return {
    key: 'sentiment-COMBO',
    title: '情绪 · 综合（S1–S4 投票组合）',
    summary:
      '把 S1–S4 的逐根信号压成 −1 / 0 / +1 三票（S3、S4 事件带有效期），按 17 种候选规则组合投票；全周期单段回测，统一 1.5×ATR 止损 / 3×ATR 止盈 / 24 根超时，按净盈亏排名，少于 30 笔不参与排名。',
    entries: [
      entry('votes', {
        params:
          'S1 / S2 当根有效 · S3 32 根（8h）· S4 96 根（1d）· 17 种候选 · 排名门槛 ≥30 笔 · 止损 1.5×ATR(14) / 止盈 3×ATR(14) / 超时 24 根',
        steps: [
          {
            stage: '开仓',
            text: '按所选候选规则在每根 15m 收盘计算方向：方向非 0 即开仓 / 反手信号；组合本身不再额外加市况闸门。',
          },
          {
            stage: '平仓',
            text: 'ATR 口径：止损 1.5×ATR(14)、止盈 3×ATR(14)、超时 24 根 15m（6 小时）；反手口径：无止损止盈，反向信号即反手；每笔名义固定 10,000 USDT，开平各 5 USDT 手续费。',
          },
        ],
        pitfalls: [
          '候选规则是在同一段完整历史上横向挑出来的（全周期单段、无样本外验证），排名第一存在过拟合风险；17 种规则包括 2/3/4-of-4、带权 + 6 组 AND + 6 组 OR，并非全部同权，页面上的候选表才是最终结果。',
        ],
      }),
      entry('levels', {
        params: '回看 480 根 15m / 72 桶 / 摆动 5 · S1 强度 ≥65 / S2 强度 ≥60',
        steps: [
          {
            stage: '开仓',
            text: '作为子信号方向来源：S1 出现撑压回归时投当根 ±1，S2 出现撑压突破时投当根 ±1；综合里不再额外检查 ADX，是否采用由具体候选规则决定。',
          },
        ],
        pitfalls: [
          '综合里 S1 / S2 的原始信号本身仍要过各自市况闸门：S1 只在震荡市发声，S2 只在趋势市发声。',
        ],
      }),
      entry('volume', {
        params: 'S1 要求 ≥ 1.5×MA20(成交量) · S2 要求 ≥ 1.8×MA20(成交量)',
        steps: [
          {
            stage: '开仓',
            text: '是 S1 / S2 能否发声的前置条件：量能不够则对应子信号为 0，不参与投票。',
          },
        ],
        pitfalls: [
          'S1 / S2 的量能门槛不同（1.5× vs 1.8×），综合不会重新检查量能，直接复用子信号结果。',
        ],
      }),
      entry('funding', {
        params: '资金费率(8h · 2025-01-01 起 OKX + Binance 补齐) · 前 90 点(约 30 天) · 至少 60 样本 · ≥90 / ≤10 分位',
        steps: [
          {
            stage: '开仓',
            text: 'S3 事件触发后给一个方向票，在之后 32 根 15m（8 小时）内保持有效；该票仅在震荡市计入。',
          },
        ],
        pitfalls: [
          'S3 票会过期并自动归零；资金费率数据不可用或分位样本不足时 S3 无票。有效期按触发后的 K 线根数计，不是按结算次数。',
        ],
      }),
      entry('oi', {
        params: 'OKX 日线持仓量 · 24 小时变化 · 确认阈值 ±1.5%',
        steps: [
          {
            stage: '开仓',
            text: '作为 S3 资金费率极值的确认条件：只有通过 ±1.5% 持仓量变化确认的事件才会生成 S3 方向票。',
          },
        ],
        pitfalls: [
          '持仓量确认不通过时，即使资金费率极值也没有 S3 票；日线粒度最多存在一天的错位。',
        ],
      }),
      entry('longShort', {
        params: 'OKX 多空账户比日线 · 前 30 个交易日 · 至少 20 样本 · ≥90 / ≤10 分位 · 次日生效',
        steps: [
          {
            stage: '开仓',
            text: 'S4 事件触发后给一个方向票，在之后 96 根 15m（1 天）内保持有效；该票仅在震荡市计入。',
          },
        ],
        pitfalls: [
          'S4 票有效期 96 根 15m，是 S3 的 3 倍；趋势市里即使票还在有效期内也不计入投票。',
        ],
      }),
      regimeEntry({
        params: REGIME_PARAMS,
        steps: [
          {
            stage: '过滤',
            text: '综合策略本身不再额外加市况闸门；闸门作用在子信号层面：S1 / S3 / S4 只在震荡市发声（S3 / S4 票在趋势市不计入），S2 只在趋势市发声。',
          },
        ],
        pitfalls: [
          '所以同一根 15m 上通常只有震荡市子信号或趋势市子信号之一在发声；如果某天 S1 与 S2 同时有票，说明市场状态在两者之间被判定为其中一种，另一种信号已按闸门丢弃。',
        ],
      }),
      entry('atr', {
        params: 'ATR(14) · 组合止损 1.5×ATR / 止盈 3×ATR / 超时 24 根 15m',
        steps: [
          {
            stage: '过滤',
            text: 'ATR(14) 是市况判定中「偏离度 = |收盘 − MA20| ÷ ATR(14)」的分母，参与趋势 / 震荡投票。',
          },
          {
            stage: '平仓',
            text: 'ATR 口径：止损 1.5×ATR(14)、止盈 3×ATR(14)、持有满 24 根 15m（6 小时）按收盘价超时；同根同时触发按先止损。',
          },
        ],
        pitfalls: [
          '综合的 24 根 15m 超时与 S3 / S4 单独回测的 96 根不同，不要把 S3 / S4 的持仓上限套到综合上。',
        ],
      }),
    ],
  };
}

/* ---------------- 盘面图表 ---------------- */

function guideChart(config: IndicatorConfig): StrategyGuide {
  const entries: GuideEntry[] = [
    entry('kline', {
      params: '当前周期图表 · 按页面周期加载',
      steps: [
        {
          stage: '图表',
          text: '主图展示 K 线与成交量；盘面指标只用于看盘，不参与任何策略开仓与平仓判断。',
        },
      ],
    }),
  ];
  if (config.ma.enabled) {
    entries.push(
      entry('ma', {
        params: `MA(${config.ma.periods.join(', ')})`,
        steps: [{ stage: '图表', text: '主图叠加：显示所选周期的简单移动平均线。' }],
      }),
    );
  }
  if (config.ema.enabled) {
    entries.push(
      entry('ema', {
        params: `EMA(${config.ema.periods.join(', ')})`,
        steps: [{ stage: '图表', text: '主图叠加：显示所选周期的指数移动平均线。' }],
      }),
    );
  }
  if (config.boll.enabled) {
    entries.push(
      entry('boll', {
        params: `BOLL(${config.boll.period}, ${config.boll.mult})`,
        steps: [{ stage: '图表', text: '主图叠加：显示布林中轨与上下轨。' }],
      }),
    );
  }
  if (config.macd.enabled) {
    entries.push(
      entry('macd', {
        params: `MACD(${config.macd.fast}, ${config.macd.slow}, ${config.macd.signal})`,
        steps: [{ stage: '图表', text: '副图：显示 DIF、DEA 与柱体。' }],
      }),
    );
  }
  if (config.kdj.enabled) {
    entries.push(
      entry('kdj', {
        params: `KDJ(${config.kdj.n}, ${config.kdj.k}, ${config.kdj.d})`,
        steps: [{ stage: '图表', text: '副图：显示 K、D、J 三条线。' }],
      }),
    );
  }
  if (config.rsi.enabled) {
    entries.push(
      entry('rsi', {
        params: `RSI(${config.rsi.periods.join(', ')})`,
        steps: [{ stage: '图表', text: '副图：按所选多个周期分别显示 RSI 曲线。' }],
      }),
    );
  }
  if (config.adx.enabled) {
    entries.push(
      entry('adx', {
        params: `ADX(${config.adx.period})`,
        steps: [{ stage: '图表', text: '副图：显示 ADX 趋势强度曲线与 25 参考线。' }],
      }),
    );
  }
  if (config.volume.enabled) {
    entries.push(
      entry('volume', {
        params: `成交量 · 均量 MA(${config.volume.maPeriods.join(', ')})`,
        steps: [{ stage: '图表', text: '副图：显示成交量柱与所选周期的均量线。' }],
      }),
    );
  }
  if (config.mavol.enabled) {
    entries.push(
      entry('mavol', {
        params: `MAVOL(${config.mavol.periods.join(', ')})`,
        steps: [{ stage: '图表', text: '副图：在成交量上叠加成交量均线。' }],
      }),
    );
  }
  if (config.td.enabled) {
    entries.push(
      entry('td', {
        params: 'TD Setup 9 / Countdown 13',
        steps: [{ stage: '图表', text: '副图：显示 TD Setup / Countdown 计数。' }],
      }),
    );
  }

  return {
    key: 'chart',
    title: '盘面',
    summary:
      '以下为当前图表开启的指标（参数取当前指标设置）；盘面只用于看盘，不参与任何策略的开仓与平仓判断。',
    entries,
  };
}

/* ---------------- 八、合约马丁格尔 M1–M5 ---------------- */

const MG_RISK_PITFALLS = [
  '强平价按逐仓维持保证金率 0.5% 简化推导，未计阶梯维持保证金、强平手续费、滑点、插针与 ADL；真实交易所强平可能更早、成交价更差。',
  '每根 15m 先沿不利方向按价格顺序处理加仓与强平，再检查止盈 / 止损；同一根同时触发时按不利方向优先，避免用未来高低点美化结果。',
  '高胜率不等于安全：马丁格尔的尾部爆仓可能一次回吐几十次小止盈，必须和最大浮亏、峰值保证金占用、爆仓次数、最小强平缓冲一起看。',
];

function guideMartingale(
  view:
    | 'M1'
    | 'M2'
    | 'M3'
    | 'M3L'
    | 'M4'
    | 'M4R'
    | 'M5'
    | 'M6'
    | 'M7'
    | 'M8',
): StrategyGuide {
  const common = {
    key: view,
    entries: [] as StrategyGuide['entries'],
  };
  if (view === 'M1') {
    return {
      ...common,
      title: 'M1 · 经典等距 2x 马丁',
      summary:
        '固定做多、无趋势过滤：价格相对持仓均价每下跌 1% 就按 2 倍名义加仓，最多 5 层，持仓均价随加仓下移，价格反弹到均价 + 0.8% 一次性止盈；不设硬止损，靠逐仓强平兜底。',
      entries: [
        entry('kline', {
          params: '15m · 10x 逐仓 · 每轮保证金 10,000 USDT · 首单 3,225.81 USDT · 2x · 5 层 · 固定 1% 间距 · 止盈 0.8%',
          steps: [
            {
              stage: '开仓',
              text: '空仓时在下一根已收盘 15m 按收盘价固定开多首单（前 60 根仅预热不开仓），名义 = 10,000 × 10x ÷ (1+2+4+8+16) ≈ 3,225.81 USDT。',
            },
            {
              stage: '过滤',
              text: '逆势加仓：价格相对当前持仓均价每下跌 1%，按上一层的 2 倍名义加仓一层，最多 5 层（首单 + 4 次加仓）。',
            },
            {
              stage: '平仓',
              text: '价格上涨到持仓均价 + 0.8% 整轮止盈；不设硬止损，价格触及逐仓强平价即爆仓（跳空按开盘价），本轮保证金基本归零；平仓或爆仓后下一根 15m 收盘重新开首单。',
            },
          ],
          pitfalls: MG_RISK_PITFALLS,
        }),
      ],
    };
  }
  if (view === 'M2') {
    return {
      ...common,
      title: 'M2 · 温和 1.5x 等距马丁',
      summary:
        '软马丁：同样相对持仓均价每下跌 1% 加仓、最多 5 层，加仓倍数降为 1.5x，均价 + 0.8% 固定止盈、无硬止损。同样保证金预算下首单名义更大、摊低均价更少。',
      entries: [
        entry('kline', {
          params: '15m · 10x 逐仓 · 每轮保证金 10,000 USDT · 首单 7,581.75 USDT · 1.5x · 5 层 · 固定 1% 间距 · 止盈 0.8%',
          steps: [
            {
              stage: '开仓',
              text: '空仓时下一根已收盘 15m 按收盘价固定开多首单，名义 ≈ 7,581.75 USDT（5 层满仓总名义 100,000 USDT、总保证金 10,000 USDT）。',
            },
            {
              stage: '过滤',
              text: '逆势加仓：价格相对持仓均价每下跌 1%，按上一层的 1.5 倍名义加仓，最多 5 层。',
            },
            {
              stage: '平仓',
              text: '持仓均价 + 0.8% 整轮止盈；不设硬止损，跌破逐仓强平价即爆仓；平仓或爆仓后下一根 15m 收盘重新开首单。',
            },
          ],
          pitfalls: MG_RISK_PITFALLS,
        }),
      ],
    };
  }
  if (view === 'M3') {
    return {
      ...common,
      title: 'M3 · ATR 动态间距 2x 马丁（多空双向）',
      summary:
        '间距按上一根已收盘 15m 的 ATR(14) 动态调整，方向由 EMA20/60 趋势过滤决定：EMA20 ≥ EMA60 做多、EMA20 < EMA60 做空；价格相对持仓均价不利变动所选倍数×ATR（页面可选 2 / 3 / 4 / 6 / 8 / 10×，默认 2×）才按 2 倍名义加仓，最多 5 层，多头均价 + 0.8% / 空头均价 − 0.8% 固定止盈，并设相对持仓均价反向 5% 硬止损。',
      entries: [
        entry('ema', {
          params: 'EMA(20, 60) · 15m 收盘判定 · 只在开首单时过滤方向',
          steps: [
            {
              stage: '过滤',
              text: '空仓时看当根已收盘 15m 的 EMA20 与 EMA60：EMA20 ≥ EMA60 开多，EMA20 < EMA60 开空；一轮中途不因 EMA 翻转改变方向。',
            },
          ],
          pitfalls: [
            'EMA20/60 是滞后趋势过滤，急涨急跌转折处仍可能逆势开单；一轮中途不因 EMA 翻转改变方向。',
          ],
        }),
        entry('atr', {
          params: 'ATR(14) · 只取上一根已收盘 15m · 加仓间距可选 2 / 3 / 4 / 6 / 8 / 10×（默认 2×）',
          steps: [
            {
              stage: '过滤',
              text: '相对当前持仓均价不利变动当前所选倍数×ATR(14)（页面可选 2 / 3 / 4 / 6 / 8 / 10×，默认 2×）才触发下一层加仓；ATR 只取上一根已收盘 15m 的值，避免未来数据；ATR 缺失时该根不加仓，但仍检查强平、硬止损与止盈。',
            },
          ],
          pitfalls: [
            '低波动时间距收窄，可能在窄幅震荡里较快把 5 层打满；高波动时间距变宽，可能错过部分摊平机会，不能假设 ATR 间距一定更安全。',
          ],
        }),
        entry('kline', {
          params: '15m · 10x 逐仓 · 每轮保证金 10,000 USDT · 首单 3,225.81 USDT · 2x · 5 层 · 2 / 3 / 4 / 6 / 8 / 10×ATR(14) 间距 · 止盈 0.8% · 硬止损 5%',
          steps: [
            {
              stage: '开仓',
              text: '空仓时按下一根已收盘 15m 收盘价开首单，方向由 EMA20/60 决定（多空双向），名义 ≈ 3,225.81 USDT（每层名义与 M1 相同，满层 100,000 USDT、保证金 10,000 USDT）。',
            },
            {
              stage: '过滤',
              text: '逆势加仓：价格相对持仓均价不利变动当前所选倍数×ATR(14) 时按 2 倍名义加仓，最多 5 层。',
            },
            {
              stage: '平仓',
              text: '多头均价 + 0.8% / 空头均价 − 0.8% 整轮止盈；相对持仓均价反向 5% 硬止损整轮平仓（跳空按开盘价）；止损或爆仓后下一根 15m 收盘重新判定方向。',
            },
          ],
          pitfalls: MG_RISK_PITFALLS,
        }),
      ],
    };
  }
  if (view === 'M3L') {
    return {
      ...common,
      title: 'M3L · ATR 动态间距 2x 马丁（固定做多）',
      summary:
        'M3 的固定做多子策略，也是 M1 经典马丁的变体：方向参考 M1 固定做多、不做 EMA 趋势过滤；间距按上一根已收盘 15m 的 ATR(14) 动态调整，价格相对持仓均价不利下跌所选倍数×ATR（页面可选 2 / 3 / 4 / 6 / 8 / 10×，默认 2×）才按 2 倍名义加仓，最多 5 层，均价 + 0.8% 固定止盈，并设相对持仓均价反向 5% 硬止损。',
      entries: [
        entry('atr', {
          params: 'ATR(14) · 只取上一根已收盘 15m · 加仓间距可选 2 / 3 / 4 / 6 / 8 / 10×（默认 2×）',
          steps: [
            {
              stage: '过滤',
              text: '相对当前持仓均价不利下跌当前所选倍数×ATR(14)（页面可选 2 / 3 / 4 / 6 / 8 / 10×，默认 2×）才触发下一层加仓；ATR 只取上一根已收盘 15m 的值，避免未来数据；ATR 缺失时该根不加仓，但仍检查强平、硬止损与止盈。',
            },
          ],
          pitfalls: [
            '低波动时间距收窄，可能在窄幅震荡里较快把 5 层打满；高波动时间距变宽，可能错过部分摊平机会。',
          ],
        }),
        entry('kline', {
          params: '15m · 10x 逐仓 · 每轮保证金 10,000 USDT · 首单 3,225.81 USDT · 2x · 5 层 · 2 / 3 / 4 / 6 / 8 / 10×ATR(14) 间距 · 固定做多 · 止盈 0.8% · 硬止损 5%',
          steps: [
            {
              stage: '开仓',
              text: '空仓时按下一根已收盘 15m 收盘价固定开多首单（不做趋势过滤），名义 ≈ 3,225.81 USDT（每层名义与 M1 相同，满层 100,000 USDT、保证金 10,000 USDT）。',
            },
            {
              stage: '过滤',
              text: '逆势加仓：价格相对持仓均价不利下跌当前所选倍数×ATR(14) 时按 2 倍名义加仓，最多 5 层。',
            },
            {
              stage: '平仓',
              text: '持仓均价 + 0.8% 整轮止盈；相对持仓均价反向 5% 硬止损整轮平仓（跳空按开盘价）；止损或爆仓后下一根 15m 收盘重新开首单。',
            },
          ],
          pitfalls: [
            ...MG_RISK_PITFALLS,
            '固定做多没有趋势过滤，单边下跌时仍会逆势加仓；5% 硬止损只能截断单轮尾部亏损，不能消除连续止损磨损。',
          ],
        }),
      ],
    };
  }
  if (view === 'M4') {
    return {
      ...common,
      title: 'M4 · 趋势过滤 2x 马丁',
      summary:
        '在经典 2x 等距马丁上加 EMA20/60 趋势过滤：EMA20 ≥ EMA60 只做多、否则只做空；多头相对均价每跌 1%、空头每涨 1% 按 2 倍名义加仓，最多 5 层，止盈 ±0.8%，不设硬止损。',
      entries: [
        entry('ema', {
          params: 'EMA(20, 60) · 15m 收盘判定 · 只在开首单时过滤方向',
          steps: [
            {
              stage: '过滤',
              text: '每轮开首单时看当根已收盘 15m 的 EMA20 与 EMA60：EMA20 ≥ EMA60 只做多，EMA20 < EMA60 只做空；一轮中途 EMA 翻转不改变方向。',
            },
          ],
          pitfalls: [
            'EMA20/60 是滞后趋势过滤，急涨急跌转折处仍可能逆势开单并在单边行情里被打到强平；做空段同样面临逼空风险。',
          ],
        }),
        entry('kline', {
          params: '15m · 10x 逐仓 · 每轮保证金 10,000 USDT · 首单 3,225.81 USDT · 2x · 5 层 · 固定 1% 间距 · 止盈 ±0.8%',
          steps: [
            {
              stage: '开仓',
              text: '空仓时下一根已收盘 15m 按收盘价开首单，方向由 EMA20/60 决定，首单名义 3,225.81 USDT。',
            },
            {
              stage: '过滤',
              text: '逆势加仓：多头相对持仓均价每下跌 1%、空头相对均价每上涨 1%，按 2 倍名义加仓，最多 5 层。',
            },
            {
              stage: '平仓',
              text: '多头均价 + 0.8% / 空头均价 − 0.8% 止盈；触发止盈不等下一根 15m：多层持仓只平掉超出首单名义 3,225.81 USDT 的部分，保留底仓立即按止盈价续开新一轮；仅 1 层持仓全平并在同一止盈价立即重开首单（方向延续上一轮）。不设硬止损，跌破 / 突破逐仓强平价即爆仓。',
            },
          ],
          pitfalls: MG_RISK_PITFALLS,
        }),
      ],
    };
  }
  if (view === 'M4R') {
    return {
      ...common,
      title: 'M4R · M4 趋势反转反手 2x',
      summary:
        'M4 的子策略变体：同样的 EMA20/60 趋势过滤、1% 固定间距、2x 加仓、最多 5 层（页面可选 5 / 8 / 10）与 ±固定止盈；新增规则是持仓期间 EMA20 与 EMA60 出现金叉 / 死叉时，当根 15m 收盘立即按收盘价平掉当前轮，并按新趋势方向在同一收盘价反向开新一轮马丁。',
      entries: [
        entry('ema', {
          params: 'EMA(20, 60) · 每根 15m 收盘检测金叉 / 死叉 · 持仓中翻转即反手',
          steps: [
            {
              stage: '过滤',
              text: '开首单时 EMA20 ≥ EMA60 做多、EMA20 < EMA60 做空；持仓期间每根 15m 收盘比较当根与上一根的 EMA20/60 关系，若出现金叉或死叉，立即平掉当前轮并反向开新一轮。',
            },
            {
              stage: '平仓',
              text: '反手在当根收盘价成交：平旧仓与开新仓分别收取 taker 手续费；若该根在交叉确认前已触发止盈或强平，则按原有离场结束，不再反手。',
            },
          ],
          pitfalls: [
            '反手价是收盘确认价，拐点处可能卖在阶段低点 / 买在阶段高点；震荡市反复金叉死叉会来回反手并累积双边手续费与假突破磨损，同时亏损轮也会被主动截断。',
          ],
        }),
        entry('kline', {
          params: '15m · 10x 逐仓 · 每轮保证金 10,000 USDT · 首单 3,225.81 USDT · 2x · 5 层 · 固定 1% 间距 · 止盈 ±0.8% · EMA 交叉反手',
          steps: [
            {
              stage: '开仓',
              text: '空仓时下一根已收盘 15m 按收盘价开首单，方向由 EMA20/60 决定，首单名义 3,225.81 USDT；持仓期间若发生金叉 / 死叉，当根收盘平掉当前轮并以同一收盘价反向开新一轮首单。',
            },
            {
              stage: '过滤',
              text: '逆势加仓：多头相对持仓均价每下跌 1%、空头相对均价每上涨 1%，按 2 倍名义加仓，最多 5 层；反手后新一轮沿用相同加仓与止盈规则。',
            },
            {
              stage: '平仓',
              text: '多头均价 + 止盈档位 / 空头均价 − 止盈档位整轮止盈；不设硬止损，跌破 / 突破逐仓强平价即爆仓；此外 EMA 交叉确认时在当根收盘主动平仓反手。',
            },
          ],
          pitfalls: [
            ...MG_RISK_PITFALLS,
            '与 M4 对照：M4 一轮中途不因 EMA 翻转改变方向，只等止盈或强平；M4R 用提前反手换取更快转向，但换手与震荡磨损更高，不保证收益或回撤更优。',
          ],
        }),
      ],
    };
  }
  if (view === 'M8') {
    return {
      ...common,
      title: 'M8 · M4 趋势市止损反手',
      summary:
        'M4 的子策略变体，基础策略与 M4 完全一致（EMA20/60 趋势过滤开首单、1% 固定间距、2x 加仓、最多 5 / 8 / 10 层、固定止盈、无硬止损）；新增持仓管理：每根已收盘 15m 用三档可选趋势市口径判断方向——同向不操作，方向相反时当根收盘价平掉当前轮并立即以同一收盘价反手开新一轮；空仓不追趋势信号，仍按下一根 M4 的 EMA20/60 开首单。',
      entries: [
        entry('ema', {
          params: 'EMA(20, 60) · 开首单判方向 · 持仓期间按 M8 趋势信号反手',
          steps: [
            {
              stage: '过滤',
              text: '空仓时仍按 M4 的 EMA20/60 决定首单方向（EMA20 ≥ EMA60 做多、EMA20 < EMA60 做空）；持仓期间不再只等 EMA 交叉，而是按所选趋势市口径（早识别 8b / 最高正确率 6 / 两段式 8b+6/7d）判断方向：同向不动、继续按 M4 加仓 / 止盈 / 强平，方向相反则在当根 15m 收盘立即平旧轮并同价反手开新一轮。',
            },
            {
              stage: '平仓',
              text: '趋势市反手在当根收盘价成交：平旧仓与开新仓分别收取 taker 手续费，亏损轮也会被主动截断；若该根已先触发止盈 / 强平，则按原有离场结束、不再反手；空仓时出现趋势信号不额外开仓。',
            },
          ],
          pitfalls: [
            '三档趋势阈值来自 docs/trend-regime-review-2026-12-23.md 的同一段 2025-01 至 2026-12 样本内统计，报告正确率是 K 线状态 / 事件口径，不等价于马丁持仓路径的净收益；震荡市假信号会带来来回反手与双边手续费，反手后的新一轮仍可能被再次反向打穿。',
          ],
        }),
        entry('adx', {
          params: 'ADX(14) + DI · 早识别 8b 要求 ADX≥25 且 DI 同向；两段式 7d 要求 ADX≥20',
          steps: [
            {
              stage: '开仓',
              text: '早识别标准 8b：量比≥2× + 实体≥40% + 收盘突破前一根高/低 + 前 2 根无反向放量≥2× + ADX≥25 且 DI 同向；最高正确率标准 6：24h VWAP 偏离≥1.5% + OBV 创 20 根新高/低 + ATR% 扩张 + 排除 V 反；两段式要求标准 8b 且同时满足标准 6 或标准 7d。',
            },
          ],
          pitfalls: [
            '早识别档更及时但假信号相对多，最高正确率档偏晚（中位约 11 根 15m），两段式最保守、信号最少；稳健 7d 档信号更多但回撤与爆仓显著更低，请在页面 M8 的趋势口径下拉中切换比较。',
          ],
        }),
        entry('rsi', {
          params: 'RSI(14) · 仅两段式的标准 7d 使用：≥60 做多 / ≤40 做空',
          steps: [
            {
              stage: '开仓',
              text: '两段式确认中的标准 7d：OBV 创 20 根新高/低 + RSI(14) ≥60 / ≤40 + ADX(14) ≥20；它与标准 6 任满足其一即可作为高正确率确认，再与标准 8b 同时成立才触发反手。',
            },
          ],
          pitfalls: [
            'RSI 是摆动指标，单看不能定趋势；这里只作为两段式的确认项，不等同于超买超卖反转信号。',
          ],
        }),
        entry('kline', {
          params: '基础策略 = M4：15m · 10x · 每轮保证金 10,000 USDT · 首单 3,225.81 USDT · 2x · 5 层 · 固定 1% 间距 · 固定止盈 · 无硬止损 · 趋势市止损反手',
          steps: [
            {
              stage: '开仓',
              text: '基础开仓、加仓、止盈、强平与 M4 完全相同：空仓时按 EMA20/60 开首单；多头相对均价每跌 1%、空头每涨 1% 按 2 倍名义加仓，最多所选层数；达到均价 ± 固定止盈档位整轮止盈，不设硬止损。',
            },
            {
              stage: '平仓',
              text: '只额外增加趋势市止损反手：方向相反时当根收盘平旧轮并立即同价反手开新一轮；同向不操作；空仓不追信号；反手后新一轮沿用 M4 的间距、倍数、层数与固定止盈。',
            },
          ],
          pitfalls: [
            ...MG_RISK_PITFALLS,
            '与 M4 对照：M4 一轮中途不因任何信号改变方向，只等止盈或强平；M8 用主动止损反手尝试减少单边逆势爆仓与大亏，但换手/手续费与假信号磨损会增加，不保证净收益或回撤一定更优。',
          ],
        }),
      ],
    };
  }
  if (view === 'M6' || view === 'M7') {
    const isC6 = view === 'M7';
    const modeLabel = isC6 ? 'C6 强档' : 'C2 主组合';
    const upRule = isC6
      ? '收阳 + 收盘突破前 20 根最高价且站上前 50 根高点 + 量比 ≥6× + KDJ(9,3,3) K < 80（无 ATR% 条件）'
      : '收阳 + 收盘突破前 20 根最高价且站上前 50 根高点 + 量比 ≥4× + KDJ(9,3,3) K < 80 + ATR% 高于近 20 根 ATR% 均值';
    const downRule = isC6
      ? '收阴 + 收盘跌破前 20 根最低价且跌破前 50 根低点 + 量比 ≥6× + KDJ(9,3,3) K > 20（无 ATR% 条件）'
      : '收阴 + 收盘跌破前 20 根最低价且跌破前 50 根低点 + 量比 ≥4× + KDJ(9,3,3) K > 20 + ATR% 高于近 20 根 ATR% 均值';
    return {
      ...common,
      title: `${view} · M4 突破止损 ${isC6 ? 'C6' : 'C2'}`,
      summary: `M4 的子策略变体，基础策略与 M4 完全一致：EMA20/60 趋势过滤开首单、1% 固定间距、2x 加仓、最多 5 层（页面可选 5 / 8 / 10）、固定止盈、无硬止损；唯一新增规则是在持仓期间叠加 ${modeLabel} 双向放量突破止损——向上突破只对持空仓（方向相反）在当根 15m 收盘按收盘价平空止损，向下突破只对持多仓（方向相反）在当根 15m 收盘按收盘价平多止损，持同向仓不做任何操作；平仓后不在同一收盘价强制开仓，下一根 15m 收盘严格按 M4 的 EMA20/60 趋势过滤重新判断开仓方向与时机。`,
      entries: [
        entry('ema', {
          params: 'EMA(20, 60) · 开首单判方向 · 持仓期间每根收盘检查双向突破止损',
          steps: [
            {
              stage: '过滤',
              text: '空仓时按 M4 的 EMA20/60 趋势过滤决定首单方向（EMA20 ≥ EMA60 做多、EMA20 < EMA60 做空）；持多仓遇向上突破（同向）或持空仓遇向下突破（同向）都不平仓、不操作，按 M4 继续执行；持空仓遇向上突破或持多仓遇向下突破（方向相反）才收盘止损。',
            },
            {
              stage: '平仓',
              text: '方向相反时，当根 15m 收盘立即按收盘价平掉当前轮止损（只收平仓费）：向上突破平空头轮、向下突破平多头轮；不在同一收盘价强制开仓，下一根 15m 收盘严格按 M4 的 EMA20/60 重新判断开仓方向与时机。突破当根已先止盈 / 强平的不触发止损，空仓时不额外开仓。',
            },
          ],
          pitfalls: [
            '信号只在当根收盘确认；假突破会造成亏损轮被截断与换手磨损，且单边行情中 EMA 尚未转向时下一根可能继续同方向开仓。',
          ],
        }),
        entry('kdj', {
          params: isC6
            ? 'C6 强档：量比 ≥6× · 向上 KDJ K<80 / 向下 K>20 · 突破唐奇安 20/50（无 ATR% 条件）'
            : 'C2 主组合：量比 ≥4× · 向上 KDJ K<80 / 向下 K>20 · 突破唐奇安 20/50 + ATR% 扩张',
          steps: [
            {
              stage: '开仓',
              text: `当根已收盘 15m 全部满足才算有效信号：向上突破为 ${upRule}；向下突破为 ${downRule}。`,
            },
          ],
          pitfalls: [
            '突破阈值来自 2025-01-01 起向上突破的样本内复盘，观察口径是突破后 8 根最大涨幅，并不等价于马丁持仓路径；向下突破按同一套条件镜像、未单独做历史样本复盘；C6 历史命中率更高但 2026 年有所衰减，且信号更少、保护更稀疏。',
          ],
        }),
        entry('kline', {
          params: '基础策略 = M4：15m · 10x 逐仓 · 每轮保证金 10,000 USDT · 首单 3,225.81 USDT · 2x · 5 层 · 固定 1% 间距 · 固定止盈 · 无硬止损 · 双向突破止损',
          steps: [
            {
              stage: '开仓',
              text: '基础开仓、加仓、止盈、强平与 M4 完全相同：空仓时按 EMA20/60 开首单；多头相对均价每跌 1%、空头每涨 1% 按 2 倍名义加仓，最多 5 层；价格达到均价 ± 固定止盈档位整轮止盈，不设硬止损。',
            },
            {
              stage: '平仓',
              text: `只额外增加 ${modeLabel} 双向突破止损：向上突破只平空仓、向下突破只平多仓，持同向仓不操作；平仓后下一根 15m 收盘严格按 M4 的 EMA20/60 重新判断开仓方向与时机，后续开仓、加仓、止盈与层数全部沿用 M4 规则。`,
            },
          ],
          pitfalls: [
            ...MG_RISK_PITFALLS,
            '突破止损发生在当根收盘价，不是突破启动价；止损后下一根仍按 EMA20/60 重判方向，可能继续在原方向开仓并承受新的压力。',
          ],
        }),
      ],
    };
  }
  return {
    ...common,
    title: 'M5 · 反马丁（盈利加仓）',
    summary:
      '反马丁：EMA20/60 顺势开首单，盈利方向相对持仓均价每走 2% 按 1.5 倍名义加仓（顺势金字塔），最多 5 层（页面可选 5 / 8 / 10）；均价按页面固定止盈档位（0.8% / 1% / 2% / 3%，默认 0.8%）止盈，反向 2% 硬止损。',
    entries: [
      entry('ema', {
        params: 'EMA(20, 60) · 15m 收盘判定 · 顺势开首单',
        steps: [
          {
            stage: '过滤',
            text: '每轮开首单时 EMA20 ≥ EMA60 做多、EMA20 < EMA60 做空；不逆势摊平亏损。',
          },
        ],
        pitfalls: [
          '顺势方向同样可能遇到假突破，硬止损触发后下一根 15m 收盘会按新的 EMA 方向重新开首单，连续震荡会连续止损。',
        ],
      }),
      entry('kline', {
        params: '15m · 10x 逐仓 · 每轮保证金 10,000 USDT · 首单 12,307.69 USDT · 1.5x · 4 层 · 盈利方向 2% 间距 · 止盈 3% / 止损 2%',
        steps: [
          {
            stage: '开仓',
            text: '空仓时下一根已收盘 15m 按收盘价顺势开首单，名义 ≈ 12,307.69 USDT（4 层满仓总名义 100,000 USDT、总保证金 10,000 USDT）。',
          },
          {
            stage: '过滤',
            text: '盈利加仓：多头相对持仓均价每上涨 2%、空头相对均价每下跌 2%，按 1.5 倍名义加仓，最多 4 层。',
          },
          {
            stage: '平仓',
            text: '多头 / 空头均价按页面所选固定止盈档位（0.8% / 1% / 2% / 3%，默认 0.8%）整轮止盈；多头均价 − 2% / 空头均价 + 2% 硬止损；同一根先沿不利方向检查止损与强平，再处理盈利加仓与止盈。',
          },
        ],
        pitfalls: [
          ...MG_RISK_PITFALLS,
          '没有亏损加仓，正常行情里基本不会被强平，但止损更频繁；满 4 层时回撤 2% 止损的绝对金额仍可能单轮亏掉本金的 2% 左右。',
        ],
      }),
    ],
  };
}

/* ---------------- 入口 ---------------- */

export function buildStrategyGuide(input: {
  view: View;
  sentimentStrategy: SentimentStrategyId | 'COMBO';
  config: IndicatorConfig;
}): StrategyGuide {
  const { view, sentimentStrategy, config } = input;
  if (view === 'chart') return guideChart(config);
  if (view === 'A') return guideA(config);
  if (view === 'B') return guideB(config);
  if (view === 'C') return guideC(config);
  if (view === 'D') return guideD();
  if (view === 'E') return guideE(config);
  if (view === 'F') return guideF(config);
  if (view === 'K1') return guideK1(config);
  if (view === 'K2') return guideK2();
  if (
    view === 'M1' ||
    view === 'M2' ||
    view === 'M3' ||
    view === 'M3L' ||
    view === 'M4' ||
    view === 'M4R' ||
    view === 'M5' ||
    view === 'M6' ||
    view === 'M7' ||
    view === 'M8'
  ) {
    return guideMartingale(view);
  }
  if (sentimentStrategy === 'S1') return guideS1();
  if (sentimentStrategy === 'S2') return guideS2();
  if (sentimentStrategy === 'S3') return guideS3();
  if (sentimentStrategy === 'S4') return guideS4();
  return guideCombo();
}
