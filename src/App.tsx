import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckMatrix } from './components/CheckMatrix';
import { HistoryPanel } from './components/HistoryPanel';
import { RectifyPanel } from './components/RectifyPanel';
import { ReportViewer } from './components/ReportViewer';
import { SkeletonMatrix } from './components/Skeleton';
import { SummaryBar } from './components/SummaryBar';
import { Timeline, StreamPanel } from './components/Timeline';
import { UploadPanel } from './components/UploadPanel';
import { buildMarkdown, downloadText } from './lib/export';
import { isSpeechSupported } from './lib/multimodal';
import { deleteRecord, isHistoryAvailable, listRecords, type RecordSummary } from './lib/store';
import { useChecker } from './state/useChecker';

export default function App() {
  const {
    state,
    loadFile,
    loadText,
    loadImages,
    loadVideo,
    toggleVoice,
    run,
    cancel,
    loadDemo,
    restoreRecord,
    reset,
    busy,
  } =
    useChecker();
  const speechSupported = useMemo(() => isSpeechSupported(), []);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [jump, setJump] = useState<{ id: string; seq: number } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [rectifyOpen, setRectifyOpen] = useState(false);
  const [records, setRecords] = useState<RecordSummary[]>([]);
  const [historyReady, setHistoryReady] = useState(false);
  const seqRef = useRef(0);

  // 出结果后默认展开最需要关注的一条（优先非「已覆盖」），只自动展开一次
  const autoOpenedRef = useRef(false);
  useEffect(() => {
    if (state.results.length === 0) {
      autoOpenedRef.current = false;
      return;
    }
    if (autoOpenedRef.current) return;
    autoOpenedRef.current = true;
    const focus = state.results.find((item) => item.status !== 'covered') ?? state.results[0];
    setActiveId(focus.id);
  }, [state.results]);

  /** 点击已展开的条目时收起，符合手风琴交互预期 */
  const handleSelect = useCallback((id: string) => {
    setActiveId((current) => (current === id ? null : id));
  }, []);

  const highlightIds = useMemo(() => {
    const ids = new Set<string>();
    if (!activeId) return [];
    state.results.find((item) => item.id === activeId)?.evidence.forEach((item) => ids.add(item.chunkId));
    state.bundles
      .find((item) => item.requirementId === activeId)
      ?.chunkIds.slice(0, 2)
      .forEach((id) => ids.add(id));
    return [...ids];
  }, [activeId, state.results, state.bundles]);

  /** 未被任何结论引用的片段：右侧标灰，形成「哪条要求 → 哪段原文」的双向对照 */
  const uncitedIds = useMemo(() => {
    if (!state.report || state.results.length === 0) return [];
    const cited = new Set<string>();
    for (const result of state.results) {
      for (const evidence of result.evidence) cited.add(evidence.chunkId);
    }
    return state.report.chunks.filter((chunk) => !cited.has(chunk.id)).map((chunk) => chunk.id);
  }, [state.report, state.results]);

  const handleJump = useCallback((id: string) => {
    seqRef.current += 1;
    setJump({ id, seq: seqRef.current });
  }, []);

  // 历史记录：可用性探测放在挂载后，隐私模式下不可用则直接隐藏入口
  useEffect(() => {
    let alive = true;
    void isHistoryAvailable().then((ok) => {
      if (alive) setHistoryReady(ok);
    });
    return () => {
      alive = false;
    };
  }, []);

  const refreshRecords = useCallback(async () => {
    setRecords(await listRecords());
  }, []);

  const handleOpenHistory = useCallback(() => {
    setHistoryOpen(true);
    void refreshRecords();
  }, [refreshRecords]);

  const handleOpenRecord = useCallback(
    async (id: string) => {
      await restoreRecord(id);
      setHistoryOpen(false);
      autoOpenedRef.current = false;
      setActiveId(null);
      setJump(null);
    },
    [restoreRecord],
  );

  const handleDeleteRecord = useCallback(
    async (id: string) => {
      await deleteRecord(id);
      await refreshRecords();
    },
    [refreshRecords],
  );

  const handleReset = useCallback(() => {
    reset();
    autoOpenedRef.current = false;
    setActiveId(null);
    setJump(null);
    setRectifyOpen(false);
  }, [reset]);

  const handleExport = useCallback(() => {
    if (!state.task || !state.report) return;
    const markdown = buildMarkdown(state.task, state.report, state.requirements, state.results);
    downloadText(`核查报告-${new Date().toISOString().slice(0, 10)}.md`, markdown);
  }, [state.task, state.report, state.requirements, state.results]);

  const handleFile = useCallback(
    (kind: 'task' | 'report', file: File) => loadFile(kind, file),
    [loadFile],
  );
  const handleImages = useCallback(
    (kind: 'task' | 'report', files: File[]) => loadImages(kind, files),
    [loadImages],
  );
  const handleVideo = useCallback(
    (kind: 'task' | 'report', file: File) => loadVideo(kind, file),
    [loadVideo],
  );
  const handleText = useCallback(
    (kind: 'task' | 'report', text: string, name: string) => loadText(kind, text, name),
    [loadText],
  );

  // 键盘快捷操作：Ctrl/⌘ + Enter 开始核查，Esc 中止
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        if (!busy && state.task && state.report) run();
        return;
      }
      if (event.key === 'Escape' && busy) cancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, cancel, run, state.task, state.report]);

  // 供屏幕阅读器播报的阶段性提示（避免流式 token 造成刷屏）
  const announcement = useMemo(() => {
    if (state.stage === 'done' && state.results.length > 0) {
      const covered = state.results.filter((item) => item.status === 'covered').length;
      return `核查完成，共 ${state.results.length} 条结论，其中已覆盖 ${covered} 条。可用 Tab 键在结论列表与报告原文间切换。`;
    }
    if (busy) {
      const last = state.timeline[state.timeline.length - 1];
      return last ? last.label : '正在核查';
    }
    return '';
  }, [busy, state.stage, state.results, state.timeline]);

  return (
    <div className="app">
      <a className="skip-link" href="#main-content">
        跳到主要内容
      </a>

      <header className="app-header">
        <div className="brand">
          <div className="logo" aria-hidden="true">
            镜
          </div>
          <div>
            <h1>核查镜</h1>
            <p>实训任务书 ↔ 实践报告 · 一致性核查 Agent</p>
          </div>
        </div>
        <div className="header-actions">
          <span className="tech-tags">React · Function Calling · MCP · RAG · 多模态</span>
          {historyReady && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={handleOpenHistory} disabled={busy}>
              历史
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-sm" onClick={loadDemo} disabled={busy}>
            离线演示
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={handleReset} disabled={busy}>
            重置
          </button>
          {busy ? (
            <button type="button" className="btn btn-primary" onClick={cancel} title="快捷键 Esc">
              中止核查
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={run}
              disabled={!state.task || !state.report}
              title="快捷键 Ctrl / ⌘ + Enter"
            >
              开始核查
            </button>
          )}
        </div>
      </header>

      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>

      <main className="layout" id="main-content" tabIndex={-1}>
        <aside className="left-col" aria-label="材料上传与核查工作流">
          <UploadPanel
            kind="task"
            title="实训任务书"
            hint="核查依据 · 要求的来源"
            doc={state.task}
            disabled={busy}
            onFile={(file) => handleFile('task', file)}
            onImages={(files) => handleImages('task', files)}
            onVideo={(file) => handleVideo('task', file)}
            onText={(text) => handleText('task', text, '粘贴的任务书.txt')}
            onVoice={() => toggleVoice('task')}
            listening={state.listening && state.voiceDraft !== ''}
            voiceDraft={state.voiceDraft}
            speechSupported={speechSupported}
          />
          <UploadPanel
            kind="report"
            title="实践报告"
            hint="被核查对象 · 证据的来源"
            doc={state.report}
            disabled={busy}
            onFile={(file) => handleFile('report', file)}
            onImages={(files) => handleImages('report', files)}
            onVideo={(file) => handleVideo('report', file)}
            onText={(text) => handleText('report', text, '粘贴的实践报告.txt')}
            onVoice={() => toggleVoice('report')}
            listening={state.listening && state.voiceDraft !== ''}
            voiceDraft={state.voiceDraft}
            speechSupported={speechSupported}
          />
          <Timeline
            items={state.timeline}
            busy={busy}
            error={state.error}
            onCancel={cancel}
            onRetry={run}
          />
          {state.streaming && <StreamPanel text={state.streaming} />}
        </aside>

        <section className="center-col" aria-label="核查结论">
          <h2 className="sr-only">核查结论</h2>
          {state.results.length > 0 ? (
            <>
              <SummaryBar results={state.results} onExport={handleExport} onRectify={() => setRectifyOpen(true)} />
              <CheckMatrix
                requirements={state.requirements}
                results={state.results}
                bundles={state.bundles}
                activeId={activeId}
                onSelect={handleSelect}
                onJump={handleJump}
              />
            </>
          ) : busy ? (
            <SkeletonMatrix label={state.timeline[state.timeline.length - 1]?.label ?? '正在准备核查'} />
          ) : (
            <div className="empty-state">
              <div className="empty-icon" aria-hidden="true">
                ◎
              </div>
              <h2>把「要求」和「证据」对齐</h2>
              <p>AI Agent 会先拆解任务书，再逐条到报告中检索取证，最后给出可追溯的一致性结论。</p>
              <ol>
                <li>
                  <span aria-hidden="true">1</span>
                  上传任务书与实践报告：支持 PDF / DOCX / TXT / MD，也支持截图 OCR、语音口述、视频抽帧
                </li>
                <li>
                  <span aria-hidden="true">2</span>
                  点击「开始核查」，观察 Agent 通过 Function Calling 自主调用检索工具取证
                </li>
                <li>
                  <span aria-hidden="true">3</span>
                  逐条查看结论，点击证据引用跳转报告原文，导出可追溯的核查报告
                </li>
              </ol>
              <button type="button" className="btn btn-ghost" onClick={loadDemo} disabled={busy}>
                暂无材料？先看离线演示
              </button>
              <small>文档在浏览器本地解析，仅检索命中的片段会发送给模型；密钥只存服务端。</small>
            </div>
          )}
        </section>

        <aside className="right-col" aria-label="报告原文">
          <ReportViewer doc={state.report} highlightIds={highlightIds} jump={jump} uncitedIds={uncitedIds} />
        </aside>
      </main>

      <footer className="app-footer">
        <span>核查镜 · AI WEB 网页开发挑战赛参赛作品</span>
        <span className="footer-hint">Ctrl / ⌘ + Enter 开始核查 · Esc 中止</span>
        <span>AI 结论仅供辅助，最终以人工复核为准 · 文档原文不落服务器</span>
      </footer>

      <HistoryPanel
        open={historyOpen}
        records={records}
        onClose={() => setHistoryOpen(false)}
        onOpen={handleOpenRecord}
        onDelete={handleDeleteRecord}
      />

      <RectifyPanel
        open={rectifyOpen}
        task={state.task}
        report={state.report}
        requirements={state.requirements}
        results={state.results}
        onClose={() => setRectifyOpen(false)}
      />
    </div>
  );
}
