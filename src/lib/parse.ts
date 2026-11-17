import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { DocSource, ParsedDoc } from '../types';
import { chunkText } from './chunk';
import { callLlmText, fileToDataUrl, type ChatMessage } from './llm';
import { IMAGE_OCR_PROMPT } from './multimodal';
import { extractFrames, formatTime, VIDEO_OCR_PROMPT } from './video';

function normalize(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 把纯文本包装成带切片与偏移的文档对象，上传文件与示例数据共用 */
export function buildDoc(
  name: string,
  raw: string,
  prefix: string,
  source: DocSource = 'file',
): ParsedDoc {
  const text = normalize(raw);
  return { name, text, chunks: chunkText(text, prefix), source };
}

async function readPdf(file: File): Promise<string> {
  // 动态导入：pdf.js 体积较大，只在真正上传 PDF 时才加载
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages: string[] = [];
  for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
    const page = await doc.getPage(pageNo);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
  }
  return pages.join('\n\n');
}

async function readDocx(file: File): Promise<string> {
  const mammoth = (await import('mammoth/mammoth.browser.js')).default;
  const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return result.value;
}

/**
 * 浏览器端完成解析，文档原文不落服务器，只把检索命中的片段发给模型。
 * 支持 PDF / DOCX / TXT / MD，另可直接粘贴文本作为兜底入口。
 */
export async function parseFile(file: File, prefix: string): Promise<ParsedDoc> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  let raw: string;
  if (ext === 'pdf') raw = await readPdf(file);
  else if (ext === 'docx') raw = await readDocx(file);
  else if (['txt', 'md', 'markdown', 'csv', 'text'].includes(ext)) raw = await file.text();
  else throw new Error(`暂不支持 .${ext} 格式，请上传 PDF / DOCX / TXT / MD`);

  if (normalize(raw).length < 30) {
    throw new Error('未能从文件中提取到有效文字（扫描件请先转成文字版 PDF 或直接粘贴）');
  }
  return buildDoc(file.name, raw, prefix, 'file');
}

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'bmp'];

async function ocrOne(file: File, signal?: AbortSignal): Promise<string> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!IMAGE_EXTS.includes(ext)) {
    throw new Error('图片仅支持 PNG / JPG / JPEG / WEBP / BMP');
  }
  const dataUrl = await fileToDataUrl(file);
  const messages: ChatMessage[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: IMAGE_OCR_PROMPT },
        { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
      ],
    },
  ];
  const raw = await callLlmText(messages, { vision: true, maxTokens: 4096, temperature: 0, signal });
  if (normalize(raw).length < 30) {
    throw new Error(`「${file.name}」未能识别出足够文字，请更换清晰度更高的截图或改用粘贴文本`);
  }
  return normalize(raw);
}

/**
 * 图像模态：把截图交给服务端视觉模型 OCR，转成纯文本后构建文档。
 *
 * 多张截图按上传顺序合并为**同一份文档**，页与页之间插入页码分隔符，
 * 使「拍照/截图」这一模态与文本模态汇入同一条切片—检索—核查链路，
 * 而不是把多模态做成独立功能入口。
 */
export async function parseImages(
  files: File[],
  prefix: string,
  signal?: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<ParsedDoc> {
  if (files.length === 0) throw new Error('未选择任何图片');
  const parts: string[] = [];
  for (let index = 0; index < files.length; index += 1) {
    onProgress?.(index, files.length);
    const text = await ocrOne(files[index], signal);
    parts.push(files.length > 1 ? `【第 ${index + 1} 页 · 图像 OCR】\n${text}` : text);
  }
  onProgress?.(files.length, files.length);

  const name =
    files.length > 1 ? `截图 ×${files.length} · 图像OCR` : `${files[0].name} · 图像OCR`;
  const doc = buildDoc(name, parts.join('\n\n'), prefix, 'image');
  return doc;
}

const VIDEO_EXTS = ['mp4', 'webm', 'mov', 'm4v', 'ogv'];

/**
 * 视频模态：时间轴抽帧 → 视觉模型识别画面文字 → 汇总为一份文档。
 *
 * 抽帧在浏览器端 canvas 完成，视频不上传服务器，只发送 6 张压缩后的关键帧；
 * 识别结果按「时间点」分段，与图像 OCR 的「分页」段落结构保持一致，
 * 使后续切片与检索无需为视频单独分支。
 */
export async function parseVideo(
  file: File,
  prefix: string,
  signal?: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<ParsedDoc> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!VIDEO_EXTS.includes(ext)) {
    throw new Error('视频仅支持 MP4 / WebM / MOV / M4V / OGV');
  }

  const frames = await extractFrames(file, 6, signal, onProgress);
  onProgress?.(frames.length, frames.length);

  const messages: ChatMessage[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: `${VIDEO_OCR_PROMPT}\n\n本次共 ${frames.length} 帧，时间点：${frames
          .map((frame) => `${formatTime(frame.time)}`)
          .join('、')}` },
        ...frames.map((frame) => ({
          type: 'image_url' as const,
          image_url: { url: frame.dataUrl, detail: 'high' as const },
        })),
      ],
    },
  ];

  const raw = await callLlmText(messages, { vision: true, maxTokens: 4096, temperature: 0, signal });
  if (normalize(raw).length < 30) {
    throw new Error('视频画面未能识别出足够文字，请确认录制的是文档/界面文字画面');
  }

  const header = `【视频抽帧识别 · ${file.name} · 共 ${frames.length} 帧】`;
  return buildDoc(`${file.name} · 视频抽帧`, `${header}\n${normalize(raw)}`, prefix, 'video');
}
