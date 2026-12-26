import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { DocSource, ParsedDoc } from '../types';
import { chunkText } from './chunk';
import { callLlmText, fileToDataUrl, type ChatMessage } from './llm';
import { compressImageFile, IMAGE_OCR_PROMPT } from './multimodal';
import {
  extractFrames,
  formatTime,
  isImageCountLimitError,
  mergeFrameTexts,
  SINGLE_FRAME_OCR_PROMPT,
  VIDEO_OCR_PROMPT,
} from './video';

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

type PdfTextItem = { str: string; transform: number[]; width?: number; height?: number };

/**
 * 把 PDF 的文本项还原成「行 / 段落」结构。
 *
 * pdf.js 只给出每段文字的字形、横坐标与基线纵坐标，直接拼接会丢掉全部换行，
 * 整份 PDF 变成一大段——章节标题无法识别，切片退化为一段，检索质量随之下降。
 * 这里按纵坐标聚类还原行、按行距还原段落，使 PDF 与 DOCX 走同一条章节感知切片链路。
 */
function itemsToText(items: PdfTextItem[]): string {
  type Line = { y: number; h: number; text: string; xEnd: number };
  const lines: Line[] = [];

  for (const item of items) {
    const str = item.str;
    if (!str || !str.trim()) continue;
    const y = item.transform[5] ?? 0;
    const h = Math.abs(item.height || item.transform[3] || 10);
    const x = item.transform[4] ?? 0;
    const width = item.width ?? 0;
    const last = lines[lines.length - 1];

    // 纵坐标接近 → 同一行；横向间距明显大于字宽 → 中缝补空格
    if (last && Math.abs(last.y - y) <= Math.max(h, last.h) * 0.5) {
      last.text += `${x - last.xEnd > Math.max(h, last.h) * 0.35 ? ' ' : ''}${str}`;
      last.xEnd = x + width;
    } else {
      lines.push({ y, h, text: str, xEnd: x + width });
    }
  }

  let text = '';
  lines.forEach((line, index) => {
    if (index > 0) {
      const prev = lines[index - 1];
      const lineGap = Math.abs(prev.y - line.y);
      // 行距明显大于一个行高 → 视为段落分隔
      text += lineGap > Math.max(prev.h, line.h) * 1.55 ? '\n\n' : '\n';
    }
    text += line.text.replace(/\s+/g, ' ').trim();
  });
  // 中文排版中逐字定位会带上伪空格（如「全 局 状 态」），仅清理汉字与中文标点之间的空格
  const CJK = '\\u4e00-\\u9fa5\\u3000-\\u303f\\uff00-\\uffef';
  return text.replace(new RegExp(`(?<=[${CJK}])[ \\t\\u00a0]+(?=[${CJK}])`, 'g'), '');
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
    const items = content.items.filter((item): item is typeof item & PdfTextItem => 'str' in item);
    pages.push(itemsToText(items));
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
  // 先压到长边 1600px 的 JPEG 再上传（失败则回退原图）；报错信息保留原文件名
  const dataUrl = await compressImageFile(file).catch(() => fileToDataUrl(file));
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

  const raw = await ocrFrames(frames, signal);
  if (normalize(raw).length < 30) {
    throw new Error('视频画面未能识别出足够文字，请确认录制的是文档/界面文字画面');
  }

  const header = `【视频抽帧识别 · ${file.name} · 共 ${frames.length} 帧】`;
  return buildDoc(`${file.name} · 视频抽帧`, `${header}\n${normalize(raw)}`, prefix, 'video');
}

/**
 * 把抽出的关键帧交给视觉模型识别。
 *
 * 首选「一次请求送全部帧」，让模型跨帧去重、保持时间顺序；
 * 部分视觉模型限制单次请求的图片数量（glm-4v-flash 仅接受 1 张，返回 1210），
 * 此时自动降级为逐帧识别，再用时间点合并，保证抽帧链路在低成本模型上仍可用。
 */
async function ocrFrames(frames: { time: number; dataUrl: string }[], signal?: AbortSignal): Promise<string> {
  const batch: ChatMessage[] = [
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: `${VIDEO_OCR_PROMPT}\n\n本次共 ${frames.length} 帧，时间点：${frames
            .map((frame) => formatTime(frame.time))
            .join('、')}`,
        },
        ...frames.map((frame) => ({
          type: 'image_url' as const,
          image_url: { url: frame.dataUrl, detail: 'high' as const },
        })),
      ],
    },
  ];
  try {
    return await callLlmText(batch, { vision: true, maxTokens: 4096, temperature: 0, signal });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!isImageCountLimitError(message)) throw error;

    const ocrFrame = async (frame: { time: number; dataUrl: string }): Promise<string> => {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      return callLlmText(
        [
          {
            role: 'user',
            content: [
              { type: 'text', text: `${SINGLE_FRAME_OCR_PROMPT}\n\n时间点：${formatTime(frame.time)}` },
              { type: 'image_url', image_url: { url: frame.dataUrl, detail: 'high' } },
            ],
          },
        ],
        { vision: true, maxTokens: 4096, temperature: 0, signal },
      );
    };

    // 逐帧识别：3 路并发把 6 帧的等待时间压到约三分之一；并发被限流时退回串行
    let texts: string[];
    try {
      texts = await mapWithConcurrency(frames, 3, ocrFrame);
    } catch {
      texts = [];
      for (const frame of frames) texts.push(await ocrFrame(frame));
    }
    return mergeFrameTexts(frames, texts);
  }
}

/** 限定并发数的顺序映射：结果顺序与输入一致，不引入额外依赖 */
async function mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const run = async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}
