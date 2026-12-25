import { TECH_TIMINGS, type TechId } from './techInfo';

interface Props {
  label: string;
  id?: TechId;
}

/** 技术项芯片内容：指标名 + 时间属性小标签，策略页 / 马丁页共用 */
export function TechChipContent({ label, id }: Props) {
  const timing = id ? TECH_TIMINGS[id] : undefined;
  return (
    <>
      <span className="tech-chip-label">{label}</span>
      {timing ? (
        <span className={`tech-timing timing-${timing.tone}`}>{timing.label}</span>
      ) : null}
    </>
  );
}
