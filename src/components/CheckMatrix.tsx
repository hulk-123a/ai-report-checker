import { memo, useId, useState } from 'react';
import { explainResult } from '../lib/agent';
import { STATUS_META } from '../lib/export';
import type { CheckResult, EvidenceBundle, Requirement } from '../types';

interface Props {
  requirements: Requirement[];
  results: CheckResult[];
  bundles: EvidenceBundle[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onJump: (chunkId: string) => void;
}

/**
 * 核查矩阵：逐条展示「要求 → 判定 → 证据 → 建议」。
 * 语义上每条结论是一个 article，标题由要求项提供；展开状态通过 aria-expanded / aria-controls 暴露。
 */
export const CheckMatrix = memo(function CheckMatrix({
  requirements,
  results,
  bundles,
  activeId,
  onSelect,
  onJump,
}: Props) {
  const uid = useId();
  // 单条追问：只对当前展开的一条保留状态，避免整表格进入 loading
  const [ask, setAsk] = useState<{ id: string; loading: boolean; text: string; error: string }>({
    id: '',
    loading: false,
    text: '',
    error: '',
  });

  const handleAsk = async (requirement: Requirement, result: CheckResult | undefined) => {
    if (!result || ask.loading) return;
    if (ask.id === requirement.id && ask.text) {
      // 已有回答时再次点击视为收起，符合手风琴预期
      setAsk({ id: '', loading: false, text: '', error: '' });
      return;
    }
    setAsk({ id: requirement.id, loading: true, text: '', error: '' });
    try {
      const text = await explainResult({
        requirement,
        result,
        question:
          result.status === 'covered'
            ? '这条的证据是否足够扎实？还能怎么加强或补充？'
            : '为什么给出这个判定？我具体应该在报告的哪一章补写什么？',
      });
      setAsk({ id: requirement.id, loading: false, text, error: '' });
    } catch (error) {
      setAsk({
        id: requirement.id,
        loading: false,
        text: '',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <div className="matrix" role="list" aria-label="逐条核查结论">
      {requirements.map((requirement) => {
        const result = results.find((item) => item.id === requirement.id);
        const meta = STATUS_META[result?.status ?? 'missing'];
        const bundle = bundles.find((item) => item.requirementId === requirement.id);
        const active = activeId === requirement.id;
        const titleId = `${uid}-title-${requirement.id}`;
        const bodyId = `${uid}-body-${requirement.id}`;
        const qidId = `${uid}-qid-${requirement.id}`;
        const statusId = `${uid}-status-${requirement.id}`;

        return (
          <article
            key={requirement.id}
            className={`matrix-item ${active ? 'is-active' : ''}`}
            role="listitem"
            aria-labelledby={titleId}
          >
            <h3 className="matrix-heading">
              <button
                type="button"
                className="matrix-head"
                onClick={() => onSelect(requirement.id)}
                aria-expanded={active}
                aria-controls={bodyId}
                aria-labelledby={`${qidId} ${titleId} ${statusId}`}
              >
                <span className="qid" id={qidId}>
                  {requirement.id}
                </span>
                <span className="qtitle" id={titleId} title={requirement.title}>
                  {requirement.title}
                </span>
                <span className="qtag">{requirement.category}</span>
                <span className={`status ${meta.tone}`} id={statusId}>
                  <span aria-hidden="true">{meta.icon}</span>
                  <span className="sr-only">核查状态：</span>
                  {meta.label}
                </span>
                <span className="chevron" aria-hidden="true">
                  {active ? '−' : '+'}
                </span>
              </button>
            </h3>

            {active && (
              <div className="matrix-body" id={bodyId}>
                <dl className="field-list">
                  <div className="field">
                    <dt>任务书要求</dt>
                    <dd>{requirement.requirement}</dd>
                  </div>
                  <div className="field">
                    <dt>
                      判定理由
                      <span className="confidence">置信度 {Math.round((result?.confidence ?? 0) * 100)}%</span>
                      {result?.needsReview && <span className="review-badge">建议人工复核</span>}
                    </dt>
                    <dd>{result?.reason ?? '暂无判定结果'}</dd>
                  </div>
                  <div className="field">
                    <dt>报告原文证据</dt>
                    <dd>
                      {result?.evidence.length ? (
                        <ul className="evidence-list">
                          {result.evidence.map((evidence, index) => (
                            <li key={`${evidence.chunkId}-${index}`}>
                              <button
                                type="button"
                                onClick={() => onJump(evidence.chunkId)}
                                title="点击定位到报告原文"
                                aria-label={`定位到报告原文片段 ${evidence.chunkId}：${evidence.quote}`}
                              >
                                <span className="chunk-id">{evidence.chunkId}</span>
                                <q>{evidence.quote}</q>
                                <span className="locate" aria-hidden="true">
                                  定位 →
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="no-evidence">未检索到可引用证据 —— 按防幻觉规则判定为缺失 / 部分满足</p>
                      )}
                    </dd>
                  </div>
                  <div className="field">
                    <dt>修改建议</dt>
                    <dd className="suggestion">{result?.suggestion ?? '—'}</dd>
                  </div>
                </dl>

                <div className="ask-zone">
                  <button
                    type="button"
                    className="ask-trigger"
                    onClick={() => void handleAsk(requirement, result)}
                    aria-expanded={ask.id === requirement.id && Boolean(ask.text)}
                    disabled={!result || ask.loading}
                  >
                    {ask.id === requirement.id && ask.loading ? (
                      <>
                        <span className="ask-spinner" aria-hidden="true" />
                        正在追问 Agent…
                      </>
                    ) : ask.id === requirement.id && ask.text ? (
                      '收起回答'
                    ) : result?.status === 'covered' ? (
                      '追问：这条证据够扎实吗？还能怎么加强？'
                    ) : (
                      '追问：为什么这样判定，具体怎么改？'
                    )}
                  </button>
                  {ask.id === requirement.id && ask.text && (
                    <div className="ask-answer" role="status">
                      <p>{ask.text}</p>
                      <small>由模型针对本条即时生成，仅作改写参考，请结合任务书原文判断。</small>
                    </div>
                  )}
                  {ask.id === requirement.id && ask.error && (
                    <p className="ask-error" role="alert">
                      追问失败：{ask.error}
                    </p>
                  )}
                </div>

                {bundle && bundle.chunkIds.length > 0 && (
                  <div className="retrieve-line">
                    <span>检索命中</span>
                    {bundle.chunkIds.map((id, index) => (
                      <button
                        type="button"
                        key={id}
                        onClick={() => onJump(id)}
                        aria-label={`查看检索命中片段 ${id}，多路召回融合得分 ${bundle.scores[index]?.toFixed(1)}`}
                      >
                        {id}
                        <small aria-hidden="true">{bundle.scores[index]?.toFixed(1)}</small>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
});
