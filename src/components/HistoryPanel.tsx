import { useEffect, useRef } from 'react';
import { STATUS_META } from '../lib/export';
import type { RecordSummary } from '../lib/store';

interface Props {
  open: boolean;
  records: RecordSummary[];
  onClose: () => void;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
}

function formatTime(at: number): string {
  const date = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 历史核查抽屉：本地保存的每一次核查都能完整回看。
 * 用 role="dialog" + aria-modal 暴露为模态，Esc 关闭、打开时焦点移入、关闭后归还。
 */
export function HistoryPanel({ open, records, onClose, onOpen, onDelete }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previousFocus.current = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previousFocus.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="drawer-backdrop" onMouseDown={onClose}>
      <div
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="history-title"
        ref={panelRef}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="drawer-head">
          <div>
            <h2 id="history-title">历史核查</h2>
            <p>保存在本机浏览器，共 {records.length} 条 · 不上传服务器</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="关闭历史面板">
            关闭
          </button>
        </header>

        {records.length === 0 ? (
          <div className="drawer-empty">
            <p>还没有历史记录。</p>
            <small>完成一次核查后会自动保存在这里，可随时回看当时的结论与原文证据。</small>
          </div>
        ) : (
          <ul className="history-list">
            {records.map((record) => (
              <li key={record.id} className="history-item">
                <button
                  type="button"
                  className="history-open"
                  onClick={() => onOpen(record.id)}
                  aria-label={`回看 ${formatTime(record.at)} 的核查：${record.reportName}，覆盖率 ${record.coveredRate}%`}
                >
                  <span className="history-time">
                    {formatTime(record.at)}
                    {record.live ? <em>实时</em> : <em className="is-demo">演示</em>}
                  </span>
                  <span className="history-name" title={record.reportName}>
                    {record.reportName}
                  </span>
                  <span className="history-metrics">
                    <strong>{record.coveredRate}%</strong>
                    <span className="history-bars" aria-hidden="true">
                      {(['covered', 'partial', 'missing', 'conflict'] as const).map((status) =>
                        record[status] > 0 ? (
                          <i
                            key={status}
                            className={`bar ${STATUS_META[status].tone}`}
                            style={{ flexGrow: record[status] }}
                            title={`${STATUS_META[status].label} ${record[status]} 条`}
                          />
                        ) : null,
                      )}
                    </span>
                    <span className="history-count">
                      {record.covered} / {record.partial} / {record.missing} / {record.conflict}
                    </span>
                    {record.durationMs > 0 && (
                      <span className="history-cost">{(record.durationMs / 1000).toFixed(1)}s</span>
                    )}
                  </span>
                </button>
                <button
                  type="button"
                  className="history-delete"
                  onClick={() => onDelete(record.id)}
                  aria-label={`删除 ${formatTime(record.at)} 的记录`}
                  title="删除这条记录"
                >
                  删除
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
