/**
 * 视频模态：把录屏 / 演示视频按时间轴抽成关键帧，再交给服务端视觉模型识别画面文字。
 *
 * 设计取舍：
 * - 不在浏览器端做逐帧 OCR（无模型、无算力），而是「时间轴采样 → 视觉模型识别 → 文本回灌」；
 * - 抽帧在 canvas 上完成，视频文件不落服务器磁盘，只上传若干张压缩后的 JPEG；
 * - 结果与图像 / 语音模态一样汇入统一文档结构，复用同一条切片—检索—核查链路。
 */

/** 单帧最大宽度：控制上传体积，同时保证正文文字仍可辨认 */
const MAX_FRAME_WIDTH = 1024;
const JPEG_QUALITY = 0.75;

/**
 * 计算抽帧时间点（秒）。纯函数，便于自检覆盖。
 * 取每段的中间时刻，避开片头片尾的黑场与转场。
 */
export function planFrameTimes(duration: number, count: number): number[] {
  if (!Number.isFinite(duration) || duration <= 0 || count <= 0) return [];
  const safeCount = Math.min(Math.floor(count), 12);
  return Array.from({ length: safeCount }, (_, index) =>
    Number(((duration * (index + 0.5)) / safeCount).toFixed(3)),
  );
}

export interface FrameShot {
  /** 该帧在视频中的时间点（秒） */
  time: number;
  /** JPEG data URL，直接作为视觉模型输入 */
  dataUrl: string;
}

function seekTo(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      resolve();
    };
    const onError = () => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      reject(new Error('视频定位失败，可能是不受支持的编码格式'));
    };
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    video.currentTime = time;
  });
}

async function loadVideo(file: File, signal?: AbortSignal): Promise<HTMLVideoElement> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  video.src = url;

  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };
    const onLoaded = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      URL.revokeObjectURL(url);
      reject(
        new Error(
          '浏览器无法解码该视频（可能缺少 H.264 解码支持）。请用 Chrome / Edge 打开，或把视频转成 WebM 后重试',
        ),
      );
    };
    const onAbort = () => {
      cleanup();
      URL.revokeObjectURL(url);
      reject(new DOMException('已取消', 'AbortError'));
    };
    video.addEventListener('loadedmetadata', onLoaded);
    video.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort);
  });

  // 记录到元素上，便于抽帧结束后统一释放
  video.dataset.objectUrl = url;
  return video;
}

/**
 * 按时间轴抽取关键帧。默认 6 帧，足以覆盖一页报告或一段演示流程。
 */
export async function extractFrames(
  file: File,
  count = 6,
  signal?: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<FrameShot[]> {
  const video = await loadVideo(file, signal);
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('当前浏览器不支持 canvas，无法抽帧');

  try {
    const times = planFrameTimes(video.duration, count);
    if (times.length === 0) throw new Error('视频时长异常，无法抽帧');

    const width = Math.min(video.videoWidth || MAX_FRAME_WIDTH, MAX_FRAME_WIDTH);
    const height = Math.round((width / (video.videoWidth || width)) * (video.videoHeight || width));
    canvas.width = width;
    canvas.height = height;
    context.imageSmoothingQuality = 'high';

    const shots: FrameShot[] = [];
    for (let index = 0; index < times.length; index += 1) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      await seekTo(video, times[index]);
      context.drawImage(video, 0, 0, width, height);
      shots.push({ time: times[index], dataUrl: canvas.toDataURL('image/jpeg', JPEG_QUALITY) });
      onProgress?.(index + 1, times.length);
    }
    return shots;
  } finally {
    const url = video.dataset.objectUrl;
    if (url) URL.revokeObjectURL(url);
    video.removeAttribute('src');
    video.load();
  }
}

export function formatTime(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

/**
 * 视觉模型拒绝「单次多图」时的报错特征。
 * 实测智谱 glm-4v-flash 一次只接受 1 张图片，多图会返回
 * HTTP 400 code 1210「输入图片数量超过限制」；此时降级为逐帧识别，
 * 避免免费 / 轻量视觉模型下整条视频抽帧链路不可用。
 */
export function isImageCountLimitError(message: string): boolean {
  return /图片数量|图片.{0,6}限制|image.{0,12}(count|limit|number)|too many images|maximum.{0,12}image|1210/i.test(
    message,
  );
}

/**
 * 把「逐帧识别」的结果按时间点合并为一份文本：相邻且完全相同的画面只保留一次，
 * 与多帧单次识别时模型自然去重的效果保持一致。
 */
export function mergeFrameTexts(frames: { time: number }[], texts: string[]): string {
  const parts: string[] = [];
  let last = '';
  frames.forEach((frame, index) => {
    const text = (texts[index] ?? '').replace(/\r\n?/g, '\n').trim();
    // 同一画面在不同帧的识别结果常只差空格（如「Vue 3」与「Vue3」），按去空白后的内容判重
    const key = text.replace(/\s+/g, '');
    if (!key || key === last) return;
    last = key;
    parts.push(`【时间点 ${formatTime(frame.time)}】\n${text}`);
  });
  return parts.join('\n\n');
}

/** 逐帧降级时，每次只发送一帧，提示词相应改为单帧说明 */
export const SINGLE_FRAME_OCR_PROMPT = `这是一段录屏视频中抽取的一个关键帧（时间点见下方），画面可能是课程实践报告的文档或演示界面。
请逐字识别这一帧画面中的全部文字，格式要求：
- 保持标题、段落、表格的行文结构，表格用「字段：值」逐行表示；
- 只输出识别结果，不要解释、不要评论、不要加 Markdown 代码块、不要输出时间点；
- 无法辨认的字用「□」代替，不要臆造内容。`;

export const VIDEO_OCR_PROMPT = `这是同一段视频按时间轴抽取的若干关键帧，可能是课程实践报告的录屏或演示画面。
请综合所有帧，按时间顺序输出画面中的文字内容，格式要求：
- 每帧以「【时间点 秒】」开头，随后逐行输出该帧识别到的文字；
- 保持标题、段落、表格的行文结构，表格用「字段：值」逐行表示；
- 内容重复的相邻帧可以合并，但必须保留时间点；
- 只输出识别结果，不要解释、不要评论、不要加 Markdown 代码块；
- 无法辨认的字用「□」代替，不要臆造内容。`;
