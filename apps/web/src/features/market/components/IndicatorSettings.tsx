import { useEffect, useRef, useState } from 'react';
import { Info, Layers, PanelBottom, Settings2 } from 'lucide-react';
import { Tooltip } from '@/components/Tooltip';
import {
  EMA_PERIOD_PRESETS,
  clampInt,
  getEmaHtf,
  parsePeriods,
  type IndicatorConfig,
} from '@/features/market/lib/indicators';
import {
  TIMEFRAME_SPECS,
  getTimeframeSpec,
  timeframeMs,
} from '@/features/market/lib/timeframes';
import type { Timeframe } from '@/types/market';

interface Props {
  config: IndicatorConfig;
  onChange: (config: IndicatorConfig) => void;
  /** 当前图表周期：跨周期 EMA 只能选比它更大的周期 */
  timeframe: Timeframe;
}

interface PeriodsInputProps {
  value: number[];
  onCommit: (periods: number[]) => void;
}

function PeriodsInput({ value, onCommit }: PeriodsInputProps) {
  const [text, setText] = useState(value.join(','));
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setText(value.join(','));
  }, [value]);

  const commit = () => {
    const periods = parsePeriods(text, value);
    setText(periods.join(','));
    onCommit(periods);
  };

  return (
    <Tooltip
      title="周期参数"
      meta="多个周期"
      content="多个周期用逗号分隔"
      width={240}
    >
      <input
        className="num periods"
        value={text}
        onFocus={() => {
          focused.current = true;
        }}
        onBlur={() => {
          focused.current = false;
          commit();
        }}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
        }}
      />
    </Tooltip>
  );
}

interface NumberFieldProps {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}

function NumberField({ value, min, max, onChange }: NumberFieldProps) {
  return (
    <input
      className="num"
      type="number"
      min={min}
      max={max}
      value={value}
      onChange={(event) => onChange(clampInt(event.target.value, min, max, value))}
    />
  );
}

export function IndicatorSettings({ config, onChange, timeframe }: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const update = (patch: Partial<IndicatorConfig>) =>
    onChange({ ...config, ...patch });

  /** EMA 常用周期点选：再次点击取消，至少保留一个周期 */
  const toggleEmaPeriod = (period: number) => {
    const selected = config.ema.periods.includes(period);
    const periods = selected
      ? config.ema.periods.filter((item) => item !== period)
      : [...config.ema.periods, period].sort((a, b) => a - b);
    if (!periods.length) return;
    update({ ema: { ...config.ema, periods } });
  };

  const emaHtf = getEmaHtf(config.ema);
  const updateEmaHtf = (patch: Partial<typeof emaHtf>) => {
    update({ ema: { ...config.ema, htf: { ...emaHtf, ...patch } } });
  };
  const higherTimeframes = TIMEFRAME_SPECS.filter(
    (spec) => timeframeMs(spec.id) > timeframeMs(timeframe),
  );
  const htfOptions = higherTimeframes.some(
    (spec) => spec.id === emaHtf.timeframe,
  )
    ? higherTimeframes
    : [
        ...TIMEFRAME_SPECS.filter((spec) => spec.id === emaHtf.timeframe),
        ...higherTimeframes,
      ];
  const htfBlocked = timeframeMs(emaHtf.timeframe) <= timeframeMs(timeframe);

  return (
    <div className="settings-wrap" ref={wrapRef}>
      <button
        className={`settings-btn ${open ? 'active' : ''}`}
        onClick={() => setOpen(!open)}
      >
        <Settings2 className="ui-icon" size={13} />
        指标设置
      </button>

      {open ? (
        <div className="settings-panel">
          <div className="group">
            <div className="group-title">
              <Layers className="ui-icon" size={11} />
              主图叠加
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.ma.enabled}
                  onChange={(event) =>
                    update({ ma: { ...config.ma, enabled: event.target.checked } })
                  }
                />
                <span>MA</span>
              </label>
              <span className="hint">周期</span>
              <PeriodsInput
                value={config.ma.periods}
                onCommit={(periods) => update({ ma: { ...config.ma, periods } })}
              />
            </div>

            <div className="ind-row ind-row-block">
              <div className="ind-row-main">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={config.ema.enabled}
                    onChange={(event) =>
                      update({ ema: { ...config.ema, enabled: event.target.checked } })
                    }
                  />
                  <span>EMA</span>
                </label>
                <span className="hint">周期可多选</span>
                <PeriodsInput
                  value={config.ema.periods}
                  onCommit={(periods) => update({ ema: { ...config.ema, periods } })}
                />
              </div>
              <div className="period-presets" role="group" aria-label="EMA 常用周期">
                {EMA_PERIOD_PRESETS.map((period) => {
                  const active = config.ema.periods.includes(period);
                  return (
                    <button
                      key={period}
                      type="button"
                      className={`period-chip ${active ? 'active' : ''}`}
                      aria-pressed={active}
                      onClick={() => toggleEmaPeriod(period)}
                    >
                      {period}
                    </button>
                  );
                })}
              </div>
              <div className="ind-row-main">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={emaHtf.enabled}
                    onChange={(event) =>
                      updateEmaHtf({ enabled: event.target.checked })
                    }
                  />
                  <span>跨周期</span>
                </label>
                <select
                  className="ema-htf-select"
                  aria-label="跨周期 EMA 计算周期"
                  value={emaHtf.timeframe}
                  onChange={(event) =>
                    updateEmaHtf({ timeframe: event.target.value as Timeframe })
                  }
                >
                  {htfOptions.map((spec) => (
                    <option key={spec.id} value={spec.id}>
                      {spec.label}
                    </option>
                  ))}
                </select>
                <span className="hint">EMA</span>
                <NumberField
                  value={emaHtf.period}
                  min={2}
                  max={2000}
                  onChange={(period) => updateEmaHtf({ period })}
                />
              </div>
              {emaHtf.enabled && htfBlocked ? (
                <span className="ema-htf-tip">
                  所选周期需大于当前图表周期（
                  {getTimeframeSpec(timeframe).label}）才会显示
                </span>
              ) : null}
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.boll.enabled}
                  onChange={(event) =>
                    update({ boll: { ...config.boll, enabled: event.target.checked } })
                  }
                />
                <span>BOLL</span>
              </label>
              <span className="hint">N</span>
              <NumberField
                value={config.boll.period}
                min={2}
                max={500}
                onChange={(period) =>
                  update({ boll: { ...config.boll, period } })
                }
              />
              <span className="hint">倍数</span>
              <NumberField
                value={config.boll.mult}
                min={1}
                max={10}
                onChange={(mult) => update({ boll: { ...config.boll, mult } })}
              />
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.dc.enabled}
                  onChange={(event) =>
                    update({ dc: { ...config.dc, enabled: event.target.checked } })
                  }
                />
                <span>DC</span>
              </label>
              <span className="hint">周期</span>
              <NumberField
                value={config.dc.period}
                min={2}
                max={500}
                onChange={(period) => update({ dc: { ...config.dc, period } })}
              />
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.kc.enabled}
                  onChange={(event) =>
                    update({ kc: { ...config.kc, enabled: event.target.checked } })
                  }
                />
                <span>KC</span>
              </label>
              <span className="hint">周期</span>
              <NumberField
                value={config.kc.period}
                min={2}
                max={200}
                onChange={(period) => update({ kc: { ...config.kc, period } })}
              />
              <span className="hint">ATR</span>
              <NumberField
                value={config.kc.atrPeriod}
                min={2}
                max={200}
                onChange={(atrPeriod) =>
                  update({ kc: { ...config.kc, atrPeriod } })
                }
              />
              <span className="hint">倍数</span>
              <NumberField
                value={config.kc.mult}
                min={1}
                max={10}
                onChange={(mult) => update({ kc: { ...config.kc, mult } })}
              />
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.ene.enabled}
                  onChange={(event) =>
                    update({ ene: { ...config.ene, enabled: event.target.checked } })
                  }
                />
                <span>ENE</span>
              </label>
              <span className="hint">周期</span>
              <NumberField
                value={config.ene.period}
                min={2}
                max={500}
                onChange={(period) => update({ ene: { ...config.ene, period } })}
              />
              <span className="hint">±%</span>
              <NumberField
                value={config.ene.pct}
                min={1}
                max={50}
                onChange={(pct) => update({ ene: { ...config.ene, pct } })}
              />
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.sar.enabled}
                  onChange={(event) =>
                    update({ sar: { ...config.sar, enabled: event.target.checked } })
                  }
                />
                <span>SAR</span>
              </label>
              <span className="hint">加速 0.02 / 上限 0.2</span>
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.ichimoku.enabled}
                  onChange={(event) =>
                    update({
                      ichimoku: { ...config.ichimoku, enabled: event.target.checked },
                    })
                  }
                />
                <span>一目均衡表</span>
              </label>
              <span className="hint">固定 9 / 26 / 52 · 先行带前移 26</span>
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.alligator.enabled}
                  onChange={(event) =>
                    update({
                      alligator: {
                        ...config.alligator,
                        enabled: event.target.checked,
                      },
                    })
                  }
                />
                <span>鳄鱼线</span>
              </label>
              <span className="hint">固定 13 / 8 / 5 · 错位 8 / 5 / 3</span>
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.vpvr.enabled}
                  onChange={(event) =>
                    update({
                      vpvr: { ...config.vpvr, enabled: event.target.checked },
                    })
                  }
                />
                <span>VPVR</span>
              </label>
              <span className="hint">96 根 / 24 桶 / 70%（固定口径）</span>
            </div>
          </div>

          <div className="group">
            <div className="group-title">
              <PanelBottom className="ui-icon" size={11} />
              副图
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.volume.enabled}
                  onChange={(event) =>
                    update({
                      volume: { ...config.volume, enabled: event.target.checked },
                    })
                  }
                />
                <span>成交量</span>
              </label>
              <span className="hint">均量</span>
              <PeriodsInput
                value={config.volume.maPeriods}
                onCommit={(maPeriods) =>
                  update({ volume: { ...config.volume, maPeriods } })
                }
              />
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.macd.enabled}
                  onChange={(event) =>
                    update({ macd: { ...config.macd, enabled: event.target.checked } })
                  }
                />
                <span>MACD</span>
              </label>
              <NumberField
                value={config.macd.fast}
                min={2}
                max={200}
                onChange={(fast) => update({ macd: { ...config.macd, fast } })}
              />
              <NumberField
                value={config.macd.slow}
                min={3}
                max={300}
                onChange={(slow) => update({ macd: { ...config.macd, slow } })}
              />
              <NumberField
                value={config.macd.signal}
                min={2}
                max={100}
                onChange={(signal) => update({ macd: { ...config.macd, signal } })}
              />
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.kdj.enabled}
                  onChange={(event) =>
                    update({ kdj: { ...config.kdj, enabled: event.target.checked } })
                  }
                />
                <span>KDJ</span>
              </label>
              <NumberField
                value={config.kdj.n}
                min={2}
                max={200}
                onChange={(n) => update({ kdj: { ...config.kdj, n } })}
              />
              <NumberField
                value={config.kdj.k}
                min={2}
                max={100}
                onChange={(k) => update({ kdj: { ...config.kdj, k } })}
              />
              <NumberField
                value={config.kdj.d}
                min={2}
                max={100}
                onChange={(d) => update({ kdj: { ...config.kdj, d } })}
              />
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.rsi.enabled}
                  onChange={(event) =>
                    update({ rsi: { ...config.rsi, enabled: event.target.checked } })
                  }
                />
                <span>RSI</span>
              </label>
              <PeriodsInput
                value={config.rsi.periods}
                onCommit={(periods) => update({ rsi: { ...config.rsi, periods } })}
              />
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.cci.enabled}
                  onChange={(event) =>
                    update({ cci: { ...config.cci, enabled: event.target.checked } })
                  }
                />
                <span>CCI</span>
              </label>
              <span className="hint">周期</span>
              <NumberField
                value={config.cci.period}
                min={2}
                max={200}
                onChange={(period) => update({ cci: { ...config.cci, period } })}
              />
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.adx.enabled}
                  onChange={(event) =>
                    update({ adx: { ...config.adx, enabled: event.target.checked } })
                  }
                />
                <span>ADX</span>
              </label>
              <span className="hint">周期</span>
              <NumberField
                value={config.adx.period}
                min={2}
                max={200}
                onChange={(period) => update({ adx: { ...config.adx, period } })}
              />
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.atr.enabled}
                  onChange={(event) =>
                    update({ atr: { ...config.atr, enabled: event.target.checked } })
                  }
                />
                <span>ATR</span>
              </label>
              <span className="hint">周期</span>
              <NumberField
                value={config.atr.period}
                min={2}
                max={200}
                onChange={(period) => update({ atr: { ...config.atr, period } })}
              />
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.td.enabled}
                  onChange={(event) =>
                    update({ td: { ...config.td, enabled: event.target.checked } })
                  }
                />
                <span>TD</span>
              </label>
              <span className="hint">结构 9 / 计数 13</span>
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.mavol.enabled}
                  onChange={(event) =>
                    update({
                      mavol: { ...config.mavol, enabled: event.target.checked },
                    })
                  }
                />
                <span>MAVOL</span>
              </label>
              <span className="hint">均量</span>
              <PeriodsInput
                value={config.mavol.periods}
                onCommit={(periods) =>
                  update({ mavol: { ...config.mavol, periods } })
                }
              />
            </div>

            <div className="ind-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.obv.enabled}
                  onChange={(event) =>
                    update({
                      obv: { ...config.obv, enabled: event.target.checked },
                    })
                  }
                />
                <span>OBV</span>
              </label>
              <span className="hint">能量潮 · 涨加跌减 · 无平滑</span>
            </div>
          </div>

          <div className="panel-foot">
            <Info className="ui-icon" size={11} />
            指标本地计算，副图开关与参数即时生效
          </div>
        </div>
      ) : null}
    </div>
  );
}
