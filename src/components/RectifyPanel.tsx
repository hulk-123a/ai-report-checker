import { useEffect, useMemo, useRef, useState } from 'react';
import { STATUS_META, buildRectifyMarkdown, downloadText } from '../lib/export';
import type { CheckResult, CheckStatus, ParsedDoc, Requirement } from '../types';

interface Props {
  open: boolean;
  task: ParsedDoc | null;
  report: ParsedDoc | null;
  requirements: Requirement[];
  results: CheckResult[];
  onClose: () => void;
}

const GROUP_ORDER: CheckStatus[] = ['conflict', 'missing', 'partial'];

/**
 * 整改清单面板：把「逐条核查结论」重排成一份可勾选的待办。
 * 与主界面的差别是视角——主界面回答「哪里不合格」，这里回答「先改什么、改完能到多少」。
 */
export function RectifyPanel({ open, task, report, requirements, results, onClose }: Props) {
  const pending = useMemo(() => results.filter((result) => result.status !== 'covered'), [results]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const panelRef = useRef<HTMLDivElement>(null);

  // 每次打开时默认全选：默认动作应该是「全都改」，取消勾选才是例外
  useEffect(() => {
    if (!open) return;
    setSelected(new Set(pending.map((result) => result.id)));
    panelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, pending, onClose]);

  if (!open) return null;

  const toggle = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allSelected = selected.size === pending.length && pending.length > 0;

  const projectedRate = results.length
    ? Math.round(((results.length - pending.length + selected.size) / results.length) * 100)
    : 0;

  const handleExport = () => {
    if (!task || !report) return;
    const markdown = buildRectifyMarkdown(task, report, requirements, results, [...selected]);
    downloadText(`整改清单-${new Date().toISOString().slice(0, 10)}.md`, markdown);
  };

  return (
    <div className="drawer-backdrop" onMouseDown={onClose}>
      <div
        className="drawer drawer-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rectify-title"
        ref={panelRef}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="drawer-head">
          <div>
            <h2 id="rectify-title">整改清单</h2>
            <p>
              {pending.length} 条待整改 · 已选 {selected.size} 条 · 全部整改后覆盖率预计 {projectedRate}%
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="关闭整改清单">
            关闭
          </button>
        </header>

        {pending.length === 0 ? (
          <div className="drawer-empty">
            <p>本次没有待整改项。</p>
            <small>所有要求都已覆盖，可以直接导出核查报告归档。</small>
          </div>
        ) : (
          <>
            <div className="rectify-toolbar">
              <button
                type="button"
                className="link-btn"
                onClick={() => setSelected(allSelected ? new Set() : new Set(pending.map((r) => r.id)))}
              >
                {allSelected ? '全部取消' : '全部选中'}
              </button>
              <span className="rectify-hint">按严重程度排序：存在矛盾 → 缺失 → 部分满足</span>
            </div>

            <div className="rectify-body">
              {GROUP_ORDER.map((status) => {
                const group = pending.filter((result) => result.status === status);
                if (group.length === 0) return null;
                const meta = STATUS_META[status];
                return (
                  <section key={status} className={`rectify-group ${meta.tone}`} aria-label={`${meta.label}组`}>
                    <h3>
                      <span className="status-dot" aria-hidden="true">
                        {meta.icon}
                      </span>
                      {meta.label}
                      <em>{group.length} 条</em>
                    </h3>
                    <ul>
                      {group.map((result) => {
                        const requirement = requirements.find((item) => item.id === result.id);
                        const checked = selected.has(result.id);
                        return (
                          <li key={result.id}>
                            <label className={checked ? 'is-checked' : ''}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggle(result.id)}
                                aria-label={`选择 ${result.id} ${requirement?.title ?? ''}`}
                              />
                              <span className="rectify-main">
                                <span className="rectify-title">
                                  <span className="qid">{result.id}</span>
                                  {requirement?.title ?? '未命名要求'}
                                  {result.needsReview && <span className="review-badge">建议人工复核</span>}
                                </span>
                                <span className="rectify-advice">{result.suggestion}</span>
                              </span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
            </div>

            <footer className="rectify-foot">
              <small>清单只包含所选条目，导出为 Markdown，可直接贴进待办工具或发给学生。</small>
              <button type="button" className="btn btn-primary" onClick={handleExport} disabled={selected.size === 0}>
                导出所选 {selected.size} 条
              </button>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
