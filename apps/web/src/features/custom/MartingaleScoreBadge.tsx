import { Tooltip } from '@/components/Tooltip';
import { fixed } from '@/features/market/lib/format';
import type { MartingaleScoreResult } from './martingaleScore';

/** 合约马丁格尔综合评分徽标：悬停展示 5 个维度明细、封顶原因与权重说明 */
export function MartingaleScoreBadge({
  score,
}: {
  score: MartingaleScoreResult;
}) {
  return (
    <Tooltip
      title="综合评分"
      meta={`${score.total} 分 · ${score.grade} ${score.gradeLabel}`}
      width={460}
      content={
        <div className="score-breakdown">
          {score.parts.map((part) => (
            <div className="score-part" key={part.label}>
              <div className="score-part-head">
                <b>{part.label}</b>
                <span>
                  {fixed(part.score, 1)} / {part.max}
                </span>
              </div>
              <span className="score-part-detail">{part.detail}</span>
            </div>
          ))}
          {score.caps.length ? (
            <div className="score-cap-note">
              封顶规则：{score.caps.join('；')}
            </div>
          ) : null}
          <p className="score-note">
            100 分制绝对评分：收益能力 30 + 回撤控制 25 + 收益质量 20 + 尾部风险
            15 + 成本与样本 10；当前原始加权 {fixed(score.rawTotal, 1)} 分。
          </p>
        </div>
      }
      focusable
    >
      <span className={`martingale-score grade-${score.grade.toLowerCase()}`}>
        {score.total} 分 · {score.grade}
      </span>
    </Tooltip>
  );
}
