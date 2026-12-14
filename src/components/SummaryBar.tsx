import { memo, useId } from 'react';
import type { CheckResult } from '../types';

interface Props {
  results: CheckResult[];
  onExport: () => void;
  onRectify: () => void;
}

export const SummaryBar = memo(function SummaryBar({ results, onExport, onRectify }: Props) {
  const uid = useId();
  const counts = { covered: 0, partial: 0, missing: 0, conflict: 0 };
  for (const result of results) counts[result.status] += 1;
  const rate = results.length
    ? Math.round(((counts.covered + counts.partial * 0.5) / results.length) * 100)
    : 0;
  const reviewCount = results.filter((item) => item.needsReview).length;

  return (
    <section className="summary-bar" aria-labelledby={`${uid}-title`}>
      <h2 id={`${uid}-title`} className="sr-only">
        核查结果概览
      </h2>
      <div className="rate-block">
        <span className="rate-value">
          {rate}
          <small>%</small>
        </span>
        <span className="rate-label">综合覆盖率</span>
      </div>
      <div
        className="rate-track"
        role="progressbar"
        aria-valuenow={rate}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="综合覆盖率进度"
      >
        <span style={{ width: `${rate}%` }} />
      </div>
      <ul className="stat-chips" aria-label="四态结论计数">
        <li className="chip ok">已覆盖 {counts.covered}</li>
        <li className="chip warn">部分满足 {counts.partial}</li>
        <li className="chip danger">缺失 {counts.missing}</li>
        <li className="chip conflict">矛盾 {counts.conflict}</li>
        {reviewCount > 0 && (
          <li className="chip review" title="置信度偏低、结论矛盾或缺少可引用证据">
            建议复核 {reviewCount}
          </li>
        )}
      </ul>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onExport}>
        导出核查报告
      </button>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={onRectify}
        disabled={results.length - counts.covered === 0}
        title={results.length - counts.covered === 0 ? '全部要求已覆盖，无需整改' : '按严重程度生成可勾选的整改待办'}
      >
        整改清单
        {results.length - counts.covered > 0 && (
          <span className="btn-count">{results.length - counts.covered}</span>
        )}
      </button>
    </section>
  );
});
