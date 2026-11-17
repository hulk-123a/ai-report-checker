import { useEffect, useId, useRef, useState } from 'react';
import type { DocKind, DocSource, ParsedDoc } from '../types';

interface Props {
  kind: DocKind;
  title: string;
  hint: string;
  doc: ParsedDoc | null;
  disabled: boolean;
  onFile: (file: File) => void;
  onImages: (files: File[]) => void;
  onText: (text: string) => void;
  onVoice: () => void;
  listening: boolean;
  voiceDraft: string;
  speechSupported: boolean;
}

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'bmp'];

const SOURCE_LABEL: Record<DocSource, string> = {
  file: '文件解析',
  text: '粘贴文本',
  image: '截图 OCR',
  voice: '语音转写',
};

export function UploadPanel({
  kind,
  title,
  hint,
  doc,
  disabled,
  onFile,
  onImages,
  onText,
  onVoice,
  listening,
  voiceDraft,
  speechSupported,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const uid = useId();
  const titleId = `${uid}-title`;
  const helpId = `${uid}-help`;
  const pasteId = `${uid}-paste`;

  const accept = '.pdf,.docx,.txt,.md,.markdown,.png,.jpg,.jpeg,.webp,.bmp';
  const prefix = kind === 'task' ? '任务书' : '报告';

  // 语音听写过程中，把实时转写显示在粘贴草稿框，便于用户直观看到多模态输入
  useEffect(() => {
    if (listening && voiceDraft) setDraft(voiceDraft);
  }, [listening, voiceDraft]);

  const handleFile = (file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (IMAGE_EXTS.includes(ext)) onImages([file]);
    else onFile(file);
  };

  return (
    <section className={`upload-card ${doc ? 'is-ready' : ''}`} aria-labelledby={titleId}>
      <div className="upload-head">
        <span className="upload-index" aria-hidden="true">
          {kind === 'task' ? '01' : '02'}
        </span>
        <div>
          <h2 id={titleId}>{title}</h2>
          <p>{hint}</p>
        </div>
        {doc && (
          <span className="ready-badge">
            <span aria-hidden="true">✓ </span>已就绪
          </span>
        )}
      </div>

      <div
        className={`dropzone ${dragOver ? 'is-over' : ''} ${disabled ? 'is-disabled' : ''}`}
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled}
        aria-describedby={helpId}
        aria-label={`上传${prefix}：${doc ? `当前已载入 ${doc.name}` : '尚未选择文件'}。支持点击选择或拖拽文件到此处`}
        onClick={() => !disabled && inputRef.current?.click()}
        onKeyDown={(event) => {
          if (event.key === ' ' || event.key === 'Enter') {
            // 阻止空格滚动页面，保持与原生按钮一致
            if (event.key === ' ') event.preventDefault();
            if (!disabled) inputRef.current?.click();
          }
        }}
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragOver(false);
          const file = event.dataTransfer.files[0];
          if (file && !disabled) handleFile(file);
        }}
      >
        <span className="drop-icon" aria-hidden="true">
          ↑
        </span>
        <strong>{doc ? doc.name : `点击或拖入${prefix}文件`}</strong>
        <small id={helpId}>
          {doc
            ? `${doc.text.length} 字符 · ${doc.chunks.length} 个可检索片段${
                doc.source ? ` · 来源：${SOURCE_LABEL[doc.source]}` : ''
              }`
            : '支持 PDF / DOCX / TXT / MD · 图片截图（OCR）'}
        </small>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept={accept}
        hidden
        aria-label={`选择${prefix}文件`}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) handleFile(file);
          event.target.value = '';
        }}
      />
      <input
        ref={imageRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/bmp"
        multiple
        hidden
        aria-label={`选择${prefix}截图，可多选`}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length) onImages(files);
          event.target.value = '';
        }}
      />

      <div className="multimodal-bar">
        <button
          type="button"
          className={`mm-btn ${listening ? 'is-listening' : ''}`}
          onClick={onVoice}
          disabled={disabled || !speechSupported}
          aria-pressed={listening}
          title={speechSupported ? '浏览器端语音识别，无需密钥' : '当前浏览器不支持语音识别'}
        >
          <span className="mm-dot" aria-hidden="true" />
          {listening ? '停止听写' : '语音口述'}
        </button>
        <button
          type="button"
          className="mm-btn"
          onClick={() => !disabled && imageRef.current?.click()}
          disabled={disabled}
          title="上传截图（可多选），由视觉模型 OCR 识别后与前文合并"
        >
          图片识别
        </button>
        <button
          type="button"
          className="link-btn"
          onClick={() => setPasteOpen((value) => !value)}
          aria-expanded={pasteOpen}
          aria-controls={pasteId}
        >
          {pasteOpen ? '收起文本' : '粘贴文字'}
        </button>
      </div>

      {!speechSupported && <small className="mm-hint">语音识别需 Chrome / Edge；图片识别需在服务端启用视觉模型。</small>}

      {pasteOpen && (
        <div className="paste-box" id={pasteId}>
          <textarea
            value={draft}
            aria-label={`${prefix}文本内容`}
            placeholder={`把${prefix}全文粘贴到这里，或点击上方语音口述…`}
            onChange={(event) => setDraft(event.target.value)}
            rows={5}
          />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={disabled || draft.trim().length < 30}
            onClick={() => {
              onText(draft);
              setPasteOpen(false);
            }}
          >
            使用这段文本
          </button>
        </div>
      )}
    </section>
  );
}
