import { memo, useEffect, useRef } from 'react';
import type { ParsedDoc } from '../types';

interface Props {
  doc: ParsedDoc | null;
  highlightIds: string[];
  jump: { id: string; seq: number } | null;
  /** 未被任何结论引用的片段：标灰提示「这段报告没被用上」，与高亮形成双向对照 */
  uncitedIds: string[];
}

export const ReportViewer = memo(function ReportViewer({ doc, highlightIds, jump, uncitedIds }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!jump) return;
    const target = containerRef.current?.querySelector<HTMLElement>(`[data-chunk-id="${jump.id}"]`);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    // 同步移动焦点，键盘用户不必再从列表顶部重新 Tab
    target.focus({ preventScroll: true });
  }, [jump]);

  return (
    <section className="panel report-panel" aria-labelledby="report-title">
      <div className="panel-head">
        <h2 id="report-title">报告原文</h2>
        <small title={doc?.name}>{doc ? doc.name : '尚未载入'}</small>
      </div>
      <div
        className={`report-scroll ${doc ? '' : 'is-empty'}`}
        ref={containerRef}
        role="region"
        aria-label="实践报告原文，可滚动查看"
        tabIndex={0}
      >
        {!doc ? (
          <p className="empty-hint">
            上传实践报告后，这里按章节展示原文；点击左侧证据引用会自动滚动并高亮对应段落。
          </p>
        ) : (
          doc.chunks.map((chunk) => {
            const highlighted = highlightIds.includes(chunk.id);
            const uncited = !highlighted && uncitedIds.includes(chunk.id);
            return (
              <article
                key={chunk.id}
                data-chunk-id={chunk.id}
                tabIndex={-1}
                className={`report-chunk ${highlighted ? 'is-highlight' : ''} ${uncited ? 'is-uncited' : ''}`}
                aria-label={`${chunk.id} ${chunk.heading}${uncited ? '（未被任何结论引用）' : ''}`}
              >
                <div className="chunk-meta">
                  <span>{chunk.id}</span>
                  <span>{chunk.heading}</span>
                </div>
                <p>{chunk.text}</p>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
});
