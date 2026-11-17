import { memo, useEffect, useRef } from 'react';
import type { TimelineItem } from '../types';

interface Props {
  items: TimelineItem[];
  busy: boolean;
  error: string;
  onCancel: () => void;
  onRetry: () => void;
}

/**
 * 流式输出单独抽成 memo 组件：80ms 合并后的增量只重渲染这一段，
 * 不会带着核查矩阵与报告原文一起重绘。
 */
const StreamPanel = memo(function StreamPanel({ text }: { text: string }) {
  const streamRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const node = streamRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [text]);

  return (
    <div className="stream-box">
      <div className="stream-title">
        <span className="pulse" aria-hidden="true" />
        模型流式输出
        <span className="stream-count">{text.length} 字</span>
      </div>
      <pre ref={streamRef} aria-hidden="true">
        {text}
      </pre>
    </div>
  );
});

export const Timeline = memo(function Timeline({ items, busy, error, onCancel, onRetry }: Props) {
  return (
    <section className="panel timeline-panel" aria-labelledby="timeline-title">
      <div className="panel-head">
        <h2 id="timeline-title">Agent 工作流</h2>
        {busy && (
          <button type="button" className="link-btn danger" onClick={onCancel}>
            中止
          </button>
        )}
      </div>

      {items.length === 0 ? (
        <p className="empty-hint">
          上传两份材料后点击「开始核查」，这里会实时显示规划 → 检索 → 判定三个阶段。
        </p>
      ) : (
        <ol className="timeline" aria-label="核查阶段时间线">
          {items.map((item, index) => (
            <li key={`${item.at}-${index}`} className={`timeline-item ${item.stage}`}>
              <span className="dot" aria-hidden="true" />
              <div>
                <strong>{item.label}</strong>
                {item.detail && <small>{item.detail}</small>}
                <time dateTime={new Date(item.at).toISOString()}>
                  {new Date(item.at).toLocaleTimeString('zh-CN')}
                </time>
              </div>
            </li>
          ))}
        </ol>
      )}

      {error && (
        <div className="error-box" role="alert">
          <p>{error}</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>
            重试核查
          </button>
        </div>
      )}
    </section>
  );
});

export { StreamPanel };
